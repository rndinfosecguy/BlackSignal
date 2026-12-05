# Authentication

BlackSignal creates credentials on first boot and stores them in `data/.credentials`.

The browser uses a signed session cookie. API clients can also use HTTP Basic authentication.

## First boot

The entrypoint prints the generated credentials to the container logs and writes them to:

```text
data/.credentials
```

With `docker compose up -d`, the banner is not shown in the terminal. Read it with:

```bash
docker compose logs app
cat data/.credentials
```

The file contains:

```text
URL:      http://localhost:9090
Username: admin
Password: <generated>
```

The password hash is stored in `data/.auth.json`. The signing secret is stored in
`data/.auth_secret`.

## Fixed credentials

Set credentials under `environment` in `docker-compose.yml`:

```yaml
environment:
  - AUTH_USER=admin
  - AUTH_PASSWORD=your-password
```

A non-empty `AUTH_USER` or `AUTH_PASSWORD` overrides the stored credentials on every start. Changing either:

- rewrites `data/.credentials`
- removes `data/.auth.json` so the hash is regenerated
- removes `data/.auth_secret`, invalidating existing sessions

Leave `AUTH_PASSWORD` unset to keep the generated password.

Set it in `docker-compose.yml`. A Dockerfile `ENV` also works, but Compose is clearer and easier to change.

## Reset a forgotten password

Set `AUTH_PASSWORD` and restart, or remove the auth files while keeping the database:

```bash
docker compose down
rm -f data/.credentials data/.auth.json data/.auth_secret
docker compose up -d --force-recreate
cat data/.credentials
```

Do not delete `data/pastes.db`. Only the auth files need to be removed.

## Sessions and cookies

- Session lifetime defaults to 7 days.
- `AUTH_SESSION_DAYS` changes the lifetime.
- `AUTH_COOKIE_SECURE=true` marks the session cookie secure when serving over HTTPS.

The credentials file, auth hash and signing secret are never sent to the browser.

## Network exposure

The Compose port binds to `127.0.0.1` by default. Authentication protects the app, but do not expose it remotely without a strong password, firewall rules and HTTPS. See [Network exposure](installation.md#network-exposure).
