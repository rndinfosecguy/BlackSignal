# BlackSignal

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/bs_logo.png">
  <img src="assets/bs_logo_light.png" alt="BlackSignal" width="520">
</picture>

![License](https://img.shields.io/badge/License-MIT-blue)
![Python](https://img.shields.io/badge/Python-3.12-blueviolet)
![Docker](https://img.shields.io/badge/Docker-ready-0db7ed)
![Version](https://img.shields.io/badge/version-2.0.1-brightgreen)
![Maintained](https://img.shields.io/badge/maintained-yes-brightgreen)

**Version 2.0.1** · [Changelog](CHANGELOG.md) · [User handbook](docs/index.md) · [API reference](API.md)

A fast, self-hosted web application to **browse, search, categorize and analyze paste data** from multiple paste sites (e.g. Pastebin, GitHub Gists, dpaste, pastes.io). It indexes pastes into a full-text search engine and automatically flags **sensitive information** - leaked credentials, API keys, private keys, connection strings and more.

Best used in combination with my paste scraper project [rndinfosecguy/Scavenger](https://github.com/rndinfosecguy/Scavenger).

> **FOR RESEARCH ONLY.** This tool is intended for researchers and defenders to detect exposed secrets on public paste sites before attackers exploit them. Do not host or distribute breach data.

---

## Features

### Dashboard
<a href="assets/example.png?raw=true">
  <img src="assets/example.png" alt="Dashboard screenshot" width="720">
</a>

### Analyse Pastes
<a href="assets/example2.png?raw=true">
  <img src="assets/example2.png" alt="Analyze Pastes screenshot" width="720">
</a>

### Paste Details
<a href="assets/example3.png?raw=true">
  <img src="assets/example3.png" alt="Paste Details screenshot" width="720">
</a>

- **Search and browse** - FTS5 full-text search, source/type/secret/triage/date filters, grouping, priority and duplicate sorting, detailed paste view and CSV/JSON export.
- **Sensitive-data detection** - regex and keyword scanning for technical and personal data, with finding details and inline content highlighting. See [Detection](docs/user-guide/detection.md).
- **Investigation** - related copies, indicator pivots (look up every other paste that contains the same exact detected value, such as one AWS key or one email address), an investigation tray and exact indicator filters. See [Investigation, pivots and saved searches](docs/user-guide/investigation.md).
- **Triage** - New, Reviewed, False positive and Needs action states, notes, reviewer tracking, identical-content bulk apply and automatic duplicate decisions.
- **Triage audit** - per-paste history, grouped Triage Activity, source filters, historical events, batch tracking and undo.
- **Roles and user accounts** - Admin, Analyst and Viewer accounts.
- **Dashboard** - global detection and triage overview, including breakdowns by source and detection type.
- **LLM analysis (optional)** - per-paste analysis, batch reports, triage suggestions, per-run auto-apply, usage and a report archive.
- **Indexing** - standard, comprehensive and purge reindex modes, plus incremental scheduled indexing with configurable interval and workers.
- **Operations** - Settings, authentication, disk/inode monitoring, audit retention and runtime settings.

## Key terms

- **Detection type or secret type**: the category of a match, such as `aws_key`,
  `personal_email` or `private_key`.
- **Indicator**: the exact detected value, such as one AWS key, one email address
  or one crypto address.
- **Indicator pivot**: find every other paste that contains the same exact
  indicator value and type.
- **Related copies**: pastes with identical content.
- **Saved search**: a stored filter definition with background match counts. It
  does not store a result set.

See the full [glossary](docs/glossary.md).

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

> Default URL is `http://localhost:9090`. The port is bound to `127.0.0.1`
> only. To expose it on the network, see
> [Network exposure](docs/operator-guide/installation.md#network-exposure).

On boot the app indexes every paste file in `raw_pastes/`. A fresh install has
no user accounts yet; the login page shows a setup notice and the container log
includes the command to create the first administrator:

```bash
docker compose exec app python3 manage.py create-admin --username admin
```

The command prompts for a password (minimum 12 characters).
See [Authentication](docs/operator-guide/authentication.md) for roles
and account management, or the [2.0 upgrade guide](docs/operator-guide/upgrade.md)
when upgrading an existing installation.

### 3. Open

Visit `http://localhost:9090` and sign in with the account you created.

## Tech Stack

| Layer | Technology |
|---|---|
| Backend | Python, FastAPI, uvicorn |
| Database | SQLite 3 + FTS5 (full-text) |
| Frontend | React, Vite, Tailwind CSS v4, highlight.js |
| Reverse proxy / auth | nginx + app-level auth (cookie session / HTTP Basic) |
| LLM (optional) | OpenRouter API (DeepSeek V4.1 Flash by default for reports and triage; configurable) |
| Runtime | Docker / docker-compose |

## LLM Integration (optional)

LLM features are disabled by default and entirely opt-in. Even without an API key the app behaves exactly as before.

- [LLM suggestions and reports](docs/user-guide/llm.md)
- [LLM auto-apply](docs/user-guide/llm-auto-apply.md)

The project currently supports [OpenRouter](https://openrouter.ai).

## Documentation

- [User handbook](docs/index.md)
- [2.0 upgrade guide](docs/operator-guide/upgrade.md)
- [Glossary](docs/glossary.md)
- [API reference](API.md) - Swagger UI at `/api/docs`, ReDoc at `/api/redoc`

## Disclaimer

This software is provided for educational and research purposes only. Users are solely responsible for compliance with applicable laws and terms of service of any data source. Do not use this tool to store or distribute stolen data.

## License

[MIT](LICENSE) © rndinfosecguy
