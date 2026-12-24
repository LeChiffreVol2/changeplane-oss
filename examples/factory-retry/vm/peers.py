"""Power cuts of two synthetic, isolated protocol peers. No real clients."""
from pathlib import Path
import base64
import hashlib
import json
import os
import runpy
import signal
import sys
import tempfile
import time
import uuid

here = Path(__file__).resolve().parent
power = runpy.run_path(str(here / "power.py"))
require, run, sha, kernel, support = [power[k] for k in ("require","run","sha","kernel","support")]


def compile_guest():
    Path("root/dev").mkdir(parents=True)
    Path("root/proc").mkdir()
    Path("root").chmod(0o755)
    env = dict(os.environ, GOOS="linux", GOARCH="arm64", CGO_ENABLED="0", GOPROXY="off",
               GOSUMDB="off", GOTOOLCHAIN="local", GOCACHE=str(Path.cwd() / "go-cache"))
    run("go", "build", "-trimpath", "-o", "root/init", here / "peer_guest.go",
        here / "journal.go", here / "console.go", env=env)
    Path("root/init").chmod(0o555)
    run("swiftc", "-module-cache-path", str(Path.cwd() / "swift-cache"), here / "boot.swift", "-o", "host")
    run("codesign", "--force", "--sign", "-", "--entitlements", here / "vm.entitlements", "./host")


def trial(client):
    volume = hashlib.sha256(bytes.fromhex(support["new_disk"]())).hexdigest()
    pins = [Path("root/init"), kernel, Path("host")]
    runtime = hashlib.sha256("".join(sha(p) for p in pins).encode()).hexdigest()
    launch = dict(Client=client, Volume=volume, Head=sha(Path("root/init"))[:40], Runtime=runtime,
                  Deadline=int(time.time()*1000)+900000)
    Path("root/pin").write_text(json.dumps(launch))
    pins.append(Path("root/pin"))
    proof = [sha(p) for p in pins]
    boots = []
    cuts = []
    disk = Path("state.raw")
    prior = proof[-1]
    last = 0
    holds = []
    def prepare(**changes):
        cfg = dict(Client=client, Head=launch["Head"], Authorized=True, Prior=prior,
                   LastClock=last, Effect="present" if i>=4 else "absent")
        cfg.update(changes)
        Path("root/control").write_text(json.dumps(cfg))
        Path("boot.iso").unlink(missing_ok=True)
        run("hdiutil", "makehybrid", "-iso", "-o", "boot.iso", "root")

    def held(reason):
        before = sha(disk)
        proc = power["start"]("./host")
        try:
            require(power["line"](proc.stdout,time.monotonic()+45)=="CP HELD" and proc.wait(timeout=10)==0
                    and sha(disk)==before, "Failed hold with immutable disk: "+reason)
            holds.append(reason)
        finally:
            power["stop"](proc)
    for i, phase in enumerate(["BEFORE","ACK","STREAMING","APPLIED","DONE","DONE"]):
        require([sha(p) for p in pins] == proof, "Runtime changed")
        if i==2:
            for reason, overrides in [("revoked",dict(Authorized=False)), ("changed",dict(Head="0"*40)),
                                      ("clock",dict(LastClock=launch["Deadline"]+1)),
                                      ("uncertain",dict(Effect="unknown")), ("unauthenticated",dict(WrongKey=True)),
                                      ("replayed",dict(Prior=proof[-1]))]:
                prepare(**overrides)
                held(reason)
        prepare()
        vm = power["start"]("./host")
        try:
            deadline = time.monotonic()+60
            def read():
                return power["line"](vm.stdout, deadline).split()
            boot = read()
            require(boot[:2] == ["CP","BOOT"] and len(boot)==5, "No trusted boot")
            boots.append(str(uuid.UUID(boot[2])))
            require(int(boot[3])==[0,1,3,3,7,9][i] and int(boot[4])==int(i>=3), "Unexpected resume")
            msg = read()
            if i < 4:
                require(msg[:3]==["CP","CUT",phase] and int(msg[6])>1, "Missing joint cut")
                vm.send_signal(signal.SIGUSR1)
                require(vm.wait(timeout=10)==86, "Power cut not confirmed")
                n,size=int(msg[4]),int(msg[5])
                if phase=="STREAMING":
                    with disk.open("rb") as f:
                        f.seek(power["PAGE"]+3*power["STRIDE"]+power["PAGE"])
                        actual=f.read(size)
                    require(0<n==size//2 and actual[n-1] and not any(actual[n:]), "Expected torn write")
                cuts.append(dict(point=phase,bytes=n,length=size,exit=vm.returncode,
                                 peerAlive=True,resumeAt=[1,3,3,7][i]))
            else:
                require(msg[:2]==["CP","DONE"] and vm.wait(timeout=10)==0,"Unfinished")
                if i==4:
                    sealed=sha(disk)
                require(sha(disk)==sealed,"Repeated effect")
        finally:
            power["stop"](vm)
        committed = [base64.b64decode(x) for x in power["records"]()]
        require(len(committed)==[1,3,3,7,9,9][i],"Missing durable tail")
        prior = hashlib.sha256(committed[-1]).hexdigest()
        last = json.loads(committed[-1])["Body"]["Clock"]
    rows=[json.loads(base64.b64decode(x))["Body"] for x in power["records"]()]
    phases=[r["Phase"] for r in rows]
    require(len(set(boots))==6 and phases==["QUEUED","STARTED","ACKNOWLEDGED","STARTED",
            "ACKNOWLEDGED","STREAMING","EXECUTED","REVISION","SEALED"],"Bad receipt chain")
    require(rows[-1]["Revision"]==msg[2] and rows[-1]["Clock"]<=launch["Deadline"],"Bad descendant")
    with disk.open("r+b") as f:
        f.seek(30*1024*1024)
        require(f.read(40).decode()==msg[2],"Bad applied marker")
        f.seek(power["PAGE"]+power["STRIDE"]+10)
        f.write(b"XX")
        f.flush()
        os.fsync(f.fileno())
    prepare()
    held("corrupt")
    disk.unlink()
    Path("boot.iso").unlink()
    return dict(client=client, realClient="NOT_RUN",boots=boots,cuts=cuts,phases=phases,
                starts=phases.count("STARTED"),effects=phases.count("EXECUTED"),head=msg[2],
                blocked=holds, runtime=runtime,corrupt="HELD",sealed=sealed)


def main():
    os.umask(0o077)
    require(len(sys.argv)==2 and kernel.is_file(),"Supply a new private directory on the local VM host")
    dest=Path(sys.argv[1]).absolute()
    dest.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(dir=dest) as scratch:
        before=Path.cwd()
        try:
            os.chdir(scratch)
            compile_guest()
            for client in ("codex-peer","claude-peer"):
                result=trial(client)
                (dest/(client+".json")).write_text(json.dumps(result,indent=2))
                print(client,len(result["cuts"]),result["corrupt"],flush=True)
        finally:
            os.chdir(before)


if __name__=="__main__":
    main()
