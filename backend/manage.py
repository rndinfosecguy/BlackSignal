#!/usr/bin/env python3
"""OS/container-level account bootstrap and recovery CLI.

Run inside the container, for example:

    docker compose exec app python3 manage.py create-admin --username admin
    docker compose exec app python3 manage.py reset-password --username admin

Passwords are read interactively with echo disabled, or from stdin for
automation. They are never accepted as command-line arguments and never
printed or logged.
"""

from __future__ import annotations

import argparse
import getpass
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import auth
import database


def _read_password(password_stdin: bool) -> str:
    if password_stdin:
        password = sys.stdin.readline().rstrip("\r\n")
        if not password:
            raise ValueError("Password from stdin is empty")
        return password
    first = getpass.getpass("Password: ")
    second = getpass.getpass("Confirm password: ")
    if first != second:
        raise ValueError("Passwords do not match")
    return first


def _require_valid_password(password: str) -> None:
    error = auth.password_policy_error(password)
    if error:
        raise ValueError(error)


def cmd_create_admin(args: argparse.Namespace) -> int:
    database.init_db()
    auth.ensure_auth_files()
    if database.get_user_by_username(args.username):
        print(f"User '{args.username}' already exists.", file=sys.stderr)
        return 1
    password = _read_password(args.password_stdin)
    _require_valid_password(password)
    hashed = auth.hash_password(password)
    try:
        user = database.create_user(
            args.username,
            hashed["password_hash"],
            hashed["password_salt"],
            hashed["password_iterations"],
            hashed["password_algorithm"],
            role="admin",
            active=True,
        )
    except ValueError as exc:
        print(f"Could not create admin: {exc}", file=sys.stderr)
        return 1
    database.log_admin_audit_event(
        "user.create",
        actor="manage.py",
        target_type="user",
        target_id=str(user["id"]),
        metadata={
            "username": user["username"],
            "role": "admin",
            "source": "cli",
        },
    )
    print(f"Created admin user '{args.username}'.")
    return 0


def cmd_reset_password(args: argparse.Namespace) -> int:
    database.init_db()
    auth.ensure_auth_files()
    user = database.get_user_by_username(args.username)
    if not user:
        print(f"User '{args.username}' not found.", file=sys.stderr)
        return 1
    password = _read_password(args.password_stdin)
    _require_valid_password(password)
    try:
        updated = auth.set_user_password(user["id"], password)
    except ValueError as exc:
        print(f"Could not reset password: {exc}", file=sys.stderr)
        return 1
    if not updated:
        print(f"Could not update user '{user['username']}'.", file=sys.stderr)
        return 1
    database.log_admin_audit_event(
        "user.password_reset",
        actor="manage.py",
        target_type="user",
        target_id=str(user["id"]),
        metadata={
            "username": user["username"],
            "source": "cli",
        },
    )
    print(f"Password reset for '{user['username']}'. Existing sessions were invalidated.")
    return 0


def cmd_prepare_purge(args: argparse.Namespace) -> int:
    """Preserve accounts and audit history before an offline DB purge."""
    if database.DB_PATH == ":memory:" or not os.path.exists(database.DB_PATH):
        print("Database not found; nothing to preserve.", file=sys.stderr)
        return 1
    marker = database.write_purge_preserve(pending_audit_events=[{
        "action": "index.offline_purge",
        "actor": args.actor or "purge.sh",
        "target_type": "index",
        "target_id": "offline-purge",
        "metadata": {"mode": "offline-purge"},
    }])
    print(f"Preserved accounts and audit history in {marker}.")
    return 0


def cmd_list_users(_args: argparse.Namespace) -> int:
    database.init_db()
    users = database.list_users()
    if not users:
        print("No users configured.")
        return 0
    print(f"{'ID':>4}  {'USERNAME':<24} {'ROLE':<8} {'ACTIVE':<7} {'LAST LOGIN'}")
    for user in users:
        print(
            f"{int(user['id']):>4}  {user['username']:<24} "
            f"{user['role']:<8} {'yes' if user['active'] else 'no':<7} "
            f"{user.get('last_login_at') or '-'}"
        )
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="BlackSignal account management")
    sub = parser.add_subparsers(dest="command", required=True)

    create = sub.add_parser("create-admin", help="Create an administrator account")
    create.add_argument("--username", required=True)
    create.add_argument("--password-stdin", action="store_true")
    create.set_defaults(func=cmd_create_admin)

    reset = sub.add_parser("reset-password", help="Reset a user's password and invalidate sessions")
    reset.add_argument("--username", required=True)
    reset.add_argument("--password-stdin", action="store_true")
    reset.set_defaults(func=cmd_reset_password)

    listing = sub.add_parser("list-users", help="List configured users")
    listing.set_defaults(func=cmd_list_users)

    preserve = sub.add_parser(
        "prepare-purge",
        help="Preserve accounts and audit history before an offline database purge",
    )
    preserve.add_argument("--actor", default="purge.sh")
    preserve.set_defaults(func=cmd_prepare_purge)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    try:
        return int(args.func(args))
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
