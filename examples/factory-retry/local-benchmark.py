"""macOS offline qualification. Run only from reviewed sources."""
import errno
import hashlib
import json
import os
from pathlib import Path
import platform
import resource
import socket
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
POLICY = "(version 1)(allow default)(deny network*)"


def run(args, **kwargs):
    return subprocess.run(args, check=True, timeout=kwargs.pop("timeout", 120), capture_output=True, **kwargs).stdout.decode().strip()


def denied():
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", 9)) in (errno.EPERM, errno.EACCES)


def main():
    if sys.platform != "darwin" or len(sys.argv) != 3 or sys.argv[1] not in ("--apple", "--rules"):
        raise SystemExit("Use macOS with local tools. Specify --apple or --rules and a new output directory.")
    if os.getenv("LOCAL_BENCH_STAGE") != "protected":
        keep = {"PATH": os.environ["PATH"], "LOCAL_BENCH_STAGE": "protected", "GOPROXY": "off",
                "GOTOOLCHAIN": "local", "GOSUMDB": "off", "GOTELEMETRY": "off", "GOENV": "off",
                "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}
        os.execve("/usr/bin/sandbox-exec", ["sandbox-exec", "-p", POLICY, sys.executable, "-I", *sys.argv], keep)
    if not denied():
        raise SystemExit("Network block not verified. Nothing scheduled.")
    os.umask(0o077)
    dest = Path(sys.argv[2]).resolve()
    dest.mkdir(mode=0o700)
    os.chdir(ROOT)
    if (ROOT / ".git").exists():
        sha = run(["git", "rev-parse", "HEAD"])
        run(["git", "diff", "--quiet", "HEAD", "--", "open-source", "community", "examples/factory-retry", "bin", "src/lib"])
    else:
        receipt = json.loads((ROOT / "SOURCE.json").read_bytes())
        for name, value in receipt["files"].items():
            if hashlib.sha256((ROOT / name).read_bytes()).hexdigest() != value:
                raise SystemExit("Source hash mismatch")
        sha = receipt["commit"]
    with tempfile.TemporaryDirectory(prefix="lab-", dir=dest) as temp:
        work = Path(temp)
        os.environ.update(HOME=temp, TMPDIR=temp + "/", GOCACHE=str(work / "go"))
        run(["go", "build", "-buildvcs=false", "-o", str(work / "search"), "local_search.go",
             "journal.go", "campaign.go", "agent.go"], cwd=HERE / "vm")
        apple = "NOT_REQUESTED"
        if sys.argv[1] == "--apple":
            try:
                run(["/usr/bin/swiftc", "-module-cache-path", str(work / "swift"),
                     "community/local-priority.swift", "-o", str(work / "advisor")])
                apple = "PROBE"
            except (OSError, subprocess.SubprocessError):
                apple = "BUILD_UNAVAILABLE"
        info = dict(commit=sha, os=platform.mac_ver()[0], arch=platform.machine(), cpus=os.cpu_count(),
                    ram=run(["sysctl", "-n", "hw.memsize"]), node=run(["node", "-v"]), go=run(["go", "version"]),
                    apple=apple, model="SystemLanguageModel.default", modelBuild="UNKNOWN",
                    networkProfile=POLICY, loopbackProbe="DENIED", date=time.strftime("%Y-%m-%d"),
                    helperSource=hashlib.sha256((ROOT / "community/local-priority.swift").read_bytes()).hexdigest())
        (dest / "environment.json").write_text(json.dumps(info, indent=2))
        cpu = resource.getrusage(resource.RUSAGE_CHILDREN)
        start = time.monotonic()
        subprocess.run(["node", str(HERE / "local-run.mjs"), str(dest), str(work)], check=True, timeout=1600)
        now = resource.getrusage(resource.RUSAGE_CHILDREN)
        usage = dict(seconds=time.monotonic()-start, childUserSeconds=now.ru_utime-cpu.ru_utime,
                     childSystemSeconds=now.ru_stime-cpu.ru_stime)
        (dest / "usage.json").write_text(json.dumps(usage))
    run([sys.executable, "-I", str(HERE / "local-report.py"), str(dest)])
    print("Local results written. Check readiness-th.md and SHA256SUMS.")


if __name__ == "__main__":
    main()
