'use strict';
const crypto = require('crypto');

const b64 = b => Buffer.from(b).toString('base64url');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

function signJwt(payload, secret, ttlSec) {
    const body = Object.assign({}, payload, { iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec });
    const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const data = head + '.' + b64(JSON.stringify(body));
    const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
    return data + '.' + sig;
}

// returns payload or null (bad signature / expired / malformed)
function verifyJwt(token, secret) {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const expect = crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest();
    let got;
    try { got = Buffer.from(parts[2], 'base64url'); } catch (e) { return null; }
    if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
    try {
        const head = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
        if (head.alg !== 'HS256') return null;
        const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
        if (!p.exp || p.exp < Date.now() / 1000) return null;
        return p;
    } catch (e) { return null; }
}

// "+254 712 345 678" / "0712..." (no) -> "+254712345678"; requires country code, 8-15 digits
function normalizePhone(raw) {
    if (typeof raw !== 'string') return null;
    const digits = raw.replace(/[^\d]/g, '');
    if (!/^\d{8,15}$/.test(digits) || digits.startsWith('0')) return null;
    return '+' + digits;
}

function normalizeEmail(raw) {
    if (typeof raw !== 'string') return null;
    const e = raw.trim().toLowerCase();
    if (e.length > 120 || !/^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(e)) return null;   // strict on purpose: no spaces, quotes, line breaks or extra addresses
    return e;
}

function newId(n) { return crypto.randomBytes(n || 9).toString('base64url'); }

// OTP manager (in memory): 6 digits, 5 min, 5 attempts, 5 requests / 10 min / phone
function createOtpManager(opts) {
    const fixed = opts.fixed || null;
    const ttl = opts.ttlMs || 5 * 60 * 1000;
    const entries = new Map();   // phone -> {hash, exp, attempts}
    const requests = new Map();  // phone -> [timestamps]
    return {
        request(phone) {
            const now = Date.now();
            const recent = (requests.get(phone) || []).filter(t => now - t < 10 * 60 * 1000);
            if (recent.length >= (opts.maxRequests || 5)) return { error: 'too_many_requests' };
            recent.push(now); requests.set(phone, recent);
            const code = fixed || String(crypto.randomInt(0, 1000000)).padStart(6, '0');
            entries.set(phone, { hash: sha256(phone + ':' + code), exp: now + ttl, attempts: 0 });
            return { code };
        },
        // check() counts the attempt but keeps a correct code alive, so several codes can be checked together and the sign-in only completes when ALL are right
        check(phone, code) {
            const e = entries.get(phone);
            if (!e || e.exp < Date.now()) { entries.delete(phone); return 'expired'; }
            if (++e.attempts > 5) { entries.delete(phone); return 'too_many_attempts'; }
            return sha256(phone + ':' + String(code || '')) === e.hash ? 'ok' : 'wrong';
        },
        consume(phone) { entries.delete(phone); },
        verify(phone, code) {
            const r = this.check(phone, code);
            if (r === 'ok') this.consume(phone);
            return r;
        }
    };
}

module.exports = { signJwt, verifyJwt, normalizePhone, normalizeEmail, sha256, newId, createOtpManager };