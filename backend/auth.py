"""Authentication for BlackSignal.

Browser sessions use an HMAC-signed cookie containing the user ID and the
user's ``session_version``. API clients can use HTTP Basic against a normal
user account. Passwords are stored only as PBKDF2-SHA256 hashes in the SQLite
``users`` table.

Legacy single-user auth files (``data/.auth.json`` and ``data/.credentials``)
are read once during bootstrap/migration and then retired. The signing secret
stays in ``data/.auth_secret``.
"""

import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone

import database
from paths import data_dir

logger = logging.getLogger("blacksignal")

SESSION_COOKIE = "bs_session"
PBKDF2_ITERATIONS = 600_000
PASSWORD_ALGORITHM = "pbkdf2_sha256"
MIN_PASSWORD_LENGTH = 12

# Login brute-force throttling (in-memory, per client IP and per IP+username)
_MAX_FAILURES = 10
_FAILURE_WINDOW = 300  # seconds
_MAX_RATE_ENTRIES = 10_000

_rate_lock = threading.Lock()
_failures: dict[str, list] = {}  # ip -> [count, first_ts]
_credential_failures: dict[tuple[str, str], list] = {}  # (ip, username) -> [count, first_ts]
_password_change_failures: dict[tuple[str, int], list] = {}  # (ip, user_id) -> [count, first_ts]

_DUMMY_PASSWORD_USER = {
    "password_algorithm": PASSWORD_ALGORITHM,
    "password_salt": "00" * 16,
    "password_iterations": PBKDF2_ITERATIONS,
    "password_hash": "00" * 64,
}


class ThrottledAuthError(Exception):
    """Raised when a credential attempt hits the brute-force limiter."""


# ── configuration ────────────────────────────────────────────────────────────

def session_days() -> int:
    try:
        return max(1, int(os.environ.get("AUTH_SESSION_DAYS", "7")))
    except ValueError:
        return 7


def cookie_secure() -> bool:
    return os.environ.get("AUTH_COOKIE_SECURE", "").strip().lower() in ("1", "true", "yes")


def client_ip(request) -> str:
    """Best-effort client IP for rate limiting and audit logs.

    uvicorn rewrites ``request.client`` from ``X-Forwarded-For`` when the peer
    is trusted (the bundled nginx). Without that rewrite, fall back to the
    socket peer.
    """
    client = request.client
    return client.host if client else "unknown"


def _path(name: str) -> str:
    return os.path.join(data_dir(), name)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# ── file helpers (legacy migration and signing secret) ──────────────────────

def _write_secure(path: str, data: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        f.write(data)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def read_credentials_file() -> tuple[str, str] | None:
    """Parse a legacy ``data/.credentials`` (URL/Username/Password lines)."""
    try:
        with open(_path(".credentials"), encoding="utf-8") as f:
            content = f.read()
    except OSError:
        return None
    username = password = None
    for line in content.splitlines():
        if line.startswith("Username:"):
            username = line.split(":", 1)[1].strip()
        elif line.startswith("Password:"):
            password = line.split(":", 1)[1].strip()
    if username and password:
        return username, password
    return None


def _load_legacy_auth() -> dict | None:
    try:
        with open(_path(".auth.json"), encoding="utf-8") as f:
            cfg = json.load(f)
        return cfg if isinstance(cfg, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _secret_bytes() -> bytes:
    try:
        with open(_path(".auth_secret"), "rb") as f:
            return f.read().strip()
    except OSError:
        return b""


def _retire_legacy_files() -> None:
    """Remove legacy plaintext/hash auth files once users exist."""
    removed = []
    for name in (".credentials", ".auth.json"):
        path = _path(name)
        try:
            os.remove(path)
            removed.append(name)
        except FileNotFoundError:
            pass
        except OSError:
            logger.warning("Could not remove legacy auth file %s", name)
    if removed:
        logger.info("Retired legacy auth files: %s", ", ".join(removed))


def ensure_auth_files() -> None:
    """Ensure auth data directory and signing secret exist; tighten legacy files."""
    d = data_dir()
    try:
        os.makedirs(d, exist_ok=True)
    except OSError:
        logger.exception("Cannot create auth directory %s", d)
        return

    secret_path = _path(".auth_secret")
    if not os.path.exists(secret_path):
        _write_secure(secret_path, secrets.token_hex(32))
        logger.info("Generated auth signing secret")

    for name in (".credentials", ".auth.json"):
        legacy = _path(name)
        if os.path.exists(legacy):
            try:
                os.chmod(legacy, 0o600)
            except OSError:
                pass


# ── password hashing and user verification ──────────────────────────────────

def _derive(password: str, salt: str, iterations: int = PBKDF2_ITERATIONS) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt), iterations
    ).hex()


def password_policy_error(password: str) -> str | None:
    if len(password or "") < MIN_PASSWORD_LENGTH:
        return f"Password must be at least {MIN_PASSWORD_LENGTH} characters"
    return None


def username_policy_error(username: str) -> str | None:
    name = (username or "").strip()
    if not name:
        return "Username is required"
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", name):
        return "Username must be 1-64 characters and start with a letter or number"
    return None


def hash_password(password: str, iterations: int = PBKDF2_ITERATIONS) -> dict:
    salt = secrets.token_hex(16)
    return {
        "password_hash": _derive(password, salt, int(iterations)),
        "password_salt": salt,
        "password_iterations": int(iterations),
        "password_algorithm": PASSWORD_ALGORITHM,
    }


def verify_password(password: str, user: dict | None) -> bool:
    if not user:
        return False
    if str(user.get("password_algorithm") or PASSWORD_ALGORITHM) != PASSWORD_ALGORITHM:
        return False
    try:
        digest = _derive(
            password or "",
            str(user["password_salt"]),
            int(user.get("password_iterations", PBKDF2_ITERATIONS)),
        )
    except (KeyError, ValueError, TypeError):
        return False
    return hmac.compare_digest(digest, str(user.get("password_hash", "")))


def verify_credentials(username: str, password: str) -> dict | None:
    """Return the active user record on valid credentials, else None.

    Missing users still pay one PBKDF2 derivation so response timing does not
    reveal whether a username exists. Inactive users are verified normally
    before being rejected for the same reason.
    """
    user = database.get_user_by_username(username)
    if not user:
        verify_password(password or "", _DUMMY_PASSWORD_USER)
        return None
    valid = verify_password(password, user)
    if not valid or not user.get("active"):
        return None
    return user


def set_user_password(
    user_id: int,
    password: str,
    *,
    must_change_password: bool = False,
) -> bool:
    """Hash and store a new password, invalidating existing sessions."""
    error = password_policy_error(password)
    if error:
        raise ValueError(error)
    hashed = hash_password(password)
    return database.update_user_password(
        user_id,
        hashed["password_hash"],
        hashed["password_salt"],
        hashed["password_iterations"],
        hashed["password_algorithm"],
        must_change_password=must_change_password,
    )


# ── bootstrap and legacy migration ──────────────────────────────────────────

def ensure_bootstrap_admin() -> None:
    """Create/migrate the initial Admin from legacy files or bootstrap env.

    Runs after ``database.init_db()``. Never prints or writes a plaintext
    password. Existing users are never overwritten by bootstrap environment
    variables.
    """
    try:
        existing = database.count_users()
    except Exception:
        logger.exception("Cannot inspect user table during auth startup")
        return

    if existing > 0:
        if os.environ.get("AUTH_PASSWORD"):
            logger.warning(
                "AUTH_PASSWORD is ignored because user accounts already exist"
            )
        _retire_legacy_files()
        _claim_legacy_saved_searches()
        return

    # 1. Migrate the legacy derived hash from .auth.json, preserving password.
    cfg = _load_legacy_auth()
    if cfg:
        username = str(cfg.get("username") or "").strip()
        salt = str(cfg.get("salt") or "")
        digest = str(cfg.get("hash") or "")
        if username and salt and digest:
            try:
                iterations = int(cfg.get("iterations") or PBKDF2_ITERATIONS)
                database.create_user(
                    username,
                    digest,
                    salt,
                    iterations,
                    str(cfg.get("algorithm") or PASSWORD_ALGORITHM),
                    role="admin",
                    active=True,
                    created_at=cfg.get("created_at") or None,
                )
                _retire_legacy_files()
                _claim_legacy_saved_searches()
                logger.info("Migrated legacy admin account: %s", username)
                return
            except ValueError:
                logger.exception("Could not migrate legacy auth file")

    # 2. Migrate an existing plaintext .credentials file if auth.json was absent.
    creds = read_credentials_file()
    if creds:
        username, password = creds
        hashed = hash_password(password)
        try:
            database.create_user(
                username,
                hashed["password_hash"],
                hashed["password_salt"],
                hashed["password_iterations"],
                hashed["password_algorithm"],
                role="admin",
                active=True,
            )
            _retire_legacy_files()
            _claim_legacy_saved_searches()
            logger.info("Created initial admin account from legacy credentials: %s", username)
            return
        except ValueError:
            logger.exception("Could not create admin from legacy credentials")

    # 3. Optional bootstrap env for automated fresh installs.
    bootstrap_password = os.environ.get("AUTH_PASSWORD") or ""
    if bootstrap_password:
        username = (os.environ.get("AUTH_USER") or "admin").strip() or "admin"
        error = password_policy_error(bootstrap_password)
        if error:
            logger.error("Bootstrap admin was not created: %s", error)
            return
        hashed = hash_password(bootstrap_password)
        try:
            database.create_user(
                username,
                hashed["password_hash"],
                hashed["password_salt"],
                hashed["password_iterations"],
                hashed["password_algorithm"],
                role="admin",
                active=True,
            )
            _claim_legacy_saved_searches()
            logger.info("Created bootstrap admin account: %s", username)
            return
        except ValueError:
            logger.exception("Could not create bootstrap admin")

    logger.warning(
        "No user accounts configured. Create an administrator from the host with: "
        "docker compose exec app python3 manage.py create-admin --username admin "
        "(or, inside the container, run: python3 manage.py create-admin --username admin)"
    )


def _claim_legacy_saved_searches() -> None:
    try:
        claimed = database.assign_unowned_saved_searches_to_admin()
        if claimed:
            logger.info("Assigned %d legacy saved search(es) to the first Admin", claimed)
    except Exception:
        logger.exception("Could not assign legacy saved searches")


def setup_required() -> bool:
    """True only when the users table has no accounts at all."""
    try:
        return database.count_users() == 0
    except Exception:
        return False


# ── session tokens ───────────────────────────────────────────────────────────

def create_session_token(user: dict, days: int | None = None) -> str:
    """Create an HMAC-signed session token bound to user ID and version."""
    days = session_days() if days is None else days
    payload = {
        "uid": int(user["id"]),
        "u": user["username"],
        "v": int(user.get("session_version", 1)),
        "exp": int(time.time()) + days * 86400,
    }
    b64 = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode("utf-8")
    ).decode("ascii").rstrip("=")
    sig = hmac.new(_secret_bytes(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_session_token(token: str | None) -> dict | None:
    """Return the active, version-matching user for a valid token, else None."""
    if not token or "." not in token:
        return None
    b64, sig = token.rsplit(".", 1)
    secret = _secret_bytes()
    if not secret:
        return None
    expected = hmac.new(secret, b64.encode("ascii", "ignore"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        padded = b64 + "=" * (-len(b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        if not isinstance(payload, dict):
            return None
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        user_id = int(payload.get("uid", 0))
        version = int(payload.get("v", 0))
    except (ValueError, TypeError, binascii.Error, json.JSONDecodeError):
        return None
    if user_id <= 0:
        return None
    user = database.get_user_by_id(user_id)
    if not user or not user.get("active"):
        return None
    if int(user.get("session_version", 0)) != version:
        return None
    if payload.get("u") != user.get("username"):
        return None
    return user


# ── login throttling ─────────────────────────────────────────────────────────

def _credential_key(ip: str, username: str) -> tuple[str, str] | None:
    name = (username or "").strip().casefold()
    if not name:
        return None
    return (ip or "unknown", name)


def _bucket_limited(store: dict, key, now: float) -> bool:
    entry = store.get(key)
    if not entry:
        return False
    count, first = entry
    if now - first > _FAILURE_WINDOW:
        store.pop(key, None)
        return False
    return count >= _MAX_FAILURES


def _prune_expired(store: dict, now: float) -> None:
    expired = [key for key, entry in store.items() if now - entry[1] > _FAILURE_WINDOW]
    for key in expired:
        store.pop(key, None)


def _register_bucket(store: dict, key, now: float) -> None:
    if key not in store and len(store) >= _MAX_RATE_ENTRIES:
        _prune_expired(store, now)
        if len(store) >= _MAX_RATE_ENTRIES:
            oldest_key = min(store, key=lambda k: store[k][1])
            store.pop(oldest_key, None)
    entry = store.get(key)
    if not entry or now - entry[1] > _FAILURE_WINDOW:
        store[key] = [1, now]
    else:
        entry[0] += 1


def is_rate_limited(ip: str, username: str = "") -> bool:
    now = time.monotonic()
    with _rate_lock:
        if _bucket_limited(_failures, ip, now):
            return True
        key = _credential_key(ip, username)
        if key is not None and _bucket_limited(_credential_failures, key, now):
            return True
        return False


def register_failure(ip: str, username: str = "") -> None:
    now = time.monotonic()
    with _rate_lock:
        _register_bucket(_failures, ip, now)
        key = _credential_key(ip, username)
        if key is not None:
            _register_bucket(_credential_failures, key, now)


def reset_failures(ip: str, username: str = "") -> None:
    with _rate_lock:
        _failures.pop(ip, None)
        key = _credential_key(ip, username)
        if key is not None:
            _credential_failures.pop(key, None)


def is_password_change_limited(ip: str, user_id: int) -> bool:
    now = time.monotonic()
    key = (ip or "unknown", int(user_id))
    with _rate_lock:
        return _bucket_limited(_password_change_failures, key, now)


def register_password_change_failure(ip: str, user_id: int) -> None:
    now = time.monotonic()
    key = (ip or "unknown", int(user_id))
    with _rate_lock:
        _register_bucket(_password_change_failures, key, now)


def reset_password_change_failures(ip: str, user_id: int) -> None:
    key = (ip or "unknown", int(user_id))
    with _rate_lock:
        _password_change_failures.pop(key, None)


def reset_rate_limits() -> None:
    with _rate_lock:
        _failures.clear()
        _credential_failures.clear()
        _password_change_failures.clear()


def check_credentials_throttled(username: str, password: str, ip: str) -> dict | None:
    """Verify credentials through the failure limiter.

    Returns the user record on success (clearing failure counters), None on
    failure (registering IP and IP+username failures). Raises
    ThrottledAuthError when the caller must return 429.
    """
    if is_rate_limited(ip, username):
        raise ThrottledAuthError()
    user = verify_credentials(username, password)
    if user:
        reset_failures(ip, username)
        return user
    register_failure(ip, username)
    return None


def verify_basic(authorization: str | None, ip: str = "unknown") -> dict | None:
    """Verify an ``Authorization: Basic ...`` header through the limiter."""
    if not authorization:
        return None
    parts = authorization.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "basic":
        return None
    try:
        decoded = base64.b64decode(parts[1].strip()).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None
    if ":" not in decoded:
        return None
    username, password = decoded.split(":", 1)
    return check_credentials_throttled(username, password, ip)
