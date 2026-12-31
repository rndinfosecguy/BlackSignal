# Changelog

All notable changes to BlackSignal are documented here.

Dates are based on commit timestamps (UTC+1).

---

## [2.0.1] - 2026-12-31

### Fixed
- LLM report and triage cancellation now keeps the run slot reserved until the
  worker exits (`phase="cancelling"`), and per-run ownership tokens prevent
  stale workers from overwriting a newer run. Cancelling during final report
  aggregation no longer archives the report, and unexpected worker exceptions
  always clear the running state.
- Purge and API-triggered reindexes now reserve the index lock atomically before
  starting their worker, transfer lock ownership safely, and always release the
  lock and progress state on failure. Invalid reindex modes return `400`.
- Batch LLM reports now honor and record exact `indicator_type`/`indicator_value`
  filters, matching the paste list and export scope.
- Indicator filters now require paired, non-empty values. Malformed bulk-triage
  filters are rejected instead of returning `500` or coercing `"false"` to true.
- Resetting a single paste's triage state now clears its previous note.
- Report archive download falls back to older batch reports when the newest
  archive is unreadable. Invalid export formats return `400`.
- Oversized secret-detail compaction now uses a stable `id` cursor so rows that
  cannot be rewritten no longer block later rows.
- Raw directory stats now include files under symlinked top-level source
  directories.
- Frontend copy actions guard unavailable clipboard APIs, and LLM report polling
  is cleared on unmount. Report/triage cancellation UI waits for worker completion
  before allowing a new run.

### Security
- Logout now increments `session_version`, invalidating existing session tokens
  for that account.
- Backend middleware sets `Cache-Control: no-store` on all `/api` responses.
- In-memory authentication rate-limit stores are bounded, and current-password
  change attempts are throttled separately from login.
- Unknown usernames still perform a dummy password derivation to reduce timing
  differences.
- CLI account creation and password resets now write sanitized admin audit
  events.

---

## [2.0.0] - 2026-12-29

### Added
- Multi-user accounts stored in SQLite with PBKDF2-SHA256 password hashes,
  per-user salts, session versions, active/disabled state and forced password
  changes. Fresh installs create no implicit account and show a setup notice;
  create the first Admin with `manage.py create-admin --username admin`.
- Role-based access control with three fixed roles:
  - **Viewer**: read workspace data and reports, manage personal saved searches,
    change their own password.
  - **Analyst**: Viewer plus export, single/identical/selected triage, single-event
    undo and all LLM actions including auto-apply.
  - **Admin**: Analyst plus bulk triage, batch undo, report deletion, LLM
    configuration, Settings, reindex/purge, audit retention, user management and
    the Admin audit log.
- Default-deny route authorization for browser sessions and HTTP Basic/API
  requests. Unknown `/api` routes are rejected, and direct API calls cannot
  bypass UI role checks.
- Admin user-management API and **Settings → Users** UI for creating accounts,
  changing roles, enabling/disabling users and resetting passwords. Admin-created
  and password-reset accounts must choose a new password at next sign-in.
- Account recovery and management CLI: `manage.py create-admin`,
  `manage.py reset-password` and `manage.py list-users`.
- Personal saved searches scoped by owner. Legacy saved searches are assigned to
  the first Admin after upgrade.
- Admin audit log stored in `admin_audit_events`, exposed through Admin-only
  `GET /api/admin/audit` and **Settings → Audit**. Records user management,
  password changes, LLM configuration/runs/auto-apply, index interval, reindex,
  purge, audit retention and report deletion. Admin audit retention defaults to
  `0` (keep forever) and is configurable under **Settings → Storage**;
  pruning runs after index runs and immediately when a positive window is
  changed.
- Added Admin audit retention API endpoints `GET/POST /api/admin/audit/retention`
  and storage counters for Admin audit events.
- Stable `actor_user_id` attribution on new triage events while preserving the
  existing `actor` username field, including background bulk and auto-apply jobs.
  New archived reports record `created_by` and `created_by_user_id`.
- Protected purge preservation: fast purge and `purge.sh` keep accounts, triage
  audit history and admin audit history across a database deletion, then restore
  them on startup and record the purge in the admin audit log.
- Added a dedicated [2.0 upgrade guide](docs/operator-guide/upgrade.md) and an
  expanded permissions route inventory.

### Changed
- **Settings** replaces the old Config tab and is visible only to Admins. The
  Settings sections are Maintenance, Storage, LLM, Users and Audit.
- Existing single-account installations automatically migrate their
  `.auth.json` (or legacy `.credentials`) account to the first Admin on first
  start. Legacy credential files are then removed; `.auth_secret` remains.
- Existing sessions are invalidated on upgrade, and password changes, password
  resets or disabling an account invalidate that user's active sessions.
- `AUTH_USER` / `AUTH_PASSWORD` bootstrap is only honored while the `users`
  table is empty and is ignored once any account exists.
- New and reset passwords require at least 12 characters and use 600,000 PBKDF2
  iterations; migrated legacy hashes keep their original iteration count.
- The account menu shows Change password for self-service password changes.
  Admins cannot disable or demote themselves or reset their own password through
  the user-management API, and the last active Admin is protected.
- The login screen remains available before setup, with a notice showing that no
  administrator exists yet. Both the login notice and container startup log now
  show the host-side `docker compose exec app ... create-admin` command.
- Username, role, active-state, forced-password and authorization failures now
  return explicit JSON `400`/`401`/`403`/`409` responses as appropriate.

### Security
- Central default-deny authorization middleware covers all current API routes,
  including forced-password-change restrictions and route classification tests.
- Admin audit metadata recursively redacts password, secret, API key and token
  fields before storage and API display. Password hashes, salts, plaintext
  passwords, session tokens and API keys are never included in audit metadata.
- User-supplied passwords are never accepted as command-line arguments by the
  management CLI and are read with terminal echo disabled (or stdin for
  automation).
- The admin audit, user management and Settings surfaces remain server-enforced
  for direct HTTP/API requests, not only hidden in the UI.

### Upgrade notes
- Back up `data/` before upgrading. Restoring a pre-2.0 backup is the supported
  rollback path.
- Existing Admin credentials continue to work if migrated from `.auth.json` or
  `.credentials`. If login fails, use `manage.py reset-password`.
- APIs and scripts using previously unauthenticated or over-privileged behavior
  must authenticate as an active account with the required role capability.
- Legacy triage events and reports keep their existing `actor`/archive fields;
  new entries gain stable user-ID attribution.
- See the [2.0 upgrade guide](docs/operator-guide/upgrade.md) for the full
  migration and verification checklist.

---

## [1.37.0] - 2026-12-29

### Added
- Added a shared loading state with spinner treatment across the main panels.
- Dashboard Total pastes and With secrets metrics now open matching Pastes views.
- Added a legend to the Triage outcomes panel and wider labels for detection
  type distributions.
- Paste cards now show a `+N` chip when more than three detection types are
  present.
- Filter pills can reopen their filter category, and dropdown menus support
  arrow, Home/End, Escape and Tab keyboard navigation.

### Changed
- Increased the smallest text sizes and standardized the semantic type scale
  across Dashboard, Pastes, Activity, Reports, Settings and dialogs.
- Reorganized the Pastes toolbar into display controls, actions and status,
  with consistent desktop control styling.
- Rebalanced the Dashboard Coverage and Detection profile panels into
  full-width stacked sections with two internal columns.
- Primary buttons now use a light neutral treatment, while Needs action uses
  the high-priority orange and status colors are consolidated onto theme
  variables.
- Slightly increased header and login logo brightness for contrast.

---

## [1.36.3] - 2026-12-28

### Added
- Added an unauthenticated `GET /api/health` probe for Docker and monitoring.
  It checks SQLite with a lightweight query, returns `200` with
  `{"status":"ok"}` or `503` with `{"status":"error"}`, and sets
  `Cache-Control: no-store`.
- Added a Docker `HEALTHCHECK` that probes `/api/health` through nginx.

### Changed
- Updated the operator guide with health-check commands and corrected backup
  wording.
- Updated the Triage Activity guide for the Runs view, batch event paging and
  stale-row loading.

---

## [1.36.2] - 2026-12-28

### Changed
- Expanding a batch in Triage Activity now loads its audit events in pages of
  100 with a Load more control instead of stopping at 1,000 events. The batch
  events API accepts a `before_id` cursor and returns `next_before_id`.
- Triage Activity keeps the previous result rows visible and dimmed while
  refreshing or changing filters and views, with an updating status and blocked
  interactions until the new page arrives. Failed loads show the error state
  instead of stale results.

---

## [1.36.1] - 2026-12-27

### Security
- HTTP Basic authentication now shares the per-client-IP failed-attempt
  limiter with login, returning 429 with Retry-After when throttled and
  resetting failures after successful authentication.
- Uvicorn now trusts proxy headers only from loopback, so rate limits use the
  real client IP supplied by nginx while direct clients cannot spoof it.
- nginx now sends a strict Content Security Policy and Permissions-Policy on
  all responses, alongside the existing security headers. Google Fonts are
  explicitly allowed in the font and style sources.

---

## [1.36.0] - 2026-12-27

### Added
- Paste details now show an unsaved triage changes indicator and summarize the
  exact status and note edits in the leave warning, including when an LLM
  analysis is still running.
- Search results now use centered FTS5 snippets for the matching terms, with
  matched surface words, accents, stems and phrases highlighted in cards and
  list view. Grouped results receive the same snippets and `snippet_terms`.
- Triage Activity now defaults to a Runs view that collapses batch operations
  into one row with paste/event counts, time range, actor and status summary,
  expandable event details and batch Undo. One row per paste and Every event
  remain available. Added `GET /api/triage/batches/{batch_id}/events`.
- Workspace state now lives in URLs for tabs, search, filters, sorting,
  grouping, dates, page and open paste. Refreshing or sharing a URL restores
  the view, and browser Back/Forward navigate the workspace.

### Changed
- Save, Save and next, Reset and Save and continue now show progress only on
  the active control while other actions remain disabled with their normal
  labels.
- Dashboard percentages use decimal or `<0.1%` formatting for small nonzero
  values and `<100%` for near-complete values. Triage outcome bars share a
  common scale per column.
- Paste detail navigation now says `X of Y on this page`, labels loaded-page
  boundaries, shows a Related copy state with Back to list for copies outside
  the loaded list, and hides list-only actions there.
- Disabled controls have slightly higher contrast, subtle labels are brighter,
  mobile touch targets are larger, and the mobile tab strip has a scroll fade.

### Performance
- Search snippet generation runs only for query results on the current page,
  and Activity totals are still calculated only on the first page. Run paging
  is bounded by the first-page snapshot.

---

## [1.35.0] - 2026-12-22

### Added
- Paste details now warn before discarding unsaved triage changes, with
  options to keep editing, discard, or save and continue. Refreshing or
  closing the tab with unsaved changes also triggers the browser warning.
- Paste details now have previous/next navigation with position in the loaded
  list, `J`/`K` shortcuts, and a Save and next action that saves triage and
  moves on, staying put on the last paste.
- Triage Activity now shows the real matching paste or event total and a
  Load more button for older rows. Paging uses a stable cursor and snapshot,
  and resets to the first page after filter changes, refresh or undo.

### Performance
- Activity totals are calculated only on the first page, and grouped paging
  is bounded to the first-page snapshot.

---

## [1.34.2] - 2026-12-19

### Changed
- Paste detail line numbers stay pinned to the left while long lines are
  scrolled horizontally, with the opaque gutter covering scrolled text.
- Search match navigation in paste details now also scrolls horizontally to
  bring the active match into view beside the pinned line numbers.
- Clicking the paste ID in paste details copies only the ID to the clipboard
  and confirms with a toast.

---

## [1.34.1] - 2026-12-16

### Fixed
- Paste detail highlighting now uses the surface terms matched by FTS5, so
  Porter-stemmed words, accented characters, punctuation and multi-word
  phrases are marked where search actually matched them.

### Changed
- Bulk triage now shows a spinner and preparing status while the start request
  is in flight, and disables the form controls until the run begins.

### Performance
- `/api/db-stats` collects raw size, recursive file count and indexable file
  count in one directory walk instead of three separate walks.
- Bulk triage batches its paste updates, audit inserts and suggestion deletes,
  and skips stale-flag updates that are already clear.

---

## [1.34.0] - 2026-12-15

### Added
- Search terms from the active search are highlighted in the paste detail
  content, and matching line numbers are marked in the gutter. Long pastes jump
  to the first match and show previous/next match navigation with a
  `Match N of M` counter in the content header.

---

## [1.33.1] - 2026-12-13

### Fixed
- Query paging now uses `fts_rowid` as a tiebreaker for equal `first_seen`
  values, so switching between the fast index walk and the metadata order no
  longer duplicates or skips rows.
- Requests with more than 20 indicator filters are rejected with `400` instead
  of silently dropping the extra filters. The investigation tray enforces the
  same limit.
- A saved search that fails evaluation no longer blocks other pending entries.
  Failed attempts are rotated and retried after a short window.
- Malformed full-text queries such as `*`, `**`, `*a`, `foo:bar*` and invalid
  `NEAR` syntax return `400` instead of `500`.
- Changing the pivot value clears the previous row selection, so selected
  triage cannot apply to rows that are no longer visible.
- A failed indicator pivot request now shows an error instead of an empty
  section.
- The startup order-index build holds the index reservation, so scheduled and
  manual reindex runs cannot overlap it. Manual reindex requests return `409`
  while the build is active.
- Bulk triage and selected triage now reserve the triage writer, so they cannot
  start at the same time.
- A fast purge now creates the filter indexes on the empty database before the
  initial index pass, so a large instance does not return to a second long
  index build. The loading screen reports index-by-index progress during that
  phase instead of showing a 0/0 "Scanning files..." state.
- Search and triage errors now show the server message instead of only
  `HTTP 400` or `HTTP 409`.
- Saved-search creation validates the query and rejects malformed expressions
  with `400`. Failed saved searches show a hint to delete the entry and save it
  again with corrected filters.
- Selected export checks the response before downloading, so a failed request
  shows an error instead of saving an error page as JSON.
- A failed pivot load-more keeps the loaded rows visible and shows an inline
  error.
- Saved-search deletion now requires an inline confirmation.
- Escape now closes the bulk triage dialog.
- Long indicator values are truncated in filter pills with the full value in
  the hover title.
- Saved-search evaluation now honors `hasSecrets: false`. Saved-search rows show
  `without secrets`, and applying that filter in the UI is blocked with an
  explanation because the Pastes view does not expose the no-secrets state.
- Selected export rejects more than 500 ids with `400` instead of truncating.
- Applying a saved search with more than 20 indicators is blocked in the UI
  before the request is sent.

### Performance
- Query-only metadata pages walk the covering `idx_meta_first_seen_fts` index
  in first-seen order for queries matching at least about 1% of the table. This
  avoids sorting every FTS match on deep pages. Rare queries keep the
  FTS-driven plan.
- Grouped search data queries use the stored `paste_meta.fts_rowid` to check FTS
  membership instead of repeating the full match list for every group.
- Grouped counts use the covering filter index instead of reading wide paste
  rows for every FTS match.
- Broad priority and duplicate sorts stop after the page is full by checking
  `paste_meta.fts_rowid` instead of materialising every FTS match.

### API
- `POST /api/triage/selected` returns `409` when another triage run is active.
- Saved-search responses include `last_attempt_at`.

---

## [1.33.0] - 2026-12-12

### Added
- Saved searches and watchlists. The current filter set can be saved from the
  Pastes view, listed, applied again and deleted. Counts are evaluated in the
  background, one saved search at a time, after indexing and for pending
  entries. New-match counts use matches first seen since the previous
  evaluation. Nothing is counted in the request path.

### Changed
- Saving a search requires at least one active filter or search term.
- The manual refresh button was removed. Pending saved searches refresh their
  cached counts automatically.
- Saved rows show the number of selected filter values, with the full filter set
  in the hover title, and an **Apply** action that restores the filters in the
  Pastes view for inspection, triage or export.
- Removed the loading spinner from the search bar. Progress remains visible in
  the results toolbar while a search is running.
- Related copies and indicator pivots now share one **Related** section with
  **Identical copies** and **Same value** tabs. This removes a second stacked
  result list and the automatic scroll jump when a pivot opens.
- Selected-result actions now sit inside the Related section. The action bar
  stays visible with disabled controls until rows are selected, so selecting a
  row does not push the rest of the detail down.
- Removed the separate **Clear** control from the Same value tab. Switch to
  Identical copies to leave the pivot view; the selection action bar keeps its
  own Clear for checkbox selection.
- The Same value pivot count now sits below the pivot value and above the
  triage/export bar. The singular text is now `1 paste contains this value`.
- Pin icons now toggle. A pinned source, content type, secret type or exact
  value shows a filled colored icon; clicking it again removes it from the
  investigation tray.
- Identical copies no longer have selection checkboxes. Selection remains for
  Same value pivot results, where the matches are not mandatory duplicates. The
  action bar appears on the Same value tab, or when a pivot selection is still
  active.
- The README logo now uses a light-mode variant on light GitHub themes and the
  original logo on dark themes.

### Fixed
- Saved-search writes return 503 with a retry hint when SQLite is busy instead of
  a generic 500 error. The UI retries a busy save automatically.

### Performance
- Exact indicator filters use the indicator value index directly for medium
  values and the metadata first-seen walk for common values.
- Search text combined with one exact indicator chooses between the indicator
  value index and the metadata first-seen walk based on match counts. It avoids
  materialising a full FTS match list and avoids scanning a much larger
  indicator set than necessary.

### API
- Additive `GET`, `POST`, `PATCH` and `DELETE` endpoints under
  `/api/saved-searches`. `/api/version` reports `1.33.0`.

---

## [1.32.0] - 2026-12-12

### Added
- Investigation pivot tray. Source, content type and detected indicator values
  can be pinned from the paste detail, kept across paste navigation, and applied
  as filters in the Pastes view. Indicator chips can be reopened in the detail.
  The tray is client state and adds no API requests.
- Exact indicator values applied from the tray now filter search results. The
  new `indicator_type` and `indicator_value` filters are supported by search,
  grouped results, export, stats, bulk triage and LLM triage, using the existing
  `paste_indicators` value index.
- Pivot and related-copy results can be selected for bulk triage or JSON export.
  Selected triage uses an explicit-id endpoint and creates an undoable audit
  batch. Selected export uses the streaming export endpoint with an id filter.
  After applying, the detail offers an Undo this batch action.

### Changed
- Reduced right-column clutter in the paste detail. Source and content-type pin
  actions moved to the header, secret-type pins sit on the detection rows, and
  the empty pivot block was removed. The investigation tray only appears when
  it has entries. A pushpin icon replaces the ambiguous plus symbol on source and
  content-type actions.

### API
- Additive `indicator_type` and `indicator_value` query params on search,
  export, stats and triage endpoints.
- Additive `ids` filter on `/api/pastes/export` and
  `POST /api/triage/selected`.
- `/api/version` reports `1.32.0`.

---

## [1.31.8] - 2026-12-11

### Performance
- Added a covering `modified_at` index for the incremental reindex mtime
  lookup. Scheduled reindex runs no longer scan the wide paste rows just to
  build the file mtime map before processing files. The index is built once in
  the background; until it exists, the previous query is used. The scheduler
  now logs how long the mtime map takes to load.

### API
- No contract changes. `/api/version` reports `1.31.8`.

---

## [1.31.7] - 2026-12-11

### Performance
- A search term combined with a secret-type filter now counts and pages from
  the secret-type index, checking FTS membership by stored rowid. This avoids
  materialising the full FTS match list for common terms and avoids reading
  wide paste rows. The previous plan remains the fallback when the rowid
  mapping or metadata is not ready.

### API
- No contract changes. `/api/version` reports `1.31.7`.

---

## [1.31.6] - 2026-12-11

### Performance
- Added a covering filter index for searches that combine a search term or
  secret type with filters. It resolves the id list, filter columns and
  first_seen without reading wide paste rows. The index is built once in the
  background after indexing; until it is ready, the previous plan is used.

### API
- No contract changes. `/api/version` reports `1.31.6`.

---

## [1.31.5] - 2026-12-11

### Performance
- Secret-type filters that match many pastes now order the page from
  `paste_meta` and test the secret-type index while walking, instead of reading
  wide paste rows to sort the full match set.

### API
- No contract changes. `/api/version` reports `1.31.5`.

---

## [1.31.4] - 2026-12-10

### Performance
- Lowered the FTS rowid walk cutoff from about 7.7% to about 3.3% of pastes.
  Moderately common terms that still match thousands of rows now avoid the
  full metadata scan on cold storage.

### API
- No contract changes. `/api/version` reports `1.31.4`.

---

## [1.31.3] - 2026-12-10

### Performance
- Query-only search paging now uses `paste_meta` alone and no longer joins the
  wide `pastes` table just to confirm each match exists. This reduces cold-start
  reads for terms that match thousands of pastes on a large database. The
  metadata row count is already checked before this path is used.

### API
- No contract changes. `/api/version` reports `1.31.3`.

---

## [1.31.2] - 2026-12-10

### Performance
- Query-only searches below the rowid-walk cutoff now order the page from the
  narrow `paste_meta` first_seen copy instead of reading the wide `pastes` rows
  just to sort matches. This fixes multi-second searches on large databases for
  terms that still match thousands of pastes. Broad searches keep the rowid
  walk; filtered, grouped, priority-sorted and duplicate-sorted searches are
  unchanged.

### API
- No contract changes. `/api/version` reports `1.31.2`.

---

## [1.31.1] - 2026-12-09

### Fixed
- Removed the **New bulk triage** action from the bulk triage completion
  summary. It reopened the same filtered set, which was often empty after a
  status filter. Close the panel and reopen it after adjusting filters to
  start another run.
- The bulk triage completion toast now shows a 10-second countdown bar and
  dismisses itself when the bar reaches zero. The result remains available in
  Triage Activity.
- Closing the bulk triage completion summary no longer shows the completion
  toast. The toast is reserved for runs that finish after the panel was closed.

### Performance
- The Most duplicates sort now walks the content group count index for broad
  filters, using an explicit join order so SQLite fills the first page from the
  largest groups instead of sorting every match. A source plus triage filter on
  the development database fell from about 2.3 s to under 1 ms; on a synthetic
  150k-paste database it now matches priority ordering at about 4 ms. Narrow
  filters keep the filter-first plan, because walking groups would scan most of
  content_groups. The no-filter sort keeps its group-first fast path.
- Search now counts FTS matches without joining every id back to the wide paste
  rows, and broad terms page by walking each row's stored FTS rowid in
  first_seen order. On a synthetic 150k-paste database, a term matching the
  whole index fell from about 500 ms to about 5 ms; a term matching 10% fell
  from about 75 ms to about 15 ms. Narrow searches keep the FTS-driven plan.
  Existing databases get a one-time background backfill of the rowid mapping at
  startup.
- The Pastes view no longer requests the filtered stats aggregate on every
  search or filter change. It uses the result total from the paste query, which
  removes a second full match scan from each keystroke.

### API
- Grouped `/api/pastes` responses add `matched_total`, the full filtered count
  across all groups. `total` keeps its existing top-group meaning.
- No breaking contract changes. `/api/version` reports `1.31.1`.

---

## [1.31.0] - 2026-12-08

### Added
- Report and triage models are configurable in Config → LLM → Models. Both
  default to `deepseek/deepseek-v4.1-flash-1017`; the fields accept any
  OpenRouter model ID and suggest DeepSeek V4.1 Flash, GLM 5.3 Flash, Claude
  Haiku 5.5 and GPT-5 Nano.
- `POST /api/llm/models`, and `report_model` / `triage_model` in
  `/api/llm/config`.

### Changed
- Default models switched from Llama 3.1 8B for reports and Llama 3.3 70B for
  triage to DeepSeek V4.1 Flash. Reports run with low reasoning; triage
  disables reasoning so the short JSON output is not truncated.
- Triage output cap raised from 300 to 500 tokens for models that cannot fully
  disable reasoning.
- If a model rejects the reasoning parameter, the request retries once without
  it.

### Fixed
- The model fields in Config → LLM → Models use a suggestion list anchored to
  the input instead of the native datalist popup, which rendered in the wrong
  place in the settings panel.

### API
- Additive model fields and endpoint. `/api/version` reports `1.31.0`.

---

## [1.30.0] - 2026-12-08

### Added
- Bulk triage for filtered results. The Pastes toolbar action applies one
  status and optional note to every paste matching the current filters, not
  just the visible page. It runs in the background with progress and a
  stop-after-batch control, requires a typed `TRIAGE` confirmation for 1,000
  or more matching pastes, and is unavailable while indexing. Every changed
  paste is written under one audit batch, so the run can be undone.
- `POST /api/triage/bulk`, `GET /api/triage/bulk/status` and
  `POST /api/triage/bulk/cancel`.
- The `bulk` triage event source, shown in Triage Activity.

### Fixed
- The Bulk triage panel no longer shows a fake `Updated 0 pastes / Matched 0
  pastes` summary before any run has started. Completion text now names the
  target status and distinguishes a real run with no changes from an empty
  status payload.
- The completion summary is only shown for a run the user started, or one that
  was already running when the panel was opened. Reopening the panel later
  shows the form again; the previous result stays in Triage Activity and the
  completion toast.

### API
- Additive endpoints and a new event source. `/api/version` reports `1.30.0`.

---

## [1.29.1] - 2026-12-08

### Changed
- Indicator pivot results show the first three matches with **Show all** /
  **Show fewer**, matching the related copies and detected secrets sections.
  **Load more** appears only when the list is expanded.
- Triage saves use an **Apply this decision to all N identical copies when
  saving** checkbox instead of a confirmation popup. The checkbox is enabled by
  default; Reset still applies to the current paste only.
- Search and filter requests now show an indeterminate progress bar above the
  results toolbar, a visible **Searching...** or **Updating results...** status,
  and a slight dim on the results while the request is in flight. The indicator
  is delayed by 150 ms and held for at least 300 ms so fast queries do not
  flash.

### API
- No contract changes. `/api/version` reports `1.29.1`.

---

## [1.29.0] - 2026-12-08

### Added
- `purge.sh` performs an offline purge for large databases. It stops the stack,
  removes `data/pastes.db` and its WAL files, and starts it again, which avoids
  the table-drop traversal that takes minutes on a 10 GB database. Settings,
  reports and credentials are kept.
- Config → Maintenance exposes **Fast purge and restart** on Docker instances
  (or with `FAST_PURGE=1`). It deletes the database file, restarts the backend
  and reindexes from scratch. The action requires a typed `PURGE` confirmation,
  shows a countdown, reloads the UI when the backend answers, refuses to run
  while an index pass is active, and leaves settings, reports and credentials
  untouched.
- New `POST /api/purge/fast` endpoint for the fast purge. It returns 403 when
  the feature is disabled and 409 while an index pass is active.
- `/api/indexer-info` now reports `fast_purge`, which the UI uses to decide
  whether to show the action.

### API
- No breaking changes. `/api/version` reports `1.29.0`.

---

## [1.28.2] - 2026-12-07

### Fixed
- Indexing a paste with a very long single line no longer blocks the API. The
  email patterns skip lines without an `@` and use bounded quantifiers, so a
  79 KB hex paste that took about 60 seconds to scan now takes about 60
  milliseconds. Long lines also yield between patterns, and API requests now
  time out and retry instead of stalling the index-status poll forever.
- Startup backfills wait for the initial index pass and retry when the database
  is busy, instead of aborting with `database is locked`. Each backfill phase
  now fails independently, so a lock error cannot skip the indicator backfill,
  payload compaction or order index build. The indexer commits every 100 rows
  instead of every 500, so it does not hold the write lock long enough to trip
  the 10 second SQLite timeout.
- The filter drawer and the LLM triage dialogs now lock background scrolling
  while open, matching the paste detail, report viewer and reindex
  confirmation.

### Performance
- New pastes skip the FTS existence check, which scanned the entire FTS
  content table. On the current database a new-paste upsert drops from about
  11 ms to under 1 ms, and the cost no longer grows with the number of indexed
  pastes.
- Duplicate-group counts are no longer rebuilt at the end of every index run.
  They are maintained in the same transaction as insert, update and delete,
  with a consistency check at startup and a full rebuild at most once a day.
- Failed index or backfill phases roll back their open transaction, so a
  partial write cannot leave duplicate-group or other counters out of sync.
- Duplicate counts shown on paste cards and rows are now exact, including
  groups above 100. They come from the duplicate-group table used by the Most
  duplicates sort, so the badge and the ordering always agree and no longer
  stop at 101+.

### API
- No contract changes. `/api/version` reports `1.28.2`.

---

## [1.28.1] - 2026-12-06

### Fixed
- Large pastes no longer freeze the detail view. Rendering stops at the 2,000
  line cap the truncation notice already described, highlight markup over
  1.5 MB such as minified JSON falls back to plain text, and line rows are
  built once per paste instead of on every keystroke in the triage note.
- Detection payloads are capped. Findings store at most 300 characters of
  `line_text`; previously a single-line paste copied the whole line for every
  finding, and the largest row here held 224 MB of duplicate text. The detail
  endpoint returns `secrets_detail: null` with `secrets_detail_truncated: 1`
  for anything over 2 MB until a background pass rebuilds the row from the
  stored content.

### API
- The paste detail response adds `secrets_detail_truncated`. Existing fields
  are unchanged. `/api/version` reports `1.28.1`.

---

## [1.28.0] - 2026-12-06

### Added
- New interface foundation with semantic color tokens, a compact type scale and
  shared button, input, panel, badge and empty-state primitives. The logo, dark
  theme and existing workflows are unchanged.
- Dashboard restructured into a KPI strip and four panels: Triage status,
  Coverage, Detection profile and Triage outcomes. Global totals now live on the
  dashboard instead of the app header.
- Pastes workspace gains a filter drawer with apply semantics, a result count, a
  persisted Cards/List toggle and a compact list row. The search field has a
  clear action and focuses with `/`.
- Paste detail uses a two-column layout at 1280px and wider. Triage sits above
  findings, and related copies and detected secrets show three items with
  **Show all** / **Show fewer**.
- Settings uses a left sub-nav, horizontal on mobile, with Maintenance, Storage
  and LLM sections inside one panel.
- Reports is a table archive with a document-style viewer. Activity is a divided
  feed with grouped rows and clearer source and time filters.
- Consistent empty states for Pastes, Reports and Activity.

### Changed
- Activity, Reports, Settings and Login use the same surfaces, labels and
  controls as the rest of the app.
- Page titles above each tab were removed. The version moved to the footer.
- Filtering keeps the current results visible instead of showing a full-screen
  loading overlay.

### Performance
- Source, content-type and secret-type facets use request-ID guards, so a slow
  response can no longer overwrite newer counts after rapid filter changes.
- Pending search timers are cleared when leaving the Pastes tab.
- The source and content-type order indexes are built once in the background
  after the initial index run, and on the empty table after a purge. Content
  type and source filters page from the index instead of walking `first_seen`
  and reading full paste rows. Startup is not blocked, and later starts skip
  the build.

### Accessibility
- Added a shared focus trap for the filter drawer, report viewer, reindex
  confirmation and paste detail.
- Cards and the reindex options are keyboard operable. Pagination has labels and
  current-page state, and triage save messages announce through a live region.
- Focus indicators apply consistently and animation respects reduced motion.

### Removed
- The hide-content toggle. Paste content is always visible.
- The dashboard Review queue action and the top-bar index indicator.
- The full-screen loading overlay.

### API
- No contract changes. `/api/version` reports `1.28.0`.

---

## [1.27.0] - 2026-12-06

### Added
- Related copies panel in the paste detail: lists identical-content pastes with
  source, filename and first-seen date, and opens them directly.
- Indicator pivot: each detected value can be pivoted to every paste containing
  the same exact value, with a paginated metadata-only result list.
- Normalized `paste_indicators` table for exact pivots. New and changed pastes
  update it during indexing; existing databases are backfilled in the
  background.
- `/api/pastes/{id}/related`, `/api/indicators/pastes` and
  `/api/indicators/status` endpoints.
- The paste detail view is responsive: a two-column content and investigation
  sidebar at 1280px and wider, and full-screen Content, Findings and Triage tabs
  below that. Triage sits above findings in the sidebar.
- Paste content is always visible. The content toolbar keeps the copy action.
- Detection rows use a fixed action column and a magnifier button for pivots.
- The Related copies section shows up to three copies and can be expanded with
  **Show all**; **Show fewer** returns to the preview.
- The detected secrets list shows up to three findings and can be expanded the
  same way.

### Performance
- Related-copy counts use the existing `idx_meta_hash` index. Lists return
  metadata only and are capped at 200 rows per page.
- Indicator lookups use a compact `WITHOUT ROWID` table and one covering index.
  Common indicators switch to a first-seen scan instead of sorting every match.
- The legacy indicator backfill runs in committed background batches, resumes
  after restarts and skips pathological detection payloads.

---

## [1.26.6] - 2026-12-06

### Fixed
- Upgrading a large database no longer blocks application startup while
  building order indexes or backfilling metadata. The optional source and
  content-type order indexes are no longer built at startup; when absent,
  broad newest pages walk the existing first_seen index instead of sorting the
  whole filtered set.
- The `paste_meta.first_seen` copy is now backfilled after startup in small
  committed batches. Priority queries use the old filter-first path until the
  backfill finishes, then switch to the covering priority index.

---

## [1.26.5] - 2026-12-06

### Performance
- Source and content-type filters with the default newest sort now use covering
  `(source, first_seen DESC)` and `(content_type, first_seen DESC)` indexes, so
  paging no longer reads every matching paste row just to sort it.
- Priority sorting now pages from the small `paste_meta` table using a covering
  `(priority DESC, first_seen DESC, paste_id)` index. `first_seen` is copied
  into `paste_meta` and backfilled once. Narrow filters keep the filter-first
  path; both paths use the same deterministic tie-break, so totals and page
  contents are unchanged.
- The first startup after upgrading builds the new indexes and backfills
  `paste_meta.first_seen`. Expect a one-time delay proportional to database
  size; later starts skip both steps.

---

## [1.26.4] - 2026-12-05

### Security
- Docker Compose now binds the published port to `127.0.0.1` by default. The app
  is no longer reachable from other machines unless explicitly exposed.
- Set `BIND_ADDRESS=0.0.0.0`, or a specific interface IP, to expose it. Set
  `PUBLIC_URL` to the address users will open.

### Changed
- README and the installation guide document the localhost default and the
  network exposure procedure, including firewall and HTTPS guidance.

---

## [1.26.3] - 2026-12-05

### Added
- Added a user and operator handbook under `docs/`, linked from the README.
- Added a detection reference page listing technical and personal categories.
- Moved architecture, project structure, hardware/performance and detailed LLM
  guidance from the README into the handbook.
- Condensed the README feature list into workflow-level summaries.
- Consolidated the README documentation links into one short section.

### Fixed
- A test-context reason no longer downgrades a confirmed sensitive finding from
  **Reviewed** to **False positive**. The deterministic guard now only dismisses a
  finding when the match itself looks like a placeholder or the reason says there
  is no sensitive data.
- Triage Activity grouped counts now respect the selected time window instead of
  counting lifetime events.
- The Dashboard no longer falls back to filtered statistics while global data is
  loading or unavailable.
- Auto-apply now displays the content-group cap so per-category candidate counts
  are not mistaken for the guaranteed applied total.
- Auto-apply recounts candidates when the selected categories or minimum confidence
  change, so the Apply button state follows the current threshold.
- Auto-apply previews now discard stale responses and compute per-category and
  selected counts in one backend pass.
- The Dashboard "Total findings" label is now **Detection hits**.
- Removed the **Undo** button from the auto-apply result panel. Individual changes
  can still be undone from the Triage Activity tab.
- Removed the redundant "Open a paste to review..." hint from the triage
  completion modal.
- Clarified auto-apply counts as **content groups** versus **pastes**, and renamed
  the Triage Activity toggle to **One row per paste**.

---

## [1.26.2] - 2026-12-04

### Fixed
- A non-empty `AUTH_USER` or `AUTH_PASSWORD` now overrides the stored credentials
  on every start. Changing either rewrites `data/.credentials`, regenerates the
  auth hash and invalidates existing sessions.
- Removed the empty `AUTH_USER`/`AUTH_PASSWORD` overrides from `docker-compose.yml`
  so values set in the Dockerfile are no longer clobbered.
- The README now explains where first-boot credentials are written, how to read
  them from the container logs, and how to reset auth without deleting the database.

---

## [1.26.1] - 2026-12-04

### Changed
- Triage definitions clarified: `false_positive` means a detector hit was judged
  wrong, `reviewed` means examined with no follow-up needed, and `escalated`
  means a critical finding or a detector miss.
- The `escalated` UI label is now **Needs action**. Stored and API values remain
  unchanged.
- The LLM triage prompt is now version 4. Cached version 3 suggestions are
  regenerated.
- The LLM guards now require a detector finding for `false_positive`, keep
  no-finding test-context pastes as `reviewed`, and always escalate a live-looking
  credential.

---

## [1.26.0] - 2026-12-03

### Changed
- **Auto-apply is now a per-run choice.** After a triage suggestion run, the
  completion modal asks which suggestion categories to apply. False positive is
  checked by default; Reviewed and Escalated can be enabled per run.
- The modal also exposes the minimum confidence, defaulting to `0.9`, and saves
  the chosen value for future runs.
- Mixed-category groups for identical content are skipped.
- Apply selected updates every untriaged identical paste, shares one `batch_id`
  and supports Undo. Skip leaves all suggestions for manual review.
- Removed the persistent auto-apply mode and category settings and the Config
  auto-apply section. The obsolete `triage_auto_apply_mode` key is removed from
  `settings.json` on startup.
- `POST /api/llm/triage/auto-apply` now takes `categories` and `min_confidence`.
- Triage status now includes per-category `auto_preview` counts.
- The Dashboard now always renders global statistics and distributions, regardless
  of the filters active on the Pastes tab.

---

## [1.25.1] - 2026-12-03

### Changed
- `setup.sh` now installs `curl` and `ca-certificates`, installs the Compose
  fallback as a Docker CLI plugin, adds the invoking user to the `docker` group,
  and verifies `docker compose` before reporting success.
- The Dashboard triage progress bar is now segmented by triage state, using the
  same colors and order as the category tiles (Needs triage on the right), with
  per-segment tooltips and an accessible summary.
- The Dashboard now includes **Triage by Source** and **Detection Outcomes** cards
  backed by the cached `/api/triage/insights` aggregate. Rows can be clicked to
  filter the paste list, and the source bars keep Needs triage on the right.

### Removed
- The public `/api/healthz` endpoint and the Docker `HEALTHCHECK` that used it.

---

## [1.25.0] - 2026-12-02

### Added
- **LLM auto-apply policy (opt-in).** Config can set the mode to `off`,
  `confirm` or `auto`, plus a minimum confidence and a maximum number of content
  groups per triage run. The default is `off`.
- Auto-apply only considers `false_positive` suggestions that meet the configured
  confidence threshold.
- Applying a candidate updates **all untriaged identical pastes** together.
  Existing manual decisions are never overwritten, and the whole group shares one
  `batch_id` for Undo.
- Auto-applied pastes get a `LLM auto: <reason>` note, `triage_auto=1`,
  `triage_source=llm:<model>` and an `auto_llm` audit event.
- The triage completion modal shows qualifying groups/pastes in `confirm` mode,
  or the applied count with Undo in `auto` mode. The paste detail badge now
  distinguishes `Auto-applied by LLM` from `Auto-applied from identical`.

### Changed
- `triage_suggestions` now stores the `run_id` that produced each suggestion.
- Triage Activity source filters keep every event source and now include a short
  description of the selected source, grouped into user actions and automatic events.
- API: added auto-apply settings and apply endpoints, and new auto-apply fields
  on triage status.

### Fixed
- Existing databases upgrade cleanly: the `triage_suggestions.run_id` column is
  added before its index is created.
- Triage audit events that predate a purged or reindexed paste row are now labelled
  **historical** even when the paste is reindexed with the same ID, and historical
  events cannot be undone.

---

## [1.24.0] - 2026-12-01

### Added
- **Triage audit trail.** Every triage change is recorded in `triage_events` with the
  old and new status, note, reviewer, timestamp, actor and source (`manual`, `reset`,
  `identical`, `auto_identical`, `llm_accept`, `auto_llm`, `undo`). Bulk identical
  updates share a `batch_id`.
- **Undo.** The paste detail now has a triage history disclosure, and the new
  **Triage Activity** tab lists recent triage changes across all pastes. The latest
  change can be undone individually or as an identical-paste batch. Undo restores the
  previous triage state and appends a new event.
- **Grouped triage activity.** Triage Activity groups events by paste by default and
  shows the latest change with an expandable full history. An **Every event** toggle
  restores the flat chronological feed. The feed defaults to the last 90 days, can be
  switched to 7/30/90 days, a year or all time, and only aggregates exact per-paste
  counts for the selected groups.
- Applying a decision to identical pastes shows an inline **Undo** action.
- Triage events survive paste deletion and purge reindexes. Events whose paste is no
  longer indexed are labelled **historical** in the Triage Activity tab.
- **Triage audit retention.** The Config database section shows the audit event count
  and an optional retention window. `0` keeps events forever. Older events are pruned
  in batches after index runs, including historical events.
- `idx_triage_events_source` on `(source, id DESC)` keeps source-filtered Triage
  Activity queries bounded as the audit log grows.

### Changed
- `POST /api/pastes/{id}/triage/identical` also returns the `batch_id` for undo.
- `GET /api/db-stats` now includes `triage_events_count` and
  `triage_audit_retention_days`.
- API: added triage history, activity, audit info and undo endpoints.

---

## [1.23.1] - 2026-12-01

### Fixed
- The duplicate indicator on paste cards now shows the total number of pastes with
  that content, including the card itself, instead of only the other copies. A paste
  with no identical copy still shows no number.

---

## [1.23.0] - 2026-11-30

### Added
- **LLM cost tracking.** Every OpenRouter request records its feature, model, run,
  token counts and the provider-reported `usage.cost` in a new `llm_usage` table.
  Costs are never estimated: when OpenRouter does not return a cost the call is marked
  unavailable and any known total is shown as a lower bound.
- Triage and batch report modals show the tracked cost, token total and cached count
  for the run. Archived reports store the same usage in `meta.json`.
- The Config tab has an **LLM usage** card with today, 7-day, 30-day and all-time
  totals, per-feature and per-model breakdowns, recent runs, and an optional monthly
  budget warning. The warning appears in the Config tab and the triage confirmation,
  and never blocks a run.

### Changed
- `/api/llm/triage-status` and `/api/llm/report-status` include a `usage` object for
  the current run.
- `POST /api/llm/summarize/{id}` returns the tracked `usage` for the analysis.
- `GET /api/reports` metadata includes the tracked cost and token fields for new
  reports.

---

## [1.22.0] - 2026-11-29

### Added
- **Clear all filters** in the filter row. It resets the search term and every filter
  (source, type, secret type, triage, stale, date) while keeping Group and Sort.
- **Disk space indicator** in the Config tab: free bytes/percent and inodes for the
  data volume and the container temp directory, with warnings at low levels.

### Changed
- **Faster filtering.** Secret-type filters now use a normalized
  `paste_secret_types(paste_id, type)` table instead of four `LIKE` patterns per type.
  List, count, stats, export, grouped view and filtered facets share the same condition
  builder, so the improvement applies everywhere, with identical exact-token semantics.
  List queries also fetch a page of ids first and only then load the full rows and
  duplicate counts, so FTS and priority sorts no longer sort complete row payloads.
- The **All N copies** action in the apply-to-identical dialog now uses the app red
  accent instead of cyan.
- README now documents recommended hardware tiers and what affects performance most.

---

## [1.21.0] - 2026-11-29

### Added
- **Most duplicates** sort in the toolbar Sort menu (`sort=duplicates`). It orders pastes
  by the size of their identical-content group, while the card badge stays capped at
  `100+`.

### Changed
- Duplicate group sizes are precomputed in a `content_groups` table, maintained on
  upsert/delete and rebuilt at startup, after metadata backfill and after indexing. The
  sort pages ids from an index and fetches only one page of rows, cutting the live 8.3k
  query from seconds to milliseconds.
- The LLM triage confirmation/loading modal now uses the app red accent instead of cyan.
- README feature list restored the duplicate-handling and priority-queue entries and
  lists the new sort; `API.md` documents `sort=duplicates`.

---

## [1.20.0] - 2026-11-29

### Added
- **LLM triage suggestions (opt-in).** Runs the configured OpenRouter model over the
  filtered pastes and suggests `reviewed`, `false_positive` or `escalated`, with a
  confidence score and a short reason. Only findings, metadata, a 4 KB content sample and
  token-shaped candidates from the full paste are sent; suggestions are cached by content
  hash, and every run supports progress, cancellation and a 100-paste default (server
  maximum 500).
- Suggestions are **never applied automatically**:
  - cards show a small `LLM FP 91%` badge with the reason in the tooltip;
  - the detail panel shows the suggestion, reason and **Accept / Dismiss** actions;
  - accepting applies the suggested status through the normal triage path.
- **API:** `POST /api/llm/triage`, `GET /api/llm/triage-status`,
  `POST /api/llm/triage-cancel`, `POST /api/pastes/{id}/triage/suggestion/accept`,
  `DELETE /api/pastes/{id}/triage/suggestion`.

### Changed
- **LLM triage uses the same loading modal as batch reports**: spinner, paste progress
  bar, new/cached counts, cancel confirmation, and a completion/error summary instead of
  a page banner.
- **Pastes toolbar redesigned**: Group/Sort dropdowns and the **Needs triage** preset on
  the left, Export and AI menus on the right. This replaces 12 separate buttons with
  five compact controls.
- Suggestions live in a `triage_suggestions` table keyed by paste id and content hash.
  A suggestion is hidden/invalidated when the paste content changes, and is cleared by a
  manual triage, auto-copy or apply-to-identical action.
- **Better triage judgement.** Triage uses a stronger 70B model by default (override with
  `TRIAGE_MODEL`), scans the full paste for token-shaped values the regex detector may
  have missed (GitHub/AWS/Stripe/OpenAI tokens, private-key blocks, JWTs, password
  assignments), and applies stricter labels: a wrong detector finding is
  `false_positive`, "no sensitive data" with findings present is corrected to
  `false_positive`, and test/demo credentials are `false_positive` unless the paste also
  contains a live-looking high-entropy token, which escalates instead.
- `API.md` documents the new endpoints; the README feature list and version link were
  updated.

### Fixed
- Saving a manual triage now clears the suggestion in the open detail view immediately.
  Accepting or dismissing a suggestion also refreshes the overview so the tile badge
  disappears, and dismissing an already-cleared suggestion is a no-op instead of an error.
- LLM triage starts polling only after the run is claimed, so the completion summary
  shows the real new/cached counts instead of a stale `0 new · 0 cached` state.

---

## [1.19.0] - 2026-11-28

### Added
- **Purge all reports.** The Report Archive tab has a confirmed "Purge all reports"
  action backed by `DELETE /api/reports`, which removes every archived report and its
  files.
- **Close warning for single-paste analysis.** Closing the paste detail while an LLM
  analysis is running now asks for confirmation and aborts the in-flight request if the
  user closes anyway, matching the batch report flow.

### Changed
- The paste detail Copy action is now a compact icon at the top-right of the paste
  content instead of a header button.
- Paste tiles show the indexed date in the bottom-right corner.
- Confirmation dialogs use the same body/button text size as the rest of the modal, and
  the triage note placeholder was simplified.
- The API reference moved to `API.md` and is linked from the README, which now shows the
  version and changelog links at the top.

---

## [1.18.0] - 2026-11-28

### Added
- **Identical-paste detection.** Pastes with the same content are grouped via a
  SHA-256 hash. Cards show how many copies exist, and the detail view can apply a
  decision to every identical paste at once.
- **Auto-copy to identical pastes.** When a new copy of an already triaged paste is
  indexed, the decision (status, note, reviewer) is applied automatically. The detail
  view marks it as auto-applied and names the source paste; changing it manually clears
  the marker.
- **Priority queue.** Each paste gets a deterministic 0-100 priority from its detected
  categories (private keys highest, then credentials/API tokens, then PII). The Pastes
  toolbar has a **Priority / Newest** sort, and **Needs triage** selects all `new` pastes,
  sorted by priority (secret-bearing pastes float to the top).
- **Changed since triage filter.** Surfaces pastes that were re-indexed with different
  content after they were reviewed.
- **Review progress** bar on the dashboard triage block.
- **API:** `POST /api/pastes/{id}/triage/identical` applies a decision to all identical
  pastes. `/api/pastes`, `/api/stats`, `/api/pastes/export` and `/api/llm/report` accept
  `stale=true`; `/api/pastes` also accepts `sort=priority`. List/detail responses include
  `duplicate_count`, `triage_auto` and `triage_source`.

### Changed
- Derived hash/priority/stale data lives in a small `paste_meta` side table. It is
  backfilled in the background in batches for databases indexed before this release,
  so existing rows are not rewritten and startup is not blocked.
- Stale detection compares content hashes at index time instead of parsing date strings
  in SQL.
- The post-index cache warm-up now runs the real stats/list/queue accessors (including
  `paste_meta`) instead of hand-written SQL, and no longer performs a full FTS count,
  which cost hundreds of milliseconds per index run and did not warm search pages.
- The paste detail triage controls were redesigned: a segmented decision bar with icons,
  an auto-growing note composer, dirty-state Save/Reset buttons, a status badge in the
  modal header, and a save confirmation that offers "just this paste" or "all identical
  copies" (only shown when the paste has duplicates).

---

## [1.17.0] - 2026-11-28

### Added
- **Triage workflow.** Every paste now carries a review state: `new`, `reviewed`,
  `false_positive`, or `escalated`, plus an optional note, the reviewer, and a timestamp.
  - Paste cards show a colored status badge and a note indicator.
  - The paste detail modal has a **Triage** panel with status buttons, a note field,
    and Save/Reset. It also warns when the paste was modified after it was last triaged.
  - The `+ Add filter` overlay has a **Triage** category, and the Pastes toolbar has a
    one-click **Needs triage** shortcut.
  - The Dashboard shows per-status counts that link straight into the filtered list.
- **API:** `PATCH /api/pastes/{id}/triage` (body `{ status?, note? }`; reviewer comes from
  the session, note capped at 2000 chars). `triage_status` is a repeatable filter on
  `/api/pastes`, `/api/pastes/export`, `/api/stats`, and `/api/llm/report`. Stats return
  `unreviewed`, `reviewed`, `false_positive`, `escalated` counts (plus `*_all`).
  CSV/JSON exports include the triage columns.

### Changed
- **Triage survives re-indexing.** `upsert_paste()` updates content and detections only;
  the triage columns are preserved exactly like `first_seen`. A `purge` reindex still
  clears everything.
- Schema migration adds the triage columns and two indexes in place, using the existing
  `ALTER TABLE ... ADD COLUMN` pattern, so large databases migrate without a rebuild.
- The Dashboard triage block reports overall counts (all pastes) so an active
  `Needs triage` filter does not blank out the progress numbers.
- **Secret-type counts are precomputed** in a small `secret_type_counts` table, maintained
  on upsert/delete and rebuilt once for existing databases. `/api/secret-types` no longer
  has to walk every paste row on a cold cache.
- **Faster stats.** `/api/stats` and the distribution lists now read covering indexes
  instead of scanning the whole `pastes` table (content included). On a large database a
  cold stats request drops from seconds to milliseconds. Existing databases rebuild
  `idx_pastes_stats`, `idx_pastes_source` and `idx_pastes_content_type` once on first
  start (a few seconds on a 600 MB database).
- **Much faster purge.** The destructive `DROP TABLE` step disables SQLite's
  `secure_delete` pragma, which otherwise zeroes every freed page. On the 614 MB dev
  database the drop went from ~37 s to ~4 s; the pragma is restored before reindexing.

### Fixed
- **Triage changes invalidate the stats cache immediately.** Marking a paste no longer
  needs an index run before `/api/stats` and the Dashboard counters reflect it. Only the
  stats cache is dropped; the more expensive distribution caches are left intact.
- Switching to the Dashboard tab, or a background refresh after an index run, no longer
  resets the top counters to global totals. The last applied filters (including triage)
  are kept.

---

## [1.16.3] - 2026-11-27

### Fixed
- **The search bar no longer loses the active term when switching tabs.** The input is
  initialised from the parent's filter state and re-syncs when that state changes, while
  ignoring debounced echoes so in-progress typing isn't overwritten. Previously the filter
  stayed active after returning to the Pastes tab, but the input rendered empty.

---

## [1.16.2] - 2026-11-27

### Changed
- **Risk rating is derived from the identified findings**, not proposed by the model. The
  model now returns only the summary and findings (plus highlights for batch reports);
  the score is computed in code:
  - base by effective severity: Low 18, Medium 40, High 62, Critical 82
  - `combination` findings +8, `contextual` +6
  - +4 per additional high/critical category (max +8)
  - batch: +4 when entities are reused across pastes, +2 per additional (max +8)
  - clamped to 0-100; no findings -> 0 / Low
- **Severity floors** stop critical data being under-rated: passwords, private keys, API
  keys, SSN, passport, card and bank-account entities - and any `combination` finding in
  the credential/PII/financial categories - are at least High regardless of the model's
  label.
- The rating rationale is deterministic and names the finding driving the score; the model
  still writes the executive summary, highlights and per-finding reasoning.
- Any `risk` object returned by the model is ignored.

---

## [1.16.1] - 2026-11-27

### Added
- **Risk rating in the Report Archive.** Each entry shows a colour-coded badge - Critical
  (red), High (orange), Medium (yellow), Low (green) - including the numeric score.
  Reports without a rating (unstructured/legacy) show a grey **No rating** badge.
- Report metadata now stores `risk_level` and `risk_score`, exposed via `/api/reports`.

### Changed
- **Documented 0-100 risk scale:** 0-24 Low, 25-49 Medium, 50-74 High, 75-100 Critical.
  The level is derived from the score (so label and number always agree), the scale is
  printed in the report, and the prompt includes a scoring rubric.
- A missing/invalid score is derived from the model's level instead of silently becoming 0;
  the batch narrative fallback uses 45 (Medium).

---

## [1.16.0] - 2026-11-27

### Added
- **Structured LLM analyses.** The model is asked for a JSON object (summary, risk,
  findings with kind/category/severity/confidence/evidence/entities/relationship).
  Output is validated and normalised, with one repair retry; reports are rendered
  deterministically from that data, so sections and layout no longer vary between runs.
- **Relationship-aware analysis.** Both prompts now look for values that are only
  sensitive in combination or context (credential bundles, PII composites, infrastructure
  maps, business context). Findings carry `kind: standalone|combination|contextual`, the
  involved entities, evidence lines and a relationship description. Personal data is
  explicitly first-class: full names, dates of birth, addresses, phone numbers, government
  IDs and financial data are captured and grouped per person when they describe the same
  individual.
- **Deterministic structural hints.** Before the call, ENV/INI/YAML/JSON/CSV-style
  key/value groups, PEM blocks, JWTs and URLs with embedded credentials are summarised
  with line numbers and supplied to the model to improve relationship detection.
- **Evidence line correction.** When the model cites a nearby line, evidence is re-anchored
  to the actual line containing the excerpt, so reported line numbers are reliable.
- **Batch correlation.** Per-paste structured findings are deduplicated and entities seen
  in multiple pastes are correlated in Python - including full names and addresses, which
  use strict normalised exact-match rules (multi-word names, full addresses) to avoid
  noisy matches. The final report has a **Correlated
  Findings** section and a fixed template. The narrative is the only part written by the
  model.
- Reports store `analysis.json` next to `report.md`; batch ZIP bundles include it too.

### Changed
- `POST /api/llm/summarize/{id}` returns `{ summary, analysis, structured, report_id }`.
- `GET /api/reports/{id}` includes the stored `analysis`.
- Batch reports render a separate **BlackSignal Detections** section for the regex
  scanner's results, distinct from the LLM's structured findings.
- If the model returns invalid JSON twice, the raw text is stored as an *unstructured*
  analysis instead of failing the run.

---

## [1.15.3] - 2026-11-27

### Added
- **Config tab explains the file-count discrepancy.** "Files scanned (last run)" now
  shows how long ago that run finished, "Indexable files" shows the live delta since
  the last run (e.g. `+4,069 since last run`), and a failed index run is surfaced in
  red instead of silently leaving stale numbers in place.
- `/api/last-reindex` now also returns `finished_at`, `duration_seconds`,
  `last_attempt_at`, and `last_error` / `last_error_at` when a run fails.

### Changed
- A failed index run records its error while preserving the last successful run's
  counts, so the UI can distinguish "indexer is behind" from "indexer is broken".

### Fixed
- **Background no longer scrolls behind overlays.** The search loading overlay, paste
  detail, LLM report, report viewer and reindex confirmation now use a reference-counted
  scroll lock (stacked overlays restore scroll only when the last one closes).
- **Loading overlay covers the full viewport on wide screens.** The lock now applies to
  `<html>` as well as `<body>` (a horizontal scrollbar otherwise left an uncovered strip)
  and compensates for the vertical scrollbar so the page doesn't shift.
- **Paste cards no longer cause horizontal overflow** - long filenames truncate and
  unbroken snippets wrap, removing the stray horizontal scrollbar.
- **Disabled LLM buttons** now say to add the key in the **Config tab** instead of
  referencing the removed `data/openrouter.json`.
- **First-boot credentials show the correct URL** (`http://localhost:9090` instead of a
  port-less `http://localhost`), configurable via `PUBLIC_URL`.

---

## [1.15.2] - 2026-11-26

### Changed
- **Single settings store.** `data/settings.json` now holds both the auto-index
  interval and the OpenRouter API key; `data/openrouter.json` is no longer used.
  The file is written atomically with mode `0600` (it may contain a secret) and
  read-modify-write updates are serialised so interval/key saves can't clobber
  each other.
- **Automatic migration:** on startup, a legacy `data/openrouter.json` key is
  imported into settings and the old file is renamed to `openrouter.json.migrated`.
  Existing configs need no manual action.
- The key is no longer read through its own path-discovery logic; settings use the
  shared data-directory resolver.

### Fixed
- `openrouter.json` was previously written world-readable (`0644`); the merged
  store is always `0600`.

---

## [1.15.1] - 2026-11-26

### Security
- **CORS removed.** The API reflected any origin with credentials enabled, letting any
  website read paste data using the visitor's session. The app is same-origin only now.
- **CSV export formula injection fixed.** Cells starting with `=`, `+`, `-`, `@`, tab or CR
  are prefixed with `'` so spreadsheet apps don't execute paste content as formulas.
- **Malformed FTS5 queries return 400** instead of a 500 (`q=test"`, `q=(unclosed`).
- **SPA fallback path traversal hardened** - resolved paths must stay inside the static root.
- **Container hardening:** `no-new-privileges` in compose (the container still runs as
  root by design; non-root is deferred to a future release).

### Fixed
- **Auto-index interval is persisted** to `data/settings.json`, so a user-set interval
  survives restarts instead of silently reverting to the `REINDEX_INTERVAL` env default.
- **LLM report start is atomic** - two rapid requests can no longer start two concurrent
  (paid) runs; the second gets `409`.
- **Exports stream** instead of materializing every matching row in memory, making
  `include_content=true` safe on large databases.

### Added
- `GET /api/healthz` (public) and a Docker `HEALTHCHECK`.
- `frontend/package-lock.json`; the image now builds with `npm ci` for reproducible,
  auditable frontend dependencies.
- Startup logs a warning when `AUTH_DISABLED` is set, so an unauthenticated deployment
  is noticeable in the logs.

---

## [1.15.0] - 2026-11-25

### Added
- **In-app login screen and session authentication.** The browser Basic-Auth popup is
  gone: users sign in on a styled page in the app theme, and the session is kept in a
  signed, `HttpOnly`, `SameSite=Lax` cookie that survives refreshes and restarts until it
  expires (default 7 days, `AUTH_SESSION_DAYS`).
- **App-level auth enforcement.** Every `/api/` route now requires a valid session cookie
  or HTTP Basic credentials, regardless of the reverse proxy. `curl -u user:pass` keeps
  working for API clients (validated by the backend).
- **New endpoints:** `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout`.
- **Sign out** action in the footer.
- **Login throttling** - repeated failed attempts per client IP are temporarily locked out.
- **Expired or invalidated sessions** automatically return the UI to the login screen.
- **New environment variables:** `AUTH_SESSION_DAYS`, `AUTH_COOKIE_SECURE` (set behind TLS),
  and `AUTH_DISABLED` (tests/dev only).
- **CSRF guard for mutating API calls.** `POST`/`PUT`/`PATCH`/`DELETE` requests to `/api/*`
  that carry an `Origin` header must match the request host (hostname; ports compared when
  both are present, tolerated when a proxy strips them). Non-browser clients without an
  `Origin` header, such as `curl`, are unaffected.

### Changed
- Credentials remain generated on first boot into `data/.credentials`; the backend derives
  a PBKDF2 hash into `data/.auth.json` and a signing secret into `data/.auth_secret`
  (both mode `600`).
- nginx no longer challenges or serves `.htpasswd`; Basic-Auth termination moved to the app.
- `.credentials` is now written with mode `600`; existing files are tightened to `600`
  on startup.

### Removed
- **`.htpasswd` generation and `apache2-utils`** - no longer needed now that auth is
  validated by the backend against the PBKDF2 hash.
- nginx `auth_basic` configuration.

---

## [1.14.0] - 2026-11-25

### Added
- **Report Archive tab** - LLM reports are now persisted to `data/reports/` and survive
  restarts. A new tab between *Pastes* and *Config* lists every archived report with
  type (Single / Batch), title, timestamp and paste count, and offers **View** (rendered
  markdown), **Download** (single → `.md`, batch → `.zip` with `report.md`,
  `pastes.json` and `pastes/*.md`)
  and **Delete** (with confirmation).
- **Automatic persistence** - each "Analyze with LLM" run saves a single-paste report;
  each completed batch report is saved with its per-paste analyses plus `pastes.json`,
  a structured list of the pastes included (source, ID, filename, content type, size,
  detection flags). Storage failures are logged and never fail the analysis itself.
- **New API endpoints** - `GET /api/reports`, `GET /api/reports/{id}`,
  `GET /api/reports/{id}/download`, `DELETE /api/reports/{id}`.
  `GET /api/llm/report-download` is kept as a backward-compatible alias for the newest
  archived batch report.
- **Retention** - the archive keeps the newest `REPORT_ARCHIVE_MAX` reports (default 100)
  and prunes older ones on save.

---

## [1.13.3] - 2026-11-25

### Changed
- **Clearer Config-tab file counts.** The Database section now separates two scopes that
  previously looked interchangeable: **Indexable files** (regular files directly inside
  each source folder - exactly what the indexer scans) and **Files on disk (recursive)**
  (everything under `raw_pastes/`, including nested folders and files outside source
  folders, which the indexer ignores). When the recursive count is higher, a hint shows
  how many files won't be indexed. The Indexing section's count is relabelled
  **Files scanned (last run)** to make clear it is a historical snapshot, not a live count.
- `GET /api/db-stats` now returns `indexable_files_count` and `raw_files_total`
  (replacing `raw_pastes_count`). `indexable_files_count` is computed via the indexer's
  own `walk_pastes()`, so the two can no longer drift apart by definition.

---

## [1.13.2] - 2026-11-24

### Changed
- **Consistent red accent across the UI.** The signature red (`#ff004d`) now also drives
  the navigation tabs (Dashboard / Pastes / Config), the list grouping options
  (None / Source / Type), the search bar focus and button hover, the loading overlay
  spinner, the active pagination page, filter chips and the "+ Add filter" overlay, and
  the auto-index interval edit/save controls in the Config tab.
- Cyan is retained only where it carries meaning: the technical-vs-personal detection
  encoding (cyan = technical, yellow = personal) in the dashboard and secret-type chips.

---

## [1.13.1] - 2026-11-24

### Fixed
- **LLM report no longer freezes the app on large datasets.** The 500-paste cap was
  checked only after every matching paste had been loaded into memory with its full
  content. The cap is now enforced with a cheap `COUNT(*)` before any content is read,
  results are hard-capped in SQL, and paste bodies are fetched lazily one at a time.
- **API responsiveness while indexing.** The indexer runs CPU-bound detection in threads
  inside the same process as the web server, and Python's `re` engine holds the GIL, so
  heavy scans could starve the event loop and stall `/api/index-status` (which delayed the
  loading overlay). Mitigations: startup no longer blocks on a full stats scan, the stats
  warm-up waits until the indexer is idle, the GIL switch interval is lowered to 1 ms, and
  the scan loop yields periodically between lines.
- **Index status polling.** The frontend polled only every 60 s, so a single failed poll
  after a restart delayed the loading overlay by up to a minute. It now polls every 3 s
  while indexing, before the first data load, or after a failed request, and every 60 s
  when idle.
- **LLM report progress bar.** It reset to 0 when per-paste analysis finished. It now stays
  full during the final aggregation, which is labelled "Synthesizing final report…".
- **Config tab "Total indexed"** was misleading - it is the number of files found on disk
  during the last run (including <32-byte files skipped at index time), not the database
  row count. Renamed to **"Files found (last run)"** with a tooltip, and the value now
  refreshes every 15 s while the tab is open.
- **Paste detail spacing** - the first block in the scroll area no longer sticks to the
  top border.
- The LLM loading spinner in the paste detail now uses the red LLM accent instead of cyan.

---

## [1.13.0] - 2026-11-23

### Added
- **LLM per-paste analysis** - "Analyze with LLM" button in the paste detail view sends
  the first 200 KB of a paste to OpenRouter (`meta-llama/llama-3.1-8b-instruct`) and renders
  a structured markdown summary: technical/infrastructure findings, personal/PII findings,
  and a risk assessment. The response can be downloaded as `.md`.
- **LLM batch report** - "LLM Report" in the export row analyzes every paste matching the
  current filters individually, then synthesizes an overall security report (executive
  summary, most critical findings, overview by category, top sources of risk) plus a
  deduplicated **Detailed Findings** table (source, paste ID, type, line, finding).
  Reports run in a background thread with progress polling and can be cancelled.
- **ZIP report download** - the finished report downloads as a bundle with `report.md` at
  the root and one markdown analysis per paste under `pastes/`. Filenames are sanitized and
  de-duplicated to prevent path traversal.
- **Config tab** - new navigation tab combining database statistics (DB size, indexed
  pastes, raw paste size/count), indexer statistics (interval, next run, last result),
  reindex controls, and OpenRouter key management (masked preview, set, change, remove).
- **Editable auto-index interval** - change the periodic reindex interval at runtime
  (minimum 1 hour) without editing `docker-compose.yml`.
- **OpenRouter configuration** - `data/openrouter.json` (`{ "openrouter_key": "..." }`) or
  the Config tab. The key is stored server-side and never exposed to the browser; only a
  masked preview is shown.
- **DB / scheduler API endpoints** - `GET /api/db-stats`, `GET|POST /api/indexer-info`,
  and the `/api/llm/*` endpoints (config, key, summarize, report, report-status,
  report-cancel, report-download).
- **Markdown table and horizontal-rule rendering** - the frontend markdown renderer now
  renders `|` tables and `---` rules, used by the LLM views.

### Changed
- The standalone **Reindex tab was merged into the Config tab** - same standard /
  comprehensive / purge actions and confirmation dialogs, now alongside the other
  operational settings.
- LLM-related buttons and accents use the app's red theme instead of cyan.
- LLM features degrade gracefully: without a configured key the buttons are visible but
  disabled, with a tooltip explaining how to enable them.

---

## [1.12.0] - 2026-11-21

### Added
- **macOS-style command palette filter overlay** - clicking `+ Add filter` opens
  a floating overlay with a blurred backdrop. Category grid (Source / Type / Secrets /
  Date range) leads to chip selection. Filters are batched - changes only apply when
  the overlay closes.
- **Multi-select source and type filters** - `source` and `content_type` API params
  changed from single strings to repeatable lists. Multiple sources or types can be
  selected simultaneously and are combined with `IN (...)` SQL.
- **`fully_scanned` flag** - tracks whether a paste was fully scanned (comprehensive)
  or partially (default 200K limit). "Partially scanned" badge in detail view respects
  this flag.
- **Date range filter** - filter pastes by `first_seen` range with efficient index
  scans. Available via query params `date_from` / `date_to` and the filter overlay.
- **Indexed timestamp display** - paste cards and detail view show `Indexed: YYYY-MM-DD`
  next to the file size.

### Changed
- Source and Type filter pills no longer grey out in the `+ Add filter` menu -
  multi-select means you can always add more.
- "Has secrets" replaces "Secrets only" for clarity.
- Filter changes are batched on overlay close - one API call per category instead of
  one per chip click.

---

## [1.11.0] - 2026-11-21

### Added
- **Date range filter** - filter pastes by `first_seen` range via two date inputs or
  query params `date_from` / `date_to` on `/api/pastes`, `/api/stats`,
  `/api/pastes/export`. Efficient range scans on the existing `first_seen DESC` index.
- **Indexed timestamp display** - paste cards and detail view show `Indexed: YYYY-MM-DD`
  to indicate when the system first analyzed the paste, next to the file size.

---

## [1.10.1] - 2026-11-21

### Fixed
- Large paste content in detail view is capped at 2,000 lines or 200KB to prevent
  browser freeze. A warning banner explains the truncation. Full file still
  available via the Download button.

---

## [1.10.0] - 2026-11-21

### Added
- **`fully_scanned` flag** - new DB column tracks whether a paste was completely scanned
  or only partially (first 200K chars). Comprehensive reindex sets `fully_scanned=1` for
  all files. The "partial scan" label in the detail view respects this flag - it only
  shows for files > 200K that were not fully scanned.

---

## [1.9.2] - 2026-11-21

### Added
- Docker log rotation - `max-size: 10m` with 3 retained files keeps container logs
  bounded at ~30MB regardless of uptime

---

## [1.9.1] - 2026-11-21

### Changed
- Progress updates fire ~10x more frequently for the `/api/index-status` endpoint,
  so the frontend progress bar updates evenly during long index runs instead of
  stalling between log intervals

### Fixed
- Purge uses `DROP TABLE` instead of `DELETE FROM` - reduces clear time from
  30–60s to <50ms on a large database

---

## [1.9.0] - 2026-11-21

### Added
- **Incremental auto-reindex** - the 24h scheduled reindex now only re-processes
  files whose `mtime` has changed. Unchanged files are skipped entirely (no disk I/O,
  no regex scanning). Manual reindexes (standard, comprehensive, purge) are unaffected
  and still perform a full scan.

---

## [1.8.1] - 2026-11-19

### Fixed
- Personal email false positives: block `example.com` / `.org` / `.net` placeholder
  domains, `grokbot` bot addresses, and long local parts (UUIDs / random identifiers)

---

## [1.8.0] - 2026-11-19

### Added
- **Filtered count updates** - when a source or type filter is selected, the chip
  counts for types, sources, and secret types re-fetch to show counts within the
  filtered context (e.g. clicking "pastebin" updates type counts to show how many
  json/text pastes are in pastebin). Global counts are restored when filters clear.

---

## [1.7.0] - 2026-11-19

### Added
- **Loading overlay with liquid glass effect** - when a filter/search takes longer than
  1 second, a full-screen overlay appears with `backdrop-filter: blur(3px)`, a
  semi-transparent dark background, and a centered spinner with "Loading..." text.
  Disappears automatically when the response arrives.

---

## [1.6.1] - 2026-11-19

### Fixed
- Group buttons (Source / Type) are grayed out and non-clickable when no filters are
  active - grouping without filters would show the full dataset, which is redundant
- Grouping auto-switches to "None" when all filters are cleared

---

## [1.6.0] - 2026-11-17

### Added
- **Export findings** - CSV and JSON export of search results at `/api/pastes/export`.
  Respects all active filters (source, type, search query, secret types). CSV includes
  a `secrets_detail` column with the affected line text per finding. JSON includes the
  full structured `secrets_detail` array with `type`, `line`, `match`, and `line_text`.
  Export buttons (CSV / JSON) sit alongside the Group toggle in the pastes tab.
- **`line_text` in findings** - each detection now stores the full line content from
  the paste alongside the match text. A one-time reindex populates this for historical
  pastes.

---

## [1.5.0] - 2026-11-17

### Added
- **Collapsible source/type filters** - Source and Type rows can be collapsed,
  showing only the current selection (e.g. "Source: pastebin" in cyan). Click
  the row header to expand and change filters. Secrets and Category rows
  remain always visible.
- **Search result grouping** - new Group toggle (None / Source / Type) above
  the pastes list. Results are grouped into collapsible sections by source or
  content type, each showing up to 5 preview cards with a "View all" button.
- **Interactive API docs** - Swagger UI at `/api/docs` and ReDoc at
  `/api/redoc`, auto-generated from FastAPI's OpenAPI schema.

---

## [1.4.0] - 2026-11-17

### Added
- **Interactive API docs** - Swagger UI at `/api/docs` and ReDoc at `/api/redoc`,
  auto-generated from FastAPI's OpenAPI schema. Lists every endpoint, parameter,
  and response format with live try-it-out functionality.

---

## [1.3.4] - 2026-11-16

### Fixed
- Paste ID collision across sources - `walk_pastes()` now uses `source:filename` as the
  paste ID instead of the bare filename, preventing data loss when different paste sites
  share the same file naming convention (e.g. both `pastebin/abc123` and `github/abc123`
  now get unique IDs `pastebin:abc123` and `github:abc123`)

---

## [1.3.3] - 2026-11-14

### Fixed
- Credential assignment false positives: skip boolean (`true`/`false`) and config-state
  (`enabled`/`disabled`) values - these are not real credentials

---

## [1.3.2] - 2026-11-13

### Fixed
- FTS5 warm-up query - replaced `MATCH '""'` (syntax error on empty DB) with
  `count(*)` which safely walks the FTS segment tree without erroring
- `/api/index-status` endpoint changed from sync to async - avoids GIL contention with
  indexer worker threads, preventing request delays during big-file processing
- Cache warm-up now also touches the `first_seen DESC` index (main pastes list query)
  and `COUNT(DISTINCT source)` (used by stats)

---

## [1.3.1] - 2026-11-12

### Added
- Cache warm-up now runs after every reindex operation (standard, comprehensive, purge),
  not only at boot - first queries after a manual reindex are just as fast as after boot

### Changed
- Moved warm-up logic from a boot-only thread into `index_all_pastes()` in scheduler,
  so it automatically fires at the end of every index run

---

## [1.3.0] - 2026-11-11

### Added
- **OS filesystem cache warm-up** - common database queries run in a background thread
  at boot, so first-user interactions (source filter, stats, type distribution) serve
  instantly with no cold-start delay
- **Filter chips category row** - Technical / Personal chips separate the flat list of
  secret type chips into two sub-rows with distinct dot colors (teal / yellow)
- **`set_index_running()` helper** - purge now marks itself running before the long
  `clear_all_data()` call, so the index-status endpoint reflects the true state
- **README** - updated features and API docs for new personal data detection and
  cache warm-up

### Fixed
- **Personal email false positives**: domain minimum 2→3 chars, skip if domain starts
  with a digit or has mixed-case in the middle (caught random encoded text like
  `b6b@bl.aI`, `WYC@np.PR`)
- **Passport false positives**: skip if digit portion starts with a leading zero
  (catches ID numbers like `A0100001`) or if preceded by `@`/`|` (catches tag values
  like `TM188688`)
- **BTC/ETH address false positives**: skip if preceded/followed by `/`, `.`, or `\`
  (catches file path segments like `3DgxuLmE2A6nscDXTE9pfUjBuEC`)
- **Purge status timing**: index status now immediately shows `running: true` instead
  of waiting 30–60s through `clear_all_data()`
- **Label clean-up**: `Email:pw` → `Email:password` in header stats, `active pattern
  categories` → `different categories` on dashboard

---

## [1.2.1] - 2026-11-11

### Fixed
- Purge status polling race - index-status now shows `running: true` immediately when
  purge starts, preventing the frontend from making data API calls on a partially
  cleared database

---

## [1.2.0] - 2026-11-11

### Added
- Personal data detection patterns: `personal_email`, `ssn`, `btc_address`,
  `eth_address`, `passport`, `name_dob`
- `PATTERN_CATEGORIES` mapping in detector for Technical / Personal classification
- Dashboard split into Technical Detections and Personal Detections columns with
  stat cards
- Post-hoc filters for personal data (SSN: reject test numbers; Passport: skip
  short/code matches)
- `personal_email` skipped if already caught by `email:password`
- Header labels: "Total pastes", "Affected", "Email:password", "Sources"

### Changed
- `_HAS_TRIGGER` pre-filter updated for new patterns
- Version bump: 1.1.8 → 1.2.0 (feature release)

---

## [1.1.8] - 2026-11-10

### Fixed
- False positive rate reduced across multiple detection patterns

---

## [1.1.6] - 2026-11-10

### Fixed
- Multiple small fixes (stability, UI edge cases)

---

## [1.1.5] - 2026-11-10

### Fixed
- Line number mismatch in paste detail view

---

## [1.1.4] - 2026-11-09

### Added
- Reindex toast notification - user sees a summary of what was indexed/deleted/skipped
  after a reindex completes

---

## [1.1.3] - 2026-11-09

### Changed
- Code cleanup (dead code removal, consistency pass)

---

## [1.1.2] - 2026-11-08

### Fixed
- Bug fixes and refactor across backend and frontend

---

## [1.1.1] - 2026-11-08

### Fixed
- Stats syncing bug where cached stats would return stale counts after reindex

---

## [1.1.0] - 2026-11-08

### Added
- **Purge mode** - `?mode=purge` for reindex API: clears the entire database, then
  performs a full reindex from scratch
- README updated with purge API docs

---

## [1.0.0] - 2026-11-08

### Added
- **Dashboard** - overview tab showing detection rates, source/type distributions,
  and per-type breakdowns
- First major release with dashboard, filtering, and full-text search

---

## [0.11.2] - 2026-11-08

### Fixed
- Secret type filter using `LIKE` matching (comma-separated string column)
- False positive fixes across multiple patterns

---

## [0.11.0] - 2026-11-07

### Changed
- Reduced false positive rate for credit card, private key, and auth header
  detection

---

## [0.10.2] - 2026-11-07

### Fixed
- Filename collision in indexer when multiple sources have identically named files

---

## [0.10.1] - 2026-11-07

### Fixed
- Secret type chip dot colors in filter bar

---

## [0.10.0] - 2026-11-07

### Changed
- Major indexing rework: thread-pooled I/O, single-threaded DB writes,
  `INDEX_WORKERS` env var, `ThreadPoolExecutor` for parallel file processing

---

## [0.9.0] - 2026-11-07

### Added
- Semantic versioning via `VERSION` file and `/api/version` endpoint
- This is the first versioned release; earlier development was unversioned