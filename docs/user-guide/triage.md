# Triage

## States

| Label | Meaning |
|---|---|
| **New** | Not examined yet. This is the default. |
| **Reviewed** | Examined and no follow-up is needed. Includes pastes with no findings and nothing sensitive, and detector hits confirmed as real but non-critical. |
| **False positive** | A detector finding exists, but the highlighted match is wrong or not real sensitive data. |
| **Needs action** | The paste needs follow-up: a critical confirmed finding, or a sensitive value the detector missed but a human or LLM found. |

A note and the signed-in reviewer are saved with the decision.

## Applying to identical pastes

BlackSignal groups pastes by content hash. A decision can be applied to every identical paste instead of only the current row.

When the paste has identical copies, the triage panel shows an **Apply this decision to all N identical copies when saving** checkbox. It is enabled by default; clear it to save only the current paste. **Reset** always applies to the current paste only.

- Existing decisions are never overwritten by auto-apply.
- Manual bulk apply updates every paste in the content group.
- New duplicates can inherit the most recent decision during indexing.

## Content groups versus pastes

- A **paste** is one indexed file row.
- A **content group** is all pastes with identical content.

One content group can contain many pastes. Applying a decision to a group can update several rows at once.

## History and undo

Each triage change is stored in the audit trail. The paste detail panel shows its own history.
The latest change can be undone there, or from [Triage Activity](triage-activity.md).

Historical events from before a purge or reindex are kept for audit, but cannot be undone against the new paste row.

## Automatic decisions

Two mechanisms can set triage state without a manual save:

- **Auto-copied from identical**: a new duplicate inherited an existing decision
  during indexing.
- **LLM auto-applied**: the per-run auto-apply prompt applied a selected category
  from an LLM triage run.

Both are marked on the paste and in the audit trail.
