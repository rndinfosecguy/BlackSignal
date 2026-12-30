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

**Settings → Storage** shows database size, raw data size, filesystem free space and inodes for the data and temp volumes.

## What affects performance most

1. **Storage latency and IOPS.** Cold statistics, sorts and reindex passes are disk-bound. A local SSD changes seconds into milliseconds.
2. **Dataset size and content volume.** Everything scales with indexed bytes and the FTS index, not just row count. Large `secrets_detail` payloads make the `pastes` table much bigger.
3. **Reindexing cost.** A full pass reads every file, runs detection on up to the first 200 KB and writes FTS rows. Comprehensive reindex and purge are slower than incremental runs.
4. **`INDEX_WORKERS`.** More workers help when file reads are I/O-bound, but too many on a small VM increase contention.
5. **RAM and OS cache.** With enough RAM the OS caches the small indexes used by filters, stats and duplicate sorting.

**In short:** storage latency and RAM page cache determine query speed; CPU and `INDEX_WORKERS` determine indexing speed and concurrency. A fast CPU will not rescue slow storage, and extra cores will not make a single SQLite query faster.

## Search and filter indexes

Large-database search uses several narrow indexes:

- `idx_meta_first_seen_fts` and the stored `paste_meta.fts_rowid` let broad full-text searches page in first-seen order without materialising every match.
- `idx_pastes_id_filter` covers a paste id plus source, content type, triage state, secrets flag and first-seen. Search text combined with filters resolves from this index instead of reading wide paste rows.
- `idx_pastes_modified_id` covers the incremental reindex mtime lookup so a scheduled run does not scan the wide paste rows before processing files.
- `idx_pastes_source_first` and `idx_pastes_content_type_first` support filtered paging.

Exact indicator filters use the `paste_indicators` value index for medium
values. Very common indicator values switch to the metadata first-seen walk.
Search text combined with one exact indicator chooses between the indicator
index and the first-seen walk based on the match counts, avoiding a full FTS
match list on cold storage.

Grouped results and broad priority or duplicate sorts test FTS membership
through `paste_meta.fts_rowid` while walking their order index. This lets them
stop after a page instead of materialising every matching id. Group counts use
the covering filter index so they do not read wide paste rows for every match.

A fast purge creates the order and covering indexes on the empty database before the initial index pass, so they are maintained during indexing instead of built again afterwards. When a populated database is missing an index, the background maintenance phase builds it while holding the SQLite write lock. The build reserves the index pipeline, so scheduled reindex runs are skipped and manual requests return 409 until it finishes. Saved-search evaluation also waits for the build. The loading screen reports index-by-index progress during this phase. Until a covering index exists, search uses the previous plan and can be slower. Watch the logs for:

```text
Built filter order indexes: ...
```

The incremental reindex logs its mtime load time:

```text
Loaded N stored mtimes in X.XXs
```

A cold first search can still be slower while the FTS and paste pages are loaded from disk. Warm searches are much faster.

## Saved search evaluation

Saved searches run as background counts.

- One existing saved search is evaluated after each indexing run.
- New or edited saved searches are evaluated as pending entries.
- Evaluation pauses while indexing runs.
- Counts are cached and never calculated in the request path.
- Broad saved searches can take seconds in the background on a large database.
- Many saved searches mean existing counts update over several indexing runs.

Saved search evaluation does not change triage state and does not hold the write lock for the full count.
