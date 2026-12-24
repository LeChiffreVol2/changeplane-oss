# ChangePlane Open Source

**Keep GitHub. Let agents ship.**

Check whether a pull request did what the issue asked. Two retries can look identical in CI while only one saves a duplicate order. [Compare the saved outcomes](https://changeplane-oss.vercel.app/) or run the same kind of check on your machine.

[Download the source archive](https://changeplane-oss.vercel.app/editions/55c1789bc121b58520af8ddcc76bae6a73a3336b/changeplane-community-0.4.1.tar.gz) · [SHA-256](https://changeplane-oss.vercel.app/editions/55c1789bc121b58520af8ddcc76bae6a73a3336b/SHA256SUMS) · [Installation guide](https://changeplane-oss.vercel.app/downloads/)

Use Node.js 22.18+ and an empty folder. The examples run offline without npm installation, a model key, GitHub Actions or an account. Apache-2.0 allows personal and commercial use, including private repositories.

## Verify the download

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

This repository distributes reviewed archives. The source and license are inside the download. Workflow examples need separate access to their pinned Actions. Local evaluation works independently. Keep credentials, private reports and vulnerability details out of public issues.

The [original distribution](https://github.com/LeChiffreVol2/changeplane-oss/pull/1) remains available for reproducibility. This edition updates the guides and preserves the original runtime and workflow bytes.
