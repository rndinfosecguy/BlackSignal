# Getting started

## Open the app

Start BlackSignal and open the configured URL, normally:

```text
http://localhost:9090
```

The application shows a login screen. A fresh install has no administrator
until one is created on the host with `manage.py create-admin`; see
[Authentication](../operator-guide/authentication.md). Existing installations
upgrade their previous single account to the initial Admin automatically; see
the [2.0 upgrade guide](../operator-guide/upgrade.md).

## First index

On boot BlackSignal indexes every file in the source folders under `raw_pastes/`.
The UI shows a progress screen while indexing and switches to the normal interface when it finishes.

If no data appears, check:

- `raw_pastes/` contains at least one source subfolder with files directly inside it
- the index status is no longer running (docker logs)
- **Settings → Storage** shows the number of indexed files and pastes

## Tabs

- **Dashboard**: global overview
- **Pastes**: search, filter, triage and open individual pastes
- **Reports**: saved LLM reports
- **Activity**: recent triage changes
- **Settings**: Admin-only maintenance, storage, LLM configuration, Users and Audit

Available actions depend on the signed-in account's role (Viewer, Analyst or
Admin). Use the account menu in the header to change your own password or sign
out.

## Basic workflow

1. Search or filter for the data you need.
2. Optionally save the filter set with **Saved searches**.
3. Open a paste from the card list.
4. Review its findings and content.
5. Set the triage state, add a note and save.
6. Use Triage Activity or the paste history to review or undo changes.
7. Optionally run LLM suggestions or create reports on the current filter.
