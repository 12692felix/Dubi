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

Media: files are uploaded to the server (default `server/data/media/`, env `DUBI_MEDIA_DIR`), max 64 MB each.
Only the sender and the people a message was sent to can download a file. Back up `server/data/` (db.json + media/).