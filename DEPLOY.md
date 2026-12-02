# Putting DUBI online

DUBI needs **HTTPS** to work for real: browsers only allow the camera, microphone, encryption keys and the
installable app on secure origins (`localhost` is the one exception, which is why it works on your laptop).

## Option A: a VPS with Docker (recommended)
1. Get a small server (1 vCPU / 1 GB is fine to start) and a domain; point an A record at the server.
2. Install Docker, copy this project to the server, then:
   ```
   DUBI_DOMAIN=chat.example.com docker compose up -d
   ```
   Caddy gets and renews the HTTPS certificate by itself. Data (accounts, ciphertext, files) lives in the `dubi-data` volume.
3. Check `https://chat.example.com/healthz` returns `{"ok":true}`, open the site on your phone, and use the
   browser's **Install app / Add to Home screen**.

Layout expected by the Dockerfile: `server/` (server.js, store.js, auth.js, package.json) and `client/` (everything else).

## Option B: Node directly
```
cd server && npm install --omit=dev
DUBI_HTTPS=1 DUBI_TRUST_PROXY=1 PORT=3000 node server.js
```
Put any HTTPS reverse proxy (Caddy, nginx) in front. It must pass WebSocket upgrades on `/ws`.

## Before real users
- **Sign-in codes (OTP) are printed in the server log.** Plug in an SMS provider in `server.js` (the `request-otp` route) first; until then only people who can read the log can register.
- **Calls:** add a TURN server (coturn) and set `DUBI_TURN_URL` / `DUBI_TURN_SECRET`; without it some mobile networks can't connect.
- **Backups:** back up the data volume regularly; keep it private. Stored message bodies are ciphertext, but accounts and metadata are not.
- **Scale:** the JSON file store is for small groups. Move to a real database before hundreds of users.
- Read `SECURITY.md` for what the encryption does and doesn't cover.
- Not included: push notifications while the app is closed (needs a push service), and a native iOS/Android build.

## Updating
`git pull` (or copy new files), then `docker compose up -d --build`. The service worker is network-first, so users get the new version on their next load.