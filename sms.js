'use strict';
// Sends login codes by SMS. Provider chosen by DUBI_SMS_PROVIDER: "twilio" | "africastalking" | (unset = print to the console, development only).
// Secrets come only from environment variables and are never logged.
const https = require('https');
const http = require('http');

function post(urlStr, headers, form) {
    return new Promise((resolve, reject) => {
        const u = new URL(urlStr), body = new URLSearchParams(form).toString();
        const lib = u.protocol === 'http:' ? http : https;
        const req = lib.request(u, { method: 'POST', timeout: 10000, headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) }, headers) }, res => {
            let s = ''; res.on('data', c => { if (s.length < 4000) s += c; }); res.on('end', () => res.statusCode < 300 ? resolve(s) : reject(new Error('sms_http_' + res.statusCode)));
        });
        req.on('timeout', () => req.destroy(new Error('sms_timeout'))); req.on('error', reject); req.end(body);
    });
}

function createSms(env) {
    const provider = (env.DUBI_SMS_PROVIDER || '').toLowerCase();
    const brand = env.DUBI_SMS_BRAND || 'DUBI';
    const text = code => `${brand}: your verification code is ${code}. Don't share it with anyone.`;
    if (provider === 'twilio') {
        const sid = env.TWILIO_ACCOUNT_SID, tok = env.TWILIO_AUTH_TOKEN, from = env.TWILIO_FROM, svc = env.TWILIO_MESSAGING_SERVICE_SID;
        if (!sid || !tok || !(from || svc)) throw new Error('Twilio needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM (or TWILIO_MESSAGING_SERVICE_SID)');
        const base = env.DUBI_SMS_BASE || 'https://api.twilio.com';
        return { name: 'twilio', real: true, send: (phone, code) => post(`${base}/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
            { Authorization: 'Basic ' + Buffer.from(sid + ':' + tok).toString('base64') },
            Object.assign({ To: phone, Body: text(code) }, svc ? { MessagingServiceSid: svc } : { From: from })) };
    }
    if (provider === 'africastalking') {
        const user = env.AT_USERNAME, key = env.AT_API_KEY;
        if (!user || !key) throw new Error("Africa's Talking needs AT_USERNAME and AT_API_KEY");
        const base = env.DUBI_SMS_BASE || (user === 'sandbox' ? 'https://api.sandbox.africastalking.com' : 'https://api.africastalking.com');
        return { name: 'africastalking', real: true, send: (phone, code) => post(`${base}/version1/messaging`, { apiKey: key, Accept: 'application/json' },
            Object.assign({ username: user, to: phone, message: text(code) }, env.AT_SENDER_ID ? { from: env.AT_SENDER_ID } : {})) };
    }
    if (provider) throw new Error('Unknown DUBI_SMS_PROVIDER: ' + provider);
    return { name: 'console', real: false, send: async (phone, code) => { console.log(`[OTP] ${phone} -> ${code}   (development: printed here, no SMS provider configured)`); } };
}
module.exports = { createSms };