# BlackSignal Handbook

This handbook covers day-to-day use and operation of BlackSignal. The main [README](../README.md) is the project landing page. [API.md](../API.md) is the endpoint reference.

## User guide

- [Getting started](user-guide/getting-started.md)
- [Search and filters](user-guide/search-and-filters.md)
- [Detection reference](user-guide/detection.md)
- [Related copies and indicator pivots](user-guide/investigation.md)
- [Triage](user-guide/triage.md)
- [Triage Activity and undo](user-guide/triage-activity.md)
- [LLM suggestions and reports](user-guide/llm.md)
- [LLM auto-apply](user-guide/llm-auto-apply.md)

## Operator guide

- [Installation](operator-guide/installation.md)
- [Authentication](operator-guide/authentication.md)
- [Indexing](operator-guide/indexing.md)
- [Backups](operator-guide/operations.md)
- [Hardware and performance](operator-guide/performance.md)
- [Troubleshooting](operator-guide/troubleshooting.md)
- [Using with Scavenger](operator-guide/scavenger.md)

## Developer guide

- [Architecture and project structure](developer-guide/architecture.md)

## Conventions

- **Paste**: one indexed item. It has an ID, source, filename and triage state.
- **Content group**: all pastes with identical content. One decision can apply
  to every untriaged paste in the group.
