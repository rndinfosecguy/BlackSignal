# Troubleshooting

## The app does not start

Check the logs:

```bash
docker compose logs app
```

Common causes:

- database migration error
- unwritable `data/` directory
- missing `libmagic` in a custom image
- exhausted disk or inodes

Back up `data/` before changing files.

## I cannot find the first-boot password

With `docker compose up -d`, the banner is not printed in the terminal.

```bash
docker compose logs app
cat data/.credentials
```

If `data/.credentials` already existed, the app was not on its first boot and no new password was generated. See [Authentication](authentication.md).

## Login fails after changing AUTH_PASSWORD

A non-empty `AUTH_PASSWORD` should rewrite credentials on startup. Confirm it is actually in the container:

```bash
docker compose config | grep -A5 AUTH
```

If needed, reset the auth files:

```bash
docker compose down
rm -f data/.credentials data/.auth.json data/.auth_secret
docker compose up -d --force-recreate
```

## No results after adding files

- Confirm files are directly inside a source folder.
- Confirm files are at least 32 bytes.
- Check `GET /api/index-status`.
- Run a standard reindex from Config.
- Check the Config tab's indexed file and paste counts.

## Indexing appears stuck

Large files, slow storage or a network filesystem can make indexing very slow.

- Check `docker compose logs app`.
- Check CPU, disk and inode usage.
- Avoid shared folders and network mounts for `data/` and `raw_pastes/`.
- Lower `INDEX_WORKERS` if the host is saturated.

## Dashboard and Pastes disagree

This is expected. The Dashboard always shows global totals. The Pastes tab and its
filters show only the current result set.

## LLM features are disabled

- Confirm an OpenRouter key is set in Config.
- Check `/api/llm/config`.
- Check the OpenRouter error in the UI or logs.
- Invalid keys, rate limits and provider errors are reported without changing
  paste data.

## Auto-apply did nothing

- Confirm at least one category is checked.
- Confirm the paste is still New.
- Check the confidence threshold.
- Mixed-category content groups are skipped.
- A category with zero candidates cannot be applied.

## Disk space is low

The Config tab shows free space and inodes for the data and temp volumes. Free space or move `data/` to a larger local disk. Large reindexes need extra headroom for temporary sort files.
