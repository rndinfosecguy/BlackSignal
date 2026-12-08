# Indexing

## Sources

The indexer walks each top-level source folder under `raw_pastes/`.

- Source name is the folder name.
- Only regular files directly inside a source folder are indexed.
- Files under 32 bytes are skipped.
- Files are read up to 512 KB; detection scans up to 200 KB by default.
- FTS content is capped at 50,000 characters.

## Reindex modes

The Config tab and `POST /api/reindex` support:

### Standard

Default 200 KB detection limit. Fast, and suitable for routine runs.

### Comprehensive

No detection size limit. Re-scans large files and resets the `fully_scanned` flag for files that fit. This can take much longer.

### Purge

Drops the paste, FTS and triage tables and rebuilds from raw files.

- Triage state is lost.
- LLM suggestions are cleared and must be regenerated with a new triage run.
- Duplicate groups are rebuilt during indexing.
- Triage audit events are kept and become historical.
- LLM usage history is kept.
- Use only when a full rebuild is intended.

### Offline purge for large databases

Dropping the paste and FTS tables is proportional to database size. On a multiple GB database the `purging database` phase can take minutes because SQLite walks every page to free it.

Deleting the database file is constant time:

```bash
./purge.sh
```

The script stops the stack, removes `data/pastes.db` together with its WAL and shared-memory files, then starts it again. Settings, reports, credentials and `raw_pastes/` are kept. The app recreates the schema and runs a full reindex. Use `./purge.sh --yes` for unattended runs.

The in-app Purge remains useful for smaller databases because it keeps the service running. On an instance that runs in Docker, Config → Maintenance also shows **Fast purge and restart**, which performs the same file deletion and restart from the web UI. It is guarded by a typed `PURGE` confirmation, shows a countdown, and reloads the page when the backend answers. It is only shown when `fast_purge` is available (`/.dockerenv` or `FAST_PURGE=1`).

## Automatic reindexing

The scheduler runs a standard reindex at the configured interval. Incremental runs skip files whose modification time has not changed.

The `docker-compose.yml` default is 86400 seconds (daily). The Config tab can lower it, with a minimum of one hour.

Useful environment variables:

- `REINDEX_INTERVAL`
- `INDEX_WORKERS`

`INDEX_WORKERS=4` is a reasonable starting point for 2-4 vCPUs. Set it to `0` for single-threaded file processing.

## Duplicate and metadata maintenance

The indexer maintains:

- `paste_meta`: content hash, priority, first_seen copy and triage-stale flag
- `content_groups`: duplicate-group sizes
- `paste_secret_types`: normalized secret-type membership
- `paste_indicators`: hashed detection values used by investigation pivots
- triage auto-copy from identical content

Startup backfills missing metadata in small background batches. The indicator backfill processes only pastes marked `has_secrets=1`, resumes after a restart and skips detection payloads over 2 MB.

## Progress

`GET /api/index-status` returns the current phase and progress. The UI blocks data requests while indexing and switches back automatically when it finishes.
