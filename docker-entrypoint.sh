#!/bin/bash
set -e

mkdir -p /app/data /app/configs

if [ ! -f /app/configs/searchterms.txt ]; then
    cp /app/searchterms.txt /app/configs/searchterms.txt 2>/dev/null || true
fi

# Account bootstrap and legacy auth-file migration are handled by the backend.
# Existing data/.credentials and data/.auth.json files are migrated once and
# then retired. A fresh install with no users logs the create-admin command.

nginx

cd /app
exec python3 main.py
