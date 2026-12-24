"""One-shot macOS lab. The host boots and hard-stops guests, never resumes jobs."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
support = runpy.run_path(str(HERE / "run.py"))
require, run, sha, kernel = [support[k] for k in ("require", "run", "sha", "KERNEL")]
PAGE, LIMIT, SLOTS = 4096, 256 * 1024, 48
STRIDE = 2 * (PAGE + LIMIT)
STAGES = [("NEW", 0, 0, 0), ("IN_FLIGHT", 2, 1, 0), ("GENERATED", 6, 1, 1), ("SEALED", 8, 1, 0)]


def line(pipe, deadline):
    # One outstanding request per pipe. Restrict all messages, including
    # those from a stalled client, before interpreting any of them.
    data = bytearray()
    with selectors.DefaultSelector() as watch:
        watch.register(pipe, selectors.EVENT_READ)
        while not data.endswith(b"\n"):
            require(watch.select(max(0, deadline - time.monotonic())), "Guest or model timeout")
            block = os.read(pipe.fileno(), 1)
            require(block and len(data) < 512, "Unexpected disconnect or frame length")
            data += block
    return data.decode("ascii").strip()


def start(binary):
    env = {k: os.environ[k] for k in ("PATH", "LANG", "HOME", "USER", "TMPDIR", "LOGNAME") if k in os.environ}
    return subprocess.Popen([binary], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)


def stop(proc):
    if proc and proc.poll() is None:
        proc.kill()
        proc.wait(timeout=10)


def prefix(cut):
    # Read the stopped block image before another VM can touch it.
    slot = 2 if cut["phase"] == "STREAMING" else 6
    with open("state.raw", "rb") as f:
        f.seek(PAGE + slot * STRIDE)
        data = f.read(STRIDE)
    a, b = data[PAGE:PAGE+LIMIT], data[PAGE+LIMIT:-PAGE]
    size, n = cut["length"], cut["written"]
    require(data[:8] == b"CPVMLOG1" and int.from_bytes(data[8:12], "little") == cut["sequence"]
            and int.from_bytes(data[12:16], "little") == size and 0 < n == size // 2 <= LIMIT // 2
            and not any(data[-PAGE:]), "Missing reservation or unexpected commit footer")
    if slot == 2:
        partial = a
        require(not any(b), "Unexpected replica")
    else:
        partial = b
        require(a[:n] == b[:n] and hashlib.sha256(a[:size]).digest() == data[16:48],
                "The authoritative copy did not survive")
    require(partial[:n].startswith(b'{"Body":') and partial[n-1] and not any(partial[n:]), "Wrong tear boundary")
    cut["prefixSha256"] = hashlib.sha256(partial[:n]).hexdigest()


def boot(index, apple):
    deadline = time.monotonic() + 180
    vm, model = start("./host"), None
    event = {}
    try:
        while True:
            msg = line(vm.stdout, deadline).split()
            require(msg and msg[0] == "CP" and len(msg) >= 2, "Unexpected VM response")
            kind, args = msg[1], msg[2:]
            if index == 4:
                require(kind == "HELD" and args == ["verify"] and vm.wait(timeout=10) == 0,
                        "A lost committed tail did not stop recovery")
                return "HELD"
            if kind == "BOOT":
                require(not event and len(args) == 8, "Duplicate boot")
                ident, state, count, skipped, repaired, request, checkpoint, key = args
                require((state, int(count), int(skipped), int(repaired)) == STAGES[index]
                        and all(re.fullmatch("[0-9a-f]{64}", x) for x in (request, checkpoint, key)),
                        "Unexpected checkpoint or repair")
                event = dict(boot=str(uuid.UUID(ident)), phase=state, records=int(count), skipped=int(skipped),
                             repaired=int(repaired), request=request, checkpoint=checkpoint, key=key)
                print("Linux boot", ident, state, flush=True)
            elif kind == "INFER":
                require(apple and event and index < 2 and not args and "hint" not in event, "Unexpected model request")
                if not model:
                    model = start("./inference")
                    event.update(modelStarts=1, firstFieldRequests=0)
                    print("Waiting for local model", flush=True)
                    require(line(model.stdout, deadline) == "PARTIAL", "Local model did not start")
                event["firstFieldRequests"] += 1
                require(event["firstFieldRequests"] <= 41, "Model response retry exhausted")
                if index == 0 and event["firstFieldRequests"] == 1:
                    print("Dropping first response deliberately", flush=True)
                    continue
                vm.stdin.write(b"PARTIAL\n")
            elif kind == "NEXT":
                require(index == 1 and model and not args, "Unexpected model continuation")
                if "hint" not in event:
                    model.stdin.write(b"NEXT\n")
                    value = int(line(model.stdout, deadline))
                    require(0 <= value < 16, "Unexpected model result")
                    event["hint"] = value
                vm.stdin.write(('{"Hint":%d}\n' % event["hint"]).encode())
            elif kind == "CUT":
                require(index < 2 and event and len(args) == 7 and bool(model) == apple, "Unexpected cut")
                phase, seq, written, length, controller, agent, challenge = args
                require((phase, int(seq)) == [("STREAMING", 2), ("GENERATED", 5)][index]
                        and int(controller) == 1 and int(agent) > 1 and re.fullmatch("[a-f0-9]{32}", challenge)
                        and (not model or model.poll() is None), "No live agent or controller")
                vm.send_signal(signal.SIGUSR1)
                stop(model)
                require(vm.wait(timeout=10) == 86 and (not model or model.returncode == -signal.SIGKILL),
                        "Unconfirmed hard stop")
                event["cut"] = dict(phase=phase, sequence=int(seq), written=int(written), length=int(length),
                                    controllerPid=int(controller), agentPid=int(agent), challenge=challenge,
                                    vmExit=vm.returncode, inferenceExit=model.returncode if model else None)
                prefix(event["cut"])
                print("Hard stop", phase, written, "of", length, "bytes, live guest PIDs", controller, agent, flush=True)
                return event
            elif kind == "SEALED":
                require(index in (2, 3) and event and not model and len(args) == 3 and args[0] == "8"
                        and vm.wait(timeout=10) == 0, "Unexpected completion")
                event.update(seal=args[1], combined=args[2])
                return event
            else:
                steps = ("init", "volume", "verify", "advance", "spawn", "executable", "handshake",
                         "progress", "challenge", "streaming", "proposal", "first-field", "strategy")
                step = args[0] if kind == "HELD" and len(args) == 1 and args[0] in steps else "boot"
                raise RuntimeError(f"Guest held at {step}. No automatic retry.")
    finally:
        stop(model)
        stop(vm)


def records():
    result = []
    with open("state.raw", "rb") as disk:
        for i in range(SLOTS):
            disk.seek(PAGE + i * STRIDE)
            data = disk.read(STRIDE)
            if not any(data[-PAGE:]):
                continue
            size = int.from_bytes(data[12:16], "little")
            a, b = data[PAGE:PAGE+size], data[PAGE+LIMIT:PAGE+LIMIT+size]
            require(0 < size <= LIMIT and data[:PAGE] == data[-PAGE:] and a == b
                    and hashlib.sha256(a).digest() == data[16:48], "Damaged sealed copy")
            result.append(base64.b64encode(a).decode())
    return result


def campaign(out, apple):
    disk = Path("state.raw")
    volume = hashlib.sha256(bytes.fromhex(support["new_disk"]())).hexdigest()
    pins = [kernel, Path("root/init"), Path("host")] + ([Path("inference")] if apple else [])
    executables = [sha(f) for f in pins]
    pins.extend([HERE / "guest-replay.mjs", HERE.parent / "native-checks.mjs", HERE.parent / "holdout.mjs",
                 HERE.parents[2] / "community" / "retry-scenarios.js", HERE.parent / "src" / "api.mjs"])
    runtime = hashlib.sha256("".join(sha(f) for f in pins).encode()).hexdigest()
    launch = dict(Volume=volume, Runtime=runtime, Deadline=int(time.time()*1000)+900000, Model=apple)
    Path("root/pin").write_text(json.dumps(launch, separators=(",", ":")))
    run("hdiutil", "makehybrid", "-iso", "-o", "boot.iso", "root")
    pins.append(Path("boot.iso"))
    before, hashes = disk.stat(), [sha(p) for p in pins]
    turns = []
    for i in range(4):
        require(os.path.samestat(before, disk.stat()) and [sha(p) for p in pins] == hashes,
                "Runtime or volume changed")
        turns.append(boot(i, apple))
        if i == 2:
            sealed = sha(disk)
    require(sha(disk) == sealed, "An extra boot changed the sealed disk")
    ledger = records()
    # Only damage a fresh disposable clone. Preserve the sealed original.
    disk.rename("sealed.raw")
    shutil.copyfile("sealed.raw", disk)
    with disk.open("r+b") as f:
        f.seek(PAGE + 8*STRIDE)
        f.write(bytes(STRIDE))
        f.flush()
        os.fsync(f.fileno())
    damaged = sha(disk)
    negative = boot(4, apple)
    require(sha(disk) == damaged, "The held guest wrote to a damaged disk")
    report = dict(kind="changeplane.guest-recovery.v1", evidence="synthetic", decision="EXERCISE",
                  launch=launch, executables=executables, isoSha256=hashes[-1], diskSha256=sealed,
                  boots=turns, signed=ledger, missingTail=negative, merged=False, deployed=False,
                  observedOutcome="UNOBSERVED", humanAcceptance="PENDING")
    proof = Path("guest.json").absolute()
    proof.write_text(json.dumps(report, indent=2)+"\n")
    replay = run("node", HERE / "guest-replay.mjs", proof, str(Path("issue.bundle").absolute()))
    negative_checks = run("node", HERE / "guest-negative.mjs", proof)
    out.mkdir(mode=0o700)
    for file in ["guest.json", "issue.bundle"]:
        shutil.copyfile(file, out / file)
    (out / "replay.json").write_bytes(replay)
    (out / "negative.json").write_bytes(negative_checks)
    print("Verified", out.name, json.loads(replay)["combined"], flush=True)
    for file in ["guest.json", "issue.bundle", "boot.iso", "sealed.raw", "state.raw"]:
        Path(file).unlink()


def main():
    os.umask(0o077)
    require(len(sys.argv) == 3 and sys.argv[1] in ("search", "apple", "both"),
            "Use search, apple or both and one new private directory")
    mode, out = sys.argv[1], Path(sys.argv[2]).absolute()
    out.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(dir=out) as lab:
        before = Path.cwd()
        try:
            os.chdir(lab)
            support["build"](mode != "search")
            if mode != "apple":
                campaign(out / "search", False)
            if mode != "search":
                campaign(out / "apple", True)
        finally:
            os.chdir(before)


if __name__ == "__main__":
    main()
