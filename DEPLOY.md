# Putting DUBI online

DUBI needs **HTTPS** to work on a phone: browsers only allow encryption keys, the camera, the microphone, push
notifications and the installable app on secure origins (`localhost` is the one exception).

There are two routes. Do **Trial first**, then **Production**.

## Trial: try it on your phone today (free, no domain)

Uses a temporary HTTPS address that points at the server on your laptop. Only for you and a few friends.

1. On your laptop start the server in a terminal:
   ```
   cd server
   set DUBI_HTTPS=1&& set DUBI_TRUST_PROXY=1&& node server.js        (Windows cmd)
   $env:DUBI_HTTPS="1"; $env:DUBI_TRUST_PROXY="1"; node server.js    (PowerShell)
   ```
   Login codes are printed in this terminal (there is no SMS provider yet).
2. In a second terminal install and run a tunnel. Cloudflare's is free and needs no account:
   ```
   winget install Cloudflare.cloudflared
   cloudflared tunnel --url http://localhost:3000
   ```
   It prints an address like `https://something-random.trycloudflare.com`. Open it on your phone.
3. Register with your number, type the code from the laptop terminal, then use the browser menu
   **Add to Home screen / Install app**. Allow notifications when asked. Test with a friend or a second browser.

Notes: the address changes each time you restart the tunnel, and a new address is a new "site", so you would
register again. The laptop must stay on. Push notifications only work after DUBI is installed to the Home Screen on iPhone.
Do not share the address publicly; anyone who has it can register.

## Production: a VPS with Docker (recommended)
1. Get a small server (1 vCPU / 1 GB is fine) and a domain; point an A record at the server. Open ports 80 and 443 only.
2. Install Docker and copy the project to the server (**never copy a `data` folder from your laptop**).
3. `cp .env.example .env`, then fill in `DUBI_DOMAIN` and your SMS provider (below). `.env` is git-ignored.
4. Check your settings, then start:
   ```
   docker compose run --rm --no-deps dubi node server/preflight.js
   docker compose up -d --build
   ```
   Caddy gets and renews the HTTPS certificate by itself. Accounts, ciphertext and files live in the `dubi-data` volume.
5. Check `https://your-domain/healthz` returns `{"ok":true}`, open the site on your phone and install it.

Layout expected by the Dockerfile: `server/` (server.js, store.js, auth.js, push.js, sms.js, preflight.js, package.json) and `client/` (everything else).

### Without Docker
```
cd server && npm install --omit=dev
NODE_ENV=production DUBI_HTTPS=1 DUBI_TRUST_PROXY=1 PORT=3000 node server.js
```
Put any HTTPS reverse proxy (Caddy, nginx) in front; it must pass WebSocket upgrades on `/ws`. Port 3000 must only be
reachable from the proxy (bind it to localhost or firewall it), because `DUBI_TRUST_PROXY=1` trusts forwarded IP headers.

## SMS login codes
With `NODE_ENV=production` (the Docker image sets it) the server **refuses to start without an SMS provider**, so codes can't leak into a log.

- Twilio: `DUBI_SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM` (or `TWILIO_MESSAGING_SERVICE_SID`).
- Africa's Talking: `DUBI_SMS_PROVIDER=africastalking`, `AT_USERNAME`, `AT_API_KEY`, optional `AT_SENDER_ID`. Username `sandbox` uses their test environment.
- Optional `DUBI_SMS_BRAND` (the name in the SMS, default DUBI).
- Private trial with no provider yet: set `DUBI_ALLOW_CONSOLE_OTP=1`; codes appear in `docker compose logs dubi`. Switch it off before real users.

Before launch, send yourself a code from a phone number in each country you expect users in; some countries require a registered sender ID.

## Email login codes (free)
People can sign in with a **phone number, an email address, or both**. Email codes are free to send:

- **Gmail (easiest):** turn on 2-step verification for the Gmail account, create an *App password* (Google Account, Security), then set
  `DUBI_MAIL_PROVIDER=smtp`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<app password>`, `DUBI_MAIL_FROM=you@gmail.com`.
  Gmail allows roughly 500 emails a day, which is plenty to start.
- **Brevo:** free plan with a daily allowance. Verify a sender address, then set `DUBI_MAIL_PROVIDER=brevo`, `BREVO_API_KEY`, `DUBI_MAIL_FROM`.
- **Nothing set:** on your laptop (not production) email codes print in the server terminal, like phone codes. In production the email option switches itself off and the login screen hides it.
- Use a dedicated mailbox, not your personal one, and keep the password only in `.env` or the terminal. Never commit it.
- Codes often land in spam the first time; the login screen tells people to check there.

## Push notifications
Nothing to configure: the server makes its own VAPID key on first start (kept in the data volume). Notifications say only
"New message" because the server can't read encrypted text. Optional: `DUBI_PUSH_SUBJECT=mailto:you@example.com`.
If you ever delete the data volume, phones re-subscribe at their next login.

## Before real users
- **Calls:** add a TURN server (coturn) and set `DUBI_TURN_URL` / `DUBI_TURN_SECRET`; without it some mobile networks can't connect.
- **Backups:** back up the data volume regularly and keep the copies private. Message bodies are ciphertext, but accounts, phone numbers and metadata are not.
- **Scale:** the JSON file store suits small groups; move to a real database before hundreds of users.
- **Never commit** `data/`, `.env` or backups (the `.gitignore` covers them). Keep the GitHub repo private unless you mean to publish the code.
- Read `SECURITY.md` for what the encryption does and doesn't cover.

## Updating
Copy the new files (or `git pull`), then `docker compose up -d --build`. The service worker is network-first, so users get the new version on their next load.