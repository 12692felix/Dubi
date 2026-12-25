<div align="center">

# DUBI

### Private messaging, built from scratch.
**End-to-end encrypted chats, calls, groups and status updates in a single installable web app. No framework, no build step, no tracking.**

![Status](https://img.shields.io/badge/status-beta-D32F2F)
![Node](https://img.shields.io/badge/node-%E2%89%A518-339933)
![Frontend](https://img.shields.io/badge/frontend-vanilla%20JS-F7DF1E)
![Zero Build](https://img.shields.io/badge/build-none-4CAF50)
![PWA](https://img.shields.io/badge/installable-PWA-5A0FC8)
![WebSocket](https://img.shields.io/badge/realtime-WebSocket-1E88E5)
![WebRTC](https://img.shields.io/badge/calls-WebRTC-FF6F00)
![Responsive](https://img.shields.io/badge/responsive-yes-4CAF50)
![E2EE](https://img.shields.io/badge/encryption-ECDH%20%2B%20AES--GCM-2E7D32)

</div>

---

## What is DUBI?

DUBI is a full-featured messenger in the spirit of the apps you use every day, designed around one rule: **the server should never be able to read your messages.**

It runs as a small Node.js server and a plain HTML, CSS and JavaScript client. There is nothing to compile and nothing to bundle. You can read every line, run it on your own machine, and put it on your own domain.

> DUBI is an independent project with its own name and branding. It is not affiliated with, or endorsed by, any other messaging service.

## Highlights

| | |
|---|---|
| **Private by design** | Messages, files, reactions, edits, polls and status updates are encrypted on your device. The server stores only ciphertext. |
| **Real-time chat** | Delivery ticks, read receipts, typing indicators, replies, reactions, edit, and delete for everyone. |
| **Voice and video calls** | Peer-to-peer WebRTC with optional TURN relay for strict networks. |
| **Groups** | Up to 24 members, admins, roles, announcement-only mode, member add and remove, leave. |
| **Status updates** | Text, photo and video stories for 24 hours, with a privacy mode and view receipts. |
| **Polls** | Single or multiple choice, in chats and groups, with votes attributed to the verified sender. |
| **Sign in your way** | Phone number, email address, or both. Each address is proven with its own code. |
| **Push notifications** | Content-free wake-ups: the notification says "New message" and nothing more. |
| **Installable** | Add it to your home screen. Works as one pane on phones, two on desktop. |
| **Accessible** | Keyboard navigation, screen-reader roles, reduced-motion support, clean axe-core audit. |

## Security model

- **End-to-end encryption.** Each device holds its own ECDH P-256 key. Every message gets a fresh AES-GCM key, wrapped separately for each recipient device. Files are encrypted before upload.
- **Safety numbers** let two people confirm they are talking to who they think they are.
- **Encrypted backups** you can restore on a new device.
- **Hardened server.** Short-lived JWTs with rotating refresh tokens, one session per device, rate limits on every sensitive route, strict CSP and security headers, and a static-file allowlist so server code and data can never be downloaded.
- **Hostile-input safe.** Everything a client receives is validated and sanitised before it is used.
- **Honest limits.** Metadata such as who talks to whom and when is visible to the server. DUBI has not had an independent security audit. Read [`SECURITY.md`](SECURITY.md) for exactly what is and isn't protected.

## Quick start

```bash
cd server
npm install
npm start            # http://localhost:3000
```

Open it in two browsers and sign up with two different phone numbers or email addresses. In development the sign-in codes are printed in the server terminal. Add each other as a contact and start talking. Use the phone and video buttons in the chat header to call.

Want the local-only demo? Choose **Use offline demo mode** on the login screen.

## Try it on your phone

Browsers need HTTPS for encryption, camera, microphone and install. For a quick trial, expose your local server through a tunnel (for example `cloudflared tunnel --url http://localhost:3000`), open the address on your phone and choose **Add to Home screen**. For a permanent setup, use Docker with automatic HTTPS. Both are walked through in [`DEPLOY.md`](DEPLOY.md).

## Architecture

```
┌──────────────────────┐      HTTPS + WebSocket       ┌─────────────────────────┐
│  Client (vanilla JS) │ ───────────────────────────▶ │  Node server            │
│  • E2EE (WebCrypto)  │      ciphertext only         │  • auth (OTP, JWT)      │
│  • IndexedDB keys    │ ◀─────────────────────────── │  • routing, presence    │
│  • PWA + service     │                              │  • encrypted media      │
│    worker            │                              │  • push wake-ups        │
└──────────┬───────────┘                              └─────────────────────────┘
           │  WebRTC (audio/video), TURN when needed
           ▼
     the other person
```

- **Client:** `index.html`, `style.css` and plain JS modules (chat, groups, status, calls, crypto, networking). No build step.
- **Server:** one Node process with `ws`, a JSON file store, and small modules for email, SMS and push.
- **Control messages** (reactions, edits, deletes, votes) travel inside normal encrypted envelopes, so the server cannot tell them from chat.

## Configuration

Everything is set by environment variables. The most useful ones:

| Variable | Purpose |
|---|---|
| `DUBI_SMS_PROVIDER` | `twilio` or `africastalking` for texted login codes |
| `DUBI_MAIL_PROVIDER` | `smtp` (e.g. Gmail app password) or `brevo` for free emailed codes |
| `DUBI_TURN_URL`, `DUBI_TURN_SECRET` | TURN relay for calls across strict networks |
| `DUBI_HTTPS`, `DUBI_TRUST_PROXY` | Production behind an HTTPS proxy |
| `DUBI_DB`, `DUBI_MEDIA_DIR` | Where data and files are stored |

Run `node server/preflight.js` before going live to catch risky settings. Full list in [`DEPLOY.md`](DEPLOY.md) and `.env.example`.

## Roadmap

- [ ] Group voice and video calls
- [ ] Disappearing messages and profile sync for real accounts
- [ ] Add or change phone and email after sign-in
- [ ] Real database in place of the JSON file store
- [ ] Multi-device linking
- [ ] Account deletion, reporting and abuse tools
- [ ] Independent security review

## Project documents

- [`SECURITY.md`](SECURITY.md): the encryption design, what the server can see, and known limits
- [`DEPLOY.md`](DEPLOY.md): phone trial, production with Docker, SMS, email, push
- `.env.example`: every setting, with comments

## A note on your data

Never commit the `data/` folder, `.env`, or backups. They are listed in `.gitignore` for a reason: they hold accounts, phone numbers and encrypted files. Keep your repository private unless you intend to publish the code.

---

<div align="center">
Built with care, one phase at a time.
</div>
