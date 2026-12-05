# Installation

## Requirements

- Ubuntu or a compatible Linux host
- Docker Engine and Docker Compose
- Local SSD or NVMe storage (strong recommendation for performance)
- 2 GB RAM minimum

`setup.sh` installs Docker and the Compose plugin, installs the fallback Compose binary as a CLI plugin, adds the invoking user to the `docker` group, and checks `docker compose` before reporting success.

## Prepare data

Place pastes under `raw_pastes/`, one subfolder per source:

```text
raw_pastes/
├── pastebin/
├── github/
├── dpaste/
├── pastesio/
└── ...
```

Only files directly inside a source folder are indexed. Nested folders are ignored.

## Start

```bash
docker compose up -d --build
```

The default port is `9090`. Change the mapping in `docker-compose.yml` if needed.

First boot creates credentials and starts indexing. Continue with [Authentication](authentication.md) to log in.

## Upgrade

```bash
git pull
docker compose up -d --build
```

Database migrations run automatically at startup. Back up `data/` before major upgrades is recommended.

## Stop

```bash
docker compose down
```
