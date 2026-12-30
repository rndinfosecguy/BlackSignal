"""Role and capability policy for multi-user authorization.

The authentication middleware enforces this policy for every API route.
Unknown routes under ``/api/`` are denied by default.
"""

from __future__ import annotations

import re

PUBLIC = "public"

ROLE_VIEWER = "viewer"
ROLE_ANALYST = "analyst"
ROLE_ADMIN = "admin"
ROLES = (ROLE_VIEWER, ROLE_ANALYST, ROLE_ADMIN)

# Capabilities
VIEW_DATA = "view_data"
VIEW_REPORTS = "view_reports"
MANAGE_OWN_SAVED_SEARCHES = "manage_own_saved_searches"
CHANGE_OWN_PASSWORD = "change_own_password"
EXPORT_DATA = "export_data"
TRIAGE_SINGLE = "triage_single"
TRIAGE_IDENTICAL = "triage_identical"
TRIAGE_SELECTED = "triage_selected"
UNDO_SINGLE = "undo_single"
RUN_LLM = "run_llm"
BULK_TRIAGE = "bulk_triage"
UNDO_BATCH = "undo_batch"
DELETE_REPORTS = "delete_reports"
CONFIGURE_LLM = "configure_llm"
MANAGE_SETTINGS = "manage_settings"
REINDEX = "reindex"
PURGE = "purge"
MANAGE_USERS = "manage_users"
VIEW_ADMIN_AUDIT = "view_admin_audit"

CAPABILITIES = frozenset({
    VIEW_DATA,
    VIEW_REPORTS,
    MANAGE_OWN_SAVED_SEARCHES,
    CHANGE_OWN_PASSWORD,
    EXPORT_DATA,
    TRIAGE_SINGLE,
    TRIAGE_IDENTICAL,
    TRIAGE_SELECTED,
    UNDO_SINGLE,
    RUN_LLM,
    BULK_TRIAGE,
    UNDO_BATCH,
    DELETE_REPORTS,
    CONFIGURE_LLM,
    MANAGE_SETTINGS,
    REINDEX,
    PURGE,
    MANAGE_USERS,
    VIEW_ADMIN_AUDIT,
})

_VIEWER_CAPABILITIES = frozenset({
    VIEW_DATA,
    VIEW_REPORTS,
    MANAGE_OWN_SAVED_SEARCHES,
    CHANGE_OWN_PASSWORD,
})

_ANALYST_CAPABILITIES = _VIEWER_CAPABILITIES | frozenset({
    EXPORT_DATA,
    TRIAGE_SINGLE,
    TRIAGE_IDENTICAL,
    TRIAGE_SELECTED,
    UNDO_SINGLE,
    RUN_LLM,
})

_ADMIN_CAPABILITIES = _ANALYST_CAPABILITIES | frozenset({
    BULK_TRIAGE,
    UNDO_BATCH,
    DELETE_REPORTS,
    CONFIGURE_LLM,
    MANAGE_SETTINGS,
    REINDEX,
    PURGE,
    MANAGE_USERS,
    VIEW_ADMIN_AUDIT,
})

ROLE_CAPABILITIES: dict[str, frozenset[str]] = {
    ROLE_VIEWER: _VIEWER_CAPABILITIES,
    ROLE_ANALYST: _ANALYST_CAPABILITIES,
    ROLE_ADMIN: _ADMIN_CAPABILITIES,
}


def role_has_capability(role: str, capability: str) -> bool:
    """Return whether a role includes a capability. Unknown roles deny."""
    if capability == PUBLIC:
        return False
    return capability in ROLE_CAPABILITIES.get(role, frozenset())


# Route templates use the exact FastAPI/Starlette path shapes.
# HEAD is normalized to GET by capability_for().
ROUTE_CAPABILITIES: dict[tuple[str, str], str] = {
    # Public endpoints
    ("GET", "/api/health"): PUBLIC,
    ("POST", "/api/auth/login"): PUBLIC,
    ("GET", "/api/auth/session"): PUBLIC,
    ("POST", "/api/auth/logout"): PUBLIC,
    ("POST", "/api/auth/password"): CHANGE_OWN_PASSWORD,
    ("GET", "/docs/oauth2-redirect"): PUBLIC,

    # API docs require an authenticated user
    ("GET", "/api/openapi.json"): VIEW_DATA,
    ("GET", "/api/docs"): VIEW_DATA,
    ("GET", "/api/redoc"): VIEW_DATA,

    # Read-only workspace data
    ("GET", "/api/version"): VIEW_DATA,
    ("GET", "/api/index-status"): VIEW_DATA,
    ("GET", "/api/stats"): VIEW_DATA,
    ("GET", "/api/sources"): VIEW_DATA,
    ("GET", "/api/types"): VIEW_DATA,
    ("GET", "/api/secret-types"): VIEW_DATA,
    ("GET", "/api/indicators/pastes"): VIEW_DATA,
    ("GET", "/api/indicators/status"): VIEW_DATA,
    ("GET", "/api/pastes"): VIEW_DATA,
    ("GET", "/api/pastes/{paste_id}"): VIEW_DATA,
    ("GET", "/api/pastes/{paste_id}/related"): VIEW_DATA,
    ("GET", "/api/pastes/{paste_id}/triage/history"): VIEW_DATA,
    ("GET", "/api/triage/insights"): VIEW_DATA,
    ("GET", "/api/triage/activity"): VIEW_DATA,
    ("GET", "/api/triage/batches/{batch_id}/events"): VIEW_DATA,

    # Shared report archive
    ("GET", "/api/reports"): VIEW_REPORTS,
    ("GET", "/api/reports/{report_id}"): VIEW_REPORTS,
    ("GET", "/api/reports/{report_id}/download"): VIEW_REPORTS,
    ("GET", "/api/llm/report-download"): VIEW_REPORTS,

    # Admin user management and audit
    ("GET", "/api/admin/audit"): VIEW_ADMIN_AUDIT,
    ("GET", "/api/admin/audit/retention"): MANAGE_SETTINGS,
    ("POST", "/api/admin/audit/retention"): MANAGE_SETTINGS,
    ("GET", "/api/users"): MANAGE_USERS,
    ("POST", "/api/users"): MANAGE_USERS,
    ("PATCH", "/api/users/{user_id}"): MANAGE_USERS,
    ("POST", "/api/users/{user_id}/reset-password"): MANAGE_USERS,

    # Personal saved searches
    ("GET", "/api/saved-searches"): MANAGE_OWN_SAVED_SEARCHES,
    ("POST", "/api/saved-searches"): MANAGE_OWN_SAVED_SEARCHES,
    ("PATCH", "/api/saved-searches/{saved_id}"): MANAGE_OWN_SAVED_SEARCHES,
    ("DELETE", "/api/saved-searches/{saved_id}"): MANAGE_OWN_SAVED_SEARCHES,

    # Data export and triage
    ("GET", "/api/pastes/export"): EXPORT_DATA,
    ("PATCH", "/api/pastes/{paste_id}/triage"): TRIAGE_SINGLE,
    ("POST", "/api/pastes/{paste_id}/triage/identical"): TRIAGE_IDENTICAL,
    ("POST", "/api/pastes/{paste_id}/triage/suggestion/accept"): TRIAGE_SINGLE,
    ("DELETE", "/api/pastes/{paste_id}/triage/suggestion"): TRIAGE_SINGLE,
    ("POST", "/api/triage/selected"): TRIAGE_SELECTED,
    ("POST", "/api/triage/events/{event_id}/undo"): UNDO_SINGLE,

    # Bulk mutations and batch undo are Admin-only
    ("POST", "/api/triage/bulk"): BULK_TRIAGE,
    ("GET", "/api/triage/bulk/status"): BULK_TRIAGE,
    ("POST", "/api/triage/bulk/cancel"): BULK_TRIAGE,
    ("POST", "/api/triage/batches/{batch_id}/undo"): UNDO_BATCH,

    # LLM usage is available to Analysts and Admins
    ("GET", "/api/llm/config"): RUN_LLM,
    ("POST", "/api/llm/summarize/{paste_id}"): RUN_LLM,
    ("POST", "/api/llm/report"): RUN_LLM,
    ("GET", "/api/llm/report-status"): RUN_LLM,
    ("POST", "/api/llm/report-cancel"): RUN_LLM,
    ("POST", "/api/llm/triage"): RUN_LLM,
    ("GET", "/api/llm/triage-status"): RUN_LLM,
    ("POST", "/api/llm/triage-cancel"): RUN_LLM,
    ("POST", "/api/llm/triage/auto-preview"): RUN_LLM,
    ("POST", "/api/llm/triage/auto-apply"): RUN_LLM,

    # LLM configuration and usage are Admin-only
    ("GET", "/api/llm/key"): CONFIGURE_LLM,
    ("POST", "/api/llm/key"): CONFIGURE_LLM,
    ("DELETE", "/api/llm/key"): CONFIGURE_LLM,
    ("POST", "/api/llm/models"): CONFIGURE_LLM,
    ("POST", "/api/llm/budget"): CONFIGURE_LLM,
    ("GET", "/api/llm/usage"): CONFIGURE_LLM,

    # Settings, storage, maintenance
    ("GET", "/api/db-stats"): MANAGE_SETTINGS,
    ("GET", "/api/last-reindex"): MANAGE_SETTINGS,
    ("GET", "/api/indexer-info"): MANAGE_SETTINGS,
    ("POST", "/api/indexer-info"): MANAGE_SETTINGS,
    ("GET", "/api/triage/audit"): MANAGE_SETTINGS,
    ("POST", "/api/triage/audit/retention"): MANAGE_SETTINGS,
    ("DELETE", "/api/reports"): DELETE_REPORTS,
    ("DELETE", "/api/reports/{report_id}"): DELETE_REPORTS,
    ("POST", "/api/reindex"): REINDEX,
    ("POST", "/api/purge/fast"): PURGE,
}


def capability_for(method: str, path: str) -> str | None:
    """Look up the required capability for a route, normalizing HEAD to GET."""
    normalized = "GET" if method.upper() == "HEAD" else method.upper()
    return ROUTE_CAPABILITIES.get((normalized, path))

def _template_regex(template: str) -> re.Pattern:
    parts = []
    last = 0
    for match in re.finditer(r"\{([^}]+)\}", template):
        parts.append(re.escape(template[last:match.start()]))
        parts.append(r"[^/]+")
        last = match.end()
    parts.append(re.escape(template[last:]))
    return re.compile("^" + "".join(parts) + "$")


def _method_key(method: str) -> str:
    normalized = (method or "").upper()
    return "GET" if normalized == "HEAD" else normalized


def _static_segment_count(path: str) -> int:
    return sum(
        1 for segment in path.split("/")
        if segment and not (segment.startswith("{") and segment.endswith("}"))
    )


# Precompile static-first patterns so a concrete route such as
# /api/pastes/export wins over /api/pastes/{paste_id}.
_ROUTE_MATCHERS = tuple(sorted(
    (
        (
            _method_key(method),
            _template_regex(template),
            template,
            capability,
        )
        for (method, template), capability in ROUTE_CAPABILITIES.items()
    ),
    key=lambda item: (-_static_segment_count(item[2]), -len(item[2])),
))


def match_route(method: str, path: str) -> tuple[str | None, str | None]:
    """Return (path_template, capability) for a request, or (None, None)."""
    method_key = _method_key(method)
    for route_method, pattern, template, capability in _ROUTE_MATCHERS:
        if route_method == method_key and pattern.match(path or ""):
            return template, capability
    return None, None

