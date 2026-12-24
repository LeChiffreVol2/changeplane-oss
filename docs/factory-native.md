# Stop an on-device client and resume one issue with two local PRs

This optional Mac qualification uses Apple Foundation Models on the developer's machine. It creates a synthetic issue in a new Git repository, two private clones, two local pull request refs and a combined test commit. It exercises the [factory reader](factory-local.md) and the existing team and evidence evaluators. It uses no hosted model or GitHub connection. Git transport is restricted to local files. Automatic recovery at login requires a separate operator command.

## Run on a supported Mac

Use a trusted copy of ChangePlane, Node 22.18+, Git with `merge-tree --write-tree`, a Swift compiler with Foundation Models and an already available on-device system model. The client has no model tools. If the model is unavailable the run stops. There is no cloud fallback. These steps need access to the local system model service.

```sh
umask 077
lab="$(mktemp -d)"
swiftc -module-cache-path "$lab/cache" examples/factory-retry/native-client.swift -o "$lab/client"
node examples/factory-retry/native-trial.mjs start "$lab/issue" "$lab/client"
```

Expect `PAUSED_AFTER_ACK`. The supervisor has already terminated the waiting Swift process with SIGKILL after the client restored its transcript and acknowledged the request. The API task may also require correction. Check the number of notices and the exact original heads. The supervisor exits too. Keep the absolute lab path if you use a new terminal.

```sh
node examples/factory-retry/native-trial.mjs resume "$lab/issue" "$lab/client"
node examples/factory-retry/native-trial.mjs replay "$lab/issue"
```

Run resume once within the original 15-minute window. A new process reads the same bounded transcript, request and signed checkpoint. The controller checks the client binary digest, assignment, Git heads, clean workspaces, local state and request identity before claiming the turn. The controller limits each task to two repair attempts. It records a new execution receipt only for a changed revision. A failed behavior test holds the issue even when execution is confirmed.

In the default `start` mode the controller creates an exclusive claim before inference and removes its disposable signing key from disk at that point. A second invocation cannot start another writer. A crash during generation or an ambiguous result after the claim requires inspection. The local OS user controls the exercise, including the signing process. Receipts are local observations. Independent hardware attestation remains outside this trial.

## Recover a repair from disk

Use `start-durable` with the reviewed tool-free client. Choose a private local disk that survives restarts. Avoid temporary storage, shared folders and synchronization services. The durable option also requires a trusted Python 3 on PATH for the POSIX file lock and macOS media flush. It uses only the standard library in isolated mode.

```sh
umask 077
lab="$HOME/Library/Application Support/ChangePlane/retry-$(uuidgen)"
mkdir -p "$lab"
printf '%s\n' "$lab"
swiftc -module-cache-path "$lab/cache" examples/factory-retry/native-client.swift -o "$lab/client"
node examples/factory-retry/native-trial.mjs start-durable "$lab/issue" "$lab/client"
node examples/factory-retry/native-trial.mjs resume "$lab/issue" "$lab/client"
```

Save the printed path. Recovery starts at the durable `PAUSED_AFTER_ACK` checkpoint. If setup stopped earlier, inspect that lab with the operator. After an interruption set `lab` to the same path in a new terminal and use the original trusted runtime. For automatic recovery, see the next section before running `resume`. For manual recovery, inspect the checkpoint first.

```sh
node examples/factory-retry/native-trial.mjs status "$lab/issue" "$lab/client"
node examples/factory-retry/native-trial.mjs recover "$lab/issue" "$lab/client"
node examples/factory-retry/native-trial.mjs replay "$lab/issue"
```

| Last durable observation | Recovery behavior |
| --- | --- |
| READY | Recheck the original assignment, client, exact heads and transcripts. |
| IN_FLIGHT or STREAMING | Count the interrupted attempt. Discard partial output. Restore the last complete transcript if an attempt remains. |
| GENERATED | Reuse the saved proposal and transcript. Rerun checks without model inference. |
| APPLYING | Reconcile the exact old and new file, index, commit and ref states. Unexpected changes block writes. |
| FINALIZING | Finish the paired evidence files, deterministic test merge, bundle and report. |
| SEALED | Read the result. The campaign cannot restart. Replay is available for successful trials. |

Both attempts share the original 15-minute deadline. Downtime counts. A changed binary, moved folder, unexpected Git lock, clock rollback past the last record, bad signature or loss of both copies of a journal entry blocks recovery. If a writer is alive, wait for exit. Never delete a lock to force progress. Exit 2 requires inspection. A held result has exit 1 and needs review.

The [version 2 journal](../community/factory-recovery.js) publishes two copies of each signed record before advancing two cursors. The writer flushes data before rename, synchronizes directory entries and requests a full media flush on macOS. A surviving client or Git writer inherits the kernel lock. The [controller](../examples/factory-retry/native-recovery.mjs) reserves each attempt before inference. Keep older campaigns on their original trusted runtime. Offline replay accepts completed v1 and v2 reports.

`status` reports `pendingRepair` without changing the journal. A missing or truncated copy can be restored only when its surviving bytes match a prefix of the verified sibling. At least one cursor must match the last signed record or its immediate predecessor. A conflict, a gap or two incomplete cursors requires operator inspection. Recovery ignores private temporary files and validates the complete chain before repairing anything. A sealed result also binds the replay bundle for a successful trial. The copies share a disk. A coordinated rollback of the entire volume or loss of that disk is outside this guarantee. Clients with external side effects require separate reconciliation.

The disposable signer stays in the private operator directory until sealing. An expired or incomplete campaign may retain it. Attempt folders and journal entries can contain transcripts and proposals. Remove the private lab after inspection and export of the three replay files. Never publish the lab.

## Resume at the next macOS login

For the durable Retry exercise only, run these steps **after** `start-durable` and **before** `resume`. Keep the runtime, lab and signed-in account on a trusted local disk accessible at login. The original Node executable, Git, Python 3 and on-device model must still be available. Use absolute physical paths. The launcher searches for tools in `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin` and `/bin`.

```sh
node examples/factory-retry/native-login.mjs prepare "$lab/issue" "$lab/client"
node examples/factory-retry/native-login.mjs arm "$lab/issue" "$lab/client"
node examples/factory-retry/native-trial.mjs resume "$lab/issue" "$lab/client"
```

`prepare` prints the property list for inspection. `arm` creates one user LaunchAgent in `~/Library/LaunchAgents` and prints the campaign digest and deadline. Save the digest for removal. It does not start a second worker. At the next graphical login the [launcher](../examples/factory-retry/native-login.mjs) uses a clean environment, checks the pinned campaign and takes the existing lock. The same deadline applies across reboots. There is no periodic poll, pre-login service or cloud fallback. A normal launcher exit, including a hold, removes the matching login file. A completed campaign returns `ALREADY_SEALED` on repeat invocation. If macOS blocks the item or files are unavailable, inspect the lab and use the manual recovery procedure above.

Check `status` and `result.json` after login. To cancel the login item or remove it after a normal foreground completion, use the digest printed by `arm` before deleting the lab. This leaves the original evidence and any active process alone.

```sh
node examples/factory-retry/native-login.mjs disarm "$lab/issue" "$lab/client" "$campaign"
```

### Reproduce a crash

In a new durable trial replace the first `resume` command with the following command. The [fault driver](../examples/factory-retry/native-crash.mjs) sends SIGKILL to its own child and itself after observing nonempty model output. Expect exit 137 on macOS. Continue with `status` and `recover` above.

```sh
node examples/factory-retry/native-crash.mjs resume "$lab/issue" "$lab/client" STREAMING
```

To interrupt again after generation, use the same driver with `recover` and `GENERATED` in place of `resume` and `STREAMING`. The automated tests also interrupt source replacement, Git publication, verification and evidence recording.

For a disk-write exercise, choose `IN_FLIGHT_CURSOR_PARTIAL` instead of `STREAMING`. The driver exits after the first half of the temporary cursor write. The attempt is already reserved. A fresh `status` should see `IN_FLIGHT` and pending cursor repair. Other points include `GENERATED_REPLICA_PARTIAL`, `SOURCE_PARTIAL`, `INDEX`, `SNAPSHOT_PARTIAL`, `RESULT_PARTIAL` and `SEALED_WITNESS_PARTIAL`. Only a stage actually reached by the trial can be interrupted. Run `node --test community/factory-native.test.js` to exercise these boundaries with a deterministic peer.

## Power off a Linux VM during journal writes

This optional [VM exercise](../examples/factory-retry/vm/run.py) runs the same synthetic issue, client and two local PRs. Linux PID 1 owns the only copies of the signed recovery log on a disposable 32 MiB virtio disk. The Mac runs the on-device model and the trusted operator code with the signing key, original transcript, workspaces, lease and last acknowledged record digest. Each boot starts a fresh host adapter. Linux initiates recovery over a private serial channel. The Mac remains powered on.

Use an Apple silicon Mac with hardware virtualization, Swift, Python 3, Go 1.22 or newer, Node 22.18+, Git and an available Apple Foundation Models system model. The harness expects the local arm64 LinuxKit kernel at `/Applications/Docker.app/Contents/Resources/linuxkit/kernel`. It reads only that file from Docker Desktop. It does not start Docker, attach an existing disk, share host directories or configure a network device. Compilation uses the installed toolchains, no Go modules or download. The ad hoc virtualization entitlement applies to the temporary launcher.

Run from a trusted runtime directory. Choose a new private local output directory outside synchronized storage.

```sh
umask 077
out="$HOME/changeplane-vm-$(uuidgen)"
python3 -I examples/factory-retry/vm/run.py "$out"
node examples/factory-retry/native-trial.mjs replay "$out"
```

The driver creates a read-only boot ISO and a new raw disk. It checks the disk identity, kernel, ISO, host executable, adapter and client between boots. Expect four distinct Linux boot IDs with the same volume ID. The driver starts each VM and requests a hard stop only on the two selected writes. It never sends a command to rerun an agent or invokes manual recovery.

| Boot | What to verify in `vm-report.json` |
| --- | --- |
| 1 · NEW | After an acknowledged reservation, interrupt the primary STREAMING write halfway. Exit 86 means Virtualization.framework reported the guest forcibly stopped. |
| 2 · IN_FLIGHT | Skip the incomplete slot and charge the interrupted attempt. Restore the last complete transcript. Interrupt the second copy of GENERATED halfway after flushing the first. |
| 3 · GENERATED | Verify the signed history and host acknowledgement before repairing the partial sibling. Reuse the saved proposal. Check both heads and the combined source and seal the result. |
| 4 · SEALED | Return ALREADY_SEALED with the same record count and result digest. No new turn or Git revision is permitted. |

The [guest](../examples/factory-retry/vm/init.go) writes the first half of a record, flushes it and continues writing that prefix until the [hypervisor launcher](../examples/factory-retry/vm/boot.swift) takes power away. This creates a repeatable incomplete record without assuming a specific torn sector size. The guest never acknowledges the interrupted write. The [adapter](../examples/factory-retry/vm/worker.mjs) blocks until the VM acknowledges the exact digest or the channel closes. The existing two attempts and 15-minute deadline still apply. A rollback past the host acknowledgement, unexpected volume or invalid signature stops the exercise. There is no fallback to a host journal.

The driver removes its temporary private disk, source workspaces and client session on exit. Keep the four exported files together. The VM report is a local observation. Replay checks the Git graph and behavior independently. It cannot recreate an earlier power event or authenticate a model. This rehearsal covers guest power loss with a surviving Mac, standard tool-free client and synthetic data. Physical host power loss, arbitrary repository workloads, external client side effects and unattended service operation still need separate qualification. It installs no startup item.

If the worker stops outside a requested cut, the driver terminates the disposable guest and fails the run. A hold reports the last local step, error class and acknowledged record count. Check local model availability for a client error and free disk space for an I/O error. For a validation error, inspect the trusted runtime and boot inputs. Keep the run classified as incomplete. Another invocation starts an independent exercise with a new disk.

For offline storage tests without the model or virtualization, run the following from the runtime directory.

```sh
cd examples/factory-retry/vm
GOTOOLCHAIN=local GOPROXY=off go test journal.go journal_test.go
```

## Stop the controller and agent together

The [whole guest exercise](../examples/factory-retry/vm/power.py) moves the Retry controller, agent process, assignment, signer, signed records, acknowledgement digests and Git objects into the same disposable Linux VM. This is a bounded implementation of the synthetic Retry task. The standard Node controller and Swift transcript exercise above remain separate. No login job is installed.

Use an Apple silicon Mac with the same kernel, virtualization, Swift, Python, Go, Git and Node prerequisites as the disk exercise above. From a trusted runtime, choose a fresh private output directory outside synced storage.

```sh
umask 077
out="$HOME/changeplane-guest-$(uuidgen)"
python3 -I examples/factory-retry/vm/power.py both "$out"
node examples/factory-retry/vm/guest-replay.mjs "$out/search/guest.json"
node examples/factory-retry/vm/guest-replay.mjs "$out/apple/guest.json"
```

Choose `search` for a run with no inference service. The [agent](../examples/factory-retry/vm/agent.go) synthesizes JavaScript from 16 possible retry strategies, using call counts for overlapping requests, success, failure and a synchronous exception. Choose `apple` to start the search from a four-bit hint generated by Apple Foundation Models. This requires an available on-device model. The [inference process](../examples/factory-retry/vm/inference.swift) on macOS takes no repository context, uses a fixed prompt, has no tools or saved transcript and is killed at both stops. The Apple system model runs outside Linux. The agent selects and tests a candidate inside Linux in both modes.

The [guest](../examples/factory-retry/vm/guest.go) runs the [controller](../examples/factory-retry/vm/campaign.go) as PID 1. It starts a separate agent with UID 65534 and private pipes. The agent checks that the raw disk is inaccessible. The first two PR heads are a prepared API change and a deliberately failing web change. The agent repairs only the web task. No forge, remote refs, paid service or network device is involved.

Each mode uses a new disk and four independent boots with the same kernel, immutable boot image and volume. The host starts each VM, monitors the serial port and requests a hard stop. It never passes a recovery stage, prior answer or job to Linux. The in-guest journal determines the next operation. Boot waits one second for virtual clock granularity and still rejects clock rollback and expired work. A restarted attempt uses the original request, examples and 15-minute deadline. At most two attempts can start.

1. In Apple mode deliberately drop the first response and require another request on the same pipe, reusing one inference process. The guest limits response recovery to 80 seconds per field. Interrupt the first STREAMING record after the primary prefix is flushed. The controller challenges the live agent over its pipes after the partial write. At the matching response the launcher forcibly stops the guest while it continues writing the prefix. The driver reads the stopped disk to check the incomplete prefix, empty replica and missing footer.
2. Charge the unfinished attempt. Interrupt the second GENERATED copy after the complete primary and partial replica are on disk. Require a new challenge response and verify the exact tear on the stopped disk.
3. Verify the signed chain and witnesses before repairing the replica. Consume the stored proposal without starting a third agent. Write the repaired Git graph once and seal. Git objects are stored as exact preimages in the signed guest journal.
4. Boot again and require an unchanged hash of the entire sealed disk. On a fifth boot use only a damaged clone with the final record removed. The remaining witness must cause a hold before any write.

Each output folder contains `guest.json`, `issue.bundle`, `replay.json` and `negative.json`. The [offline verifier](../examples/factory-retry/vm/guest-replay.mjs) checks the exercise key, signatures, pinned verifier and test sources, request, attempts, parentage and all Git object bytes. It runs Git fsck and the existing independent Node tests on the negative control, both final heads and their combined revision. An additional [negative test](../examples/factory-retry/vm/guest-negative.mjs) requires rejection of 15 modified reports. Use the matching runtime for replay. The program never checks out or executes arbitrary bundle contents. The exercise produces no merge, approval, deployment, outcome or human acceptance.

If a run holds, stop using that output as completion evidence. For a boot or spawn error inspect the local virtualization and boot toolchain. For a model error check on-device availability. For a verification error inspect clock, disk and runtime integrity. Starting the driver again creates a new exercise. Private working disks including the disposable signing seed are removed on normal driver exit.

These are controlled guest cuts during deliberate partial record writes. The Mac and its storage stay powered. Full loss or rollback of the disk including all witnesses, host failure, arbitrary clients with external side effects, physical sector tear behavior and unattended production operation remain unqualified. The public key travels with the exercise report. Replay can check internal consistency but cannot attest the original host or recreate the power event.

For the journal and campaign tests without virtualization or a model, run the following in `examples/factory-retry/vm`.

```sh
GOTOOLCHAIN=local GOPROXY=off go test journal.go journal_test.go campaign.go agent.go campaign_test.go
```

## What the test measures

- **Issue 1** requires the correct HTTP retry classification and a shared pending request with a fresh retry after settlement.
- **PR 1** contains only `api.mjs`. The model supplies a status classifier. A separate check compares each integer status from 100 through 599 with the expected six values.
- **PR 2** contains only `web.mjs`. The first prompt intentionally requests a negative control that sends duplicate requests. A measured failure drives the next prompt. The prompts include programming guidance. The runner checks shared results, successful settlement, rejection and subsequent recovery.
- **Integration** creates `refs/changeplane/test-merge/1` from the two passing heads and runs the separate [reviewer scenario](../examples/factory-retry/holdout.mjs) on those exact sources. The main branch stays at the issue and policy commit. No merge, deployment, acceptance or closure occurs.

The [Swift client](../examples/factory-retry/native-client.swift) proposes code. The [controller](../examples/factory-retry/native-trial.mjs) validates a narrow source vocabulary and only writes the named file in the disposable repository. The [behavior harness](../examples/factory-retry/native-checks.mjs) runs a bounded child with an empty environment and Node permissions enabled. These constraints are specific to the two exercises. Never use this as a sandbox for arbitrary repository code or point it at an existing customer repository. Only run a trusted client executable and inspect trusted evidence directories.

## Review evidence without the model

A completed trial writes `paused.json`, `result.json` and `local-issue.bundle`. Copy just those three files to an empty private directory for replay. Retain the remaining lab files only as long as needed. They include client transcripts and private request state. A paused trial also contains the temporary local signer. Keep the directory out of Git and shared storage.

```sh
node examples/factory-retry/native-trial.mjs replay /absolute/path/to/evidence
```

The replay creates an empty temporary Git object store, verifies the local bundle, checks the two heads and combined parents, compares recorded checkpoint identities, and reruns each recorded behavior test and the combined scenario. It needs the same trusted exercise code. It does not invoke Swift. `LOCAL_BEHAVIOR_REPLAYED` describes the observed source behavior. Authorship and process termination cannot be proven by the bundle alone.

## Local record on 2026-12-12

The first Linux VM exercise replayed the combined sources at `5096d0b`. After deferring replica repair until host signature verification, the second replayed at `952c17f`. A packaged run at `0bff78f` stopped on boot two with a guest exit timeout. The original worker failure was undetermined. After adding immediate cleanup and bounded diagnostics, a fresh run replayed at `131e6b1`. Each completed campaign used four Linux boots, two guest hard stops, one diagnosis request and one changed web revision. The fourth boot preserved the sealed result. These runs used a virtual block device and a separate on-device model on the host.

Two version 2 trials used a real on-device client and an isolated APFS disk image. At each simulated disk interruption the controller was killed and the backing image was cloned **before** clean detach. The next process mounted the captured copy at the same path. The host stayed on. A temporary user-session launchd job exercised `RunAtLoad` once and was removed. These trials do not establish physical power-loss durability, actual logout and login behavior, or recovery of an external agent with side effects.

| Trial | Observation |
| --- | --- |
| Cursor write interrupted | The mounted copy contained a reserved attempt and stale cursors. The launchd job ran the second attempt from the original checkpoint. Both heads passed at test commit `965336f`. |
| Interrupted streaming and six disk captures | The first turn stopped after 14 bytes. The next signed proposal survived a half-written replica. Recovery continued across source, index, snapshot, result and final cursor interruptions. The combined test passed at `411a5a0`. Two more starts returned `ALREADY_SEALED` with unchanged output. |

Both trials kept one original request, one web revision and pending human acceptance. The independent offline replay recovered the same Git heads and test commits.

The first durable trial reached combined commit `d066eb2`. In a separate trial the controller killed the on-device client after 13 bytes of partial output. The operator detached and remounted the temporary APFS image, then repeated the remount with the writer at `2204afb` and the local PR still at `41a465d`. The API head `f0bdf36` and web head `2204afb` passed the test merge `435f450`. There was one notice and one web revision. The trials used different scenario digests. Each replay requires the corresponding harness. The exercise covers abrupt process death and clean remounts. Power loss during a physical disk write, automatic boot recovery and live PRs remain unqualified.

The qualification ran with macOS 27.0.1 on Apple silicon, Swift 6.4, Node 22.18.0 and Git 2.54.0. In the completed run the API head was `74159f7`. The web client acknowledged a single request at `e71010e`. Process 5557 was killed, then process 6374 loaded the same transcript digest. Its first proposal at `21e2e0b` still returned a new promise without storing it. The second proposal at `2d865c3` passed. Both heads passed the combined scenario at `1a6ec6a`. Local main remained at `9d7f84f`. A duplicate resume was refused.

Earlier development trials stopped on incomplete protected-path settings, an incorrect return type, unsupported proposal syntax and a missing pending assignment. The test harness and feedback changed between those trials. A failed trial was never granted another attempt beyond its bound. Output varies across guided runs. Success rates and unattended operation on a live forge remain unmeasured.

Run `node --test community/factory-native.test.js` for deterministic protocol checks. They use a local test peer with actual process termination and never invoke the on-device model. A live client integration still needs an independently trusted runner, real PR state and confirmation by the task owner.
