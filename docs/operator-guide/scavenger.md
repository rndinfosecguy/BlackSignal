# Using with Scavenger

[Scavenger](https://github.com/rndinfosecguy/Scavenger) is a separate collection project. BlackSignal can index its raw paste directory without sharing code or a database.

## Mount the raw directory

Point the BlackSignal volume at Scavenger's raw pastes, read-only:

```yaml
volumes:
  - /path/to/Scavenger/data/raw_pastes:/app/raw_pastes:ro
  - ./data:/app/data
```

Then start BlackSignal normally:

```bash
docker compose up -d --build
```

Do not mount Scavenger's entire `data/` directory. BlackSignal must use its own `data/` for its database, reports, settings, accounts and session signing secret.

## Source folders

Scavenger writes one folder per source, for example:

- `pastebin`
- `github`
- `dpaste`
- `pastesio`
- `pastecode`
- `gitlab`
- `ideone`
- `pastegg`

BlackSignal treats each folder as a source.

## Archiving

Scavenger can zip and remove raw paste files after roughly 48,000 files per source. BlackSignal does not read those ZIP archives.

For complete coverage, set Scavenger's `configs/archive.json` to:

```json
{
  "enabled": false
}
```

Otherwise, pastes archived before BlackSignal indexes them will not appear.

## Reindexing

Scavenger writes continuously. The BlackSignal scheduler uses incremental indexing, so a shorter interval might be reasonable:

`docker-compose.yml`
```yaml
environment:
  - REINDEX_INTERVAL=300
```

Avoid triggering a full manual reindex for every new paste.

## What not to do

- Do not mount Scavenger's `files_with_passwords/` or `otherSensitivePastes/`. BlackSignal runs its own detection on the raw files.
- Do not share the same SQLite database.
- Do not point both projects at the same `data/` directory.
- Do not symlink the raw directory when a read-only bind mount works.
