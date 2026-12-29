'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const { WebSocketServer } = require('ws');
const { openStore } = require('./store');
const A = require('./auth');

const PORT = +process.env.PORT || 3000;
// Find the client: env override, then ../client (recommended layout), then this same folder (flat layout)
const CLIENT_DIR = (() => {
    const candidates = [process.env.DUBI_CLIENT_DIR, path.join(__dirname, '..', 'client'), __dirname, process.cwd()].filter(Boolean).map(p => path.resolve(p));
    return candidates.find(d => fs.existsSync(path.join(d, 'index.html'))) || candidates[1];
})();
const DB_FILE = process.env.DUBI_DB === 'memory' ? null : (process.env.DUBI_DB || path.join(__dirname, 'data', 'db.json'));
const ACCESS_TTL = +process.env.DUBI_ACCESS_TTL || 15 * 60;       // seconds
const MAX_TEXT = 4096;
const REQUIRE_E2EE = process.env.DUBI_REQUIRE_E2EE !== '0';      // refuse plaintext messages (on by default)
const TRUST_PROXY = process.env.DUBI_TRUST_PROXY === '1';        // read the client IP from X-Forwarded-For (only behind your own proxy!)
const HTTPS = process.env.DUBI_HTTPS === '1';                    // send HSTS (when TLS is terminated in front of this server)
const AUTH_IP_MAX = +process.env.DUBI_AUTH_IP_MAX || 30;         // OTP requests / verifications per IP per 10 min
const API_IP_MAX = +process.env.DUBI_API_IP_MAX || 1200;         // all REST calls per IP per minute
const LOOKUP_MAX = +process.env.DUBI_LOOKUP_MAX || 60;           // phone / key lookups per user per hour (stops number harvesting)
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const MEDIA_DIR = path.resolve(process.env.DUBI_MEDIA_DIR || path.join(__dirname, 'data', 'media'));
fs.mkdirSync(MEDIA_DIR, { recursive: true });
const RING_MS = +process.env.DUBI_RING_MS || 45000;       // how long a call rings before it counts as missed
const DROP_GRACE_MS = +process.env.DUBI_DROP_GRACE_MS || 15000;  // signalling socket may vanish this long mid-call
const UNREACHABLE_MS = 3000;                              // callee has no connected device: "ring" briefly, then missed
const STUN = process.env.DUBI_STUN === undefined ? 'stun:stun.l.google.com:19302' : process.env.DUBI_STUN;
const TURN_URL = process.env.DUBI_TURN_URL || '';          // e.g. turn:turn.example.com:3478,turns:turn.example.com:5349
const TURN_SECRET = process.env.DUBI_TURN_SECRET || '';    // coturn static-auth-secret
const TURN_USER = process.env.DUBI_TURN_USER || '';        // hosted relay with fixed credentials (Metered / Open Relay, Cloudflare...)
const TURN_PASS = process.env.DUBI_TURN_PASS || '';

const store = openStore(DB_FILE);
const db = store.db;
db.media = db.media || {};   // id -> {id, owner, size, mime, ts, allowed:[userIds]}
const sms = require('./sms').createSms(process.env);
if (!sms.real && process.env.NODE_ENV === 'production' && !process.env.DUBI_FIXED_OTP && process.env.DUBI_ALLOW_CONSOLE_OTP !== '1') {
    console.error('Refusing to start: NODE_ENV=production but no SMS provider is set (DUBI_SMS_PROVIDER). Login codes would only be printed in the log.'); process.exit(1);
}
const mailer = require('./mailer').createMailer(process.env);
// Email sign-in is on when an email provider is set, or (development/trial) when codes may be printed. In production without a provider it switches itself off.
const EMAIL_LOGIN = process.env.DUBI_EMAIL_LOGIN !== '0' && (mailer.real || process.env.NODE_ENV !== 'production' || process.env.DUBI_ALLOW_CONSOLE_OTP === '1');
if (!EMAIL_LOGIN && process.env.DUBI_EMAIL_LOGIN !== '0') console.log('Email sign-in is OFF (no DUBI_MAIL_PROVIDER in production).');
const push = require('./push');
push.ensureKeys(db);
const PUSH_LOCAL = process.env.DUBI_PUSH_ALLOW_LOCAL === '1';          // tests only: lets the push endpoint be http://127.0.0.1
const PUSH_SUBJECT = process.env.DUBI_PUSH_SUBJECT || 'mailto:admin@localhost';
const otp = A.createOtpManager({ fixed: process.env.DUBI_FIXED_OTP, maxRequests: +process.env.DUBI_OTP_MAX || 5 });

// ---------- helpers ----------
const sockets = new Map(); // userId -> Set<ws>
const publicUser = u => ({ id: u.id, phone: u.phone || '', name: u.name, about: u.about });          // email is private: only its owner ever receives it
const selfUser = u => Object.assign(publicUser(u), { email: u.email || '', privacy: u.privacy });
const isOnline = id => !!(sockets.get(id) && sockets.get(id).size);

function json(res, code, obj) {
    const s = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(s);
}
function readBody(req) {
    return new Promise((resolve, reject) => {
        let n = 0; const chunks = [];
        req.on('data', c => { n += c.length; if (n > 64 * 1024) { reject(new Error('too_large')); req.destroy(); } else chunks.push(c); });
        req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch (e) { reject(new Error('bad_json')); } });
        req.on('error', reject);
    });
}
function authUser(req) {
    const h = req.headers.authorization || '';
    return authToken(h.startsWith('Bearer ') ? h.slice(7) : '');
}
function authToken(token) {
    const p = A.verifyJwt(token, db.secret);
    if (!p) return null;
    const s = db.sessions[p.sid], u = db.users[p.sub];
    if (!s || !u || s.userId !== u.id) return null;   // logged-out sessions die immediately
    return { user: u, session: s };
}
function issueTokens(user, session) {
    const refresh = session.id + '.' + A.newId(24);
    session.prevRefreshHash = session.refreshHash; session.rotatedAt = Date.now();   // remembered to spot a stolen, replayed token
    session.refreshHash = A.sha256(refresh);
    session.lastUsed = Date.now();
    store.save();
    return {
        accessToken: A.signJwt({ sub: user.id, sid: session.id }, db.secret, ACCESS_TTL),
        refreshToken: refresh,
        expiresIn: ACCESS_TTL
    };
}
// ---------- hardening ----------
function clientIp(req) {
    if (TRUST_PROXY) { const x = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (x) return x; }
    return req.socket.remoteAddress || '?';
}
const buckets = new Map();
function limit(key, max, ms) {
    const now = Date.now(); let b = buckets.get(key);
    if (!b || b.reset < now) { b = { n: 0, reset: now + ms }; buckets.set(key, b); }
    return ++b.n <= max;
}
setInterval(() => { const now = Date.now(); buckets.forEach((b, k) => { if (b.reset < now) buckets.delete(k); }); }, 60000).unref();

function securityHeaders(req, res) {
    const host = /^[\w.:\[\]-]{1,100}$/.test(req.headers.host || '') ? req.headers.host : 'localhost';
    res.setHeader('Content-Security-Policy', [
        "default-src 'none'",
        "script-src 'self'",                                   // no inline scripts, no eval: injected markup cannot run code
        "style-src-elem 'self' https://fonts.googleapis.com",
        "style-src-attr 'unsafe-inline'",                      // style="" attributes only (no <style> injection)
        "font-src https://fonts.gstatic.com",
        "img-src 'self' data: blob:",
        "media-src 'self' blob: data:",
        `connect-src 'self' ws://${host} wss://${host}`,
        "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "manifest-src 'self'", "worker-src 'self'"
    ].join('; '));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (HTTPS) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
const isBlocked = (blockerId, otherId) => { const u = db.users[blockerId]; return !!(u && Array.isArray(u.blocked) && u.blocked.includes(otherId)); };
const eitherBlocked = (a, b) => isBlocked(a, b) || isBlocked(b, a);

function clean(s, max) { return typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : ''; }

// ---------- messaging ----------
function sendTo(userId, obj, except) {
    const set = sockets.get(userId); if (!set) return;
    const s = JSON.stringify(obj);
    set.forEach(ws => { if (ws !== except && ws.readyState === 1) ws.send(s); });
}
// A message as one particular device may see it. Encrypted messages carry only the key wrap meant for that device.
function msgPayload(m, sid) {
    const base = { t: 'msg', id: m.id, seq: m.seq, from: m.from, to: m.to, fromUser: publicUser(db.users[m.from]), ts: m.ts };
    if (m.enc) {
        const w = m.enc.keys[sid];
        if (!w) return null;                            // this device can't read it
        return Object.assign(base, { enc: { v: 1, from: m.enc.from, iv: m.enc.iv, ct: m.enc.ct, keys: { [sid]: w } } });
    }
    return Object.assign(base, { text: m.text, media: m.media, contact: m.contact, reply: m.reply });   // legacy plaintext messages
}
function sendMsgTo(userId, m, extra, exceptWs) {
    const set = sockets.get(userId); if (!set) return;
    set.forEach(ws => {
        if (ws === exceptWs || ws.readyState !== 1) return;
        const p = msgPayload(m, ws.sessionId); if (p) ws.send(JSON.stringify(Object.assign(p, extra || {})));
    });
}
// status as the sender is allowed to see it
function visibleStatus(m) { return (m.status === 'read' && !m.receipt) ? 'delivered' : m.status; }

function deliverPending(userId, ws) {
    Object.values(db.messages).forEach(m => {
        if (m.to !== userId || m.status !== 'sent' || m.blocked) return;
        const p = msgPayload(m, ws.sessionId); if (p && ws.readyState === 1) ws.send(JSON.stringify(p));
    });
}
function peersOf(userId) {
    const set = new Set();
    Object.values(db.messages).forEach(m => { if (m.from === userId) set.add(m.to); else if (m.to === userId) set.add(m.from); });
    return set;
}
function presenceFor(viewer, subject) {
    const hidden = viewer.privacy.lastSeen === 'nobody' || subject.privacy.lastSeen === 'nobody' || eitherBlocked(viewer.id, subject.id);
    return { t: 'presence', user: subject.id, online: hidden ? false : isOnline(subject.id), lastSeen: hidden ? null : (subject.lastSeen || null), hidden };
}
function broadcastPresence(user) {
    peersOf(user.id).forEach(pid => { const p = db.users[pid]; if (p) sendTo(pid, presenceFor(p, user)); });
}

const MEDIA_KINDS = new Set(['image', 'video', 'audio', 'doc']);
const MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,100}$/i;
const THUMB_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/;
const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v)) ? Math.min(hi, Math.max(lo, v)) : undefined;

// Only metadata the server can vouch for is relayed: file facts come from the stored upload, and the sender must own (or have received) every file.
function sanitizeMedia(items, userId) {
    if (!Array.isArray(items) || !items.length || items.length > 30) return null;
    const out = [];
    for (const it of items) {
        if (!it || typeof it !== 'object') return null;
        const rec = db.media[it.mid];
        if (!rec || !rec.allowed.includes(userId) || !MEDIA_KINDS.has(it.kind)) return null;
        const o = { mid: rec.id, kind: it.kind, name: clean(it.name, 120) || 'file', mime: rec.mime, size: rec.size };
        const w = num(it.w, 0, 20000), h = num(it.h, 0, 20000), dur = num(it.duration, 0, 86400);
        if (w) o.w = Math.round(w); if (h) o.h = Math.round(h); if (dur !== undefined) o.duration = dur;
        if (Array.isArray(it.peaks)) o.peaks = it.peaks.slice(0, 64).map(x => Math.round(100 * (num(x, 0, 1) || 0)) / 100);
        if (typeof it.thumb === 'string' && it.thumb.length <= 24000 && THUMB_RE.test(it.thumb)) o.thumb = it.thumb;
        out.push(o);
    }
    return out;
}
function sanitizeContact(c) {
    if (!c || typeof c !== 'object') return null;
    const name = clean(c.name, 40), phone = clean(c.phone, 24);
    return name ? { name, phone } : null;
}
function sanitizeReply(r) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string') return null;
    return { id: r.id.slice(0, 64), text: clean(typeof r.text === 'string' ? r.text : '', 200) };
}

const B64 = /^[A-Za-z0-9+\/_=-]+$/;
// The server cannot read an envelope, but it still checks its SHAPE and that it was wrapped for every current device of both people.
function checkEnvelope(env, me, to, sid) {
    if (!env || typeof env !== 'object' || env.v !== 1 || env.from !== sid) return { error: 'bad_message' };
    if (typeof env.iv !== 'string' || env.iv.length > 40 || !B64.test(env.iv)) return { error: 'bad_message' };
    if (typeof env.ct !== 'string' || env.ct.length < 16 || env.ct.length > 480000 || !B64.test(env.ct)) return { error: 'bad_message' };
    if (!env.keys || typeof env.keys !== 'object') return { error: 'bad_message' };
    const ids = Object.keys(env.keys);
    if (!ids.length || ids.length > 64) return { error: 'bad_message' };
    const keys = {};
    for (const dev of ids) {
        const sess = db.sessions[dev], w = env.keys[dev];
        if (!sess || (sess.userId !== me && sess.userId !== to)) return { error: 'bad_message' };   // wraps for strangers are refused
        if (!w || typeof w.iv !== 'string' || typeof w.w !== 'string' || w.iv.length > 40 || w.w.length > 200 || !B64.test(w.iv) || !B64.test(w.w)) return { error: 'bad_message' };
        keys[dev] = { iv: w.iv, w: w.w };
    }
    // every device that has a key must be able to read it (otherwise a device would silently miss messages): the sender refreshes its device list and retries
    const missing = Object.values(db.sessions).some(x => x.pub && x.id !== sid && (x.userId === to || x.userId === me) && !keys[x.id]);
    if (missing) return { error: 'devices_changed' };
    return { enc: { v: 1, from: sid, iv: env.iv, ct: env.ct, keys } };
}

// Wake sleeping devices (push subscribed, no open socket). No content is sent: the app shows a generic "New message".
const lastPush = new Map();
function wakeDevices(userId, urgency) {
    Object.values(db.sessions).forEach(s => {
        if (s.userId !== userId || !s.push) return;
        const set = sockets.get(userId);
        if (set && [...set].some(w => w.sessionId === s.id && w.readyState === 1)) return;   // already connected: gets it live
        const now = Date.now(); if (now - (lastPush.get(s.id) || 0) < (+process.env.DUBI_PUSH_GAP_MS || 4000)) return;
        lastPush.set(s.id, now);
        push.sendWake(db, s.push.endpoint, { allowLocal: PUSH_LOCAL, subject: PUSH_SUBJECT, urgency: urgency || 'normal', ttl: urgency === 'high' ? 45 : 86400 }).then(r => {
            if (r === 'gone' && db.sessions[s.id]) { delete db.sessions[s.id].push; store.save(); }
        });
    });
}
function handleSend(ws, d) {
    const me = ws.user;
    const id = clean(d.id, 64), to = d.to;
    const fail = (code) => ws.send(JSON.stringify({ t: 'error', id, code: code || 'bad_message' }));
    if (!id || !db.users[to] || to === me.id) return fail();
    let m = db.messages[id];
    if (m) {                                            // idempotent resend
        if (m.from !== me.id) return fail('id_taken');
        return ws.send(JSON.stringify({ t: 'ack', id, status: visibleStatus(m) === 'pending' ? 'sent' : visibleStatus(m) }));
    }
    const ts = Math.min(Math.max(+d.ts || Date.now(), Date.now() - 86400000), Date.now() + 60000);
    let rec;
    if (d.enc !== undefined) {                          // end-to-end encrypted (normal path)
        const chk = checkEnvelope(d.enc, me.id, to, ws.sessionId);
        if (chk.error) return fail(chk.error);
        const mids = [];
        if (d.mids !== undefined) {
            if (!Array.isArray(d.mids) || d.mids.length > 30) return fail();
            for (const mid of d.mids) {
                const r = typeof mid === 'string' ? db.media[mid] : null;
                if (!r || !r.allowed.includes(me.id)) return fail();     // you can only attach files you own or were sent
                if (!mids.includes(mid)) mids.push(mid);
            }
        }
        rec = { enc: chk.enc, mids, text: '' };
    } else {                                            // legacy plaintext: only when explicitly allowed
        if (REQUIRE_E2EE) return fail('e2ee_required');
        const text = typeof d.text === 'string' ? d.text.slice(0, MAX_TEXT) : '';
        const media = d.media ? sanitizeMedia(d.media, me.id) : null, contact = sanitizeContact(d.contact), reply = sanitizeReply(d.reply);
        if (d.media && !media) return fail();
        if (!text.trim() && !media && !contact) return fail();
        rec = { text };
        if (media) { rec.media = media; rec.mids = media.map(x => x.mid); }
        if (contact) rec.contact = contact;
        if (reply) rec.reply = reply;
    }
    m = db.messages[id] = Object.assign({ id, seq: (db.seq = (db.seq || 0) + 1), from: me.id, to, ts, status: 'sent', receipt: false }, rec);
    const blocked = isBlocked(to, me.id);
    if (blocked) m.blocked = true;                      // recipient blocked the sender: stored, never delivered, sender sees one tick forever
    (m.mids || []).forEach(mid => { const r = db.media[mid]; if (!blocked && !r.allowed.includes(to)) r.allowed.push(to); });
    store.save();
    ws.send(JSON.stringify({ t: 'ack', id, status: 'sent' }));
    sendMsgTo(me.id, m, { mine: true, toUser: publicUser(db.users[to]) }, ws);   // mirror to my other devices
    if (!blocked) { sendMsgTo(to, m); wakeDevices(to); }
}
function handleDelivered(ws, d) {
    const m = db.messages[d.id];
    if (!m || m.to !== ws.user.id || m.status !== 'sent' || m.blocked) return;
    m.status = 'delivered'; store.save();
    sendTo(m.from, { t: 'status', id: m.id, status: 'delivered' });
}
function handleRead(ws, d) {
    const me = ws.user, other = d.with;
    const only = Array.isArray(d.ids) ? new Set(d.ids.slice(0, 300)) : null;   // group chats mark only that group's messages as read
    let changed = false;
    Object.values(db.messages).forEach(m => {
        if (m.from !== other || m.to !== me.id || m.status === 'read' || m.blocked) return;
        if (only && !only.has(m.id)) return;
        m.status = 'read'; m.receipt = !!me.privacy.readReceipts; changed = true;
        sendTo(other, { t: 'status', id: m.id, status: m.receipt ? 'read' : 'delivered' });
    });
    if (changed) store.save();
}


// ---------- calls (signalling only: media goes peer-to-peer, or via TURN) ----------
const activeCalls = new Map();   // callId -> {id, from, to, kind, ts, state, answeredAt, ringTimer, dropTimers}
const userCall = new Map();      // userId -> callId (busy check)

function userBrief(id) { const u = db.users[id]; return u ? publicUser(u) : null; }
function callsOf(userId) {
    return Object.values(db.calls).filter(r => (r.from === userId || r.to === userId) && r.hiddenFor !== userId).sort((a, b) => a.ts - b.ts).slice(-200)
        .map(r => Object.assign({}, r, { fromUser: userBrief(r.from), toUser: userBrief(r.to) }));
}
function callMsg(userId, obj, except) { sendTo(userId, Object.assign({ t: 'call' }, obj), except); }
function otherParty(c, userId) { return c.from === userId ? c.to : c.from; }

function finalizeCall(c, outcome) {
    if (!activeCalls.has(c.id)) return;
    clearTimeout(c.ringTimer); Object.values(c.dropTimers).forEach(clearTimeout);
    activeCalls.delete(c.id);
    if (userCall.get(c.from) === c.id) userCall.delete(c.from);
    if (userCall.get(c.to) === c.id) userCall.delete(c.to);
    const duration = outcome === 'answered' && c.answeredAt ? Math.round((Date.now() - c.answeredAt) / 1000) : 0;
    const rec = db.calls[c.id] = { id: c.id, from: c.from, to: c.to, kind: c.kind, ts: c.ts, outcome, duration };
    if (c.hiddenFor) rec.hiddenFor = c.hiddenFor;
    store.save();
    const out = Object.assign({}, rec, { fromUser: userBrief(c.from), toUser: userBrief(c.to) });
    callMsg(c.from, { op: 'ended', record: out }); if (!c.hiddenFor) callMsg(c.to, { op: 'ended', record: out });
}

function handleCall(ws, d) {
    const me = ws.user, id = typeof d.callId === 'string' ? d.callId.slice(0, 64) : '';
    if (!id) return;
    if (d.op === 'invite') {
        const to = d.to, kind = d.kind === 'video' ? 'video' : 'voice';
        if (!db.users[to] || to === me.id || activeCalls.has(id) || db.calls[id]) return callMsg(me.id, { op: 'error', callId: id, code: 'bad_call' }, undefined);
        if (userCall.has(me.id)) return callMsg(me.id, { op: 'error', callId: id, code: 'already_in_call' });
        const c = { id, from: me.id, to, kind, ts: Date.now(), state: 'ringing', answeredAt: 0, ringTimer: null, dropTimers: {} };
        activeCalls.set(id, c);
        if (userCall.has(to)) {                     // callee busy: caller hears busy, callee gets a missed call
            userCall.set(me.id, id);
            return void setTimeout(() => finalizeCall(c, 'busy'), 300);
        }
        if (isBlocked(to, me.id)) {                 // blocked: ring "unreachable", the callee never hears about it
            c.hiddenFor = to; userCall.set(me.id, id);
            c.ringTimer = setTimeout(() => finalizeCall(c, 'missed'), UNREACHABLE_MS); return;
        }
        userCall.set(me.id, id); userCall.set(to, id);
        wakeDevices(to, 'high');
        if (!isOnline(to)) { c.ringTimer = setTimeout(() => finalizeCall(c, 'missed'), UNREACHABLE_MS); return; }
        callMsg(to, { op: 'invite', callId: id, from: me.id, fromUser: userBrief(me.id), kind });
        callMsg(me.id, { op: 'ringing', callId: id });
        c.ringTimer = setTimeout(() => finalizeCall(c, 'missed'), RING_MS);
        return;
    }
    const c = activeCalls.get(id);
    if (!c || (c.from !== me.id && c.to !== me.id)) return;
    const peer = otherParty(c, me.id);
    switch (d.op) {
        case 'accept':
            if (c.to !== me.id || c.state !== 'ringing') return;
            clearTimeout(c.ringTimer); c.state = 'connected'; c.answeredAt = Date.now();
            callMsg(c.from, { op: 'accepted', callId: id });
            callMsg(me.id, { op: 'handled', callId: id }, ws);        // other devices of the callee stop ringing
            return;
        case 'decline':
            if (c.to === me.id && c.state === 'ringing') finalizeCall(c, 'declined');
            return;
        case 'end':
            if (c.state === 'connected') finalizeCall(c, 'answered');
            else if (c.from === me.id) finalizeCall(c, 'missed');       // caller cancelled while ringing
            else finalizeCall(c, 'declined');
            return;
        case 'signal':
            if (c.state !== 'connected' || !d.data || typeof d.data !== 'object') return;
            return callMsg(peer, { op: 'signal', callId: id, data: d.data });
        case 'media':
            if (c.state !== 'connected') return;
            return callMsg(peer, { op: 'media', callId: id, muted: !!d.muted, camera: !!d.camera, sharing: !!d.sharing });
    }
}
function callOnConnect(me, ws) {       // a (re)connecting device learns about the call in progress
    const cid = userCall.get(me.id), c = cid && activeCalls.get(cid);
    if (!c) return;
    clearTimeout(c.dropTimers[me.id]); delete c.dropTimers[me.id];
    if (c.state === 'ringing' && c.to === me.id) ws.send(JSON.stringify({ t: 'call', op: 'invite', callId: c.id, from: c.from, fromUser: userBrief(c.from), kind: c.kind }));
    else if (c.state === 'ringing' && c.ringTimer && !isOnline(c.to)) { /* unreachable timer still running */ }
    ws.send(JSON.stringify({ t: 'call', op: 'active', callId: c.id, state: c.state, kind: c.kind }));
}
function callOnDisconnect(me) {        // last signalling socket gone: give the app a grace period to reconnect
    const cid = userCall.get(me.id), c = cid && activeCalls.get(cid);
    if (!c) return;
    c.dropTimers[me.id] = setTimeout(() => { if (!isOnline(me.id)) finalizeCall(c, c.state === 'connected' ? 'answered' : 'missed'); }, DROP_GRACE_MS);
}

// ---------- REST ----------
const routes = [];
const route = (method, re, fn) => routes.push({ method, re, fn });

// One sign-in code per identifier (phone and/or email). Every identifier attached to an account has been proven with its OWN code:
// a single code sent to two places would let someone bind a phone number they do not own by reading the code in their own mailbox.
function parseIdentifiers(b) {
    const out = {};
    const hasPhone = typeof b.phone === 'string' && b.phone.trim(), hasEmail = typeof b.email === 'string' && b.email.trim();
    if (!hasPhone && !hasEmail) return { error: 'identifier_required' };
    if (hasPhone) { out.phone = A.normalizePhone(b.phone); if (!out.phone) return { error: 'invalid_phone' }; }
    if (hasEmail) { out.email = A.normalizeEmail(b.email); if (!out.email) return { error: 'invalid_email' }; }
    return out;
}
route('GET', /^\/api\/auth\/methods$/, async (req, res) => json(res, 200, { phone: true, email: EMAIL_LOGIN }));
route('POST', /^\/api\/auth\/request-otp$/, async (req, res) => {
    const b = await readBody(req); const ids = parseIdentifiers(b);
    if (ids.error) return json(res, 400, { error: ids.error });
    if (ids.email && !EMAIL_LOGIN) return json(res, 400, { error: 'email_disabled' });
    if (!limit('otp:' + clientIp(req), AUTH_IP_MAX, 600000)) return json(res, 429, { error: 'too_many_requests' });
    for (const k of ['phone', 'email']) {
        if (!ids[k]) continue;
        const r = otp.request(k[0] + ':' + ids[k]);
        if (r.error) return json(res, 429, { error: r.error });
        (k === 'phone' ? sms : mailer).send(ids[k], r.code).catch(e => console.error(`[${k === 'phone' ? 'SMS' : 'MAIL'}] could not send a code:`, e.message));   // failures are never revealed (no enumeration)
    }
    json(res, 200, { ok: true, via: { phone: ids.phone ? (sms.real ? 'sms' : 'console') : undefined, email: ids.email ? (mailer.real ? 'email' : 'console') : undefined } });     // same answer for new and existing accounts
});
route('POST', /^\/api\/auth\/verify-otp$/, async (req, res) => {
    const b = await readBody(req); const ids = parseIdentifiers(b);
    if (ids.error) return json(res, 400, { error: ids.error });
    if (!limit('verify:' + clientIp(req), AUTH_IP_MAX * 2, 600000)) return json(res, 429, { error: 'too_many_requests' });
    const codes = (b.codes && typeof b.codes === 'object') ? b.codes : {};
    const users = Object.values(db.users);
    let uPhone = ids.phone ? users.find(u => u.phone === ids.phone) : null, uEmail = ids.email ? users.find(u => u.email === ids.email) : null;
    const name = clean(b.name, 25);
    // every identifier that was given must be proven with its own code (checked together; nothing is used up unless all are right)
    for (const k of ['phone', 'email']) {
        if (!ids[k]) continue;
        const code = codes[k] !== undefined ? codes[k] : (Object.keys(ids).length === 1 ? b.code : undefined);
        const r = otp.check(k[0] + ':' + ids[k], code);
        if (r !== 'ok') return json(res, r === 'too_many_attempts' ? 429 : 401, { error: r, field: k });
    }
    if (!uPhone && !uEmail && !name) return json(res, 400, { error: 'name_required' });   // only said after the codes are proven, so it reveals nothing to strangers
    if (uPhone && uEmail && uPhone !== uEmail) return json(res, 409, { error: 'identifier_conflict' });
    for (const k of ['phone', 'email']) if (ids[k]) otp.consume(k[0] + ':' + ids[k]);
    // proven: now it is safe to say more
    let user = uPhone || uEmail;
    if (!user) {
        user = db.users[A.newId(9)] = { id: null, phone: ids.phone || null, email: ids.email || null, name, about: 'Hey there! I am using DUBI.', privacy: { lastSeen: 'everyone', readReceipts: true }, createdAt: Date.now(), lastSeen: null };
        user.id = Object.keys(db.users).find(k => db.users[k] === user);
    } else {                                                    // signing in with both attaches the new, proven identifier to the account
        if (ids.phone && !user.phone) user.phone = ids.phone;
        if (ids.email && !user.email) user.email = ids.email;
    }
    const session = db.sessions[A.newId(9)] = { id: null, userId: user.id, device: clean(b.device, 80) || 'Unknown device', createdAt: Date.now(), lastUsed: Date.now() };
    session.id = Object.keys(db.sessions).find(k => db.sessions[k] === session);
    json(res, 200, Object.assign({ user: selfUser(user), sessionId: session.id }, issueTokens(user, session)));
});
route('POST', /^\/api\/auth\/refresh$/, async (req, res) => {
    const b = await readBody(req); const tok = typeof b.refreshToken === 'string' ? b.refreshToken : '';
    const s = db.sessions[tok.split('.')[0]];
    const h = A.sha256(tok);
    if (s && s.prevRefreshHash && h === s.prevRefreshHash && h !== s.refreshHash) {
        // an already-rotated token came back: either a lost response (seconds ago) or a thief. After a short grace the whole session is revoked.
        if (Date.now() - (s.rotatedAt || 0) > 10000) revokeSession(s.id);
        return json(res, 401, { error: 'invalid_refresh' });
    }
    if (!s || h !== s.refreshHash) return json(res, 401, { error: 'invalid_refresh' });
    const user = db.users[s.userId];
    json(res, 200, Object.assign({ user: selfUser(user) }, issueTokens(user, s)));   // rotates
});
route('POST', /^\/api\/auth\/logout$/, async (req, res, a) => {
    revokeSession(a.session.id); json(res, 200, { ok: true });
});
route('GET', /^\/api\/push\/key$/, async (req, res) => json(res, 200, { key: db.vapid.pub }));
route('POST', /^\/api\/push\/subscribe$/, async (req, res, a) => {
    const b = await readBody(req);
    if (typeof b.endpoint !== 'string' || !(await push.endpointOk(b.endpoint, PUSH_LOCAL))) return json(res, 400, { error: 'bad_endpoint' });
    a.session.push = { endpoint: b.endpoint, at: Date.now() }; store.save(); json(res, 200, { ok: true });
});
route('DELETE', /^\/api\/push\/subscribe$/, async (req, res, a) => { delete a.session.push; store.save(); json(res, 200, { ok: true }); });
// ---- Call links: a link anyone signed in to DUBI can open to call the person who made it (one-to-one, rings like a normal call) ----
db.callLinks = db.callLinks || {};
const CALL_LINK_TTL = 30 * 86400000, CALL_LINK_MAX = 25;
const callLinkAlive = l => l && Date.now() - l.created < CALL_LINK_TTL;
function purgeCallLinks() { Object.keys(db.callLinks).forEach(k => { if (!callLinkAlive(db.callLinks[k]) || !db.users[db.callLinks[k].owner]) delete db.callLinks[k]; }); }
route('POST', /^\/api\/call-links$/, async (req, res, a) => {
    const b = await readBody(req), kind = b.kind === 'video' ? 'video' : 'voice';
    if (!limit('clink:' + a.user.id, 30, 3600000)) return json(res, 429, { error: 'too_many_requests' });
    purgeCallLinks();
    if (Object.values(db.callLinks).filter(l => l.owner === a.user.id).length >= CALL_LINK_MAX) return json(res, 429, { error: 'too_many_links' });
    const abc = 'abcdefghijkmnpqrstuvwxyz23456789', bytes = crypto.randomBytes(16);
    const token = [...bytes].map(x => abc[x % abc.length]).join('');
    db.callLinks[token] = { owner: a.user.id, kind, created: Date.now() }; store.save();
    json(res, 200, { token, kind, expiresAt: db.callLinks[token].created + CALL_LINK_TTL });
});
route('GET', /^\/api\/call-links\/([a-z0-9]{12,32})$/, async (req, res, a, m) => {
    if (!limit('clinkget:' + a.user.id, 60, 3600000)) return json(res, 429, { error: 'too_many_requests' });
    const l = db.callLinks[m[1]], owner = l && callLinkAlive(l) && db.users[l.owner];
    if (!owner) return json(res, 404, { error: 'link_expired' });
    json(res, 200, { kind: l.kind, owner: publicUser(owner), mine: owner.id === a.user.id, expiresAt: l.created + CALL_LINK_TTL });
});
route('DELETE', /^\/api\/call-links\/([a-z0-9]{12,32})$/, async (req, res, a, m) => {
    const l = db.callLinks[m[1]];
    if (!l || l.owner !== a.user.id) return json(res, 404, { error: 'not_found' });     // only the owner can revoke
    delete db.callLinks[m[1]]; store.save(); json(res, 200, { ok: true });
});

// ---- Link, add or remove a sign-in address (phone / email) after signing in: one person, one account ----
// Every address is proven with a code sent to IT. Adding needs a code at the new address; removing needs a code at the address being removed,
// so a stolen session alone can neither take over an address nor lock the owner out.
function oneIdentifier(b) {
    const ids = parseIdentifiers(b);
    if (ids.error) return ids;
    if (ids.phone && ids.email) return { error: 'one_at_a_time' };
    return ids.phone ? { kind: 'phone', value: ids.phone } : { kind: 'email', value: ids.email };
}
route('POST', /^\/api\/me\/identifier\/request$/, async (req, res, a) => {
    const id = oneIdentifier(await readBody(req));
    if (id.error) return json(res, 400, { error: id.error });
    if (id.kind === 'email' && !EMAIL_LOGIN) return json(res, 400, { error: 'email_disabled' });
    if (!limit('idreq:' + a.user.id, 10, 3600000) || !limit('otp:' + clientIp(req), AUTH_IP_MAX, 600000)) return json(res, 429, { error: 'too_many_requests' });
    const r = otp.request(id.kind[0] + ':' + id.value);
    if (r.error) return json(res, 429, { error: r.error });
    (id.kind === 'phone' ? sms : mailer).send(id.value, r.code).catch(e => console.error(`[${id.kind === 'phone' ? 'SMS' : 'MAIL'}] could not send a code:`, e.message));
    json(res, 200, { ok: true, via: id.kind === 'phone' ? (sms.real ? 'sms' : 'console') : (mailer.real ? 'email' : 'console') });
});
route('POST', /^\/api\/me\/identifier\/verify$/, async (req, res, a) => {
    const b = await readBody(req), id = oneIdentifier(b);
    if (id.error) return json(res, 400, { error: id.error });
    if (!limit('idver:' + a.user.id, 30, 3600000)) return json(res, 429, { error: 'too_many_requests' });
    const r = otp.check(id.kind[0] + ':' + id.value, b.code);
    if (r !== 'ok') return json(res, r === 'too_many_attempts' ? 429 : 401, { error: r });
    otp.consume(id.kind[0] + ':' + id.value);
    const owner = Object.values(db.users).find(u => u[id.kind] === id.value);
    if (owner && owner.id !== a.user.id) return json(res, 409, { error: 'identifier_in_use' });   // shown only after proving it is yours
    if (a.user[id.kind] && a.user[id.kind] !== id.value) return json(res, 409, { error: 'remove_first' });   // change = remove the old one (with its code), then add the new one
    a.user[id.kind] = id.value; store.save();
    json(res, 200, { user: selfUser(a.user) });
});
route('POST', /^\/api\/me\/identifier\/remove$/, async (req, res, a) => {
    const b = await readBody(req), kind = b.kind === 'phone' || b.kind === 'email' ? b.kind : null;
    if (!kind || !a.user[kind]) return json(res, 400, { error: 'nothing_to_remove' });
    const other = kind === 'phone' ? 'email' : 'phone';
    if (!a.user[other]) return json(res, 400, { error: 'last_identifier' });                 // you must always keep a way to sign in
    if (!limit('idver:' + a.user.id, 30, 3600000)) return json(res, 429, { error: 'too_many_requests' });
    const key = kind[0] + ':' + a.user[kind], r = otp.check(key, b.code);
    if (r !== 'ok') return json(res, r === 'too_many_attempts' ? 429 : 401, { error: r });
    otp.consume(key);
    a.user[kind] = null; store.save();
    json(res, 200, { user: selfUser(a.user) });
});
route('GET', /^\/api\/me$/, async (req, res, a) => json(res, 200, { user: selfUser(a.user) }));
route('PATCH', /^\/api\/me$/, async (req, res, a) => {
    const b = await readBody(req), u = a.user;
    if (typeof b.name === 'string' && clean(b.name, 25)) u.name = clean(b.name, 25);
    if (typeof b.about === 'string') u.about = clean(b.about, 139);
    if (b.privacy && typeof b.privacy === 'object') {
        if (b.privacy.lastSeen === 'everyone' || b.privacy.lastSeen === 'nobody') u.privacy.lastSeen = b.privacy.lastSeen;
        if (typeof b.privacy.readReceipts === 'boolean') u.privacy.readReceipts = b.privacy.readReceipts;
    }
    store.save();
    if (b.privacy && b.privacy.lastSeen) broadcastPresence(u);
    json(res, 200, { user: selfUser(u) });
});
route('GET', /^\/api\/sessions$/, async (req, res, a) => {
    json(res, 200, { sessions: Object.values(db.sessions).filter(s => s.userId === a.user.id)
        .map(s => ({ id: s.id, device: s.device, createdAt: s.createdAt, lastUsed: s.lastUsed, current: s.id === a.session.id, encrypted: !!s.pub })) });
});
route('DELETE', /^\/api\/sessions\/([\w-]+)$/, async (req, res, a, m) => {
    const s = db.sessions[m[1]];
    if (!s || s.userId !== a.user.id) return json(res, 404, { error: 'not_found' });
    revokeSession(s.id); json(res, 200, { ok: true });
});
route('GET', /^\/api\/users\/lookup$/, async (req, res, a, m, url) => {
    const rawEmail = url.searchParams.get('email'), phone = A.normalizePhone(url.searchParams.get('phone') || ''), email = A.normalizeEmail(rawEmail || '');
    if (rawEmail ? !email : !phone) return json(res, 400, { error: rawEmail ? 'invalid_email' : 'invalid_phone' });
    if (!limit('lookup:' + a.user.id, LOOKUP_MAX, 3600000)) return json(res, 429, { error: 'too_many_lookups' });
    const u = Object.values(db.users).find(x => rawEmail ? x.email === email : x.phone === phone);
    if (!u) return json(res, 404, { error: 'not_on_dubi' });
    json(res, 200, { user: publicUser(u), presence: presenceFor(a.user, u) });
});
// names/phones of group members (ids are unguessable random strings; numbers are shared inside groups, as in any messenger)
route('POST', /^\/api\/users\/batch$/, async (req, res, a) => {
    const b = await readBody(req);
    if (!Array.isArray(b.ids) || b.ids.length > 40) return json(res, 400, { error: 'bad_request' });
    if (!limit('lookup:' + a.user.id, LOOKUP_MAX * 10, 3600000)) return json(res, 429, { error: 'too_many_lookups' });
    json(res, 200, { users: b.ids.filter(i => typeof i === 'string' && db.users[i]).map(i => publicUser(db.users[i])) });
});
// public keys for end-to-end encryption: one per device (= session). The server only ever stores PUBLIC keys.
const B64U = /^[A-Za-z0-9_-]{43}$/;
route('POST', /^\/api\/keys$/, async (req, res, a) => {
    const b = await readBody(req), k = b.publicKey;
    if (!k || k.kty !== 'EC' || k.crv !== 'P-256' || !B64U.test(k.x || '') || !B64U.test(k.y || '')) return json(res, 400, { error: 'invalid_key' });
    a.session.pub = { kty: 'EC', crv: 'P-256', x: k.x, y: k.y };
    store.save();
    json(res, 200, { ok: true, deviceId: a.session.id });
});
route('GET', /^\/api\/keys\/([\w-]+)$/, async (req, res, a, m) => {
    if (!limit('lookup:' + a.user.id, LOOKUP_MAX * 10, 3600000)) return json(res, 429, { error: 'too_many_lookups' });
    if (!db.users[m[1]]) return json(res, 404, { error: 'not_found' });
    json(res, 200, { devices: Object.values(db.sessions).filter(s => s.userId === m[1] && s.pub).map(s => ({ deviceId: s.id, publicKey: s.pub })) });
});
// server-side blocking: the server (not the app) stops delivery, presence, typing and calls
route('PUT', /^\/api\/blocks$/, async (req, res, a) => {
    const b = await readBody(req);
    a.user.blocked = (Array.isArray(b.ids) ? b.ids : []).filter(id => typeof id === 'string' && db.users[id] && id !== a.user.id).slice(0, 1000);
    store.save();
    // re-send presence both ways so a (un)block takes effect immediately
    peersOf(a.user.id).forEach(pid => { const o = db.users[pid]; if (!o) return; sendTo(pid, presenceFor(o, a.user)); sendTo(a.user.id, presenceFor(a.user, o)); });
    json(res, 200, { ok: true, count: a.user.blocked.length });
});
// ---------- chat history transfer between my own devices (Phase 26) ----------
// The server is only a relay: two ephemeral public keys and ONE opaque, end-to-end encrypted blob, held in memory for a few minutes
// and deleted after the first download. It cannot read the chats, and nothing is written to disk.
const transfers = new Map();   // id -> { id, user, code, pubNew, pubOld, blob, ts }
const XFER_TTL = 10 * 60 * 1000, XFER_MAX_BYTES = 24 * 1024 * 1024, XFER_MAX_TOTAL = 96 * 1024 * 1024, XFER_MAX_COUNT = 50;
const XFER_ID = /^[\w-]{6,40}$/;
const isPub = (v) => typeof v === 'string' && v.length === 88 && /^[A-Za-z0-9+\/]{87}=$/.test(v);   // raw P-256 public key, base64
function purgeTransfers() { const now = Date.now(); transfers.forEach((t, id) => { if (now - t.ts > XFER_TTL) transfers.delete(id); }); }
setInterval(purgeTransfers, 60000).unref();
const xferOwn = (a, id) => { purgeTransfers(); const t = transfers.get(id); return t && t.user === a.user.id ? t : null; };
route('POST', /^\/api\/transfer$/, async (req, res, a) => {
    const b = await readBody(req);
    if (!isPub(b.pub)) return json(res, 400, { error: 'bad_key' });
    if (!limit('xfer:' + a.user.id, 10, 3600000)) return json(res, 429, { error: 'too_many_requests' });
    purgeTransfers();
    transfers.forEach((t, id) => { if (t.user === a.user.id) transfers.delete(id); });   // one pairing at a time per person
    if (transfers.size >= XFER_MAX_COUNT) return json(res, 503, { error: 'busy' });
    let code; do { code = String(crypto.randomInt(0, 1000000)).padStart(6, '0'); } while ([...transfers.values()].some(t => t.user === a.user.id && t.code === code));
    const id = A.newId(12);
    transfers.set(id, { id, user: a.user.id, code, pubNew: b.pub, pubOld: null, blob: null, ts: Date.now() });
    json(res, 200, { id, code, expiresIn: XFER_TTL });
});
route('GET', /^\/api\/transfer\/lookup$/, async (req, res, a, m, url) => {
    if (!limit('xferl:' + a.user.id, 20, 3600000)) return json(res, 429, { error: 'too_many_requests' });
    purgeTransfers();
    const code = String(url.searchParams.get('code') || '').replace(/\D/g, '');
    const t = [...transfers.values()].find(x => x.user === a.user.id && x.code === code && !x.pubOld);
    if (!t) return json(res, 404, { error: 'not_found' });
    json(res, 200, { id: t.id, pub: t.pubNew });
});
route('POST', /^\/api\/transfer\/([\w-]{6,40})\/offer$/, async (req, res, a, m) => {
    const t = xferOwn(a, m[1]), b = await readBody(req);
    if (!t) return json(res, 404, { error: 'not_found' });
    if (t.pubOld) return json(res, 409, { error: 'already_offered' });
    if (!isPub(b.pub)) return json(res, 400, { error: 'bad_key' });
    t.pubOld = b.pub;
    json(res, 200, { ok: true });
});
route('GET', /^\/api\/transfer\/([\w-]{6,40})$/, async (req, res, a, m) => {
    const t = xferOwn(a, m[1]);
    if (!t) return json(res, 404, { error: 'not_found' });
    json(res, 200, { state: t.blob ? 'ready' : t.pubOld ? 'offered' : 'waiting', pubOld: t.pubOld });
});
route('DELETE', /^\/api\/transfer\/([\w-]{6,40})$/, async (req, res, a, m) => {
    if (xferOwn(a, m[1])) transfers.delete(m[1]);
    json(res, 200, { ok: true });
});
async function handleTransferPut(req, res, a, id) {
    const t = xferOwn(a, id);
    if (!t) return json(res, 404, { error: 'not_found' });
    if (!t.pubOld || t.blob) return json(res, 409, { error: 'bad_state' });
    const len = +req.headers['content-length'];
    if (!len) return json(res, 411, { error: 'length_required' });
    if (len > XFER_MAX_BYTES) return json(res, 413, { error: 'too_large' });
    let held = 0; transfers.forEach(x => { if (x.blob) held += x.blob.length; });
    if (held + len > XFER_MAX_TOTAL) return json(res, 503, { error: 'busy' });
    const chunks = []; let n = 0;
    await new Promise((ok, bad) => {
        req.on('data', c => { n += c.length; if (n > XFER_MAX_BYTES || n > len) { bad(new Error('too_large')); req.destroy(); } else chunks.push(c); });
        req.on('end', ok); req.on('error', bad);
    });
    if (n !== len) return json(res, 400, { error: 'incomplete' });
    t.blob = Buffer.concat(chunks); t.ts = Date.now();
    json(res, 200, { ok: true });
}
function handleTransferGet(res, a, id) {
    const t = xferOwn(a, id);
    if (!t || !t.blob) return json(res, 404, { error: 'not_found' });
    const blob = t.blob;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': blob.length, 'Cache-Control': 'no-store' });
    res.end(blob, () => transfers.delete(id));   // one download, then it is gone
}

route('GET', /^\/api\/ice$/, async (req, res, a) => {
    const servers = [];
    if (STUN && STUN !== 'none') servers.push({ urls: STUN.split(',') });
    if (TURN_URL && TURN_SECRET) {   // coturn "use-auth-secret": short-lived credentials, nothing static leaks to clients
        const username = (Math.floor(Date.now() / 1000) + 6 * 3600) + ':' + a.user.id;
        servers.push({ urls: TURN_URL.split(','), username, credential: crypto.createHmac('sha1', TURN_SECRET).update(username).digest('base64') });
    }
    if (TURN_URL && TURN_USER && TURN_PASS && !TURN_SECRET) servers.push({ urls: TURN_URL.split(','), username: TURN_USER, credential: TURN_PASS });
    json(res, 200, { iceServers: servers, turn: !!(TURN_URL && (TURN_SECRET || (TURN_USER && TURN_PASS))) });
});
route('GET', /^\/api\/sync$/, async (req, res, a) => {
    const me = a.user.id, sid = a.session.id, peers = new Set(), msgs = [];
    Object.values(db.messages).forEach(m => {
        if (m.from !== me && m.to !== me) return;
        if (m.blocked && m.to === me) return;
        const p = msgPayload(m, sid);
        if (!p) return;                                  // not readable by this device (e.g. sent before it was added)
        peers.add(m.from === me ? m.to : m.from);
        const out = { id: m.id, seq: m.seq, from: m.from, to: m.to, ts: m.ts, status: m.from === me ? visibleStatus(m) : m.status };
        if (p.enc) out.enc = p.enc; else Object.assign(out, { text: m.text, media: m.media, contact: m.contact, reply: m.reply });
        msgs.push(out);
    });
    msgs.sort((x, y) => x.ts - y.ts);
    json(res, 200, { peers: [...peers].map(id => ({ user: publicUser(db.users[id]), presence: presenceFor(a.user, db.users[id]) })), messages: msgs.slice(-5000), calls: callsOf(a.user.id) });
});

function revokeSession(sid) {
    const s = db.sessions[sid]; if (!s) return;
    delete db.sessions[sid]; store.save();
    const set = sockets.get(s.userId);
    if (set) set.forEach(ws => { if (ws.sessionId === sid) ws.close(4401, 'session_revoked'); });
}

// ---------- media (upload / download) ----------
// Files live on disk, outside the web root.  A file can only be fetched by people it was sent to (or its owner).
const upRate = new Map();
async function handleUpload(req, res, a) {
    const len = +req.headers['content-length'];
    if (!len) return json(res, 411, { error: 'length_required' });
    if (len > MAX_MEDIA_BYTES) return json(res, 413, { error: 'too_large' });
    const now = Date.now();
    const recent = (upRate.get(a.user.id) || []).filter(t => now - t < 60000);
    if (recent.length >= 40) return json(res, 429, { error: 'too_many_uploads' });
    recent.push(now); upRate.set(a.user.id, recent);
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const mime = MIME_RE.test(ct) ? ct : 'application/octet-stream';
    const id = A.newId(15), file = path.join(MEDIA_DIR, id);
    let n = 0;
    const counter = new Transform({ transform(chunk, enc, cb) { n += chunk.length; cb(n > MAX_MEDIA_BYTES || n > len ? new Error('too_large') : null, chunk); } });
    try { await pipeline(req, counter, fs.createWriteStream(file)); }
    catch (e) { fs.unlink(file, () => {}); return json(res, 413, { error: 'too_large' }); }
    if (n !== len) { fs.unlink(file, () => {}); return json(res, 400, { error: 'incomplete' }); }
    db.media[id] = { id, owner: a.user.id, size: n, mime, ts: now, allowed: [a.user.id] };
    store.save();
    json(res, 200, { mid: id });
}
function handleDownload(req, res, a, id) {
    const rec = db.media[id];
    if (!rec || !rec.allowed.includes(a.user.id)) return json(res, 404, { error: 'not_found' });   // same answer for "missing" and "not yours"
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': rec.size, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'attachment' });
    fs.createReadStream(path.join(MEDIA_DIR, rec.id)).on('error', () => res.destroy()).pipe(res);
}
function sweepMedia() {   // uploads that never got attached to a message are removed after 24 h
    const now = Date.now();
    Object.values(db.media).forEach(r => { if (r.allowed.length === 1 && now - r.ts > 24 * 3600 * 1000) { delete db.media[r.id]; fs.unlink(path.join(MEDIA_DIR, r.id), () => {}); store.save(); } });
}
sweepMedia();
setInterval(sweepMedia, 3600 * 1000).unref();

// ---------- static ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
// Only client assets are ever served. In the flat layout the client folder is also the server folder, so server code, data/ and node_modules must stay private.
const PRIVATE_FILES = new Set(['server.js', 'store.js', 'auth.js', 'package.json', 'package-lock.json']);
const isPrivatePath = (rel) => rel.split(/[\\/]/).some(seg => seg.startsWith('.') || seg === 'node_modules' || seg === 'data' || seg === 'server') || PRIVATE_FILES.has(path.basename(rel));
function serveStatic(req, res, pathname) {
    const cl = /^\/call\/([a-z0-9]{12,32})$/.exec(pathname);
    if (cl) {            // a shared call link: hand the token to the app in the #fragment (never sent back to any server) and open the app normally
        res.writeHead(302, { Location: '/#call=' + cl[1], 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        return res.end();
    }
    let rel = decodeURIComponent(pathname); if (rel === '/') rel = '/index.html';
    if (/^\/icons\/[\w.-]+$/.test(rel) && !fs.existsSync(path.join(CLIENT_DIR, rel))) rel = '/' + path.basename(rel);   // flat layout: icons sit next to index.html
    const file = path.normalize(path.join(CLIENT_DIR, rel));
    if (!file.startsWith(CLIENT_DIR + path.sep) || isPrivatePath(path.relative(CLIENT_DIR, file)) || !MIME[path.extname(file)]) { res.writeHead(404); return res.end('Not found'); }
    fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': /^\/(icons\/|icon-[\w-]+\.png$|apple-touch-icon\.png$)/.test(rel) ? 'public, max-age=86400' : 'no-cache' });
        res.end(buf);
    });
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    securityHeaders(req, res);
    try {
        if (url.pathname.startsWith('/api/')) {
            if (!limit('api:' + clientIp(req), API_IP_MAX, 60000)) return json(res, 429, { error: 'rate_limited' });
            const mm = /^\/api\/media(?:\/([\w-]+))?$/.exec(url.pathname);
            if (mm && ((req.method === 'POST' && !mm[1]) || (req.method === 'GET' && mm[1]))) {
                const au = authUser(req); if (!au) return json(res, 401, { error: 'unauthorized' });
                return mm[1] ? handleDownload(req, res, au, mm[1]) : await handleUpload(req, res, au);
            }
            const tx = /^\/api\/transfer\/([\w-]{6,40})\/data$/.exec(url.pathname);
            if (tx && (req.method === 'POST' || req.method === 'GET')) {
                const au = authUser(req); if (!au) return json(res, 401, { error: 'unauthorized' });
                return req.method === 'POST' ? await handleTransferPut(req, res, au, tx[1]) : handleTransferGet(res, au, tx[1]);
            }
            const r = routes.find(r => r.method === req.method && r.re.test(url.pathname));
            if (!r) return json(res, 404, { error: 'not_found' });
            let a = null;
            if (!/\/api\/auth\/(request-otp|verify-otp|refresh|methods)$/.test(url.pathname)) {
                a = authUser(req); if (!a) return json(res, 401, { error: 'unauthorized' });
            }
            return await r.fn(req, res, a, url.pathname.match(r.re), url);
        }
        if (url.pathname === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end('{"ok":true}'); }
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
        serveStatic(req, res, url.pathname);
    } catch (e) {
        if (!res.headersSent) json(res, e.message === 'too_large' ? 413 : e.message === 'bad_json' ? 400 : 500, { error: e.message === 'too_large' || e.message === 'bad_json' ? e.message : 'server_error' });
        if (!['too_large', 'bad_json'].includes(e.message)) console.error(e);
    }
});

// ---------- websocket ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: 640 * 1024 });
server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    const origin = req.headers.origin;   // browsers always send it: refuse pages from other sites (cross-site WebSocket hijacking)
    if (origin) { let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch (e) { /* bad origin */ } if (!ok) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); } }
    const a = authToken(url.searchParams.get('token') || '');
    wss.handleUpgrade(req, socket, head, ws => {
        if (!a) return ws.close(4401, 'unauthorized');
        ws.user = a.user; ws.sessionId = a.session.id; ws.alive = true; ws.bucket = { n: 0, t: Date.now() };
        wss.emit('connection', ws);
    });
});
wss.on('connection', ws => {
    const me = ws.user;
    const wasOnline = isOnline(me.id);
    if (!sockets.has(me.id)) sockets.set(me.id, new Set());
    sockets.get(me.id).add(ws);
    ws.send(JSON.stringify({ t: 'hello', user: selfUser(me) }));
    peersOf(me.id).forEach(pid => ws.send(JSON.stringify(presenceFor(me, db.users[pid]))));
    deliverPending(me.id, ws);
    callOnConnect(me, ws);
    if (!wasOnline) broadcastPresence(me);

    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', raw => {
        const now = Date.now();
        if (now - ws.bucket.t > 10000) ws.bucket = { n: 0, t: now };
        if (++ws.bucket.n > 600) return ws.close(4429, 'rate_limited');   // a group message is one send per member, plus acks
        let d; try { d = JSON.parse(raw.toString()); } catch (e) { return; }
        if (!d || typeof d !== 'object') return;
        if (!db.sessions[ws.sessionId]) return ws.close(4401, 'session_revoked');
        switch (d.t) {
            case 'send': return handleSend(ws, d);
            case 'delivered': return handleDelivered(ws, d);
            case 'read': return handleRead(ws, d);
            case 'call': return handleCall(ws, d);
            case 'typing':
                if (db.users[d.to] && !eitherBlocked(me.id, d.to)) sendTo(d.to, { t: 'typing', from: me.id, on: !!d.on });
                return;
            case 'ping': return ws.send('{"t":"pong"}');
        }
    });
    ws.on('close', () => {
        const set = sockets.get(me.id);
        if (set) { set.delete(ws); if (!set.size) sockets.delete(me.id); }
        if (!isOnline(me.id)) { me.lastSeen = Date.now(); store.save(); broadcastPresence(me); callOnDisconnect(me); }
    });
    ws.on('error', () => {});
});
const heartbeat = setInterval(() => {
    wss.clients.forEach(ws => { if (!ws.alive) return ws.terminate(); ws.alive = false; ws.ping(); });
}, 30000);

function shutdown() { clearInterval(heartbeat); store.close(); process.exit(0); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);

if (!fs.existsSync(path.join(CLIENT_DIR, 'index.html'))) console.warn('WARNING: index.html not found in ' + CLIENT_DIR + ' (set DUBI_CLIENT_DIR)');
server.listen(PORT, () => console.log(`DUBI server on http://localhost:${PORT}  (client: ${CLIENT_DIR}, db: ${DB_FILE || 'memory'})`));