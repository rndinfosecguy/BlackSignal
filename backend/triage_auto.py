"""Per-run auto-apply for LLM triage suggestions.

The user chooses the categories in the completion prompt. Eligibility is the
selected suggestion type, the confidence threshold, a still-untriaged paste and
an unchanged content hash. A whole identical-content group is updated atomically;
existing decisions are never overwritten.
"""

import logging
import uuid

import database

logger = logging.getLogger("blacksignal")

CATEGORIES = database.TRIAGE_SUGGESTIONS


def _eligible_rows(run_id: str, categories: list[str],
                   min_confidence: float):
    rows = database.get_triage_suggestions_for_run(run_id, categories)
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
        yield row, confidence, content_hash


def _eligible_list(run_id: str, min_confidence: float):
    return list(_eligible_rows(run_id, CATEGORIES, min_confidence))


def preview_payload(run_id: str, categories: list[str],
                    min_confidence: float = 0.9,
                    max_groups: int = 100) -> dict:
    """Per-category counts and selected totals from one suggestions scan."""
    max_groups = max(1, int(max_groups or 100))
    eligible = _eligible_list(run_id, min_confidence)
    selected = [c for c in categories if c in CATEGORIES]
    selected_set = set(selected)
    paste_counts: dict[str, int] = {}

    def new_identical(hash_value: str) -> int:
        count = paste_counts.get(hash_value)
        if count is None:
            count = database.count_new_identical(hash_value)
            paste_counts[hash_value] = count
        return count

    counts = {category: {"groups": 0, "pastes": 0} for category in CATEGORIES}
    seen = {category: set() for category in CATEGORIES}
    for row, _confidence, content_hash in eligible:
        category = row.get("suggestion")
        if category not in counts or content_hash in seen[category]:
            continue
        if counts[category]["groups"] >= max_groups:
            continue
        paste_count = new_identical(content_hash)
        if paste_count <= 0:
            continue
        seen[category].add(content_hash)
        counts[category]["groups"] += 1
        counts[category]["pastes"] += paste_count

    by_hash: dict[str, dict] = {}
    for row, confidence, content_hash in eligible:
        if row.get("suggestion") not in selected_set:
            continue
        entry = by_hash.get(content_hash)
        if entry is None:
            by_hash[content_hash] = {
                "row": row,
                "confidence": confidence,
                "categories": {row.get("suggestion")},
            }
        else:
            entry["categories"].add(row.get("suggestion"))

    groups = 0
    pastes = 0
    conflicts = 0
    for content_hash, entry in by_hash.items():
        if len(entry["categories"]) > 1:
            conflicts += 1
            continue
        if groups >= max_groups:
            break
        paste_count = new_identical(content_hash)
        if paste_count <= 0:
            continue
        groups += 1
        pastes += paste_count

    return {
        "categories": counts,
        "selected": {
            "groups": groups,
            "pastes": pastes,
            "conflicts": conflicts,
        },
    }


def preview_candidates(run_id: str, min_confidence: float = 0.9,
                       max_groups: int = 100) -> dict:
    """Per-category candidate counts for the completion prompt."""
    max_groups = max(1, int(max_groups or 100))
    counts = {category: {"groups": 0, "pastes": 0} for category in CATEGORIES}
    seen = {category: set() for category in CATEGORIES}
    paste_counts: dict[str, int] = {}

    for row, _confidence, content_hash in _eligible_rows(
            run_id, CATEGORIES, min_confidence):
        category = row.get("suggestion")
        if category not in counts or content_hash in seen[category]:
            continue
        if counts[category]["groups"] >= max_groups:
            continue
        paste_count = paste_counts.get(content_hash)
        if paste_count is None:
            paste_count = database.count_new_identical(content_hash)
            paste_counts[content_hash] = paste_count
        if paste_count <= 0:
            continue
        seen[category].add(content_hash)
        counts[category]["groups"] += 1
        counts[category]["pastes"] += paste_count

    return {"categories": counts}


def _group_candidates(run_id: str, categories: list[str],
                      min_confidence: float, max_groups: int) -> dict:
    selected = [c for c in categories if c in CATEGORIES]
    if not selected:
        return {"groups": [], "conflicts": 0}

    by_hash: dict[str, dict] = {}
    for row, confidence, content_hash in _eligible_rows(
            run_id, selected, min_confidence):
        entry = by_hash.get(content_hash)
        if entry is None:
            by_hash[content_hash] = {
                "row": row,
                "confidence": confidence,
                "categories": {row.get("suggestion")},
            }
        else:
            entry["categories"].add(row.get("suggestion"))

    groups = []
    conflicts = 0
    for content_hash, entry in by_hash.items():
        if len(entry["categories"]) > 1:
            conflicts += 1
            continue
        paste_count = database.count_new_identical(content_hash)
        if paste_count <= 0:
            continue
        row = entry["row"]
        groups.append({
            "content_hash": content_hash,
            "status": row.get("suggestion"),
            "reason": row.get("reason") or "",
            "confidence": entry["confidence"],
            "model": row.get("model") or "",
            "paste_id": row["paste_id"],
            "paste_count": paste_count,
        })
        if len(groups) >= max(1, int(max_groups or 100)):
            break

    return {"groups": groups, "conflicts": conflicts}


def find_candidates(run_id: str, min_confidence: float = 0.9,
                    max_groups: int = 100,
                    categories: list[str] | None = None) -> dict:
    """Return grouped candidates for selected categories (default FP)."""
    selected = categories or ["false_positive"]
    result = _group_candidates(run_id, selected, min_confidence, max_groups)
    groups = result["groups"]
    return {
        "groups": groups,
        "group_count": len(groups),
        "paste_count": sum(g["paste_count"] for g in groups),
        "conflicts": result["conflicts"],
    }


def apply_candidates(run_id: str, categories: list[str],
                     actor: str = "system", min_confidence: float = 0.9,
                     max_groups: int = 100,
                     actor_user_id: int | None = None) -> dict:
    """Re-check eligibility and apply one selected-category batch for a run."""
    selected = [c for c in categories if c in CATEGORIES]
    if not selected:
        return {
            "applied_groups": 0,
            "applied_pastes": 0,
            "skipped_groups": 0,
            "candidate_groups": 0,
            "candidate_pastes": 0,
            "conflicts": 0,
            "categories": [],
            "batch_id": None,
            "paste_ids": [],
        }

    grouped = _group_candidates(run_id, selected, min_confidence, max_groups)
    groups = grouped["groups"]
    if not groups:
        return {
            "applied_groups": 0,
            "applied_pastes": 0,
            "skipped_groups": 0,
            "candidate_groups": 0,
            "candidate_pastes": 0,
            "conflicts": grouped["conflicts"],
            "categories": selected,
            "batch_id": None,
            "paste_ids": [],
        }

    batch_id = uuid.uuid4().hex
    model = groups[0].get("model") or ""
    result = database.apply_auto_triage_groups(
        groups, batch_id=batch_id, model=model, actor=actor,
        actor_user_id=actor_user_id,
    )
    result["candidate_groups"] = len(groups)
    result["candidate_pastes"] = sum(g["paste_count"] for g in groups)
    result["conflicts"] = grouped["conflicts"]
    result["categories"] = selected
    return result
