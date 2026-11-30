import sqlite3
import os
import json
import hashlib
import threading
from datetime import datetime, timedelta, timezone
from typing import Optional

DB_PATH = os.environ.get("DB_PATH", "/app/data/pastes.db")

_local = threading.local()


class QueryError(Exception):
    """Raised when a user-supplied FTS5 query is malformed."""


def _is_fts_error(exc: sqlite3.OperationalError) -> bool:
    msg = str(exc).lower()
    return "fts5" in msg or "unterminated string" in msg or ("syntax" in msg and "match" in msg)


def _execute(conn: sqlite3.Connection, sql: str, params):
    """Execute a statement, mapping malformed-FTS errors to QueryError."""
    try:
        return conn.execute(sql, params)
    except sqlite3.OperationalError as e:
        if _is_fts_error(e):
            raise QueryError("Invalid search query") from e
        raise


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
            triage_stale INTEGER NOT NULL DEFAULT 0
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

        CREATE TABLE IF NOT EXISTS triage_suggestions (
            paste_id       TEXT PRIMARY KEY,
            content_hash   TEXT NOT NULL DEFAULT '',
            suggestion     TEXT NOT NULL DEFAULT '',
            confidence     REAL NOT NULL DEFAULT 0,
            reason         TEXT NOT NULL DEFAULT '',
            model          TEXT NOT NULL DEFAULT '',
            prompt_version INTEGER NOT NULL DEFAULT 1,
            created_at     TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_suggestion_hash ON triage_suggestions(content_hash);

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

        CREATE INDEX IF NOT EXISTS idx_pastes_source ON pastes(source, triage_status, has_secrets, has_passwords, content_type);
        CREATE INDEX IF NOT EXISTS idx_pastes_content_type ON pastes(content_type, triage_status, has_secrets, has_passwords, source);
        CREATE INDEX IF NOT EXISTS idx_pastes_has_secrets ON pastes(has_secrets);
        CREATE INDEX IF NOT EXISTS idx_pastes_has_passwords ON pastes(has_passwords);
        CREATE INDEX IF NOT EXISTS idx_pastes_secret_types ON pastes(secret_types);
        CREATE INDEX IF NOT EXISTS idx_pastes_first_seen ON pastes(first_seen DESC);
        CREATE INDEX IF NOT EXISTS idx_pastes_has_first ON pastes(has_secrets, first_seen DESC);
    """)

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


def upsert_paste(paste_id, filename, source, content, content_type, size,
                 has_passwords, has_secrets, secrets_detail, modified_at, fully_scanned=0, commit=True):
    conn = get_conn()

    secret_types = ''
    if secrets_detail:
        types = sorted(set(s['type'] for s in secrets_detail))
        secret_types = ','.join(types)

    # The precomputed per-type counts need the previous row to apply a delta.
    old_row = conn.execute(
        "SELECT secret_types, triage_status FROM pastes WHERE id = ?", (paste_id,)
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
        INSERT INTO paste_meta (paste_id, content_hash, priority, triage_stale)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(paste_id) DO UPDATE SET
            content_hash=excluded.content_hash,
            priority=excluded.priority,
            triage_stale=excluded.triage_stale
    """, (paste_id, new_hash, compute_priority(secret_types, has_passwords), stale))

    # A suggestion only applies to the content it was generated from.
    conn.execute(
        "DELETE FROM triage_suggestions WHERE paste_id = ? AND content_hash != ?",
        (paste_id, new_hash),
    )

    if old_hash != new_hash:
        if old_hash:
            _adjust_group_count(conn, old_hash, -1)
        _adjust_group_count(conn, new_hash, +1)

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
    existing = conn.execute("SELECT id FROM pastes_fts WHERE id = ?", (paste_id,)).fetchone()
    if existing:
        conn.execute("UPDATE pastes_fts SET filename=?, source=?, content_type=?, content=? WHERE id=?",
                     (filename, source, content_type, fts_content, paste_id))
    else:
        conn.execute("INSERT INTO pastes_fts (id, filename, source, content_type, content) VALUES (?, ?, ?, ?, ?)",
                     (paste_id, filename, source, content_type, fts_content))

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
            conn.execute("""
                UPDATE pastes SET triage_status = ?, triage_note = ?, triage_reviewer = ?,
                    triage_updated_at = ?, triage_auto = 1, triage_source = ?
                WHERE id = ?
            """, (src["triage_status"], src["triage_note"], src["triage_reviewer"],
                  _now_iso(), src["id"], paste_id))
            conn.execute("UPDATE paste_meta SET triage_stale = 0 WHERE paste_id = ?", (paste_id,))
            conn.execute("DELETE FROM triage_suggestions WHERE paste_id = ?", (paste_id,))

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
    if row:
        _adjust_type_counts(conn, _split_types(row["secret_types"]), -1)
    if meta:
        _adjust_group_count(conn, meta["content_hash"], -1)
    if commit:
        conn.commit()


def search_pastes_grouped(group_by, query=None, source=None, content_type=None,
                          has_secrets=None, secret_types=None, per_group=5,
                          date_from=None, date_to=None, triage_status=None,
                          stale=None):
    """Search pastes grouped by a column (source or content_type).
    Returns top 10 groups, each with up to `per_group` results."""
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale,
    )
    where = " AND ".join(conditions) if conditions else "1=1"

    # Validate group_by column
    valid_columns = {"source": "p.source", "content_type": "p.content_type"}
    col_expr = valid_columns.get(group_by)
    if not col_expr:
        return None  # fallback to flat search

    # Get top 10 groups by count
    group_sql = f"SELECT {col_expr} AS key, COUNT(*) AS cnt FROM pastes p WHERE {where} GROUP BY key ORDER BY cnt DESC LIMIT 10"
    groups = _execute(conn, group_sql, params).fetchall()

    total = sum(g["cnt"] for g in groups)
    result_groups = []

    data_sql = f"""
        SELECT p.id, p.filename, p.source, p.content_type, p.size,
               p.has_passwords, p.has_secrets, p.secret_types,
               p.first_seen, p.modified_at,
               p.triage_status, p.triage_note, p.triage_reviewer, p.triage_updated_at,
               p.triage_auto,
               s.suggestion AS triage_suggestion,
               s.confidence AS triage_suggestion_confidence,
               (SELECT COUNT(*) FROM (SELECT 1 FROM paste_meta d
                   WHERE d.content_hash = m.content_hash AND d.paste_id != p.id
                   LIMIT 100)) AS duplicate_count,
               CASE WHEN p.snippet = '' THEN substr(p.content, 1, 200) ELSE p.snippet END as snippet
        FROM pastes p
        LEFT JOIN paste_meta m ON m.paste_id = p.id
        LEFT JOIN triage_suggestions s ON s.paste_id = p.id AND s.content_hash = m.content_hash
        WHERE {where} AND {col_expr} = ?
        ORDER BY p.first_seen DESC
        LIMIT ?
    """

    for g in groups:
        key = g["key"]
        rows = _execute(conn, data_sql, params + [key, per_group]).fetchall()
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

    return {
        "total": total,
        "group_by": group_by,
        "groups": result_groups,
    }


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
                  triage_status=None, stale=None, sort=None):
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale,
    )
    where = " AND ".join(conditions) if conditions else "1=1"
    offset = (page - 1) * per_page

    count_sql = f"SELECT COUNT(*) FROM pastes p WHERE {where}"
    total = _execute(conn, count_sql, params).fetchone()[0]

    select_columns = """
        SELECT p.id, p.filename, p.source, p.content_type, p.size,
               p.has_passwords, p.has_secrets, p.secret_types,
               p.first_seen, p.modified_at,
               p.triage_status, p.triage_note, p.triage_reviewer, p.triage_updated_at,
               p.triage_auto,
               s.suggestion AS triage_suggestion,
               s.confidence AS triage_suggestion_confidence,
               (SELECT COUNT(*) FROM (SELECT 1 FROM paste_meta d
                   WHERE d.content_hash = m.content_hash AND d.paste_id != p.id
                   LIMIT 100)) AS duplicate_count,
               CASE WHEN p.snippet = '' THEN substr(p.content, 1, 200) ELSE p.snippet END as snippet
    """

    if sort == "duplicates":
        # Page the ids from the precomputed group sizes first. This keeps the
        # expensive row fetch and duplicate counts limited to one page, and lets
        # SQLite walk idx_groups_count instead of sorting the whole table.
        id_sql = f"""
            SELECT p.id
            FROM content_groups g INDEXED BY idx_groups_count
            JOIN paste_meta m ON m.content_hash = g.content_hash
            JOIN pastes p ON p.id = m.paste_id
            WHERE {where}
            ORDER BY g.count DESC
            LIMIT ? OFFSET ?
        """
        ids = [r["id"] for r in _execute(conn, id_sql, params + [per_page, offset]).fetchall()]
        rows = _fetch_page_rows(conn, ids, select_columns)
    else:
        # Fetch only the page ids first; sorting the full result via the narrow
        # id query is much cheaper than sorting complete rows with snippets and
        # duplicate counts, and the row payload is fetched for one page only.
        if sort == "priority":
            id_from = "FROM pastes p LEFT JOIN paste_meta m ON m.paste_id = p.id"
            order_sql = "m.priority DESC, p.first_seen DESC"
        else:
            id_from = "FROM pastes p"
            order_sql = "p.first_seen DESC"
        id_sql = f"""
            SELECT p.id {id_from}
            WHERE {where}
            ORDER BY {order_sql}
            LIMIT ? OFFSET ?
        """
        ids = [r["id"] for r in _execute(conn, id_sql, params + [per_page, offset]).fetchall()]
        rows = _fetch_page_rows(conn, ids, select_columns)

    results = []
    for row in rows:
        d = dict(row)
        st = d.get("secret_types") or ""
        d["secret_types"] = [x for x in st.split(",") if x] if st else []
        results.append(d)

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
                 stale=None) -> int:
    """Cheap COUNT of pastes matching the filters — no row content is loaded.

    Use this to enforce limits before materializing results."""
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale,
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
                  stale=None):
    """Generator yielding paste dicts matching the current filters.
    Used by the /api/pastes/export endpoint and the LLM report builder.
    Pass ``limit`` to cap the number of rows loaded (recommended for callers
    that must not materialize an entire large collection).
    secrets_detail is parsed into a proper Python list for JSON serialization."""
    conn = get_conn()
    conditions, params = build_filter_conditions(
        query, source, content_type, has_secrets, secret_types,
        date_from=date_from, date_to=date_to, triage_status=triage_status,
        stale=stale,
    )
    where = " AND ".join(conditions) if conditions else "1=1"

    content_col = ", p.content" if include_content else ""
    limit_sql = ""
    if limit is not None:
        # Cast to int defensively — never interpolate caller strings into SQL.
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


def update_triage(paste_id: str, status: Optional[str] = None,
                  note: Optional[str] = None, reviewer: str = "") -> Optional[dict]:
    """Update triage state for one paste. Returns the new state or None."""
    if status is not None and status not in TRIAGE_STATUSES:
        raise ValueError("Invalid triage status")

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

    sets.append("triage_reviewer = ?")
    params.append(reviewer or "")
    sets.append("triage_updated_at = ?")
    params.append(_now_iso())
    # A manual decision always wins over an auto-copied one.
    sets.append("triage_auto = 0")
    sets.append("triage_source = ''")
    params.append(paste_id)

    conn = get_conn()
    cursor = conn.execute(f"UPDATE pastes SET {', '.join(sets)} WHERE id = ?", params)
    conn.execute("UPDATE paste_meta SET triage_stale = 0 WHERE paste_id = ?", (paste_id,))
    conn.execute("DELETE FROM triage_suggestions WHERE paste_id = ?", (paste_id,))
    conn.commit()
    if cursor.rowcount == 0:
        return None

    row = conn.execute(
        "SELECT triage_status, triage_note, triage_reviewer, triage_updated_at,"
        " triage_auto, triage_source FROM pastes WHERE id = ?",
        (paste_id,),
    ).fetchone()
    return dict(row)


TRIAGE_SUGGESTIONS = ("reviewed", "false_positive", "escalated")


def save_triage_suggestion(paste_id: str, content_hash: str, suggestion: str,
                           confidence: float, reason: str, model: str,
                           prompt_version: int) -> None:
    if suggestion not in TRIAGE_SUGGESTIONS:
        raise ValueError("Invalid triage suggestion")
    conn = get_conn()
    conn.execute("""
        INSERT INTO triage_suggestions
            (paste_id, content_hash, suggestion, confidence, reason, model, prompt_version, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(paste_id) DO UPDATE SET
            content_hash=excluded.content_hash,
            suggestion=excluded.suggestion,
            confidence=excluded.confidence,
            reason=excluded.reason,
            model=excluded.model,
            prompt_version=excluded.prompt_version,
            created_at=excluded.created_at
    """, (paste_id, content_hash, suggestion, float(confidence), reason or "",
          model or "", int(prompt_version), _now_iso()))
    conn.commit()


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


def apply_triage_to_identical(paste_id: str, status: str, note: str = "",
                              reviewer: str = "") -> Optional[int]:
    """Apply one triage decision to every paste with identical content.

    Returns the number of updated pastes, or None if the paste/hash is unknown.
    """
    if status not in TRIAGE_STATUSES:
        raise ValueError("Invalid triage status")

    conn = get_conn()
    row = conn.execute(
        "SELECT content_hash FROM paste_meta WHERE paste_id = ?", (paste_id,)
    ).fetchone()
    if not row or not row["content_hash"]:
        return None

    ids = [r["paste_id"] for r in conn.execute(
        "SELECT paste_id FROM paste_meta WHERE content_hash = ?",
        (row["content_hash"],),
    )]
    if not ids:
        return 0

    conn.execute("""
        UPDATE pastes SET triage_status = ?, triage_note = ?, triage_reviewer = ?,
            triage_updated_at = ?, triage_auto = 0, triage_source = ''
        WHERE id IN (SELECT paste_id FROM paste_meta WHERE content_hash = ?)
    """, (status, note or "", reviewer or "", _now_iso(), row["content_hash"]))
    conn.execute(
        "UPDATE paste_meta SET triage_stale = 0 WHERE content_hash = ?",
        (row["content_hash"],),
    )
    conn.execute(
        "DELETE FROM triage_suggestions WHERE paste_id IN "
        "(SELECT paste_id FROM paste_meta WHERE content_hash = ?)",
        (row["content_hash"],),
    )
    conn.commit()
    return len(ids)


def get_paste_by_id(paste_id):
    conn = get_conn()
    row = conn.execute(
        """
        SELECT p.*, m.content_hash, m.priority,
               s.suggestion AS triage_suggestion,
               s.confidence AS triage_suggestion_confidence,
               s.reason AS triage_suggestion_reason,
               (SELECT COUNT(*) FROM (SELECT 1 FROM paste_meta d
                   WHERE d.content_hash = m.content_hash AND d.paste_id != p.id
                   LIMIT 100)) AS duplicate_count
        FROM pastes p
        LEFT JOIN paste_meta m ON m.paste_id = p.id
        LEFT JOIN triage_suggestions s ON s.paste_id = p.id AND s.content_hash = m.content_hash
        WHERE p.id = ?
        """,
        (paste_id,),
    ).fetchone()
    if row:
        d = dict(row)
        d["secrets_detail"] = json.loads(d["secrets_detail"]) if d["secrets_detail"] else None
        st = d.get("secret_types") or ""
        d["secret_types"] = [x for x in st.split(",") if x] if st else []
        return d
    return None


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
    """Delete all indexed pastes and FTS entries — used for purge reindex.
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
    conn.commit()
    conn.execute("PRAGMA synchronous=NORMAL")
    try:
        conn.execute("PRAGMA secure_delete=ON")
    except sqlite3.OperationalError:
        pass
    # Re-create the tables and indexes
    init_db()


def get_indexed_ids():
    conn = get_conn()
    rows = conn.execute("SELECT id FROM pastes").fetchall()
    return {r["id"] for r in rows}


def get_indexed_mtimes():
    """Return {id: modified_at} for all indexed pastes.
    Used by incremental reindex to skip unchanged files."""
    conn = get_conn()
    rows = conn.execute("SELECT id, modified_at FROM pastes WHERE modified_at IS NOT NULL AND modified_at != ''").fetchall()
    return {r["id"]: r["modified_at"] for r in rows}


def backfill_meta(batch: int = 200) -> int:
    """Hash/priority backfill for pastes indexed before paste_meta existed.

    Reads one batch of rows without metadata and inserts their hash/priority.
    Returns the number of processed rows (0 means the backfill is complete).
    Triaged rows are processed first so their duplicates become usable early.
    """
    conn = get_conn()
    rows = conn.execute("""
        SELECT p.id, p.content, p.secret_types, p.has_passwords, p.triage_status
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
            INSERT OR IGNORE INTO paste_meta (paste_id, content_hash, priority, triage_stale)
            VALUES (?, ?, ?, 0)
        """, (r["id"], h,
              compute_priority(r["secret_types"], r["has_passwords"])))
        if cur.rowcount:
            _adjust_group_count(conn, h, 1)
    conn.commit()
    return len(rows)