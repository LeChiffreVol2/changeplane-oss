# ChangePlane Open Source

**Keep GitHub. Let agents ship.**

Check whether a pull request did what the issue asked. Two retries can look identical in CI while only one saves a duplicate order. [Compare the saved outcomes](https://changeplane-oss.vercel.app/) or run the same kind of check on your machine.

[Download the source archive](https://changeplane-oss.vercel.app/editions/55c1789bc121b58520af8ddcc76bae6a73a3336b/changeplane-community-0.4.1.tar.gz) · [SHA-256](https://changeplane-oss.vercel.app/editions/55c1789bc121b58520af8ddcc76bae6a73a3336b/SHA256SUMS) · [Installation guide](https://changeplane-oss.vercel.app/downloads/)

Use Node.js 22.18+ and an empty folder. The examples run offline without npm installation, a model key, GitHub Actions or an account. Apache-2.0 allows personal and commercial use, including private repositories.

## Use the GitHub Action

Already have an assessment workflow? Replace the assessment step's `uses` value in a reviewed pull request. Keep the `/community` path and the complete public commit SHA.

```yaml
- uses: LeChiffreVol2/changeplane-oss/community@80f3f998214738729d4265b20264aa590bbda1fc
  id: assessment
  with:
    token: ${{ github.token }}
    pull-request: ${{ inputs.pull-request }}
```

### First setup

1. Copy the [consumer workflow](examples/changeplane-community.yml) into `.github/workflows/changeplane-community.yml` in your repository. Set `workflows: [CI]` to the display name of your existing CI workflow. Use a runner with Node 24 Action support.
2. Configure `.changeplane.json` on the trusted default branch. In the example below, **Behavior** is the exact CI job name. Change it and the workflow path to match your project. Keep any existing checks and protected paths. Have a person review both files in a configuration PR.
3. After merge, open **Actions → ChangePlane Open Source → Run workflow** on the trusted default branch. Enter one open PR number. Alternatively, the template runs when the selected CI workflow completes with a linked PR. If no unique PR can be identified, use manual dispatch.

```json
{
  "protectedPaths": { "requireApproval": ["infra/**"], "block": ["secrets/**"] },
  "evidence": {
    "requiredChecks": [
      { "name": "Behavior", "appSlug": "github-actions", "workflowPath": ".github/workflows/ci.yml" }
    ]
  }
}
```

Keep only `contents: read`, `pull-requests: read`, `checks: read` and `actions: read`. Use the calling repository's built-in token. No checkout, personal token, model key or private upstream access is needed. If your organization restricts public Actions, request approval for the [pinned source](https://github.com/LeChiffreVol2/changeplane-oss/tree/80f3f998214738729d4265b20264aa590bbda1fc/community) or use the offline examples below. Runner time and GitHub reads belong to the caller. Use local evaluation to avoid workflow runs.

Read `steps.assessment.outputs.decision` and the step summary. The JSON `assessment` can contain private paths. Treat it as untrusted data and keep it out of logs. The result is advisory. Keep required CI and human review in place. The Action cannot publish Guard, repair code, accept delivery or merge.

| Decision | Next step |
| --- | --- |
| `EVIDENCE_SATISFIED` | Confirm the reported head is still current and follow your review process. |
| `REVIEW_REQUIRED` | Review protected files or finish the missing or failed checks. |
| `BLOCKED` | Resolve the policy conflict and assess the new revision. |
| `UNAVAILABLE` | Check read permissions, PR association and the default-branch policy, then reassess. |

### Generate configuration with the CLI

For `init`, download the [setup kit](https://raw.githubusercontent.com/LeChiffreVol2/changeplane-oss/ed519950b1526de30f307990dda6aa0a8d973fcf/kits/0a3fd7034473e0a978d1edd0cb271ba789c3ab35/changeplane-community-0.4.1.tar.gz) and [its own checksum](https://raw.githubusercontent.com/LeChiffreVol2/changeplane-oss/ed519950b1526de30f307990dda6aa0a8d973fcf/kits/0a3fd7034473e0a978d1edd0cb271ba789c3ab35/SHA256SUMS) into a new empty folder. Verify the archive before extraction. The kit SHA-256 is `a56756258dba48a83f969eee9d148839bbb4d5b5e51c085f0d96aa98227fe123`. Stop on any mismatch.

```sh
shasum -a 256 -c SHA256SUMS
tar -xzf changeplane-community-0.4.1.tar.gz
cd changeplane-community-0.4.1
node bin/changeplane.js runtime
node bin/changeplane.js init OWNER/REPO --dry-run --format text
```

Confirm the kit source revision is `0a3fd7034473e0a978d1edd0cb271ba789c3ab35`. Use authorized read access to your own repository for discovery. Select the job with the owner and follow `docs/community.md`. The CLI leaves conflicting workflows untouched. Older downloads keep their original Action references, so migrate existing configurations using the step above. The optional Team observer has separate access requirements. Leave coordination off for this setup.

## Verify the download

The following instructions use the offline edition linked at the top. Keep the two downloads in separate folders. They share a filename and have different checksums.

Download the archive and checksum file to the same new directory. Check the archive hash in that directory and compare it with the value below before extracting.

```sh
shasum -a 256 changeplane-community-0.4.1.tar.gz
```

| Release detail | Verified value |
| --- | --- |
| Archive SHA-256 | `17f34b74e6abede86d943649a40aaa72bea80d23928a444edffad57102c9a661` |
| Runtime 0.4.1 | `72a2a188be27e5b8f23cff130ac152d407a0a855` |
| Documentation revision | `55c1789bc121b58520af8ddcc76bae6a73a3336b` |

Stop if the hash differs. Extract the verified archive and confirm that `sourceRevision` matches the runtime above. The documentation revision appears in `SOURCE.json`.

```sh
tar -xzf changeplane-community-0.4.1.tar.gz
cd changeplane-community-0.4.1
node bin/changeplane.js runtime
```

## Try two saved pull requests

```sh
node bin/changeplane.js evaluate examples/community/satisfied.json
node bin/changeplane.js evaluate examples/community/failed.json
```

The first returns `EVIDENCE_SATISFIED` and exits 0. The second deliberately returns `REVIEW_REQUIRED` and exits 1. Inspect the missing evidence before accepting a change. A person accepts delivery and GitHub controls merging.

## Work with your agent

Give your agent the absolute path to the verified folder. Start with `skills/changeplane/SKILL.md` and the local CLI. For read-only MCP setup, see `docs/community.md`. Open `docs/README.md` for the full guide index. Try `node examples/factory-retry/evidence-run.mjs` to inspect a synthetic retry.

The [Action metadata](community/action.yml) and [license](LICENSE) are public. The full CLI source is in each verified archive. Local evaluation works independently. Keep credentials, private reports and vulnerability details out of public issues.

The [original distribution](https://github.com/LeChiffreVol2/changeplane-oss/pull/1) remains available for reproducibility. The offline edition preserves the original runtime and workflow bytes.
