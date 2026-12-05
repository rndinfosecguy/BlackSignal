# Hardware and performance

Sizing depends mainly on raw paste volume and the resulting SQLite/FTS index, not on the number of users.

During development and testing, BlackSignal runs on a VM with 4 vCPU and 6 GB RAM for about 10,000 pastes.

| Tier | Typical dataset | CPU | RAM | Disk |
|---|---|---|---|---|
| Minimum | up to ~10k pastes, <1 GB DB | 2 vCPU | 2 GB | 10 GB SSD |
| Recommended | ~100k pastes, multi-GB DB | 4 vCPU | 8 GB | 50-100 GB SSD/NVMe |
| Large | 1M+ pastes, tens of GB | 8+ vCPU | 16-32 GB | NVMe, 2-3x data size |

## What matters

- **Disk:** local SSD or NVMe. This is the biggest factor for SQLite query speed, especially cold queries, FTS searches and large sorts. Avoid NFS, SMB and VM shared folders for `raw_pastes/` or `data/`; random I/O and SQLite temp sorts can be 10-100x slower there.
- **RAM:** extra memory becomes OS page cache. The app uses a small SQLite page cache, so the OS cache is what keeps warm queries and the dashboard fast.
- **CPU:** mainly affects reindexing, content detection, concurrent readers and UI responsiveness. A single SQLite query is single-threaded, so extra vCPUs do not make one query faster.
- **Free space:** budget at least 2-3x the raw paste size for the database, FTS indexes, temporary sort files and reindex headroom.
- **Temp storage:** large statistics and FTS sorts use the temp filesystem. A slow `/tmp` can make otherwise indexed queries slow.

The Config tab shows database size, raw data size, filesystem free space and inodes for the data and temp volumes.

## What affects performance most

1. **Storage latency and IOPS.** Cold statistics, sorts and reindex passes are disk-bound. A local SSD changes seconds into milliseconds.
2. **Dataset size and content volume.** Everything scales with indexed bytes and the FTS index, not just row count. Large `secrets_detail` payloads make the `pastes` table much bigger.
3. **Reindexing cost.** A full pass reads every file, runs detection on up to the first 200 KB and writes FTS rows. Comprehensive reindex and purge are slower than incremental runs.
4. **`INDEX_WORKERS`.** More workers help when file reads are I/O-bound, but too many on a small VM increase contention.
5. **RAM and OS cache.** With enough RAM the OS caches the small indexes used by filters, stats and duplicate sorting.

**In short:** storage latency and RAM page cache determine query speed; CPU and `INDEX_WORKERS` determine indexing speed and concurrency. A fast CPU will not rescue slow storage, and extra cores will not make a single SQLite query faster.
