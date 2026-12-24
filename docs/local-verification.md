# Verify two local evidence sets

Run from trusted, reviewed source. Use two independent sets of [local result inventories](result-inventories.md) for the **same** saved delivery and distinct target IDs. The operator supplies a SHA-256 pin through a trusted channel after reviewing the rules, scope and input hashes. A digest alone cannot authenticate a producer or tell you whether a GitHub head is still current. Keep signed deployments on the existing monitor with its independent trust file. This command refuses signed plans and a configured runtime trust file.

## Try it offline

```sh
umask 077
dir=$(mktemp -d)
pin=$(node --input-type=module - "$dir" <<'JS'
import { bundle, suite } from './examples/factory-retry/local-inputs.mjs'
console.log(bundle(process.argv[2],suite(true)[0].inputs,false))
JS
)
node bin/changeplane.js local-verify "$dir" "$pin" --format text
```

The example reports INVESTIGATE, two checks and zero model requests. Exit 0 means no signal in these samples, 1 means investigate and 2 means incomplete or unavailable. Each JSON report contains the original criteria, signals, gaps and head bindings in manifest order. Review findings and missing criteria independently. Human acceptance, GitHub checks and merge authority are unchanged. MCP retains its original read-only outcome and monitor operations. It cannot launch a local helper.

For your own data, create a private directory with subdirectories `0` and `1`, each containing delivery.json, checks.json, before.json and after.json in that order. Write manifest.json with exactly `{"version":1,"isolate":false,"packets":[[...],[...]]}`. Each inner array holds the four lowercase SHA-256 strings over exact file bytes in the order above. Set isolate to true for two separate Node scans using private pipes. Each file is limited to 4 MiB. The reader rechecks all pins after both scans. Refresh the snapshot and pin on revision, policy, plan, evidence or delivery change. Keep the runtime and any helper outside untrusted checkouts.

## Optional on-device priority

Rules prioritize attempts per intent, breaking ties by smaller volume. Turn off suggestions immediately by omitting the mode or using `--mode rules`. The original single-set outcome command remains available. There is no automatic installation, network provider, key or automatic retry.

On a supported Mac with Swift and an already available SystemLanguageModel, build the helper **from reviewed sources** once. Store the binary and persistent state in a private operator-owned directory. Keep the reviewed digest separate from the binary in operational use. For the synthetic example only, initialize them together.

```sh
state=$(mktemp -d)
swiftc community/local-priority.swift -o "$state/helper"
export CHANGEPLANE_LOCAL_STATE="$state"
export CHANGEPLANE_LOCAL_HELPER="$state/helper"
export CHANGEPLANE_LOCAL_HELPER_SHA256=$(shasum -a 256 "$state/helper" | cut -d' ' -f1)
node bin/changeplane.js local-verify "$dir" "$pin" --mode apple --format text
```

Only the eight counts of intents, attempts, observations and windows are sent over stdin. No text, answers, paths, identifiers, tools, credentials or saved session reach the model. A stateless session returns one ordering bit. The helper is started with an empty environment under a macOS network, write and fork denial. Incompatible hardware or runtime, changed binary, refusal, invalid protocol, duplicate output or timeout uses rules when full checks are possible. An OS model weight identifier is unavailable. Requalify after platform changes.

A private state directory allows one outstanding suggestion and one attempt per manifest pin. The controller syncs a reservation before dispatch. Never rotate the directory or reserialize a manifest to retry a failed attempt. A stranded busy directory or uncertain marker requires operator inspection. Run with rules only, check that any prior helper has ended, and retain the reservations. Do not clear live locks. Retire the private directory only after the pins are retired. SIGINT or SIGTERM cancels active child work. Limits are 512 input bytes, 128 output bytes, eight seconds for the helper, ten seconds per isolated scan and no retries. State stores only the pin and marker bytes. These guarantees assume local storage and one operator-owned state directory.

`--mode auto` is also opt-in. Supply CHANGEPLANE_LOCAL_PROFILE and CHANGEPLANE_LOCAL_PROFILE_SHA256 from an independently reviewed calibration, otherwise auto uses rules. The JSON schema is `{ "schema":1, "helperHash":"…", "inline":{"selectionMs":[…],"scanMs":[…]}, "isolated":{"selectionMs":[…],"scanMs":[…]} }`. Use a matching helper, machine, workload and scan mode with at least three development observations of each timing. Auto requires twice the largest suggestion time to be below the smallest observed upper bound on a displaced scan. Only the time before the first finding could improve. Both mandatory scans always run. The operator must requalify before enabling a profile. Do not use holdout labels to tune it.

## Synthetic benchmark

On macOS with local Python 3, Go, Git, Node 22.18+ and Swift already installed, use a fresh output name.

```sh
python3 -I examples/factory-retry/local-benchmark.py --apple output-local-new
```

Use `--rules` to disable Apple. The launcher requires the macOS sandbox to deny network to the process tree, tests rejection locally and compiles only local sources. The benchmark invokes the same helper directly under that inherited sandbox. It uses a separate state directory for each independent benchmark arm and repetition. There is no host VM test. The held-out workloads have a separate oracle. Manifest, policy and development calibration are pinned before measurement. Check readiness-th.md and verify SHA256SUMS from inside the output directory. Keep the directory private and remove it when the review ends. Cost examples use synthetic integer microdollars. They do not establish actual invoice savings.
