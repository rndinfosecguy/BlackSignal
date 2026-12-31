import os
import csv
import io
import logging
import shutil
import signal
import sqlite3
import stat
import sys
import tempfile
import threading
import time
import uuid
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Optional
from urllib.parse import unquote, urlsplit

from fastapi import FastAPI, Query, HTTPException, Body, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, StreamingResponse, Response, JSONResponse
import uvicorn

from database import init_db, build_filter_conditions, search_pastes, search_pastes_grouped, export_pastes, get_paste_by_id, get_paste_search_terms, get_sources, \
    get_content_types, get_secret_types, get_stats, get_stats_filtered, get_triage_insights, \
    clear_all_data, DB_PATH, count_pastes, get_conn, \
    QueryError, validate_fts, update_triage, bulk_triage_batch, apply_triage_to_identical, backfill_meta, \
    backfill_meta_first_seen, backfill_fts_rowid, TRIAGE_STATUSES, \
    get_related_pastes, get_indicator_pastes, get_indicator_status, \
    backfill_paste_indicators, INDICATOR_MAX_VALUE, \
    ensure_order_indexes, sanitize_oversized_secret_details_page, \
    save_triage_suggestion, set_triage_suggestion_run, find_suggestion_by_hash, \
    get_triage_suggestion, delete_triage_suggestion, \
    ensure_content_groups, record_llm_usage, get_llm_usage_run, get_llm_usage_summary, \
    get_triage_history, get_triage_batch_events_page, get_triage_activity, \
    get_triage_activity_grouped, get_triage_activity_runs, \
    get_triage_activity_snapshot, count_triage_activity, \
    undo_triage_event, undo_triage_batch, TriageUndoError, \
    get_triage_audit_info, prune_triage_events, \
    list_saved_searches, create_saved_search, update_saved_search, \
    delete_saved_search, evaluate_next_saved_search, \
    get_user_by_id, get_user_by_username, mark_user_login, list_users, \
    invalidate_user_sessions, \
    public_user, update_user_account, create_user as create_user_record, \
    VALID_USER_ROLES, log_admin_audit_event, get_admin_audit_events, \
    count_admin_audit_events, get_admin_audit_events_page, \
    get_admin_audit_info, prune_admin_audit_events, \
    write_purge_preserve, restore_purge_preserve
from scheduler import index_all_pastes, start_scheduler, get_index_progress, get_last_reindex_result, set_index_running, set_index_progress, get_scheduler_info, reschedule_interval, is_index_running, reserve_index_run, release_index_run
import llm
import reports
import auth
import permissions
import settings
import analysis
import render
import triage_auto
import json as _json

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("blacksignal")


def _actor_context(request: Request) -> tuple[Optional[int], str]:
    """Return (user_id, username) from the authenticated request context."""
    uid = getattr(request.state, "user_id", None)
    username = getattr(request.state, "user", None) or "system"
    return (int(uid) if uid is not None else None), str(username)

# Indexing runs CPU-bound detection in threads inside this same process (no
# multiprocessing by design). A shorter GIL switch interval lets the ASGI event
# loop preempt those threads more often, keeping API calls responsive during a
# large index run at a negligible throughput cost.
sys.setswitchinterval(0.001)

STATIC_DIR = os.environ.get("STATIC_DIR", "/app/static")
REINDEX_INTERVAL = int(os.environ.get("REINDEX_INTERVAL", "300"))
AUTH_DISABLED = os.environ.get("AUTH_DISABLED", "").strip().lower() in ("1", "true", "yes")
FAST_PURGE = (
    os.environ.get("FAST_PURGE", "").strip().lower() in ("1", "true", "yes")
    or os.path.exists("/.dockerenv")
)

try:
    # Check multiple locations: repo root (dev) and /app (Docker)
    for p in (os.path.join(os.path.dirname(__file__), "..", "VERSION"),
              os.path.join(os.path.dirname(__file__), "VERSION"),
              "/app/VERSION"):
        if os.path.exists(p):
            with open(p) as f:
                APP_VERSION = f.read().strip()
            break
    else:
        APP_VERSION = "0.0.0"
except Exception:
    APP_VERSION = "0.0.0"


def _parse_bool(v: str | None) -> bool | None:
    """FastAPI's ``bool`` type treats ``'false'`` as ``True`` (non-empty string).
    This helper parses query params correctly."""
    if v is None:
        return None
    return v.lower() in ('1', 'true', 'yes')


def _strict_bool(value, label: str) -> bool | None:
    """Parse a JSON filter boolean without treating ``\"false\"`` as true."""
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        text = value.strip().lower()
        if text == "":
            return None
        if text in ("1", "true", "yes", "on"):
            return True
        if text in ("0", "false", "no", "off"):
            return False
    raise HTTPException(status_code=400, detail=f"{label} must be a boolean")


def _filter_str_list(value, label: str) -> list[str] | None:
    """Validate an optional list-of-strings body filter."""
    if value is None:
        return None
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise HTTPException(status_code=400, detail=f"{label} must be a list of strings")
    return value or None


def _filter_optional_str(value, label: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail=f"{label} must be a string")
    return value


MAX_INDICATOR_FILTERS = 20
MAX_SELECTED_EXPORT = 500


def _selected_export_ids(ids):
    """Deduplicate selected export ids and reject an over-limit request."""
    selected = [str(i) for i in dict.fromkeys(ids or [])]
    if len(selected) > MAX_SELECTED_EXPORT:
        raise HTTPException(
            status_code=400,
            detail=f"Select at most {MAX_SELECTED_EXPORT} paste ids to export",
        )
    return selected or None


def _indicator_filters(types, values):
    """Validate and pair repeated indicator_type/indicator_value params."""
    # Support direct calls that omit FastAPI ``Query(...)`` defaults.
    if types is not None and not isinstance(types, (list, tuple, str)) and hasattr(types, "default"):
        types = types.default
    if values is not None and not isinstance(values, (list, tuple, str)) and hasattr(values, "default"):
        values = values.default
    if types is None and values is None:
        return None
    if types is None:
        types = []
    if values is None:
        values = []
    if (
        isinstance(types, str) or isinstance(values, str)
        or not isinstance(types, (list, tuple))
        or not isinstance(values, (list, tuple))
    ):
        raise HTTPException(
            status_code=400,
            detail="indicator_type and indicator_value must be lists",
        )
    if not types and not values:
        return None
    if len(types) != len(values):
        raise HTTPException(
            status_code=400,
            detail="indicator_type and indicator_value must be provided in pairs",
        )
    pairs = []
    for raw_type, raw_value in zip(types, values):
        indicator_type = str(raw_type).strip() if raw_type is not None else ""
        indicator_value = str(raw_value) if raw_value is not None else ""
        if not indicator_type or not indicator_value:
            raise HTTPException(
                status_code=400,
                detail="indicator_type and indicator_value must be non-empty",
            )
        pairs.append((indicator_type, indicator_value))
    if len(pairs) > MAX_INDICATOR_FILTERS:
        raise HTTPException(
            status_code=400,
            detail=(
                f"At most {MAX_INDICATOR_FILTERS} indicator filters "
                "are allowed per request"
            ),
        )
    return pairs or None


def _saved_search_write(fn, *args, **kwargs):
    """Run a small saved-search write with a clear busy response."""
    try:
        return fn(*args, **kwargs)
    except sqlite3.OperationalError as exc:
        if "locked" in str(exc).lower():
            try:
                get_conn().rollback()
            except sqlite3.Error:
                pass
            raise HTTPException(
                status_code=503,
                detail="Database is busy. Try again in a few seconds.",
                headers={"Retry-After": "5"},
            )
        raise


def normalize_fts_query(q: str) -> str | None:
    """Strip whitespace; wrap in FTS5 phrase quotes unless the query already
    uses FTS5 operators (*, ", (, )). Returns None for empty input."""
    query = q.strip()
    if not query:
        return None
    if not any(c in query for c in ('*', '"', '(', ')')):
        query = f'"{query}"'
    return query


def _validate_saved_search_filters(filters: dict) -> None:
    """Reject a saved search whose query cannot be evaluated later."""
    query = normalize_fts_query(str(filters.get("q") or ""))
    if not query:
        return
    try:
        validate_fts(query)
    except QueryError:
        raise HTTPException(status_code=400, detail="Invalid saved search query")


_CSV_INJECTION_PREFIXES = ('=', '+', '-', '@', '\t', '\r')


def _csv_safe(value):
    """Neutralise spreadsheet formula injection in a CSV cell.

    Pastes are attacker-controlled; a cell starting with ``=``/``+``/``-``/``@``
    can execute as a formula when opened in Excel/LibreOffice."""
    if isinstance(value, str) and value.startswith(_CSV_INJECTION_PREFIXES):
        return "'" + value
    return value


def _static_path(root: str, full_path: str) -> str | None:
    """Resolve a static file path, returning None if it escapes ``root``."""
    real_root = os.path.realpath(root)
    # Defensively decode too: some proxies pass percent-encoded segments through.
    target = os.path.realpath(os.path.join(real_root, unquote(full_path)))
    if target != real_root and not target.startswith(real_root + os.sep):
        return None
    return target


# --- Cached data accessors -------------------------------------------------
# Data only changes when the indexer runs (which calls clear_cache), so
# lru_cache bounded by the number of distinct filter combinations is safe.

@lru_cache(maxsize=256)
def _get_stats_cached(query, source, content_type, has_secrets, secret_types, date_from, date_to, triage_status=(), stale=False, indicators=()):
    conditions, params = build_filter_conditions(
        query=query,
        source=source,
        content_type=content_type,
        has_secrets=has_secrets,
        secret_types=secret_types,
        date_from=date_from,
        date_to=date_to,
        triage_status=triage_status,
        stale=stale,
        indicators=indicators or None,
    )
    if conditions:
        return get_stats_filtered(conditions, params)
    return get_stats()


@lru_cache(maxsize=1)
def _get_sources_cached():
    return get_sources()


def _get_sources_filtered(content_type: str):
    return get_sources(content_type=content_type)


@lru_cache(maxsize=1)
def _get_types_cached():
    return get_content_types()


def _get_types_filtered(source: str):
    return get_content_types(source=source)


@lru_cache(maxsize=1)
def _get_secret_types_cached():
    return get_secret_types()


def _get_secret_types_filtered(source: str | None = None, content_type: str | None = None):
    return get_secret_types(source=source, content_type=content_type)


@lru_cache(maxsize=1)
def _get_triage_insights_cached():
    return get_triage_insights()


def clear_cache():
    """Invalidate all cached API responses (called after re-indexing)."""
    for fn in (_get_stats_cached, _get_sources_cached, _get_types_cached,
               _get_secret_types_cached, _get_triage_insights_cached):
        fn.cache_clear()


def clear_stats_cache():
    """Invalidate stats and triage insights after a triage change.

    Source/type/secret-type distributions are unaffected, so their caches are
    kept."""
    _get_stats_cached.cache_clear()
    _get_triage_insights_cached.cache_clear()


_bulk_triage_lock = threading.Lock()
_bulk_cancel = threading.Event()
_triage_start_reserved = False
_bulk_triage = {
    "running": False,
    "current": 0,
    "total": 0,
    "updated": 0,
    "batch_id": "",
    "status": "",
    "note": "",
    "error": None,
    "cancelled": False,
    "started_at": None,
    "finished_at": None,
}


def _reserve_triage_start():
    """Reserve the triage writer before building or applying a batch."""
    global _triage_start_reserved
    with _bulk_triage_lock:
        if _bulk_triage["running"] or _triage_start_reserved:
            raise HTTPException(
                status_code=409,
                detail="A triage run is already in progress",
            )
        _triage_start_reserved = True


def _release_triage_start():
    global _triage_start_reserved
    with _bulk_triage_lock:
        _triage_start_reserved = False


def _run_bulk_triage(conditions, params, status, note, reviewer, batch_id,
                     total, max_rowid, actor_user_id=None):
    cursor = 0
    processed = 0
    updated = 0
    error = None
    cancelled = False
    try:
        while True:
            if _bulk_cancel.is_set():
                cancelled = True
                break
            # The endpoint refuses to start while indexing. If a scheduled pass
            # begins mid-run, pause rather than compete for the write lock.
            while is_index_running():
                time.sleep(2)
                if _bulk_cancel.is_set():
                    cancelled = True
                    break
            if cancelled:
                break
            try:
                n, u, cursor, done = bulk_triage_batch(
                    conditions, params, status, note, reviewer, batch_id,
                    cursor=cursor, max_rowid=max_rowid,
                    actor_user_id=actor_user_id,
                )
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc).lower():
                    raise
                try:
                    get_conn().rollback()
                except sqlite3.Error:
                    pass
                logger.warning("Bulk triage is waiting for the database lock")
                while is_index_running():
                    time.sleep(2)
                time.sleep(1)
                continue
            processed += n
            updated += u
            with _bulk_triage_lock:
                _bulk_triage.update(current=processed, updated=updated)
            if done:
                break
    except Exception as exc:
        logger.exception("Bulk triage failed")
        error = str(exc) or exc.__class__.__name__
    finally:
        clear_stats_cache()
        with _bulk_triage_lock:
            _bulk_triage.update(
                running=False, current=processed, updated=updated,
                error=error, cancelled=cancelled, finished_at=time.time(),
            )


def _fast_purge_marker() -> str:
    return DB_PATH + ".purge-pending"


def _cleanup_fast_purge() -> None:
    """Remove leftovers from a purge that restarted the process.

    The purge deletes the database before exiting. A request in flight can
    recreate an empty file or WAL between the delete and the exit, so the
    marker tells the next startup to remove everything before init_db(). The
    marker stays in place until restore_purge_preserve() succeeds.
    """
    if DB_PATH == ":memory:":
        return
    marker = _fast_purge_marker()
    if not os.path.exists(marker):
        return
    for suffix in ("", "-wal", "-shm", "-journal"):
        try:
            os.remove(DB_PATH + suffix)
        except FileNotFoundError:
            pass
    logger.info("Purge marker found: removed leftover database files")


@asynccontextmanager
async def lifespan(app: FastAPI):
    if AUTH_DISABLED:
        logger.warning("AUTH_DISABLED is set - API authentication is DISABLED. Do not use in production.")

    # Prepare the session signing secret before serving (idempotent).
    try:
        auth.ensure_auth_files()
    except Exception:
        logger.exception("Failed to initialise authentication files")

    # Import a legacy data/openrouter.json into settings.json (one-time).
    settings.migrate_legacy_openrouter()
    settings.drop_obsolete_keys()

    _cleanup_fast_purge()
    init_db()
    try:
        restored = restore_purge_preserve()
        if restored.get("restored"):
            logger.info(
                "Restored preserved purge state: %s",
                restored.get("tables") or {},
            )
    except Exception:
        logger.exception("Failed to restore preserved accounts/audit after purge")

    # Migrate legacy single-user auth files or create a bootstrap Admin when
    # explicitly configured. A fresh install with no users stays usable for
    # the setup notice and OS-level create-admin command.
    try:
        auth.ensure_bootstrap_admin()
    except Exception:
        logger.exception("Failed to initialise user accounts")

    # A fast purge recreates an empty database. Creating the filter indexes
    # before the first index pass is instant and lets the indexer maintain
    # them, so a large database does not need a second full build afterwards.
    try:
        if get_conn().execute("SELECT COUNT(*) FROM pastes").fetchone()[0] == 0:
            prebuilt = ensure_order_indexes()
            if prebuilt:
                logger.info(
                    "Pre-created filter indexes on empty database: %s",
                    ", ".join(prebuilt),
                )
    except Exception:
        logger.exception("Pre-creating filter indexes failed (non-fatal)")

    # Start the initial index pass before the background helpers below. The
    # backfill used to start first and could read `running` before the index
    # thread set it, then write while the indexer held the write lock and fail
    # with "database is locked".
    index_thread = threading.Thread(target=index_all_pastes, daemon=True)
    index_thread.start()
    while index_thread.is_alive() and not is_index_running():
        time.sleep(0.05)

    def _wait_for_index_idle():
        # Covers scheduled runs that start after the initial pass as well.
        while is_index_running():
            time.sleep(2)

    def _retry_locked(fn, *args, **kwargs):
        """Run a backfill batch, waiting out a concurrent index write."""
        for attempt in range(10):
            try:
                return fn(*args, **kwargs)
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc).lower() or attempt == 9:
                    raise
                logger.warning(
                    "Backfill write hit a busy database; waiting for the indexer"
                )
                try:
                    get_conn().rollback()
                except sqlite3.Error:
                    pass
                _wait_for_index_idle()
                # The lock may belong to a short writer (triage, a commit)
                # rather than an index run. Give it a moment before retrying.
                time.sleep(1)
        return 0

    def _run_phase(label, fn):
        try:
            fn()
        except Exception:
            # Discard a partially written batch so the paste rows and the
            # counters they update cannot diverge.
            try:
                get_conn().rollback()
            except sqlite3.Error:
                pass
            logger.exception("%s failed (non-fatal)", label)

    # Warm the stats cache in a background thread. Running this directly here
    # would block ASGI startup and delay the UI. The aggregate is index-backed
    # now, but keeping it off the startup path avoids competing with the initial
    # index run for I/O.
    def _warm_stats():
        try:
            _wait_for_index_idle()
            _get_stats_cached(None, None, None, None, (), None, None)
        except Exception:
            logger.exception("Stats warm-up failed (non-fatal)")

    threading.Thread(target=_warm_stats, daemon=True).start()

    # Hash/priority metadata for rows indexed before paste_meta existed. Runs
    # after the initial index pass and in small batches so it never competes
    # with indexing for the write lock. Each phase is independent: one failure
    # must not skip the later phases (notably the order index build).
    def _backfill_meta():
        _wait_for_index_idle()

        def metadata():
            total = 0
            while True:
                _wait_for_index_idle()
                n = _retry_locked(backfill_meta)
                if not n:
                    break
                total += n
                if total % 5000 < n:
                    logger.info("Metadata backfill: %d pastes processed", total)
                time.sleep(0.05)
            if total:
                logger.info("Metadata backfill complete: %d pastes", total)

        def first_seen():
            # Copy first_seen into paste_meta for rows created before that
            # column existed. Batched so startup never waits for a full scan.
            seen_total = 0
            while True:
                _wait_for_index_idle()
                n = _retry_locked(backfill_meta_first_seen)
                if not n:
                    break
                seen_total += n
                if seen_total % 5000 < n:
                    logger.info(
                        "first_seen backfill: %d pastes processed", seen_total
                    )
                time.sleep(0.05)
            if seen_total:
                logger.info("first_seen backfill complete: %d pastes", seen_total)

        def fts_rowid():
            # Map each FTS rowid into paste_meta so broad searches can walk
            # first_seen order without materialising the whole match set.
            mapped = 0
            while True:
                _wait_for_index_idle()
                n = _retry_locked(backfill_fts_rowid)
                if not n:
                    break
                mapped += n
                if mapped % 10000 < n:
                    logger.info("FTS rowid backfill: %d rows processed", mapped)
                time.sleep(0.05)
            if mapped:
                logger.info("FTS rowid backfill complete: %d rows", mapped)

        def indicators():
            # Build the indicator index for pastes indexed before it existed.
            # New and changed pastes are handled by upsert_paste.
            if get_indicator_status().get("ready"):
                return
            indicator_total = 0
            while True:
                _wait_for_index_idle()
                n = _retry_locked(backfill_paste_indicators)
                if not n:
                    break
                indicator_total += n
                if indicator_total % 5000 < n:
                    logger.info(
                        "Indicator backfill: %d pastes processed", indicator_total
                    )
                time.sleep(0.05)
            if indicator_total:
                logger.info(
                    "Indicator backfill complete: %d pastes", indicator_total
                )

        def compact():
            # Compact legacy rows whose detection JSON duplicated a full line
            # for every finding. These are served as truncated details until
            # this finishes, so process them before the order index build.
            compacted = 0
            after_id = None
            while True:
                _wait_for_index_idle()
                n, after_id = _retry_locked(
                    sanitize_oversized_secret_details_page,
                    after_id=after_id,
                )
                compacted += n
                if after_id is None:
                    break
                if n:
                    time.sleep(0.05)
            if compacted:
                logger.info(
                    "Compacted oversized detection payloads: %d pastes", compacted
                )

        def content_groups():
            # Counts are maintained transactionally on every write. This is a
            # startup repair for restored, manually edited or aborted runs.
            if ensure_content_groups():
                logger.info(
                    "Rebuilt duplicate group counts after a consistency check"
                )

        def order_indexes():
            # One-time order indexes for content-type/source paging. Built
            # here rather than in init_db so a large table scan never blocks
            # ASGI startup. No-op on every later startup.
            #
            # Hold the index reservation for the build. This keeps scheduled
            # and manual reindex runs from starting while CREATE INDEX holds
            # the write lock, and makes the saved-search worker treat the
            # build as an index pass.
            _wait_for_index_idle()
            while not reserve_index_run():
                _wait_for_index_idle()
                time.sleep(1)

            def report(current, total, name):
                set_index_progress(
                    current=current,
                    total=total,
                    phase=f"building {name}",
                )

            set_index_running(True, phase="building indexes")
            try:
                built = ensure_order_indexes(progress=report)
            finally:
                set_index_running(False)
                release_index_run()
            if built:
                logger.info("Built filter order indexes: %s", ", ".join(built))

        _run_phase("Metadata backfill", metadata)
        _run_phase("first_seen backfill", first_seen)
        _run_phase("FTS rowid backfill", fts_rowid)
        _run_phase("Duplicate group check", content_groups)
        _run_phase("Indicator backfill", indicators)
        _run_phase("Detection payload compaction", compact)
        _run_phase("Order index build", order_indexes)

    threading.Thread(target=_backfill_meta, daemon=True).start()

    # Evaluate saved searches off the request path. One search per indexing run,
    # plus pending entries created or edited since the last run. Never evaluated
    # during an index pass so it cannot compete for the write lock.
    def _saved_searches_worker():
        last_finished = None
        while True:
            try:
                if not is_index_running():
                    info = get_last_reindex_result()
                    finished = info.get("finished_at")
                    if finished and finished != last_finished:
                        last_finished = finished
                        evaluate_next_saved_search(pending_only=False)
                    else:
                        evaluate_next_saved_search(pending_only=True)
            except Exception:
                logger.exception("Saved search evaluation failed (non-fatal)")
            time.sleep(15)

    threading.Thread(target=_saved_searches_worker, daemon=True).start()
    start_scheduler(settings.get_interval(REINDEX_INTERVAL))
    yield


app = FastAPI(
    title="BlackSignal",
    description="Self-hosted paste intelligence: browse, search, and analyze paste data with automatic sensitive-info detection.",
    version=APP_VERSION,
    lifespan=lifespan,
    docs_url="/api/docs",
    redoc_url="/api/redoc",
    openapi_url="/api/openapi.json",
)


# --- Authentication -----------------------------------------------------------
# Everything under /api/ requires a valid session cookie or HTTP Basic
# credentials, except the auth endpoints and the health probe. Non-/api paths
# (the SPA) stay public so the login screen can load.
#
# There is intentionally no CORS middleware: the SPA and API are same-origin.

_PUBLIC_AUTH_PATHS = frozenset({
    "/api/auth/login",
    "/api/auth/session",
    "/api/auth/logout",
    "/api/health",
})


def _origin_matches_host(origin: str, host: str) -> bool:
    """Validate a request ``Origin`` against the ``Host`` header.

    Hostnames must match. If both sides carry a port it must match too, which
    rejects same-host/different-port origins. When the ``Host`` header has no
    port (some proxies strip it), we accept on hostname alone so legitimate
    requests still work.
    """
    try:
        origin_parts = urlsplit(origin)
        host_parts = urlsplit("//" + host)
        origin_host = origin_parts.hostname
        host_name = host_parts.hostname
        origin_port = origin_parts.port
        host_port = host_parts.port
    except ValueError:
        return False
    if not origin_host or not host_name:
        return False
    if origin_host.lower() != host_name.lower():
        return False
    if origin_port is not None and host_port is not None and origin_port != host_port:
        return False
    return True


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    path = request.url.path

    # CSRF defence: reject mutating API requests whose Origin host doesn't match
    # the request host. Same-origin browser requests and non-browser clients
    # (no Origin header, e.g. curl) are unaffected.
    if path.startswith("/api/") and request.method in ("POST", "PUT", "PATCH", "DELETE"):
        origin = request.headers.get("origin")
        if origin and not _origin_matches_host(origin, request.headers.get("host", "")):
            return JSONResponse(status_code=403, content={"detail": "Cross-origin request rejected"})

    if AUTH_DISABLED or not path.startswith("/api/"):
        return await call_next(request)

    # Central default-deny authorization. Public endpoints bypass only when
    # explicitly listed in the policy table; unclassified API routes are denied.
    _, capability = permissions.match_route(request.method, path)
    if capability is None:
        return JSONResponse(status_code=403, content={"detail": "Forbidden"})
    if capability == permissions.PUBLIC:
        return await call_next(request)

    token = request.cookies.get(auth.SESSION_COOKIE)
    user = auth.verify_session_token(token)
    if not user:
        ip = auth.client_ip(request)
        try:
            user = auth.verify_basic(request.headers.get("authorization"), ip)
        except auth.ThrottledAuthError:
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many failed attempts - try again later"},
                headers={"Retry-After": "60"},
            )
    if not user:
        # JSON 401 without WWW-Authenticate - never trigger a browser popup.
        return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
    if not permissions.role_has_capability(user["role"], capability):
        return JSONResponse(status_code=403, content={"detail": "Forbidden"})
    if user.get("must_change_password") and capability != permissions.CHANGE_OWN_PASSWORD:
        return JSONResponse(status_code=403, content={"detail": "Password change required"})
    request.state.user = user["username"]
    request.state.user_id = int(user["id"])
    request.state.user_role = user["role"]
    return await call_next(request)


@app.middleware("http")
async def api_no_store_middleware(request: Request, call_next):
    """Keep all API responses out of browser/proxy caches, including errors."""
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/health")
def api_health():
    """Lightweight unauthenticated health probe for Docker and monitoring."""
    try:
        get_conn().execute("SELECT 1 FROM pastes LIMIT 1").fetchone()
    except (sqlite3.Error, OSError) as exc:
        logger.warning("Health check failed: %s", exc)
        return JSONResponse(
            status_code=503,
            content={"status": "error"},
            headers={"Cache-Control": "no-store"},
        )
    return JSONResponse(
        content={"status": "ok"},
        headers={"Cache-Control": "no-store"},
    )


def _set_session_cookie(resp: JSONResponse, token: str) -> None:
    resp.set_cookie(
        auth.SESSION_COOKIE,
        token,
        max_age=auth.session_days() * 86400,
        httponly=True,
        samesite="lax",
        secure=auth.cookie_secure(),
        path="/",
    )


@app.post("/api/auth/login")
def api_auth_login(request: Request, body: dict = Body(...)):
    ip = auth.client_ip(request)
    username = str(body.get("username") or "").strip()
    password = str(body.get("password") or "")
    try:
        user = auth.check_credentials_throttled(username, password, ip)
    except auth.ThrottledAuthError:
        raise HTTPException(status_code=429, detail="Too many failed attempts - try again later")
    if not user:
        raise HTTPException(status_code=401, detail="Invalid username or password")

    mark_user_login(user["id"])
    token = auth.create_session_token(user)
    resp = JSONResponse({
        "ok": True,
        "username": user["username"],
        "role": user["role"],
        "must_change_password": bool(user.get("must_change_password")),
    })
    _set_session_cookie(resp, token)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/auth/session")
def api_auth_session(request: Request):
    token = request.cookies.get(auth.SESSION_COOKIE)
    user = auth.verify_session_token(token)
    if not user:
        ip = auth.client_ip(request)
        try:
            user = auth.verify_basic(request.headers.get("authorization"), ip)
        except auth.ThrottledAuthError:
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many failed attempts - try again later"},
                headers={"Retry-After": "60", "Cache-Control": "no-store"},
            )
    if user:
        return JSONResponse(
            {
                "authenticated": True,
                "username": user["username"],
                "role": user["role"],
                "must_change_password": bool(user.get("must_change_password")),
                "setup_required": False,
            },
            headers={"Cache-Control": "no-store"},
        )
    return JSONResponse(
        {
            "authenticated": False,
            "username": None,
            "role": None,
            "must_change_password": False,
            "setup_required": auth.setup_required(),
        },
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/auth/password")
def api_auth_change_password(request: Request, body: dict = Body(...)):
    user_id = getattr(request.state, "user_id", None)
    if not user_id:
        raise HTTPException(status_code=401, detail="Unauthorized")
    user = get_user_by_id(int(user_id))
    if not user or not user.get("active"):
        raise HTTPException(status_code=401, detail="Unauthorized")

    current_password = str(body.get("current_password") or "")
    new_password = str(body.get("new_password") or "")
    ip = auth.client_ip(request)
    if auth.is_password_change_limited(ip, user["id"]):
        raise HTTPException(
            status_code=429,
            detail="Too many failed password attempts - try again later",
            headers={"Retry-After": "60"},
        )
    if not auth.verify_password(current_password, user):
        auth.register_password_change_failure(ip, user["id"])
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    auth.reset_password_change_failures(ip, user["id"])
    error = auth.password_policy_error(new_password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    if auth.verify_password(new_password, user):
        raise HTTPException(status_code=400, detail="New password must be different")
    try:
        auth.set_user_password(user["id"], new_password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    updated = get_user_by_id(user["id"])
    if not updated:
        raise HTTPException(status_code=401, detail="Unauthorized")
    log_admin_audit_event(
        "user.password_change",
        actor_user_id=updated["id"],
        actor=updated["username"],
        target_type="user",
        target_id=str(updated["id"]),
        metadata={"username": updated["username"]},
    )
    # Password change bumps session_version and invalidates all old sessions.
    # Reissue only the caller's session so they stay signed in.
    token = auth.create_session_token(updated)
    resp = JSONResponse({"ok": True})
    _set_session_cookie(resp, token)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/auth/logout")
def api_auth_logout(request: Request):
    user = auth.verify_session_token(request.cookies.get(auth.SESSION_COOKIE))
    if user:
        invalidate_user_sessions(user["id"])
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(auth.SESSION_COOKIE, path="/")
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _user_or_404(user_id: int) -> dict:
    user = get_user_by_id(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user


@app.get("/api/users")
def api_users_list():
    return {"users": list_users()}


@app.post("/api/users")
def api_users_create(request: Request, body: dict = Body(...)):
    username = str(body.get("username") or "").strip()
    role = str(body.get("role") or "viewer")
    password = str(body.get("password") or "")
    error = auth.username_policy_error(username)
    if error:
        raise HTTPException(status_code=400, detail=error)
    if role not in VALID_USER_ROLES:
        raise HTTPException(status_code=400, detail="Invalid role")
    error = auth.password_policy_error(password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    if get_user_by_username(username):
        raise HTTPException(status_code=409, detail="Username already exists")
    hashed = auth.hash_password(password)
    try:
        user = create_user_record(
            username,
            hashed["password_hash"],
            hashed["password_salt"],
            hashed["password_iterations"],
            hashed["password_algorithm"],
            role=role,
            active=True,
            must_change_password=True,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "user.create",
        actor_user_id=actor_user_id,
        actor=actor,
        target_type="user",
        target_id=str(user["id"]),
        metadata={"username": user["username"], "role": user["role"]},
    )
    return {"user": public_user(user)}


@app.patch("/api/users/{user_id}")
def api_users_update(request: Request, user_id: int, body: dict = Body(...)):
    if "role" not in body and "active" not in body:
        raise HTTPException(status_code=400, detail="Nothing to update")
    target = _user_or_404(user_id)
    actor_id = int(getattr(request.state, "user_id", 0) or 0)
    role = body.get("role")
    if role is not None:
        if not isinstance(role, str) or role not in VALID_USER_ROLES:
            raise HTTPException(status_code=400, detail="Invalid role")
    active = None
    if "active" in body:
        if not isinstance(body["active"], bool):
            raise HTTPException(status_code=400, detail="active must be a boolean")
        active = body["active"]
    if target["id"] == actor_id and active is False:
        raise HTTPException(status_code=400, detail="You cannot disable your own account")
    if target["id"] == actor_id and role is not None and role != target["role"]:
        raise HTTPException(status_code=400, detail="You cannot change your own role")
    try:
        updated = update_user_account(user_id, role=role, active=active)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not updated:
        raise HTTPException(status_code=404, detail="User not found")
    actor_user_id, actor = _actor_context(request)
    if role is not None and role != target["role"]:
        log_admin_audit_event(
            "user.role_change",
            actor_user_id=actor_user_id,
            actor=actor,
            target_type="user",
            target_id=str(updated["id"]),
            metadata={
                "username": updated["username"],
                "old_role": target["role"],
                "new_role": updated["role"],
            },
        )
    if active is not None and bool(active) != bool(target["active"]):
        log_admin_audit_event(
            "user.enable" if active else "user.disable",
            actor_user_id=actor_user_id,
            actor=actor,
            target_type="user",
            target_id=str(updated["id"]),
            metadata={"username": updated["username"]},
        )
    return {"user": public_user(updated)}


@app.post("/api/users/{user_id}/reset-password")
def api_users_reset_password(request: Request, user_id: int, body: dict = Body(...)):
    target = _user_or_404(user_id)
    actor_id = int(getattr(request.state, "user_id", 0) or 0)
    if target["id"] == actor_id:
        raise HTTPException(status_code=400, detail="Use Change password for your own account")
    password = str(body.get("password") or "")
    error = auth.password_policy_error(password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    try:
        updated = auth.set_user_password(target["id"], password, must_change_password=True)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not updated:
        raise HTTPException(status_code=404, detail="User not found")
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "user.password_reset",
        actor_user_id=actor_user_id,
        actor=actor,
        target_type="user",
        target_id=str(target["id"]),
        metadata={"username": target["username"]},
    )
    return {"ok": True}


@app.get("/api/stats")
def api_stats(
    q: str = Query("", description="Search query"),
    source: list[str] = Query([], description="Source filter (repeatable)"),
    content_type: list[str] = Query([], description="Content type filter (repeatable)"),
    has_secrets: str = Query(None, description="Only pastes with secrets ('true' or 'false')"),
    secret_type: list[str] = Query([], description="Secret type filters (OR)"),
    indicator_type: list[str] = Query([], description="Exact indicator type filters"),
    indicator_value: list[str] = Query([], description="Exact indicator values, paired with indicator_type"),
    triage_status: list[str] = Query([], description="Triage status filter (OR)"),
    stale: bool = Query(False, description="Only pastes changed since they were triaged"),
    date_from: str = Query(None, description="Filter by first_seen >= (YYYY-MM-DD)"),
    date_to: str = Query(None, description="Filter by first_seen <= (YYYY-MM-DD)"),
):
    try:
        return _get_stats_cached(
            normalize_fts_query(q),
            tuple(source) if source else None,
            tuple(content_type) if content_type else None,
            _parse_bool(has_secrets),
            tuple(secret_type),
            date_from,
            date_to,
            tuple(triage_status),
            stale,
            tuple(_indicator_filters(indicator_type, indicator_value) or ()),
        )
    except QueryError:
        raise HTTPException(status_code=400, detail="Invalid search query")


@app.get("/api/triage/insights")
def api_triage_insights():
    """Global triage breakdown by source and detection type."""
    return _get_triage_insights_cached()


@app.get("/api/sources")
def api_sources(content_type: str = Query(None, description="Filter by content type")):
    if content_type:
        return _get_sources_filtered(content_type)
    return _get_sources_cached()


@app.get("/api/types")
def api_types(source: str = Query(None, description="Filter by source")):
    if source:
        return _get_types_filtered(source)
    return _get_types_cached()


@app.get("/api/secret-types")
def api_secret_types(source: str = Query(None, description="Filter by source"),
                      content_type: str = Query(None, description="Filter by content type")):
    if source or content_type:
        return _get_secret_types_filtered(source=source, content_type=content_type)
    return _get_secret_types_cached()


def _saved_search_owner(request: Request) -> Optional[int]:
    user_id = getattr(request.state, "user_id", None)
    if user_id is not None:
        return int(user_id)
    if AUTH_DISABLED:
        return None
    raise HTTPException(status_code=401, detail="Unauthorized")


@app.get("/api/saved-searches")
def api_saved_searches(request: Request):
    owner = _saved_search_owner(request)
    return list_saved_searches(owner_user_id=owner)


@app.post("/api/saved-searches")
def api_saved_search_create(request: Request, body: dict = Body(...)):
    name = str(body.get("name") or "").strip()
    filters = body.get("filters") or {}
    if not name:
        raise HTTPException(status_code=400, detail="Name is required")
    if len(name) > 120:
        raise HTTPException(status_code=400, detail="Name is too long")
    if not isinstance(filters, dict):
        raise HTTPException(status_code=400, detail="filters must be an object")
    _validate_saved_search_filters(filters)
    user = getattr(request.state, "user", None) or "system"
    owner = _saved_search_owner(request)
    return _saved_search_write(
        create_saved_search, name, filters, created_by=user,
        owner_user_id=owner,
    )


@app.patch("/api/saved-searches/{saved_id}")
def api_saved_search_update(request: Request, saved_id: str, body: dict = Body(...)):
    name = body.get("name")
    filters = body.get("filters")
    if name is None and filters is None:
        raise HTTPException(status_code=400, detail="Nothing to update")
    if name is not None:
        name = str(name).strip()
        if not name:
            raise HTTPException(status_code=400, detail="Name is required")
        if len(name) > 120:
            raise HTTPException(status_code=400, detail="Name is too long")
    if filters is not None and not isinstance(filters, dict):
        raise HTTPException(status_code=400, detail="filters must be an object")
    if filters is not None:
        _validate_saved_search_filters(filters)
    owner = _saved_search_owner(request)
    updated = _saved_search_write(
        update_saved_search, saved_id, name=name, filters=filters,
        owner_user_id=owner,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Saved search not found")
    return updated


@app.delete("/api/saved-searches/{saved_id}")
def api_saved_search_delete(request: Request, saved_id: str):
    owner = _saved_search_owner(request)
    if not _saved_search_write(delete_saved_search, saved_id, owner_user_id=owner):
        raise HTTPException(status_code=404, detail="Saved search not found")
    return {"ok": True}


@app.get("/api/pastes")
def api_search(
    q: str = Query("", description="Search query"),
    source: list[str] = Query([], description="Source filter (repeatable)"),
    content_type: list[str] = Query([], description="Content type filter (repeatable)"),
    has_secrets: str = Query(None, description="Only pastes with secrets ('true' or 'false')"),
    secret_type: list[str] = Query([], description="Secret type filters (OR)"),
    indicator_type: list[str] = Query([], description="Exact indicator type filters"),
    indicator_value: list[str] = Query([], description="Exact indicator values, paired with indicator_type"),
    triage_status: list[str] = Query([], description="Triage status filter (OR)"),
    stale: bool = Query(False, description="Only pastes changed since they were triaged"),
    sort: str = Query(None, description="Sort order: 'priority', 'duplicates', or default newest"),
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=200),
    group_by: str = Query(None, description="Group results by column (source, content_type)"),
    date_from: str = Query(None, description="Filter by first_seen >= (YYYY-MM-DD)"),
    date_to: str = Query(None, description="Filter by first_seen <= (YYYY-MM-DD)"),
):
    try:
        indicators = _indicator_filters(indicator_type, indicator_value)
        if group_by:
            return search_pastes_grouped(
                group_by=group_by,
                query=normalize_fts_query(q),
                source=source or None,
                content_type=content_type or None,
                has_secrets=_parse_bool(has_secrets),
                secret_types=secret_type if secret_type else None,
                date_from=date_from,
                date_to=date_to,
                triage_status=triage_status or None,
                stale=stale,
                indicators=indicators,
            )
        return search_pastes(
            query=normalize_fts_query(q),
            source=source or None,
            content_type=content_type or None,
            has_secrets=_parse_bool(has_secrets),
            secret_types=secret_type if secret_type else None,
            page=page,
            per_page=per_page,
            date_from=date_from,
            date_to=date_to,
            triage_status=triage_status or None,
            stale=stale,
            sort=sort,
            indicators=indicators,
        )
    except QueryError:
        raise HTTPException(status_code=400, detail="Invalid search query")


@app.get("/api/pastes/export")
def api_pastes_export(
    format: str = Query("csv", description="Export format: 'csv' or 'json'"),
    q: str = Query("", description="Search query"),
    source: list[str] = Query([], description="Source filter (repeatable)"),
    content_type: list[str] = Query([], description="Content type filter (repeatable)"),
    has_secrets: str = Query(None, description="Only pastes with secrets ('true' or 'false')"),
    secret_type: list[str] = Query([], description="Secret type filters (OR)"),
    indicator_type: list[str] = Query([], description="Exact indicator type filters"),
    indicator_value: list[str] = Query([], description="Exact indicator values, paired with indicator_type"),
    ids: list[str] = Query([], description="Exact paste ids to export (repeatable)"),
    triage_status: list[str] = Query([], description="Triage status filter (OR)"),
    stale: bool = Query(False, description="Only pastes changed since they were triaged"),
    include_content: str = Query("false", description="Include full paste content ('true' or 'false')"),
    date_from: str = Query(None, description="Filter by first_seen >= (YYYY-MM-DD)"),
    date_to: str = Query(None, description="Filter by first_seen <= (YYYY-MM-DD)"),
):
    import json as jsonlib

    if format not in ("csv", "json"):
        raise HTTPException(status_code=400, detail="Invalid export format")
    query = normalize_fts_query(q)
    has_sec = _parse_bool(has_secrets)
    inc_content = _parse_bool(include_content)
    secret_types = secret_type if secret_type else None
    indicators = _indicator_filters(indicator_type, indicator_value)
    selected_ids = _selected_export_ids(ids)

    # Validate the FTS expression up-front so a malformed query returns 400
    # instead of aborting a partially-streamed response.
    if query:
        try:
            validate_fts(query)
        except QueryError:
            raise HTTPException(status_code=400, detail="Invalid search query")

    rows = export_pastes(query=query, source=source or None, content_type=content_type or None,
                         has_secrets=has_sec, secret_types=secret_types,
                         include_content=inc_content,
                         date_from=date_from, date_to=date_to,
                         triage_status=triage_status or None,
                         stale=stale, indicators=indicators,
                         ids=selected_ids)

    if format == "json":
        def json_stream():
            yield "[\n"
            first = True
            for row in rows:
                if not first:
                    yield ",\n"
                first = False
                row["has_passwords"] = bool(row["has_passwords"])
                row["has_secrets"] = bool(row["has_secrets"])
                # Include full secrets_detail (already parsed as Python list)
                yield jsonlib.dumps(row)
            yield "\n]"

        return StreamingResponse(
            json_stream(),
            media_type="application/json",
            headers={"Content-Disposition": "attachment; filename=\"blacksignal-export.json\""},
        )
    else:
        def _fmt_sd(details):
            """Flatten secrets_detail for CSV: '[type] line L: line_text' per finding."""
            if not details:
                return ""
            parts = []
            for f in details:
                lt = f.get("line_text", "").strip()
                if lt:
                    parts.append(f"[{f['type']}] {lt[:200]}")
            return " | ".join(parts)

        def csv_stream():
            output = io.StringIO()
            writer = csv.writer(output)
            yield output.getvalue()
            # header
            output = io.StringIO()
            writer = csv.writer(output)
            headers = ["id", "filename", "source", "content_type", "size",
                       "has_passwords", "has_secrets", "secret_types",
                       "first_seen", "triage_status", "triage_reviewer",
                       "triage_updated_at", "triage_note", "secrets_detail"]
            if inc_content:
                headers.append("content")
            writer.writerow(headers)
            yield output.getvalue()
            for row in rows:
                output = io.StringIO()
                writer = csv.writer(output)
                vals = [
                    _csv_safe(row["id"]), _csv_safe(row["filename"]),
                    _csv_safe(row["source"]), _csv_safe(row["content_type"]),
                    row["size"], int(row["has_passwords"]), int(row["has_secrets"]),
                    _csv_safe(",".join(row["secret_types"])),
                    _csv_safe(row["first_seen"]),
                    _csv_safe(row.get("triage_status", "new")),
                    _csv_safe(row.get("triage_reviewer", "")),
                    _csv_safe(row.get("triage_updated_at") or ""),
                    _csv_safe(row.get("triage_note", "")),
                    _csv_safe(_fmt_sd(row.get("secrets_detail"))),
                ]
                if inc_content:
                    vals.append(_csv_safe(row.get("content", "")))
                writer.writerow(vals)
                yield output.getvalue()

        return StreamingResponse(
            csv_stream(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=\"blacksignal-export.csv\""},
        )


@app.get("/api/pastes/{paste_id}")
def api_paste_detail(
    paste_id: str,
    q: str = Query("", description="Active search query for highlighting"),
):
    paste = get_paste_by_id(paste_id)
    if not paste:
        raise HTTPException(status_code=404, detail="Paste not found")
    if q.strip():
        normalized = normalize_fts_query(q)
        if normalized:
            terms = get_paste_search_terms(paste_id, normalized)
            if terms is not None:
                paste["search_terms"] = terms
    return paste


@app.get("/api/pastes/{paste_id}/related")
def api_paste_related(
    paste_id: str,
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=200),
):
    """Identical-content copies of a paste, metadata only."""
    data = get_related_pastes(paste_id, page=page, per_page=per_page)
    if data is None:
        raise HTTPException(status_code=404, detail="Paste not found")
    return data


@app.get("/api/indicators/pastes")
def api_indicator_pastes(
    indicator_type: str = Query(..., alias="type", min_length=1),
    value: str = Query(..., min_length=1, max_length=INDICATOR_MAX_VALUE),
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=200),
):
    """Pastes containing an exact indicator value, metadata only."""
    return get_indicator_pastes(
        indicator_type, value, page=page, per_page=per_page
    )


@app.get("/api/indicators/status")
def api_indicator_status():
    """Whether the legacy indicator backfill has finished."""
    return get_indicator_status()


@app.patch("/api/pastes/{paste_id}/triage")
def api_paste_triage(paste_id: str, request: Request, body: dict = Body(...)):
    status = body.get("status")
    note = body.get("note")
    if status is None and note is None:
        raise HTTPException(status_code=400, detail="Provide a status and/or note")
    if status is not None and status not in TRIAGE_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid triage status")
    if status == "new" and note is None:
        # Resetting triage clears the prior note, matching bulk reset.
        note = ""
    if note is not None:
        note = str(note)
        if len(note) > 2000:
            raise HTTPException(status_code=400, detail="Note is too long (max 2000 characters)")

    reviewer = getattr(request.state, "user", None) or "system"
    actor_user_id = getattr(request.state, "user_id", None)
    event_source = "reset" if status == "new" else "manual"
    updated = update_triage(paste_id, status=status, note=note,
                            reviewer=reviewer, source=event_source,
                            actor_user_id=actor_user_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Paste not found")
    # Stats (filtered and global, including triage counts) are lru_cached; a
    # triage change must invalidate them or the counters stay stale until the
    # next index run clears the cache. Distributions are unaffected, so only
    # the stats cache is dropped.
    clear_stats_cache()
    return updated


@app.post("/api/pastes/{paste_id}/triage/identical")
def api_paste_triage_identical(paste_id: str, request: Request, body: dict = Body(...)):
    status = body.get("status")
    note = body.get("note", "")
    if status not in TRIAGE_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid triage status")
    note = str(note)
    if len(note) > 2000:
        raise HTTPException(status_code=400, detail="Note is too long (max 2000 characters)")

    reviewer = getattr(request.state, "user", None) or "system"
    actor_user_id = getattr(request.state, "user_id", None)
    batch_id = uuid.uuid4().hex
    updated = apply_triage_to_identical(
        paste_id, status=status, note=note, reviewer=reviewer,
        batch_id=batch_id, actor_user_id=actor_user_id,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Paste or content hash not found")
    clear_stats_cache()
    return {"updated": updated, "batch_id": batch_id}


@app.post("/api/triage/bulk")
def api_triage_bulk(request: Request, body: dict = Body(...)):
    """Triage every paste matching the supplied filters in one batch."""
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Request body must be an object")
    status = body.get("status")
    note = body.get("note") or ""
    filters = body.get("filters")
    if filters is None:
        filters = {}
    if not isinstance(filters, dict):
        raise HTTPException(status_code=400, detail="filters must be an object")
    if status not in TRIAGE_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid triage status")
    note = str(note)
    if len(note) > 2000:
        raise HTTPException(status_code=400, detail="Note is too long (max 2000 characters)")
    if status == "new":
        note = ""

    q = _filter_optional_str(filters.get("q"), "filters.q") or ""
    source = _filter_str_list(filters.get("source"), "filters.source")
    content_type = _filter_str_list(filters.get("content_type"), "filters.content_type")
    has_secrets = _strict_bool(filters.get("has_secrets"), "filters.has_secrets")
    secret_types = _filter_str_list(filters.get("secret_type"), "filters.secret_type")
    triage_status = _filter_str_list(filters.get("triage_status"), "filters.triage_status")
    stale = bool(_strict_bool(filters.get("stale"), "filters.stale"))
    date_from = _filter_optional_str(filters.get("date_from"), "filters.date_from")
    date_to = _filter_optional_str(filters.get("date_to"), "filters.date_to")
    indicators = _indicator_filters(
        filters.get("indicator_type"),
        filters.get("indicator_value"),
    )

    if is_index_running():
        raise HTTPException(status_code=409, detail="Bulk triage is not available while indexing")
    _reserve_triage_start()
    try:
        try:
            conditions, params = build_filter_conditions(
                query=normalize_fts_query(q),
                source=source,
                content_type=content_type,
                has_secrets=has_secrets,
                secret_types=secret_types,
                date_from=date_from,
                date_to=date_to,
                triage_status=triage_status,
                stale=stale,
                indicators=indicators,
            )
        except QueryError:
            raise HTTPException(status_code=400, detail="Invalid search query")

        conn = get_conn()
        max_rowid = conn.execute(
            "SELECT COALESCE(MAX(rowid), 0) FROM pastes"
        ).fetchone()[0]
        where = " AND ".join(conditions) if conditions else "1=1"
        total = conn.execute(
            f"SELECT COUNT(*) FROM pastes p WHERE {where} AND p.rowid <= ?",
            list(params) + [max_rowid],
        ).fetchone()[0]
        if total == 0:
            raise HTTPException(
                status_code=400, detail="No pastes match the current filters"
            )

        reviewer = getattr(request.state, "user", None) or "system"
        actor_user_id = getattr(request.state, "user_id", None)
        batch_id = uuid.uuid4().hex
        _bulk_cancel.clear()
        with _bulk_triage_lock:
            _bulk_triage.update(
                running=True, current=0, total=total, updated=0,
                batch_id=batch_id, status=status, note=note, error=None,
                cancelled=False, started_at=time.time(), finished_at=None,
            )
        try:
            threading.Thread(
                target=_run_bulk_triage,
                args=(
                    conditions, params, status, note, reviewer, batch_id,
                    total, max_rowid, actor_user_id,
                ),
                daemon=True,
            ).start()
        except Exception:
            with _bulk_triage_lock:
                _bulk_triage.update(
                    running=False,
                    error="Failed to start triage",
                    finished_at=time.time(),
                )
            raise
    finally:
        _release_triage_start()
    return {"status": "started", "batch_id": batch_id, "total": total}


MAX_SELECTED_TRIAGE = 200


@app.post("/api/triage/selected")
def api_triage_selected(request: Request, body: dict = Body(...)):
    """Apply one triage decision to an explicit set of paste ids."""
    status = body.get("status")
    note = str(body.get("note") or "")
    raw_ids = body.get("ids")
    if status not in TRIAGE_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid triage status")
    if not isinstance(raw_ids, list):
        raise HTTPException(status_code=400, detail="ids must be a list")
    ids = [str(i) for i in dict.fromkeys(raw_ids) if str(i)]
    if not ids:
        raise HTTPException(status_code=400, detail="No pastes selected")
    if len(ids) > MAX_SELECTED_TRIAGE:
        raise HTTPException(
            status_code=400,
            detail=f"Select at most {MAX_SELECTED_TRIAGE} pastes",
        )
    if len(note) > 2000:
        raise HTTPException(status_code=400, detail="Note is too long (max 2000 characters)")
    if status == "new":
        note = ""
    if is_index_running():
        raise HTTPException(
            status_code=409,
            detail="Triage is not available while indexing",
        )
    _reserve_triage_start()
    try:
        reviewer = getattr(request.state, "user", None) or "system"
        actor_user_id = getattr(request.state, "user_id", None)
        batch_id = uuid.uuid4().hex
        conn = get_conn()
        max_rowid = conn.execute(
            "SELECT COALESCE(MAX(rowid), 0) FROM pastes"
        ).fetchone()[0]
        placeholders = ",".join("?" for _ in ids)
        processed, updated, _, _ = bulk_triage_batch(
            [f"p.id IN ({placeholders})"],
            ids,
            status,
            note,
            reviewer,
            batch_id,
            max_rowid=max_rowid,
            actor_user_id=actor_user_id,
        )
        clear_stats_cache()
        return {
            "updated": updated,
            "processed": processed,
            "batch_id": batch_id,
        }
    finally:
        _release_triage_start()


@app.get("/api/triage/bulk/status")
def api_triage_bulk_status():
    with _bulk_triage_lock:
        return dict(_bulk_triage)


@app.post("/api/triage/bulk/cancel")
def api_triage_bulk_cancel():
    with _bulk_triage_lock:
        running = _bulk_triage["running"]
    if not running:
        return {"status": "idle"}
    _bulk_cancel.set()
    return {"status": "cancelling"}


@app.get("/api/pastes/{paste_id}/triage/history")
def api_triage_history(paste_id: str, limit: int = Query(100, ge=1, le=1000)):
    return {"events": get_triage_history(paste_id, limit=limit)}


@app.get("/api/triage/activity")
def api_triage_activity(
    limit: int = Query(100, ge=1, le=1000),
    source: str = Query(None, description="Filter by event source"),
    group_by: str = Query(
        "paste", description="'run' (batch runs), 'paste' (latest per paste) or 'event'",
    ),
    since_days: int = Query(90, ge=0, le=3650, description="Activity window; 0 = all time"),
    before_id: Optional[int] = Query(
        None, ge=1, description="Return rows with id older than this cursor",
    ),
    snapshot_id: Optional[int] = Query(
        None, ge=0,
        description="Grouped paging snapshot from the first page response",
    ),
):
    if group_by not in ("run", "paste", "event"):
        raise HTTPException(
            status_code=400, detail="group_by must be 'run', 'paste' or 'event'",
        )
    snapshot = None
    if group_by == "paste":
        snapshot = snapshot_id
        if snapshot is None:
            snapshot = get_triage_activity_snapshot()
        events = get_triage_activity_grouped(
            limit=limit, source=source, since_days=since_days,
            before_id=before_id, snapshot_id=snapshot,
        )
    elif group_by == "run":
        snapshot = snapshot_id
        if snapshot is None:
            snapshot = get_triage_activity_snapshot()
        events = get_triage_activity_runs(
            limit=limit, source=source, since_days=since_days,
            before_id=before_id, snapshot_id=snapshot,
        )
    else:
        events = get_triage_activity(
            limit=limit, source=source, since_days=since_days, before_id=before_id
        )
    total = None
    if before_id is None:
        total = count_triage_activity(
            group_by=group_by, source=source, since_days=since_days,
        )
    next_before_id = None
    if events and len(events) == limit and (total is None or len(events) < total):
        next_before_id = int(events[-1]["id"])
    return {
        "events": events,
        "group_by": group_by,
        "since_days": since_days,
        "total": total,
        "next_before_id": next_before_id,
        "snapshot_id": snapshot,
    }


@app.post("/api/triage/events/{event_id}/undo")
def api_triage_event_undo(event_id: int, request: Request):
    actor_user_id, actor = _actor_context(request)
    try:
        result = undo_triage_event(event_id, actor=actor, actor_user_id=actor_user_id)
    except TriageUndoError as e:
        status_code = 404 if e.code == "not_found" else 409
        raise HTTPException(status_code=status_code, detail=str(e))
    clear_stats_cache()
    return result


@app.get("/api/triage/batches/{batch_id}/events")
def api_triage_batch_events(
    batch_id: str,
    limit: int = Query(1000, ge=1, le=2000),
    before_id: Optional[int] = Query(
        None, ge=1, description="Return events with id older than this cursor",
    ),
):
    events, next_before_id = get_triage_batch_events_page(
        batch_id, limit=limit, before_id=before_id,
    )
    return {"events": events, "next_before_id": next_before_id}


@app.post("/api/triage/batches/{batch_id}/undo")
def api_triage_batch_undo(batch_id: str, request: Request):
    actor = getattr(request.state, "user", None) or "system"
    actor_user_id = getattr(request.state, "user_id", None)
    result = undo_triage_batch(batch_id, actor=actor, actor_user_id=actor_user_id)
    if result["undone"] == 0 and result["skipped"] == 0:
        raise HTTPException(status_code=404, detail="No events found for this batch")
    clear_stats_cache()
    return result


@app.get("/api/triage/audit")
def api_triage_audit():
    info = get_triage_audit_info()
    info["retention_days"] = settings.get_triage_audit_retention_days()
    return info


@app.post("/api/triage/audit/retention")
def api_triage_audit_retention(request: Request, body: dict = Body(...)):
    try:
        settings.set_triage_audit_retention_days(body.get("retention_days", 0))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    days = settings.get_triage_audit_retention_days()
    removed = prune_triage_events(days)
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "audit.retention_update",
        actor_user_id=actor_user_id, actor=actor,
        target_type="audit", target_id="triage_events",
        metadata={"retention_days": days, "pruned": removed},
    )
    info = get_triage_audit_info()
    info["retention_days"] = days
    info["pruned"] = removed
    return info


@app.get("/api/version")
def api_version():
    return {"version": APP_VERSION}


@app.get("/api/index-status")
async def api_index_status():
    return get_index_progress()


@app.get("/api/last-reindex")
def api_last_reindex():
    return get_last_reindex_result()


@app.get("/api/indexer-info")
def api_indexer_info():
    info = get_scheduler_info()
    info["fast_purge"] = FAST_PURGE and DB_PATH != ":memory:"
    return info


@app.post("/api/indexer-info")
def api_indexer_info_set(request: Request, body: dict = Body(...)):
    interval = body.get("interval_seconds")
    if not isinstance(interval, int) or interval < 3600:
        raise HTTPException(status_code=400, detail="Interval must be at least 3600 seconds (1 hour)")
    try:
        reschedule_interval(interval)
        settings.set_interval(interval)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "settings.index_interval_update",
        actor_user_id=actor_user_id, actor=actor,
        target_type="settings", target_id="index_interval",
        metadata={"interval_seconds": interval},
    )
    return get_scheduler_info()


@app.post("/api/reindex")
def api_reindex(request: Request, mode: str = Query("standard", description="'standard', 'comprehensive', or 'purge'")):
    if mode not in ("standard", "comprehensive", "purge"):
        raise HTTPException(status_code=400, detail="Invalid reindex mode")
    clear_cache()
    if is_index_running() or not reserve_index_run():
        raise HTTPException(status_code=409, detail="An index run is already in progress")
    actor_user_id, actor = _actor_context(request)
    if mode == "purge":
        def _purge():
            try:
                set_index_running(True, phase="purging database")
                clear_all_data()
            except Exception:
                logger.exception("Purge reindex failed")
                set_index_running(False)
                release_index_run()
                return
            index_all_pastes(scan_limit=None, lock_reserved=True)
        target = _purge
        worker_kwargs = {}
    else:
        scan_limit = 0 if mode == "comprehensive" else None
        target = index_all_pastes
        worker_kwargs = {"scan_limit": scan_limit, "lock_reserved": True}
    try:
        thread = threading.Thread(target=target, daemon=True, kwargs=worker_kwargs)
        thread.start()
    except Exception:
        logger.exception("Could not start reindex worker")
        set_index_running(False)
        release_index_run()
        raise HTTPException(status_code=500, detail="Could not start reindex")
    log_admin_audit_event(
        "index.reindex_start",
        actor_user_id=actor_user_id, actor=actor,
        target_type="index", target_id=mode,
        metadata={"mode": mode},
    )
    return {"status": "started", "mode": mode}


def _fast_purge_exit():
    # Let the HTTP response reach the browser, then exit. Docker's restart
    # policy starts a fresh instance, which recreates the schema and reindexes.
    time.sleep(1.5)
    os.kill(os.getpid(), signal.SIGTERM)
    # If the server does not shut down (for example when it is not the process
    # manager's child), make sure the deleted database cannot be used in place.
    time.sleep(5)
    os._exit(0)


@app.post("/api/purge/fast")
def api_fast_purge(request: Request):
    """Delete the database file and restart the process.

    Dropping the tables is proportional to database size. Removing the file is
    constant time, which matters on multi-gigabyte databases.
    """
    if not FAST_PURGE or DB_PATH == ":memory:":
        raise HTTPException(
            status_code=403, detail="Fast purge is not enabled on this instance"
        )
    if is_index_running() or not reserve_index_run():
        raise HTTPException(status_code=409, detail="An index run is already in progress")

    actor_user_id, actor = _actor_context(request)
    logger.warning("Fast purge requested by %s (user id %s)", actor, actor_user_id)
    try:
        set_index_running(True, phase="purging database")
        write_purge_preserve(pending_audit_events=[{
            "action": "index.fast_purge",
            "actor_user_id": actor_user_id,
            "actor": actor,
            "target_type": "index",
            "target_id": "fast-purge",
            "metadata": {"mode": "fast-purge"},
        }])
        for suffix in ("", "-wal", "-shm", "-journal"):
            try:
                os.remove(DB_PATH + suffix)
            except FileNotFoundError:
                pass
    except Exception:
        logger.exception("Fast purge failed")
        release_index_run()
        set_index_running(False)
        raise HTTPException(status_code=500, detail="Fast purge failed")

    logger.info("Fast purge requested; restarting the process")
    threading.Thread(target=_fast_purge_exit, daemon=True).start()
    return {"status": "restarting", "mode": "fast-purge"}


# --- LLM / OpenRouter -------------------------------------------------------


@lru_cache(maxsize=1)
def _get_llm_config_cached():
    return {
        "configured": llm.is_configured(),
        "report_model": settings.get_report_model(),
        "triage_model": settings.get_triage_model(),
    }


@app.get("/api/llm/config")
def api_llm_config():
    return _get_llm_config_cached()


@app.post("/api/llm/summarize/{paste_id}")
def api_llm_summarize(paste_id: str, request: Request):
    actor_user_id, actor = _actor_context(request)
    paste = get_paste_by_id(paste_id)
    if not paste:
        raise HTTPException(status_code=404, detail="Paste not found")
    content = paste.get("content", "")
    if not content:
        raise HTTPException(status_code=400, detail="Paste has no content")
    title = f"{paste.get('source', '?')}:{paste.get('filename') or paste_id}"
    run_id = uuid.uuid4().hex
    usage_ctx = {
        "feature": "summarize",
        "run_id": run_id,
        "paste_id": paste_id,
    }
    report_model = llm.get_report_model()
    try:
        result = llm.summarize_paste(paste_id, content, title=title,
                                     usage_ctx=usage_ctx,
                                     model=report_model)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        logger.error("LLM summarize failed for %s: %s", paste_id, e)
        raise HTTPException(status_code=502, detail=str(e))

    markdown = result["markdown"]
    usage = get_llm_usage_run(run_id)

    # Persist to the report archive (best-effort - never fail the analysis).
    report_id = None
    try:
        report_id = reports.save_single(
            {
                "paste_id": paste_id,
                "source": paste.get("source"),
                "filename": paste.get("filename"),
            },
            markdown,
            model=report_model,
            analysis=result.get("analysis"),
            usage=usage,
            created_by=actor,
            created_by_user_id=actor_user_id,
        )
    except Exception:
        logger.exception("Failed to archive single-paste report %s", paste_id)

    log_admin_audit_event(
        "llm.summarize",
        actor_user_id=actor_user_id,
        actor=actor,
        target_type="paste",
        target_id=paste_id,
        metadata={"model": report_model, "report_id": report_id},
    )

    return {
        "summary": markdown,
        "analysis": result.get("analysis"),
        "structured": result.get("structured", False),
        "report_id": report_id,
        "usage": usage,
    }


@app.get("/api/llm/usage")
def api_llm_usage(days: int = Query(30, ge=1, le=3650)):
    """Tracked OpenRouter usage: totals, per-feature/model, daily, recent runs."""
    summary = get_llm_usage_summary(days)
    budget = settings.get_llm_monthly_budget()
    month = summary["totals"]["month"]
    percent = round((month["cost_usd"] / budget) * 100, 1) if budget else 0.0
    summary["budget"] = {
        "monthly_budget_usd": budget,
        "month_cost_usd": month["cost_usd"],
        "month_unknown_cost_calls": month["unknown_cost_calls"],
        "percent": percent,
        "warn": bool(budget and percent >= 80),
        "over": bool(budget and month["cost_usd"] >= budget),
    }
    return summary


@app.post("/api/llm/budget")
def api_llm_budget(request: Request, body: dict = Body(...)):
    """Set or clear the monthly spend warning threshold (warn-only, never blocks)."""
    try:
        settings.set_llm_monthly_budget(body.get("monthly_budget_usd"))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    budget = settings.get_llm_monthly_budget()
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "llm.budget_update",
        actor_user_id=actor_user_id, actor=actor,
        target_type="llm", target_id="budget",
        metadata={"monthly_budget_usd": budget},
    )
    return {"monthly_budget_usd": budget}


@app.get("/api/llm/key")
def api_llm_key():
    return {"key_preview": llm.get_key_preview()}


@app.post("/api/llm/key")
def api_llm_key_save(request: Request, body: dict = Body(...)):
    key = (body.get("key") or "").strip()
    if not key:
        raise HTTPException(status_code=400, detail="Key is required")
    llm.save_key(key)
    # Invalidate the cached config endpoint so the UI reflects the change
    _get_llm_config_cached.cache_clear()
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "llm.key_set",
        actor_user_id=actor_user_id, actor=actor,
        target_type="llm", target_id="api_key",
        metadata={"configured": True},
    )
    return {"configured": True}


@app.delete("/api/llm/key")
def api_llm_key_delete(request: Request):
    llm.remove_key()
    _get_llm_config_cached.cache_clear()
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "llm.key_delete",
        actor_user_id=actor_user_id, actor=actor,
        target_type="llm", target_id="api_key",
        metadata={"configured": False},
    )
    return {"configured": False}


@app.post("/api/llm/models")
def api_llm_models(request: Request, body: dict = Body(...)):
    """Update the OpenRouter models used for reports and triage."""
    report_model = body.get("report_model")
    triage_model = body.get("triage_model")
    if report_model is None and triage_model is None:
        raise HTTPException(status_code=400, detail="Provide report_model or triage_model")
    try:
        if report_model is not None and triage_model is not None:
            settings.set_llm_models(report_model, triage_model)
        elif report_model is not None:
            settings.set_report_model(report_model)
        else:
            settings.set_triage_model(triage_model)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _get_llm_config_cached.cache_clear()
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "llm.models_update",
        actor_user_id=actor_user_id, actor=actor,
        target_type="llm", target_id="models",
        metadata={
            "report_model": settings.get_report_model(),
            "triage_model": settings.get_triage_model(),
        },
    )
    return _get_llm_config_cached()


# --- LLM Report ----------------------------------------------------------------

# Hard cap on pastes per report run. Enforced with a cheap COUNT before any
# paste content is loaded, so an unfiltered run over a large DB fails fast.
MAX_REPORT_PASTES = 500
MAX_TRIAGE_PASTES = 500


def _build_detailed_findings(findings: list, max_rows: int = 2000) -> str:
    """Build a deduplicated markdown table of BlackSignal's own detections."""
    if not findings:
        return "## BlackSignal Detections\n\nNo regex detections.\n"

    lines = [
        "## BlackSignal Detections",
        "",
        f"{len(findings)} unique detection(s) from BlackSignal's regex scanner.",
        "",
        "| Source | Paste ID | Type | Line | Finding |",
        "|---|---|---|---|---|",
    ]
    for f in findings[:max_rows]:
        # Escape pipes and collapse newlines so the markdown table stays intact
        match = " ".join(str(f["match"]).split())
        match = match.replace("|", "\\|")
        if len(match) > 160:
            match = match[:157] + "..."
        paste_id = str(f["id"]).replace("|", "\\|")
        lines.append(
            f"| {f['source']} | `{paste_id}` | {f['type']} | {f['line']} | `{match}` |"
        )
    if len(findings) > max_rows:
        lines.append("")
        lines.append(f"*... and {len(findings) - max_rows} more findings (truncated).*")
    lines.append("")
    return "\n".join(lines)


@app.post("/api/llm/report")
def api_llm_report(
    request: Request,
    q: str = Query("", description="Search query"),
    source: list[str] = Query([], description="Source filter (repeatable)"),
    content_type: list[str] = Query([], description="Content type filter (repeatable)"),
    has_secrets: str = Query(None, description="Only pastes with secrets ('true' or 'false')"),
    secret_type: list[str] = Query([], description="Secret type filters (OR)"),
    indicator_type: list[str] | None = None,
    indicator_value: list[str] | None = None,
    triage_status: list[str] = Query([], description="Triage status filter (OR)"),
    stale: bool = Query(False, description="Only pastes changed since they were triaged"),
    date_from: str = Query(None, description="Filter by first_seen >= (YYYY-MM-DD)"),
    date_to: str = Query(None, description="Filter by first_seen <= (YYYY-MM-DD)"),
):
    if not llm.is_configured():
        raise HTTPException(status_code=400, detail="OpenRouter not configured")

    # Count first - cheap COUNT with no row content - so an unfiltered run over a
    # large database fails fast instead of materializing every paste into memory.
    query_norm = normalize_fts_query(q)
    has_sec = _parse_bool(has_secrets)
    secret_types = secret_type if secret_type else None
    indicators = _indicator_filters(indicator_type, indicator_value)
    try:
        total = count_pastes(
            query=query_norm,
            source=source or None,
            content_type=content_type or None,
            has_secrets=has_sec,
            secret_types=secret_types,
            date_from=date_from,
            date_to=date_to,
            triage_status=triage_status or None,
            stale=stale,
            indicators=indicators,
        )
    except QueryError:
        raise HTTPException(status_code=400, detail="Invalid search query")
    if total == 0:
        return {"status": "done", "report": "No pastes matched the current filters."}
    if total > MAX_REPORT_PASTES:
        raise HTTPException(
            status_code=400,
            detail=f"{total} pastes match - narrow your filters (max {MAX_REPORT_PASTES})",
        )

    # Claim the run atomically before any expensive work. Without this, two
    # concurrent requests could both pass the check and start two paid runs.
    if not llm.begin_report():
        raise HTTPException(status_code=409, detail="A report is already in progress")

    try:
        # Metadata + secrets only (no content) and hard-capped at the limit. Full
        # paste content is fetched lazily per paste inside the worker thread so we
        # never hold every paste body in memory at once.
        rows = list(export_pastes(
            query=query_norm,
            source=source or None,
            content_type=content_type or None,
            has_secrets=has_sec,
            secret_types=secret_types,
            include_content=False,
            date_from=date_from,
            date_to=date_to,
            limit=MAX_REPORT_PASTES,
            triage_status=triage_status or None,
            stale=stale,
            indicators=indicators,
        ))
    except QueryError:
        llm.reset_report_progress()
        raise HTTPException(status_code=400, detail="Invalid search query")
    except Exception:
        llm.reset_report_progress()
        raise

    total = len(rows)
    if total == 0:
        llm.reset_report_progress()
        return {"status": "done", "report": "No pastes matched the current filters."}

    run_id = uuid.uuid4().hex
    report_ctx = {"feature": "report", "run_id": run_id}
    report_model = llm.get_report_model()
    actor_user_id, actor = _actor_context(request)
    try:
        log_admin_audit_event(
            "llm.report_start",
            actor_user_id=actor_user_id, actor=actor,
            target_type="llm_run", target_id=run_id,
            metadata={"total": total},
        )
    except Exception:
        logger.exception("Failed to log report start audit")

    token = llm.get_report_run_token()

    def _generate():
        if llm.is_report_cancelled(token):
            llm._set_report_cancelled(token)
            return
        if not llm._set_report_running(total, token):
            if llm.is_report_cancelled(token):
                llm._set_report_cancelled(token)
            return
        try:
            per_paste_files: list[dict] = []
            used_names: set = set()
            pastes_meta: list = []
            structured_findings: list = []
            regex_findings: list = []
            seen = set()
            analysed = 0

            for i, row in enumerate(rows):
                if llm.is_report_cancelled(token):
                    llm._set_report_usage(get_llm_usage_run(run_id), token)
                    llm._set_report_cancelled(token)
                    return
                if not llm.is_report_run_active(token):
                    return
                pid = row.get("id", "unknown")
                row_source = row.get("source", "?")
                filename = row.get("filename", pid)
                # Content is fetched lazily (one paste at a time) so we never hold all
                # paste bodies in memory simultaneously.
                paste = get_paste_by_id(pid)
                content = (paste or {}).get("content", "") or ""
                row_type = row.get("content_type", "?")
                row_has_secrets = row.get("has_secrets", 0)
                row_has_passwords = row.get("has_passwords", 0)
                secret_types = row.get("secret_types", [])
                secrets_detail = row.get("secrets_detail") or []
                title = f"{row_source}:{filename}"

                entry = {
                    "id": pid,
                    "source": row_source,
                    "filename": filename,
                    "content_type": row_type,
                    "size": row.get("size", 0),
                    "has_secrets": bool(row_has_secrets),
                    "has_passwords": bool(row_has_passwords),
                    "secret_types": secret_types,
                    "first_seen": row.get("first_seen"),
                    "findings": 0,
                }
                pastes_meta.append(entry)

                for sd in secrets_detail:
                    match = (sd.get("match") or "").strip()
                    if not match:
                        continue
                    key = (row_source, pid, sd.get("type", "?"), match)
                    if key in seen:
                        continue
                    seen.add(key)
                    regex_findings.append({
                        "source": row_source,
                        "id": pid,
                        "filename": filename,
                        "type": sd.get("type", "?"),
                        "line": sd.get("line", 0),
                        "match": match,
                    })

                out_name = reports.safe_filename(
                    f"{row_source}_{filename}" if filename else f"{row_source}_{pid}",
                    used_names,
                )

                try:
                    result = llm.summarize_paste(
                        pid, content, title=title,
                        usage_ctx={**report_ctx, "paste_id": pid},
                        model=report_model,
                    )
                    if llm.is_report_cancelled(token):
                        llm._set_report_usage(get_llm_usage_run(run_id), token)
                        llm._set_report_cancelled(token)
                        return
                    structured = result.get("analysis") if result.get("structured") else None
                    if structured:
                        entry["findings"] = len(structured.get("findings") or [])
                        for f in structured.get("findings") or []:
                            structured_findings.append({
                                **f,
                                "paste_id": pid,
                                "source": row_source,
                                "filename": filename,
                            })
                        analysed += 1
                    per_paste_files.append({"filename": out_name, "content": result["markdown"]})
                except (ValueError, RuntimeError) as e:
                    fail_entry = (
                        f"# BlackSignal - LLM Analysis\n\n**Paste**: `{title}`\n\n"
                        f"## Analysis Failed\n\n*{e}*\n"
                    )
                    per_paste_files.append({"filename": out_name, "content": fail_entry})
                if not llm._set_report_progress(i + 1, token=token):
                    if llm.is_report_cancelled(token):
                        llm._set_report_usage(get_llm_usage_run(run_id), token)
                        llm._set_report_cancelled(token)
                    return

            if llm.is_report_cancelled(token):
                llm._set_report_usage(get_llm_usage_run(run_id), token)
                llm._set_report_cancelled(token)
                return
            if not llm._set_report_progress(total, phase="aggregating", token=token):
                if llm.is_report_cancelled(token):
                    llm._set_report_usage(get_llm_usage_run(run_id), token)
                    llm._set_report_cancelled(token)
                return
            if not per_paste_files:
                llm._set_report_error(
                    "No summaries could be generated", get_llm_usage_run(run_id),
                    token,
                )
                return

            filters = {
                "q": q,
                "source": source,
                "content_type": content_type,
                "has_secrets": has_secrets,
                "secret_type": secret_type,
                "indicator_type": [t for t, _ in (indicators or [])],
                "indicator_value": [v for _, v in (indicators or [])],
                "triage_status": triage_status,
                "stale": stale,
                "date_from": date_from,
                "date_to": date_to,
            }

            # Deterministic aggregation: dedupe values across pastes and correlate
            # entities that appear in more than one paste.
            deduped = analysis.dedupe_findings(structured_findings)
            correlations = analysis.correlate(structured_findings)

            compact = _json.dumps({
                "paste_count": len(pastes_meta),
                "analysed": analysed,
                "filters": {k: v for k, v in filters.items() if v},
                "findings": [
                    {
                        "severity": f.get("severity"),
                        "kind": f.get("kind"),
                        "category": f.get("category"),
                        "title": f.get("title"),
                        "relationship": f.get("relationship"),
                        "entities": f.get("entities", []),
                        "pastes": len(f.get("pastes", [])),
                    }
                    for f in deduped[:150]
                ],
                "correlations": [
                    {"type": c["type"], "value": c["value"], "pastes": len(c["pastes"])}
                    for c in correlations[:100]
                ],
            }, separators=(",", ":"))

            try:
                narrative = llm.summarize_batch(
                    compact, usage_ctx=report_ctx, model=report_model
                )
            except (ValueError, RuntimeError) as e:
                llm._set_report_error(
                    str(e), get_llm_usage_run(run_id), token
                )
                return
            if llm.is_report_cancelled(token):
                llm._set_report_usage(get_llm_usage_run(run_id), token)
                llm._set_report_cancelled(token)
                return
            # The rating is derived from the identified findings (and correlations).
            narrative["risk"] = analysis.compute_risk(deduped, correlations)

            report_text = render.render_batch(
                narrative,
                deduped,
                correlations,
                pastes_meta,
                filters=filters,
                total_analyzed=len(pastes_meta),
                regex_findings_markdown=_build_detailed_findings(regex_findings),
            )
            if llm.is_report_cancelled(token):
                llm._set_report_usage(get_llm_usage_run(run_id), token)
                llm._set_report_cancelled(token)
                return
            usage = get_llm_usage_run(run_id)
            if not llm._set_report_done(
                report_text, per_paste_files, usage=usage, token=token
            ):
                return

            # Persist to the report archive (best-effort - never fail the run).
            try:
                reports.save_batch(
                    {
                        "filters": filters,
                        "created_by": actor,
                        "created_by_user_id": actor_user_id,
                    },
                    report_text,
                    per_paste_files,
                    model=report_model,
                    pastes=pastes_meta,
                    analysis={
                        "narrative": narrative,
                        "findings": deduped,
                        "correlations": correlations,
                        "analysed": analysed,
                    },
                    usage=usage,
                )
            except Exception:
                logger.exception("Failed to archive batch report")
        except Exception as exc:
            logger.exception("LLM report generation failed")
            usage = get_llm_usage_run(run_id)
            llm._set_report_usage(usage, token)
            llm._set_report_error(
                str(exc) or exc.__class__.__name__, usage, token
            )
        finally:
            if llm.is_report_run_active(token):
                llm._set_report_error(
                    "Report generation stopped unexpectedly", token=token
                )
    try:
        threading.Thread(target=_generate, daemon=True).start()
    except Exception:
        logger.exception("Could not start report worker")
        llm._set_report_error("Could not start report worker", token=token)
        raise HTTPException(status_code=500, detail="Could not start report worker")
    return {"status": "started", "total": total}


@app.get("/api/llm/report-status")
def api_llm_report_status():
    return llm.get_report_progress()


@app.post("/api/llm/report-cancel")
def api_llm_report_cancel():
    llm.cancel_report()
    return {"status": "cancelling" if llm.get_report_progress().get("running") else "cancelled"}


def _run_triage_suggestions(ids: list[str], run_id: str,
                            token: str | None = None) -> None:
    """Background worker: generate triage suggestions for a list of paste ids."""
    cached = 0
    suggested = 0
    triage_model = llm.get_triage_model()

    def _record_cached(pid: str) -> None:
        record_llm_usage(
            "triage", triage_model, run_id=run_id, paste_id=pid,
            cost_usd=0.0, cost_status="cached",
        )

    def _finish_cancelled() -> None:
        llm.set_triage_usage(get_llm_usage_run(run_id), token)
        llm.finish_triage(token=token)

    try:
        for i, pid in enumerate(ids, 1):
            if llm.is_triage_cancelled(token):
                _finish_cancelled()
                return
            if not llm.is_triage_run_active(token):
                return
            paste = get_paste_by_id(pid)
            if not paste:
                continue
            content_hash = paste.get("content_hash") or ""
            if not content_hash:
                continue

            existing = get_triage_suggestion(pid)
            if (existing
                    and existing.get("prompt_version") == llm.TRIAGE_PROMPT_VERSION
                    and existing.get("model") == triage_model):
                set_triage_suggestion_run(pid, run_id)
                _record_cached(pid)
                cached += 1
                if not llm.set_triage_progress(
                    i, cached=cached, suggested=suggested, token=token
                ):
                    if llm.is_triage_cancelled(token):
                        _finish_cancelled()
                    return
                continue

            copy = find_suggestion_by_hash(
                content_hash, triage_model, llm.TRIAGE_PROMPT_VERSION
            )
            if copy:
                save_triage_suggestion(
                    pid, content_hash, copy["suggestion"], copy["confidence"],
                    copy["reason"], triage_model, llm.TRIAGE_PROMPT_VERSION,
                    run_id=run_id,
                )
                _record_cached(pid)
                cached += 1
            else:
                try:
                    res = llm.suggest_triage(
                        paste,
                        usage_ctx={"feature": "triage", "run_id": run_id,
                                   "paste_id": pid},
                        model=triage_model,
                    )
                except Exception as exc:
                    logger.warning("Triage suggestion failed for %s: %s", pid, exc)
                    res = None
                if llm.is_triage_cancelled(token):
                    _finish_cancelled()
                    return
                if res:
                    save_triage_suggestion(
                        pid, content_hash, res["suggestion"], res["confidence"],
                        res["reason"], triage_model, llm.TRIAGE_PROMPT_VERSION,
                        run_id=run_id,
                    )
                    suggested += 1
            if not llm.set_triage_progress(
                i, cached=cached, suggested=suggested, token=token
            ):
                if llm.is_triage_cancelled(token):
                    _finish_cancelled()
                return

        if llm.is_triage_cancelled(token):
            _finish_cancelled()
            return

        # Prepare per-category counts for the completion prompt. Nothing is
        # applied until the user confirms in the modal.
        try:
            min_confidence = settings.get_triage_auto_min_confidence()
            preview = triage_auto.preview_candidates(
                run_id, min_confidence=min_confidence,
                max_groups=settings.get_triage_auto_max_per_run(),
            )
            llm.set_triage_auto_preview(
                preview, min_confidence, run_id, token=token
            )
            logger.info(
                "Triage auto-apply preview: %s",
                preview.get("categories", {}),
            )
        except Exception:
            logger.exception("Auto-apply preview failed (non-fatal)")

        llm.set_triage_usage(get_llm_usage_run(run_id), token)
        llm.finish_triage(token=token)
    except Exception as exc:
        logger.exception("Triage suggestion run failed")
        llm.set_triage_usage(get_llm_usage_run(run_id), token)
        llm.finish_triage(str(exc), token=token)
    finally:
        if llm.is_triage_run_active(token):
            llm.finish_triage(
                "Triage suggestion run stopped unexpectedly", token=token
            )


@app.post("/api/llm/triage")
def api_llm_triage(
    request: Request,
    q: str = Query("", description="Search query"),
    source: list[str] = Query([], description="Source filter (repeatable)"),
    content_type: list[str] = Query([], description="Content type filter (repeatable)"),
    has_secrets: str = Query(None, description="Only pastes with secrets ('true' or 'false')"),
    secret_type: list[str] = Query([], description="Secret type filters (OR)"),
    indicator_type: list[str] = Query([], description="Exact indicator type filters"),
    indicator_value: list[str] = Query([], description="Exact indicator values, paired with indicator_type"),
    triage_status: list[str] = Query([], description="Triage status filter (OR)"),
    stale: bool = Query(False, description="Only pastes changed since they were triaged"),
    date_from: str = Query(None, description="Filter by first_seen >= (YYYY-MM-DD)"),
    date_to: str = Query(None, description="Filter by first_seen <= (YYYY-MM-DD)"),
    limit: int = Query(100, ge=1, le=MAX_TRIAGE_PASTES),
):
    if not llm.is_configured():
        raise HTTPException(status_code=400, detail="OpenRouter not configured")

    query_norm = normalize_fts_query(q)
    has_sec = _parse_bool(has_secrets)
    secret_types = secret_type if secret_type else None
    indicators = _indicator_filters(indicator_type, indicator_value)
    try:
        total = count_pastes(
            query=query_norm,
            source=source or None,
            content_type=content_type or None,
            has_secrets=has_sec,
            secret_types=secret_types,
            date_from=date_from,
            date_to=date_to,
            triage_status=triage_status or None,
            stale=stale,
            indicators=indicators,
        )
        if total == 0:
            return {"status": "done", "total": 0}
        rows = list(export_pastes(
            query=query_norm,
            source=source or None,
            content_type=content_type or None,
            has_secrets=has_sec,
            secret_types=secret_types,
            include_content=False,
            date_from=date_from,
            date_to=date_to,
            limit=limit,
            triage_status=triage_status or None,
            stale=stale,
            indicators=indicators,
        ))
    except QueryError:
        raise HTTPException(status_code=400, detail="Invalid search query")

    run_id = uuid.uuid4().hex
    if not llm.begin_triage(len(rows), run_id=run_id):
        raise HTTPException(status_code=409, detail="A triage run is already in progress")

    token = llm.get_triage_run_token()
    ids = [row["id"] for row in rows]
    actor_user_id, actor = _actor_context(request)
    try:
        log_admin_audit_event(
            "llm.triage_start",
            actor_user_id=actor_user_id, actor=actor,
            target_type="llm_run", target_id=run_id,
            metadata={"run_size": len(ids), "requested_limit": limit},
        )
        threading.Thread(
            target=_run_triage_suggestions,
            args=(ids, run_id, token),
            daemon=True,
        ).start()
    except Exception:
        logger.exception("Could not start triage worker")
        llm.set_triage_usage(get_llm_usage_run(run_id), token)
        llm.finish_triage("Could not start triage worker", token=token)
        raise HTTPException(status_code=500, detail="Could not start triage worker")
    return {"status": "started", "total": len(ids), "run_id": run_id}


@app.get("/api/llm/triage-status")
def api_llm_triage_status():
    return llm.get_triage_progress()


@app.post("/api/llm/triage-cancel")
def api_llm_triage_cancel():
    active = llm.cancel_triage()
    return {"status": "cancelling" if active else "cancelled"}


@app.post("/api/llm/triage/auto-preview")
def api_llm_triage_auto_preview(body: dict = Body(...)):
    """Recount candidates for the selected categories and threshold."""
    progress = llm.get_triage_progress()
    if progress.get("running"):
        raise HTTPException(status_code=409, detail="A triage run is still in progress")

    current_run = progress.get("run_id")
    run_id = str(body.get("run_id") or current_run or "").strip()
    if not run_id:
        raise HTTPException(status_code=400, detail="run_id is required")
    if current_run and run_id != current_run:
        raise HTTPException(
            status_code=409, detail="run_id is not the latest triage run"
        )

    categories = list(dict.fromkeys(
        str(c) for c in (body.get("categories") or [])
        if str(c) in llm.TRIAGE_SUGGESTIONS
    ))
    try:
        min_confidence = float(body.get(
            "min_confidence", settings.get_triage_auto_min_confidence()
        ))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid confidence")
    if not 0.0 <= min_confidence <= 1.0:
        raise HTTPException(status_code=400, detail="Confidence must be between 0 and 1")

    return triage_auto.preview_payload(
        run_id, categories, min_confidence,
        settings.get_triage_auto_max_per_run(),
    )


@app.post("/api/llm/triage/auto-apply")
def api_llm_triage_auto_apply(request: Request, body: dict = Body(...)):
    """Apply the selected suggestion categories from a finished triage run."""
    progress = llm.get_triage_progress()
    if progress.get("running"):
        raise HTTPException(status_code=409, detail="A triage run is still in progress")

    current_run = progress.get("run_id")
    run_id = str(body.get("run_id") or current_run or "").strip()
    if not run_id:
        raise HTTPException(status_code=400, detail="run_id is required")
    if current_run and run_id != current_run:
        raise HTTPException(
            status_code=409, detail="run_id is not the latest triage run"
        )

    categories = list(dict.fromkeys(
        str(c) for c in (body.get("categories") or [])
        if str(c) in llm.TRIAGE_SUGGESTIONS
    ))
    if not categories:
        raise HTTPException(status_code=400, detail="Select at least one category")

    if "min_confidence" in body:
        try:
            settings.set_triage_auto_min_confidence(body.get("min_confidence"))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    min_confidence = settings.get_triage_auto_min_confidence()

    actor = getattr(request.state, "user", None) or "system"
    actor_user_id = getattr(request.state, "user_id", None)
    result = triage_auto.apply_candidates(
        run_id, categories, actor=actor, actor_user_id=actor_user_id,
        min_confidence=min_confidence,
        max_groups=settings.get_triage_auto_max_per_run(),
    )
    log_admin_audit_event(
        "llm.auto_apply",
        actor_user_id=actor_user_id,
        actor=actor,
        target_type="llm_run",
        target_id=run_id,
        metadata={
            "categories": categories,
            "min_confidence": min_confidence,
            "applied_groups": result.get("applied_groups", 0),
            "applied_pastes": result.get("applied_pastes", 0),
            "skipped_groups": result.get("skipped_groups", 0),
            "candidate_groups": result.get("candidate_groups", 0),
            "candidate_pastes": result.get("candidate_pastes", 0),
            "conflicts": result.get("conflicts", 0),
            "batch_id": result.get("batch_id"),
        },
    )
    llm.set_triage_auto_applied(
        applied_groups=result.get("applied_groups", 0),
        applied_pastes=result.get("applied_pastes", 0),
        batch_id=result.get("batch_id"),
        categories=categories,
        run_id=run_id,
    )
    if result.get("applied_pastes"):
        clear_stats_cache()
    return result


@app.post("/api/pastes/{paste_id}/triage/suggestion/accept")
def api_accept_triage_suggestion(paste_id: str, request: Request):
    suggestion = get_triage_suggestion(paste_id)
    if not suggestion:
        raise HTTPException(status_code=404, detail="No suggestion for this paste")
    reviewer = getattr(request.state, "user", None) or "system"
    actor_user_id = getattr(request.state, "user_id", None)
    updated = update_triage(
        paste_id, status=suggestion["suggestion"], note=None,
        reviewer=reviewer, source="llm_accept",
        actor_user_id=actor_user_id,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Paste not found")
    clear_stats_cache()
    return updated


@app.delete("/api/pastes/{paste_id}/triage/suggestion")
def api_dismiss_triage_suggestion(paste_id: str):
    if not delete_triage_suggestion(paste_id):
        raise HTTPException(status_code=404, detail="No suggestion for this paste")
    return {"status": "dismissed"}


@app.get("/api/llm/report-download")
def api_llm_report_download():
    """Backward-compatible alias: download the newest archived batch report."""
    for meta in reports.list_reports():
        if meta.get("type") != "batch":
            continue
        data = reports.build_zip(meta["id"])
        if data is not None:
            return Response(
                content=data,
                media_type="application/zip",
                headers={
                    "Content-Disposition": 'attachment; filename="blacksignal-llm-report.zip"',
                    "Content-Length": str(len(data)),
                },
            )
    raise HTTPException(status_code=404, detail="No completed report available")


# --- Report archive -----------------------------------------------------------


@app.get("/api/reports")
def api_reports_list():
    return {"reports": reports.list_reports()}


@app.get("/api/reports/{report_id}/download")
def api_report_download(report_id: str):
    item = reports.get_report(report_id)
    if not item:
        raise HTTPException(status_code=404, detail="Report not found")
    meta = item["meta"]
    if meta.get("type") == "batch":
        data = reports.build_zip(report_id)
        if data is None:
            raise HTTPException(status_code=404, detail="Report not found")
        return Response(
            content=data,
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="blacksignal-report-{report_id}.zip"',
                "Content-Length": str(len(data)),
            },
        )
    content = item["markdown"].encode("utf-8")
    return Response(
        content=content,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="blacksignal-report-{report_id}.md"',
            "Content-Length": str(len(content)),
        },
    )


@app.get("/api/reports/{report_id}")
def api_report_get(report_id: str):
    item = reports.get_report(report_id)
    if not item:
        raise HTTPException(status_code=404, detail="Report not found")
    return item


@app.delete("/api/reports")
def api_reports_delete_all(request: Request):
    deleted = reports.delete_all_reports()
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "reports.delete_all",
        actor_user_id=actor_user_id, actor=actor,
        target_type="report_archive", target_id="all",
        metadata={"deleted": deleted},
    )
    return {"deleted": deleted}


@app.delete("/api/reports/{report_id}")
def api_report_delete(request: Request, report_id: str):
    if not reports.delete_report(report_id):
        raise HTTPException(status_code=404, detail="Report not found")
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "report.delete",
        actor_user_id=actor_user_id, actor=actor,
        target_type="report", target_id=report_id,
        metadata={},
    )
    return {"status": "deleted"}


@app.get("/api/admin/audit")
def api_admin_audit(
    limit: int = Query(100, ge=1, le=500),
    before_id: Optional[int] = Query(None, ge=1),
):
    events, next_before_id = get_admin_audit_events_page(
        limit=limit, before_id=before_id,
    )
    total = count_admin_audit_events() if before_id is None else None
    return {
        "events": events,
        "total": total,
        "next_before_id": next_before_id,
    }


@app.get("/api/admin/audit/retention")
def api_admin_audit_retention_info():
    info = get_admin_audit_info()
    info["retention_days"] = settings.get_admin_audit_retention_days()
    return info


@app.post("/api/admin/audit/retention")
def api_admin_audit_retention(request: Request, body: dict = Body(...)):
    try:
        settings.set_admin_audit_retention_days(body.get("retention_days", 0))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    days = settings.get_admin_audit_retention_days()
    removed = prune_admin_audit_events(days)
    actor_user_id, actor = _actor_context(request)
    log_admin_audit_event(
        "audit.retention_update",
        actor_user_id=actor_user_id, actor=actor,
        target_type="audit", target_id="admin_audit_events",
        metadata={"retention_days": days, "pruned": removed},
    )
    info = get_admin_audit_info()
    info["retention_days"] = days
    info["pruned"] = removed
    return info


# --- Database / config stats --------------------------------------------------


import indexer as indexer_module


def _raw_directory_stats(path: str) -> tuple[int, int, int]:
    """Return raw size, recursive file count and indexable file count.

    The indexable count matches walk_pastes(): regular files directly inside a
    top-level source folder, with symlinked files excluded. Everything is
    collected in one directory walk instead of three.
    """
    if not path or not os.path.isdir(path):
        return 0, 0, 0
    root = os.path.abspath(path)
    total_size = 0
    total_count = 0
    indexable = 0

    def add_file(full: str, is_source_dir: bool) -> None:
        nonlocal total_size, total_count, indexable
        total_count += 1
        try:
            st = os.lstat(full)
        except OSError:
            return
        if stat.S_ISLNK(st.st_mode):
            try:
                total_size += os.stat(full).st_size
            except OSError:
                pass
        else:
            total_size += st.st_size
            if is_source_dir and stat.S_ISREG(st.st_mode):
                indexable += 1

    try:
        for dirpath, _dirnames, filenames in os.walk(root):
            is_source_dir = dirpath != root and os.path.dirname(dirpath) == root
            for fn in filenames:
                add_file(os.path.join(dirpath, fn), is_source_dir)
    except OSError:
        pass

    # walk_pastes() follows a symlinked top-level source directory. os.walk
    # does not descend it, so account for its files explicitly.
    try:
        with os.scandir(root) as entries:
            for entry in entries:
                if not entry.is_symlink() or not entry.is_dir(follow_symlinks=True):
                    continue
                try:
                    for dirpath, _dirnames, filenames in os.walk(entry.path):
                        is_source_dir = dirpath == entry.path
                        for fn in filenames:
                            add_file(os.path.join(dirpath, fn), is_source_dir)
                except OSError:
                    pass
    except OSError:
        pass
    return total_size, total_count, indexable


def _filesystem_stats(path: str) -> dict:
    """Total/free bytes and inodes for the filesystem containing ``path``."""
    try:
        usage = shutil.disk_usage(path)
        st = os.statvfs(path)
    except OSError:
        return {}
    total = usage.total
    free = usage.free
    return {
        "total_bytes": total,
        "free_bytes": free,
        "used_bytes": usage.used,
        "free_percent": round((free / total) * 100, 1) if total else 0.0,
        "inodes_total": st.f_files,
        "inodes_free": st.f_ffree,
    }


@app.get("/api/db-stats")
def api_db_stats():
    from database import get_conn
    conn = get_conn()
    paste_count = conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]

    db_size = 0
    try:
        db_size = os.path.getsize(DB_PATH)
    except OSError:
        pass

    raw_path = indexer_module.RAW_PASTES_DIR
    raw_size, raw_count, indexable_count = _raw_directory_stats(raw_path)

    data_dir = os.path.dirname(os.path.abspath(DB_PATH)) if DB_PATH and DB_PATH != ":memory:" else os.getcwd()
    data_disk = _filesystem_stats(data_dir)
    temp_disk = _filesystem_stats(tempfile.gettempdir())
    triage_audit = get_triage_audit_info()
    admin_audit = get_admin_audit_info()

    return {
        "db_size_bytes": db_size,
        "paste_count": paste_count,
        "raw_pastes_size_bytes": raw_size,
        "raw_files_total": raw_count,
        "indexable_files_count": indexable_count,
        "triage_events_count": triage_audit["events"],
        "triage_audit_retention_days": settings.get_triage_audit_retention_days(),
        "admin_audit_events_count": admin_audit["events"],
        "admin_audit_retention_days": settings.get_admin_audit_retention_days(),
        "data_disk": data_disk,
        "temp_disk": temp_disk,
    }


# --- SPA static serving -----------------------------------------------------

if STATIC_DIR and os.path.exists(STATIC_DIR):
    app.mount("/assets", StaticFiles(directory=os.path.join(STATIC_DIR, "assets")), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404)
        filepath = _static_path(STATIC_DIR, full_path)
        if filepath is None:
            raise HTTPException(status_code=404)
        if os.path.isfile(filepath):
            return FileResponse(filepath)
        spa_html = os.path.join(os.path.realpath(STATIC_DIR), "index.html")
        if os.path.exists(spa_html):
            return FileResponse(spa_html)
        raise HTTPException(status_code=404)


if __name__ == "__main__":
    # The bundled nginx proxies /api/ to 127.0.0.1:8000 and sets
    # X-Forwarded-For / X-Forwarded-Proto. Trust them only from loopback so a
    # direct client cannot spoof its IP (for example, to evade the limiter).
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8000,
        log_level="info",
        proxy_headers=True,
        forwarded_allow_ips="127.0.0.1",
    )