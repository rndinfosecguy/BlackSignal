# Backups

## What to back up

BlackSignal keeps runtime state under `data/`:

```text
data/
├── pastes.db          # SQLite database
├── settings.json      # API key and runtime settings
├── reports/           # archived LLM reports
├── .credentials       # operator credentials
├── .auth.json         # password hash
└── .auth_secret       # session signing secret
```

`raw_pastes/` is input data. Back it up separately if it is not already managed elsewhere.

## Backup

```bash
docker compose down
tar -czf blacksignal-data-$(date +%F).tar.gz data/
docker compose up -d
```

If shutting down the container does not suit your use case use SQLite's backup command instead of copying the file:

```bash
sqlite3 data/pastes.db ".backup '/backup/pastes.db'"
```

Then copy `settings.json`, `reports/` and the auth files.

## Restore

```bash
docker compose down
mv data data.old
mkdir data
tar -xzf blacksignal-data-YYYY-MM-DD.tar.gz
docker compose up -d
```

Do not restore a database from a different schema version unless you are prepared to run the current startup migrations.

## Health checks

The container defines a Docker health check against `/api/health`, which checks that nginx and the backend can reach SQLite. The endpoint is unauthenticated and returns `{"status":"ok"}` with HTTP 200 when healthy, or HTTP 503 when database access fails.

```bash
docker compose ps
docker inspect --format '{{json .State.Health}}' "$(docker compose ps -q app)"
curl -fsS http://localhost:9090/api/health
```

Docker marks the container unhealthy when the check fails, but `restart: unless-stopped` only restarts on process exit. Use external monitoring or restart tooling if automatic recovery on unhealthy status is needed.

---

## Performance

Hardware sizing, storage, RAM and disk-headroom guidance is in [Hardware and performance](performance.md).

## Useful checks

```bash
docker compose logs app
docker compose stats
du -sh data raw_pastes
```
