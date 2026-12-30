# Architecture and project structure

## Runtime architecture

```text
┌─────────────┐     ┌──────────────────────────────┐     ┌─────────────────────┐
│ raw_pastes/ │────▶│  backend (FastAPI + indexer) │────▶│  SQLite + FTS5      │
│(source dirs)│     │  - daily indexing            │     │  - search / metadata│
└─────────────┘     │  - secret detection          │     └─────────────────────┘
                    │  - REST API                  │
                    └───────────────┬──────────────┘
                                    │ /api
                    ┌───────────────▼───────────────┐
                    │  nginx (port 80)              │
                    │  - serves React SPA           │
                    │  - gzip + proxy to backend    │
                    └───────────────┬───────────────┘
                                    │
                                 Browser
```

nginx serves the React SPA and proxies `/api/` to FastAPI. The backend runs a
single process with an APScheduler indexing job. File reads and detection run in
a thread pool; SQLite writes stay on the main thread.

Background daemon threads handle metadata backfills, FTS rowid mapping, one-time
order and covering index builds, and saved-search evaluation. They wait while an
index run is active and use committed batches for longer work.

## Project structure

```text
BlackSignal/
├── backend/
│   ├── main.py          # FastAPI app + routes + lru_cache response caching
│   ├── database.py      # SQLite/FTS5 schema, queries, indexed access
│   ├── auth.py          # Accounts, password hashing, sessions, legacy migration
│   ├── permissions.py   # Role/capability policy and default-deny route map
│   ├── manage.py        # OS/container CLI for admin creation and recovery
│   ├── settings.py      # Runtime settings and LLM usage/budget configuration
│   ├── indexer.py       # Walk raw_pastes/, detect content types
│   ├── detector.py      # Sensitive-data regex/keyword patterns
│   ├── llm.py           # OpenRouter integration (analysis, reports, triage)
│   ├── triage_auto.py   # Per-run auto-apply selection and grouping
│   ├── reports.py       # Persistent LLM report archive (data/reports/)
│   ├── scheduler.py     # Periodic re-indexing, threaded pipeline
│   └── searchterms.txt  # Custom search terms
├── frontend/
│   ├── src/
│   │   ├── App.tsx          # Main UI and triage workflow
│   │   ├── hooks/           # Data fetching and index-status polling
│   │   ├── components/      # Paste cards, detail view, saved searches, Settings, Users, Audit, Activity
│   │   ├── lib/             # Auth and role-capability helpers
│   │   └── styles/          # Tailwind v4 dark theme
│   └── public/bs_logo.png
├── raw_pastes/          # Input data, one subdirectory per source
├── data/                # Runtime data, created on first boot
│   ├── pastes.db        # SQLite database
│   ├── pastes.db-wal    # SQLite write-ahead log
│   ├── pastes.db-shm    # SQLite shared-memory file
│   ├── settings.json    # API key and runtime settings
│   ├── reports/         # Archived LLM reports
│   │   └── <report-id>/ # meta.json, report.md, optional pastes/
│   └── .auth_secret     # Session signing secret
├── nginx/default.conf   # Reverse proxy, gzip and security headers
├── docker-entrypoint.sh # nginx and backend startup
├── Dockerfile           # Multi-stage build (Node to Python)
├── setup.sh             # Docker and Compose installer
├── VERSION
├── CHANGELOG.md
├── API.md
├── docs/                # User and operator handbook
└── docker-compose.yml
```

SQLite creates `pastes.db-wal` and `pastes.db-shm` while the database is open, and the report archive creates one directory per saved report.

## Data model

- `users` stores accounts, role, password hash/salt/iterations, active state,
  `must_change_password` and session version.
- `admin_audit_events` stores sanitized administrative/security actions with
  actor user ID, target and metadata.
- `pastes` stores one row per indexed file, including content and triage state.
- `pastes_fts` is the FTS5 search index.
- `paste_meta` stores content hash, priority score, a `first_seen` copy used by
  the priority and search order indexes, the corresponding FTS rowid (`fts_rowid`),
  and review state.
- `content_groups` stores duplicate-group sizes.
- `paste_secret_types` stores detected secret categories for a paste.
- `paste_indicators` stores hashed detection values for exact pivots and exact
  indicator search filters, with a `migration_state` cursor for the background
  legacy backfill.
- `saved_searches` stores personal filter definitions owned by an account, plus
  cached total and new-match counts. It is small and has no relation to paste
  count.
- `triage_suggestions` stores cached LLM suggestions by content hash.
- `triage_events` is the triage audit trail, including legacy `actor` usernames
  and stable `actor_user_id` values for new events.
- `llm_usage` stores token and cost records per LLM request.

Search-specific indexes:

- `idx_meta_first_seen_fts` and `fts_rowid` support broad first-seen walks.
- `idx_pastes_id_filter` covers id, filter columns and first-seen for query plus
  filter searches.
- `idx_pastes_modified_id` covers the incremental reindex mtime lookup.
- `idx_pastes_source_first` and `idx_pastes_content_type_first` support filtered
  paging.

The order and covering indexes are built once in the background after the initial
index and after a purge. Accounts, triage audit events and admin audit events
are preserved across fast/offline purge via a temporary protected marker that
is restored on the next startup. Authorization is enforced by `permissions.py`
for every API route before handlers run. See
[Permissions and role policy](permissions.md) for the route inventory.

Implementation constraints and schema details are in the backend source comments and database schema.
