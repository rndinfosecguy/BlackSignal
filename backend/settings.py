"""Persistent application settings (``data/settings.json``).

Single store for runtime configuration, including the OpenRouter API key:

    {
      "reindex_interval": 86400,
      "openrouter_key": "sk-or-v1-...",
      "llm_monthly_budget_usd": 5,
      "triage_audit_retention_days": 365,
      "admin_audit_retention_days": 0,
      "triage_auto_min_confidence": 0.9,
      "triage_auto_max_per_run": 100
    }

Writes are atomic (temp file + ``os.replace``) and the file is ``0600`` because
it may contain a secret. A lock serialises read-modify-write updates so
concurrent changes (e.g. interval + key) can't clobber each other.
"""

import json
import logging
import os
import threading

from paths import data_dir

logger = logging.getLogger("blacksignal")

MIN_INTERVAL = 3600

_lock = threading.Lock()


def _path() -> str:
    return os.path.join(data_dir(), "settings.json")


def load() -> dict:
    try:
        with open(_path(), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _save(data: dict) -> None:
    path = _path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _update(mutator) -> None:
    """Serialise a read-modify-write cycle on the settings file."""
    with _lock:
        data = load()
        mutator(data)
        _save(data)


# ── auto-index interval ──────────────────────────────────────────────────────

def get_interval(default: int) -> int:
    """Return the persisted auto-index interval, or ``default``."""
    value = load().get("reindex_interval")
    if isinstance(value, int) and value >= MIN_INTERVAL:
        return value
    return default


def set_interval(seconds: int) -> None:
    if not isinstance(seconds, int) or seconds < MIN_INTERVAL:
        raise ValueError(f"Interval must be at least {MIN_INTERVAL} seconds")

    def _apply(data: dict) -> None:
        data["reindex_interval"] = seconds

    _update(_apply)


# ── OpenRouter API key ───────────────────────────────────────────────────────

def get_openrouter_key() -> str:
    return str(load().get("openrouter_key") or "").strip()


def set_openrouter_key(key: str) -> None:
    value = (key or "").strip()

    def _apply(data: dict) -> None:
        data["openrouter_key"] = value

    _update(_apply)


def clear_openrouter_key() -> None:
    set_openrouter_key("")


def get_key_preview() -> str:
    key = get_openrouter_key()
    if not key or len(key) < 8:
        return ""
    return f"{key[:8]}...{key[-4:]}"


# ── OpenRouter models ────────────────────────────────────────────────────────

DEFAULT_REPORT_MODEL = os.environ.get(
    "REPORT_MODEL", "deepseek/deepseek-v4.1-flash-1017"
)
DEFAULT_TRIAGE_MODEL = os.environ.get(
    "TRIAGE_MODEL", "deepseek/deepseek-v4.1-flash-1017"
)


def _clean_model(value: str, label: str) -> str:
    model = str(value or "").strip()
    if not model:
        raise ValueError(f"{label} is required")
    if len(model) > 200 or any(ch.isspace() for ch in model):
        raise ValueError(f"{label} must be an OpenRouter model ID")
    return model


def get_report_model() -> str:
    value = str(load().get("report_model") or "").strip()
    return value or DEFAULT_REPORT_MODEL


def set_report_model(model: str) -> None:
    value = _clean_model(model, "Report model")

    def _apply(data: dict) -> None:
        data["report_model"] = value

    _update(_apply)


def get_triage_model() -> str:
    value = str(load().get("triage_model") or "").strip()
    return value or DEFAULT_TRIAGE_MODEL


def set_triage_model(model: str) -> None:
    value = _clean_model(model, "Triage model")

    def _apply(data: dict) -> None:
        data["triage_model"] = value

    _update(_apply)


def set_llm_models(report_model: str, triage_model: str) -> None:
    report = _clean_model(report_model, "Report model")
    triage = _clean_model(triage_model, "Triage model")

    def _apply(data: dict) -> None:
        data["report_model"] = report
        data["triage_model"] = triage

    _update(_apply)


# ── LLM monthly budget warning ───────────────────────────────────────────────

def get_llm_monthly_budget() -> float | None:
    """Return the optional monthly spend warning threshold in USD."""
    value = load().get("llm_monthly_budget_usd")
    try:
        budget = float(value)
    except (TypeError, ValueError):
        return None
    return budget if budget > 0 else None


def set_llm_monthly_budget(budget: float | None) -> None:
    """Persist the monthly budget warning threshold (``None``/0 clears it)."""
    value = None
    if budget is not None:
        try:
            value = float(budget)
        except (TypeError, ValueError):
            raise ValueError("Budget must be a number")
        if value < 0:
            raise ValueError("Budget must be zero or greater")
        if value == 0:
            value = None

    def _apply(data: dict) -> None:
        if value is None:
            data.pop("llm_monthly_budget_usd", None)
        else:
            data["llm_monthly_budget_usd"] = round(value, 2)

    _update(_apply)


# ── LLM auto-apply defaults ──────────────────────────────────────────────────

def get_triage_auto_min_confidence() -> float:
    try:
        value = float(load().get("triage_auto_min_confidence", 0.9))
    except (TypeError, ValueError):
        return 0.9
    return max(0.0, min(1.0, value))


def set_triage_auto_min_confidence(value: float) -> None:
    try:
        confidence = float(value)
    except (TypeError, ValueError):
        raise ValueError("Confidence must be a number between 0 and 1")
    if not 0.0 <= confidence <= 1.0:
        raise ValueError("Confidence must be between 0 and 1")

    def _apply(data: dict) -> None:
        data["triage_auto_min_confidence"] = round(confidence, 2)

    _update(_apply)


def get_triage_auto_max_per_run() -> int:
    try:
        value = int(load().get("triage_auto_max_per_run", 100))
    except (TypeError, ValueError):
        return 100
    return max(1, min(500, value))


def set_triage_auto_max_per_run(value: int) -> None:
    try:
        limit = int(value)
    except (TypeError, ValueError):
        raise ValueError("Limit must be a whole number")
    if not 1 <= limit <= 500:
        raise ValueError("Limit must be between 1 and 500")

    def _apply(data: dict) -> None:
        data["triage_auto_max_per_run"] = limit

    _update(_apply)


# ── Audit retention ──────────────────────────────────────────────────────────

DEFAULT_ADMIN_AUDIT_RETENTION_DAYS = 0

def drop_obsolete_keys() -> None:
    """Remove settings from retired features.

    Older releases stored a persistent auto-apply mode. Auto-apply is now a
    per-run choice, so the key is ignored and removed on startup.
    """
    with _lock:
        data = load()
        if "triage_auto_apply_mode" not in data:
            return
        data.pop("triage_auto_apply_mode", None)
        _save(data)


def get_triage_audit_retention_days() -> int:
    """Return the audit retention window in days (0 = keep forever)."""
    value = load().get("triage_audit_retention_days")
    try:
        days = int(value)
    except (TypeError, ValueError):
        return 0
    return max(0, days)


def set_triage_audit_retention_days(days: int) -> None:
    """Persist the audit retention window. ``0`` keeps events forever."""
    try:
        value = int(days)
    except (TypeError, ValueError):
        raise ValueError("Retention must be a whole number of days")
    if value < 0:
        raise ValueError("Retention must be zero or greater")

    def _apply(data: dict) -> None:
        if value == 0:
            data.pop("triage_audit_retention_days", None)
        else:
            data["triage_audit_retention_days"] = value

    _update(_apply)


def get_admin_audit_retention_days() -> int:
    """Return the Admin audit retention window in days (0 = keep forever)."""
    value = load().get("admin_audit_retention_days")
    if value is None:
        return DEFAULT_ADMIN_AUDIT_RETENTION_DAYS
    try:
        days = int(value)
    except (TypeError, ValueError):
        return DEFAULT_ADMIN_AUDIT_RETENTION_DAYS
    return max(0, days)


def set_admin_audit_retention_days(days: int) -> None:
    """Persist the Admin audit retention window. ``0`` keeps events forever."""
    try:
        value = int(days)
    except (TypeError, ValueError):
        raise ValueError("Retention must be a whole number of days")
    if value < 0:
        raise ValueError("Retention must be zero or greater")

    def _apply(data: dict) -> None:
        data["admin_audit_retention_days"] = value

    _update(_apply)


# ── migration ────────────────────────────────────────────────────────────────

def migrate_legacy_openrouter() -> None:
    """Import a legacy ``data/openrouter.json`` into settings, once.

    Older versions stored the key in its own file. Import it (if settings has
    no key yet) and rename the old file so it isn't read again.
    """
    try:
        if get_openrouter_key():
            return
        candidates = []
        env = os.environ.get("OPENROUTER_CONFIG_PATH")
        if env:
            candidates.append(env)
        candidates.append(os.path.join(data_dir(), "openrouter.json"))
        for legacy in candidates:
            if not os.path.isfile(legacy):
                continue
            try:
                with open(legacy, encoding="utf-8") as f:
                    cfg = json.load(f)
                key = str(cfg.get("openrouter_key") or "").strip() if isinstance(cfg, dict) else ""
            except (OSError, json.JSONDecodeError):
                logger.warning("Ignoring unreadable legacy config %s", legacy)
                continue
            if not key:
                continue
            set_openrouter_key(key)
            try:
                os.replace(legacy, f"{legacy}.migrated")
            except OSError:
                pass
            logger.info("Migrated OpenRouter key from %s into settings.json", legacy)
            return
    except Exception:
        logger.exception("Legacy OpenRouter migration failed (non-fatal)")
