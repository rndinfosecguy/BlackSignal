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

## There is no administrator account / first login

A fresh install does not create an automatic password. Create the first
administrator from the host:

```bash
docker compose exec app python3 manage.py create-admin --username admin
```

Then refresh the login page. The command prompts for a password with echo
disabled; the password must be at least 12 characters.

If accounts already exist and the Admin password is lost:

```bash
docker compose exec app python3 manage.py list-users
docker compose exec app python3 manage.py reset-password --username admin
```

The reset command updates the password and invalidates that user's existing
sessions. It does not need the old password. Avoid deleting `data/pastes.db` to
fix a login problem because it also removes accounts, saved searches and audit
history.

## AUTH_PASSWORD is ignored

`AUTH_USER` and `AUTH_PASSWORD` only bootstrap the first Admin while the
`users` table is empty. Once any account exists they are intentionally ignored
and never overwrite or reset passwords.

```bash
docker compose exec app python3 manage.py list-users
docker compose exec app python3 manage.py reset-password --username admin
```

Remove `AUTH_USER`/`AUTH_PASSWORD` from the environment after initial setup if
they are no longer needed.

## I am blocked by a required password change

Accounts created by an Admin, or whose password an Admin reset, must choose a
new password before using the rest of the app. Sign in with the temporary
password and complete the Change password prompt. If the user cannot sign in,
an Admin can reset the password again from **Settings → Users**.

## I get Forbidden or Permission denied

Permissions are assigned by role and enforced by the server:

- **Viewer**: read-only workspace access, own saved searches and own password.
- **Analyst**: Viewer plus export, single/identical/selected triage, single-event undo and LLM actions.
- **Admin**: Analyst plus bulk triage, batch undo, report deletion, LLM configuration, Settings, reindex/purge, audit retention, user management and Admin audit.

Ask an Admin to adjust the account role if the action is part of the user's
responsibilities. See [Permissions and role policy](../developer-guide/permissions.md).

## Login fails after upgrading from 1.x

Check `docker compose logs app` for the legacy migration message. If migration
did not produce a usable password, try the old admin password once more and
then use `manage.py list-users` and `manage.py reset-password`. Full steps are
in the [2.0 upgrade guide](upgrade.md). Do not remove the database.

## No results after adding files

- Confirm files are directly inside a source folder.
- Confirm files are at least 32 bytes.
- Check `GET /api/index-status`.
- Run a standard reindex from **Settings → Maintenance**.
- Check **Settings → Storage** for indexed file and paste counts.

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

- Confirm an OpenRouter key is set in **Settings → LLM** (Admin only).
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

## Saved search counts stay at Pending evaluation

- Saved searches are personal to the signed-in account. Check that you are signed in as the account that created the saved search.
- Saved searches are counted in the background, not when the panel opens.
- A new or edited saved search is picked up within about 15 seconds.
- Existing saved searches are re-evaluated one at a time after indexing runs.
- Evaluation pauses while indexing is active.
- Check the logs for saved search evaluation errors.
- With many saved searches, counts update over several indexing runs.

## Search or filters are slow after an upgrade

The filter covering indexes and the reindex mtime index are built once in the background after the initial index. Until the build finishes, the previous query plans are used.

- Check the logs for `Built filter order indexes: ...`.
- Wait for the background build to finish, then retry.
- The first broad search after a cold start can still be slower while FTS pages are read from disk.
- Avoid shared folders and network mounts for `data/` and `raw_pastes/`.

## Pivot results look stale after a detector update

- Indicator rows are refreshed when paste content or secret types change.
- A detector update that changes only the detected values within the same type
  does not refresh existing indicator rows on a full reindex.
- Purge and rebuild the database if the stale values matter.
- Otherwise wait for the affected paste content to change.

## Scheduled reindex starts slowly

The first incremental run after an upgrade may spend time loading stored file mtimes until `idx_pastes_modified_id` exists. The scheduler logs:

```text
Loaded N stored mtimes in X.XXs
```

After the index is built, this value should drop sharply.

## Disk space is low

**Settings → Storage** shows free space and inodes for the data and temp volumes. Free space or move `data/` to a larger local disk. Large reindexes need extra headroom for temporary sort files.
