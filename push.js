'use strict';
// Web Push without message content. DUBI is end-to-end encrypted, so the server cannot (and must not) put text in a push:
// it only sends an empty "wake-up" (VAPID-signed, no payload). The service worker then shows a generic "New message".
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const dns = require('dns').promises;
const net = require('net');

const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function ensureKeys(db) {
    if (db.vapid && db.vapid.priv && db.vapid.pub) return db.vapid;
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = privateKey.export({ format: 'jwk' });
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
    db.vapid = { pub: b64u(pub), priv: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
    return db.vapid;
}

function vapidHeader(db, endpoint, subject) {
    const k = ensureKeys(db);
    const aud = new URL(endpoint).origin;
    const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const body = b64u(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
    const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key: k.priv, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${body}.${b64u(sig)}, k=${k.pub}`;
}

const isPrivateIp = (ip) => {
    if (net.isIPv6(ip)) return ip === '::1' || /^(fc|fd|fe80)/i.test(ip) || /^::ffff:/i.test(ip) && isPrivateIp(ip.slice(7));
    const p = ip.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
};

// The endpoint is chosen by the client, so it must never point the server at internal services (SSRF).
async function endpointOk(endpoint, allowLocal) {
    let u; try { u = new URL(endpoint); } catch (e) { return false; }
    if (endpoint.length > 600 || u.username || u.password) return false;
    if (allowLocal) return u.protocol === 'http:' || u.protocol === 'https:';
    if (u.protocol !== 'https:' || (u.port && u.port !== '443')) return false;
    try {
        const addrs = await dns.lookup(u.hostname, { all: true });
        return addrs.length > 0 && addrs.every(a => !isPrivateIp(a.address));
    } catch (e) { return false; }
}

// returns 'ok' | 'gone' | 'fail'
async function sendWake(db, endpoint, opts) {
    opts = opts || {};
    if (!(await endpointOk(endpoint, opts.allowLocal))) return 'gone';
    return new Promise(resolve => {
        const u = new URL(endpoint);
        const lib = u.protocol === 'http:' ? http : https;
        const req = lib.request(endpoint, {
            method: 'POST', timeout: 8000,
            headers: { Authorization: vapidHeader(db, endpoint, opts.subject || 'mailto:admin@localhost'), TTL: String(opts.ttl || 86400), Urgency: opts.urgency || 'normal', 'Content-Length': 0 }
        }, res => { res.resume(); resolve(res.statusCode < 300 ? 'ok' : (res.statusCode === 404 || res.statusCode === 410) ? 'gone' : 'fail'); });
        req.on('timeout', () => req.destroy()); req.on('error', () => resolve('fail')); req.end();
    });
}
module.exports = { ensureKeys, sendWake, endpointOk, vapidHeader };