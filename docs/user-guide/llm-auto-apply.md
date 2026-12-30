# LLM auto-apply

Auto-apply is a per-run choice, not a persistent policy. Analysts and Admins
can run triage suggestions and auto-apply; Viewers cannot use LLM actions.

## Prompt

After a triage suggestion run, the completion modal shows:

```text
Auto-apply suggestions?

[x] False positive   10 content groups · 13 pastes
[ ] Reviewed          2 content groups ·  2 pastes
[ ] Needs action      0 content groups ·  0 pastes

Min confidence  0.90

[Apply selected]  [Skip]
```

- **False positive** is checked by default.
- Reviewed and Needs action reset to unchecked every run.
- **Apply selected** applies only the checked categories.
- **Skip** leaves all suggestions for manual review.
- The minimum confidence is editable in the modal. The chosen value is saved for
  future runs.
- Up to 100 content groups are applied per run.

## Content groups versus pastes

- A **paste** is one indexed file row.
- A **content group** is all pastes with identical content.

Applying a group updates every untriaged paste in it. Existing decisions,
including Needs action, are left untouched.

One group can contain many pastes, so the paste count can be higher than the
content-group count. The 100 cap limits content groups and not pastes.

## Eligibility

A candidate is applied only when:

- its suggestion category is selected
- its confidence meets the threshold
- the paste is still New
- the current content hash still matches the suggestion

Suggestion categories are Reviewed, False positive and Needs action.

## Conflicts

Identical content can receive different suggestion categories in one run.

When more than one category is selected, a content group with mixed categories
is skipped. The modal shows the number of skipped conflicting groups.

Selecting only one category applies that category to the group.

## Result

After applying, the modal shows the number of updated pastes and content groups.
Existing decisions are left untouched.

## Notes

- Auto-applied pastes get a `LLM auto: <reason>` note.
- Auto-apply never overwrites a paste that is no longer New.
