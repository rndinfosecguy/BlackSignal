# BlackSignal

![image](assets/bs_logo.png)

![License](https://img.shields.io/badge/License-MIT-blue)
![Python](https://img.shields.io/badge/Python-3.12-blueviolet)
![Docker](https://img.shields.io/badge/Docker-ready-0db7ed)
![Version](https://img.shields.io/badge/version-1.26.1-brightgreen)
![Maintained](https://img.shields.io/badge/maintained-yes-brightgreen)

**Version 1.26.1** · [Changelog](CHANGELOG.md) · [API reference](API.md)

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
- **Triage workflow** - mark each paste as `New`, `Reviewed`, `False positive` or `Needs action`, with a note and the reviewer recorded. Filter and count by triage state, and the selection survives re-indexing (only a full purge clears it).
- **Triage audit** - every triage change records its old/new state. The paste detail shows its own history for the latest change, and the **Triage Activity** tab groups recent changes by paste with expandable history. Events for pastes that are no longer indexed are kept and labelled **historical**.
- **Duplicate handling** - identical pastes are grouped by content hash. A decision can be applied to every copy, and newly indexed copies inherit the most recent decision automatically.
- **Syntax highlighting** - highlight.js for different coding languages
- **Dashboard** - overview tab showing technical and personal detection rates, triage progress (including a reviewed percentage), source/type distributions, per-type breakdowns, and a triage breakdown by source and detection type
- **Comprehensive reindex** - optional full-content scan mode (bypasses size limits) for deep inspection of large files
- **Periodic re-indexing** - automatic daily scan for new/changed pastes (interval configurable in the Config tab)
- **Export findings** - download search results as CSV or JSON with the current filter state
- **LLM analysis per paste (optional)** -  produces a structured markdown summary with technical and personal findings plus a risk assessment.
- **LLM batch report (optional)** - analyzes every paste matching the current filters individually, then creates an overall security report.
- **LLM triage suggestions (optional)** - suggests `Reviewed`, `False positive` or `Needs action` with a confidence score. Suggestions can be accepted or dismissed from the paste detail view.
- **LLM auto-apply (optional)** - after a triage run, choose which suggestion categories to apply.
- **LLM usage tracking (optional)** - records token counts and the cost reported by OpenRouter for every request. An optional monthly budget warning is available.
- **Report archive** - every LLM analysis (single and batch) is saved under `data/reports/` and listed in the **Report Archive** tab, where reports can be viewed, downloaded, or deleted. They survive restarts. the most recent 100 reports are kept.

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

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python, FastAPI, uvicorn |
| Database | SQLite 3 + FTS5 (full-text) |
| Frontend | React, Vite, Tailwind CSS v4, highlight.js |
| Reverse proxy / auth | nginx + app-level auth (cookie session / HTTP Basic) |
| LLM (optional) | OpenRouter API (`llama-3.1-8b` for reports, `llama-3.3-70b` for triage) |
| Runtime | Docker / docker-compose |

## Hardware Requirements

Sizing depends mainly on the raw paste volume and the resulting SQLite/FTS index, not on the number of users (the app is single-user oriented).
During tests and development I run this app in a VM with 4 vCPU and 6GB RAM (working on about 10k pastes)

| Tier | Typical dataset | CPU | RAM | Disk |
|---|---|---|---|---|
| Minimum | up to ~10k pastes, <1 GB DB | 2 vCPU | 2 GB | 10 GB SSD |
| Recommended | ~100k pastes, multi-GB DB | 4 vCPU | 8 GB | 50-100 GB SSD/NVMe |
| Large | 1M+ pastes, tens of GB | 8+ vCPU | 16-32 GB | NVMe, 2-3x data size |

- **Disk:** local SSD or NVMe. This is the biggest factor for SQLite query speed, especially cold queries, FTS searches and large sorts. Avoid network shares (NFS/SMB) and VM shared folders such as hgfs for `raw_pastes/` or `data/`; random I/O and SQLite temp sorts can be 10-100x slower there.
- **RAM:** extra memory becomes OS page cache for SQLite. Since the app uses a small SQLite page cache, the OS cache is what keeps warm queries and the dashboard fast. Once the working set fits in RAM, query latency drops sharply.
- **CPU:** mainly affects reindexing (content-type detection and regex scanning), concurrent readers and UI responsiveness. A single SQLite query is single-threaded, so extra vCPUs do not make one query faster.
- **Free space:** budget at least 2-3x the raw paste size for SQLite, FTS indexes, temporary sort files and reindex headroom. The Config tab shows live free space and inodes for both the data volume and the container temp directory. The temp filesystem matters because large statistics and FTS sorts use it.

### What affects performance most

1. **Storage latency and IOPS.** This is the biggest factor. The database is SQLite with FTS5; cold statistics, sorts and reindex passes are disk-bound. A local SSD changes seconds into milliseconds.
2. **Dataset size and content volume.** Everything scales with the indexed bytes and the FTS index, not just the number of rows. Large `secrets_detail` payloads make the `pastes` table much bigger.
3. **Reindexing cost.** A full pass reads every file, runs detection on up to the first 200 KB of each paste and writes FTS rows. A comprehensive reindex or a purge is significantly slower than an incremental run.
4. **RAM and OS cache.** With enough RAM the OS caches the small indexes used by filters, stats and duplicate sorting; repeated queries stay fast.

**In short:** storage latency and RAM page cache determine query speed; CPU determines indexing speed and concurrency. A fast CPU will not rescue slow storage.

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

## LLM Integration (optional)

The LLM features are **disabled by default** and entirely opt-in - without an API key the app behaves exactly as before. When enabled, you have a few more features to analyse and triage pastes. The project currently just supports [OpenRouter](https://openrouter.ai).

### Enable

1. Get an API key from [openrouter.ai/keys](https://openrouter.ai/keys).
2. Add it in the **Config** tab of the web UI, or edit `data/settings.json`:

```json
{
  "openrouter_key": "sk-or-v1-..."
}
```

### Usage

- **Per paste** - open a paste and click **Analyze with LLM** for a structured analysis. The model looks for sensitive values and for **relationships/combinations** across lines (credential bundles, PII composites, infrastructure maps).
- **Batch** - apply filters, then open the **AI** menu on the Pastes toolbar and choose **LLM Report**. Every paste matching your filters is analysed individually. The overall report is rendered from a fixed template (executive summary, risk, highlights, correlated findings, categories, detailed findings, pastes analyzed).
- **Triage** - open the **AI** menu on the Pastes toolbar and choose **Triage suggestions** to suggest `Reviewed`, `False positive` or `Needs action` for your current filter settings.
- **Risk score** - each report carries a 0-100 score with the scale printed in the report: 0-24 Low, 25-49 Medium, 50-74 High, 75-100 Critical. The score is derived from the identified findings (severity, combination/context findings, category breadth, and cross-paste reuse).
- **Archive** - every analysis is saved automatically and listed in the **Report Archive** tab.

### Limits

- Only the first **200 KB** of each paste get analysed.
- Batch reports cover at most **500** pastes per run (triage suggestions at most **100**).
- The archive keeps the newest `REPORT_ARCHIVE_MAX` reports (default **100**).

### Models used
- `llama-3.1-8b` for reports
- `llama-3.3-70b` for triage

## API Documentation

See [API.md](API.md) for the full endpoint reference. When the app is running, `/api/docs` (Swagger UI) and `/api/redoc` are also available.

## Disclaimer

This software is provided for educational and research purposes only. Users are solely responsible for compliance with applicable laws and terms of service of any data source. Do not use this tool to store or distribute stolen data.

## License

[MIT](LICENSE) © rndinfosecguy
