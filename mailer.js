'use strict';
// Sends login codes by email. DUBI_MAIL_PROVIDER: "smtp" (e.g. Gmail with an app password) | "brevo" (HTTP API, free tier) | unset = print to the console (development only).
// Secrets come only from environment variables and are never logged.
const net = require('net');
const tls = require('tls');
const https = require('https');
const http = require('http');
const crypto = require('crypto');

const SAFE = s => String(s).replace(/[\r\n\u0000]/g, ' ');

function smtpSend(cfg, to, subject, text) {
    return new Promise((resolve, reject) => {
        const sock = cfg.secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }) : net.connect({ host: cfg.host, port: cfg.port });
        sock.setTimeout(12000, () => sock.destroy(new Error('smtp_timeout')));
        let buf = '', waiting = null, done = false;
        const fail = (e) => { if (!done) { done = true; sock.destroy(); reject(e); } };
        sock.on('error', fail);
        sock.on('data', d => {
            buf += d;
            for (;;) {                                           // a reply ends with a line "NNN text" (a space after the code, not a dash)
                const lines = buf.split('\r\n'); if (lines.length < 2) return;
                const last = lines.filter(Boolean).pop();
                if (!/^\d{3} /.test(last) || !buf.endsWith('\r\n')) return;
                const reply = buf; buf = '';
                if (waiting) { const w = waiting; waiting = null; w(reply); }
            }
        });
        const read = () => new Promise(r => { waiting = r; });
        const cmd = async (line, ok) => {
            sock.write(line + '\r\n'); const r = await read();
            if (!ok.test(r)) throw new Error('smtp_' + r.slice(0, 3)); return r;
        };
        (async () => {
            const greet = await read(); if (!/^220/.test(greet)) throw new Error('smtp_greeting');
            await cmd('EHLO dubi.local', /^250/);
            if (cfg.user) await cmd('AUTH PLAIN ' + Buffer.from('\0' + cfg.user + '\0' + cfg.pass).toString('base64'), /^235/);
            await cmd(`MAIL FROM:<${cfg.fromEmail}>`, /^250/);
            await cmd(`RCPT TO:<${to}>`, /^25[01]/);
            await cmd('DATA', /^354/);
            const msg = [`From: ${SAFE(cfg.fromName)} <${cfg.fromEmail}>`, `To: <${to}>`, `Subject: ${SAFE(subject)}`, `Date: ${new Date().toUTCString()}`,
                `Message-ID: <${crypto.randomBytes(8).toString('hex')}@dubi>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'), '.'].join('\r\n');
            await cmd(msg, /^250/);
            sock.write('QUIT\r\n'); done = true; sock.end(); resolve();
        })().catch(fail);
    });
}

function httpJson(urlStr, headers, obj) {
    return new Promise((resolve, reject) => {
        const u = new URL(urlStr), body = JSON.stringify(obj), lib = u.protocol === 'http:' ? http : https;
        const req = lib.request(u, { method: 'POST', timeout: 10000, headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, headers) }, res => {
            res.resume(); res.on('end', () => res.statusCode < 300 ? resolve() : reject(new Error('mail_http_' + res.statusCode)));
        });
        req.on('timeout', () => req.destroy(new Error('mail_timeout'))); req.on('error', reject); req.end(body);
    });
}

function createMailer(env) {
    const provider = (env.DUBI_MAIL_PROVIDER || '').toLowerCase();
    const brand = env.DUBI_SMS_BRAND || 'DUBI';
    const subject = code => `Your ${brand} code: ${code}`;
    const text = code => `Your ${brand} verification code is ${code}.\n\nIt expires in 5 minutes. If you didn't ask for it, you can ignore this email; nobody can sign in without the code.\n`;
    const from = env.DUBI_MAIL_FROM || '';
    if (provider === 'smtp') {
        const host = env.SMTP_HOST, port = +env.SMTP_PORT || 465;
        if (!host || !from || !/^[^\s<>@]+@[^\s<>@]+$/.test(from)) throw new Error('SMTP needs SMTP_HOST, DUBI_MAIL_FROM (an email address), and usually SMTP_USER and SMTP_PASS');
        const cfg = { host, port, secure: env.SMTP_INSECURE !== '1', user: env.SMTP_USER || '', pass: env.SMTP_PASS || '', fromEmail: from, fromName: brand };
        return { name: 'smtp', real: true, send: (to, code) => smtpSend(cfg, to, subject(code), text(code)) };
    }
    if (provider === 'brevo') {
        const key = env.BREVO_API_KEY; if (!key || !from) throw new Error('Brevo needs BREVO_API_KEY and DUBI_MAIL_FROM (a sender address you verified in Brevo)');
        const base = env.DUBI_MAIL_BASE || 'https://api.brevo.com';
        return { name: 'brevo', real: true, send: (to, code) => httpJson(base + '/v3/smtp/email', { 'api-key': key }, { sender: { email: from, name: brand }, to: [{ email: to }], subject: subject(code), textContent: text(code) }) };
    }
    if (provider) throw new Error('Unknown DUBI_MAIL_PROVIDER: ' + provider);
    return { name: 'console', real: false, send: async (to, code) => { console.log(`[OTP] ${to} -> ${code}   (development: printed here, no email provider configured)`); } };
}
module.exports = { createMailer };