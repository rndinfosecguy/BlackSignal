# Triage Activity and undo

The **Activity** tab (Triage Activity) shows audit events for triage changes. The feed loads in pages of 100 rows, with **Load more** at the bottom for older rows. Each event keeps the legacy actor username and stores a stable `actor_user_id`; Analysts can undo a single event and Admins can also undo whole batches.

## Views

### Runs (default)

Batch operations sharing the same batch ID collapse into one row. Events that do not belong to a batch remain individual rows.

A batch row shows the source, short batch ID, paste and event counts, time range, actor summary, outcome summary and whether the batch has been undone. Use **Show events** to expand its audit events and **Hide events** to collapse them. Batch events load 100 at a time; use **Load more events** to load older events in the batch. While more events remain, the expanded row shows how many events are currently loaded out of the batch total.

Use **Undo** on an active batch row to undo every still-applicable event in that batch (Admin only).

### One row per paste

Each row shows the latest event for one paste plus a change count. Use **History** to expand the paste's timeline. The change count respects the selected time window and source filter.

### Every event

Shows one flat chronological feed with a row for every audit event.

## Time window

The feed defaults to the last 90 days. Use the selector to show:

- 7 days
- 30 days
- 90 days
- last year
- all time

The summary and change counts respect the selected window.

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

Triage and Admin audit events are kept indefinitely by default. **Settings →
Storage** (Admin only) can set retention windows for either audit trail; `0`
keeps events forever. Pruning runs after index runs and immediately when the
setting is saved.

Pruning removes the ability to undo older decisions. It never changes paste
content or current triage state. Separate Admin and account actions are recorded
under **Settings → Audit**.
