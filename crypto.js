// =============================================
// DUBI - crypto.js  (Phase 12: end-to-end encryption, Web Crypto API)
//
// WHAT THIS IS: an educational E2EE scheme. Each device (= login session) owns an ECDH P-256 key pair; the
// private key is generated here and never leaves the browser (stored non-extractable in IndexedDB).
// A message is encrypted once with a random AES-256-GCM key; that key is "wrapped" separately for every
// device of the recipient and of the sender (ECDH + HKDF -> AES-GCM). The server only relays ciphertext.
//
// WHAT THIS IS NOT: the Signal protocol. There is no forward secrecy / ratcheting, no pre-key
// authentication, and keys are trusted on first use (you can compare "security codes" to verify).
// For a production app use libsignal. See SECURITY.md.
//
// Also here: AES-GCM file encryption, the 60-digit security code, and password-encrypted backups.
// =============================================

const E2E = { ready: false, unavailable: !(window.crypto && crypto.subtle), priv: null, pubJwk: null, deviceId: null, peers: new Map() };
const E2E_DB = 'dubi_keys';
const E2E_STORE = 'keys';
const _enc = new TextEncoder(), _dec = new TextDecoder();

// ---------- encoding ----------
function e2eB64(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function e2eUnb64(str) {
    const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
}
const e2eRandom = (n) => crypto.getRandomValues(new Uint8Array(n));
async function e2eSha256Hex(text) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', _enc.encode(text)))).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------- key storage (IndexedDB keeps the non-extractable CryptoKey object itself) ----------
function e2eDb() {
    return new Promise((resolve, reject) => {
        const r = indexedDB.open(E2E_DB, 1);
        r.onupgradeneeded = () => r.result.createObjectStore(E2E_STORE);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    });
}
async function e2eDbOp(mode, fn) {
    const db = await e2eDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(E2E_STORE, mode), req = fn(tx.objectStore(E2E_STORE));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
    });
}
const e2eLoad = (k) => e2eDbOp('readonly', s => s.get(k));
const e2eSave = (k, v) => e2eDbOp('readwrite', s => s.put(v, k));
const e2eDelete = (k) => e2eDbOp('readwrite', s => s.delete(k));

function e2eSessionId() {
    try { return JSON.parse(atob(NET.auth.accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sid; } catch (e) { return NET.auth.sessionId; }
}

// Called once per connection (before syncing): loads or creates this device's key pair and registers the PUBLIC half.
async function e2eInit() {
    if (!NET.real || E2E.ready) return;
    if (E2E.unavailable) throw new Error('Encryption needs a secure context (https:// or http://localhost)');
    const sid = e2eSessionId(), keyId = NET.auth.user.id + ':' + sid;
    let rec = await e2eLoad(keyId);
    if (!rec) {
        const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
        const j = await crypto.subtle.exportKey('jwk', kp.publicKey);
        rec = { priv: kp.privateKey, pub: { kty: j.kty, crv: j.crv, x: j.x, y: j.y } };
        await e2eSave(keyId, rec);
    }
    E2E.priv = rec.priv; E2E.pubJwk = rec.pub; E2E.deviceId = sid;
    await netApi('POST', '/api/keys', { publicKey: rec.pub });
    E2E.ready = true;
}
async function e2eForget() {   // on logout: the private key dies with the session
    try { await e2eDelete(NET.auth.user.id + ':' + e2eSessionId()); } catch (e) { /* ignore */ }
    E2E.ready = false; E2E.priv = null; E2E.peers.clear();
}

// ---------- other people's devices ----------
const e2eImportPub = (jwk) => crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
const e2ePubString = (jwk) => jwk.x + '.' + jwk.y;

async function e2eDevices(userId, force) {
    const c = E2E.peers.get(userId);
    if (!force && c && Date.now() - c.at < 5 * 60 * 1000) return c;
    const d = await netApi('GET', '/api/keys/' + encodeURIComponent(userId));
    const devices = {};
    for (const x of d.devices) devices[x.deviceId] = { jwk: x.publicKey, key: await e2eImportPub(x.publicKey) };
    const fp = await e2eSha256Hex(Object.values(devices).map(x => e2ePubString(x.jwk)).sort().join('|'));
    const entry = { at: Date.now(), devices, fp };
    E2E.peers.set(userId, entry);
    e2eCheckKeyChange(userId, fp);
    return entry;
}

function e2eStoreGet(name) { try { return JSON.parse(localStorage.getItem(name + '_' + NET.auth.user.id)) || {}; } catch (e) { return {}; } }
function e2eStoreSet(name, v) { try { localStorage.setItem(name + '_' + NET.auth.user.id, JSON.stringify(v)); } catch (e) { /* ignore */ } }

// trust on first use: tell the user when a contact's keys change
function e2eCheckKeyChange(userId, fp) {
    if (userId === NET.auth.user.id) return;
    const seen = e2eStoreGet('dubi_e2e_seen');
    if (seen[userId] && seen[userId] !== fp) {
        const chat = getChat(userId);
        if (chat) addSystemMessage(chat, `🔒 ${chat.name}'s security code changed (they added or removed a device). Verify it in contact info.`);
    }
    if (seen[userId] !== fp) { seen[userId] = fp; e2eStoreSet('dubi_e2e_seen', seen); }
}

// ---------- messages ----------
async function e2eWrapKey(theirPub, senderDev, recipientDev) {
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirPub }, E2E.priv, 256);
    const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: _enc.encode('dubi-e2e-v1'), info: _enc.encode(senderDev + '|' + recipientDev) },
        hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// body: any JSON (text, media items with their file keys, contact, reply).  Returns the envelope the server relays.
async function e2eEncrypt(toUserId, msgId, body) {
    if (!E2E.ready) throw new Error('e2e_not_ready');
    const me = NET.auth.user.id;
    const [peer, mine] = await Promise.all([e2eDevices(toUserId), e2eDevices(me)]);
    if (!Object.keys(peer.devices).length) throw new Error('peer_has_no_keys');
    const targets = Object.entries(peer.devices).concat(Object.entries(mine.devices).filter(([id]) => id !== E2E.deviceId));
    const K = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const iv = e2eRandom(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: _enc.encode(`${msgId}|${me}|${toUserId}`) }, K, _enc.encode(JSON.stringify(body)));
    const raw = await crypto.subtle.exportKey('raw', K);
    const keys = {};
    for (const [dev, d] of targets) {
        const wk = await e2eWrapKey(d.key, E2E.deviceId, dev), wiv = e2eRandom(12);
        keys[dev] = { iv: e2eB64(wiv), w: e2eB64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: wiv, additionalData: _enc.encode(msgId) }, wk, raw)) };
    }
    return { v: 1, from: E2E.deviceId, iv: e2eB64(iv), ct: e2eB64(ct), keys };
}

// d: server payload {id, from, to, enc}. Returns the body, or null if it can't be decrypted / was tampered with.
async function e2eDecrypt(d) {
    try {
        const env = d.enc, w = env.keys && env.keys[E2E.deviceId];
        if (!w) return null;
        let sender = (await e2eDevices(d.from)).devices[env.from];
        if (!sender) sender = (await e2eDevices(d.from, true)).devices[env.from];
        if (!sender) return null;
        const wk = await e2eWrapKey(sender.key, env.from, E2E.deviceId);
        const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: e2eUnb64(w.iv), additionalData: _enc.encode(d.id) }, wk, e2eUnb64(w.w));
        const K = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: e2eUnb64(env.iv), additionalData: _enc.encode(`${d.id}|${d.from}|${d.to}`) }, K, e2eUnb64(env.ct));
        return JSON.parse(_dec.decode(pt));
    } catch (e) { return null; }
}

// ---------- files ----------
async function e2eEncryptFile(blob) {
    const K = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']), iv = e2eRandom(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, K, await blob.arrayBuffer());
    return { cipher: new Blob([ct], { type: 'application/octet-stream' }), key: e2eB64(await crypto.subtle.exportKey('raw', K)), iv: e2eB64(iv) };
}
async function e2eDecryptFile(buf, keyB64, ivB64) {
    const K = await crypto.subtle.importKey('raw', e2eUnb64(keyB64), 'AES-GCM', false, ['decrypt']);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: e2eUnb64(ivB64) }, K, buf);
}

// ---------- security code (compare it with your contact, in person or over a call) ----------
async function e2eSafetyNumber(peerId) {
    const me = NET.auth.user.id;
    const [a, b] = await Promise.all([e2eDevices(me, true), e2eDevices(peerId, true)]);
    const ids = [a.fp, b.fp].sort();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-512', _enc.encode('dubi-safety-v1|' + ids.join('|'))));
    const groups = [];
    for (let i = 0; i < 12; i++) {
        const n = ((hash[i * 4] << 24) | (hash[i * 4 + 1] << 16) | (hash[i * 4 + 2] << 8) | hash[i * 4 + 3]) >>> 0;
        groups.push(String(n % 100000).padStart(5, '0'));
    }
    return groups;
}
function e2eIsVerified(peerId, code) { return e2eStoreGet('dubi_e2e_verified')[peerId] === code; }
function e2eSetVerified(peerId, code, on) { const v = e2eStoreGet('dubi_e2e_verified'); if (on) v[peerId] = code; else delete v[peerId]; e2eStoreSet('dubi_e2e_verified', v); }

// ---------- password-encrypted backup ----------
const BACKUP_ITER = 600000;
async function e2eBackupKey(pass, salt, iter) {
    const base = await crypto.subtle.importKey('raw', _enc.encode(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function e2eBackupEncrypt(obj, pass) {
    const salt = e2eRandom(16), iv = e2eRandom(12), key = await e2eBackupKey(pass, salt, BACKUP_ITER);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, _enc.encode(JSON.stringify(obj)));
    return JSON.stringify({ app: 'dubi-backup', v: 1, kdf: 'PBKDF2-SHA256', iter: BACKUP_ITER, salt: e2eB64(salt), iv: e2eB64(iv), ct: e2eB64(ct) });
}
async function e2eBackupDecrypt(text, pass) {
    let f; try { f = JSON.parse(text); } catch (e) { throw new Error('not_a_backup'); }
    if (!f || f.app !== 'dubi-backup' || f.v !== 1 || !f.salt || !f.iv || !f.ct || !(f.iter >= 100000 && f.iter <= 5000000)) throw new Error('not_a_backup');
    try {
        const key = await e2eBackupKey(pass, e2eUnb64(f.salt), f.iter);
        return JSON.parse(_dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: e2eUnb64(f.iv) }, key, e2eUnb64(f.ct))));
    } catch (e) { throw new Error('wrong_passphrase'); }
}