# BlackSignal

![image](assets/bs_logo.png)

![License](https://img.shields.io/badge/License-MIT-blue)
![Python](https://img.shields.io/badge/Python-3.12-blueviolet)
![Docker](https://img.shields.io/badge/Docker-ready-0db7ed)
![Version](https://img.shields.io/badge/version-1.20.0-brightgreen)
![Maintained](https://img.shields.io/badge/maintained-yes-brightgreen)

**Version 1.20.0** · [Changelog](CHANGELOG.md) · [API reference](API.md)

A fast, self-hosted web application to **browse, search, categorize and analyze paste data** from multiple paste sites (e.g. Pastebin, GitHub Gists, dpaste, pastes.io). It indexes pastes into a full-text search engine and automatically flags **sensitive information** - leaked credentials, API keys, private keys, connection strings and more.

Best used in combination with my paste scraper project [rndinfosecguy/Scavenger](https://github.com/rndinfosecguy/Scavenger).

> **FOR RESEARCH ONLY.** This tool is intended for researchers and defenders to detect exposed secrets on public paste sites before attackers exploit them. Do not host or distribute breach data.

---

## Features

### Dashboard
![image](assets/example.jpg)

### Analyze Pastes
![image](assets/example2.jpg)

- **Search & browse** - full-text search (SQLite FTS5) 
- **Filtering** - by source site, detected content type, sensitive-data categories, technical/personal classification and triage state
- **Sensitive-data detection** - automatic regex/keyword scanning for:
  `email:password`, `credential_assignment`, `private_key`, `aws_key`, `github_token`, `github_pat`, `stripe_key`, `google_api_key`, `jwt_token`, `slack_token`, `discord_token`, `connection_string`, `onion_address`, `auth_header`, `credit_card`, `sql_user_insert`, `mysql_connect`, `wp_config`, `client_secret` + custom search terms via `backend/searchterms.txt`
- **Personal data detection** - identifies exposed personally identifiable information: `personal_email`, `ssn` (US Social Security Numbers), `passport` (passport numbers), `btc_address` (Bitcoin wallet addresses), `eth_address` (Ethereum wallet addresses), `name_dob` (name + date of birth on the same line)
- **Detailed paste view** - detected secrets are shown at the top. Whole paste with inline highlighting can be expanded.
- **Triage workflow** - mark each paste as `New`, `Reviewed`, `False positive` or `Escalated`, with a note and the reviewer recorded. Filter and count by triage state, and the selection survives re-indexing (only a full purge clears it).
- **Duplicate handling** - identical pastes are grouped by content hash. A decision can be applied to every copy, and newly indexed copies inherit the most recent decision automatically.
- **Priority queue** - a deterministic priority score from the detected categories (private keys first, then credentials/tokens, then PII), with **Priority / Newest** sorting and a **Needs triage** preset for all unreviewed pastes. Pastes changed after review can be filtered separately.
- **Syntax highlighting** - highlight.js for different coding languages
- **Dashboard** - overview tab showing technical and personal detection rates, triage progress (including a reviewed percentage), source/type distributions, and per-type breakdowns
- **Comprehensive reindex** - optional full-content scan mode (bypasses size limits) for deep inspection of large files
- **Periodic re-indexing** - automatic daily scan for new/changed pastes (interval configurable in the Config tab)
- **Export findings** - download search results as CSV or JSON with the current filter state
- **LLM analysis per paste (optional)** -  produces a structured markdown summary with technical and personal findings plus a risk assessment. Requires an OpenRouter API key (see [LLM Integration](#llm-integration-optional)).
- **LLM batch report (optional)** - analyzes every paste matching the current filters individually, then creates an overall security report..
- **LLM triage suggestions (optional)** - suggests `Reviewed`, `False positive` or `Escalated` with a confidence score. Suggestions can be accepted or dismissed from the paste detail view.
- **Report archive** - every LLM analysis (single and batch) is saved under `data/reports/` and listed in the **Report Archive** tab, where reports can be viewed, downloaded, or deleted. They survive restarts. the most recent 100 reports are kept.
- **Authentication** - credentials auto-generated on first boot and stored in `data/.credentials`. The session cookie persists across refreshes (7 days), and HTTP Basic is available for API clients such as `curl`.

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python, FastAPI, uvicorn |
| Database | SQLite 3 + FTS5 (full-text) |
| Frontend | React, Vite, Tailwind CSS v4, highlight.js |
| Reverse proxy / auth | nginx + app-level auth (cookie session / HTTP Basic) |
| LLM (optional) | OpenRouter API (`llama-3.1-8b` for reports, `llama-3.3-70b` for triage) |
| Runtime | Docker / docker-compose |

## Architecture

```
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

## Project Structure

```
BlackSignal/
├── backend/
│   ├── main.py          # FastAPI app + routes + lru_cache response caching
│   ├── database.py      # SQLite/FTS5 schema, queries, indexed access
│   ├── indexer.py       # Walk raw_pastes/, detect content types
│   ├── detector.py      # Sensitive-data regex/keyword patterns
│   ├── llm.py           # OpenRouter integration (per-paste analysis + report aggregation)
│   ├── reports.py       # Persistent LLM report archive (data/reports/)
│   ├── scheduler.py     # Periodic re-indexing (APScheduler), threaded pipeline
│   └── searchterms.txt  # Custom search terms - add terms here & reindex to apply
├── frontend/
│   ├── src/
│   │   ├── App.tsx          # Main UI (filter state, indexing overlay, LLM report)
│   │   ├── hooks/           # usePastes - data fetching, index-status polling
│   │   ├── components/      # PasteCard, PasteDetail, FilterChips, ConfigTab, …
│   │   └── styles/          # Tailwind v4 + dark hacker theme
│   └── public/bs_logo.png
├── raw_pastes/          # Paste data (one subdir per source, gitignored contents)
├── data/                # Runtime DB, credentials, settings, reports/ (created by the app when needed)
├── nginx/default.conf   # Reverse proxy + gzip + security headers
├── docker-entrypoint.sh # Generates auth creds, starts nginx + backend
├── Dockerfile           # Multi-stage build (node → python)
├── setup.sh             # One-command Docker + Compose installer
├── VERSION              # Semantic version number
├── CHANGELOG.md         # Version history
├── API.md               # REST API reference
└── docker-compose.yml
```

## Quick Start

### 0. Install required software
```bash
./setup.sh
```

### 1. Prepare your data

Place pastes into `raw_pastes/`, one subfolder per source site (name = source):

Example
```
raw_pastes/
├── pastebin/
├── github/
├── dpaste/
└── pastesio/
```

### 2. Run

```bash
docker compose up -d --build
```

> Default port is `9090`. Edit in `docker-compose.yml`.

On first boot the app indexes every paste file in `raw_pastes/` and prints generated credentials. During indexing the web UI shows a progress bar with file count; once complete it automatically switches to the normal interface.

```
┌──────────────────────────────────────┐
│     BlackSignal Web App Credentials  │
│                                      │
│  URL:     http://localhost:9090      │
│  Username: admin                     │
│  Password: <random>                  │
└──────────────────────────────────────┘
```

The credentials are persisted in the folder `data`. To set a fixed password in the docker compose file, add:

```yaml
environment:
  - AUTH_PASSWORD=your-password
```

If you change the published port, also set `PUBLIC_URL` in `docker-compose.yml` (e.g. `http://localhost:8080`) so the first-boot credentials show the correct address.

### 3. Open

Visit `http://localhost:9090`

## LLM Integration (optional)

The LLM features are **disabled by default** and entirely opt-in - without an API key the app behaves exactly as before. When enabled, paste content (first 200 KB per paste) is sent to [OpenRouter](https://openrouter.ai) for analysis. Obviously you need a balance on your [OpenRouter](https://openrouter.ai) account.

### Enable

1. Get an API key from [openrouter.ai/keys](https://openrouter.ai/keys).
2. Add it in the **Config** tab of the web UI, or edit `data/settings.json`:

```json
{
  "openrouter_key": "sk-or-v1-..."
}
```

Settings live in `data/settings.json` (file mode `0600` - treat it like a secret). Older installs that still have `data/openrouter.json` are migrated automatically on startup (the old file is renamed to `openrouter.json.migrated`).

### Usage

- **Per paste** - open a paste and click **Analyze with LLM** for a structured analysis. The model looks for sensitive values and for **relationships/combinations** across lines (credential bundles, PII composites, infrastructure maps).
- **Batch** - apply filters, then open the **AI** menu on the Pastes toolbar and choose **LLM Report**. Every visible paste is analyzed individually. Report is rendered from a fixed template (executive summary, risk, highlights, correlated findings, categories, detailed findings, pastes analyzed).
- **Triage** - open the **AI** menu on the Pastes toolbar and choose **Triage suggestions** to suggest `Reviewed`, `False positive` or `Escalated` for the filtered set.
- **Consistent structure** - analyses are requested as JSON, validated, and rendered deterministically, so every report has the same sections regardless of model wording. The structured result is stored as `analysis.json` next to the report.
- **Risk score** - each report carries a 0-100 score with the scale printed in the report: 0-24 Low, 25-49 Medium, 50-74 High, 75-100 Critical. The score is derived from the identified findings (severity, combination/context findings, category breadth, and cross-paste reuse), not proposed by the model, so it always reflects what was actually found. The Report Archive shows a colour-coded rating badge per entry (or "No rating" for legacy/unstructured reports).
- **Archive** - every analysis is saved automatically and listed in the **Report Archive** tab.

### Limits

- Only the first **200 KB** of each paste is analyzed.
- Batch reports cover at most **500** pastes per run.
- The archive keeps the newest `REPORT_ARCHIVE_MAX` reports (default **100**).

## API Documentation

See [API.md](API.md) for the full endpoint reference. When the app is running, `/api/docs` (Swagger UI) and `/api/redoc` are also available.

## Disclaimer

This software is provided for educational and research purposes only. Users are solely responsible for compliance with applicable laws and terms of service of any data source. Do not use this tool to store or distribute stolen data.

## License

[MIT](LICENSE) © rndinfosecguy
