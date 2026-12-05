# BlackSignal

![image](assets/bs_logo.png)

![License](https://img.shields.io/badge/License-MIT-blue)
![Python](https://img.shields.io/badge/Python-3.12-blueviolet)
![Docker](https://img.shields.io/badge/Docker-ready-0db7ed)
![Version](https://img.shields.io/badge/version-1.26.3-brightgreen)
![Maintained](https://img.shields.io/badge/maintained-yes-brightgreen)

**Version 1.26.3** · [Changelog](CHANGELOG.md) · [User handbook](docs/index.md) · [API reference](API.md)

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

This installs Docker Engine and Compose and adds your user to the `docker` group.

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

On boot the app indexes every paste file in `raw_pastes/` and generates
credentials.

With `-d`, the credentials banner is not shown in the terminal. Read it from:

```bash
docker compose logs app
cat data/.credentials
```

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

## Documentation

- [User handbook](docs/index.md)
- [Architecture and project structure](docs/developer-guide/architecture.md)
- [Hardware and performance](docs/operator-guide/performance.md)
- [Installation](docs/operator-guide/installation.md)
- [Authentication](docs/operator-guide/authentication.md)
- [Indexing](docs/operator-guide/indexing.md)
- [Backups](docs/operator-guide/operations.md)
- [Troubleshooting](docs/operator-guide/troubleshooting.md)
- [Using with Scavenger](docs/operator-guide/scavenger.md)

## LLM Integration (optional)

LLM features are disabled by default and entirely opt-in. Even without an API key the app behaves exactly as before.

- [LLM suggestions and reports](docs/user-guide/llm.md)
- [LLM auto-apply](docs/user-guide/llm-auto-apply.md)

The project currently supports [OpenRouter](https://openrouter.ai).

## API Documentation

See [API.md](API.md) for the full endpoint reference. When the app is running, `/api/docs` (Swagger UI) and `/api/redoc` are also available.

## Disclaimer

This software is provided for educational and research purposes only. Users are solely responsible for compliance with applicable laws and terms of service of any data source. Do not use this tool to store or distribute stolen data.

## License

[MIT](LICENSE) © rndinfosecguy
