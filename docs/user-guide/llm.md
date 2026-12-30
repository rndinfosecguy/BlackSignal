# LLM suggestions and reports

LLM features are optional and disabled without an OpenRouter API key.

## Enable

LLM configuration is Admin-only under **Settings → LLM**. Analysts and Admins can
run LLM actions; Viewers cannot.

1. Get an API key from [openrouter.ai/keys](https://openrouter.ai/keys).
2. Add it in **Settings → LLM**, or edit `data/settings.json`:

```json
{
  "openrouter_key": "sk-or-v1-..."
}
```

To disable the features again, remove the key.

## Per-paste analysis

Open a paste and choose **Analyze with LLM**. The model looks for sensitive
values and for relationships or combinations across lines: credential bundles,
PII composites and infrastructure maps.

The result is a structured markdown summary with technical and personal findings
and a risk assessment. It is also saved to the Reports archive.

## Triage suggestions

Open the **AI** menu on the Pastes toolbar and choose **Triage suggestions**.
The run uses the current filters.

Each suggestion contains:

- category: Reviewed, False positive or Needs action
- confidence
- short reason

Suggestions are stored only while they still match the paste content. They can
be accepted or dismissed from the paste detail view.

Suggestions are cached by content hash, model and prompt version. A prompt
version change invalidates older cached suggestions.

## Auto-apply

After a triage run, the completion modal can apply selected categories. See
[LLM auto-apply](llm-auto-apply.md).

## Batch reports

Choose **LLM Report** from the AI menu. Every matching paste is analyzed
individually and an aggregated report is generated.

Reports include:

- executive summary
- risk rating
- highlights
- correlated findings
- detection categories
- detailed findings
- pastes analyzed

Batch reports are capped at 500 pastes per run.

Each report carries a 0-100 risk score:

| Score | Level |
|---|---|
| 0-24 | Low |
| 25-49 | Medium |
| 50-74 | High |
| 75-100 | Critical |

The score is derived from finding severity, combination/context findings,
category breadth and cross-paste reuse.

## Report archive

Single analyses and batch reports are saved under `data/reports/` and listed in
the **Reports** tab. Reports can be viewed and downloaded by any signed-in user;
Admins can delete them. New reports record their creator (`created_by` and
`created_by_user_id`). The newest 100 are kept by default.

## Cost tracking

Every request records token usage and the cost reported by OpenRouter.

- Costs are never estimated.
- Missing costs are shown as unavailable or as a lower bound.
- **Settings → LLM** shows usage totals, per-feature and per-model breakdowns,
  and recent runs.
- An optional monthly budget warning is available. It warns at 80% and never
  blocks a run.

## Limits

- Only the first 200 KB of a paste are sent for analysis.
- Batch reports cover at most 500 pastes.
- Triage suggestions default to 100 pastes per run, with a server maximum of 500.

## Models

- Reports and single-paste analysis use `deepseek/deepseek-v4.1-flash-1017` by default.
- Triage suggestions use `deepseek/deepseek-v4.1-flash-1017` by default.
- Both are configurable in **Settings → LLM → Models**. Any OpenRouter model ID works.
- Reports run with low reasoning. Triage disables reasoning so the short JSON output is not truncated; the triage output cap is 500 tokens.
- Suggested alternatives: `z-ai/glm-5.3-flash`, `anthropic/claude-haiku-5.5` and `openai/gpt-5-nano`.
- If a model rejects the reasoning parameter, the request retries once without it.
