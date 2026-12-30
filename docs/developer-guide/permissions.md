# Permissions and role policy

Status: **Enforced in 2.0.0**. Authentication, default-deny route matching,
role checks, owner-scoped saved searches, Admin-only user management,
attribution and Admin audit logging are active.

## Roles

- **viewer**: read shared workspace data and reports, manage personal saved
  searches, and change their own password. No export, triage, undo, LLM or
  settings access.
- **analyst**: everything Viewer can do, plus export, single/identical/selected
  triage, single-event undo, and all LLM actions including auto-apply.
- **admin**: everything Analyst can do, plus filter-based bulk triage, whole-batch
  undo, report deletion, LLM configuration, settings, reindex, purge, audit
  retention, user management, and admin audit access.

Roles apply to both browser sessions and HTTP Basic/API access. All users
share one paste workspace; there is no per-paste ACL. Saved searches are
personal to each user. At least one active Admin must always exist.

## Capability matrix

| Capability | Viewer | Analyst | Admin |
|---|---:|---:|---:|
| `bulk_triage` | No | No | Yes |
| `change_own_password` | Yes | Yes | Yes |
| `configure_llm` | No | No | Yes |
| `delete_reports` | No | No | Yes |
| `export_data` | No | Yes | Yes |
| `manage_own_saved_searches` | Yes | Yes | Yes |
| `manage_settings` | No | No | Yes |
| `manage_users` | No | No | Yes |
| `purge` | No | No | Yes |
| `reindex` | No | No | Yes |
| `run_llm` | No | Yes | Yes |
| `triage_identical` | No | Yes | Yes |
| `triage_selected` | No | Yes | Yes |
| `triage_single` | No | Yes | Yes |
| `undo_batch` | No | No | Yes |
| `undo_single` | No | Yes | Yes |
| `view_admin_audit` | No | No | Yes |
| `view_data` | Yes | Yes | Yes |
| `view_reports` | Yes | Yes | Yes |

## Route inventory

Every current API route and the FastAPI docs routes are listed below.
`HEAD` requests inherit the `GET` classification. The static SPA shell and
assets remain public so the login screen can load.

| Method | Route | Capability | Allowed roles |
|---|---|---|---|
| GET | `/api/admin/audit` | `view_admin_audit` | admin |
| GET | `/api/admin/audit/retention` | `manage_settings` | admin |
| POST | `/api/admin/audit/retention` | `manage_settings` | admin |
| POST | `/api/auth/login` | `public` | Public |
| POST | `/api/auth/logout` | `public` | Public |
| POST | `/api/auth/password` | `change_own_password` | viewer, analyst, admin |
| GET | `/api/auth/session` | `public` | Public |
| GET | `/api/db-stats` | `manage_settings` | admin |
| GET | `/api/docs` | `view_data` | viewer, analyst, admin |
| GET | `/api/health` | `public` | Public |
| GET | `/api/index-status` | `view_data` | viewer, analyst, admin |
| GET | `/api/indexer-info` | `manage_settings` | admin |
| POST | `/api/indexer-info` | `manage_settings` | admin |
| GET | `/api/indicators/pastes` | `view_data` | viewer, analyst, admin |
| GET | `/api/indicators/status` | `view_data` | viewer, analyst, admin |
| GET | `/api/last-reindex` | `manage_settings` | admin |
| POST | `/api/llm/budget` | `configure_llm` | admin |
| GET | `/api/llm/config` | `run_llm` | analyst, admin |
| DELETE | `/api/llm/key` | `configure_llm` | admin |
| GET | `/api/llm/key` | `configure_llm` | admin |
| POST | `/api/llm/key` | `configure_llm` | admin |
| POST | `/api/llm/models` | `configure_llm` | admin |
| POST | `/api/llm/report` | `run_llm` | analyst, admin |
| POST | `/api/llm/report-cancel` | `run_llm` | analyst, admin |
| GET | `/api/llm/report-download` | `view_reports` | viewer, analyst, admin |
| GET | `/api/llm/report-status` | `run_llm` | analyst, admin |
| POST | `/api/llm/summarize/{paste_id}` | `run_llm` | analyst, admin |
| POST | `/api/llm/triage` | `run_llm` | analyst, admin |
| POST | `/api/llm/triage-cancel` | `run_llm` | analyst, admin |
| GET | `/api/llm/triage-status` | `run_llm` | analyst, admin |
| POST | `/api/llm/triage/auto-apply` | `run_llm` | analyst, admin |
| POST | `/api/llm/triage/auto-preview` | `run_llm` | analyst, admin |
| GET | `/api/llm/usage` | `configure_llm` | admin |
| GET | `/api/openapi.json` | `view_data` | viewer, analyst, admin |
| GET | `/api/pastes` | `view_data` | viewer, analyst, admin |
| GET | `/api/pastes/export` | `export_data` | analyst, admin |
| GET | `/api/pastes/{paste_id}` | `view_data` | viewer, analyst, admin |
| GET | `/api/pastes/{paste_id}/related` | `view_data` | viewer, analyst, admin |
| PATCH | `/api/pastes/{paste_id}/triage` | `triage_single` | analyst, admin |
| GET | `/api/pastes/{paste_id}/triage/history` | `view_data` | viewer, analyst, admin |
| POST | `/api/pastes/{paste_id}/triage/identical` | `triage_identical` | analyst, admin |
| DELETE | `/api/pastes/{paste_id}/triage/suggestion` | `triage_single` | analyst, admin |
| POST | `/api/pastes/{paste_id}/triage/suggestion/accept` | `triage_single` | analyst, admin |
| POST | `/api/purge/fast` | `purge` | admin |
| GET | `/api/redoc` | `view_data` | viewer, analyst, admin |
| POST | `/api/reindex` | `reindex` | admin |
| DELETE | `/api/reports` | `delete_reports` | admin |
| GET | `/api/reports` | `view_reports` | viewer, analyst, admin |
| DELETE | `/api/reports/{report_id}` | `delete_reports` | admin |
| GET | `/api/reports/{report_id}` | `view_reports` | viewer, analyst, admin |
| GET | `/api/reports/{report_id}/download` | `view_reports` | viewer, analyst, admin |
| GET | `/api/saved-searches` | `manage_own_saved_searches` | viewer, analyst, admin |
| POST | `/api/saved-searches` | `manage_own_saved_searches` | viewer, analyst, admin |
| DELETE | `/api/saved-searches/{saved_id}` | `manage_own_saved_searches` | viewer, analyst, admin |
| PATCH | `/api/saved-searches/{saved_id}` | `manage_own_saved_searches` | viewer, analyst, admin |
| GET | `/api/secret-types` | `view_data` | viewer, analyst, admin |
| GET | `/api/sources` | `view_data` | viewer, analyst, admin |
| GET | `/api/stats` | `view_data` | viewer, analyst, admin |
| GET | `/api/triage/activity` | `view_data` | viewer, analyst, admin |
| GET | `/api/triage/audit` | `manage_settings` | admin |
| POST | `/api/triage/audit/retention` | `manage_settings` | admin |
| GET | `/api/triage/batches/{batch_id}/events` | `view_data` | viewer, analyst, admin |
| POST | `/api/triage/batches/{batch_id}/undo` | `undo_batch` | admin |
| POST | `/api/triage/bulk` | `bulk_triage` | admin |
| POST | `/api/triage/bulk/cancel` | `bulk_triage` | admin |
| GET | `/api/triage/bulk/status` | `bulk_triage` | admin |
| POST | `/api/triage/events/{event_id}/undo` | `undo_single` | analyst, admin |
| GET | `/api/triage/insights` | `view_data` | viewer, analyst, admin |
| POST | `/api/triage/selected` | `triage_selected` | analyst, admin |
| GET | `/api/types` | `view_data` | viewer, analyst, admin |
| GET | `/api/users` | `manage_users` | admin |
| POST | `/api/users` | `manage_users` | admin |
| PATCH | `/api/users/{user_id}` | `manage_users` | admin |
| POST | `/api/users/{user_id}/reset-password` | `manage_users` | admin |
| GET | `/api/version` | `view_data` | viewer, analyst, admin |
| GET | `/docs/oauth2-redirect` | `public` | Public |
## Attribution and admin audit

- Triage events keep the existing `actor` username and add a stable
  `actor_user_id` that is propagated through manual, identical, selected, bulk,
  automatic and undo operations, including background workers.
- Archived reports record `created_by` and `created_by_user_id`.
- Administrative and security actions are written to `admin_audit_events` and
  exposed only to Admin at `GET /api/admin/audit` and Settings > Audit. Admin
  audit retention is configurable at `GET/POST /api/admin/audit/retention`
  (default `0`, keep forever).
- Audit metadata is recursively sanitized: password, secret, token and API-key
  fields are replaced with `[redacted]` and are never returned.
- Fast purge and the offline purge script preserve accounts, triage history and
  admin audit history in a protected purge marker that is restored and removed
  on the next startup. The purge itself is recorded in the admin audit log.

## Enforcement invariants

- Authentication alone is never sufficient. Every protected route requires
  the capability listed above.
- Unknown or unclassified `/api` routes are denied by default.
- UI hiding is only presentation. The server remains authoritative for all
  session and Basic/API requests.
- Forced password-change accounts are limited to `/api/auth/password` until
  the password is changed.
- Authorization tests cover Viewer, Analyst and Admin allow/deny cases for
  every route category, including direct API calls that bypass the UI.
