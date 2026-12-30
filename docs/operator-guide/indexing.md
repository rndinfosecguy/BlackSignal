# Indexing

## Sources

The indexer walks each top-level source folder under `raw_pastes/`.

- Source name is the folder name.
- Only regular files directly inside a source folder are indexed.
- Files under 32 bytes are skipped.
- Files are read up to 512 KB; detection scans up to 200 KB by default.
- FTS content is capped at 50,000 characters.

## Reindex modes

**Settings → Maintenance** and `POST /api/reindex` support:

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
- Saved search definitions are kept. Cached counts are recalculated in the background after the rebuild.
- User accounts and admin audit history are kept.
- LLM usage history is kept.
- Use only when a full rebuild is intended.

### Offline purge for large databases

Dropping the paste and FTS tables is proportional to database size. On a multiple GB database the `purging database` phase can take minutes because SQLite walks every page to free it.

Deleting the database file is constant time:

```bash
./purge.sh
```

The script stops the stack, preserves accounts, triage audit history and admin audit history in a protected purge marker, removes `data/pastes.db` together with its WAL and shared-memory files, then starts it again. Settings, reports, accounts, audit history and `raw_pastes/` are kept. Saved searches are stored in the database and are lost with it. The next startup recreates the schema, restores the preserved tables, records the purge in the admin audit log and runs a full reindex. Use `./purge.sh --yes` for unattended runs.

The in-app Purge remains useful for smaller databases because it keeps the service running. On an instance that runs in Docker, Settings → Maintenance also shows **Fast purge and restart**, which performs the same file deletion and restart from the web UI. It is guarded by a typed `PURGE` confirmation, shows a countdown, and reloads the page when the backend answers. It is only shown when `fast_purge` is available (`/.dockerenv` or `FAST_PURGE=1`).

## Automatic reindexing

The scheduler runs a standard reindex at the configured interval. Incremental runs skip files whose modification time has not changed.

The `docker-compose.yml` default is 86400 seconds (daily). **Settings → Maintenance** can lower it, with a minimum of one hour.

Incremental runs load the stored modification times before processing files. The cover index `idx_pastes_modified_id` keeps that lookup narrow. The scheduler logs:

```text
Loaded N stored mtimes in X.XXs
```

The first run after an upgrade can still be slower while that index is built in the background.

Useful environment variables:

- `REINDEX_INTERVAL`
- `INDEX_WORKERS`

`INDEX_WORKERS=4` is a reasonable starting point for 2-4 vCPUs. Set it to `0` for single-threaded file processing.

## Duplicate, metadata and saved-search maintenance

The indexer maintains:

- `paste_meta`: content hash, priority, first_seen copy, FTS rowid and triage-stale flag
- `content_groups`: duplicate-group sizes
- `paste_secret_types`: normalized secret-type membership
- `paste_indicators`: hashed detection values used by investigation pivots
- `saved_searches`: stored filter definitions and cached match counts
- triage auto-copy from identical content

Startup backfills missing metadata in small background batches. The indicator backfill processes only pastes marked `has_secrets=1`, resumes after a restart and skips detection payloads over 2 MB. The FTS rowid backfill maps existing FTS rows into `paste_meta` once.

One-time order and covering indexes are created on the empty database before the initial index pass after a fast purge, and built in the background when a populated database is missing them. The background build can scan the paste table, so it may take time on a very large database. Until the indexes exist, search uses the fallback plan.

A detector update that changes detected values without changing the set of secret types does not refresh existing `paste_indicators` rows on a full reindex. The pivot index is replaced only when the content hash or the type set changes. If pivots look stale after a detector update, purge and rebuild, or wait until the affected paste content changes.

Saved searches are evaluated in the background. One existing saved search is evaluated after each indexing run, and new or edited entries are picked up as pending. Counts are cached and never calculated in the request path.

## Progress

`GET /api/index-status` returns the current phase and progress. The UI blocks data requests while indexing and switches back automatically when it finishes.
