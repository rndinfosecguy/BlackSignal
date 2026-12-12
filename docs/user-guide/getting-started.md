# Getting started

## Open the app

Start BlackSignal and open the URL shown in the credentials banner:

```text
http://localhost:9090
```

The application shows a login screen. Use the credentials from [Authentication](../operator-guide/authentication.md).

## First index

On boot BlackSignal indexes every file in the source folders under `raw_pastes/`.
The UI shows a progress screen while indexing and switches to the normal interface when it finishes.

If no data appears, check:

- `raw_pastes/` contains at least one source subfolder with files directly inside it
- the index status is no longer running (docker logs)
- the Config tab shows number of indexed files and pastes

## Tabs

- **Dashboard**: global overview
- **Pastes**: search, filter, triage and open individual pastes
- **Report Archive**: saved LLM reports
- **Triage Activity**: recent triage changes
- **Config**: reindexing, storage, LLM settings and audit retention

## Basic workflow

1. Search or filter for the data you need.
2. Optionally save the filter set with **Saved searches**.
3. Open a paste from the card list.
4. Review its findings and content.
5. Set the triage state, add a note and save.
6. Use Triage Activity or the paste history to review or undo changes.
7. Optionally run LLM suggestions or create reports on the current filter.
