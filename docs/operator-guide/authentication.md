# Authentication

BlackSignal stores user accounts in the SQLite `users` table. Passwords are kept
only as PBKDF2-SHA256 hashes with per-user salts.

The browser uses a signed session cookie. API clients can use HTTP Basic
credentials against a user account. Actions are limited by each user's
role; see [Permissions and role policy](../developer-guide/permissions.md).

## Fresh installation

A fresh installation starts with no user accounts. The container log reports
that no administrator exists and shows the command to create one.

Create the first administrator from the host:

```bash
docker compose exec app python3 manage.py create-admin --username admin
```

The command prompts for the password with terminal echo disabled.

The login page remains available even before an administrator exists and shows a
setup notice.

## Existing installations and upgrade

On first startup after upgrading from the single-account model, BlackSignal
migrates the existing `data/.auth.json` account into the `users` table as the
initial Admin. If only `data/.credentials` exists, it is used to create the
first Admin. See the full [2.0 upgrade guide](upgrade.md) for backup,
verification and rollback steps.

After successful migration, the legacy `data/.credentials` and
`data/.auth.json` files are removed. `data/.auth_secret` remains as the session
signing secret. Existing sessions are invalidated.

Record the current admin password before upgrading, or use
`reset-password` afterward.

## Session behavior

- Sessions default to 7 days. `AUTH_SESSION_DAYS` changes the lifetime.
- `AUTH_COOKIE_SECURE=true` marks the session cookie Secure when serving over
  HTTPS.
- Session tokens are bound to the user ID and a per-user session version.
- Changing a password, resetting a password or disabling a user invalidates
  that user's existing sessions.
- Passwords, session tokens and the signing secret are never sent to the
  browser or written to logs.

## Optional bootstrap variables

`AUTH_USER` and `AUTH_PASSWORD` can create the first Admin during automated
fresh installs, but only while the `users` table is empty.

Once any user exists, these variables are ignored. They do not override or reset
passwords.

The bootstrap password must be at least 12 characters.

## Managing users

Admins manage accounts under **Settings → Users**. They can create Viewer,
Analyst and Admin accounts, change roles, enable or disable accounts, and reset
passwords. New accounts and password resets set a temporary password that must
be changed at next sign-in. Admins cannot disable or demote themselves, reset
their own password through the Users screen, or remove the last active Admin.

All users can change their own password from the account menu. Passwords
require at least 12 characters.

## Password recovery

If an administrator forgets their password, run from the host:

```bash
docker compose exec app python3 manage.py reset-password --username admin
```

The command prompts for a new password with echo disabled, updates the hash and
invalidates all existing sessions for that account.

List configured accounts with:

```bash
docker compose exec app python3 manage.py list-users
```

These commands require shell or Docker access to the container. They do not use
HTTP and work even when no one can log in.

## Attribution and admin audit

Triage audit events keep the existing `actor` username for compatibility and
also store the stable `actor_user_id` of the signed-in user for manual,
selected, identical, bulk, LLM auto-apply and undo operations. Archived LLM
reports record `created_by` and `created_by_user_id` in their metadata.

Administrators can review administrative and security events under
**Settings → Audit** or through the Admin-only `GET /api/admin/audit` endpoint.
Recorded actions include user creation, role changes, enable/disable, password
resets and self-service password changes, LLM key/model/budget changes, index
interval changes, reindex and purge requests, audit retention updates, report
deletion, and LLM run starts and auto-apply.

Audit metadata never includes passwords, password hashes, API keys, session
tokens or other secrets. Sensitive-looking fields are recursively replaced with
`[redacted]` before storage and are also omitted from API responses.

The admin audit log is stored in SQLite. Admin audit events are kept
indefinitely by default (`0`) and retention is configurable under
**Settings → Storage**. Pruning runs after index runs and immediately when a
positive retention window is saved; the retention change itself is audited. Fast purge and the offline
`purge.sh` script preserve accounts, triage history and admin audit history in a
protected temporary marker, then restore them on the next startup and record
the purge in the admin audit log.

## Network exposure

The Compose port binds to `127.0.0.1` by default. Authentication protects the
app, but do not expose it remotely without a strong password, firewall rules
and HTTPS. See [Network exposure](installation.md#network-exposure).

Do not set `AUTH_COOKIE_SECURE=true` unless HTTPS is configured.

`AUTH_DISABLED` is a development-only bypass. Never enable it in production.
