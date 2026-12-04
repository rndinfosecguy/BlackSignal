#!/bin/bash
set -e

CRED_FILE="/app/data/.credentials"
AUTH_URL="${PUBLIC_URL:-http://localhost:9090}"

mkdir -p /app/data /app/configs

if [ ! -f /app/configs/searchterms.txt ]; then
    cp /app/searchterms.txt /app/configs/searchterms.txt 2>/dev/null || true
fi

# Credentials are created on first boot. A non-empty AUTH_USER/AUTH_PASSWORD
# overrides the stored credentials on every start, which makes changing them in
# docker-compose.yml actually work. The backend derives a password hash from
# this file into /app/data/.auth.json on startup.
credentials_changed=0
if [ ! -f "$CRED_FILE" ]; then
    AUTH_USER="${AUTH_USER:-admin}"
    AUTH_PASS="${AUTH_PASSWORD:-$(openssl rand -base64 12)}"
    credentials_changed=1
else
    current_user=$(sed -n 's/^Username:[[:space:]]*//p' "$CRED_FILE" | head -n1)
    current_pass=$(sed -n 's/^Password:[[:space:]]*//p' "$CRED_FILE" | head -n1)
    AUTH_USER="${AUTH_USER:-${current_user:-admin}}"
    AUTH_PASS="${AUTH_PASSWORD:-$current_pass}"
    if [ "$AUTH_USER" != "$current_user" ] || [ "$AUTH_PASS" != "$current_pass" ]; then
        credentials_changed=1
    fi
fi

if [ "$credentials_changed" -eq 1 ]; then
    umask 077
    echo "URL:     $AUTH_URL" > "$CRED_FILE"
    echo "Username: $AUTH_USER" >> "$CRED_FILE"
    echo "Password: $AUTH_PASS" >> "$CRED_FILE"
    umask 022

    # Force the backend to re-derive the hash, and invalidate old sessions.
    rm -f /app/data/.auth.json /app/data/.auth_secret

    INNER=46
    printf -v BORDER '─%.0s' $(seq 1 $INNER)
    echo "┌${BORDER}┐"
    printf "│  %-42s  │\n" "BlackSignal Web App Credentials"
    printf "│  %-42s  │\n" ""
    printf "│  %-42s  │\n" "URL:     $AUTH_URL"
    printf "│  Username: %-32s  │\n" "$AUTH_USER"
    printf "│  Password: %-32s  │\n" "$AUTH_PASS"
    echo "└${BORDER}┘"
    echo ""
else
    echo "Using existing credentials from $CRED_FILE"
fi

nginx

cd /app
exec python3 main.py
