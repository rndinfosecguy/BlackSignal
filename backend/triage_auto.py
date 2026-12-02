"""Conservative auto-apply policy for LLM triage suggestions.

Only high-confidence `false_positive` suggestions in a test/placeholder context
are eligible. A whole identical-content group is updated atomically, existing
manual decisions are never overwritten, and a manual escalation blocks the group.
"""

import logging
import uuid

import database

logger = logging.getLogger("blacksignal")


def find_candidates(run_id: str, min_confidence: float = 0.9,
                    max_groups: int = 100) -> dict:
    """Return eligible content groups for one triage run.

    Eligibility is the configured confidence threshold plus a still-untriaged
    paste whose content still matches the suggestion. Rows are already ordered
    by confidence descending, then newest paste. The first suggestion seen for
    a content hash represents that group.
    """
    rows = database.get_triage_suggestions_for_run(run_id)
    groups: dict[str, dict] = {}

    for row in rows:
        try:
            confidence = float(row.get("confidence") or 0)
        except (TypeError, ValueError):
            continue
        if confidence < float(min_confidence):
            continue
        if row.get("triage_status") != "new":
            continue
        content_hash = row.get("content_hash") or ""
        if not content_hash or row.get("current_hash") != content_hash:
            continue
        if content_hash in groups:
            continue

        paste = database.get_paste_by_id(row["paste_id"])
        if not paste or paste.get("triage_status") != "new":
            continue
        if paste.get("content_hash") != content_hash:
            continue
        paste_count = database.count_new_identical(content_hash)
        if paste_count <= 0:
            continue

        groups[content_hash] = {
            "content_hash": content_hash,
            "reason": row.get("reason") or "",
            "confidence": confidence,
            "model": row.get("model") or "",
            "paste_id": row["paste_id"],
            "paste_count": paste_count,
        }
        if len(groups) >= max(1, int(max_groups or 100)):
            break

    group_list = list(groups.values())
    return {
        "groups": group_list,
        "group_count": len(group_list),
        "paste_count": sum(g["paste_count"] for g in group_list),
    }


def apply_candidates(run_id: str, actor: str = "system",
                     min_confidence: float = 0.9,
                     max_groups: int = 100) -> dict:
    """Re-check eligibility and apply one auto-apply batch for a run."""
    preview = find_candidates(run_id, min_confidence, max_groups)
    if not preview["groups"]:
        return {
            "applied_groups": 0,
            "applied_pastes": 0,
            "skipped_groups": 0,
            "candidate_groups": 0,
            "candidate_pastes": 0,
            "batch_id": None,
            "paste_ids": [],
        }

    batch_id = uuid.uuid4().hex
    model = preview["groups"][0].get("model") or ""
    result = database.apply_auto_triage_groups(
        preview["groups"], batch_id=batch_id, model=model, actor=actor
    )
    result["candidate_groups"] = preview["group_count"]
    result["candidate_pastes"] = preview["paste_count"]
    return result
