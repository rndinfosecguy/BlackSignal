# Search and filters

## Search

Search uses SQLite FTS5. Plain text is treated as a phrase. FTS5 operators are passed through when present:

```text
password
"database dump"
email:password*
```

An invalid FTS5 expression returns a query error instead of partial results.

## Filters

The Pastes toolbar supports:
- source
- content type
- detected secret type
- exact indicator values
- triage state
- changed since triage
- date range
- only pastes with secrets

Filters combine. Multiple values inside one filter category are ORed; different filter categories are ANDed.

## Exact indicator filters

An **indicator** is one exact detected value, such as a single AWS key, email address or crypto address. An exact indicator filter matches one detection type and that one value.

Add indicators from the investigation tray in a paste detail, or pass `indicator_type` and `indicator_value` to the API.

- Multiple exact indicators combine with AND.
- Active indicators appear as removable pills.
- Exact indicator counts use the `paste_indicators` value index.
- Values longer than the indicator cap cannot be used.

## Saved searches

The **Saved searches** button stores the current filter definition under a name.

- Saved searches are personal to the signed-in account.
- The UI requires at least one filter or search term before saving.
- Counts are calculated in the background, not during the request.
- An existing saved search is evaluated after each indexing run.
- New saved searches are evaluated as pending entries.
- New-match counts use pastes first seen since the previous evaluation.
- **Apply** restores the saved filters in the Pastes view.
- Saved searches never store a result set and never change triage state.

See [Investigation, pivots and saved searches](investigation.md) for the full workflow.

Use **Clear all filters** to reset everything except the current Group and Sort settings.

## Group and sort

**Group** controls whether results are displayed as a flat list or grouped by source or content type.

**Sort** supports:
- newest
- priority
- most duplicates

Priority is a deterministic score based on detection categories and passwords.

Most duplicates orders by the size of the identical-content group.

## Exports

The Export menu downloads the current filtered result set as CSV or JSON.

Selected related copies or pivot results can be exported separately as JSON from the paste detail. That export contains only the selected paste ids.

See [API.md](../../API.md) for the exact export parameters.
