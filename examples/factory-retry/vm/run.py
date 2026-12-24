"""Offline macOS qualification of a guest-owned journal on a fresh raw disk."""
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
KERNEL = Path("/Applications/Docker.app/Contents/Resources/linuxkit/kernel")
TRIAL = HERE.parent / "native-trial.mjs"
STAGES = (("NEW", "STREAMING"), ("IN_FLIGHT", "GENERATED"), ("GENERATED", None), ("SEALED", None))


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(*args, env=None):
    return subprocess.run(args, env=env, check=True, stdout=subprocess.PIPE, timeout=180).stdout


def build(guest=None):
    require(platform.system() == "Darwin" and platform.machine() == "arm64" and KERNEL.is_file(),
            "Use Apple silicon with a local LinuxKit kernel.")
    for folder in ["root/dev", "root/proc"]:
        Path(folder).mkdir(parents=True)
    env = dict(os.environ, GOOS="linux", GOARCH="arm64", CGO_ENABLED="0", GOPROXY="off",
               GOSUMDB="off", GOTOOLCHAIN="local", GOCACHE=str(Path.cwd() / "go-cache"))
    files = ["init.go"] if guest is None else ["guest.go", "campaign.go", "agent.go"]
    sources = [HERE / name for name in files + ["console.go", "journal.go"]]
    run("go", "build", "-trimpath", "-ldflags=-s -w", "-o", "root/init", *sources, env=env)
    if guest is not None:
        # Only public boot code is accessible to the unprivileged agent.
        # The enclosing private host workspace stays 0700.
        Path("root").chmod(0o755)
        Path("root/init").chmod(0o555)
    if guest is None:
        run("hdiutil", "makehybrid", "-iso", "-o", "boot.iso", "root")
    swift = [(HERE / "boot.swift", "host")]
    if guest is None:
        swift.append((HERE.parent / "native-client.swift", "client"))
    elif guest:
        swift.append((HERE / "inference.swift", "inference"))
    for source, target in swift:
        run("swiftc", "-module-cache-path", str(Path.cwd() / "swift-cache"), source, "-o", target)
    run("codesign", "--force", "--sign", "-", "--entitlements", HERE / "vm.entitlements", "./host")


def new_disk():
    volume = secrets.token_bytes(32)
    header = b"CPVMLOG1" + volume
    with open("state.raw", "xb") as disk:
        disk.write(header + hashlib.sha256(header).digest())
        disk.truncate(32 * 1024 * 1024)
        disk.flush()
        os.fsync(disk.fileno())
    return volume.hex()


def boot(volume, expected, point):
    # Pipe only the fixed serial protocol. Each power cycle gets a new host
    # adapter as well as a new VM. There is no shared controller memory.
    env = {k: os.environ[k] for k in ["PATH", "HOME", "USER", "LOGNAME", "LANG", "TMPDIR"] if k in os.environ}
    events = []
    vm = subprocess.Popen(["./host"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
    worker = None
    try:
        worker = subprocess.Popen(["node", HERE / "worker.mjs", volume], env=env, stdin=vm.stdout,
                                  stdout=vm.stdin, stderr=subprocess.PIPE, bufsize=0)
        vm.stdout.close()
        vm.stdin.close()
        until = time.monotonic() + 300
        with selectors.DefaultSelector() as watch:
            watch.register(worker.stderr, selectors.EVENT_READ)
            while True:
                require(watch.select(max(0, until - time.monotonic())), "Boot handshake timed out")
                line = worker.stderr.readline(2048)
                if not line:
                    break
                event = json.loads(line)
                require(len(events) < 3, "Unexpected extra event")
                events.append(event)
                if event["event"] == "boot":
                    require(len(events) == 1 and event["last"] == expected and event["id"] == volume,
                            "The VM presented a different checkpoint.")
                    print("Boot", event["boot"], expected, flush=True)
                elif event["event"] == "cut":
                    require(len(events) == 2 and point and point == event["phase"], "Unexpected fault boundary")
                    vm.send_signal(signal.SIGUSR1)
                    print("Interrupt", point, event["written"], "of", event["length"], "bytes", flush=True)
                elif event["event"] == "held":
                    # Closing the worker pipes does not tell a virtio console
                    # to power off. Never wait for an idle guest on rejection.
                    require(point and len(events) == 3 and events[1]["event"] == "cut"
                            and event["step"] == "cut" and event["acknowledged"] == events[1]["sequence"],
                            f"Recovery held at {expected} ({event['step']}, {event['reason']}, "
                            f"{event['acknowledged']} acknowledged). No automatic retry.")
                else:
                    require(event["event"] == "finished", "Invalid terminal event")
        agent_exit = worker.wait(timeout=10)
        kinds = [event["event"] for event in events]
        require(kinds == (["boot", "cut", "held"] if point else ["boot", "finished"]),
                "Unexpected worker exit before the VM completed")
        host_exit = vm.wait(timeout=10)
        if point:
            require((host_exit, agent_exit) == (86, 2),
                    f"Unconfirmed VM power cut ({host_exit}, {agent_exit}, {kinds})")
        else:
            target = "ALREADY_SEALED" if expected == "SEALED" else "LOCAL_BEHAVIOR_OBSERVED"
            require((host_exit, agent_exit) == (0, 0)
                    and events[-1]["status"] == target, f"Recovery held ({host_exit}, {agent_exit}, {kinds})")
        return dict(boot=events[0], outcome=events[1], vmExit=host_exit, workerExit=agent_exit)
    finally:
        for proc in [vm, worker]:
            if proc and proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)


def verify_boots(turns):
    require(len(turns) == 4 and len({t["boot"]["boot"] for t in turns}) == 4
            and len({t["boot"]["id"] for t in turns}) == 1, "Boot or device identity reused incorrectly")
    for i, (phase, cut) in enumerate(STAGES):
        t = turns[i]
        start, outcome = t["boot"], t["outcome"]
        require(start["last"] == phase and start["skipped"] == int(i >= 1)
                and start["repaired"] == int(i == 2), "Unexpected journal recovery")
        if cut:
            require(t["vmExit"] == 86 and t["workerExit"] == 2 and outcome["phase"] == cut
                    and 0 < outcome["written"] == outcome["length"] // 2
                    and outcome["sequence"] + i == turns[i + 1]["boot"]["records"],
                    "Unexpected prefix or extra attempt")
        else:
            require(t["vmExit"] == t["workerExit"] == 0
                    and outcome["status"] == ("ALREADY_SEALED" if i == 3 else "LOCAL_BEHAVIOR_OBSERVED")
                    and outcome["records"] == turns[3]["boot"]["records"], "Sealed campaign changed")


def qualify(out):
    volume = new_disk()
    disk = Path("state.raw")
    original = disk.stat()
    files = [KERNEL, Path("boot.iso"), Path("host"), Path("client"), HERE / "worker.mjs"]
    pins = [sha(p) for p in files]
    turns = []
    for phase, point in STAGES:
        require(os.path.samestat(original, disk.stat()) and [sha(p) for p in files] == pins,
                "The VM disk or pinned runtime changed")
        turns.append(boot(volume, phase, point))
        if phase == "GENERATED":
            sealed = sha(Path("issue/result.json"))
    verify_boots(turns)
    require(sealed == sha(Path("issue/result.json")), "Sealed report changed")
    for name in ["local-issue.bundle", "result.json", "paused.json"]:
        shutil.copyfile(Path("issue") / name, out / name)
    replay = json.loads(run("node", TRIAL, "replay", out))
    result = json.loads((out / "result.json").read_bytes())
    paused = json.loads((out / "paused.json").read_bytes())
    require(result["notices"] == 1 and result["recovery"]["interrupted"] == 1
            and result["recovery"]["deadline"] == paused["deadline"]
            and result["tasks"][1]["client"]["requestId"] == paused["tasks"][1]["client"]["requestId"]
            and result["tasks"][1]["client"]["agentExecutionConfirmed"]
            and len(result["runs"]) == 4 and result["runs"][3]["attempt"] == 2
            and result["runs"][2]["rejected"] == "INTERRUPTED"
            and result["runs"][3]["restored"] == result["stopped"][0]["checkpoint"]
            and len(result["tasks"][1]["revisions"]) == 2
            and replay["testSha"] == result["integration"]["testSha"]
            and not any((Path("issue/operator") / name).exists() for name in
                        ("journal", "replica", "cursor.json", "witness.json"))
            and not Path("issue/operator/client.pem").exists(), "Unexpected recovery or duplicate work")
    report = dict(kind="changeplane.local-vm-recovery", version=1, evidence="synthetic",
                  decision="EXERCISE", kernelSha256=pins[0], isoSha256=pins[1], resultSha256=sealed,
                  diskSha256=sha(disk), clientSha256=pins[3], workerSha256=pins[4],
                  boots=turns, replay=replay, journal="linux-virtio-block", model="macOS-on-device",
                  limitation="VM hard stops only. Host Git, model, private transcripts and signer survived.")
    (out / "vm-report.json").write_text(json.dumps(report, indent=2) + "\n")
    print("Replay matched", replay["testSha"])


def main():
    os.umask(0o077)
    require(len(sys.argv) == 2, "Supply one new private output directory")
    out = Path(sys.argv[1]).absolute()
    out.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(dir=out) as lab:
        before = Path.cwd()
        try:
            os.chdir(lab)
            build()
            qualify(out)
        finally:
            os.chdir(before)


if __name__ == "__main__":
    main()
