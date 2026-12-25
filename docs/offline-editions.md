# Offline editions

Start with the [public Git checkout](../README.md#try-it-in-one-minute). Record `git rev-parse HEAD` to reproduce your checkout. The public distribution keeps the runtime's original source identifier in [SOURCE.json](../SOURCE.json). No access to the upstream project is required. The runtime inventory covers the shipped kit files and current guide material, excluding the inventory itself, static website and historical archives.

The historical archives below predate the retry script and focused CLI examples. Use the current public Git checkout to reproduce the linked guides.

## Verify the download

For an offline transfer, choose **one** row. The files share a name. Save the archive and its own checksum in a fresh directory. Match the digest against a release record you already trust before extracting.

| Contents | SHA-256 |
| --- | --- |
| [Setup kit](../kits/0a3fd7034473e0a978d1edd0cb271ba789c3ab35/changeplane-community-0.4.1.tar.gz) · [Checksum](../kits/0a3fd7034473e0a978d1edd0cb271ba789c3ab35/SHA256SUMS) | `a56756258dba48a83f969eee9d148839bbb4d5b5e51c085f0d96aa98227fe123` |
| [Earlier offline guide](../editions/55c1789bc121b58520af8ddcc76bae6a73a3336b/changeplane-community-0.4.1.tar.gz) · [Checksum](../editions/55c1789bc121b58520af8ddcc76bae6a73a3336b/SHA256SUMS) | `17f34b74e6abede86d943649a40aaa72bea80d23928a444edffad57102c9a661` |
| [Original package](../changeplane-community-0.4.1.tar.gz) · [Release record](../SHA256SUMS) | `c2feeb339687da25cf82cd9c1d44821e2286292ae710c372134e3a38b41dbdf0` |

```sh
shasum -a 256 changeplane-community-0.4.1.tar.gz
```

Stop on any mismatch. After verification, use Node 22.18+ or 24.

```sh
tar -xzf changeplane-community-0.4.1.tar.gz
cd changeplane-community-0.4.1
node bin/changeplane.js runtime
node bin/changeplane.js evaluate examples/community/satisfied.json
```

Only the setup kit has the public assessment pin. Existing workflows need a [reviewed update](../README.md#use-the-github-action). The interactive retry walkthrough in the current Git checkout was added after these immutable archives.
