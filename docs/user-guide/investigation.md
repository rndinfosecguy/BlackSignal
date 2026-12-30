# Investigation, pivots and saved searches

BlackSignal keeps several investigation tools in the paste detail and the Pastes toolbar.

## Terms used here

- **Detection type or secret type**: the category of a finding, such as `aws_key`, `personal_email` or `private_key`.
- **Indicator**: one exact detected value, such as one AWS key, email address or crypto address.
- **Indicator pivot**: find every other paste containing the same exact indicator value and type.
- **Related copies**: pastes with identical content.
- **Saved search**: a stored filter definition with background counts.

See the full [glossary](../glossary.md).

## Related section

The paste detail shows one **Related** section with tabs:

- **Identical copies** for the same content group.
- **Same value** for an active exact-value pivot.

The Same value tab appears after selecting the magnifier next to a detected
value. Switching tabs keeps the pivot available. Switch to Identical copies to
leave the pivot view; the pivot tab remains until the detail closes.

Checkboxes are only in the Same value tab. Identical copies are navigation-only
because they are mandatory duplicates. The selection action bar appears on the
Same value tab, or when an existing pivot selection is still active.

## Related copies

When a paste has identical content elsewhere in the index, the **Identical
copies** tab lists:

- source
- filename
- first-seen date

Select a copy to open it in the same detail view.

## Indicator pivots

The detected secrets list has a magnifier button next to each value. The pivot
opens the **Same value** tab and shows every paste that contains the same exact
value and detection type.

Examples:

- the same AWS key
- the same email address
- the same crypto address
- the same email and password pair

The pivot result list shows source, filename and first-seen date. Select a result to open it.

Exact indicator filtering is also available in the main Pastes view. The search API accepts `indicator_type` and `indicator_value` pairs. Multiple exact indicators combine with AND.

## Investigation tray

The tray collects values from the current paste so they can be applied together.

**Pin** actions:

- pushpin next to the source and content type in the detail header.
- pushpin next to a secret type in the detection list.
- pushpin next to an exact detected value in the detection list.

A pin toggles. When the value is already in the tray, the icon is filled and
colored; click it again to remove that value.

The tray:

- appears only when it has entries
- persists while opening different pastes
- deduplicates repeated values
- shows chips that can be removed individually
- has a **Clear** action

**Apply to search** merges the tray into the active Pastes filters:

- source, content type and secret type become normal filter pills
- exact indicators become exact indicator filters
- existing filters are kept
- the tray is cleared after applying

Exact indicator values are search filters, not just links. Remove an indicator pill to remove that filter, or use **Clear all** to reset all filters.

## Selected-result actions

Same value pivot results have checkboxes. Identical copies do not, because they
are mandatory duplicates.

Select up to 200 pivot results, then choose a triage status and click **Apply**.
The selection is triaged in one audit batch. Use **Undo this batch** in the
detail after applying, or undo the batch from Triage Activity.

**Export** downloads a JSON file containing only the selected pastes. This is
separate from the toolbar export, which exports the current filtered set.

Selected actions are useful when only some matches are relevant and no filter can isolate the hand-picked subset.

## Saved searches

The **Saved searches** button in the Pastes toolbar opens the saved-search panel. Saved searches are personal to the signed-in account and are not visible to other users.

### Saving

A saved search stores the filter definition, not a result set. The UI requires at least one filter or search term before saving. The saved definition includes:

- search text
- source and content type
- secret types
- exact indicators
- triage status
- changed since triage
- only pastes with secrets
- date range
- sort and group mode

At most 20 exact indicators can be pinned or applied at once.

## Performance notes

- Exact indicators use the `paste_indicators` value index.
- Filtered search uses the covering filter index once it has been built in the background.
- Saved search evaluation is a background count and is not run while indexing. A failed evaluation records the error and is retried after a short window without blocking other saved searches.
- The first request for a very broad query can still be slower on cold storage while the FTS and paste pages are loaded.
