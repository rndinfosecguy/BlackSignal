import sqlite3
import os
import json
import hashlib
import threading
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

DB_PATH = os.environ.get("DB_PATH", "/app/data/pastes.db")

_local = threading.local()

# True once every paste_meta row has its first_seen copy. Until then the
# priority sort falls back to reading first_seen from the pastes table.
_meta_order_ready = False

# True once every FTS row has its rowid stored in paste_meta. Search uses the
# mapping to walk first_seen order for broad FTS terms without materialising
# the whole match set.
_fts_rowid_ready = False

# Detail responses refuse to ship more detection JSON than this. Individual
# rows above it are compacted in the background; the limit protects the API
# if a legacy row is requested before that pass runs.
SECRETS_DETAIL_MAX_BYTES = 2_000_000


class QueryError(Exception):
    """Raised when a user-supplied FTS5 query is malformed."""


_FTS_INFRA_ERRORS = (
    "locked",
    "busy",
    "i/o",
    "disk",
    "database",
    "malformed",
    "no such table",
    "out of memory",
    "readonly",
    "unable to open",
    "interrupted",
)


def _is_fts_error(exc: sqlite3.OperationalError, sql: str = "") -> bool:
    """True for an FTS MATCH syntax error, but not for infrastructure failures.

    FTS5 raises several messages that do not contain the ``fts5`` prefix, for
    example ``unknown special query``, ``no such column`` and
    ``expected integer``. Those must become QueryError so the API returns 400
    instead of 500. Busy, disk and table failures must keep propagating.
    """
    if "match" not in sql.lower():
        return False
    msg = str(exc).lower()
    return not any(marker in msg for marker in _FTS_INFRA_ERRORS)


def _execute(conn: sqlite3.Connection, sql: str, params):
    """Execute a statement, mapping malformed-FTS errors to QueryError."""
    try:
        return conn.execute(sql, params)
    except sqlite3.OperationalError as e:
        if _is_fts_error(e, sql):
            raise QueryError("Invalid search query") from e
        raise


def _has_index(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='index' AND name=? LIMIT 1",
        (name,),
    ).fetchone() is not None


def _meta_first_seen_complete(conn: sqlite3.Connection) -> bool:
    return conn.execute(
        "SELECT 1 FROM paste_meta WHERE first_seen = '' LIMIT 1"
    ).fetchone() is None


def get_conn():
    if not hasattr(_local, "conn") or _local.conn is None:
        _local.conn = sqlite3.connect(DB_PATH, timeout=15)
        _local.conn.row_factory = sqlite3.Row
        _local.conn.execute("PRAGMA busy_timeout=10000")
        _local.conn.execute("PRAGMA synchronous=NORMAL")
        _local.conn.execute("PRAGMA cache_size=-8192")
        _local.conn.execute("PRAGMA temp_store=FILE")
    return _local.conn


def build_filter_conditions(
    query: Optional[str] = None,
    source: Optional[list[str]] = None,
    content_type: Optional[list[str]] = None,
    has_secrets: Optional[bool] = None,
    secret_types: Optional[list[str]] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
    triage_status: Optional[list[str]] = None,
    stale: Optional[bool] = None,
    indicators: Optional[list[tuple[str, str]]] = None,
):
    conditions = []
    params = []
    if query:
        conditions.append("p.id IN (SELECT id FROM pastes_fts WHERE pastes_fts MATCH ?)")
        params.append(query)
    if source:
        placeholders = ",".join("?" for _ in source)
        conditions.append(f"p.source IN ({placeholders})")
        params.extend(source)
    if content_type:
        placeholders = ",".join("?" for _ in content_type)
        conditions.append(f"p.content_type IN ({placeholders})")
        params.extend(content_type)
    if has_secrets is not None:
        conditions.append("p.has_secrets = ?")
        params.append(1 if has_secrets else 0)
    if triage_status:
        placeholders = ",".join("?" for _ in triage_status)
        conditions.append(f"p.triage_status IN ({placeholders})")
        params.extend(triage_status)
    if stale:
        conditions.append(
            "p.id IN (SELECT paste_id FROM paste_meta WHERE triage_stale = 1)"
        )
    if secret_types:
        placeholders = ",".join("?" for _ in secret_types)
        conditions.append(
            f"p.id IN (SELECT paste_id FROM paste_secret_types WHERE type IN ({placeholders}))"
        )
        params.extend(secret_types)
    if indicators:
        for indicator_type, indicator_value in indicators:
            conditions.append(
                "p.id IN (SELECT paste_id FROM paste_indicators "
                "WHERE type = ? AND value_hash = ?)"
            )
            params.extend([indicator_type, indicator_hash(indicator_value)])
    if date_from:
        conditions.append("p.first_seen >= ?")
        params.append(date_from)
    if date_to:
        # If no time component, extend to end of day for inclusive filtering
        if ' ' not in date_to:
            date_to = date_to + ' 23:59:59'
        conditions.append("p.first_seen <= ?")
        params.append(date_to)
    return conditions, params


def _split_types(secret_types: Optional[str]) -> set[str]:
    """Parse the comma-separated secret_types column into a set."""
    return {t.strip() for t in (secret_types or "").split(",") if t.strip()}


def _adjust_type_counts(conn, types, delta: int) -> None:
    """Increment/decrement the precomputed per-type paste counts."""
    for t in types:
        conn.execute(
            "INSERT INTO secret_type_counts (type, count) VALUES (?, ?) "
            "ON CONFLICT(type) DO UPDATE SET count = count + ?",
            (t, delta, delta),
        )
        conn.execute(
            "DELETE FROM secret_type_counts WHERE type = ? AND count <= 0", (t,)
        )


def _adjust_group_count(conn, content_hash: Optional[str], delta: int) -> None:
    if not content_hash:
        return
    conn.execute(
        "INSERT INTO content_groups (content_hash, count) VALUES (?, ?) "
        "ON CONFLICT(content_hash) DO UPDATE SET count = count + ?",
        (content_hash, delta, delta),
    )
    conn.execute(
        "DELETE FROM content_groups WHERE content_hash = ? AND count <= 0",
        (content_hash,),
    )


def _rebuild_content_groups(conn) -> None:
    conn.execute("DELETE FROM content_groups")
    conn.execute("""
        INSERT INTO content_groups (content_hash, count)
        SELECT content_hash, COUNT(*)
        FROM paste_meta
        WHERE content_hash IS NOT NULL AND content_hash != ''
        GROUP BY content_hash
    """)
    conn.commit()


def rebuild_content_groups() -> None:
    """Rebuild the duplicate-group counts (safe, idempotent)."""
    _rebuild_content_groups(get_conn())


_CONTENT_GROUPS_STAMP = "content_groups_rebuilt_at"

# FTS rowid mapping migration keys. `fts_rowid_done` marks a completed
# backfill; `fts_rowid_cursor` tracks the last FTS rowid copied.
_FTS_ROWID_DONE = "fts_rowid_done"
_FTS_ROWID_CURSOR = "fts_rowid_cursor"


def _mark_content_groups_rebuilt(conn) -> None:
    conn.execute(
        "INSERT INTO migration_state (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (_CONTENT_GROUPS_STAMP, _now_iso()),
    )
    conn.commit()


def _content_groups_due(conn, max_age_seconds: int) -> bool:
    row = conn.execute(
        "SELECT value FROM migration_state WHERE key = ?",
        (_CONTENT_GROUPS_STAMP,),
    ).fetchone()
    if row is None:
        return True
    try:
        last = datetime.fromisoformat(row["value"])
    except (TypeError, ValueError):
        return True
    if last.tzinfo is None:
        last = last.replace(tzinfo=timezone.utc)
    return (datetime.now(timezone.utc) - last).total_seconds() >= max_age_seconds


def ensure_content_groups() -> bool:
    """Rebuild duplicate-group counts when their totals disagree.

    Counts are maintained transactionally on every write. This repairs a
    restored, manually edited or partially aborted database. The rebuild reads
    only paste_meta.content_hash, so it stays cheap relative to indexing.
    """
    conn = get_conn()
    expected = conn.execute(
        "SELECT COUNT(*) FROM paste_meta "
        "WHERE content_hash IS NOT NULL AND content_hash != ''"
    ).fetchone()[0]
    actual = conn.execute(
        "SELECT COALESCE(SUM(count), 0) FROM content_groups"
    ).fetchone()[0]
    if expected == actual:
        return False
    _rebuild_content_groups(conn)
    _mark_content_groups_rebuilt(conn)
    return True


def refresh_content_groups(max_age_seconds: int = 86400) -> bool:
    """Fully rebuild duplicate-group counts at most once per interval."""
    conn = get_conn()
    if not _content_groups_due(conn, max_age_seconds):
        return False
    _rebuild_content_groups(conn)
    _mark_content_groups_rebuilt(conn)
    return True


def init_db():
    conn = get_conn()
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript("""

        CREATE TABLE IF NOT EXISTS pastes (
            id          TEXT PRIMARY KEY,
            filename    TEXT NOT NULL,
            source      TEXT NOT NULL,
            content     TEXT NOT NULL,
            content_type TEXT NOT NULL DEFAULT 'unknown',
            size        INTEGER NOT NULL DEFAULT 0,
            has_passwords INTEGER NOT NULL DEFAULT 0,
            has_secrets   INTEGER NOT NULL DEFAULT 0,
            secrets_detail TEXT,
            secret_types  TEXT NOT NULL DEFAULT '',
            snippet      TEXT NOT NULL DEFAULT '',
            first_seen  TEXT DEFAULT (datetime('now')),
            modified_at TEXT,
            fully_scanned INTEGER NOT NULL DEFAULT 0,
            triage_status TEXT NOT NULL DEFAULT 'new',
            triage_note TEXT NOT NULL DEFAULT '',
            triage_reviewer TEXT NOT NULL DEFAULT '',
            triage_updated_at TEXT,
            triage_auto INTEGER NOT NULL DEFAULT 0,
            triage_source TEXT NOT NULL DEFAULT ''
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS pastes_fts USING fts5(
            id UNINDEXED,
            filename,
            source UNINDEXED,
            content_type UNINDEXED,
            content,
            tokenize='porter unicode61'
        );

        CREATE TABLE IF NOT EXISTS secret_type_counts (
            type  TEXT PRIMARY KEY,
            count INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS paste_meta (
            paste_id     TEXT PRIMARY KEY,
            content_hash TEXT,
            priority     INTEGER NOT NULL DEFAULT 0,
            triage_stale INTEGER NOT NULL DEFAULT 0,
            first_seen   TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_meta_hash ON paste_meta(content_hash);
        CREATE INDEX IF NOT EXISTS idx_meta_priority ON paste_meta(priority DESC);
        CREATE INDEX IF NOT EXISTS idx_meta_stale ON paste_meta(paste_id) WHERE triage_stale = 1;

        CREATE TABLE IF NOT EXISTS content_groups (
            content_hash TEXT PRIMARY KEY,
            count        INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_groups_count ON content_groups(count DESC);

        CREATE TABLE IF NOT EXISTS paste_secret_types (
            paste_id TEXT NOT NULL,
            type     TEXT NOT NULL,
            PRIMARY KEY (paste_id, type)
        );

        CREATE INDEX IF NOT EXISTS idx_pst_type ON paste_secret_types(type, paste_id);

        CREATE TABLE IF NOT EXISTS paste_indicators (
            paste_id   TEXT NOT NULL,
            type       TEXT NOT NULL,
            value_hash TEXT NOT NULL,
            first_line INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (paste_id, type, value_hash)
        ) WITHOUT ROWID;

        CREATE INDEX IF NOT EXISTS idx_indicator_value
            ON paste_indicators(value_hash, type, paste_id);

        CREATE TABLE IF NOT EXISTS migration_state (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL DEFAULT ''
        ) WITHOUT ROWID;

        CREATE TABLE IF NOT EXISTS triage_suggestions (
            paste_id       TEXT PRIMARY KEY,
            content_hash   TEXT NOT NULL DEFAULT '',
            suggestion     TEXT NOT NULL DEFAULT '',
            confidence     REAL NOT NULL DEFAULT 0,
            reason         TEXT NOT NULL DEFAULT '',
            model          TEXT NOT NULL DEFAULT '',
            prompt_version INTEGER NOT NULL DEFAULT 1,
            run_id         TEXT NOT NULL DEFAULT '',
            created_at     TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_suggestion_hash ON triage_suggestions(content_hash);

        CREATE TABLE IF NOT EXISTS triage_events (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            paste_id        TEXT NOT NULL,
            paste_source    TEXT NOT NULL DEFAULT '',
            paste_filename  TEXT NOT NULL DEFAULT '',
            content_hash    TEXT NOT NULL DEFAULT '',
            batch_id        TEXT NOT NULL DEFAULT '',
            source          TEXT NOT NULL,
            old_status      TEXT,
            new_status      TEXT,
            old_note        TEXT,
            new_note        TEXT,
            old_reviewer    TEXT,
            new_reviewer    TEXT,
            old_updated_at  TEXT,
            new_updated_at  TEXT,
            old_auto        INTEGER NOT NULL DEFAULT 0,
            new_auto        INTEGER NOT NULL DEFAULT 0,
            old_source      TEXT NOT NULL DEFAULT '',
            new_source      TEXT NOT NULL DEFAULT '',
            actor           TEXT NOT NULL DEFAULT '',
            actor_user_id   INTEGER,
            created_at      TEXT NOT NULL,
            undone          INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_triage_events_paste ON triage_events(paste_id, id DESC);
        CREATE INDEX IF NOT EXISTS idx_triage_events_batch ON triage_events(batch_id);
        CREATE INDEX IF NOT EXISTS idx_triage_events_created ON triage_events(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_triage_events_source ON triage_events(source, id DESC);

        CREATE TABLE IF NOT EXISTS llm_usage (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at        TEXT NOT NULL,
            feature           TEXT NOT NULL,
            model             TEXT NOT NULL DEFAULT '',
            run_id            TEXT NOT NULL DEFAULT '',
            paste_id          TEXT,
            report_id         TEXT,
            prompt_tokens     INTEGER NOT NULL DEFAULT 0,
            completion_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens      INTEGER NOT NULL DEFAULT 0,
            cost_usd          REAL,
            cost_status       TEXT NOT NULL DEFAULT 'unavailable',
            success           INTEGER NOT NULL DEFAULT 1,
            error             TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_llm_usage_created ON llm_usage(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_llm_usage_run ON llm_usage(run_id);
        CREATE INDEX IF NOT EXISTS idx_llm_usage_feature ON llm_usage(feature, created_at DESC);

        CREATE TABLE IF NOT EXISTS saved_searches (
            id               TEXT PRIMARY KEY,
            name             TEXT NOT NULL,
            filters_json     TEXT NOT NULL,
            created_by       TEXT NOT NULL DEFAULT '',
            created_at       TEXT NOT NULL,
            last_run_at      TEXT,
            last_attempt_at  TEXT,
            last_match_count INTEGER NOT NULL DEFAULT 0,
            last_new_count   INTEGER NOT NULL DEFAULT 0,
            last_error       TEXT,
            owner_user_id    INTEGER
        );

        CREATE TABLE IF NOT EXISTS users (
            id                    INTEGER PRIMARY KEY AUTOINCREMENT,
            username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
            password_hash         TEXT NOT NULL,
            password_salt         TEXT NOT NULL,
            password_iterations   INTEGER NOT NULL DEFAULT 200000,
            password_algorithm    TEXT NOT NULL DEFAULT 'pbkdf2_sha256',
            role                  TEXT NOT NULL DEFAULT 'viewer'
                                  CHECK (role IN ('viewer', 'analyst', 'admin')),
            active                INTEGER NOT NULL DEFAULT 1,
            session_version       INTEGER NOT NULL DEFAULT 1,
            must_change_password  INTEGER NOT NULL DEFAULT 0,
            created_at            TEXT NOT NULL,
            updated_at            TEXT NOT NULL,
            last_login_at         TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_users_active ON users(active);

        CREATE TABLE IF NOT EXISTS admin_audit_events (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at      TEXT NOT NULL,
            actor_user_id   INTEGER,
            actor           TEXT NOT NULL DEFAULT '',
            action          TEXT NOT NULL,
            target_type     TEXT NOT NULL DEFAULT '',
            target_id       TEXT NOT NULL DEFAULT '',
            metadata_json   TEXT NOT NULL DEFAULT '{}'
        );

        CREATE INDEX IF NOT EXISTS idx_admin_audit_created
            ON admin_audit_events(created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_admin_audit_action
            ON admin_audit_events(action, id DESC);

        CREATE INDEX IF NOT EXISTS idx_saved_searches_run
            ON saved_searches(last_run_at);

        CREATE INDEX IF NOT EXISTS idx_pastes_source ON pastes(source, triage_status, has_secrets, has_passwords, content_type);
        CREATE INDEX IF NOT EXISTS idx_pastes_content_type ON pastes(content_type, triage_status, has_secrets, has_passwords, source);
        CREATE INDEX IF NOT EXISTS idx_pastes_has_secrets ON pastes(has_secrets);
        CREATE INDEX IF NOT EXISTS idx_pastes_has_passwords ON pastes(has_passwords);
        CREATE INDEX IF NOT EXISTS idx_pastes_secret_types ON pastes(secret_types);
        CREATE INDEX IF NOT EXISTS idx_pastes_first_seen ON pastes(first_seen DESC);
        CREATE INDEX IF NOT EXISTS idx_pastes_has_first ON pastes(has_secrets, first_seen DESC);
    """)

    # 1.33.0 created saved_searches without last_attempt_at. Keep the
    # migration local so older databases pick it up on the next start.
    try:
        columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(saved_searches)")
        }
        if "last_attempt_at" not in columns:
            conn.execute(
                "ALTER TABLE saved_searches ADD COLUMN last_attempt_at TEXT"
            )
            conn.commit()
        columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(saved_searches)")
        }
        if "owner_user_id" not in columns:
            conn.execute(
                "ALTER TABLE saved_searches ADD COLUMN owner_user_id INTEGER"
            )
            conn.commit()
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_saved_searches_owner "
            "ON saved_searches(owner_user_id, created_at DESC)"
        )
        conn.commit()
    except sqlite3.OperationalError:
        pass

    try:
        columns = {
            row["name"] for row in conn.execute("PRAGMA table_info(triage_events)")
        }
        if "actor_user_id" not in columns:
            conn.execute("ALTER TABLE triage_events ADD COLUMN actor_user_id INTEGER")
            conn.commit()
    except sqlite3.OperationalError:
        pass

    try:
        conn.execute("ALTER TABLE pastes ADD COLUMN secret_types TEXT NOT NULL DEFAULT ''")
        conn.commit()
    except sqlite3.OperationalError:
        pass

    try:
        conn.execute("ALTER TABLE pastes ADD COLUMN snippet TEXT NOT NULL DEFAULT ''")
        conn.commit()
    except sqlite3.OperationalError:
        pass

    try:
        conn.execute("INSERT INTO pastes_fts(pastes_fts) VALUES('automerge=1')")
    except sqlite3.OperationalError:
        pass

    try:
        conn.execute("ALTER TABLE pastes ADD COLUMN fully_scanned INTEGER NOT NULL DEFAULT 0")
        conn.commit()
    except sqlite3.OperationalError:
        pass

    # Triage columns (added after existing tables so ALTERs work on old DBs).
    for ddl in (
        "ALTER TABLE pastes ADD COLUMN triage_status TEXT NOT NULL DEFAULT 'new'",
        "ALTER TABLE pastes ADD COLUMN triage_note TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE pastes ADD COLUMN triage_reviewer TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE pastes ADD COLUMN triage_updated_at TEXT",
        "ALTER TABLE pastes ADD COLUMN triage_auto INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE pastes ADD COLUMN triage_source TEXT NOT NULL DEFAULT ''",
    ):
        try:
            conn.execute(ddl)
            conn.commit()
        except sqlite3.OperationalError:
            pass

    try:
        conn.execute("CREATE INDEX IF NOT EXISTS idx_pastes_triage ON pastes(triage_status)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_pastes_triage_first ON pastes(triage_status, first_seen DESC)")
        conn.commit()
    except sqlite3.OperationalError:
        pass

    # Auto-apply candidate selection needs the run that produced a suggestion.
    try:
        conn.execute("ALTER TABLE triage_suggestions ADD COLUMN run_id TEXT NOT NULL DEFAULT ''")
        conn.commit()
    except sqlite3.OperationalError:
        pass
    try:
        conn.execute("CREATE INDEX IF NOT EXISTS idx_suggestion_run ON triage_suggestions(run_id)")
        conn.commit()
    except sqlite3.OperationalError:
        pass

    # Covering indexes for the stats aggregates. Without them every /api/stats
    # call scans the whole pastes table (row content included), which takes
    # seconds on a multi-hundred-MB database. These indexes are tiny because
    # they only contain counters/labels, never content.
    #
    # Older databases also have single-column source/content_type indexes.
    # Widen those in place so filtered stats stay covered too. Each index is
    # rebuilt only when its definition is out of date.
    for name, wanted in (
        ("idx_pastes_stats",
         ["triage_status", "has_secrets", "has_passwords", "source",
          "content_type", "first_seen"]),
        ("idx_pastes_source",
         ["source", "triage_status", "has_secrets", "has_passwords", "content_type"]),
        ("idx_pastes_content_type",
         ["content_type", "triage_status", "has_secrets", "has_passwords", "source"]),
    ):
        try:
            current = [r[2] for r in conn.execute(f"PRAGMA index_info({name})").fetchall()]
            if current and current != wanted:
                conn.execute(f"DROP INDEX {name}")
                current = []
            if not current:
                conn.execute(f"CREATE INDEX IF NOT EXISTS {name} ON pastes({', '.join(wanted)})")
            conn.commit()
        except sqlite3.OperationalError:
            pass

    # Priority sorting needs `first_seen` beside the priority score so a
    # covering index can page the queue without touching the large paste rows.
    # Older databases get the column here; the copy is backfilled after
    # startup in batches. `first_seen` is immutable after insert, so no trigger
    # is needed to keep it in sync.
    try:
        conn.execute(
            "ALTER TABLE paste_meta ADD COLUMN first_seen TEXT NOT NULL DEFAULT ''"
        )
        conn.commit()
    except sqlite3.OperationalError:
        pass

    # The FTS rowid is stored with the metadata so broad searches can test
    # first_seen order against FTS without materialising the match set.
    # Existing databases get column and index here; one background backfill
    # fills the values. New rows set it in upsert_paste.
    try:
        conn.execute(
            "ALTER TABLE paste_meta ADD COLUMN fts_rowid INTEGER NOT NULL DEFAULT 0"
        )
        conn.commit()
    except sqlite3.OperationalError:
        pass

    try:
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_meta_first_seen "
            "ON paste_meta(first_seen)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_meta_priority_first "
            "ON paste_meta(priority DESC, first_seen DESC, paste_id)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_meta_first_seen_fts "
            "ON paste_meta(first_seen DESC, fts_rowid, paste_id)"
        )
        conn.commit()
    except sqlite3.OperationalError:
        pass

    # The first_seen backfill runs in the background after startup, so a large
    # database does not block the ASGI lifespan on a full pastes scan. Until it
    # finishes, priority queries keep the filter-first fallback.
    global _meta_order_ready, _fts_rowid_ready
    try:
        _meta_order_ready = _meta_first_seen_complete(conn)
    except sqlite3.OperationalError:
        _meta_order_ready = False

    try:
        row = conn.execute(
            "SELECT value FROM migration_state WHERE key = ?",
            (_FTS_ROWID_DONE,),
        ).fetchone()
        _fts_rowid_ready = bool(row and row["value"] == "1")
    except sqlite3.OperationalError:
        _fts_rowid_ready = False

    # An empty database (fresh install or purge) will get indicators from
    # upsert_paste as rows are indexed, so there is nothing to backfill.
    try:
        if conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0] == 0:
            conn.execute(
                "INSERT INTO migration_state (key, value) "
                "VALUES ('paste_indicators_done', '1') "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
            )
            conn.execute(
                "INSERT INTO migration_state (key, value) "
                "VALUES (?, '1') "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (_FTS_ROWID_DONE,),
            )
            conn.commit()
            _fts_rowid_ready = True
    except sqlite3.OperationalError:
        pass

    # Backfill the precomputed secret-type counts once (new table or databases
    # indexed before it existed). Kept incremental afterwards by upsert/delete.
    try:
        empty = conn.execute("SELECT COUNT(*) FROM secret_type_counts").fetchone()[0] == 0
        if empty:
            counts = {}
            for row in conn.execute("SELECT secret_types FROM pastes INDEXED BY idx_pastes_secret_types WHERE secret_types != ''"):
                for t in _split_types(row["secret_types"]):
                    counts[t] = counts.get(t, 0) + 1
            if counts:
                conn.executemany(
                    "INSERT INTO secret_type_counts (type, count) VALUES (?, ?)",
                    counts.items(),
                )
            conn.commit()
    except sqlite3.OperationalError:
        pass

    # Duplicate group counts are maintained incrementally; rebuild once when the
    # table is empty (new install/upgrade) and metadata already exists.
    try:
        empty_groups = conn.execute("SELECT COUNT(*) FROM content_groups").fetchone()[0] == 0
        if empty_groups and conn.execute("SELECT 1 FROM paste_meta LIMIT 1").fetchone():
            _rebuild_content_groups(conn)
    except sqlite3.OperationalError:
        pass

    # Normalized secret-type membership for filters/facets. Built once for
    # databases indexed before the table existed; maintained incrementally later.
    try:
        empty_pst = conn.execute("SELECT COUNT(*) FROM paste_secret_types").fetchone()[0] == 0
        if empty_pst:
            pairs = []
            for row in conn.execute("SELECT id, secret_types FROM pastes INDEXED BY idx_pastes_secret_types WHERE secret_types != ''"):
                for st in _split_types(row["secret_types"]):
                    pairs.append((row["id"], st))
            if pairs:
                conn.executemany(
                    "INSERT OR IGNORE INTO paste_secret_types (paste_id, type) VALUES (?, ?)",
                    pairs,
                )
            conn.commit()
    except sqlite3.OperationalError:
        pass

    conn.commit()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# ── admin audit ──────────────────────────────────────────────────────────────

_AUDIT_SENSITIVE_PARTS = (
    "password", "passwd", "secret", "token", "api_key", "apikey",
    "authorization", "credential",
)


def _is_sensitive_audit_key(key: str) -> bool:
    lower = str(key or "").lower().replace(" ", "_").replace("-", "_")
    if lower == "key" or lower.endswith("_key") or lower.startswith("key_"):
        return True
    return any(part in lower for part in _AUDIT_SENSITIVE_PARTS)


def _sanitize_audit_value(value):
    if isinstance(value, dict):
        clean = {}
        for key, item in value.items():
            if _is_sensitive_audit_key(key):
                clean[str(key)] = "[redacted]"
            else:
                clean[str(key)] = _sanitize_audit_value(item)
        return clean
    if isinstance(value, (list, tuple)):
        return [_sanitize_audit_value(item) for item in value]
    return value


def _admin_audit_dict(row) -> dict:
    d = dict(row)
    try:
        d["metadata"] = json.loads(d.pop("metadata_json") or "{}")
    except (TypeError, ValueError, json.JSONDecodeError):
        d.pop("metadata_json", None)
        d["metadata"] = {}
    if not isinstance(d.get("metadata"), dict):
        d["metadata"] = {}
    return d


def log_admin_audit_event(
    action: str,
    *,
    actor_user_id: Optional[int] = None,
    actor: str = "",
    target_type: str = "",
    target_id: str = "",
    metadata: Optional[dict] = None,
) -> dict:
    """Record one sanitized admin/security audit event."""
    action_name = str(action or "").strip()
    if not action_name:
        raise ValueError("Audit action is required")
    clean = _sanitize_audit_value(metadata or {})
    if not isinstance(clean, dict):
        clean = {"value": clean}
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO admin_audit_events "
        "(created_at, actor_user_id, actor, action, target_type, target_id, metadata_json) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            _now_iso(),
            int(actor_user_id) if actor_user_id is not None else None,
            str(actor or "system"),
            action_name,
            str(target_type or ""),
            str(target_id or ""),
            json.dumps(clean, separators=(",", ":"), sort_keys=True),
        ),
    )
    conn.commit()
    row = conn.execute(
        "SELECT * FROM admin_audit_events WHERE id = ?", (cur.lastrowid,)
    ).fetchone()
    return _admin_audit_dict(row)


def get_admin_audit_events_page(
    limit: int = 100,
    before_id: Optional[int] = None,
) -> tuple[list[dict], Optional[int]]:
    """Return one page of admin audit events plus the next cursor."""
    conn = get_conn()
    limit = max(1, min(int(limit or 100), 500))
    if before_id is not None:
        rows = conn.execute(
            "SELECT * FROM admin_audit_events WHERE id < ? "
            "ORDER BY id DESC LIMIT ?",
            (int(before_id), limit + 1),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM admin_audit_events ORDER BY id DESC LIMIT ?",
            (limit + 1,),
        ).fetchall()
    has_more = len(rows) > limit
    events = [_admin_audit_dict(row) for row in rows[:limit]]
    next_before_id = int(events[-1]["id"]) if has_more and events else None
    return events, next_before_id


def get_admin_audit_events(
    limit: int = 100,
    before_id: Optional[int] = None,
) -> list[dict]:
    events, _ = get_admin_audit_events_page(limit=limit, before_id=before_id)
    return events


def count_admin_audit_events() -> int:
    return int(get_conn().execute("SELECT COUNT(*) FROM admin_audit_events").fetchone()[0])


def get_admin_audit_info() -> dict:
    """Row count and oldest/newest timestamps for the Admin audit trail."""
    conn = get_conn()
    row = conn.execute(
        "SELECT COUNT(*) AS events, MIN(created_at) AS oldest,"
        " MAX(created_at) AS newest FROM admin_audit_events"
    ).fetchone()
    return {
        "events": int(row["events"] or 0),
        "oldest": row["oldest"],
        "newest": row["newest"],
    }


def prune_admin_audit_events(days: int, batch_size: int = 5000) -> int:
    """Delete Admin audit events older than ``days`` (0 keeps everything)."""
    if not days or days <= 0:
        return 0
    cutoff = (datetime.now(timezone.utc) - timedelta(days=int(days))).isoformat(
        timespec="seconds"
    ).replace("+00:00", "Z")
    conn = get_conn()
    removed_total = 0
    while True:
        cur = conn.execute(
            "DELETE FROM admin_audit_events WHERE id IN ("
            "SELECT id FROM admin_audit_events WHERE created_at < ?"
            " ORDER BY created_at LIMIT ?)",
            (cutoff, int(batch_size)),
        )
        conn.commit()
        removed = cur.rowcount
        removed_total += removed
        if removed < batch_size:
            break
    return removed_total


# ── purge preservation ───────────────────────────────────────────────────────
# Fast purge and the offline purge script delete pastes.db for constant-time
# cleanup. Accounts, triage history and admin audit history are stored in that
# database, so preserve those small tables in a 0600 marker and restore them on
# the next startup. Indexed paste data, metadata and saved searches are purged.

_PURGE_PRESERVE_FORMAT = "blacksignal-purge-preserve-v1"
_PURGE_PRESERVE_TABLES = ("users", "admin_audit_events", "triage_events")


def purge_marker_path() -> str:
    return DB_PATH + ".purge-pending"


def _purge_table_rows(table: str) -> list[dict]:
    conn = get_conn()
    try:
        rows = conn.execute(f'SELECT * FROM "{table}"').fetchall()
    except sqlite3.OperationalError:
        return []
    return [dict(row) for row in rows]


def write_purge_preserve(pending_audit_events: Optional[list[dict]] = None) -> str:
    """Write a protected purge marker containing the preserved tables."""
    if DB_PATH == ":memory:":
        raise RuntimeError("Cannot preserve purge state for an in-memory database")
    tables = {table: _purge_table_rows(table) for table in _PURGE_PRESERVE_TABLES}
    pending = [
        event for event in (pending_audit_events or [])
        if isinstance(event, dict) and str(event.get("action") or "").strip()
    ]
    payload = {
        "format": _PURGE_PRESERVE_FORMAT,
        "created_at": _now_iso(),
        "tables": tables,
        "pending_audit_events": pending,
    }
    marker = purge_marker_path()
    directory = os.path.dirname(os.path.abspath(marker)) or "."
    os.makedirs(directory, exist_ok=True)
    tmp = f"{marker}.tmp.{os.getpid()}"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, separators=(",", ":"))
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, marker)
        try:
            os.chmod(marker, 0o600)
        except OSError:
            pass
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass
    return marker


def restore_purge_preserve() -> dict:
    """Restore preserved tables from a purge marker, then remove the marker."""
    marker = purge_marker_path()
    if not os.path.exists(marker):
        return {"restored": False, "tables": {}, "pending_audit_events": 0}
    try:
        with open(marker, encoding="utf-8") as fh:
            payload = json.load(fh)
    except (OSError, ValueError, json.JSONDecodeError):
        # Legacy plain "pending" marker from an older fast purge. The database
        # files were already removed; there is no preserved state to restore.
        try:
            os.remove(marker)
        except OSError:
            pass
        return {"restored": False, "legacy_marker": True, "tables": {}, "pending_audit_events": 0}

    if not isinstance(payload, dict) or payload.get("format") != _PURGE_PRESERVE_FORMAT:
        try:
            os.remove(marker)
        except OSError:
            pass
        return {"restored": False, "legacy_marker": True, "tables": {}, "pending_audit_events": 0}

    conn = get_conn()
    tables = payload.get("tables") if isinstance(payload.get("tables"), dict) else {}
    restored: dict[str, int] = {}
    for table in _PURGE_PRESERVE_TABLES:
        rows = tables.get(table) or []
        if not isinstance(rows, list) or not rows:
            restored[table] = 0
            continue
        columns = [
            row["name"] for row in conn.execute(
                f'PRAGMA table_info("{table}")'
            ).fetchall()
        ]
        if not columns:
            restored[table] = 0
            continue
        column_sql = ", ".join(f'"{col}"' for col in columns)
        placeholders = ", ".join("?" for _ in columns)
        inserted = 0
        for row in rows:
            if not isinstance(row, dict):
                continue
            values = [row.get(col) for col in columns]
            cur = conn.execute(
                f'INSERT OR IGNORE INTO "{table}" ({column_sql}) VALUES ({placeholders})',
                values,
            )
            if cur.rowcount and cur.rowcount > 0:
                inserted += cur.rowcount
        restored[table] = inserted
    conn.commit()

    pending = payload.get("pending_audit_events") or []
    logged = 0
    for event in pending:
        if not isinstance(event, dict):
            continue
        action = str(event.get("action") or "").strip()
        if not action:
            continue
        metadata = event.get("metadata")
        log_admin_audit_event(
            action,
            actor_user_id=event.get("actor_user_id"),
            actor=str(event.get("actor") or "system"),
            target_type=str(event.get("target_type") or ""),
            target_id=str(event.get("target_id") or ""),
            metadata=metadata if isinstance(metadata, dict) else {},
        )
        logged += 1

    os.remove(marker)
    return {
        "restored": True,
        "tables": restored,
        "pending_audit_events": logged,
    }


# ── user accounts ────────────────────────────────────────────────────────────

VALID_USER_ROLES = ("viewer", "analyst", "admin")
_USER_COLUMNS = (
    "id, username, password_hash, password_salt, password_iterations, "
    "password_algorithm, role, active, session_version, must_change_password, "
    "created_at, updated_at, last_login_at"
)
_USER_PUBLIC_COLUMNS = (
    "id, username, role, active, must_change_password, "
    "created_at, updated_at, last_login_at"
)


def public_user(user: Optional[dict]) -> Optional[dict]:
    """Return the safe, browser-facing user record without password material."""
    if user is None:
        return None
    return {
        "id": int(user["id"]),
        "username": user["username"],
        "role": user["role"],
        "active": bool(user.get("active")),
        "must_change_password": bool(user.get("must_change_password")),
        "created_at": user.get("created_at"),
        "updated_at": user.get("updated_at"),
        "last_login_at": user.get("last_login_at"),
    }


def _user_dict(row) -> Optional[dict]:
    return dict(row) if row is not None else None


def count_users(active_only: bool = False) -> int:
    conn = get_conn()
    where = " WHERE active = 1" if active_only else ""
    return int(conn.execute(f"SELECT COUNT(*) FROM users{where}").fetchone()[0])


def list_users() -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        f"SELECT {_USER_PUBLIC_COLUMNS} FROM users ORDER BY username COLLATE NOCASE"
    ).fetchall()
    return [public_user(dict(row)) for row in rows]


def get_user_by_username(username: str) -> Optional[dict]:
    name = (username or "").strip()
    if not name:
        return None
    row = get_conn().execute(
        f"SELECT {_USER_COLUMNS} FROM users WHERE username = ? COLLATE NOCASE",
        (name,),
    ).fetchone()
    return _user_dict(row)


def get_user_by_id(user_id: int) -> Optional[dict]:
    try:
        uid = int(user_id)
    except (TypeError, ValueError):
        return None
    row = get_conn().execute(
        f"SELECT {_USER_COLUMNS} FROM users WHERE id = ?",
        (uid,),
    ).fetchone()
    return _user_dict(row)


def create_user(
    username: str,
    password_hash: str,
    password_salt: str,
    password_iterations: int,
    password_algorithm: str = "pbkdf2_sha256",
    role: str = "viewer",
    active: bool = True,
    must_change_password: bool = False,
    created_at: Optional[str] = None,
) -> dict:
    name = (username or "").strip()
    if not name:
        raise ValueError("Username is required")
    if role not in VALID_USER_ROLES:
        raise ValueError("Invalid role")
    if not password_hash or not password_salt:
        raise ValueError("Password hash is required")
    now = _now_iso()
    conn = get_conn()
    try:
        cur = conn.execute(
            "INSERT INTO users "
            "(username, password_hash, password_salt, password_iterations, "
            " password_algorithm, role, active, session_version, "
            " must_change_password, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
            (
                name,
                password_hash,
                password_salt,
                int(password_iterations),
                password_algorithm,
                role,
                1 if active else 0,
                1 if must_change_password else 0,
                created_at or now,
                now,
            ),
        )
        conn.commit()
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise ValueError("Username already exists") from exc
    user = get_user_by_id(int(cur.lastrowid))
    assert user is not None
    return user


def update_user_password(
    user_id: int,
    password_hash: str,
    password_salt: str,
    password_iterations: int,
    password_algorithm: str = "pbkdf2_sha256",
    must_change_password: bool = False,
) -> bool:
    conn = get_conn()
    cur = conn.execute(
        "UPDATE users SET password_hash = ?, password_salt = ?, "
        "password_iterations = ?, password_algorithm = ?, "
        "must_change_password = ?, session_version = session_version + 1, "
        "updated_at = ? WHERE id = ?",
        (
            password_hash,
            password_salt,
            int(password_iterations),
            password_algorithm,
            1 if must_change_password else 0,
            _now_iso(),
            int(user_id),
        ),
    )
    conn.commit()
    return cur.rowcount > 0


def invalidate_user_sessions(user_id: int) -> bool:
    """Invalidate every existing session token for a user."""
    conn = get_conn()
    cur = conn.execute(
        "UPDATE users SET session_version = session_version + 1, updated_at = ? "
        "WHERE id = ?",
        (_now_iso(), int(user_id)),
    )
    conn.commit()
    return cur.rowcount > 0


def mark_user_login(user_id: int) -> None:
    conn = get_conn()
    now = _now_iso()
    conn.execute(
        "UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?",
        (now, now, int(user_id)),
    )
    conn.commit()


def update_user_account(
    user_id: int,
    *,
    role: Optional[str] = None,
    active: Optional[bool] = None,
) -> Optional[dict]:
    """Update role/active state and bump session_version when changed.

    The role/active update and last-active-Admin check run in one immediate
    transaction, so concurrent role changes cannot remove every active Admin.
    Raises ValueError when the change would leave no active Admin. Returns
    None when the user does not exist.
    """
    if role is not None and role not in VALID_USER_ROLES:
        raise ValueError("Invalid role")
    conn = get_conn()
    conn.execute("BEGIN IMMEDIATE")
    try:
        row = conn.execute(
            "SELECT id, role, active FROM users WHERE id = ?", (int(user_id),)
        ).fetchone()
        if row is None:
            conn.rollback()
            return None
        new_role = row["role"] if role is None else role
        new_active = int(row["active"]) if active is None else (1 if active else 0)
        changed = new_role != row["role"] or new_active != int(row["active"])
        if changed:
            conn.execute(
                "UPDATE users SET role = ?, active = ?, "
                "session_version = session_version + 1, updated_at = ? WHERE id = ?",
                (new_role, new_active, _now_iso(), int(user_id)),
            )
            active_admins = conn.execute(
                "SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1"
            ).fetchone()[0]
            if int(active_admins) == 0:
                conn.rollback()
                raise ValueError("At least one active Admin is required")
        conn.commit()
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    return get_user_by_id(int(user_id))


# Deterministic triage priority by detected category (0-100). This is separate
# from the LLM-derived report risk rating; it only orders the review queue.
TYPE_PRIORITY = {
    "private_key": 90,
    "email:password": 80,
    "ssn": 80,
    "passport": 75,
    "aws_key": 75,
    "github_token": 75,
    "github_pat": 75,
    "stripe_key": 75,
    "google_api_key": 75,
    "client_secret": 75,
    "slack_token": 75,
    "discord_token": 75,
    "credit_card": 70,
    "credential_assignment": 70,
    "connection_string": 65,
    "wp_config": 65,
    "mysql_connect": 65,
    "jwt_token": 65,
    "auth_header": 60,
    "sql_user_insert": 60,
    "onion_address": 45,
    "name_dob": 40,
    "btc_address": 40,
    "eth_address": 40,
    "personal_email": 35,
    "search_term": 25,
}


def compute_priority(secret_types: str, has_passwords: int = 0) -> int:
    """Score a paste for queue ordering from its detected categories."""
    types = _split_types(secret_types)
    if not types:
        return 0
    score = max(TYPE_PRIORITY.get(t, 30) for t in types)
    strong = sum(1 for t in types if TYPE_PRIORITY.get(t, 0) >= 60)
    score += min(9, max(0, strong - 1) * 3)
    if has_passwords:
        score += 3
    return max(0, min(100, score))


def content_hash(content: str) -> str:
    return hashlib.sha256((content or "").encode("utf-8", "replace")).hexdigest()


# Indicators are short detection values used for investigation pivots. The
# index stores a hash and type only, never the raw value, and caps both the
# value length and the number of unique values per paste.
INDICATOR_MAX_VALUE = 512
INDICATOR_MAX_PER_PASTE = 500
INDICATOR_HASH_LEN = 32


def indicator_hash(value: str) -> str:
    return hashlib.sha256((value or "").strip().encode("utf-8", "replace")).hexdigest()[
        :INDICATOR_HASH_LEN
    ]


def extract_indicators(secrets_detail):
    """Return deduplicated (type, value_hash, first_line) tuples.

    Values longer than INDICATOR_MAX_VALUE are skipped so a pathological
    match cannot bloat the indicator index.
    """
    if not secrets_detail:
        return []
    rows = []
    seen = set()
    for item in secrets_detail:
        if not isinstance(item, dict):
            continue
        typ = str(item.get("type") or "").strip()
        value = item.get("match")
        if not typ or not isinstance(value, str):
            continue
        value = value.strip()
        if not value or len(value) > INDICATOR_MAX_VALUE:
            continue
        value_hash = indicator_hash(value)
        key = (typ, value_hash)
        if key in seen:
            continue
        seen.add(key)
        try:
            line = int(item.get("line") or 0)
        except (TypeError, ValueError):
            line = 0
        rows.append((typ, value_hash, line))
        if len(rows) >= INDICATOR_MAX_PER_PASTE:
            break
    return rows


def _replace_paste_indicators(conn, paste_id, secrets_detail):
    conn.execute("DELETE FROM paste_indicators WHERE paste_id = ?", (paste_id,))
    rows = extract_indicators(secrets_detail)
    if rows:
        conn.executemany(
            "INSERT OR IGNORE INTO paste_indicators "
            "(paste_id, type, value_hash, first_line) VALUES (?, ?, ?, ?)",
            [(paste_id, typ, value_hash, line) for typ, value_hash, line in rows],
        )


# Order indexes for filtered paging. `search_pastes()` pages straight from
# these instead of walking `idx_pastes_first_seen` and reading full rows.
_ORDER_INDEXES = (
    ("idx_pastes_content_type_first", "content_type"),
    ("idx_pastes_source_first", "source"),
)

# Covers id plus the filter columns and first_seen in one index. Query plus
# filter searches can then resolve the FTS or secret-type id list without
# fetching wide paste rows to check a filter or read first_seen.
_FILTER_COVER_INDEX = "idx_pastes_id_filter"

# Covers the incremental reindex mtime lookup. Without it, every scheduled run
# scans the wide paste rows just to build the file mtime map.
_MODIFIED_INDEX = "idx_pastes_modified_id"

# FTS membership test through the rowid stored in paste_meta. This lets the
# priority, duplicate and grouped data plans stop after a page is full instead
# of materialising the complete FTS match list. The caller must check
# _fts_rowid_ready first.
_FTS_EXISTS_CONDITION = (
    "EXISTS (SELECT 1 FROM pastes_fts f "
    "WHERE f.rowid = m.fts_rowid AND f.pastes_fts MATCH ?)"
)


def _fts_exists_filter(query, source, content_type, has_secrets, secret_types,
                       date_from, date_to, triage_status, stale, indicators):
    """Build filters with FTS membership checked through paste_meta.fts_rowid."""
    conditions, params = build_filter_conditions(
        None, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale, indicators=indicators,
    )
    conditions.append(_FTS_EXISTS_CONDITION)
    params.append(query)
    return (" AND ".join(conditions) if conditions else "1=1"), params


def ensure_order_indexes(progress=None) -> list[str]:
    """Create the order indexes used by content-type/source paging and the
    covering filter index.

    On a populated table the build scans the whole `pastes` table once, so it
    must not block startup and should not overlap an index pass. The background
    thread in `main.py` calls it after the initial index run. On an empty table
    it is instant, so startup can call it before the first index pass and let
    the indexer maintain the indexes instead of building them afterwards.

    ``progress(current, total, name)`` is called before and after each index,
    with ``current`` as the 1-based index being built. Every later call is a
    no-op.

    Returns the names of the indexes it created.
    """
    conn = get_conn()
    indexes = [
        (
            name,
            f"CREATE INDEX IF NOT EXISTS {name} "
            f"ON pastes({column}, first_seen DESC)",
        )
        for name, column in _ORDER_INDEXES
    ]
    indexes.append((
        _FILTER_COVER_INDEX,
        f"CREATE INDEX IF NOT EXISTS {_FILTER_COVER_INDEX} "
        "ON pastes(id, source, content_type, triage_status, "
        "has_secrets, first_seen DESC)",
    ))
    indexes.append((
        _MODIFIED_INDEX,
        f"CREATE INDEX IF NOT EXISTS {_MODIFIED_INDEX} "
        "ON pastes(modified_at, id)",
    ))

    missing = [
        (name, sql) for name, sql in indexes if not _has_index(conn, name)
    ]
    total = len(missing)
    created: list[str] = []
    for number, (name, sql) in enumerate(missing, start=1):
        if progress:
            progress(number, total, name)
        conn.execute(sql)
        conn.commit()
        created.append(name)
        if progress:
            progress(number, total, name)
    return created


def upsert_paste(paste_id, filename, source, content, content_type, size,
                 has_passwords, has_secrets, secrets_detail, modified_at, fully_scanned=0, commit=True):
    conn = get_conn()

    secret_types = ''
    if secrets_detail:
        types = sorted(set(s['type'] for s in secrets_detail))
        secret_types = ','.join(types)

    # The precomputed per-type counts need the previous row to apply a delta.
    old_row = conn.execute(
        """SELECT secret_types, triage_status, triage_note, triage_reviewer,
                  triage_updated_at, triage_auto, triage_source
           FROM pastes WHERE id = ?""",
        (paste_id,),
    ).fetchone()
    old_types = _split_types(old_row["secret_types"]) if old_row else set()
    new_types = _split_types(secret_types)
    old_meta = conn.execute(
        "SELECT content_hash, triage_stale FROM paste_meta WHERE paste_id = ?", (paste_id,)
    ).fetchone()

    new_hash = content_hash(content)
    old_hash = old_meta["content_hash"] if old_meta else None
    was_triaged = bool(old_row) and old_row["triage_status"] != "new"

    # Stale = the paste was reviewed and its content changed afterwards.
    stale = 1 if (was_triaged and old_hash and old_hash != new_hash) else (
        old_meta["triage_stale"] if (was_triaged and old_meta) else 0
    )

    conn.execute("""
        INSERT INTO pastes (id, filename, source, content, content_type, size,
                            has_passwords, has_secrets, secrets_detail, secret_types, snippet, modified_at, fully_scanned)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            content=excluded.content,
            content_type=excluded.content_type,
            size=excluded.size,
            has_passwords=excluded.has_passwords,
            has_secrets=excluded.has_secrets,
            secrets_detail=excluded.secrets_detail,
            secret_types=excluded.secret_types,
            snippet=excluded.snippet,
            modified_at=excluded.modified_at,
            fully_scanned=excluded.fully_scanned
    """, (paste_id, filename, source, content, content_type, size,
          has_passwords, has_secrets, json.dumps(secrets_detail) if secrets_detail else None,
          secret_types, content[:200], modified_at, fully_scanned))

    conn.execute("""
        INSERT INTO paste_meta (paste_id, content_hash, priority, triage_stale, first_seen)
        VALUES (?, ?, ?, ?, COALESCE((SELECT first_seen FROM pastes WHERE id = ?), ''))
        ON CONFLICT(paste_id) DO UPDATE SET
            content_hash=excluded.content_hash,
            priority=excluded.priority,
            triage_stale=excluded.triage_stale
    """, (paste_id, new_hash, compute_priority(secret_types, has_passwords), stale,
          paste_id))

    # A suggestion only applies to the content it was generated from.
    conn.execute(
        "DELETE FROM triage_suggestions WHERE paste_id = ? AND content_hash != ?",
        (paste_id, new_hash),
    )

    if old_hash != new_hash:
        if old_hash:
            _adjust_group_count(conn, old_hash, -1)
        _adjust_group_count(conn, new_hash, +1)

    # Content changes always replace indicators. Type changes also replace them
    # so a detector update cannot leave stale pivot rows for unchanged content.
    if old_hash != new_hash or old_types != new_types:
        _replace_paste_indicators(conn, paste_id, secrets_detail)

    if old_types != new_types:
        _adjust_type_counts(conn, old_types - new_types, -1)
        _adjust_type_counts(conn, new_types - old_types, +1)
        removed = old_types - new_types
        added = new_types - old_types
        if removed:
            conn.executemany(
                "DELETE FROM paste_secret_types WHERE paste_id = ? AND type = ?",
                [(paste_id, t) for t in removed],
            )
        if added:
            conn.executemany(
                "INSERT OR IGNORE INTO paste_secret_types (paste_id, type) VALUES (?, ?)",
                [(paste_id, t) for t in added],
            )

    fts_content = content[:50000]
    if old_row is None and old_meta is None:
        # Both the paste and its metadata are new, so no FTS row can exist:
        # they are written in the same transaction and purged together.
        # Skipping the existence check avoids a full scan of the FTS content
        # table on every new file, which used to grow with the index size.
        fts_cursor = conn.execute(
            "INSERT INTO pastes_fts (id, filename, source, content_type, content) "
            "VALUES (?, ?, ?, ?, ?)",
            (paste_id, filename, source, content_type, fts_content),
        )
        fts_rowid = fts_cursor.lastrowid
    else:
        existing = conn.execute(
            "SELECT rowid FROM pastes_fts WHERE id = ?", (paste_id,)
        ).fetchone()
        if existing:
            conn.execute("UPDATE pastes_fts SET filename=?, source=?, content_type=?, content=? WHERE id=?",
                         (filename, source, content_type, fts_content, paste_id))
            # FTS5 updates keep the rowid, so the mapping stays valid.
            fts_rowid = existing["rowid"]
        else:
            fts_cursor = conn.execute("INSERT INTO pastes_fts (id, filename, source, content_type, content) VALUES (?, ?, ?, ?, ?)",
                         (paste_id, filename, source, content_type, fts_content))
            fts_rowid = fts_cursor.lastrowid

    # Keep the rowid beside the metadata so broad searches can test FTS
    # membership while walking first_seen order.
    conn.execute(
        "UPDATE paste_meta SET fts_rowid = ? WHERE paste_id = ?",
        (fts_rowid, paste_id),
    )

    # Auto-copy the most recent triage decision from an identical paste. Only
    # applies while this row is still `new`; never overwrites a decision.
    current_status = old_row["triage_status"] if old_row else "new"
    if current_status == "new":
        src = conn.execute("""
            SELECT p.id, p.triage_status, p.triage_note, p.triage_reviewer
            FROM paste_meta m JOIN pastes p ON p.id = m.paste_id
            WHERE m.content_hash = ? AND m.paste_id != ? AND p.triage_status != 'new'
            ORDER BY COALESCE(p.triage_updated_at, '') DESC
            LIMIT 1
        """, (new_hash, paste_id)).fetchone()
        if src:
            updated_at = _now_iso()
            old = _triage_snapshot(old_row)
            conn.execute("""
                UPDATE pastes SET triage_status = ?, triage_note = ?, triage_reviewer = ?,
                    triage_updated_at = ?, triage_auto = 1, triage_source = ?
                WHERE id = ?
            """, (src["triage_status"], src["triage_note"], src["triage_reviewer"],
                  updated_at, src["id"], paste_id))
            conn.execute("UPDATE paste_meta SET triage_stale = 0 WHERE paste_id = ?", (paste_id,))
            conn.execute("DELETE FROM triage_suggestions WHERE paste_id = ?", (paste_id,))
            _insert_triage_event(
                conn, paste_id=paste_id, paste_source=source,
                paste_filename=filename, content_hash=new_hash,
                batch_id="", source="auto_identical", old=old,
                new={
                    "triage_status": src["triage_status"],
                    "triage_note": src["triage_note"],
                    "triage_reviewer": src["triage_reviewer"],
                    "triage_updated_at": updated_at,
                    "triage_auto": 1, "triage_source": src["id"],
                },
                actor="system",
            )

    if commit:
        conn.commit()


def delete_paste(paste_id, commit=True):
    conn = get_conn()
    row = conn.execute(
        "SELECT secret_types FROM pastes WHERE id = ?", (paste_id,)
    ).fetchone()
    meta = conn.execute(
        "SELECT content_hash FROM paste_meta WHERE paste_id = ?", (paste_id,)
    ).fetchone()
    conn.execute("DELETE FROM pastes WHERE id = ?", (paste_id,))
    conn.execute("DELETE FROM pastes_fts WHERE id = ?", (paste_id,))
    conn.execute("DELETE FROM paste_meta WHERE paste_id = ?", (paste_id,))
    conn.execute("DELETE FROM triage_suggestions WHERE paste_id = ?", (paste_id,))
    conn.execute("DELETE FROM paste_secret_types WHERE paste_id = ?", (paste_id,))
    conn.execute("DELETE FROM paste_indicators WHERE paste_id = ?", (paste_id,))
    if row:
        _adjust_type_counts(conn, _split_types(row["secret_types"]), -1)
    if meta:
        _adjust_group_count(conn, meta["content_hash"], -1)
    if commit:
        conn.commit()


def search_pastes_grouped(group_by, query=None, source=None, content_type=None,
                          has_secrets=None, secret_types=None, per_group=5,
                          date_from=None, date_to=None, triage_status=None,
                          stale=None, indicators=None):
    """Search pastes grouped by a column (source or content_type).
    Returns top 10 groups, each with up to `per_group` results."""
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale, indicators=indicators,
    )
    where = " AND ".join(conditions) if conditions else "1=1"

    # Validate group_by column
    valid_columns = {"source": "p.source", "content_type": "p.content_type"}
    col_expr = valid_columns.get(group_by)
    if not col_expr:
        return None  # fallback to flat search

    # Get top 10 groups by count. The window sum carries the full filtered
    # total so callers can show a match count without a second scan.
    #
    # With a search query, walk the covering filter index so grouping by
    # source or content type does not read the wide paste rows for every FTS
    # match. The index contains both grouping columns and every scalar filter.
    group_from = "pastes p"
    if query and _has_index(conn, _FILTER_COVER_INDEX):
        group_from = f"pastes p INDEXED BY {_FILTER_COVER_INDEX}"
    group_sql = f"""
        SELECT key, cnt, SUM(cnt) OVER () AS matched_total
        FROM (
            SELECT {col_expr} AS key, COUNT(*) AS cnt
            FROM {group_from}
            WHERE {where}
            GROUP BY key
        )
        ORDER BY cnt DESC
        LIMIT 10
    """
    groups = _execute(conn, group_sql, params).fetchall()

    total = sum(g["cnt"] for g in groups)
    matched_total = int(groups[0]["matched_total"]) if groups else 0
    result_groups = []

    # The group count already needed one FTS pass. The per-group data query
    # must not repeat it for broad matches, so use the stored FTS rowid while
    # walking the source/content-type order. Rare queries keep the FTS list.
    data_where = where
    data_params = params
    if query and matched_total and _fts_rowid_ready:
        paste_count = conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]
        meta_count = conn.execute("SELECT COUNT(*) FROM paste_meta").fetchone()[0]
        if (
            paste_count > 0
            and meta_count == paste_count
            and matched_total * 100 >= paste_count
        ):
            data_where, data_params = _fts_exists_filter(
                query, source, content_type, has_secrets, secret_types,
                date_from, date_to, triage_status, stale, indicators,
            )

    data_sql = f"""
        SELECT p.id, p.filename, p.source, p.content_type, p.size,
               p.has_passwords, p.has_secrets, p.secret_types,
               p.first_seen, p.modified_at,
               p.triage_status, p.triage_note, p.triage_reviewer, p.triage_updated_at,
               p.triage_auto,
               s.suggestion AS triage_suggestion,
               s.confidence AS triage_suggestion_confidence,
               COALESCE((SELECT g.count - 1 FROM content_groups g
                   WHERE g.content_hash = m.content_hash), 0) AS duplicate_count,
               CASE WHEN p.snippet = '' THEN substr(p.content, 1, 200) ELSE p.snippet END as snippet
        FROM pastes p
        LEFT JOIN paste_meta m ON m.paste_id = p.id
        LEFT JOIN triage_suggestions s ON s.paste_id = p.id AND s.content_hash = m.content_hash
        WHERE {data_where} AND {col_expr} = ?
        ORDER BY p.first_seen DESC
        LIMIT ?
    """

    for g in groups:
        key = g["key"]
        rows = _execute(conn, data_sql, data_params + [key, per_group]).fetchall()
        items = []
        for row in rows:
            d = dict(row)
            st = d.get("secret_types") or ""
            d["secret_types"] = [x for x in st.split(",") if x] if st else []
            items.append(d)
        result_groups.append({
            "key": key,
            "total": g["cnt"],
            "results": items,
        })

    if query:
        _attach_search_snippets(
            conn,
            [item for group in result_groups for item in group["results"]],
            query,
        )

    return {
        "total": total,
        "matched_total": matched_total,
        "group_by": group_by,
        "groups": result_groups,
    }


_SEARCH_SNIPPET_TOKENS = 16


def _attach_search_snippets(conn, rows, query):
    """Replace page snippets with FTS5 context around the actual match.

    Uses the FTS rowid mapping for the returned page only. Surface terms come
    from FTS5 snippet markers so stemming, accents and phrases match exactly.
    Results without a content match keep their normal snippet.
    """
    if not query or not rows:
        return rows
    ids = [row["id"] for row in rows]
    placeholders = ",".join("?" for _ in ids)
    try:
        meta_rows = conn.execute(
            f"SELECT paste_id, fts_rowid FROM paste_meta "
            f"WHERE paste_id IN ({placeholders})",
            ids,
        ).fetchall()
    except sqlite3.OperationalError:
        return rows
    rowids = {
        r["paste_id"]: r["fts_rowid"]
        for r in meta_rows if r["fts_rowid"]
    }
    if not rowids:
        return rows

    token = uuid.uuid4().hex
    start = f"\x01S{token}\x02"
    end = f"\x02E{token}\x01"
    for row in rows:
        rowid = rowids.get(row["id"])
        if not rowid:
            continue
        try:
            snip = _execute(
                conn,
                "SELECT snippet(pastes_fts, 4, ?, ?, ' … ', ?) "
                "FROM pastes_fts WHERE rowid = ? AND pastes_fts MATCH ?",
                (start, end, _SEARCH_SNIPPET_TOKENS, rowid, query),
            ).fetchone()
        except QueryError:
            return rows
        if not snip or not snip[0] or start not in snip[0]:
            continue
        raw = snip[0]
        terms: list[str] = []
        seen: set[str] = set()
        parts: list[str] = []
        pos = 0
        while True:
            begin = raw.find(start, pos)
            if begin < 0:
                parts.append(raw[pos:])
                break
            finish = raw.find(end, begin + len(start))
            if finish < 0:
                parts.append(raw[pos:])
                break
            parts.append(raw[pos:begin])
            matched = raw[begin + len(start):finish]
            parts.append(matched)
            for segment in matched.replace("\r", "\n").split("\n"):
                term = " ".join(segment.split())
                if not term:
                    continue
                key = term.casefold()
                if key not in seen:
                    seen.add(key)
                    terms.append(term)
            pos = finish + len(end)
        if not terms:
            continue
        row["snippet"] = " ".join("".join(parts).split())
        row["snippet_terms"] = sorted(terms, key=len, reverse=True)
    return rows


def _fetch_page_rows(conn, ids, select_columns):
    """Fetch full rows for a page of ids, preserving the given order."""
    if not ids:
        return []
    placeholders = ",".join("?" for _ in ids)
    data_sql = f"""
        {select_columns}
        FROM pastes p
        LEFT JOIN paste_meta m ON m.paste_id = p.id
        LEFT JOIN triage_suggestions s ON s.paste_id = p.id AND s.content_hash = m.content_hash
        WHERE p.id IN ({placeholders})
    """
    fetched = _execute(conn, data_sql, ids).fetchall()
    by_id = {row["id"]: row for row in fetched}
    return [by_id[i] for i in ids if i in by_id]


def search_pastes(query=None, source=None, content_type=None,
                  has_secrets=None, secret_types=None,
                  page=1, per_page=50, date_from=None, date_to=None,
                  triage_status=None, stale=None, sort=None, indicators=None):
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale, indicators=indicators,
    )
    where = " AND ".join(conditions) if conditions else "1=1"
    offset = (page - 1) * per_page

    # A search that is only an FTS match has a much cheaper count: FTS5 can
    # count the doclist without materialising every id and joining it back to
    # the wide pastes table. That matters for broad terms, where the plain
    # `COUNT(*) ... WHERE id IN (...)` walks every match.
    query_only = bool(query) and len(conditions) == 1
    # Query or secret-type filters supply an id list. When another filter is
    # also active, the covering filter index resolves that id, the filter
    # columns and first_seen without reading the wide paste rows.
    cover_filter = (
        _has_index(conn, _FILTER_COVER_INDEX)
        and bool(conditions)
        and not query_only
        and bool(query or secret_types or indicators)
    )
    indicator_only_single = (
        bool(indicators) and len(indicators) == 1
        and len(conditions) == len(indicators)
    )

    meta_order_ready = False
    paste_count = 0
    if query_only or secret_types or indicators:
        paste_count = conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]
        meta_count = conn.execute("SELECT COUNT(*) FROM paste_meta").fetchone()[0]
        meta_order_ready = (
            _meta_order_ready
            and paste_count > 0
            and meta_count == paste_count
        )

    # A search term plus a secret-type filter is common. Drive both the count
    # and the page from the secret-type index, then check FTS membership by
    # the stored rowid. This avoids materialising the full FTS match list for
    # broad terms and avoids reading wide paste rows.
    secret_query_order = (
        bool(query) and bool(secret_types)
        and not indicators
        and source is None
        and content_type is None
        and has_secrets is None
        and not triage_status
        and not stale
        and not date_from
        and not date_to
        and _fts_rowid_ready
        and meta_order_ready
    )
    indicator_query_order = (
        bool(query) and len(indicators or []) == 1
        and not secret_types
        and source is None
        and content_type is None
        and has_secrets is None
        and not triage_status
        and not stale
        and not date_from
        and not date_to
        and _fts_rowid_ready
        and meta_order_ready
        and _has_index(conn, "idx_meta_first_seen_fts")
    )
    secret_placeholders = ",".join("?" for _ in secret_types) if secret_types else ""

    if query_only:
        count_sql = "SELECT COUNT(*) FROM pastes_fts WHERE pastes_fts MATCH ?"
    elif secret_query_order:
        count_sql = f"""
            SELECT COUNT(DISTINCT pst.paste_id)
            FROM paste_secret_types pst
            JOIN paste_meta m ON m.paste_id = pst.paste_id
            WHERE EXISTS (
                SELECT 1 FROM pastes_fts f
                WHERE f.rowid = m.fts_rowid
                  AND f.pastes_fts MATCH ?
            )
              AND pst.type IN ({secret_placeholders})
        """
    elif indicator_query_order:
        count_sql = """
            SELECT COUNT(*)
            FROM paste_indicators i
            JOIN paste_meta m ON m.paste_id = i.paste_id
            WHERE EXISTS (
                SELECT 1 FROM pastes_fts f
                WHERE f.rowid = m.fts_rowid
                  AND f.pastes_fts MATCH ?
            )
              AND i.type = ?
              AND i.value_hash = ?
        """
    elif indicator_only_single:
        count_sql = (
            "SELECT COUNT(*) FROM paste_indicators "
            "WHERE type = ? AND value_hash = ?"
        )
    elif cover_filter:
        count_sql = (
            f"SELECT COUNT(*) FROM pastes p INDEXED BY {_FILTER_COVER_INDEX} "
            f"WHERE {where}"
        )
    else:
        count_sql = f"SELECT COUNT(*) FROM pastes p WHERE {where}"
    total = _execute(conn, count_sql, params).fetchone()[0]

    indicator_common = (
        indicator_only_single
        and total > 0
        and paste_count > 0
        and total * 10 >= paste_count
        and _has_index(conn, "idx_meta_first_seen")
    )
    indicator_query_walk = False
    indicator_query_direct = False
    if indicator_query_order:
        indicator_type, indicator_value = indicators[0]
        indicator_match_count = conn.execute(
            "SELECT COUNT(*) FROM paste_indicators "
            "WHERE type = ? AND value_hash = ?",
            (indicator_type, indicator_hash(indicator_value)),
        ).fetchone()[0]
        walk_candidates = (
            (offset + per_page) * paste_count / total if total else 0
        )
        indicator_query_walk = (
            total > 0 and paste_count > 0
            and walk_candidates < indicator_match_count
        )
        indicator_query_direct = not indicator_query_walk

    select_columns = """
        SELECT p.id, p.filename, p.source, p.content_type, p.size,
               p.has_passwords, p.has_secrets, p.secret_types,
               p.first_seen, p.modified_at,
               p.triage_status, p.triage_note, p.triage_reviewer, p.triage_updated_at,
               p.triage_auto,
               s.suggestion AS triage_suggestion,
               s.confidence AS triage_suggestion_confidence,
               COALESCE((SELECT g.count - 1 FROM content_groups g
                   WHERE g.content_hash = m.content_hash), 0) AS duplicate_count,
               CASE WHEN p.snippet = '' THEN substr(p.content, 1, 200) ELSE p.snippet END as snippet
    """

    if sort == "duplicates":
        # Page the ids from the precomputed group sizes first. This keeps the
        # expensive row fetch and duplicate counts limited to one page.
        #
        # With no filters, force the count index so SQLite walks groups in
        # duplicate order without sorting.
        #
        # With a broad filter, walk the same count index and use CROSS JOIN to
        # keep SQLite from reordering the join. A plain join can start from the
        # filtered pastes and then sort every match, which is slower than
        # filling one page from the largest groups. The explicit join order
        # yields the same group-first plan that makes the unfiltered sort fast.
        #
        # The filter is treated as broad when it matches at least a twentieth
        # of the content groups. Narrow filters stay on the planner's path.
        # Walking groups for a few matching pastes would scan most of
        # content_groups, while sorting a small filtered set is cheap.
        use_group_first = False
        if conditions:
            group_count = _execute(
                conn, "SELECT COUNT(*) FROM content_groups", []
            ).fetchone()[0]
            use_group_first = (
                total > 0 and group_count > 0 and total * 20 >= group_count
            )

        id_params = params
        if not conditions:
            id_sql = f"""
                SELECT p.id
                FROM content_groups g INDEXED BY idx_groups_count
                JOIN paste_meta m ON m.content_hash = g.content_hash
                JOIN pastes p ON p.id = m.paste_id
                WHERE {where}
                ORDER BY g.count DESC
                LIMIT ? OFFSET ?
            """
        elif use_group_first and query and _fts_rowid_ready:
            where_exists, id_params = _fts_exists_filter(
                query, source, content_type, has_secrets, secret_types,
                date_from, date_to, triage_status, stale, indicators,
            )
            id_sql = f"""
                SELECT p.id
                FROM content_groups g INDEXED BY idx_groups_count
                CROSS JOIN paste_meta m
                CROSS JOIN pastes p
                WHERE m.content_hash = g.content_hash
                  AND p.id = m.paste_id
                  AND {where_exists}
                ORDER BY g.count DESC
                LIMIT ? OFFSET ?
            """
        elif use_group_first:
            id_sql = f"""
                SELECT p.id
                FROM content_groups g INDEXED BY idx_groups_count
                CROSS JOIN paste_meta m
                CROSS JOIN pastes p
                WHERE m.content_hash = g.content_hash
                  AND p.id = m.paste_id
                  AND {where}
                ORDER BY g.count DESC
                LIMIT ? OFFSET ?
            """
        else:
            id_sql = f"""
                SELECT p.id
                FROM content_groups g
                JOIN paste_meta m ON m.content_hash = g.content_hash
                JOIN pastes p ON p.id = m.paste_id
                WHERE {where}
                ORDER BY g.count DESC
                LIMIT ? OFFSET ?
            """
        ids = [r["id"] for r in _execute(conn, id_sql, id_params + [per_page, offset]).fetchall()]
        rows = _fetch_page_rows(conn, ids, select_columns)
    else:
        # Fetch only the page ids first; sorting the full result via the narrow
        # id query is much cheaper than sorting complete rows with snippets and
        # duplicate counts, and the row payload is fetched for one page only.
        id_params = params
        if sort == "priority":
            # Page the priority queue from paste_meta so the covering
            # idx_meta_priority_first index supplies the order. This avoids
            # scanning the content-heavy pastes table just to read first_seen.
            # The shortcut is only safe when every paste has metadata, and only
            # worthwhile when the filters are broad enough that walking the
            # queue reaches a page of matches quickly. Narrow filters stay on
            # the filter-first path, where few rows need sorting.
            meta_count = conn.execute("SELECT COUNT(*) FROM paste_meta").fetchone()[0]
            paste_count = conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]
            meta_complete = meta_count > 0 and meta_count == paste_count
            broad = not conditions or total * 5 >= meta_count
            meta_index_ready = _has_index(conn, "idx_meta_priority_first")
            meta_order_ready = _meta_order_ready
            id_params = params
            if meta_complete and broad and meta_index_ready and meta_order_ready:
                if conditions and query and _fts_rowid_ready:
                    where_exists, id_params = _fts_exists_filter(
                        query, source, content_type, has_secrets, secret_types,
                        date_from, date_to, triage_status, stale, indicators,
                    )
                    id_sql = f"""
                        SELECT m.paste_id AS id
                        FROM paste_meta m INDEXED BY idx_meta_priority_first
                        JOIN pastes p ON p.id = m.paste_id
                        WHERE {where_exists}
                        ORDER BY m.priority DESC, m.first_seen DESC, m.paste_id
                        LIMIT ? OFFSET ?
                    """
                elif conditions:
                    id_sql = f"""
                        SELECT m.paste_id AS id
                        FROM paste_meta m INDEXED BY idx_meta_priority_first
                        JOIN pastes p ON p.id = m.paste_id
                        WHERE {where}
                        ORDER BY m.priority DESC, m.first_seen DESC, m.paste_id
                        LIMIT ? OFFSET ?
                    """
                else:
                    id_sql = """
                        SELECT paste_id AS id
                        FROM paste_meta INDEXED BY idx_meta_priority_first
                        ORDER BY priority DESC, first_seen DESC, paste_id
                        LIMIT ? OFFSET ?
                    """
            else:
                if meta_complete and meta_index_ready and meta_order_ready:
                    # Narrow filters are cheaper to apply first, but the sort
                    # still uses the metadata copy of first_seen so the large
                    # paste rows are never read just to order the result.
                    id_sql = f"""
                        SELECT p.id
                        FROM pastes p JOIN paste_meta m ON m.paste_id = p.id
                        WHERE {where}
                        ORDER BY m.priority DESC, m.first_seen DESC, p.id
                        LIMIT ? OFFSET ?
                    """
                else:
                    id_sql = f"""
                        SELECT p.id
                        FROM pastes p LEFT JOIN paste_meta m ON m.paste_id = p.id
                        WHERE {where}
                        ORDER BY m.priority DESC, p.first_seen DESC, p.id
                        LIMIT ? OFFSET ?
                    """
        else:
            # A very broad FTS term matches most of the table. Materialising
            # every matching id just to sort by first_seen costs hundreds of
            # milliseconds on a large database. Walk the metadata first_seen
            # index instead and test each row's stored FTS rowid, stopping as
            # soon as the page is full. `fts_rowid` is maintained on every FTS
            # write and backfilled once at startup.
            #
            # Keep the FTS-driven plan for narrow terms and deeper pages: the
            # walk then has to test many non-matching rows. For those, order
            # the page from paste_meta's first_seen copy instead. paste_meta is
            # a narrow table that stays cacheable even when the paste rows are
            # gigabytes, so this avoids thousands of random reads into
            # `pastes` just to read first_seen.
            walk_query = False
            query_meta_order = False
            query_meta_indexed = False
            secret_type_order = False
            if query_only:
                walk_query = (
                    total > 0 and paste_count > 0
                    and total * 30 >= paste_count
                    and (offset + per_page) * 10 <= total
                    and _fts_rowid_ready
                    and meta_order_ready
                    and _has_index(conn, "idx_meta_first_seen_fts")
                )
                query_meta_order = meta_order_ready and not walk_query
                # Walking the covering index is much faster than sorting a
                # large match set, but it scans the index until the page is
                # full. For very rare terms the FTS-driven sort is cheaper,
                # so keep that path below roughly 1% of the table.
                query_meta_indexed = (
                    query_meta_order
                    and total > 0
                    and paste_count > 0
                    and total * 100 >= paste_count
                    and _fts_rowid_ready
                    and _has_index(conn, "idx_meta_first_seen_fts")
                )
            elif secret_types and not query:
                # A frequent secret type can match thousands of pastes. Use the
                # narrow metadata order and test the secret-type index while
                # walking, instead of reading wide paste rows just to sort.
                secret_type_order = (
                    total > 0
                    and meta_order_ready
                    and total * 100 >= paste_count
                    and source is None
                    and content_type is None
                    and has_secrets is None
                    and not triage_status
                    and not stale
                    and not date_from
                    and not date_to
                )

            # The dedicated source/content-type order indexes are optional and
            # are not built at startup. When they are missing (fresh install or
            # after a purge), walk the existing first_seen index for broad
            # filters instead of sorting the whole filtered set. Narrow filters
            # keep the filter-first plan.
            use_first_seen = False
            if source or content_type:
                source_idx = _has_index(conn, "idx_pastes_source_first")
                type_idx = _has_index(conn, "idx_pastes_content_type_first")
                if source and content_type:
                    order_index_ready = source_idx and type_idx
                elif source:
                    order_index_ready = source_idx
                else:
                    order_index_ready = type_idx
                if not order_index_ready:
                    paste_count = conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]
                    use_first_seen = (
                        total > 0 and paste_count > 0
                        and total * 100 >= paste_count
                    )
            if walk_query:
                id_sql = """
                    SELECT m.paste_id AS id
                    FROM paste_meta m INDEXED BY idx_meta_first_seen_fts
                    WHERE EXISTS (
                        SELECT 1 FROM pastes_fts f
                        WHERE f.rowid = m.fts_rowid
                          AND f.pastes_fts MATCH ?
                    )
                    ORDER BY m.first_seen DESC, m.fts_rowid
                    LIMIT ? OFFSET ?
                """
            elif query_meta_order:
                # paste_meta already has one row per paste (meta_order_ready
                # checks the counts), so this never needs to touch the wide
                # pastes table for ordering or existence. fts_rowid is the
                # tiebreaker so this plan and the index walk above return
                # identical order for equal first_seen values.
                if query_meta_indexed:
                    # Walk the covering index in first_seen order instead of
                    # sorting every FTS match. The IN list is still one FTS
                    # scan, but the index can stop after offset + limit rows.
                    id_sql = """
                        SELECT m.paste_id AS id
                        FROM paste_meta m INDEXED BY idx_meta_first_seen_fts
                        WHERE m.paste_id IN (
                            SELECT id FROM pastes_fts WHERE pastes_fts MATCH ?
                        )
                        ORDER BY m.first_seen DESC, m.fts_rowid
                        LIMIT ? OFFSET ?
                    """
                else:
                    # No usable fts_rowid mapping, so there is no walk plan to
                    # stay consistent with. Keep the original index order.
                    id_sql = """
                        SELECT m.paste_id AS id
                        FROM paste_meta m
                        WHERE m.paste_id IN (
                            SELECT id FROM pastes_fts WHERE pastes_fts MATCH ?
                        )
                        ORDER BY m.first_seen DESC
                        LIMIT ? OFFSET ?
                    """
            elif secret_query_order:
                id_sql = f"""
                    SELECT m.paste_id AS id
                    FROM paste_secret_types pst
                    JOIN paste_meta m ON m.paste_id = pst.paste_id
                    WHERE EXISTS (
                        SELECT 1 FROM pastes_fts f
                        WHERE f.rowid = m.fts_rowid
                          AND f.pastes_fts MATCH ?
                    )
                      AND pst.type IN ({secret_placeholders})
                    GROUP BY m.paste_id
                    ORDER BY m.first_seen DESC
                    LIMIT ? OFFSET ?
                """
            elif secret_type_order:
                id_sql = f"""
                    SELECT m.paste_id AS id
                    FROM paste_meta m INDEXED BY idx_meta_first_seen
                    CROSS JOIN pastes p
                    WHERE p.id = m.paste_id AND {where}
                    ORDER BY m.first_seen DESC
                    LIMIT ? OFFSET ?
                """
            elif indicator_query_walk:
                id_sql = """
                    SELECT m.paste_id AS id
                    FROM paste_meta m INDEXED BY idx_meta_first_seen_fts
                    WHERE EXISTS (
                        SELECT 1 FROM pastes_fts f
                        WHERE f.rowid = m.fts_rowid
                          AND f.pastes_fts MATCH ?
                    )
                      AND EXISTS (
                        SELECT 1 FROM paste_indicators i
                        WHERE i.paste_id = m.paste_id
                          AND i.type = ?
                          AND i.value_hash = ?
                    )
                    ORDER BY m.first_seen DESC, m.fts_rowid
                    LIMIT ? OFFSET ?
                """
            elif indicator_query_direct:
                id_sql = """
                    SELECT m.paste_id AS id
                    FROM paste_indicators i INDEXED BY idx_indicator_value
                    JOIN paste_meta m ON m.paste_id = i.paste_id
                    WHERE EXISTS (
                        SELECT 1 FROM pastes_fts f
                        WHERE f.rowid = m.fts_rowid
                          AND f.pastes_fts MATCH ?
                    )
                      AND i.type = ?
                      AND i.value_hash = ?
                    ORDER BY m.first_seen DESC, m.fts_rowid
                    LIMIT ? OFFSET ?
                """
            elif indicator_common:
                id_sql = """
                    SELECT m.paste_id AS id
                    FROM paste_meta m INDEXED BY idx_meta_first_seen
                    WHERE EXISTS (
                        SELECT 1 FROM paste_indicators i
                        WHERE i.paste_id = m.paste_id
                          AND i.type = ?
                          AND i.value_hash = ?
                    )
                    ORDER BY m.first_seen DESC
                    LIMIT ? OFFSET ?
                """
            elif indicator_only_single:
                id_sql = """
                    SELECT i.paste_id AS id
                    FROM paste_indicators i INDEXED BY idx_indicator_value
                    JOIN paste_meta m ON m.paste_id = i.paste_id
                    WHERE i.type = ? AND i.value_hash = ?
                    ORDER BY m.first_seen DESC
                    LIMIT ? OFFSET ?
                """
            elif cover_filter:
                id_sql = f"""
                    SELECT p.id
                    FROM pastes p INDEXED BY {_FILTER_COVER_INDEX}
                    WHERE {where}
                    ORDER BY p.first_seen DESC
                    LIMIT ? OFFSET ?
                """
            elif use_first_seen:
                id_sql = f"""
                    SELECT p.id
                    FROM pastes p INDEXED BY idx_pastes_first_seen
                    WHERE {where}
                    ORDER BY p.first_seen DESC
                    LIMIT ? OFFSET ?
                """
            else:
                id_sql = f"""
                    SELECT p.id
                    FROM pastes p
                    WHERE {where}
                    ORDER BY p.first_seen DESC
                    LIMIT ? OFFSET ?
                """
        ids = [r["id"] for r in _execute(conn, id_sql, id_params + [per_page, offset]).fetchall()]
        rows = _fetch_page_rows(conn, ids, select_columns)

    results = []
    for row in rows:
        d = dict(row)
        st = d.get("secret_types") or ""
        d["secret_types"] = [x for x in st.split(",") if x] if st else []
        results.append(d)

    if query:
        _attach_search_snippets(conn, results, query)

    return {
        "total": total,
        "page": page,
        "per_page": per_page,
        "total_pages": max(1, (total + per_page - 1) // per_page),
        "results": results,
    }


def count_pastes(query=None, source=None, content_type=None,
                 has_secrets=None, secret_types=None,
                 date_from=None, date_to=None, triage_status=None,
                 stale=None, indicators=None) -> int:
    """Cheap COUNT of pastes matching the filters - no row content is loaded.

    Use this to enforce limits before materializing results."""
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale, indicators=indicators,
    )
    where = " AND ".join(conditions) if conditions else "1=1"
    return _execute(conn, f"SELECT COUNT(*) FROM pastes p WHERE {where}", params).fetchone()[0]


def validate_fts(query: str) -> None:
    """Raise QueryError if the FTS5 expression is malformed (cheap probe)."""
    conn = get_conn()
    _execute(conn, "SELECT 1 FROM pastes_fts WHERE pastes_fts MATCH ? LIMIT 1", (query,))


def export_pastes(query=None, source=None, content_type=None,
                  has_secrets=None, secret_types=None, include_content=False,
                  date_from=None, date_to=None, limit=None, triage_status=None,
                  stale=None, indicators=None, ids=None):
    """Generator yielding paste dicts matching the current filters.
    Used by the /api/pastes/export endpoint and the LLM report builder.
    Pass ``limit`` to cap the number of rows loaded (recommended for callers
    that must not materialize an entire large collection).
    secrets_detail is parsed into a proper Python list for JSON serialization."""
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale, indicators=indicators,
    )
    if ids:
        placeholders = ",".join("?" for _ in ids)
        conditions.append(f"p.id IN ({placeholders})")
        params.extend(ids)
    where = " AND ".join(conditions) if conditions else "1=1"

    content_col = ", p.content" if include_content else ""
    limit_sql = ""
    if limit is not None:
        # Cast to int defensively - never interpolate caller strings into SQL.
        limit_sql = f" LIMIT {int(limit)}"
    data_sql = f"""
        SELECT p.id, p.filename, p.source, p.content_type, p.size,
               p.has_passwords, p.has_secrets, p.secret_types, p.secrets_detail,
               p.first_seen, p.modified_at,
               p.triage_status, p.triage_note, p.triage_reviewer, p.triage_updated_at
               {content_col}
        FROM pastes p
        WHERE {where}
        ORDER BY p.first_seen DESC{limit_sql}
    """
    import json
    cursor = _execute(conn, data_sql, params)
    for row in cursor:
        d = dict(row)
        st = d.get("secret_types") or ""
        d["secret_types"] = [x for x in st.split(",") if x] if st else []
        # Parse secrets_detail from JSON string into proper list
        sd = d.get("secrets_detail")
        if sd and sd != "None" and sd != "null":
            try:
                d["secrets_detail"] = json.loads(sd) if isinstance(sd, str) else sd
            except (json.JSONDecodeError, TypeError):
                d["secrets_detail"] = []
        else:
            d["secrets_detail"] = []
        yield d


TRIAGE_EVENT_SOURCES = (
    "manual", "reset", "identical", "auto_identical",
    "llm_accept", "auto_llm", "undo", "bulk",
)

_TRIAGE_FIELDS = (
    "triage_status", "triage_note", "triage_reviewer",
    "triage_updated_at", "triage_auto", "triage_source",
)


def _triage_snapshot(row) -> dict:
    """Return the triage fields of a paste row (or empty defaults)."""
    if row is None:
        return {
            "triage_status": "new", "triage_note": "", "triage_reviewer": "",
            "triage_updated_at": None, "triage_auto": 0, "triage_source": "",
        }
    return {key: row[key] for key in _TRIAGE_FIELDS}


_TRIAGE_EVENT_INSERT_SQL = """INSERT INTO triage_events
   (paste_id, paste_source, paste_filename, content_hash, batch_id,
    source, old_status, new_status, old_note, new_note,
    old_reviewer, new_reviewer, old_updated_at, new_updated_at,
    old_auto, new_auto, old_source, new_source, actor, actor_user_id, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"""


def _triage_event_params(*, paste_id: str, paste_source: str,
                         paste_filename: str, content_hash: Optional[str],
                         batch_id: str, source: str, old: dict, new: dict,
                         actor: str, actor_user_id: Optional[int] = None):
    return (
        paste_id, paste_source or "", paste_filename or "",
        content_hash or "", batch_id or "", source,
        old.get("triage_status"), new.get("triage_status"),
        old.get("triage_note"), new.get("triage_note"),
        old.get("triage_reviewer"), new.get("triage_reviewer"),
        old.get("triage_updated_at"), new.get("triage_updated_at"),
        int(old.get("triage_auto") or 0), int(new.get("triage_auto") or 0),
        old.get("triage_source") or "", new.get("triage_source") or "",
        actor or "system",
        int(actor_user_id) if actor_user_id is not None else None,
        _now_iso(),
    )


def _insert_triage_event(conn, *, paste_id: str, paste_source: str,
                         paste_filename: str, content_hash: Optional[str],
                         batch_id: str, source: str, old: dict, new: dict,
                         actor: str, actor_user_id: Optional[int] = None) -> None:
    conn.execute(
        _TRIAGE_EVENT_INSERT_SQL,
        _triage_event_params(
            paste_id=paste_id, paste_source=paste_source,
            paste_filename=paste_filename, content_hash=content_hash,
            batch_id=batch_id, source=source, old=old, new=new,
            actor=actor, actor_user_id=actor_user_id,
        ),
    )


def update_triage(paste_id: str, status: Optional[str] = None,
                  note: Optional[str] = None, reviewer: str = "",
                  source: str = "manual", batch_id: str = "",
                  actor_user_id: Optional[int] = None) -> Optional[dict]:
    """Update triage state for one paste. Returns the new state or None."""
    if status is not None and status not in TRIAGE_STATUSES:
        raise ValueError("Invalid triage status")
    if source not in TRIAGE_EVENT_SOURCES:
        raise ValueError("Invalid triage event source")
    if source == "manual" and status == "new":
        source = "reset"

    sets = []
    params = []
    if status is not None:
        sets.append("triage_status = ?")
        params.append(status)
    if note is not None:
        sets.append("triage_note = ?")
        params.append(note)
    if not sets:
        return None

    conn = get_conn()
    old_row = conn.execute(
        """SELECT p.id, p.filename, p.source, p.triage_status, p.triage_note,
                  p.triage_reviewer, p.triage_updated_at, p.triage_auto,
                  p.triage_source, m.content_hash
           FROM pastes p LEFT JOIN paste_meta m ON m.paste_id = p.id
           WHERE p.id = ?""",
        (paste_id,),
    ).fetchone()
    if old_row is None:
        return None
    old = _triage_snapshot(old_row)

    sets.append("triage_reviewer = ?")
    params.append(reviewer or "")
    sets.append("triage_updated_at = ?")
    params.append(_now_iso())
    # A manual decision always wins over an auto-copied one.
    sets.append("triage_auto = 0")
    sets.append("triage_source = ''")
    params.append(paste_id)

    conn.execute(f"UPDATE pastes SET {', '.join(sets)} WHERE id = ?", params)
    conn.execute("UPDATE paste_meta SET triage_stale = 0 WHERE paste_id = ?", (paste_id,))
    conn.execute("DELETE FROM triage_suggestions WHERE paste_id = ?", (paste_id,))

    new_row = conn.execute(
        "SELECT triage_status, triage_note, triage_reviewer, triage_updated_at,"
        " triage_auto, triage_source FROM pastes WHERE id = ?",
        (paste_id,),
    ).fetchone()
    _insert_triage_event(
        conn, paste_id=paste_id, paste_source=old_row["source"],
        paste_filename=old_row["filename"], content_hash=old_row["content_hash"],
        batch_id=batch_id, source=source, old=old,
        new=_triage_snapshot(new_row), actor=reviewer or "system",
        actor_user_id=actor_user_id,
    )
    conn.commit()
    return dict(new_row)


def bulk_triage_batch(conditions, params, status, note, reviewer, batch_id,
                      cursor=0, max_rowid=None, batch=500,
                      actor_user_id: Optional[int] = None):
    """Apply one batch of bulk triage to the pastes matching the filters.

    Rows are visited in rowid order. Pastes already in the target state are
    skipped. Every changed row gets one audit event with the shared batch_id.
    Returns (processed, updated, next_cursor, done).
    """
    if status not in TRIAGE_STATUSES:
        raise ValueError("Invalid triage status")
    note = "" if status == "new" else (note or "")
    conn = get_conn()

    where = " AND ".join(conditions) if conditions else "1=1"
    row_conditions = ["p.rowid > ?"]
    row_params = [cursor]
    if max_rowid is not None:
        row_conditions.append("p.rowid <= ?")
        row_params.append(max_rowid)
    where = f"{where} AND " + " AND ".join(row_conditions)

    rows = conn.execute(
        f"""
        SELECT p.rowid AS rid, p.id, p.filename, p.source,
               p.triage_status, p.triage_note, p.triage_reviewer,
               p.triage_updated_at, p.triage_auto, p.triage_source,
               m.content_hash, m.triage_stale
        FROM pastes p
        LEFT JOIN paste_meta m ON m.paste_id = p.id
        WHERE {where}
        ORDER BY p.rowid
        LIMIT ?
        """,
        list(params) + row_params + [batch],
    ).fetchall()

    if not rows:
        return 0, 0, cursor, True
    cursor = rows[-1]["rid"]

    paste_updates = []
    meta_ids = []
    suggestion_ids = []
    event_rows = []
    updated = 0
    for row in rows:
        if row["triage_status"] == status and (row["triage_note"] or "") == note:
            continue

        old = _triage_snapshot(row)
        updated_at = _now_iso()
        paste_updates.append(
            (status, note, reviewer or "", updated_at, row["id"])
        )
        if row["triage_stale"]:
            meta_ids.append(row["id"])
        suggestion_ids.append(row["id"])
        new = {
            "triage_status": status,
            "triage_note": note,
            "triage_reviewer": reviewer or "",
            "triage_updated_at": updated_at,
            "triage_auto": 0,
            "triage_source": "",
        }
        event_rows.append(_triage_event_params(
            paste_id=row["id"], paste_source=row["source"],
            paste_filename=row["filename"], content_hash=row["content_hash"],
            batch_id=batch_id, source="bulk", old=old, new=new,
            actor=reviewer or "system", actor_user_id=actor_user_id,
        ))
        updated += 1

    if paste_updates:
        conn.executemany(
            "UPDATE pastes SET triage_status = ?, triage_note = ?, "
            "triage_reviewer = ?, triage_updated_at = ?, triage_auto = 0, "
            "triage_source = '' WHERE id = ?",
            paste_updates,
        )
    for start in range(0, len(meta_ids), 500):
        chunk = meta_ids[start:start + 500]
        placeholders = ",".join("?" for _ in chunk)
        conn.execute(
            f"UPDATE paste_meta SET triage_stale = 0 "
            f"WHERE triage_stale != 0 AND paste_id IN ({placeholders})",
            chunk,
        )
    for start in range(0, len(suggestion_ids), 500):
        chunk = suggestion_ids[start:start + 500]
        placeholders = ",".join("?" for _ in chunk)
        conn.execute(
            f"DELETE FROM triage_suggestions WHERE paste_id IN ({placeholders})",
            chunk,
        )
    if event_rows:
        conn.executemany(_TRIAGE_EVENT_INSERT_SQL, event_rows)

    conn.commit()
    return len(rows), updated, cursor, len(rows) < batch


TRIAGE_SUGGESTIONS = ("reviewed", "false_positive", "escalated")


def save_triage_suggestion(paste_id: str, content_hash: str, suggestion: str,
                           confidence: float, reason: str, model: str,
                           prompt_version: int, run_id: str = "") -> None:
    if suggestion not in TRIAGE_SUGGESTIONS:
        raise ValueError("Invalid triage suggestion")
    conn = get_conn()
    conn.execute("""
        INSERT INTO triage_suggestions
            (paste_id, content_hash, suggestion, confidence, reason, model,
             prompt_version, run_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(paste_id) DO UPDATE SET
            content_hash=excluded.content_hash,
            suggestion=excluded.suggestion,
            confidence=excluded.confidence,
            reason=excluded.reason,
            model=excluded.model,
            prompt_version=excluded.prompt_version,
            run_id=excluded.run_id,
            created_at=excluded.created_at
    """, (paste_id, content_hash, suggestion, float(confidence), reason or "",
          model or "", int(prompt_version), run_id or "", _now_iso()))
    conn.commit()


def set_triage_suggestion_run(paste_id: str, run_id: str) -> bool:
    """Mark an existing cached suggestion as used by a new run."""
    conn = get_conn()
    cur = conn.execute(
        "UPDATE triage_suggestions SET run_id = ? WHERE paste_id = ?",
        (run_id or "", paste_id),
    )
    conn.commit()
    return cur.rowcount > 0


def get_triage_suggestion(paste_id: str) -> Optional[dict]:
    """Return the suggestion only if it was generated for the current content."""
    conn = get_conn()
    row = conn.execute("""
        SELECT s.suggestion, s.confidence, s.reason, s.model, s.prompt_version, s.created_at
        FROM triage_suggestions s
        JOIN paste_meta m ON m.paste_id = s.paste_id
        WHERE s.paste_id = ? AND s.content_hash = m.content_hash
    """, (paste_id,)).fetchone()
    return dict(row) if row else None


def find_suggestion_by_hash(content_hash: str, model: str, prompt_version: int) -> Optional[dict]:
    """Find an existing suggestion for identical content to avoid re-billing."""
    if not content_hash:
        return None
    conn = get_conn()
    row = conn.execute("""
        SELECT paste_id, suggestion, confidence, reason, model, prompt_version
        FROM triage_suggestions
        WHERE content_hash = ? AND model = ? AND prompt_version = ?
        LIMIT 1
    """, (content_hash, model, prompt_version)).fetchone()
    return dict(row) if row else None


def delete_triage_suggestion(paste_id: str) -> bool:
    conn = get_conn()
    cur = conn.execute("DELETE FROM triage_suggestions WHERE paste_id = ?", (paste_id,))
    conn.commit()
    return cur.rowcount > 0


def get_triage_suggestions_for_run(run_id: str,
                                   categories: Optional[list[str]] = None
                                   ) -> list[dict]:
    """Candidate suggestions produced by one triage run.

    ``categories`` limits the result to the selected suggestion types.
    """
    if not run_id:
        return []
    selected = [c for c in (categories or TRIAGE_SUGGESTIONS)
                if c in TRIAGE_SUGGESTIONS]
    if not selected:
        return []
    placeholders = ",".join("?" for _ in selected)
    conn = get_conn()
    rows = conn.execute(f"""
        SELECT s.paste_id, s.content_hash, s.suggestion, s.confidence,
               s.reason, s.model, s.prompt_version, s.run_id, s.created_at,
               p.filename, p.source, p.first_seen, p.triage_status,
               m.content_hash AS current_hash
        FROM triage_suggestions s
        JOIN pastes p ON p.id = s.paste_id
        LEFT JOIN paste_meta m ON m.paste_id = s.paste_id
        WHERE s.run_id = ? AND s.suggestion IN ({placeholders})
        ORDER BY s.confidence DESC, p.first_seen DESC
    """, [run_id] + selected).fetchall()
    return [dict(r) for r in rows]


def count_new_identical(content_hash: str) -> int:
    """Number of pastes with this content that are still untriaged."""
    if not content_hash:
        return 0
    conn = get_conn()
    return int(conn.execute(
        """SELECT COUNT(*) FROM paste_meta m JOIN pastes p ON p.id = m.paste_id
           WHERE m.content_hash = ? AND p.triage_status = 'new'""",
        (content_hash,),
    ).fetchone()[0])


def apply_auto_triage_groups(groups: list[dict], batch_id: str, model: str,
                             actor: str = "system",
                             actor_user_id: Optional[int] = None) -> dict:
    """Apply selected suggestion groups to every untriaged identical paste.

    Each group carries a content hash, the suggestion status and the LLM
    reason. Existing decisions, including escalations, are never overwritten.
    """
    conn = get_conn()
    updated_at = _now_iso()
    applied_groups = 0
    applied_pastes = 0
    skipped_groups = 0
    paste_ids: list[str] = []

    for group in groups:
        content_hash = group.get("content_hash") or ""
        status = group.get("status") or ""
        if not content_hash or status not in TRIAGE_STATUSES or status == "new":
            skipped_groups += 1
            continue
        rows = conn.execute(
            """SELECT p.id, p.filename, p.source, p.triage_status, p.triage_note,
                      p.triage_reviewer, p.triage_updated_at, p.triage_auto,
                      p.triage_source, m.content_hash
               FROM paste_meta m JOIN pastes p ON p.id = m.paste_id
               WHERE m.content_hash = ?""",
            (content_hash,),
        ).fetchall()
        if not rows:
            skipped_groups += 1
            continue
        targets = [r for r in rows if r["triage_status"] == "new"]
        if not targets:
            skipped_groups += 1
            continue

        reason = " ".join(str(group.get("reason") or "").split())
        note = (f"LLM auto: {reason}" if reason else "LLM auto")[:2000]
        triage_source = f"llm:{model}" if model else "llm"
        new = {
            "triage_status": status,
            "triage_note": note,
            "triage_reviewer": actor or "system",
            "triage_updated_at": updated_at,
            "triage_auto": 1,
            "triage_source": triage_source,
        }
        for r in targets:
            old = _triage_snapshot(r)
            conn.execute(
                """UPDATE pastes SET triage_status = ?, triage_note = ?,
                          triage_reviewer = ?, triage_updated_at = ?,
                          triage_auto = 1, triage_source = ?
                   WHERE id = ?""",
                (status, note, actor or "system", updated_at,
                 triage_source, r["id"]),
            )
            conn.execute(
                "UPDATE paste_meta SET triage_stale = 0 WHERE paste_id = ?",
                (r["id"],),
            )
            conn.execute(
                "DELETE FROM triage_suggestions WHERE paste_id = ?", (r["id"],)
            )
            _insert_triage_event(
                conn, paste_id=r["id"], paste_source=r["source"],
                paste_filename=r["filename"], content_hash=r["content_hash"],
                batch_id=batch_id, source="auto_llm", old=old, new=new,
                actor=actor or "system", actor_user_id=actor_user_id,
            )
            paste_ids.append(r["id"])
        applied_groups += 1
        applied_pastes += len(targets)

    conn.commit()
    return {
        "applied_groups": applied_groups,
        "applied_pastes": applied_pastes,
        "skipped_groups": skipped_groups,
        "paste_ids": paste_ids,
        "batch_id": batch_id,
    }


def apply_triage_to_identical(paste_id: str, status: str, note: str = "",
                              reviewer: str = "", batch_id: Optional[str] = None,
                              actor_user_id: Optional[int] = None
                              ) -> Optional[int]:
    """Apply one triage decision to every paste with identical content.

    Returns the number of updated pastes, or None if the paste/hash is unknown.
    All rows share one ``batch_id`` so the change can be undone as a unit.
    """
    if status not in TRIAGE_STATUSES:
        raise ValueError("Invalid triage status")

    conn = get_conn()
    row = conn.execute(
        "SELECT content_hash FROM paste_meta WHERE paste_id = ?", (paste_id,)
    ).fetchone()
    if not row or not row["content_hash"]:
        return None

    rows = conn.execute(
        """SELECT p.id, p.filename, p.source, p.triage_status, p.triage_note,
                  p.triage_reviewer, p.triage_updated_at, p.triage_auto,
                  p.triage_source, m.content_hash
           FROM paste_meta m JOIN pastes p ON p.id = m.paste_id
           WHERE m.content_hash = ?""",
        (row["content_hash"],),
    ).fetchall()
    if not rows:
        return 0

    batch_id = batch_id or uuid.uuid4().hex
    updated_at = _now_iso()
    conn.execute("""
        UPDATE pastes SET triage_status = ?, triage_note = ?, triage_reviewer = ?,
            triage_updated_at = ?, triage_auto = 0, triage_source = ''
        WHERE id IN (SELECT paste_id FROM paste_meta WHERE content_hash = ?)
    """, (status, note or "", reviewer or "", updated_at, row["content_hash"]))
    conn.execute(
        "UPDATE paste_meta SET triage_stale = 0 WHERE content_hash = ?",
        (row["content_hash"],),
    )
    conn.execute(
        "DELETE FROM triage_suggestions WHERE paste_id IN "
        "(SELECT paste_id FROM paste_meta WHERE content_hash = ?)",
        (row["content_hash"],),
    )

    new = {
        "triage_status": status, "triage_note": note or "",
        "triage_reviewer": reviewer or "", "triage_updated_at": updated_at,
        "triage_auto": 0, "triage_source": "",
    }
    for r in rows:
        _insert_triage_event(
            conn, paste_id=r["id"], paste_source=r["source"],
            paste_filename=r["filename"], content_hash=r["content_hash"],
            batch_id=batch_id, source="identical",
            old=_triage_snapshot(r), new=new, actor=reviewer or "system",
            actor_user_id=actor_user_id,
        )
    conn.commit()
    return len(rows)


class TriageUndoError(Exception):
    """Raised when a triage event cannot be undone."""

    def __init__(self, message: str, code: str = "conflict"):
        super().__init__(message)
        self.code = code


_EVENT_SELECT = """
    SELECT e.*,
           CASE WHEN p.id IS NULL THEN 0 ELSE 1 END AS paste_exists,
           CASE WHEN p.id IS NULL THEN 1
                WHEN p.first_seen IS NOT NULL
                     AND datetime(e.created_at) < datetime(p.first_seen)
                THEN 1 ELSE 0 END AS historical,
           CASE WHEN e.undone = 0 AND p.id IS NOT NULL
                     AND (p.first_seen IS NULL
                          OR datetime(e.created_at) >= datetime(p.first_seen))
                     AND e.id = (SELECT MAX(x.id) FROM triage_events x
                                 WHERE x.paste_id = e.paste_id)
                THEN 1 ELSE 0 END AS undoable,
           CASE WHEN m.content_hash IS NOT NULL AND e.content_hash != ''
                     AND m.content_hash != e.content_hash
                THEN 1 ELSE 0 END AS content_changed
    FROM triage_events e
    LEFT JOIN pastes p ON p.id = e.paste_id
    LEFT JOIN paste_meta m ON m.paste_id = e.paste_id
"""


def _event_dict(row) -> dict:
    d = dict(row)
    paste_exists = bool(d.pop("paste_exists", 1))
    d["historical"] = bool(d.pop("historical", 0)) or not paste_exists
    d["undoable"] = bool(d.pop("undoable", 0))
    d["content_changed"] = bool(d.pop("content_changed", 0))
    d["undone"] = bool(d.get("undone"))
    d["old_auto"] = bool(d.get("old_auto"))
    d["new_auto"] = bool(d.get("new_auto"))
    label = d.get("paste_filename") or d.get("paste_id") or ""
    if d.get("paste_source"):
        label = f"{d['paste_source']}:{label}"
    d["paste_label"] = label
    return d


def get_triage_history(paste_id: str, limit: int = 100) -> list[dict]:
    """Triage events for one paste, newest first."""
    conn = get_conn()
    rows = conn.execute(
        _EVENT_SELECT + " WHERE e.paste_id = ? ORDER BY e.id DESC LIMIT ?",
        (paste_id, max(1, min(int(limit or 100), 1000))),
    ).fetchall()
    return [_event_dict(r) for r in rows]


def get_triage_batch_events_page(
    batch_id: str, limit: int = 1000, before_id: Optional[int] = None,
) -> tuple[list[dict], Optional[int]]:
    """Return one page of batch events plus the cursor for older events."""
    if not batch_id:
        return [], None
    limit = max(1, min(int(limit or 1000), 2000))
    conn = get_conn()
    params: list = [batch_id]
    where = "e.batch_id = ?"
    if before_id is not None:
        where += " AND e.id < ?"
        params.append(int(before_id))
    params.append(limit + 1)
    rows = conn.execute(
        _EVENT_SELECT + f" WHERE {where} ORDER BY e.id DESC LIMIT ?",
        params,
    ).fetchall()
    has_more = len(rows) > limit
    events = [_event_dict(r) for r in rows[:limit]]
    next_before_id = int(events[-1]["id"]) if has_more and events else None
    return events, next_before_id


def get_triage_batch_events(batch_id: str, limit: int = 1000,
                            before_id: Optional[int] = None) -> list[dict]:
    """Events belonging to one triage batch, newest first.

    ``before_id`` pages strictly older events so large batches stay bounded.
    """
    events, _ = get_triage_batch_events_page(
        batch_id, limit=limit, before_id=before_id,
    )
    return events


def _audit_cutoff(since_days: int) -> Optional[str]:
    """UTC ISO cutoff for an audit window, or None for all time."""
    if not since_days or int(since_days) <= 0:
        return None
    return (datetime.now(timezone.utc) - timedelta(days=int(since_days))).isoformat(
        timespec="seconds"
    ).replace("+00:00", "Z")


def _triage_activity_where(prefix: str, source: Optional[str],
                           since_days: int, before_id: Optional[int] = None):
    """Shared WHERE fragments/params for Activity queries."""
    col = f"{prefix}." if prefix else ""
    where = []
    params: list = []
    cutoff = _audit_cutoff(since_days)
    if cutoff:
        where.append(f"{col}created_at >= ?")
        params.append(cutoff)
    if source:
        where.append(f"{col}source = ?")
        params.append(source)
    if before_id is not None:
        where.append(f"{col}id < ?")
        params.append(int(before_id))
    return where, params


def get_triage_activity(limit: int = 100, source: Optional[str] = None,
                        since_days: int = 0,
                        before_id: Optional[int] = None) -> list[dict]:
    """Recent triage events across all pastes, newest first.

    ``before_id`` pages strictly older events without creating gaps or
    repeats when new events arrive.
    """
    conn = get_conn()
    where, params = _triage_activity_where("e", source, since_days, before_id)
    sql = _EVENT_SELECT
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY e.id DESC LIMIT ?"
    params.append(max(1, min(int(limit or 100), 1000)))
    rows = conn.execute(sql, params).fetchall()
    return [_event_dict(r) for r in rows]


def get_triage_activity_snapshot() -> int:
    row = get_conn().execute(
        "SELECT COALESCE(MAX(id), 0) FROM triage_events"
    ).fetchone()
    return int(row[0] or 0)


def get_triage_activity_grouped(limit: int = 100,
                                source: Optional[str] = None,
                                since_days: int = 0,
                                before_id: Optional[int] = None,
                                snapshot_id: Optional[int] = None) -> list[dict]:
    """Latest event per paste plus a change count, newest group first.

    Group selection is bounded by ``since_days`` (0 = all time) and the
    snapshot event id. Paging then keeps only groups whose latest event is
    older than ``before_id``, so new events and older events of pastes already
    shown cannot move, hide or duplicate a group between pages. Exact counts
    are looked up only for the selected pastes.
    """
    conn = get_conn()
    limit = max(1, min(int(limit or 100), 1000))
    if snapshot_id is None:
        snapshot_id = get_triage_activity_snapshot()
    snapshot_id = int(snapshot_id)

    where, params = _triage_activity_where("", source, since_days)
    where.append("id <= ?")
    params.append(snapshot_id)
    where_sql = " WHERE " + " AND ".join(where)
    having_sql = " HAVING MAX(id) < ?" if before_id is not None else ""
    group_params = list(params)
    if before_id is not None:
        group_params.append(int(before_id))
    group_params.append(limit)
    window_groups = conn.execute(
        "SELECT paste_id, MAX(id) AS latest_id FROM triage_events" + where_sql +
        " GROUP BY paste_id" + having_sql +
        " ORDER BY latest_id DESC LIMIT ?",
        group_params,
    ).fetchall()
    if not window_groups:
        return []

    paste_ids = [g["paste_id"] for g in window_groups]
    placeholders = ",".join("?" for _ in paste_ids)
    stats_where = [f"paste_id IN ({placeholders})", "id <= ?"]
    stats_params: list = list(paste_ids) + [snapshot_id]
    cutoff = _audit_cutoff(since_days)
    if cutoff:
        stats_where.append("created_at >= ?")
        stats_params.append(cutoff)
    if source:
        stats_where.append("source = ?")
        stats_params.append(source)
    stats_rows = conn.execute(
        "SELECT paste_id, MAX(id) AS latest_id, COUNT(*) AS event_count,"
        " MIN(created_at) AS first_at, MAX(created_at) AS last_at"
        " FROM triage_events WHERE " + " AND ".join(stats_where) +
        " GROUP BY paste_id",
        stats_params,
    ).fetchall()
    stats = sorted(stats_rows, key=lambda r: r["latest_id"], reverse=True)
    if not stats:
        return []

    latest_ids = [r["latest_id"] for r in stats]
    latest_placeholders = ",".join("?" for _ in latest_ids)
    rows = conn.execute(
        _EVENT_SELECT + f" WHERE e.id IN ({latest_placeholders})", latest_ids
    ).fetchall()
    by_id = {r["id"]: _event_dict(r) for r in rows}
    out = []
    for stat in stats:
        event = by_id.get(stat["latest_id"])
        if event is None:
            continue
        event["event_count"] = int(stat["event_count"] or 0)
        event["first_at"] = stat["first_at"]
        event["last_at"] = stat["last_at"]
        out.append(event)
    return out


_TRIAGE_RUN_GROUP = (
    "CASE WHEN batch_id != '' THEN 'b:' || batch_id ELSE 'e:' || id END"
)


def get_triage_activity_runs(limit: int = 100,
                             source: Optional[str] = None,
                             since_days: int = 0,
                             before_id: Optional[int] = None,
                             snapshot_id: Optional[int] = None) -> list[dict]:
    """Activity rows where a nonempty batch_id collapses into one run.

    Events without a batch_id remain individual rows. ``snapshot_id`` and
    ``before_id`` mirror the paste-grouped mode so new events cannot move,
    hide or duplicate runs while paging. Each run carries its latest event
    plus counts and time range; ``event_count``/``paste_count`` distinguish
    pastes touched from audit events written.
    """
    conn = get_conn()
    limit = max(1, min(int(limit or 100), 1000))
    if snapshot_id is None:
        snapshot_id = get_triage_activity_snapshot()
    snapshot_id = int(snapshot_id)

    where, params = _triage_activity_where("", source, since_days)
    where.append("id <= ?")
    params.append(snapshot_id)
    where_sql = " WHERE " + " AND ".join(where)
    having_sql = " HAVING MAX(id) < ?" if before_id is not None else ""
    group_params = list(params)
    if before_id is not None:
        group_params.append(int(before_id))
    group_params.append(limit)
    run_rows = conn.execute(
        f"""
        SELECT MAX(batch_id) AS batch_id,
               MAX(id) AS latest_id,
               COUNT(*) AS event_count,
               COUNT(DISTINCT paste_id) AS paste_count,
               MIN(created_at) AS first_at,
               MAX(created_at) AS last_at,
               COUNT(DISTINCT actor) AS actor_count,
               COUNT(DISTINCT COALESCE(old_status, '')) AS old_status_count,
               COUNT(DISTINCT COALESCE(new_status, '')) AS new_status_count,
               SUM(CASE WHEN undone = 0 THEN 1 ELSE 0 END) AS active_event_count
        FROM triage_events
        {where_sql}
        GROUP BY {_TRIAGE_RUN_GROUP}
        {having_sql}
        ORDER BY latest_id DESC
        LIMIT ?
        """,
        group_params,
    ).fetchall()
    if not run_rows:
        return []

    latest_ids = [int(r["latest_id"]) for r in run_rows]
    placeholders = ",".join("?" for _ in latest_ids)
    rows = conn.execute(
        _EVENT_SELECT + f" WHERE e.id IN ({placeholders})", latest_ids
    ).fetchall()
    by_id = {r["id"]: _event_dict(r) for r in rows}
    out = []
    for run in run_rows:
        event = by_id.get(run["latest_id"])
        if event is None:
            continue
        event["batch_id"] = run["batch_id"] or ""
        event["event_count"] = int(run["event_count"] or 0)
        event["paste_count"] = int(run["paste_count"] or 0)
        event["first_at"] = run["first_at"]
        event["last_at"] = run["last_at"]
        event["actor_count"] = int(run["actor_count"] or 0)
        event["old_status_count"] = int(run["old_status_count"] or 0)
        event["new_status_count"] = int(run["new_status_count"] or 0)
        event["active_event_count"] = int(run["active_event_count"] or 0)
        out.append(event)
    return out


def count_triage_activity(group_by: str = "paste",
                          source: Optional[str] = None,
                          since_days: int = 0) -> int:
    """Total rows for the Activity view, ignoring pagination cursors."""
    conn = get_conn()
    where, params = _triage_activity_where("", source, since_days)
    where_sql = " WHERE " + " AND ".join(where) if where else ""
    if group_by == "run":
        row = conn.execute(
            "SELECT COUNT(*) FROM (SELECT 1 FROM triage_events" + where_sql +
            " GROUP BY " + _TRIAGE_RUN_GROUP + ")",
            params,
        ).fetchone()
        return int(row[0] or 0)
    expr = "COUNT(DISTINCT paste_id)" if group_by == "paste" else "COUNT(*)"
    row = conn.execute(
        f"SELECT {expr} FROM triage_events" + where_sql, params
    ).fetchone()
    return int(row[0] or 0)


def get_triage_audit_info() -> dict:
    """Row count and oldest/newest timestamps for the audit trail."""
    conn = get_conn()
    row = conn.execute(
        "SELECT COUNT(*) AS events, MIN(created_at) AS oldest,"
        " MAX(created_at) AS newest FROM triage_events"
    ).fetchone()
    return {
        "events": int(row["events"] or 0),
        "oldest": row["oldest"],
        "newest": row["newest"],
    }


def prune_triage_events(days: int, batch_size: int = 5000) -> int:
    """Delete audit events older than ``days`` (0 keeps everything).

    Deletes in batches so a large audit trail never holds the write lock for
    one long transaction. Freed pages are reused by SQLite; no VACUUM.
    """
    if not days or days <= 0:
        return 0
    cutoff = (datetime.now(timezone.utc) - timedelta(days=int(days))).isoformat(
        timespec="seconds"
    ).replace("+00:00", "Z")
    conn = get_conn()
    removed_total = 0
    while True:
        cur = conn.execute(
            "DELETE FROM triage_events WHERE id IN ("
            "SELECT id FROM triage_events WHERE created_at < ?"
            " ORDER BY created_at LIMIT ?)",
            (cutoff, int(batch_size)),
        )
        conn.commit()
        removed = cur.rowcount
        removed_total += removed
        if removed < batch_size:
            break
    return removed_total


def _undo_event(conn, event_id: int, actor: str,
                actor_user_id: Optional[int] = None) -> dict:
    ev = conn.execute(
        _EVENT_SELECT + " WHERE e.id = ?", (event_id,)
    ).fetchone()
    if ev is None:
        raise TriageUndoError("Triage event not found", "not_found")
    if ev["undone"]:
        raise TriageUndoError("This event was already undone")
    if not ev["paste_exists"]:
        raise TriageUndoError("The paste no longer exists", "missing")
    if ev["historical"]:
        raise TriageUndoError("Historical events cannot be undone", "historical")
    latest = conn.execute(
        "SELECT MAX(id) FROM triage_events WHERE paste_id = ?", (ev["paste_id"],)
    ).fetchone()[0]
    if latest != ev["id"]:
        raise TriageUndoError("A newer triage change exists for this paste")

    paste = conn.execute(
        """SELECT p.id, p.filename, p.source, p.triage_status, p.triage_note,
                  p.triage_reviewer, p.triage_updated_at, p.triage_auto,
                  p.triage_source, m.content_hash
           FROM pastes p LEFT JOIN paste_meta m ON m.paste_id = p.id
           WHERE p.id = ?""",
        (ev["paste_id"],),
    ).fetchone()
    if paste is None:
        raise TriageUndoError("The paste no longer exists", "missing")

    current = _triage_snapshot(paste)
    restored = {
        "triage_status": ev["old_status"] or "new",
        "triage_note": ev["old_note"] or "",
        "triage_reviewer": ev["old_reviewer"] or "",
        "triage_updated_at": ev["old_updated_at"],
        "triage_auto": int(ev["old_auto"] or 0),
        "triage_source": ev["old_source"] or "",
    }
    conn.execute(
        """UPDATE pastes SET triage_status = ?, triage_note = ?,
                  triage_reviewer = ?, triage_updated_at = ?,
                  triage_auto = ?, triage_source = ?
           WHERE id = ?""",
        (restored["triage_status"], restored["triage_note"],
         restored["triage_reviewer"], restored["triage_updated_at"],
         restored["triage_auto"], restored["triage_source"], ev["paste_id"]),
    )
    conn.execute(
        "UPDATE paste_meta SET triage_stale = 0 WHERE paste_id = ?",
        (ev["paste_id"],),
    )
    _insert_triage_event(
        conn, paste_id=ev["paste_id"], paste_source=paste["source"],
        paste_filename=paste["filename"], content_hash=paste["content_hash"],
        batch_id="", source="undo", old=current, new=restored, actor=actor,
        actor_user_id=actor_user_id,
    )
    conn.execute("UPDATE triage_events SET undone = 1 WHERE id = ?", (event_id,))
    return {
        "event_id": event_id,
        "paste_id": ev["paste_id"],
        "restored": {
            "triage_status": restored["triage_status"],
            "triage_note": restored["triage_note"],
            "triage_reviewer": restored["triage_reviewer"],
            "triage_updated_at": restored["triage_updated_at"],
        },
        "content_changed": bool(ev["content_changed"]),
    }


def undo_triage_event(event_id: int, actor: str = "system",
                      actor_user_id: Optional[int] = None) -> dict:
    """Undo one triage event if it is still the latest decision."""
    conn = get_conn()
    result = _undo_event(conn, int(event_id), actor or "system",
                         actor_user_id=actor_user_id)
    conn.commit()
    return result


def undo_triage_batch(batch_id: str, actor: str = "system",
                      actor_user_id: Optional[int] = None) -> dict:
    """Undo every still-applicable event in a bulk triage batch."""
    conn = get_conn()
    rows = conn.execute(
        "SELECT id FROM triage_events WHERE batch_id = ? AND undone = 0"
        " ORDER BY id DESC",
        (batch_id or "",),
    ).fetchall()
    undone = 0
    skipped = 0
    content_changed = 0
    for row in rows:
        try:
            result = _undo_event(conn, row["id"], actor or "system",
                                 actor_user_id=actor_user_id)
        except TriageUndoError:
            skipped += 1
            continue
        undone += 1
        if result.get("content_changed"):
            content_changed += 1
    conn.commit()
    return {
        "batch_id": batch_id,
        "undone": undone,
        "skipped": skipped,
        "content_changed": content_changed,
    }


MAX_SEARCH_HIGHLIGHT_TERMS = 100


def get_paste_search_terms(paste_id: str, query: str,
                           limit: int = MAX_SEARCH_HIGHLIGHT_TERMS) -> Optional[list[str]]:
    """Return surface forms of content tokens matched by an FTS5 query.

    Uses FTS5 highlight() so Porter stemming, unicode61 normalisation and
    phrase separators match the actual search index. Returns None when the
    terms cannot be computed (no rowid mapping or invalid query), so callers
    can fall back to client-side terms. An empty list means the content has
    no match even though metadata matched the query.
    """
    if not query:
        return None
    conn = get_conn()
    meta = conn.execute(
        "SELECT fts_rowid FROM paste_meta WHERE paste_id = ?", (paste_id,)
    ).fetchone()
    if not meta or not meta["fts_rowid"]:
        return None
    token = uuid.uuid4().hex
    open_marker = f"\x01HL{token}\x02"
    close_marker = f"\x03HL{token}\x04"
    try:
        row = _execute(
            conn,
            "SELECT highlight(pastes_fts, 4, ?, ?) FROM pastes_fts "
            "WHERE rowid = ? AND pastes_fts MATCH ?",
            (open_marker, close_marker, meta["fts_rowid"], query),
        ).fetchone()
    except QueryError:
        return None
    if not row or not row[0]:
        return None

    highlighted = row[0]
    terms: list[str] = []
    seen: set[str] = set()
    pos = 0
    while len(terms) < limit:
        start = highlighted.find(open_marker, pos)
        if start < 0:
            break
        end = highlighted.find(close_marker, start + len(open_marker))
        if end < 0:
            break
        value = highlighted[start + len(open_marker):end]
        pos = end + len(close_marker)
        # A phrase can span a line break; expose each line fragment so the
        # line-based detail renderer can mark it.
        for part in value.replace("\r", "\n").split("\n"):
            part = part.strip()
            if not part:
                continue
            key = part.casefold()
            if key in seen:
                continue
            seen.add(key)
            terms.append(part)
            if len(terms) >= limit:
                break
    terms.sort(key=len, reverse=True)
    return terms


def get_paste_by_id(paste_id):
    conn = get_conn()
    row = conn.execute(
        """
        SELECT p.id, p.filename, p.source, p.content, p.content_type, p.size,
               p.has_passwords, p.has_secrets,
               CASE WHEN LENGTH(COALESCE(p.secrets_detail, '')) > ?
                    THEN NULL ELSE p.secrets_detail END AS secrets_detail,
               CASE WHEN LENGTH(COALESCE(p.secrets_detail, '')) > ?
                    THEN 1 ELSE 0 END AS secrets_detail_truncated,
               p.secret_types, p.snippet, p.first_seen, p.modified_at,
               p.fully_scanned, p.triage_status, p.triage_note, p.triage_reviewer,
               p.triage_updated_at, p.triage_auto, p.triage_source,
               m.content_hash, m.priority,
               s.suggestion AS triage_suggestion,
               s.confidence AS triage_suggestion_confidence,
               s.reason AS triage_suggestion_reason,
               COALESCE((SELECT g.count - 1 FROM content_groups g
                   WHERE g.content_hash = m.content_hash), 0) AS duplicate_count
        FROM pastes p
        LEFT JOIN paste_meta m ON m.paste_id = p.id
        LEFT JOIN triage_suggestions s ON s.paste_id = p.id AND s.content_hash = m.content_hash
        WHERE p.id = ?
        """,
        (SECRETS_DETAIL_MAX_BYTES, SECRETS_DETAIL_MAX_BYTES, paste_id),
    ).fetchone()
    if row:
        d = dict(row)
        d["secrets_detail"] = json.loads(d["secrets_detail"]) if d["secrets_detail"] else None
        st = d.get("secret_types") or ""
        d["secret_types"] = [x for x in st.split(",") if x] if st else []
        return d
    return None


def sanitize_oversized_secret_details_page(
    max_bytes: int = SECRETS_DETAIL_MAX_BYTES,
    batch: int = 10,
    after_id: Optional[str] = None,
) -> tuple[int, Optional[str]]:
    """Compact one cursor page of oversized detection payloads.

    Returns ``(fixed_count, next_after_id)``. Using an ``id`` cursor ensures
    rows that cannot be safely rewritten (finding types differ from the stored
    ``secret_types``) cannot pin the same head-of-table batch forever.
    """
    batch = max(1, int(batch))
    conn = get_conn()
    if after_id is None:
        rows = conn.execute(
            "SELECT id, content, secret_types FROM pastes "
            "WHERE LENGTH(COALESCE(secrets_detail, '')) > ? "
            "ORDER BY id LIMIT ?",
            (max_bytes, batch),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, content, secret_types FROM pastes "
            "WHERE LENGTH(COALESCE(secrets_detail, '')) > ? AND id > ? "
            "ORDER BY id LIMIT ?",
            (max_bytes, after_id, batch),
        ).fetchall()
    if not rows:
        return 0, None
    next_after_id = rows[-1]["id"] if len(rows) >= batch else None
    from detector import scan_content

    fixed = 0
    for row in rows:
        _has_passwords, _has_secrets, findings = scan_content(row["content"] or "")
        types = ",".join(sorted({f["type"] for f in findings}))
        if types != (row["secret_types"] or ""):
            continue
        conn.execute(
            "UPDATE pastes SET secrets_detail = ? WHERE id = ?",
            (json.dumps(findings) if findings else None, row["id"]),
        )
        conn.commit()
        fixed += 1
    return fixed, next_after_id


def sanitize_oversized_secret_details(
    max_bytes: int = SECRETS_DETAIL_MAX_BYTES, batch: int = 10
) -> int:
    """Rebuild detection JSON for all rows bloated by uncapped `line_text`.

    Rows written before the detector capped `line_text` can carry a copy of a
    very long line for every finding. Parsing those payloads is slow and memory
    hungry, so this re-scans the stored content instead (the same 200K window
    used at index time) and rewrites the JSON. Finding types that differ from
    the stored ``secret_types`` are skipped (truncated-detail fallback) while
    scanning continues to later rows.

    Returns the number of rows fixed.
    """
    fixed = 0
    after_id = None
    while True:
        page_fixed, after_id = sanitize_oversized_secret_details_page(
            max_bytes=max_bytes, batch=batch, after_id=after_id,
        )
        fixed += page_fixed
        if after_id is None:
            return fixed


def _page_payload(page, per_page, total, rows):
    return {
        "total": total,
        "page": page,
        "per_page": per_page,
        "total_pages": max(1, (total + per_page - 1) // per_page),
        "results": [dict(r) for r in rows],
    }


def get_related_pastes(paste_id, page=1, per_page=50):
    """Identical-content copies of a paste, metadata only.

    Uses idx_meta_hash and never reads paste content or secrets_detail.
    Returns None when the paste has no metadata row.
    """
    conn = get_conn()
    meta = conn.execute(
        "SELECT content_hash FROM paste_meta WHERE paste_id = ?", (paste_id,)
    ).fetchone()
    if meta is None:
        return None
    content = meta["content_hash"]
    if not content:
        return _page_payload(page, per_page, 0, [])
    total = conn.execute(
        "SELECT COUNT(*) FROM paste_meta "
        "WHERE content_hash = ? AND paste_id != ?",
        (content, paste_id),
    ).fetchone()[0]
    offset = (page - 1) * per_page
    rows = conn.execute(
        """
        SELECT p.id, p.filename, p.source, m.first_seen
        FROM paste_meta m
        JOIN pastes p ON p.id = m.paste_id
        WHERE m.content_hash = ? AND p.id != ?
        ORDER BY m.first_seen DESC, p.id
        LIMIT ? OFFSET ?
        """,
        (content, paste_id, per_page, offset),
    ).fetchall()
    return _page_payload(page, per_page, total, rows)


def get_indicator_pastes(indicator_type, value, page=1, per_page=50):
    """Pastes containing an exact indicator value, metadata only.

    The count is index-only. The page query reads only early paste columns
    (id, filename, source) plus paste_meta.first_seen.
    """
    conn = get_conn()
    value_hash = indicator_hash(value)
    total = conn.execute(
        "SELECT COUNT(*) FROM paste_indicators "
        "WHERE type = ? AND value_hash = ?",
        (indicator_type, value_hash),
    ).fetchone()[0]
    offset = (page - 1) * per_page

    # A very common indicator would otherwise sort every match just to return
    # one page. When matches are a large share of the database, walk first_seen
    # order from paste_meta and check indicator membership until the page is
    # full. Rare or medium indicators stay on the direct index path.
    use_recent = False
    if total >= 1000:
        paste_count = conn.execute("SELECT COUNT(*) FROM pastes").fetchone()[0]
        if (paste_count and total * 10 >= paste_count
                and _has_index(conn, "idx_meta_first_seen")):
            use_recent = True

    if use_recent:
        rows = conn.execute(
            """
            SELECT p.id, p.filename, p.source, m.first_seen
            FROM paste_meta m INDEXED BY idx_meta_first_seen
            JOIN pastes p ON p.id = m.paste_id
            JOIN paste_indicators i ON i.paste_id = m.paste_id
            WHERE i.type = ? AND i.value_hash = ?
            ORDER BY m.first_seen DESC, p.id
            LIMIT ? OFFSET ?
            """,
            (indicator_type, value_hash, per_page, offset),
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT p.id, p.filename, p.source, m.first_seen
            FROM paste_indicators i
            JOIN paste_meta m ON m.paste_id = i.paste_id
            JOIN pastes p ON p.id = i.paste_id
            WHERE i.type = ? AND i.value_hash = ?
            ORDER BY m.first_seen DESC, p.id
            LIMIT ? OFFSET ?
            """,
            (indicator_type, value_hash, per_page, offset),
        ).fetchall()
    return _page_payload(page, per_page, total, rows)


def get_indicator_status():
    """Whether the legacy indicator backfill has finished."""
    conn = get_conn()
    row = conn.execute(
        "SELECT value FROM migration_state WHERE key = 'paste_indicators_done'"
    ).fetchone()
    cursor = conn.execute(
        "SELECT value FROM migration_state WHERE key = 'paste_indicators_rowid'"
    ).fetchone()
    try:
        cursor_value = int(cursor["value"]) if cursor else 0
    except (TypeError, ValueError):
        cursor_value = 0
    return {"ready": bool(row and row["value"] == "1"), "cursor": cursor_value}


def backfill_paste_indicators(batch=200, max_detail_bytes=2_000_000):
    """Backfill indicator rows for pastes indexed before the table existed.

    Processes a rowid-ordered batch of has_secrets=1 pastes and commits. Rows
    that already have indicators are skipped without reading their detection
    JSON. Pathological detection payloads above max_detail_bytes are skipped so
    one huge row cannot block the migration. Returns the number of rows examined.
    """
    conn = get_conn()
    state = conn.execute(
        "SELECT value FROM migration_state WHERE key = 'paste_indicators_rowid'"
    ).fetchone()
    try:
        cursor = int(state["value"]) if state else 0
    except (TypeError, ValueError):
        cursor = 0

    rows = conn.execute(
        "SELECT rowid AS rid, id FROM pastes "
        "INDEXED BY idx_pastes_has_secrets "
        "WHERE has_secrets = 1 AND rowid > ? "
        "ORDER BY rowid LIMIT ?",
        (cursor, batch),
    ).fetchall()
    if not rows:
        conn.execute(
            "INSERT INTO migration_state (key, value) "
            "VALUES ('paste_indicators_done', '1') "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        conn.commit()
        return 0

    for r in rows:
        cursor = r["rid"]
        exists = conn.execute(
            "SELECT 1 FROM paste_indicators WHERE paste_id = ? LIMIT 1",
            (r["id"],),
        ).fetchone()
        if exists:
            continue
        detail_row = conn.execute(
            "SELECT secrets_detail FROM pastes WHERE id = ?", (r["id"],)
        ).fetchone()
        detail = detail_row["secrets_detail"] if detail_row else None
        if not detail or len(detail) > max_detail_bytes:
            continue
        try:
            parsed = json.loads(detail)
        except (TypeError, ValueError):
            continue
        indicator_rows = extract_indicators(parsed)
        if indicator_rows:
            conn.executemany(
                "INSERT OR IGNORE INTO paste_indicators "
                "(paste_id, type, value_hash, first_line) VALUES (?, ?, ?, ?)",
                [(r["id"], typ, value_hash, line)
                 for typ, value_hash, line in indicator_rows],
            )

    conn.execute(
        "INSERT INTO migration_state (key, value) "
        "VALUES ('paste_indicators_rowid', ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (str(cursor),),
    )
    conn.commit()
    return len(rows)


def get_sources(content_type=None):
    conn = get_conn()
    where, params = "", []
    if content_type:
        where, params = "WHERE content_type = ?", [content_type]
    rows = conn.execute(
        f"SELECT source, COUNT(*) as count FROM pastes {where} GROUP BY source ORDER BY count DESC",
        params
    ).fetchall()
    return [dict(r) for r in rows]


def get_content_types(source=None):
    conn = get_conn()
    where, params = "", []
    if source:
        where, params = "WHERE source = ?", [source]
    rows = conn.execute(
        f"SELECT content_type, COUNT(*) as count FROM pastes {where} GROUP BY content_type ORDER BY count DESC",
        params
    ).fetchall()
    return [dict(r) for r in rows]


def get_secret_types(source=None, content_type=None):
    conn = get_conn()
    if not source and not content_type:
        # Unfiltered counts are maintained incrementally by upsert/delete.
        rows = conn.execute(
            "SELECT type, count FROM secret_type_counts WHERE count > 0 ORDER BY count DESC"
        ).fetchall()
        if rows:
            return [{"type": r["type"], "count": r["count"]} for r in rows]
        # Empty table: fall through to the normalized mapping so an older
        # database still answers correctly.

    conditions = []
    params = []
    if source:
        conditions.append("p.source = ?")
        params.append(source)
    if content_type:
        conditions.append("p.content_type = ?")
        params.append(content_type)
    where = " AND ".join(conditions) if conditions else "1=1"
    rows = conn.execute(f"""
        SELECT pst.type, COUNT(*) AS count
        FROM paste_secret_types pst
        JOIN pastes p ON p.id = pst.paste_id
        WHERE {where}
        GROUP BY pst.type
        ORDER BY count DESC
    """, params).fetchall()
    return [{"type": r["type"], "count": r["count"]} for r in rows]


TRIAGE_STATUSES = ("new", "reviewed", "false_positive", "escalated")


def get_triage_insights(source_limit: int = 8, type_limit: int = 12) -> dict:
    """Global triage breakdown by source and by detection type.

    Both queries use narrow covering indexes and never touch paste content or
    the FTS table. Source cardinality is small; detection types are bounded.
    """
    conn = get_conn()
    source_limit = max(1, min(int(source_limit or 8), 50))
    type_limit = max(1, min(int(type_limit or 12), 50))

    sources = conn.execute("""
        SELECT source,
               COUNT(*) AS total,
               COALESCE(SUM(CASE WHEN triage_status='new' THEN 1 ELSE 0 END), 0) AS untriaged,
               COALESCE(SUM(CASE WHEN triage_status='reviewed' THEN 1 ELSE 0 END), 0) AS reviewed,
               COALESCE(SUM(CASE WHEN triage_status='false_positive' THEN 1 ELSE 0 END), 0) AS false_positive,
               COALESCE(SUM(CASE WHEN triage_status='escalated' THEN 1 ELSE 0 END), 0) AS escalated
        FROM pastes
        GROUP BY source
        ORDER BY untriaged DESC, total DESC
        LIMIT ?
    """, (source_limit,)).fetchall()

    types = conn.execute("""
        SELECT pst.type,
               COUNT(*) AS total,
               COALESCE(SUM(CASE WHEN p.triage_status='reviewed' THEN 1 ELSE 0 END), 0) AS reviewed,
               COALESCE(SUM(CASE WHEN p.triage_status='false_positive' THEN 1 ELSE 0 END), 0) AS false_positive,
               COALESCE(SUM(CASE WHEN p.triage_status='escalated' THEN 1 ELSE 0 END), 0) AS escalated
        FROM paste_secret_types pst
        JOIN pastes p ON p.id = pst.paste_id
        WHERE p.triage_status IN ('reviewed', 'false_positive', 'escalated')
        GROUP BY pst.type
        ORDER BY false_positive DESC, escalated DESC, total DESC
        LIMIT ?
    """, (type_limit,)).fetchall()

    return {
        "sources": [dict(r) for r in sources],
        "types": [dict(r) for r in types],
    }


def get_stats():
    conn = get_conn()
    row = conn.execute("""
        SELECT COUNT(*) as total,
               COALESCE(SUM(CASE WHEN has_secrets=1 THEN 1 ELSE 0 END), 0) as with_secrets,
               COALESCE(SUM(CASE WHEN has_passwords=1 THEN 1 ELSE 0 END), 0) as with_passwords,
               COUNT(DISTINCT source) as sources,
               COALESCE(SUM(CASE WHEN triage_status='new' THEN 1 ELSE 0 END), 0) as unreviewed,
               COALESCE(SUM(CASE WHEN triage_status='reviewed' THEN 1 ELSE 0 END), 0) as reviewed,
               COALESCE(SUM(CASE WHEN triage_status='false_positive' THEN 1 ELSE 0 END), 0) as false_positive,
               COALESCE(SUM(CASE WHEN triage_status='escalated' THEN 1 ELSE 0 END), 0) as escalated
        FROM pastes
    """).fetchone()
    d = dict(row)
    d["total_all"] = d["total"]
    d["with_secrets_all"] = d["with_secrets"]
    d["with_passwords_all"] = d["with_passwords"]
    d["sources_all"] = d["sources"]
    for key in ("unreviewed", "reviewed", "false_positive", "escalated"):
        d[f"{key}_all"] = d[key]
    return d


def get_stats_filtered(conditions, params):
    conn = get_conn()
    where = " AND ".join(conditions) if conditions else "1=1"

    select_stats = """
        SELECT COUNT(*) as total,
               COALESCE(SUM(CASE WHEN has_secrets=1 THEN 1 ELSE 0 END), 0) as with_secrets,
               COALESCE(SUM(CASE WHEN has_passwords=1 THEN 1 ELSE 0 END), 0) as with_passwords,
               COUNT(DISTINCT source) as sources,
               COALESCE(SUM(CASE WHEN triage_status='new' THEN 1 ELSE 0 END), 0) as unreviewed,
               COALESCE(SUM(CASE WHEN triage_status='reviewed' THEN 1 ELSE 0 END), 0) as reviewed,
               COALESCE(SUM(CASE WHEN triage_status='false_positive' THEN 1 ELSE 0 END), 0) as false_positive,
               COALESCE(SUM(CASE WHEN triage_status='escalated' THEN 1 ELSE 0 END), 0) as escalated
        FROM pastes
    """

    row = _execute(conn, f"{select_stats} p WHERE {where}", params).fetchone()
    all_row = conn.execute(select_stats).fetchone()

    result = {
        "total": row["total"], "total_all": all_row["total"],
        "with_secrets": row["with_secrets"], "with_secrets_all": all_row["with_secrets"],
        "with_passwords": row["with_passwords"], "with_passwords_all": all_row["with_passwords"],
        "sources": row["sources"], "sources_all": all_row["sources"],
    }
    for key in ("unreviewed", "reviewed", "false_positive", "escalated"):
        result[key] = row[key]
        result[f"{key}_all"] = all_row[key]
    return result


# ── Saved searches ──────────────────────────────────────────────────────────

def _normalize_saved_query(q):
    query = str(q or "").strip()
    if not query:
        return None
    if not any(c in query for c in ("*", '"', "(", ")")):
        query = f'"{query}"'
    return query


def _saved_search_dict(row) -> dict:
    try:
        filters = json.loads(row["filters_json"]) if row["filters_json"] else {}
    except (TypeError, ValueError, json.JSONDecodeError):
        filters = {}
    last_attempt_at = (
        row["last_attempt_at"] if "last_attempt_at" in row.keys() else None
    )
    return {
        "id": row["id"],
        "name": row["name"],
        "filters": filters,
        "created_by": row["created_by"],
        "owner_user_id": row["owner_user_id"] if "owner_user_id" in row.keys() else None,
        "created_at": row["created_at"],
        "last_run_at": row["last_run_at"],
        "last_attempt_at": last_attempt_at,
        "last_match_count": row["last_match_count"],
        "last_new_count": row["last_new_count"],
        "last_error": row["last_error"],
    }


def assign_unowned_saved_searches_to_admin() -> int:
    """Assign legacy saved searches without an owner to the first active Admin."""
    conn = get_conn()
    admin = conn.execute(
        "SELECT id FROM users WHERE role = 'admin' AND active = 1 "
        "ORDER BY id LIMIT 1"
    ).fetchone()
    if not admin:
        return 0
    cursor = conn.execute(
        "UPDATE saved_searches SET owner_user_id = ? WHERE owner_user_id IS NULL",
        (int(admin["id"]),),
    )
    conn.commit()
    return cursor.rowcount


def list_saved_searches(owner_user_id: Optional[int] = None) -> list[dict]:
    conn = get_conn()
    if owner_user_id is None:
        rows = conn.execute(
            "SELECT * FROM saved_searches ORDER BY created_at DESC"
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM saved_searches WHERE owner_user_id = ? "
            "ORDER BY created_at DESC",
            (int(owner_user_id),),
        ).fetchall()
    return [_saved_search_dict(row) for row in rows]


def get_saved_search(saved_id: str, owner_user_id: Optional[int] = None) -> Optional[dict]:
    conn = get_conn()
    if owner_user_id is None:
        row = conn.execute(
            "SELECT * FROM saved_searches WHERE id = ?", (saved_id,)
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT * FROM saved_searches WHERE id = ? AND owner_user_id = ?",
            (saved_id, int(owner_user_id)),
        ).fetchone()
    return _saved_search_dict(row) if row else None


def create_saved_search(name: str, filters: dict, created_by: str = "",
                        owner_user_id: Optional[int] = None) -> dict:
    conn = get_conn()
    saved_id = uuid.uuid4().hex
    conn.execute(
        "INSERT INTO saved_searches "
        "(id, name, filters_json, created_by, created_at, owner_user_id) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            saved_id,
            name,
            json.dumps(filters or {}),
            created_by,
            _now_iso(),
            int(owner_user_id) if owner_user_id is not None else None,
        ),
    )
    conn.commit()
    return get_saved_search(saved_id)


def update_saved_search(saved_id: str, name=None, filters=None,
                        owner_user_id: Optional[int] = None) -> Optional[dict]:
    conn = get_conn()
    if owner_user_id is None:
        row = conn.execute(
            "SELECT * FROM saved_searches WHERE id = ?", (saved_id,)
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT * FROM saved_searches WHERE id = ? AND owner_user_id = ?",
            (saved_id, int(owner_user_id)),
        ).fetchone()
    if not row:
        return None
    updates = []
    params = []
    if name is not None:
        updates.append("name = ?")
        params.append(name)
    if filters is not None:
        updates.extend([
            "filters_json = ?",
            "last_run_at = NULL",
            "last_attempt_at = NULL",
            "last_match_count = 0",
            "last_new_count = 0",
            "last_error = NULL",
        ])
        params.append(json.dumps(filters or {}))
    if updates:
        params.append(saved_id)
        where = "id = ?"
        if owner_user_id is not None:
            where += " AND owner_user_id = ?"
            params.append(int(owner_user_id))
        conn.execute(
            f"UPDATE saved_searches SET {', '.join(updates)} WHERE {where}",
            params,
        )
        conn.commit()
    return get_saved_search(saved_id, owner_user_id)


def delete_saved_search(saved_id: str, owner_user_id: Optional[int] = None) -> bool:
    conn = get_conn()
    if owner_user_id is None:
        cursor = conn.execute("DELETE FROM saved_searches WHERE id = ?", (saved_id,))
    else:
        cursor = conn.execute(
            "DELETE FROM saved_searches WHERE id = ? AND owner_user_id = ?",
            (saved_id, int(owner_user_id)),
        )
    conn.commit()
    return cursor.rowcount > 0


def _evaluate_saved_search_row(row) -> str:
    saved_id = row["id"]
    attempt_at = _now_iso()
    conn = get_conn()
    try:
        filters = json.loads(row["filters_json"]) if row["filters_json"] else {}
    except (TypeError, ValueError, json.JSONDecodeError) as exc:
        conn.execute(
            "UPDATE saved_searches SET last_attempt_at = ?, last_error = ? "
            "WHERE id = ?",
            (attempt_at, str(exc) or exc.__class__.__name__, saved_id),
        )
        conn.commit()
        return saved_id

    try:
        indicators = [
            (str(ind.get("type")), str(ind.get("value")))
            for ind in (filters.get("indicators") or [])
            if isinstance(ind, dict) and ind.get("type") and ind.get("value")
        ] or None
        has_secrets = filters.get("hasSecrets")
        if has_secrets is not None:
            has_secrets = bool(has_secrets)
        conditions, params = build_filter_conditions(
            query=_normalize_saved_query(filters.get("q")),
            source=filters.get("sources") or None,
            content_type=filters.get("types") or None,
            has_secrets=has_secrets,
            secret_types=filters.get("secretTypes") or None,
            date_from=filters.get("dateFrom") or None,
            date_to=filters.get("dateTo") or None,
            triage_status=filters.get("triageStatuses") or None,
            stale=bool(filters.get("stale")),
            indicators=indicators,
        )
        where = " AND ".join(conditions) if conditions else "1=1"
        if row["last_run_at"]:
            row_count = conn.execute(
                f"""
                SELECT COUNT(*) AS total,
                       COALESCE(SUM(
                           CASE WHEN julianday(p.first_seen) > julianday(?)
                                THEN 1 ELSE 0 END
                       ), 0) AS new_count
                FROM pastes p
                WHERE {where}
                """,
                [row["last_run_at"]] + params,
            ).fetchone()
            total = int(row_count["total"])
            new_count = int(row_count["new_count"])
        else:
            total = int(conn.execute(
                f"SELECT COUNT(*) FROM pastes p WHERE {where}", params
            ).fetchone()[0])
            new_count = 0

        conn.execute(
            "UPDATE saved_searches SET last_run_at = ?, last_attempt_at = ?, "
            "last_match_count = ?, last_new_count = ?, last_error = NULL "
            "WHERE id = ?",
            (attempt_at, attempt_at, total, new_count, saved_id),
        )
        conn.commit()
    except Exception as exc:
        try:
            conn.rollback()
        except sqlite3.Error:
            pass
        conn.execute(
            "UPDATE saved_searches SET last_attempt_at = ?, last_error = ? "
            "WHERE id = ?",
            (attempt_at, str(exc) or exc.__class__.__name__, saved_id),
        )
        conn.commit()
    return saved_id


def evaluate_next_saved_search(pending_only: bool = False) -> Optional[str]:
    """Evaluate one saved search in the background.

    ``pending_only`` picks a pending search, which the worker uses for newly
    created or edited entries. Failed attempts are rotated with a short retry
    window so one broken entry cannot starve the rest. Otherwise the least
    recently attempted search is chosen.
    """
    conn = get_conn()
    if pending_only:
        # Rotate pending attempts instead of always retrying the oldest failed
        # entry. The cutoff keeps a broken search from being retried every
        # worker tick while still allowing transient failures to recover.
        cutoff = (
            datetime.now(timezone.utc) - timedelta(minutes=5)
        ).isoformat(timespec="seconds").replace("+00:00", "Z")
        row = conn.execute(
            "SELECT * FROM saved_searches WHERE last_run_at IS NULL "
            "AND (last_attempt_at IS NULL OR last_attempt_at <= ?) "
            "ORDER BY COALESCE(last_attempt_at, '') ASC, created_at ASC LIMIT 1",
            (cutoff,),
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT * FROM saved_searches "
            "ORDER BY COALESCE(last_attempt_at, '') ASC, created_at ASC LIMIT 1"
        ).fetchone()
    if not row:
        return None
    return _evaluate_saved_search_row(row)


# ── LLM usage tracking ──────────────────────────────────────────────────────

LLM_COST_STATUSES = ("ok", "unavailable", "cached")

_USAGE_AGG = """
    SELECT COUNT(*) AS calls,
           COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
           COALESCE(SUM(total_tokens), 0) AS total_tokens,
           COALESCE(SUM(cost_usd), 0.0) AS cost_usd,
           SUM(CASE WHEN cost_status = 'ok' THEN 1 ELSE 0 END) AS known_cost_calls,
           SUM(CASE WHEN cost_status = 'unavailable' THEN 1 ELSE 0 END) AS unknown_cost_calls,
           SUM(CASE WHEN cost_status = 'cached' THEN 1 ELSE 0 END) AS cached_calls,
           SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) AS failed_calls
    FROM llm_usage
"""


def _usage_dict(row) -> dict:
    if row is None:
        return {
            "calls": 0, "prompt_tokens": 0, "completion_tokens": 0,
            "total_tokens": 0, "cost_usd": 0.0, "known_cost_calls": 0,
            "unknown_cost_calls": 0, "cached_calls": 0, "failed_calls": 0,
            "cost_complete": True,
        }
    out = {key: row[key] for key in row.keys()}
    out["cost_usd"] = round(float(out.get("cost_usd") or 0.0), 6)
    for key in ("calls", "prompt_tokens", "completion_tokens", "total_tokens",
                "known_cost_calls", "unknown_cost_calls", "cached_calls",
                "failed_calls"):
        out[key] = int(out.get(key) or 0)
    # Complete means every paid call reported a cost. Cached calls cost nothing
    # and are not counted as unknown.
    out["cost_complete"] = out["unknown_cost_calls"] == 0
    return out


def record_llm_usage(feature: str, model: str = "", run_id: str = "",
                     paste_id: Optional[str] = None,
                     report_id: Optional[str] = None,
                     prompt_tokens: int = 0, completion_tokens: int = 0,
                     total_tokens: int = 0, cost_usd: Optional[float] = None,
                     cost_status: str = "unavailable", success: bool = True,
                     error: Optional[str] = None) -> None:
    """Record one OpenRouter request (or one cached suggestion). Best-effort."""
    status = cost_status if cost_status in LLM_COST_STATUSES else "unavailable"
    if cost_usd is not None:
        try:
            cost_usd = float(cost_usd)
        except (TypeError, ValueError):
            cost_usd = None
    if status == "ok" and cost_usd is None:
        status = "unavailable"
    if status == "cached":
        cost_usd = 0.0
    prompt_tokens = max(0, int(prompt_tokens or 0))
    completion_tokens = max(0, int(completion_tokens or 0))
    total_tokens = max(0, int(total_tokens or (prompt_tokens + completion_tokens)))

    conn = get_conn()
    conn.execute(
        """INSERT INTO llm_usage
           (created_at, feature, model, run_id, paste_id, report_id,
            prompt_tokens, completion_tokens, total_tokens, cost_usd,
            cost_status, success, error)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (_now_iso(), feature or "unknown", model or "", run_id or "",
         paste_id, report_id, prompt_tokens, completion_tokens, total_tokens,
         cost_usd, status, 1 if success else 0, error),
    )
    conn.commit()


def get_llm_usage_run(run_id: str) -> dict:
    """Aggregate tracked usage for one run (report, triage batch, summary)."""
    if not run_id:
        return _usage_dict(None)
    conn = get_conn()
    row = conn.execute(
        _USAGE_AGG + " WHERE run_id = ?", (run_id,)
    ).fetchone()
    return _usage_dict(row)


def get_llm_usage_summary(days: int = 30) -> dict:
    """Totals, per-feature/model breakdown, daily series and recent runs."""
    days = max(1, min(int(days or 30), 3650))
    now = datetime.now(timezone.utc)
    today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    window_start = (now - timedelta(days=days - 1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    conn = get_conn()

    def _since(moment: datetime) -> dict:
        iso = moment.isoformat(timespec="seconds").replace("+00:00", "Z")
        row = conn.execute(_USAGE_AGG + " WHERE created_at >= ?", (iso,)).fetchone()
        return _usage_dict(row)

    totals = {
        "today": _since(today_start),
        "days_7": _since(now - timedelta(days=7)),
        "days_30": _since(now - timedelta(days=30)),
        "all": _usage_dict(conn.execute(_USAGE_AGG).fetchone()),
        "month": _since(month_start),
    }

    window_iso = window_start.isoformat(timespec="seconds").replace("+00:00", "Z")

    def _group(column: str) -> list[dict]:
        rows = conn.execute(
            "SELECT " + column + " AS name, "
            "COUNT(*) AS calls, "
            "COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, "
            "COALESCE(SUM(completion_tokens), 0) AS completion_tokens, "
            "COALESCE(SUM(total_tokens), 0) AS total_tokens, "
            "COALESCE(SUM(cost_usd), 0.0) AS cost_usd, "
            "SUM(CASE WHEN cost_status = 'ok' THEN 1 ELSE 0 END) AS known_cost_calls, "
            "SUM(CASE WHEN cost_status = 'unavailable' THEN 1 ELSE 0 END) AS unknown_cost_calls, "
            "SUM(CASE WHEN cost_status = 'cached' THEN 1 ELSE 0 END) AS cached_calls "
            "FROM llm_usage WHERE created_at >= ? GROUP BY " + column +
            " ORDER BY cost_usd DESC, calls DESC",
            (window_iso,),
        ).fetchall()
        out = []
        for row in rows:
            item = {key: row[key] for key in row.keys()}
            item["cost_usd"] = round(float(item.get("cost_usd") or 0.0), 6)
            item["cost_complete"] = int(item.get("unknown_cost_calls") or 0) == 0
            out.append(item)
        return out

    daily_rows = conn.execute(
        "SELECT substr(created_at, 1, 10) AS day, "
        "COUNT(*) AS calls, "
        "COALESCE(SUM(total_tokens), 0) AS total_tokens, "
        "COALESCE(SUM(cost_usd), 0.0) AS cost_usd, "
        "SUM(CASE WHEN cost_status = 'unavailable' THEN 1 ELSE 0 END) AS unknown_cost_calls "
        "FROM llm_usage WHERE created_at >= ? GROUP BY day ORDER BY day",
        (window_iso,),
    ).fetchall()
    by_day = {row["day"]: row for row in daily_rows}
    daily = []
    for offset in range(days):
        day = (window_start + timedelta(days=offset)).date().isoformat()
        row = by_day.get(day)
        daily.append({
            "date": day,
            "calls": int(row["calls"]) if row else 0,
            "total_tokens": int(row["total_tokens"]) if row else 0,
            "cost_usd": round(float(row["cost_usd"] or 0.0), 6) if row else 0.0,
            "unknown_cost_calls": int(row["unknown_cost_calls"] or 0) if row else 0,
        })

    run_rows = conn.execute(
        "SELECT run_id, feature, MIN(created_at) AS started_at, "
        "MAX(created_at) AS finished_at, COUNT(*) AS calls, "
        "COALESCE(SUM(total_tokens), 0) AS total_tokens, "
        "COALESCE(SUM(cost_usd), 0.0) AS cost_usd, "
        "SUM(CASE WHEN cost_status = 'ok' THEN 1 ELSE 0 END) AS known_cost_calls, "
        "SUM(CASE WHEN cost_status = 'unavailable' THEN 1 ELSE 0 END) AS unknown_cost_calls, "
        "SUM(CASE WHEN cost_status = 'cached' THEN 1 ELSE 0 END) AS cached_calls "
        "FROM llm_usage WHERE created_at >= ? AND run_id != '' "
        "GROUP BY run_id, feature ORDER BY finished_at DESC LIMIT 20",
        (window_iso,),
    ).fetchall()
    runs = []
    for row in run_rows:
        item = {key: row[key] for key in row.keys()}
        item["cost_usd"] = round(float(item.get("cost_usd") or 0.0), 6)
        item["cost_complete"] = int(item.get("unknown_cost_calls") or 0) == 0
        runs.append(item)

    return {
        "window_days": days,
        "totals": totals,
        "features": _group("feature"),
        "models": _group("model"),
        "daily": daily,
        "runs": runs,
    }


def clear_all_data():
    """Delete all indexed pastes and FTS entries - used for purge reindex.
    Uses DROP TABLE instead of DELETE FROM for fast execution on large databases."""

    conn = get_conn()
    conn.execute("PRAGMA synchronous=OFF")
    # Debian/Ubuntu build SQLite with secure_delete=ON, so DROP TABLE zeroes
    # every freed page. On a 600 MB database that is the dominant purge cost
    # (tens of seconds on EBS/overlay2). The purge immediately reindexes, and
    # the raw source files remain on disk anyway, so skip the zeroing here and
    # restore the pragma afterwards.
    try:
        conn.execute("PRAGMA secure_delete=OFF")
    except sqlite3.OperationalError:
        pass
    conn.execute("DROP TABLE IF EXISTS pastes_fts")
    conn.execute("DROP TABLE IF EXISTS pastes")
    conn.execute("DROP TABLE IF EXISTS secret_type_counts")
    conn.execute("DROP TABLE IF EXISTS paste_meta")
    conn.execute("DROP TABLE IF EXISTS triage_suggestions")
    conn.execute("DROP TABLE IF EXISTS content_groups")
    conn.execute("DROP TABLE IF EXISTS paste_secret_types")
    conn.execute("DROP TABLE IF EXISTS paste_indicators")
    conn.execute("DROP TABLE IF EXISTS migration_state")
    conn.commit()
    conn.execute("PRAGMA synchronous=NORMAL")
    try:
        conn.execute("PRAGMA secure_delete=ON")
    except sqlite3.OperationalError:
        pass
    # Re-create the tables and indexes
    init_db()
    # The table is empty, so this is instant. Keeping the order indexes here
    # means a purge reindex maintains them instead of waiting for a restart.
    ensure_order_indexes()


def get_indexed_ids():
    conn = get_conn()
    rows = conn.execute("SELECT id FROM pastes").fetchall()
    return {r["id"] for r in rows}


def get_indexed_mtimes():
    """Return {id: modified_at} for all indexed pastes.
    Used by incremental reindex to skip unchanged files."""
    conn = get_conn()
    if _has_index(conn, _MODIFIED_INDEX):
        rows = conn.execute(
            f"SELECT id, modified_at FROM pastes INDEXED BY {_MODIFIED_INDEX} "
            "WHERE modified_at IS NOT NULL AND modified_at != ''"
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, modified_at FROM pastes "
            "WHERE modified_at IS NOT NULL AND modified_at != ''"
        ).fetchall()
    return {r["id"]: r["modified_at"] for r in rows}


def backfill_meta(batch: int = 200) -> int:
    """Hash/priority backfill for pastes indexed before paste_meta existed.

    Reads one batch of rows without metadata and inserts their hash/priority.
    Returns the number of processed rows (0 means the backfill is complete).
    Triaged rows are processed first so their duplicates become usable early.
    """
    conn = get_conn()
    rows = conn.execute("""
        SELECT p.id, p.content, p.secret_types, p.has_passwords, p.triage_status,
               p.first_seen
        FROM pastes p LEFT JOIN paste_meta m ON m.paste_id = p.id
        WHERE m.paste_id IS NULL
        ORDER BY (p.triage_status != 'new') DESC, p.has_secrets DESC, p.id
        LIMIT ?
    """, (batch,)).fetchall()
    if not rows:
        return 0
    for r in rows:
        h = content_hash(r["content"])
        cur = conn.execute("""
            INSERT OR IGNORE INTO paste_meta
                (paste_id, content_hash, priority, triage_stale, first_seen)
            VALUES (?, ?, ?, 0, ?)
        """, (r["id"], h,
              compute_priority(r["secret_types"], r["has_passwords"]),
              r["first_seen"] or ""))
        if cur.rowcount:
            _adjust_group_count(conn, h, 1)
    conn.commit()
    return len(rows)


def backfill_meta_first_seen(batch: int = 500) -> int:
    """Copy pastes.first_seen into paste_meta for rows created before the
    column existed.

    Runs in small committed batches so a large database never blocks startup.
    Returns the number of rows updated (0 means the backfill is complete).
    """
    global _meta_order_ready
    conn = get_conn()
    rows = conn.execute("""
        SELECT m.paste_id AS id, p.first_seen AS first_seen
        FROM paste_meta m INDEXED BY idx_meta_first_seen
        CROSS JOIN pastes p
        WHERE p.id = m.paste_id AND m.first_seen = ''
        LIMIT ?
    """, (batch,)).fetchall()
    if not rows:
        _meta_order_ready = True
        return 0
    conn.executemany(
        "UPDATE paste_meta SET first_seen = ? "
        "WHERE paste_id = ? AND first_seen = ''",
        [(r["first_seen"] or "", r["id"]) for r in rows],
    )
    conn.commit()
    return len(rows)


def backfill_fts_rowid(batch: int = 1000) -> int:
    """Copy FTS rowids into paste_meta for rows indexed before the mapping.

    Scans the FTS table by rowid in batches, so an existing database only pays
    one sequential pass. New writes set the mapping in upsert_paste. Returns
    the number of FTS rows processed (0 means the backfill is complete).
    """
    global _fts_rowid_ready
    if _fts_rowid_ready:
        return 0
    conn = get_conn()
    row = conn.execute(
        "SELECT value FROM migration_state WHERE key = ?",
        (_FTS_ROWID_CURSOR,),
    ).fetchone()
    try:
        last = int(row["value"]) if row else 0
    except (TypeError, ValueError):
        last = 0

    rows = conn.execute(
        "SELECT rowid, id FROM pastes_fts "
        "WHERE rowid > ? ORDER BY rowid LIMIT ?",
        (last, batch),
    ).fetchall()
    if not rows:
        conn.execute(
            "INSERT INTO migration_state (key, value) VALUES (?, '1') "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (_FTS_ROWID_DONE,),
        )
        conn.commit()
        _fts_rowid_ready = True
        return 0

    conn.executemany(
        "UPDATE paste_meta SET fts_rowid = ? WHERE paste_id = ?",
        [(r["rowid"], r["id"]) for r in rows],
    )
    conn.execute(
        "INSERT INTO migration_state (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (_FTS_ROWID_CURSOR, str(rows[-1]["rowid"])),
    )
    conn.commit()
    return len(rows)
