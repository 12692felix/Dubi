# DUBI (media + real calls)

    cd server
    npm install
    npm start          # http://localhost:3000 (serves ../client too)

Open it in two browsers, sign up with two phone numbers (the OTP is printed in the server
console), message each other, then use the 📞 / 🎥 buttons in the chat header.
"Use offline demo mode" on the login screen keeps the local-only demo with simulated calls.

## Calls across networks (TURN)
Calls are peer-to-peer. Behind strict NATs/firewalls they need a TURN relay (coturn).

    # /etc/turnserver.conf
    use-auth-secret
    static-auth-secret=CHANGE_ME
    realm=turn.example.com
    fingerprint
    # open UDP/TCP 3478, 5349 and the relay range 49152-65535

    # server env
    DUBI_TURN_URL=turn:turn.example.com:3478,turns:turn.example.com:5349
    DUBI_TURN_SECRET=CHANGE_ME
    DUBI_STUN=stun:stun.l.google.com:19302      # or "none"

Clients fetch /api/ice and get time-limited TURN credentials (6 h); the secret never leaves the server.
Browsers only allow camera/microphone on https:// or http://localhost.

Other env: PORT, DUBI_DB (file or `memory`), DUBI_ACCESS_TTL, DUBI_RING_MS (45000),
DUBI_DROP_GRACE_MS (15000), DUBI_FIXED_OTP (tests only), DUBI_CLIENT_DIR.

Security env (see SECURITY.md): DUBI_REQUIRE_E2EE (default 1; 0 allows legacy plaintext),
DUBI_HTTPS=1 (sends HSTS; use behind TLS), DUBI_TRUST_PROXY=1 (read client IP from X-Forwarded-For
behind a reverse proxy), DUBI_AUTH_IP_MAX (30 OTP requests / 10 min / IP), DUBI_API_IP_MAX (1200/min/IP),
DUBI_LOOKUP_MAX (60 phone lookups / hour / user).

Media: files are uploaded to the server (default `server/data/media/`, env `DUBI_MEDIA_DIR`), max 64 MB each.
Only the sender and the people a message was sent to can download a file. Back up `server/data/` (db.json + media/).


## Phone, install and deployment (Phase 13)
- On screens up to 760 px wide DUBI shows one pane at a time (chat list, then the conversation with a ← back button; the phone's Back gesture works too). Long-press a message or chat for its menu.
- It's an installable app (PWA): open it in Chrome/Edge/Safari and choose Install / Add to Home screen. The app shell opens offline from a service worker; messages still need a connection.
- Accessibility: keyboard navigation everywhere, skip link, focus rings, dialog focus trapping, screen-reader roles and live regions, reduced-motion support. Automated axe-core audit (WCAG A/AA) is clean.
- Going online: see DEPLOY.md (Docker + automatic HTTPS), `/healthz` for monitoring.
- Static files: only client assets are served; server code, `data/` and `node_modules` are never downloadable, even in the flat layout.

## Reactions, edits, delete for everyone (Phase 14)
Work between real accounts. They are sent as control messages inside the normal encrypted envelope (the server can't tell them from chat messages), only the author can edit or delete a message, and they reach your other devices and offline recipients.

## Real groups (Phase 15)
- Phase 16: real status updates (text, photo, video, views, delete) and polls for real accounts.
- Phase 17: Web Push wake-ups (no message content) and real SMS login codes (Twilio or Africa's Talking).
- Phase 18: sign in with phone, email, or both (separate code for each); free email codes via Gmail SMTP or Brevo; contacts by phone or email.
Create groups with real contacts (up to 24 people): names, admins, add/remove members, leave, announcement-only mode, reactions, edits, delete-for-everyone, photos and files. Everything is end-to-end encrypted; see SECURITY.md for how it works and its limits.