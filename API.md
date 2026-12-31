# BlackSignal API

Current version: **2.0.1**

The API is same-origin only - there is no CORS support. Browsers must reach it through the same host/port as the SPA (or a reverse proxy); `curl` and other non-browser clients are unaffected.

All endpoints require authentication with the session cookie set by `/api/auth/login` or HTTP Basic credentials, except the public auth endpoints (`/api/auth/login`, `/api/auth/session`, `/api/auth/logout`), `/api/health` and `/docs/oauth2-redirect`. Unauthenticated API requests return `401` without a browser auth popup.

## Authentication, roles and authorization

Accounts are stored in the SQLite `users` table. Roles are fixed:

| Role | Capabilities |
|---|---|
| `viewer` | Read workspace data and reports, manage own saved searches, change own password. No export, triage, undo, LLM or Settings. |
| `analyst` | Viewer plus export, single/identical/selected triage, single-event undo, and all LLM actions including auto-apply. No filter-based bulk triage, batch undo, report deletion, LLM configuration, Settings or user management. |
| `admin` | Analyst plus bulk triage, batch undo, report deletion, LLM configuration, Settings, reindex/purge, audit retention, user management and Admin audit access. |

Every API route has an explicit required capability. Unknown `/api` routes and missing capabilities are denied with `403`. A user flagged `must_change_password` can only call `POST /api/auth/password` until they choose a new password. The complete route-to-capability inventory is in [Permissions and role policy](docs/developer-guide/permissions.md).

Saved searches are personal to the authenticated user. All users share the same paste workspace and report archive. Administrators cannot disable or demote themselves, reset their own password through the user-management endpoint, or remove the last active Admin.

Terms such as detection type, indicator and pivot are defined in the [glossary](docs/glossary.md).

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/openapi.json` | Raw OpenAPI schema (machine-readable) |
| GET | `/api/docs` | Swagger UI - interactive API explorer |
| GET | `/api/redoc` | ReDoc - clean scrollable API docs |
| GET | `/api/pastes` | Paginated/searchable list. Params: `q`, `source` (repeatable), `content_type` (repeatable), `has_secrets`, `secret_type` (repeatable, OR), `indicator_type` (repeatable), `indicator_value` (repeatable, paired with `indicator_type`), `triage_status` (repeatable, OR), `stale=true` (changed since triage), `sort=priority|duplicates` (default newest), `page`, `per_page`, `group_by` (source or content_type), `date_from` (YYYY-MM-DD), `date_to` (YYYY-MM-DD). Grouped responses include `matched_total` for the full filtered set alongside `total` for the top groups. With `q`, result snippets are centered on an FTS match and include `snippet_terms` for highlighting; metadata-only matches keep the normal snippet |
| GET | `/api/pastes/export` | Export search results as CSV or JSON. Params: same as `/api/pastes` (except `page`, `per_page`, `sort`) + `ids` (repeatable exact paste ids) + `format=csv\|json` (default csv) + `include_content=true\|false` (default false) + `date_from`, `date_to`. Includes triage columns and honours the triage/stale filters |
| GET | `/api/saved-searches` | List the signed-in user's saved searches with cached match counts, new-match counts, last evaluation time and last error |
| POST | `/api/saved-searches` | Create a personal saved search. Body: `{ "name": "...", "filters": { ... } }` where filters use the same fields as the Pastes view |
| PATCH | `/api/saved-searches/{id}` | Rename or replace the filters of one of the signed-in user's saved searches. Replacing filters resets its cached counts until the next background evaluation |
| DELETE | `/api/saved-searches/{id}` | Delete one of the signed-in user's saved searches |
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
| GET | `/api/pastes/{id}/triage/history` | Triage audit events for one paste, newest first. Optional `?limit=` (default 100, max 1000). Returns `{ events: [...] }` with old/new state, `actor` and stable `actor_user_id`, source, `undoable`, `historical` and `content_changed` |
| GET | `/api/triage/activity` | Recent triage activity. Optional `?limit=` (default 100, max 1000), `?source=` (`manual`, `reset`, `identical`, `auto_identical`, `llm_accept`, `auto_llm`, `undo`, `bulk`), `?group_by=run\|paste\|event` (default `paste`), `?since_days=` (default 90, `0` = all time), `?before_id=` (next-page cursor from `next_before_id`) and `?snapshot_id=` (grouped paging snapshot from the first page). Returns `total`, the full matching row count (batch runs and single events in `run` mode, distinct pastes in `paste` mode, events in `event` mode) on the first page and `null` when `before_id` is supplied, plus `next_before_id` for loading older rows and `snapshot_id` for grouped paging. In `run` mode events sharing a nonempty `batch_id` collapse into one row with `event_count`, `paste_count`, `first_at`, `last_at`, `actor_count`, `old_status_count`, `new_status_count` and `active_event_count`; unbatched events stay individual rows. In `paste` mode returns the latest event per paste plus `event_count`, `first_at`, `last_at`; in `event` mode returns one row per event. Each event includes both the legacy `actor` username and stable `actor_user_id` (null for legacy or system rows). Events that predate the current paste row (for example after a purge) or whose paste no longer exists have `historical: true` and are not undoable |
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
| POST | `/api/reindex` | Trigger a manual re-index. Accepts `?mode=standard` (default), `?mode=comprehensive` (no size limit), or `?mode=purge` (clear indexed data + full reindex). A purge preserves accounts, saved searches, LLM usage and audit history. Returns 409 when an index run is active; Admin-only |
| POST | `/api/purge/fast` | Fast purge for large databases. Preserves accounts, triage audit history and admin audit history in a protected purge marker, deletes the database file, restarts the backend and restores the preserved tables before reindexing. Requires Docker (or `FAST_PURGE=1`). Returns `{ status: "restarting", mode: "fast-purge" }`; 403 when unavailable and 409 while an index run is active; Admin-only |
| GET | `/api/db-stats` | Database stats: `{ db_size_bytes, paste_count, raw_pastes_size_bytes, raw_files_total, indexable_files_count, triage_events_count, triage_audit_retention_days, admin_audit_events_count, admin_audit_retention_days, data_disk, temp_disk }` - `indexable_files_count` mirrors the indexer walk; `raw_files_total` is recursive. `data_disk`/`temp_disk` contain `total_bytes`, `free_bytes`, `used_bytes`, `free_percent`, `inodes_total`, `inodes_free` |
| GET | `/api/version` | App version: `{ version: "2.0.1" }` |
| GET | `/api/health` | Unauthenticated health probe. Returns `200` with `{ "status": "ok" }` when the database is reachable, or `503` with `{ "status": "error" }` when database access fails. Responses include `Cache-Control: no-store` |
| GET | `/api/last-reindex` | Last reindex result: `{ indexed, deleted, skipped, total, finished_at, duration_seconds, last_attempt_at, last_error? }` or `{}` if none. Counts are from the last **successful** run; failure details are included without discarding them. |
| POST | `/api/auth/login` | Public. Sign in. Body: `{ "username": "...", "password": "..." }` - sets the session cookie and returns `{ ok: true, username, role, must_change_password }`. Failed attempts are rate-limited with `429` |
| GET | `/api/auth/session` | Public. Session state: `{ authenticated, username, role, must_change_password, setup_required }`. `setup_required` is true when no user accounts exist yet |
| POST | `/api/auth/logout` | Public. Clear the session cookie |
| POST | `/api/auth/password` | Change the signed-in user's own password. Body: `{ "current_password": "...", "new_password": "..." }`. New password must be at least 12 characters and differ from the current password. Invalidates other sessions and reissues the caller's session |
| GET | `/api/users` | Admin-only. List accounts with public fields `{ id, username, role, active, must_change_password, created_at, updated_at, last_login_at }` |
| POST | `/api/users` | Admin-only. Create an account. Body: `{ "username", "role", "password" }`; role is `viewer`, `analyst` or `admin`. Password must be at least 12 characters. The account starts with `must_change_password: true`. Returns `{ user }` |
| PATCH | `/api/users/{user_id}` | Admin-only. Update `role` and/or `active`. Rejects self-demotion, self-disable and removal of the last active Admin. Active/session-version changes invalidate the target user's sessions. Returns `{ user }` |
| POST | `/api/users/{user_id}/reset-password` | Admin-only. Reset another user's password. Body: `{ "password": "..." }`. Sets `must_change_password: true`, invalidates that user's sessions and rejects self-reset. Returns `{ ok: true }` |
| GET | `/api/admin/audit` | Admin-only. List sanitized administrative/security audit events newest first. Optional `limit` (1-500, default 100) and `before_id` cursor. Returns `{ events, total, next_before_id }`; `total` is present on the first page and `null` with `before_id`. Each event has `id`, `created_at`, `actor_user_id`, `actor`, `action`, `target_type`, `target_id` and `metadata`. Sensitive metadata fields are replaced with `[redacted]` |
| GET | `/api/admin/audit/retention` | Admin-only. Admin audit trail info: `{ events, oldest, newest, retention_days }`. Default retention is `0` (keep forever) |
| POST | `/api/admin/audit/retention` | Admin-only. Set the Admin audit retention window. Body: `{ "retention_days": 365 }`; `0` keeps forever. Prunes older events immediately, records an `audit.retention_update` event and returns `{ events, oldest, newest, retention_days, pruned }` |
| GET | `/api/llm/config` | Whether LLM features are enabled and the configured models: `{ configured, report_model, triage_model }` |
| POST | `/api/llm/models` | Update the report and triage model IDs. Body: `{ "report_model": "...", "triage_model": "..." }`. Either field can be sent alone. Returns the updated config |
| GET | `/api/llm/key` | Masked key preview: `{ key_preview: "sk-or-v1-...abcd" }` (empty if unset) |
| POST | `/api/llm/key` | Set the OpenRouter key. Body: `{ "key": "sk-or-v1-..." }` |
| DELETE | `/api/llm/key` | Remove the stored OpenRouter key |
| POST | `/api/llm/triage/auto-preview` | Recount candidates for selected categories and threshold. Body: `{ "run_id": "...", "categories": ["false_positive"], "min_confidence": 0.9 }`. Returns `{ categories, selected: { groups, pastes, conflicts } }` |
| POST | `/api/llm/triage/auto-apply` | Apply selected suggestion categories from a finished triage run. Body: `{ "run_id": "...", "categories": ["false_positive"], "min_confidence": 0.9 }`. Applies as the signed-in user with stable `actor_user_id` and records an `llm.auto_apply` audit event. Returns `{ applied_groups, applied_pastes, skipped_groups, candidate_groups, candidate_pastes, conflicts, categories, batch_id, paste_ids }` |
| GET | `/api/llm/usage` | Tracked LLM usage. Optional `?days=N` (default 30). Returns `{ window_days, totals: { today, days_7, days_30, all, month }, features, models, daily, runs, budget }`. Cost fields come only from OpenRouter's `usage.cost`; `unknown_cost_calls` counts calls without a reported cost. `budget` contains `monthly_budget_usd`, `month_cost_usd`, `percent`, `warn`, `over` |
| POST | `/api/llm/budget` | Set or clear the monthly budget warning. Body: `{ "monthly_budget_usd": 5 }`, or `null`/blank to disable. Warn-only, never blocks runs |
| POST | `/api/llm/summarize/{id}` | Analyze one paste and archive the result with creator attribution. Records an `llm.summarize` admin audit event. Returns `{ summary: "<rendered markdown>", analysis: {...}\|null, structured: bool, report_id, usage }` |
| POST | `/api/llm/report` | Start a batch report for the filtered pastes. Same filter params as `/api/pastes/export`. Records an `llm.report_start` audit event; the archived report records `created_by` / `created_by_user_id` |
| GET | `/api/llm/report-status` | Report progress: `{ running, current, total, phase, final_report, error, usage }` |
| POST | `/api/llm/report-cancel` | Cancel an in-progress report |
| POST | `/api/llm/triage` | Start a triage suggestion run over the filtered pastes. Params: same filters as `/api/pastes/export` plus `limit` (default 100, max 500). Records an `llm.triage_start` audit event. Returns `{ status, total, run_id }` |
| GET | `/api/llm/triage-status` | Triage run progress: `{ running, current, total, phase, error, cancelled, cached, suggested, run_id, usage, auto_preview, auto_min_confidence, auto_applied_groups, auto_applied_pastes, auto_applied_categories, auto_batch_id, auto_run_id }` |
| POST | `/api/llm/triage-cancel` | Cancel an in-progress triage suggestion run |
| GET | `/api/llm/report-download` | Backward-compatible alias: newest archived batch report as a ZIP |
| GET | `/api/reports` | List archived LLM reports: `{ reports: [{ id, type, created_at, title, paste_count?, risk_level?, risk_score?, created_by?, created_by_user_id?, cost_usd?, cost_known_calls?, cost_unknown_calls?, cost_cached_calls?, total_tokens? }] }` |
| DELETE | `/api/reports` | Purge every archived report: `{ deleted: N }` |
| GET | `/api/reports/{id}` | One report: `{ meta, markdown, analysis }` (`analysis` is the structured result, or `null`). New reports include `created_by` and `created_by_user_id` in `meta` |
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

Saved searches are owned by the signed-in user and are not shared. Requests for
another user's saved search return `404`. `POST /api/saved-searches` stores a
filter definition:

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
- Legacy unowned saved searches are assigned to the first Admin after upgrade.

## Selected triage and export limits

- `POST /api/triage/selected` accepts at most 200 paste ids. It returns `409`
  while indexing or when another triage run is active.
- `/api/pastes/export?ids=...` accepts at most 500 ids and returns `400` above
  that limit.
- Selected triage creates one undoable audit batch.
- Selected export returns only the supplied paste ids and honours the normal
  export format and content options.
