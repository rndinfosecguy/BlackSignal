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

## Project structure

```text
BlackSignal/
├── backend/
│   ├── main.py          # FastAPI app + routes + lru_cache response caching
│   ├── database.py      # SQLite/FTS5 schema, queries, indexed access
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
│   │   ├── components/      # Paste cards, detail view, Config, Activity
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
│   ├── .credentials     # Operator credentials
│   ├── .auth.json       # Password hash
│   └── .auth_secret     # Session signing secret
├── nginx/default.conf   # Reverse proxy, gzip and security headers
├── docker-entrypoint.sh # Credentials, nginx and backend startup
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

- `pastes` stores one row per indexed file, including content and triage state.
- `pastes_fts` is the FTS5 search index.
- `paste_meta` stores content hash, priority score, a `first_seen` copy used by the priority order index, and review state.
- `content_groups` stores duplicate-group sizes.
- `paste_secret_types` stores detected secret categories for a paste.
- `paste_indicators` stores hashed detection values for exact pivots, with a
  `migration_state` cursor for the background legacy backfill.
- `triage_suggestions` stores cached LLM suggestions by content hash.
- `triage_events` is the triage audit trail.
- `llm_usage` stores token and cost records per LLM request.

Implementation constraints and schema details are in the backend source comments and database schema.
