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

The default URL is `http://localhost:9090`. The port is bound to `127.0.0.1`
only, so other machines cannot connect by default.

First boot starts indexing. A fresh install has no user accounts until you create an administrator with `docker compose exec app python3 manage.py create-admin --username admin`. Continue with [Authentication](authentication.md) to log in. Existing installations should follow the [2.0 upgrade guide](upgrade.md).

## Network exposure

The host binding is controlled by `BIND_ADDRESS`:

```bash
# Localhost only (default)
docker compose up -d --build

# Or explicitly:
BIND_ADDRESS=127.0.0.1 docker compose up -d --build
```

To expose the app on all interfaces:

```bash
BIND_ADDRESS=0.0.0.0 \
PUBLIC_URL=http://192.168.1.50:9090 \
docker compose up -d --build
```

To bind one interface only:

```bash
BIND_ADDRESS=192.168.1.50 \
PUBLIC_URL=http://192.168.1.50:9090 \
docker compose up -d --build
```

`PUBLIC_URL` is used for the configured public address and setup messaging. Set it to the URL users actually open.

For a local `.env` file:

```text
BIND_ADDRESS=127.0.0.1
PUBLIC_URL=http://127.0.0.1:9090
```

If the container is already running, recreate it after changing the binding:

```bash
docker compose up -d --force-recreate
```

Before exposing the app remotely:

- create strong, unique account passwords (minimum 12 characters)
- restrict the port with a firewall
- use HTTPS if the app leaves a trusted network
- do not set `AUTH_COOKIE_SECURE=true` unless HTTPS is configured

For automated fresh installs, `AUTH_USER` and `AUTH_PASSWORD` can create the first Admin while the `users` table is empty. They are ignored once any account exists.

## Upgrade

```bash
git pull
docker compose up -d --build
```

Database migrations run automatically at startup. Back up `data/` before major upgrades. For the migration details and post-upgrade checks, see [Upgrading to BlackSignal 2.0](upgrade.md).

## Stop

```bash
docker compose down
```
