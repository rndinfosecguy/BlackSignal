# Glossary

These terms are used throughout the interface and documentation.

## Paste

One indexed file. A paste has an id, source, filename, content, detection results and triage state.

## Content group

All pastes whose content is byte-for-byte identical. Related copies and duplicate counts are based on this grouping.

## Detection

One match produced by the scanner. A detection has a type, a line number and the matched value.

## Detection type or secret type

The category of a detection, such as `aws_key`, `personal_email`, `private_key` or `btc_address`. The same type is used by filters, badges, dashboard counts and pivots.

## Indicator

The specific detected value used for investigation, such as one AWS key, one email address or one crypto address.

The indicator index stores a hash of the value together with its detection type. It never stores the raw value in the pivot index.

## Indicator pivot

A lookup that finds every other paste containing the same exact indicator value and the same detection type.

Example: select an email address in one paste and pivot to every paste that contains that exact email address.

## Exact indicator filter

A normal search filter for one detection type and one exact value. It is the same match as a pivot, but it is applied to the main Pastes result list and can be combined with other filters.

## Related copies

Pastes with identical content. A related-copy lookup returns the other members of the same content group.

## Investigation tray

A temporary collection of pinned values in the paste detail. It can hold source, content type, secret type and exact indicator values, then apply them together as Pastes filters.

## Saved search

A stored filter definition with optional sort and grouping settings. It does not store a result set. Match counts and new-match counts are calculated in the background.

## Full-text search

The SQLite FTS5 index used by the search bar. Plain text is treated as a phrase.

## Priority

A deterministic score based on detection categories and whether a paste contains a password. It is used for the priority sort and the Needs triage workflow.

## Triage

The review state of a paste: New, Reviewed, False positive or Needs action.
