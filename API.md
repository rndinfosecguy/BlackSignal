# BlackSignal API

Current version: **1.37.0**

The API is same-origin only - there is no CORS support. Browsers must reach it through the same host/port as the SPA (or a reverse proxy); `curl` and other non-browser clients are unaffected.

All endpoints require authentication with the session cookie set by `/api/auth/login` or HTTP Basic credentials, except `/api/auth/*` and `/api/health`.

Terms such as detection type, indicator and pivot are defined in the [glossary](docs/glossary.md).

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/openapi.json` | Raw OpenAPI schema (machine-readable) |
| GET | `/api/docs` | Swagger UI - interactive API explorer |
| GET | `/api/redoc` | ReDoc - clean scrollable API docs |
| GET | `/api/pastes` | Paginated/searchable list. Params: `q`, `source` (repeatable), `content_type` (repeatable), `has_secrets`, `secret_type` (repeatable, OR), `indicator_type` (repeatable), `indicator_value` (repeatable, paired with `indicator_type`), `triage_status` (repeatable, OR), `stale=true` (changed since triage), `sort=priority|duplicates` (default newest), `page`, `per_page`, `group_by` (source or content_type), `date_from` (YYYY-MM-DD), `date_to` (YYYY-MM-DD). Grouped responses include `matched_total` for the full filtered set alongside `total` for the top groups. With `q`, result snippets are centered on an FTS match and include `snippet_terms` for highlighting; metadata-only matches keep the normal snippet |
| GET | `/api/pastes/export` | Export search results as CSV or JSON. Params: same as `/api/pastes` (except `page`, `per_page`, `sort`) + `ids` (repeatable exact paste ids) + `format=csv\|json` (default csv) + `include_content=true\|false` (default false) + `date_from`, `date_to`. Includes triage columns and honours the triage/stale filters |
| GET | `/api/saved-searches` | List saved searches with cached match counts, new-match counts, last evaluation time and last error |
| POST | `/api/saved-searches` | Create a saved search. Body: `{ "name": "...", "filters": { ... } }` where filters use the same fields as the Pastes view |
| PATCH | `/api/saved-searches/{id}` | Rename or replace the filters of a saved search. Replacing filters resets its cached counts until the next background evaluation |
| DELETE | `/api/saved-searches/{id}` | Delete a saved search |
| GET | `/api/pastes/{id}` | Full paste content + detected secrets + triage state, `duplicate_count`, and auto-triage provenance. Optional `q` returns `search_terms`: the surface words or phrases matched by FTS5 in the content (stemming and tokenizer aware) for detail highlighting. Detection JSON over 2 MB is returned as `secrets_detail: null` with `secrets_detail_truncated: 1` until the background compaction pass rebuilds the row |
| GET | `/api/pastes/{id}/related` | Identical-content copies of a paste. Params: `page`, `per_page` (default 50, max 200). Returns `{ total, page, per_page, total_pages, results: [{ id, filename, source, first_seen }] }` and excludes the current paste |
| GET | `/api/indicators/pastes` | Exact indicator pivot. Params: `type`, `value` (max 512 chars), `page`, `per_page` (default 50, max 200). Returns the same paginated metadata shape as `/api/pastes/{id}/related` |
| GET | `/api/indicators/status` | Legacy indicator backfill status: `{ ready: bool, cursor: N }`. New and changed pastes are indexed immediately; `ready: false` means older rows are still being backfilled |
| PATCH | `/api/pastes/{id}/triage` | Update triage for one paste. Body: `{ "status"?: "new"\|"reviewed"\|"false_positive"\|"escalated", "note"?: "..." }`. Reviewer is taken from the session. Returns `{ triage_status, triage_note, triage_reviewer, triage_updated_at, triage_auto, triage_source }` |
| POST | `/api/pastes/{id}/triage/identical` | Apply one decision to every paste with the same content hash. Body: `{ "status": "...", "note"?: "..." }`. Returns `{ updated: N, batch_id }` |
| POST | `/api/triage/bulk` | Start a bulk triage of every paste matching the supplied filters. Body: `{ "status": "...", "note"?: "...", "filters": { "q", "source", "content_type", "has_secrets", "secret_type", "indicator_type", "indicator_value", "triage_status", "stale", "date_from", "date_to" } }`. Returns `{ status: "started", batch_id, total }`. Returns 409 while indexing or when another bulk run is active |
| POST | `/api/triage/selected` | Apply one triage decision to an explicit list of paste ids. Body: `{ "ids": ["..."], "status": "...", "note"?: "..." }` (max 200 ids). Returns `{ updated, processed, batch_id }`. Returns 409 while indexing or when another triage run is active. The batch is undoable through the normal batch undo endpoint |
| GET | `/api/triage/bulk/status` | Bulk triage progress: `{ running, current, total, updated, batch_id, status, note, error, cancelled, started_at, finished_at }` |
| POST | `/api/triage/bulk/cancel` | Stop the current bulk run after the batch in progress. Applied changes remain undoable |
| GET | `/api/pastes/{id}/triage/history` | Triage audit events for one paste, newest first. Optional `?limit=` (default 100, max 1000). Returns `{ events: [...] }` with old/new state, actor, source, `undoable`, `historical` and `content_changed` |
| GET | `/api/triage/activity` | Recent triage activity. Optional `?limit=` (default 100, max 1000), `?source=` (`manual`, `reset`, `identical`, `auto_identical`, `llm_accept`, `auto_llm`, `undo`, `bulk`), `?group_by=run\|paste\|event` (default `paste`), `?since_days=` (default 90, `0` = all time), `?before_id=` (next-page cursor from `next_before_id`) and `?snapshot_id=` (grouped paging snapshot from the first page). Returns `total`, the full matching row count (batch runs and single events in `run` mode, distinct pastes in `paste` mode, events in `event` mode) on the first page and `null` when `before_id` is supplied, plus `next_before_id` for loading older rows and `snapshot_id` for grouped paging. In `run` mode events sharing a nonempty `batch_id` collapse into one row with `event_count`, `paste_count`, `first_at`, `last_at`, `actor_count`, `old_status_count`, `new_status_count` and `active_event_count`; unbatched events stay individual rows. In `paste` mode returns the latest event per paste plus `event_count`, `first_at`, `last_at`; in `event` mode returns one row per event. Events that predate the current paste row (for example after a purge) or whose paste no longer exists have `historical: true` and are not undoable |
| GET | `/api/triage/batches/{batch_id}/events` | Expand one batch into its audit events, newest first. Optional `?limit=` (default 1000, max 2000) and `?before_id=` (next-page cursor from `next_before_id`). Returns `{ events: [...], next_before_id }` |
| POST | `/api/triage/events/{id}/undo` | Undo one event when it is still the latest decision for its paste. Returns `{ event_id, paste_id, restored, content_changed }` |
| POST | `/api/triage/batches/{batch_id}/undo` | Undo every still-applicable event in a batch. Returns `{ batch_id, undone, skipped, content_changed }` |
| GET | `/api/triage/audit` | Audit trail info: `{ events, oldest, newest, retention_days }`. `retention_days: 0` means keep forever |
| POST | `/api/triage/audit/retention` | Set the audit retention window. Body: `{ "retention_days": 365 }`; `0` keeps forever. Prunes older events immediately and returns `{ events, oldest, newest, retention_days, pruned }` |
| POST | `/api/pastes/{id}/triage/suggestion/accept` | Apply the stored LLM suggestion through the normal triage path. Returns the updated triage state |
| DELETE | `/api/pastes/{id}/triage/suggestion` | Dismiss the stored LLM suggestion for one paste |
| GET | `/api/stats` | Filter-aware counts (pastes/secrets/passwords/sources) plus triage counts (`unreviewed`, `reviewed`, `false_positive`, `escalated`, with `*_all` totals). Params: same filter params as `/api/pastes` (no pagination), including `stale` |
| GET | `/api/triage/insights` | Global triage breakdown. Returns `{ sources: [{ source, total, untriaged, reviewed, false_positive, escalated }], types: [{ type, total, reviewed, false_positive, escalated }] }`. Cached until triage or indexing changes |
| GET | `/api/sources` | Source distribution. Optional: `?content_type=` |
| GET | `/api/types` | Content-type distribution. Optional: `?source=` |
| GET | `/api/secret-types` | Detected secret categories with counts. Optional: `?source=`, `?content_type=` |
| GET | `/api/index-status` | Indexer progress: `{ running, current, total, phase }` |
| GET | `/api/indexer-info` | Scheduler info: `{ interval_seconds, next_run, running, fast_purge }`. `fast_purge` is true when the instance runs in Docker or `FAST_PURGE=1` is set. The interval is persisted in `data/settings.json` and survives restarts. |
| POST | `/api/indexer-info` | Update auto-index interval. Body: `{ "interval_seconds": N }` (minimum 3600) |
| POST | `/api/reindex` | Trigger a manual re-index. Accepts `?mode=standard` (default), `?mode=comprehensive` (no size limit), or `?mode=purge` (clear DB + full reindex). Returns 409 when an index run is active |
| POST | `/api/purge/fast` | Fast purge for large databases. Deletes the database file and restarts the backend, then reindexes. Requires Docker (or `FAST_PURGE=1`). Returns `{ status, mode }`; 403 when unavailable and 409 while an index run is active |
| GET | `/api/db-stats` | Database stats: `{ db_size_bytes, paste_count, raw_pastes_size_bytes, raw_files_total, indexable_files_count, triage_events_count, triage_audit_retention_days, data_disk, temp_disk }` - `indexable_files_count` mirrors the indexer walk; `raw_files_total` is recursive. `data_disk`/`temp_disk` contain `total_bytes`, `free_bytes`, `used_bytes`, `free_percent`, `inodes_total`, `inodes_free` |
| GET | `/api/version` | App version: `{ version: "1.37.0" }` |
| GET | `/api/health` | Unauthenticated health probe. Returns `200` with `{ "status": "ok" }` when the database is reachable, or `503` with `{ "status": "error" }` when database access fails. Responses include `Cache-Control: no-store` |
| GET | `/api/last-reindex` | Last reindex result: `{ indexed, deleted, skipped, total, finished_at, duration_seconds, last_attempt_at, last_error? }` or `{}` if none. Counts are from the last **successful** run; failure details are included without discarding them. |
| POST | `/api/auth/login` | Sign in. Body: `{ "username": "...", "password": "..." }` - sets the session cookie |
| GET | `/api/auth/session` | Session state: `{ authenticated: bool, username }` |
| POST | `/api/auth/logout` | Clear the session cookie |
| GET | `/api/llm/config` | Whether LLM features are enabled and the configured models: `{ configured, report_model, triage_model }` |
| POST | `/api/llm/models` | Update the report and triage model IDs. Body: `{ "report_model": "...", "triage_model": "..." }`. Either field can be sent alone. Returns the updated config |
| GET | `/api/llm/key` | Masked key preview: `{ key_preview: "sk-or-v1-...abcd" }` (empty if unset) |
| POST | `/api/llm/key` | Set the OpenRouter key. Body: `{ "key": "sk-or-v1-..." }` |
| DELETE | `/api/llm/key` | Remove the stored OpenRouter key |
| POST | `/api/llm/triage/auto-preview` | Recount candidates for selected categories and threshold. Body: `{ "run_id": "...", "categories": ["false_positive"], "min_confidence": 0.9 }`. Returns `{ categories, selected: { groups, pastes, conflicts } }` |
| POST | `/api/llm/triage/auto-apply` | Apply selected suggestion categories from a finished triage run. Body: `{ "run_id": "...", "categories": ["false_positive"], "min_confidence": 0.9 }`. Returns `{ applied_groups, applied_pastes, skipped_groups, candidate_groups, candidate_pastes, conflicts, categories, batch_id, paste_ids }` |
| GET | `/api/llm/usage` | Tracked LLM usage. Optional `?days=N` (default 30). Returns `{ window_days, totals: { today, days_7, days_30, all, month }, features, models, daily, runs, budget }`. Cost fields come only from OpenRouter's `usage.cost`; `unknown_cost_calls` counts calls without a reported cost. `budget` contains `monthly_budget_usd`, `month_cost_usd`, `percent`, `warn`, `over` |
| POST | `/api/llm/budget` | Set or clear the monthly budget warning. Body: `{ "monthly_budget_usd": 5 }`, or `null`/blank to disable. Warn-only, never blocks runs |
| POST | `/api/llm/summarize/{id}` | Analyze one paste. Returns `{ summary: "<rendered markdown>", analysis: {...}\|null, structured: bool, report_id, usage }` |
| POST | `/api/llm/report` | Start a batch report for the filtered pastes. Same filter params as `/api/pastes/export` |
| GET | `/api/llm/report-status` | Report progress: `{ running, current, total, phase, final_report, error, usage }` |
| POST | `/api/llm/report-cancel` | Cancel an in-progress report |
| POST | `/api/llm/triage` | Start a triage suggestion run over the filtered pastes. Params: same filters as `/api/pastes/export` plus `limit` (default 100, max 500). Returns `{ status, total, run_id }` |
| GET | `/api/llm/triage-status` | Triage run progress: `{ running, current, total, phase, error, cancelled, cached, suggested, run_id, usage, auto_preview, auto_min_confidence, auto_applied_groups, auto_applied_pastes, auto_applied_categories, auto_batch_id, auto_run_id }` |
| POST | `/api/llm/triage-cancel` | Cancel an in-progress triage suggestion run |
| GET | `/api/llm/report-download` | Backward-compatible alias: newest archived batch report as a ZIP |
| GET | `/api/reports` | List archived LLM reports: `{ reports: [{ id, type, created_at, title, paste_count?, risk_level?, risk_score?, cost_usd?, cost_known_calls?, cost_unknown_calls?, cost_cached_calls?, total_tokens? }] }` |
| DELETE | `/api/reports` | Purge every archived report: `{ deleted: N }` |
| GET | `/api/reports/{id}` | One report: `{ meta, markdown, analysis }` (`analysis` is the structured result, or `null`) |
| GET | `/api/reports/{id}/download` | Download one report - single → `.md`, batch → `.zip` |
| DELETE | `/api/reports/{id}` | Delete an archived report |

Triage values are stored and returned as `new`, `reviewed`, `false_positive` and `escalated`. The UI displays `escalated` as **Needs action**.

Example - export CSV with source and date range:

```bash
curl -u admin:PASSWORD \
  "http://localhost:9090/api/pastes/export?format=csv&source=pastebin&source=github&date_from=2026-11-01&date_to=2026-11-21"
```

## Exact indicator filters

Use repeated `indicator_type` and `indicator_value` parameters. The two lists are
paired by order.

```text
/api/pastes?indicator_type=aws_key&indicator_value=AKIA...
```

- At most 20 indicator pairs are accepted per request. More pairs return
  `400` instead of being silently ignored.
- Multiple indicator pairs combine with AND.
- The same parameters are supported by `/api/pastes`, `/api/stats`,
  `/api/pastes/export`, `/api/llm/triage` and the `filters` object of
  `/api/triage/bulk`.
- Values are hashed with the same function used by the indicator pivot index.

## Saved searches

`POST /api/saved-searches` stores a filter definition:

```json
{
  "name": "GitHub AWS keys",
  "filters": {
    "q": "AKIA",
    "sources": ["github"],
    "secretTypes": ["aws_key"],
    "triageStatuses": ["new"]
  }
}
```

Filter keys match the Pastes view: `q`, `sources`, `types`, `secretTypes`,
`indicators` (an array of `{ "type": "...", "value": "..." }`),
`triageStatuses`, `stale`, `hasSecrets`, `sort`, `groupBy`, `dateFrom` and
`dateTo`.

Saved-search behavior:

- At least one filter or search term is required in the UI.
- Counts are cached and evaluated in the background.
- One existing saved search is evaluated after each indexing run.
- New or edited searches are evaluated as pending entries.
- Failed evaluations set `last_error` and are retried after a short backoff.
  They do not block other pending entries.
- Counts are never calculated in the request path.
- `last_run_at`, `last_attempt_at`, `last_match_count`, `last_new_count` and
  `last_error` are read-only result fields.
- Changing filters through `PATCH` resets the cached counts.
- A malformed search query is rejected with `400` when the saved search is
  created or updated.
- `hasSecrets` is honored for both `true` and `false` during evaluation. The
  Pastes view can only apply the `true` state; a saved search with
  `hasSecrets: false` is API-only and is blocked from Apply in the UI.
- If SQLite is busy, saved-search writes return `503` with a `Retry-After`
  header instead of a generic server error.

## Selected triage and export limits

- `POST /api/triage/selected` accepts at most 200 paste ids. It returns `409`
  while indexing or when another triage run is active.
- `/api/pastes/export?ids=...` accepts at most 500 ids and returns `400` above
  that limit.
- Selected triage creates one undoable audit batch.
- Selected export returns only the supplied paste ids and honours the normal
  export format and content options.
