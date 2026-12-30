# BlackSignal Handbook

This handbook covers day-to-day use and operation of BlackSignal. The main [README](../README.md) is the project landing page. [API.md](../API.md) is the endpoint reference.

## User guide

- [Glossary](glossary.md)
- [Getting started](user-guide/getting-started.md)
- [Search and filters](user-guide/search-and-filters.md)
- [Detection reference](user-guide/detection.md)
- [Investigation, pivots and saved searches](user-guide/investigation.md)
- [Triage](user-guide/triage.md)
- [Triage Activity and undo](user-guide/triage-activity.md)
- [LLM suggestions and reports](user-guide/llm.md)
- [LLM auto-apply](user-guide/llm-auto-apply.md)

## Operator guide

- [Installation](operator-guide/installation.md)
- [Upgrading to 2.0](operator-guide/upgrade.md)
- [Authentication](operator-guide/authentication.md)
- [Indexing](operator-guide/indexing.md)
- [Backups](operator-guide/operations.md)
- [Hardware and performance](operator-guide/performance.md)
- [Troubleshooting](operator-guide/troubleshooting.md)
- [Using with Scavenger](operator-guide/scavenger.md)

## Developer guide

- [Architecture and project structure](developer-guide/architecture.md)
- [Permissions and role policy](developer-guide/permissions.md)

## Conventions

See the [glossary](glossary.md) for the full definitions of detection type, indicator, pivot, related copies and saved search.

- **Paste**: one indexed item. It has an ID, source, filename and triage state.
- **Content group**: all pastes with identical content. One decision can apply to every untriaged paste in the group.
- **Exact indicator**: one detection type and one exact value, used by pivots and exact indicator filters.
- **Saved search**: a stored filter definition with cached background counts. It never stores a result set.
