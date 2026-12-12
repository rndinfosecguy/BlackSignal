# Triage Activity and undo

The **Triage Activity** tab shows audit events for triage changes.

## One row per paste

By default, events are grouped into one row per paste with the latest change
shown and a change count. Use **History** to expand the full timeline.

Switch to **Every event** to see a flat chronological feed.

## Time window

The feed defaults to the last 90 days. Use the selector to show:

- 7 days
- 30 days
- 90 days
- last year
- all time

The `N changes` count respects the selected window.

## Sources

The source filter describes where an event came from:

- **Manual save**: a single paste was triaged manually.
- **Reset to New**: a paste was set back to New.
- **Applied to all identical**: one decision was applied to every identical paste.
- **Bulk triage**: a filtered or selected batch of pastes was updated together.
- **LLM suggestion accepted**: a stored LLM suggestion was accepted.
- **Undo**: a previous change was restored.
- **Auto-copied from identical**: a new duplicate inherited a decision during indexing.
- **LLM auto-applied**: the auto-apply prompt applied an LLM suggestion category.

Events are grouped under **User actions** and **Automatic**.

## Historical events

Events are kept when a paste is deleted or the index is purged. They are labelled
**historical** if the paste no longer exists or the event predates the current
paste row. Historical events cannot be undone.

## Undo rules

Undo restores the previous triage state only when the event is still the latest
decision for that paste. A newer change blocks undo.

Undo restores triage fields, not paste content. Deleted LLM suggestions are not
recreated.

## Retention

Audit events are kept indefinitely by default. The Config tab can prune events
older than a chosen number of days. `0` keeps them forever. Pruning runs after
index runs and immediately when the setting is saved.

Pruning removes the ability to undo older decisions. It never changes paste
content or current triage state.
