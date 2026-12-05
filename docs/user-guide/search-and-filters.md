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
- triage state
- changed since triage
- date range
- only pastes with secrets

Filters combine. Multiple values inside one filter are ORed; different filters are ANDed.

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

See [API.md](../../API.md) for the exact export parameters.
