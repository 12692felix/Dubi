# DUBI security notes

## What is protected
- **Message content, file contents, file names, captions, shared contacts and reply quotes** are
  encrypted in the browser before sending. The server stores and relays only ciphertext
  (verified by tests: the DB and media folder contain no plaintext; WebSocket frames never carry it).
- Scheme: each device has an ECDH P-256 key pair (private key non-extractable, kept in IndexedDB, deleted on logout).
  A random AES-256-GCM key encrypts each message; that key is wrapped separately for every device of the
  recipient and of the sender (ECDH -> HKDF-SHA256 -> AES-GCM). Message id, sender and recipient are
  authenticated, so ciphertext can't be replayed into another chat or under another id.
- **Security code** (Contact info -> Encryption): 60 digits both people can compare. If a contact's keys change,
  a notice appears in the chat and any earlier "verified" mark stops applying.
- **Encrypted backup** (Settings): PBKDF2-SHA256 (600k iterations) + AES-GCM, `.dubibak` file. The only way a
  new device can read old messages.
- **Server hardening**: strict CSP (no inline scripts, no eval), nosniff, frame denial, no-referrer, permissions policy,
  rate limits (OTP, API, number lookups), no account enumeration, refresh-token rotation with reuse detection
  (a replayed old token revokes the session), WebSocket Origin check, server-enforced blocking (no delivery,
  presence, typing or calls), media access limited to the people in the chat, received metadata validated client-side.

## What is NOT protected (be honest with users)
- This is an educational design, **not the Signal protocol**: no forward secrecy, no post-compromise recovery,
  no per-message ratchet. A stolen device key reads that device's past and future messages.
- Trust on first use: the server could hand out a fake key for a new contact. Only comparing the security code
  detects that.
- Metadata is visible to the server: who talks to whom, when, message sizes, online/last-seen, call signalling.
  Call media is peer-to-peer WebRTC (DTLS-SRTP); a TURN relay sees only encrypted packets.
- Data on the device itself (localStorage chat cache, auth tokens) is plaintext at rest. Use a device lock.
  XSS would be the main client threat; the CSP is the safety net.
- A device added later cannot read old messages unless a backup is restored. Adding a device changes the security code.
- Status and polls are still local-only for real accounts and not E2E. Reactions, edits and delete-for-everyone are end-to-end encrypted, but "delete for everyone" is a request to the other person's app: it can't erase a copy they already saved, screenshotted or backed up, and the encrypted original stays on the server until your data is purged.
- OTP is printed to the server console (no SMS provider): real deployments need one, plus CAPTCHA/abuse controls.

## Groups (real accounts)
- The server has no concept of a group. Members keep a roster and admins sync it with encrypted snapshots; every group message is sent as a separate end-to-end envelope to each member (max 24 members).
- Because the server only sees one-to-one envelopes, it can't read group names, rosters or text. It can still infer a group exists from who receives messages at the same moment.
- Only admins can change the roster, name, description, roles or "who can send"; receivers verify this themselves and ignore forged snapshots, forged edits/deletes and messages from non-members.
- Weaker than a messenger with sender keys: every member is trusted to follow the rules for their own copy. A removed member keeps everything they already received, and a malicious admin can add anyone. Members also learn each other's numbers.
- Not yet for groups: calls, typing indicator, invite links, per-group disappearing messages.

## Before going live
1. Serve only over HTTPS and set `DUBI_HTTPS=1`; if behind a proxy set `DUBI_TRUST_PROXY=1`.
2. Run a TURN server (see README) and keep `DUBI_REQUIRE_E2EE` at 1.
3. Back up `server/data/`, keep it out of git, restrict file permissions.
4. Replace the JSON store with a real database before more than a handful of users.
5. Get an independent review before trusting this with anything sensitive.

## Test checklist (all passing: 73 security checks, 69 call checks)
CSP/headers; no inline execution (injected handlers and scripts blocked); XSS in names/messages/files;
no plaintext on server; tamper/replay/forged-sender rejection; stranger key wraps and IDOR refused;
multi-device and key-change flow; blocking; backup round trip and wrong passphrase; logout key deletion;
refresh reuse; WS origin; rate limits; demo mode.

## Status updates and polls (real accounts)

- A status update is sent as one end-to-end encrypted envelope per allowed contact (respecting your privacy mode; blocked contacts and people who are only group members are never included). The server sees nothing but ciphertext and routing.
- Photos/videos are encrypted on your device, uploaded once, and the key travels only inside each envelope.
- Views are small encrypted messages back to the poster, sent only if read receipts are on. Deleting sends an encrypted delete notice; only the original poster's notice is honoured.
- Receivers drop updates older than 24h, duplicates, and anything with hostile media metadata (mime and ids are sanitised).
- Poll votes are encrypted control messages carrying your full selection; receivers attribute votes to the verified sender, so nobody can vote for someone else.

## Push notifications and SMS login codes

- **Push carries no content.** Messages are end-to-end encrypted, so the server cannot read them and never puts text, names or counts in a push. It sends an empty, VAPID-signed wake-up; the app's service worker shows a generic "DUBI – New message". Nothing is sent to devices that are already connected, and wake-ups are throttled per device.
- A push subscription belongs to one login session: logging out, revoking the device, or a 404/410 from the push service deletes it.
- The push endpoint is supplied by the client, so the server only accepts public https endpoints (no localhost, private/link-local addresses, credentials in the URL, or non-443 ports) and re-checks DNS before every send, to prevent SSRF.
- **SMS codes** are sent by Twilio or Africa's Talking, chosen with `DUBI_SMS_PROVIDER`. Credentials come only from environment variables. Codes are never logged when a provider is set, and a provider failure is hidden from the caller so numbers can't be enumerated.
- With `NODE_ENV=production` the server refuses to start without an SMS provider (override only with `DUBI_ALLOW_CONSOLE_OTP=1`), so codes can't silently end up in a log.
- Limitation: the server can't see which chats you muted, so a muted chat can still cause a generic wake-up.

## Signing in with phone, email, or both

- An account can have a phone number, an email address, or both. Each address you give is proven with **its own code**; one code is never sent to two places, because that would let a person claim someone else's phone number by reading the code in their own inbox.
- Signing in with both attaches the newly proven address to the account. If the two belong to different accounts nothing is merged (409).
- Email addresses are private: other people never receive them, only the owner does. Contacts can be added by phone or by email; a lookup returns just the name and profile.
- Email addresses are validated strictly (no spaces, quotes, line breaks or multiple addresses), so they can't be used to inject email headers or send codes to extra recipients.
- Codes are 6 digits, last 5 minutes, allow 5 attempts, are limited per address and per IP, and are checked together so a failed attempt on one never uses up the other.
- Known limits: an email address can be easier to obtain than a phone number, so email-only accounts are weaker proof of identity; there is no screen yet for adding or changing an address after sign-in (sign in with both to link one).