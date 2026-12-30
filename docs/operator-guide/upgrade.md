# Upgrading to BlackSignal 2.0

BlackSignal 2.0 replaces the single-account authentication model with
multi-user accounts and server-enforced roles. The database upgrade is
automatic and existing single-account installations migrate to an initial
Admin account.

This guide covers upgrades from 1.x and the verification steps after the first
start. For a new installation, see [Installation](installation.md) and
[Authentication](authentication.md).

## Before upgrading

1. Back up `data/`:

   ```bash
   docker compose down
   cp -a data "data.pre-2.0-$(date +%F)"
   docker compose up -d
   ```

2. Record the existing admin username and password.
3. Review any scripts or API clients that call the API. In 2.0 they must use an
   active account with the capability required by each route. HTTP Basic and
   session-cookie authentication are still supported.
4. Run the current `purge.sh` and rebuild the container.

## Upgrade steps

From the repository root on the host:

```bash
git pull
docker compose up -d --build
docker compose logs -f app
```

Database migrations run at startup. There is no separate migration command.

## What happens on first start

- If `data/.auth.json` exists, its username and password hash migrate into the
  `users` table as an active **Admin** account. The old password continues to
  work.
- Otherwise, if `data/.credentials` exists, its username and plaintext
  password are converted to a password hash and create the first **Admin**.
- After a successful migration, `data/.credentials` and `data/.auth.json` are
  removed. `data/.auth_secret` remains as the session signing secret.
- Existing browser sessions are invalidated by the new user-and-session-version
  tokens. Sign in again after the upgrade.
- Existing saved searches are assigned to the first Admin. Saved searches are
  personal from 2.0 onward.
- Existing triage events keep their `actor` username. New events also store
  `actor_user_id`. Existing reports and events are not rewritten.
- New tables and columns are added automatically:
  - `users` for accounts, roles, password hashes and session versions
  - `admin_audit_events` for sanitized administrative/security audit history
  - `triage_events.actor_user_id`
  - `saved_searches.owner_user_id`
- The old Config tab is replaced by an Admin-only **Settings** tab with
  Maintenance, Storage, LLM, Users and Audit sections.

## Fresh-install behavior

A fresh 2.0 installation creates **no** account automatically. The login screen
stays available and displays a setup notice until an administrator is created on
the host:

```bash
docker compose exec app python3 manage.py create-admin --username admin
```

The command prompts for a password. Passwords must
be at least 12 characters.

For automated fresh installs, `AUTH_USER` and `AUTH_PASSWORD` can create the
first Admin only while the `users` table is empty. Once any user exists they are
ignored and never overwrite or reset a password.

## Roles after upgrade

The migrated or CLI-created account is an Admin. Admins can create and manage
other accounts under **Settings → Users**.

| Role | Main capabilities |
|---|---|
| **Viewer** | Read the shared workspace and reports, manage own saved searches, change own password. |
| **Analyst** | Viewer plus export, single/identical/selected triage, single-event undo and all LLM actions including auto-apply. |
| **Admin** | Analyst plus bulk triage, batch undo, report deletion, LLM configuration, Settings, reindex/purge, audit retention, user management and the Admin audit log. |

The full route-to-capability inventory is in
[Permissions and role policy](../developer-guide/permissions.md).

## Account and password behavior

- New accounts created by an Admin, and accounts whose password an Admin resets,
  receive `must_change_password: true`. They can only call
  `POST /api/auth/password` until they choose a new password.
- Admins cannot disable or demote themselves, reset their own password through
  the user-management endpoint, or remove the last active Admin. Use **Change
  password** in the account menu for self-service password changes.
- Changing a password, resetting a password, disabling an account or changing a
  role invalidates that user's existing sessions.
- New and reset passwords require at least 12 characters and use PBKDF2-SHA256
  with 600,000 iterations. Migrated password hashes keep their original
  iteration count.

## Scripts and API clients

- Unauthenticated API requests now return JSON `401` without a browser prompt.
- Authenticated requests without the required capability return JSON `403`.
- Use `curl -u username:password` or sign in through `/api/auth/login` to get a
  session cookie. See [API.md](../../API.md) and the permissions guide for route
  requirements.
- If an old script relied on the single admin account for all actions, keep
  using that account as Admin or create a dedicated service account with the
  appropriate role.

## Troubleshooting the upgrade

Check `docker compose logs app` for migration messages such as:

```text
Migrated legacy admin account: <username>
Retired legacy auth files: .credentials, .auth.json
```

If no account appears after startup, list accounts and reset the password from
the host:

```bash
docker compose exec app python3 manage.py list-users
docker compose exec app python3 manage.py reset-password --username admin
```

`reset-password` updates the stored hash
and invalidates that user's existing sessions. It does not need the old
password and does not require a working HTTP login.

Do not delete `data/pastes.db` to fix a login problem. Deleting it also deletes
accounts, saved searches and audit history. Use the management CLI or restore
the backup from before the upgrade.

## Post-upgrade checklist

- [ ] `curl -fsS http://localhost:9090/api/health` returns `{"status":"ok"}`.
- [ ] The migrated account can sign in and see all expected tabs.
- [ ] **Settings → Users** lists accounts and allows creating a Viewer/Analyst
      test account.
- [ ] A new or password-reset account is forced to change its password.
- [ ] **Settings → Audit** shows administrative events (for example user
      creation) and does not expose secrets.
- [ ] Saved searches appear for the migrated Admin and are not visible to other
      accounts.
- [ ] Existing reports and triage history are present.
- [ ] API clients authenticate with an active account and the required role.
- [ ] A backup of the upgraded `data/` directory is taken after verification.

