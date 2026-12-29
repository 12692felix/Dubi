// =============================================
// DUBI - net.js  (Phase 10: accounts + realtime)
// Loaded BEFORE the other scripts.  Decides demo vs real mode, owns the
// login screen, REST calls, the WebSocket and the send/ack/deliver/read flow.
// Demo mode = the old fully-local app.  Real mode = chats come from the server.
// =============================================

const AUTH_KEY = 'dubi_auth';       // {user, accessToken, refreshToken, sessionId}
const MODE_KEY = 'dubi_mode';       // 'demo' once the visitor chose the offline demo

const NET = (() => {
    let auth = null;
    try { auth = JSON.parse(localStorage.getItem(AUTH_KEY)); } catch (e) { /* none */ }
    if (auth && !(auth.refreshToken && auth.user)) auth = null;
    let mode = auth ? 'real' : null;
    if (!mode) { try { mode = localStorage.getItem(MODE_KEY) === 'demo' ? 'demo' : 'pending'; } catch (e) { mode = 'pending'; } }
    // every storage key gets a suffix so demo data and each account stay separate
    const suffix = mode === 'real' ? '_u_' + auth.user.id : mode === 'pending' ? '_pending' : '';
    return { mode, real: mode === 'real', auth, suffix, ws: null, ready: false };
})();
const NET_SUFFIX = NET.suffix;

// ---------- helpers ----------
const netEl = (id) => document.getElementById(id);
function netStoreAuth() { try { localStorage.setItem(AUTH_KEY, JSON.stringify(NET.auth)); } catch (e) { /* ignore */ } }
function netDeviceName() {
    const ua = navigator.userAgent;
    const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
    return br + (os ? ' on ' + os : '');
}
function netJwtExp(t) { try { return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000; } catch (e) { return 0; } }

// ---------- REST ----------
let refreshing = null;
function netRefresh() {
    if (refreshing) return refreshing;
    refreshing = fetch('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: NET.auth.refreshToken }) })
        .then(async r => {
            if (r.status === 401) { netForceLogout(); throw new Error('session_ended'); }
            if (!r.ok) throw new Error('refresh_failed');
            const d = await r.json();
            Object.assign(NET.auth, { accessToken: d.accessToken, refreshToken: d.refreshToken, user: d.user });
            netStoreAuth();
            return d;
        })
        .finally(() => { refreshing = null; });
    return refreshing;
}
async function netApi(method, path, body, retried) {
    if (NET.auth && netJwtExp(NET.auth.accessToken) - Date.now() < 20000 && !retried) await netRefresh();
    const r = await fetch(path, {
        method,
        headers: Object.assign({ 'Content-Type': 'application/json' }, NET.auth ? { Authorization: 'Bearer ' + NET.auth.accessToken } : {}),
        body: body ? JSON.stringify(body) : undefined
    });
    if (r.status === 401 && NET.auth && !retried) { await netRefresh(); return netApi(method, path, body, true); }
    let data = {}; try { data = await r.json(); } catch (e) { /* empty */ }
    if (!r.ok) { const err = new Error(data.error || 'request_failed'); err.status = r.status; err.data = data; throw err; }
    return data;
}

// the session was ended on the server (logged out from another device)
function netForceLogout() {
    try { localStorage.removeItem(AUTH_KEY); localStorage.removeItem(MODE_KEY); } catch (e) { /* ignore */ }
    NET.auth = null;
    if (NET.ws) try { NET.ws.close(); } catch (e) { /* ignore */ }
    isActiveTab = false;                 // stop anything from saving
    location.reload();
}
async function netLogout() {   // called by logOut() in panels.js
    try { await netPushOff(true); } catch (e) { /* ignore */ }
    if (NET.real) await e2eForget();
    if (NET.real && NET.auth) { try { await netApi('POST', '/api/auth/logout'); } catch (e) { /* offline: server session expires unused */ } }
    try { localStorage.removeItem(AUTH_KEY); localStorage.removeItem(MODE_KEY); localStorage.removeItem(netSeqKey()); } catch (e) { /* ignore */ }
    if (NET.ws) try { NET.ws.close(); } catch (e) { /* ignore */ }
}

// ---------- login screen ----------
// Sign in with a phone number, an email address, or both. Every address you give gets its OWN 6-digit code.
function netBuildLogin() {
    const o = document.createElement('div');
    o.id = 'loginOverlay'; o.className = 'login-overlay';
    o.innerHTML = `
      <div class="login-card">
        <div class="login-logo">DUBI</div>
        <div class="login-step" id="lgPhone">
          <h2 id="lgTitle">Enter your phone number</h2>
          <div class="login-tabs" role="tablist" aria-label="Sign in with">
            <button type="button" class="login-tab active" id="lgTabPhone" role="tab" aria-selected="true">Phone</button>
            <button type="button" class="login-tab" id="lgTabEmail" role="tab" aria-selected="false">Email</button>
          </div>
          <p class="login-sub" id="lgSub">DUBI will send you a 6-digit code to confirm it.</p>
          <input id="lgPhoneInput" class="field" type="tel" placeholder="+254 7XX XXX XXX" autocomplete="tel" maxlength="20" aria-label="Phone number">
          <input id="lgEmailInput" class="field hidden" type="email" placeholder="you@example.com" autocomplete="email" maxlength="120" aria-label="Email address" autocapitalize="off" spellcheck="false">
          <button class="login-link login-both" id="lgBoth" type="button">Use both phone and email</button>
          <div class="form-error" id="lgPhoneErr"></div>
          <button class="login-btn" id="lgPhoneBtn">Next</button>
          <button class="login-link" id="lgDemo">Use offline demo mode</button>
        </div>
        <div class="login-step hidden" id="lgOtp">
          <h2>Enter your code</h2>
          <p class="login-sub" id="lgOtpSub"></p>
          <label class="field-label" id="lgCodeLabel" for="lgCodeInput"></label>
          <input id="lgCodeInput" class="field" inputmode="numeric" placeholder="6-digit code" maxlength="6" autocomplete="one-time-code">
          <label class="field-label hidden" id="lgCodeLabel2" for="lgCodeInput2"></label>
          <input id="lgCodeInput2" class="field hidden" inputmode="numeric" placeholder="6-digit code" maxlength="6" autocomplete="off">
          <input id="lgNameInput" class="field hidden" placeholder="Your name" maxlength="25">
          <div class="form-error" id="lgOtpErr"></div>
          <button class="login-btn" id="lgOtpBtn">Verify</button>
          <button class="login-link" id="lgBack">Wrong number or email?</button>
        </div>
      </div>`;
    document.body.appendChild(o);

    let mode = 'phone', both = false, sent = { phone: '', email: '' };
    const show = (id) => { ['lgPhone', 'lgOtp'].forEach(x => netEl(x).classList.toggle('hidden', x !== id)); };
    const phoneErr = netEl('lgPhoneErr'), otpErr = netEl('lgOtpErr');
    const hide = (id, on) => netEl(id).classList.toggle('hidden', on);
    function layout() {
        const showPhone = both || mode === 'phone', showEmail = both || mode === 'email';
        hide('lgPhoneInput', !showPhone); hide('lgEmailInput', !showEmail);
        netEl('lgTabPhone').classList.toggle('active', mode === 'phone' && !both); netEl('lgTabEmail').classList.toggle('active', mode === 'email' && !both);
        netEl('lgTabPhone').setAttribute('aria-selected', String(mode === 'phone' && !both)); netEl('lgTabEmail').setAttribute('aria-selected', String(mode === 'email' && !both));
        netEl('lgTitle').textContent = both ? 'Enter your phone and email' : mode === 'phone' ? 'Enter your phone number' : 'Enter your email address';
        netEl('lgSub').textContent = both ? 'You will get a separate code at each, so DUBI knows both are yours.' : mode === 'phone' ? 'DUBI will send you a 6-digit code to confirm it.' : 'DUBI will email you a 6-digit code. No phone number needed.';
        netEl('lgBoth').textContent = both ? 'Use only one' : 'Use both phone and email';
        phoneErr.textContent = '';
    }
    netEl('lgTabPhone').addEventListener('click', () => { mode = 'phone'; both = false; layout(); netEl('lgPhoneInput').focus(); });
    netEl('lgTabEmail').addEventListener('click', () => { mode = 'email'; both = false; layout(); netEl('lgEmailInput').focus(); });
    netEl('lgBoth').addEventListener('click', () => { both = !both; layout(); (both || mode === 'phone' ? netEl('lgPhoneInput') : netEl('lgEmailInput')).focus(); });
    netEl('lgDemo').addEventListener('click', () => {
        try { localStorage.removeItem('dubi_data_v2_pending'); localStorage.setItem(MODE_KEY, 'demo'); } catch (e) { /* ignore */ }
        location.reload();
    });
    netEl('lgBack').addEventListener('click', () => { show('lgPhone'); layout(); (both || mode === 'phone' ? netEl('lgPhoneInput') : netEl('lgEmailInput')).focus(); });
    const ids = () => { const o = {}; if (both || mode === 'phone') o.phone = netEl('lgPhoneInput').value.trim(); if (both || mode === 'email') o.email = netEl('lgEmailInput').value.trim().toLowerCase(); return o; };

    async function requestOtp() {
        phoneErr.textContent = '';
        const btn = netEl('lgPhoneBtn'); btn.disabled = true;
        try {
            const want = ids();
            if (want.phone === '') throw new Error('invalid_phone');
            if (want.email === '') throw new Error('invalid_email');
            const sentRes = await netApi('POST', '/api/auth/request-otp', want); const via = sentRes.via || {};
            sent = { phone: want.phone || '', email: want.email || '' };
            const where = [];
            if (want.phone) where.push({ k: 'phone', text: 'phone ' + want.phone, hint: via.phone === 'console' ? ' (Demo: it is printed in the server console.)' : '' });
            if (want.email) where.push({ k: 'email', text: 'email ' + want.email, hint: via.email === 'console' ? ' (Demo: it is printed in the server console.)' : ' Check your spam folder if it does not arrive.' });
            netEl('lgOtpSub').textContent = 'We sent ' + (where.length > 1 ? 'a code to each.' : 'a code to your ' + where[0].text + '.') + where.map(w => w.hint).join('');
            const first = where[0], second = where[1];
            netEl('lgCodeLabel').textContent = 'Code sent to your ' + first.text;  netEl('lgCodeLabel').classList.toggle('hidden', where.length < 2);
            hide('lgCodeInput2', !second); hide('lgCodeLabel2', !second);
            if (second) netEl('lgCodeLabel2').textContent = 'Code sent to your ' + second.text;
            netEl('lgCodeInput').dataset.field = first.k; netEl('lgCodeInput2').dataset.field = second ? second.k : '';
            netEl('lgNameInput').classList.add('hidden');
            ['lgCodeInput', 'lgCodeInput2', 'lgNameInput'].forEach(i => { netEl(i).value = ''; });
            show('lgOtp'); netEl('lgCodeInput').focus();
        } catch (e) {
            phoneErr.textContent = e.message === 'invalid_phone' ? 'Enter your number with the country code, e.g. +254 712 345 678'
                : e.message === 'invalid_email' ? 'Enter a valid email address, e.g. you@example.com'
                : e.message === 'email_disabled' ? 'Email sign-in is turned off on this server.'
                : e.message === 'too_many_requests' ? 'Too many codes requested. Try again in a few minutes.' : 'Could not reach the server.';
        }
        btn.disabled = false;
    }
    async function verify() {
        otpErr.textContent = '';
        const btn = netEl('lgOtpBtn'); btn.disabled = true;
        try {
            const body = { name: netEl('lgNameInput').value.trim(), device: netDeviceName(), codes: {} };
            if (sent.phone) body.phone = sent.phone;
            if (sent.email) body.email = sent.email;
            [netEl('lgCodeInput'), netEl('lgCodeInput2')].forEach(i => { if (i.dataset.field) body.codes[i.dataset.field] = i.value.trim(); });
            const d = await netApi('POST', '/api/auth/verify-otp', body);
            NET.auth = { user: d.user, accessToken: d.accessToken, refreshToken: d.refreshToken, sessionId: d.sessionId };
            netStoreAuth();
            try {
                localStorage.removeItem('dubi_data_v2_pending');
                const pk = 'dubi_profile_u_' + d.user.id;   // seed this account's profile once
                if (!localStorage.getItem(pk)) localStorage.setItem(pk, JSON.stringify({ name: d.user.name, about: d.user.about, phone: d.user.phone, email: d.user.email, photo: null }));
                localStorage.setItem('dubi_settings_u_' + d.user.id, JSON.stringify({ lastSeen: d.user.privacy.lastSeen, readReceipts: d.user.privacy.readReceipts }));
            } catch (e) { /* ignore */ }
            location.reload();
        } catch (e) {
            if (e.message === 'name_required') { netEl('lgNameInput').classList.remove('hidden'); netEl('lgNameInput').focus(); }
            const which = e.data && e.data.field ? (e.data.field === 'email' ? 'email' : 'phone') + ' code' : 'code';
            otpErr.textContent = ({ wrong: `That ${which} is not right.`, expired: 'A code expired. Go back and request new codes.', too_many_attempts: 'Too many attempts. Go back and request new codes.',
                name_required: 'Enter your name to create your account.',
                identifier_conflict: 'That phone and email already belong to two different DUBI accounts.' })[e.message] || 'Could not verify. Try again.';
            btn.disabled = false;
        }
    }
    netEl('lgPhoneBtn').addEventListener('click', requestOtp);
    netEl('lgOtpBtn').addEventListener('click', verify);
    [netEl('lgPhoneInput'), netEl('lgEmailInput')].forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') requestOtp(); }));
    ['lgCodeInput', 'lgCodeInput2', 'lgNameInput'].forEach(i => netEl(i).addEventListener('keydown', e => { if (e.key === 'Enter') verify(); }));
    layout(); netEl('lgPhoneInput').focus();
    fetch('/api/auth/methods').then(r => r.json()).then(m => {            // hide the email options when this server can't send email
        if (m && m.email === false) { netEl('lgTabEmail').classList.add('hidden'); netEl('lgBoth').classList.add('hidden'); netEl('lgTabPhone').parentElement.classList.add('hidden'); }
    }).catch(() => { /* keep both options */ });
}
document.addEventListener('DOMContentLoaded', () => {
    if (NET.mode !== 'pending') return;
    netBuildLogin();
    if (location.protocol === 'file:') {   // opened by double-clicking index.html: there is no server behind it
        netEl('lgPhoneErr').innerHTML = 'Open <b>http://localhost:3000</b> (run <code>npm start</code>) to sign in. Offline demo mode works from here.';
        netEl('lgPhoneBtn').disabled = true;
    }
});

// ---------- sync cursor ----------
function netSeqKey() { return 'dubi_net_seq' + NET_SUFFIX; }
function netGetSeq() { try { return +localStorage.getItem(netSeqKey()) || 0; } catch (e) { return 0; } }
function netSetSeq(n) { try { if (n > netGetSeq()) localStorage.setItem(netSeqKey(), String(n)); } catch (e) { /* ignore */ } }

// ---------- chats from the server ----------
function netEnsureChat(user) {
    let c = getChat(user.id);
    if (!c) {
        c = normalizeChat({ id: user.id, name: user.name, phone: user.phone, real: true, hidden: true, messages: [], lastSeen: 0 });
        chats.push(c);
    }
    return c;
}

// Local numbers work like in WhatsApp: "0711 303 087" or "711303087" gets the country code of your own number (Kenya +254 if you signed in by email).
const NET_CCS = ['254','255','256','250','257','251','252','253','211','260','263','265','267','264','258','27','234','233','225','221','237','212','213','216','20','1','44','33','49','34','39','31','32','41','43','46','47','45','358','48','351','353','7','81','82','86','91','92','880','94','60','62','63','65','66','84','61','64','55','54','56','57','51','58','52','971','966','972','90','98','964'];
function netOwnCc() {
    const p = String((NET.auth && NET.auth.user && NET.auth.user.phone) || '').replace(/\D/g, '');
    const m = p ? NET_CCS.filter(c => p.startsWith(c)).sort((a, b) => b.length - a.length)[0] : '';
    return m || '254';
}
function netNormalizePhoneInput(raw) {
    const s = String(raw || '').trim();
    if (!s || s.includes('@')) return s;
    if (s.startsWith('+')) return '+' + s.replace(/\D/g, '');
    const d = s.replace(/\D/g, '');
    if (d.startsWith('00')) return '+' + d.slice(2);
    if (d.startsWith('0')) return '+' + netOwnCc() + d.slice(1);
    return d.length <= 9 ? '+' + netOwnCc() + d : '+' + d;
}
const netInviteText = () => 'Join me on DUBI, a private messenger: ' + location.origin;
async function netInvite() {
    const text = netInviteText();
    try { if (navigator.share) { await navigator.share({ text }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    copyToClipboard(text).then(() => showToast('Invite copied. Paste it in any chat or message.'));
}
async function netLookupContact(who) {          // -> { user } | null (not on DUBI); throws Error with a readable message
    who = netNormalizePhoneInput(who);
    const byEmail = who.includes('@');
    try { return await netApi('GET', '/api/users/lookup?' + (byEmail ? 'email=' : 'phone=') + encodeURIComponent(byEmail ? who.toLowerCase() : who)); }
    catch (e) {
        if (e.message === 'not_on_dubi') return null;
        throw new Error(e.message === 'invalid_phone' ? 'Enter the number with the country code' : e.message === 'invalid_email' ? 'Enter a valid email address' : e.message === 'too_many_lookups' ? 'Too many lookups for now. Try again in a while.' : 'Could not reach the server');
    }
}

async function netAddContact(name, who) {   // used by "New contact" in real mode; "who" is a phone number or an email address
    who = netNormalizePhoneInput(who);
    let d; const byEmail = String(who).includes('@');
    try { d = await netApi('GET', '/api/users/lookup?' + (byEmail ? 'email=' : 'phone=') + encodeURIComponent(byEmail ? String(who).trim().toLowerCase() : who)); }
    catch (e) { throw new Error(e.message === 'not_on_dubi' ? (byEmail ? 'That email isn\'t on DUBI' : 'That number isn\'t on DUBI') : e.message === 'invalid_phone' ? 'Enter the number with the country code' : e.message === 'invalid_email' ? 'Enter a valid email address' : e.message === 'too_many_lookups' ? 'Too many lookups for now. Try again in a while.' : 'Could not reach the server'); }
    if (d.user.id === NET.auth.user.id) throw new Error(byEmail ? 'That\'s your own email' : 'That\'s your own number');
    const c = netEnsureChat(d.user); c.groupOnly = false;
    c.name = name || d.user.name; c.phone = d.user.phone;
    netApplyPresence(d.presence);
    saveData();
    return c;
}

function netApplyPresence(p) {
    const c = getChat(p.user);
    if (!c) return;
    onlineUntil[p.user] = p.online ? Date.now() + 3600 * 1000 * 24 : 0;
    c.lastSeen = p.lastSeen || 0;
    saveData();
    renderSidebar();
    if (activeChatId === p.user) renderHeaderStatus();
}

// merge /api/sync into local chats
// Turns a server message (encrypted envelope, or legacy plaintext) into {text, media, contact, reply}.
async function netOpen(d) {
    if (!d.enc) return { text: d.text || '', media: d.media, contact: d.contact, reply: d.reply };
    for (let i = 0; i < 100 && !E2E.ready; i++) await new Promise(r => setTimeout(r, 100));   // the socket can push messages before our key is loaded
    const body = await e2eDecrypt(d);
    if (!body) return { text: '🔒 This message could not be decrypted.', undecryptable: true };
    return netCleanBody(body);
}

// The server can't see inside an envelope, so the RECEIVING client validates everything a sender controls.
const NET_KINDS = ['image', 'video', 'audio', 'doc'];
const RG_ID = /^g-[a-z0-9]{4,40}$/;
function netCleanBody(b) {
    const str = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, n) : '';
    const txt = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, n) : '';   // keeps line breaks and tabs
    const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v)) ? Math.min(hi, Math.max(lo, v)) : undefined;
    const out = { text: txt(b && b.t, 8000) };
    if (b && Array.isArray(b.media) && b.media.length && b.media.length <= 30) {
        const items = [];
        for (const m of b.media) {
            if (!m || typeof m.mid !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(m.mid) || !NET_KINDS.includes(m.kind)) { items.length = 0; break; }
            const it = { mid: m.mid, kind: m.kind, name: str(m.name, 120) || 'file', size: num(m.size, 0, 1e10) || 0 };
            const mm = String(m.mime || '').toLowerCase();
            const okMime = /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,100}$/.test(mm) && !/html|xml|svg|javascript|ecmascript/.test(mm) && (m.kind === 'doc' || mm.startsWith(m.kind + '/'));
            it.mime = okMime ? mm : 'application/octet-stream';
            if (typeof m.key === 'string' && /^[A-Za-z0-9+\/=_-]{20,64}$/.test(m.key)) it.key = m.key;
            if (typeof m.iv === 'string' && /^[A-Za-z0-9+\/=_-]{8,32}$/.test(m.iv)) it.iv = m.iv;
            const w = num(m.w, 0, 20000), h = num(m.h, 0, 20000), du = num(m.duration, 0, 86400);
            if (w) it.w = Math.round(w); if (h) it.h = Math.round(h); if (du !== undefined) it.duration = du;
            if (Array.isArray(m.peaks)) it.peaks = m.peaks.slice(0, 64).map(x => Math.round(100 * (num(x, 0, 1) || 0)) / 100);
            if (typeof m.thumb === 'string' && m.thumb.length <= 24000 && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(m.thumb)) it.thumb = m.thumb;
            items.push(it);
        }
        if (items.length) out.media = items;
    }
    if (b && b.contact && typeof b.contact === 'object') { const name = str(b.contact.name, 40); if (name) out.contact = { name, phone: str(b.contact.phone, 24) }; }
    if (b && b.reply && typeof b.reply === 'object' && typeof b.reply.id === 'string') out.reply = { id: b.reply.id.slice(0, 64), text: txt(b.reply.text, 200) };
    if (b && b.g && typeof b.g === 'object' && RG_ID.test(b.g.id || '')) {
        const mid = typeof b.g.mid === 'string' && /^[\w.-]{4,64}$/.test(b.g.mid) ? b.g.mid : '';
        out.g = { id: b.g.id, mid };
    }
    const gc = b && b.gc;       // group management: roster snapshot or "I left"
    if (gc && typeof gc === 'object' && RG_ID.test(gc.id || '')) {
        if (gc.op === 'leave') out.gc = { op: 'leave', id: gc.id };
        else if (gc.op === 'snap' && Array.isArray(gc.members) && gc.members.length <= 40 && Number.isInteger(gc.v) && gc.v >= 1 && gc.v < 1e9) {
            const seen = new Set(), members = [];
            for (const m of gc.members) if (m && typeof m.id === 'string' && /^[\w-]{4,64}$/.test(m.id) && !seen.has(m.id)) { seen.add(m.id); members.push({ id: m.id, role: m.role === 'admin' ? 'admin' : 'member' }); }
            out.gc = { op: 'snap', id: gc.id, v: gc.v, name: str(gc.name, 25) || 'Group', desc: txt(gc.desc, 500), sendMessages: gc.sendMessages === 'admins' ? 'admins' : 'all', members };
        }
    }
    const pl = b && b.poll;
    if (pl && typeof pl === 'object' && Array.isArray(pl.opts) && pl.opts.length >= 2 && pl.opts.length <= 12) {
        const ids = new Set(), opts = [];
        for (const o of pl.opts) {
            const id = o && typeof o.id === 'string' && /^[\w.-]{1,40}$/.test(o.id) ? o.id : '', text = str(o && o.text, 100);
            if (!id || !text || ids.has(id)) { opts.length = 0; break; }
            ids.add(id); opts.push({ id, text });
        }
        const q = str(pl.q, 200);
        if (opts.length >= 2 && q) out.poll = { q, opts, multi: !!pl.multi };
    }
    const SID = /^[\w.-]{4,64}$/;
    const st = b && b.st;       // a status update (story) posted by a contact
    if (st && typeof st === 'object' && SID.test(st.id || '') && ['text', 'image', 'video'].includes(st.kind)) {
        const s = { id: st.id, kind: st.kind, ts: num(st.ts, 0, 4e12) || Date.now() };
        if (st.kind === 'text') { s.text = txt(st.text, 700); s.bg = /^#[0-9a-f]{6}$/i.test(st.bg || '') ? st.bg : '#d32f2f'; s.font = Math.min(5, Math.max(0, Math.round(num(st.font, 0, 5) || 0))); if (s.text.trim()) out.st = s; }
        else if (st.media && typeof st.media === 'object') {
            const m = st.media, ok = typeof m.mid === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(m.mid) && typeof m.key === 'string' && /^[A-Za-z0-9+\/=_-]{20,64}$/.test(m.key) && typeof m.iv === 'string' && /^[A-Za-z0-9+\/=_-]{8,32}$/.test(m.iv);
            if (ok) {
                s.caption = txt(st.caption, 700);
                s.media = { mid: m.mid, key: m.key, iv: m.iv, size: num(m.size, 0, 1e10) || 0, w: Math.round(num(m.w, 0, 20000) || 0), h: Math.round(num(m.h, 0, 20000) || 0), duration: num(m.duration, 0, 86400) || 0 };
                const mm = String(m.mime || '').toLowerCase(); s.media.mime = new RegExp('^' + st.kind + '/[a-z0-9.+-]{1,60}$').test(mm) && !/svg|xml|html/.test(mm) ? mm : 'application/octet-stream';
                if (typeof m.thumb === 'string' && m.thumb.length <= 24000 && /^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(m.thumb)) s.media.thumb = m.thumb;
                out.st = s;
            }
        }
    }
    if (b && b.sd && typeof b.sd === 'object' && SID.test(b.sd.id || '')) out.sd = { id: b.sd.id };      // status deleted
    if (b && b.sv && typeof b.sv === 'object' && SID.test(b.sv.id || '')) out.sv = { id: b.sv.id };      // I viewed your status
    const c = b && b.ctl;       // control message: react / edit / delete-for-everyone aimed at an earlier message
    if (c && typeof c === 'object' && typeof c.target === 'string' && c.target.length <= 64 && ['react', 'edit', 'del', 'vote'].includes(c.op)) {
        out.ctl = { op: c.op, target: c.target };
        if (c.op === 'react') out.ctl.emoji = str(c.emoji, 16);
        if (c.op === 'vote') {
            out.ctl.opts = Array.isArray(c.opts) ? c.opts.filter(i => typeof i === 'string' && /^[\w.-]{1,40}$/.test(i)).slice(0, 12) : [];
        }
        if (c.op === 'edit') { out.ctl.text = txt(c.text, 8000); if (!out.ctl.text.trim()) delete out.ctl; }
    }
    return out;
}

async function netSync() {
    const d = await netApi('GET', '/api/sync');
    const me = NET.auth.user.id, since = netGetSeq();
    let maxSeq = since, changed = false;
    d.peers.forEach(p => { netEnsureChat(p.user); });
    for (const m of d.messages) {
        maxSeq = Math.max(maxSeq, m.seq || 0);
        const mine = m.from === me, peerId = mine ? m.to : m.from;
        if (mine && m.id.includes('~')) rgOnStatus(m.id, m.status);   // group ticks after a reload
        const chat = getChat(peerId); if (!chat) continue;
        const local = findMsg(chat, m.id);
        if (local) { if (mine) setMessageStatus(chat.id, m.id, m.status); continue; }
        if ((m.seq || 0) <= since) continue;                 // already seen on this device (maybe deleted since)
        if (!mine && m.status === 'sent') continue;          // the socket will push it
        const o = await netOpen(m);
        if (mine && o.undecryptable) continue;
        if ((o.g || o.gc || o.st || o.sd || o.sv) && !o.undecryptable) { await rgOnIncoming(m, o, mine, { quiet: true, seen: m.status === 'read' }); if (!mine && m.status !== 'read') netSend2({ t: 'delivered', id: m.id }); changed = true; continue; }
        if (o.ctl) { netApplyCtl(chat, o.ctl, mine); if (!mine) netSend2({ t: 'delivered', id: m.id }); changed = true; continue; }
        const msg = Object.assign({ id: m.id, text: o.text, sender: mine ? 'me' : 'them', timestamp: m.ts, status: mine ? m.status : 'read' }, netIncomingExtra(chat, o));
        if (o.undecryptable) msg.undecryptable = true;
        chat.messages.push(msg); changed = true;
        chat.hidden = false; touchChat(chat, m.ts);
        if (!mine && m.status !== 'read') { chat.unread += 1; netSend2({ t: 'delivered', id: m.id }); }
    }
    netSetSeq(maxSeq);
    chats.forEach(c => { if (c.real) c.messages.sort((a, b) => a.timestamp - b.timestamp); });
    d.peers.forEach(p => netApplyPresence(p.presence));
    rtcMergeSync(d.calls);
    if (changed) { saveData(); renderSidebar(); if (activeChatId) renderMessages('keep'); updateAttention(); }
    netChatViewed(getActiveChat());
}

// ---------- websocket ----------
let wsRetry = 0, wsNextTry = 0, wsConnecting = false;
const wsChatOf = {};   // msgId -> chatId for in-flight messages

function netSend2(obj) { if (NET.ws && NET.ws.readyState === 1) { NET.ws.send(JSON.stringify(obj)); return true; } return false; }

async function netConnect() {
    if (wsConnecting || NET.ws) return;
    wsConnecting = true;
    try {
        if (netJwtExp(NET.auth.accessToken) - Date.now() < 30000) await netRefresh();
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(NET.auth.accessToken)}`);
        NET.ws = ws;
        ws.onmessage = (e) => { let d; try { d = JSON.parse(e.data); } catch (x) { return; } netOnMessage(d); };
        ws.onclose = async (e) => {
            if (NET.ws === ws) NET.ws = null;
            NET.ready = false;
            wsConnecting = false;
            typingChats.clear(); renderSidebar(); renderHeaderStatus();
            if (e.code === 4401) {
                try { await netRefresh(); wsNextTry = 0; } catch (x) { return; }   // refresh failing with 401 logs out inside netRefresh
            } else {
                wsRetry = Math.min(wsRetry + 1, 6);
                wsNextTry = Date.now() + Math.min(15000, 500 * 2 ** wsRetry);
            }
            netUpdateBanner();
        };
        ws.onerror = () => {};
    } catch (e) {
        wsConnecting = false; NET.ws = null;
        wsRetry = Math.min(wsRetry + 1, 6);
        wsNextTry = Date.now() + Math.min(15000, 500 * 2 ** wsRetry);
    }
}
function netDisconnect() { if (NET.ws) { try { NET.ws.close(); } catch (e) { /* ignore */ } NET.ws = null; NET.ready = false; wsConnecting = false; } }

function netUpdateBanner() {
    const b = netEl('offlineBanner'); if (!b || !NET.real) return;
    const down = !navigator.onLine || (isActiveTab && !NET.ready && Date.now() - BOOT_TIME > 4000);
    b.classList.toggle('hidden', !down);
}

function netOnMessage(d) {
    switch (d.t) {
        case 'hello':
            wsConnecting = false; wsRetry = 0; NET.ready = true; netPushSync(); netCheckCallPath();
            NET.auth.user = d.user; netStoreAuth();
            netUpdateBanner();
            (async () => {
                try { await e2eInit(); } catch (e) { console.warn('encryption setup failed', e); showToast('Encryption could not start: ' + e.message); }
                try { netPushBlocks(); await netSync(); } catch (e) { console.warn('sync failed', e); }
                netResumeUploads(); flushPending();
            })();
            break;
        case 'ack': {
            delete netPending[d.id];
            if (rgOnStatus(d.id, d.status)) break;
            const cid = wsChatOf[d.id] || netFindChatOfMsg(d.id);
            if (cid) setMessageStatus(cid, d.id, d.status);
            delete wsChatOf[d.id];
            break;
        }
        case 'status': {
            if (rgOnStatus(d.id, d.status)) break;
            const cid = netFindChatOfMsg(d.id);
            if (cid) setMessageStatus(cid, d.id, d.status);
            break;
        }
        case 'msg': netInQueue = netInQueue.then(() => netIncoming(d)).catch(e => console.warn('incoming failed', e)); break;
        case 'typing': {
            if (!getChat(d.from)) break;
            setTyping(d.from, d.on);
            clearTimeout(netTypingTimers[d.from]);
            if (d.on) netTypingTimers[d.from] = setTimeout(() => setTyping(d.from, false), 6000);
            break;
        }
        case 'presence': netApplyPresence(d); break;
        case 'call': rtcOnEvent(d); break;
        case 'error': {
            if (d.id && netPending[d.id]) {
                const p = netPending[d.id];
                if (d.code === 'devices_changed' && ++p.tries <= 2) { E2E.peers.clear(); netPostNow(d.id); } else delete netPending[d.id];
                break;
            }
            if (d.id && d.code === 'devices_changed') {   // a device was added/removed: refresh key lists and wrap again (once)
                const cid = netFindChatOfMsg(d.id), chat = cid && getChat(cid), msg = chat && findMsg(chat, d.id);
                if (msg && (netSendTries[d.id] = (netSendTries[d.id] || 0) + 1) <= 2) {
                    E2E.peers.clear();
                    netSend(chat, msg);
                }
                break;
            }
            if (d.id && d.code === 'e2ee_required') { showToast('Encryption is required: reload the app'); break; }
            if (d.id && d.code === 'bad_message') {   // the server will never accept this one: don't retry forever
                const cid = netFindChatOfMsg(d.id), chat = cid && getChat(cid);
                if (chat) { chat.messages = chat.messages.filter(m => m.id !== d.id); saveData(); renderSidebar(); if (activeChatId === cid) renderMessages('keep'); showToast('That message could not be sent'); }
            }
            break;
        }
    }
}
const netTypingTimers = {};
let netInQueue = Promise.resolve();   // decrypting is async: handle messages strictly in arrival order

function netFindChatOfMsg(id) {
    for (const c of chats) if (c.real && c.messages.some(m => m.id === id)) return c.id;
    return null;
}

async function netIncoming(d) {
    netSetSeq(d.seq || 0);
    if (d.mine) {      // sent from my other device
        const chat = netEnsureChat(d.toUser);
        if (findMsg(chat, d.id)) return;
        const o = await netOpen(d);
        if (o.undecryptable) return;
        if (o.g || o.gc || o.st || o.sd || o.sv) { await rgOnIncoming(d, o, true); return; }
        if (o.ctl) { netApplyCtl(chat, o.ctl, true); return; }
        chat.messages.push(Object.assign({ id: d.id, text: o.text, sender: 'me', timestamp: d.ts, status: 'sent' }, netIncomingExtra(chat, o)));
        chat.hidden = false; touchChat(chat, d.ts); saveData(); renderSidebar();
        if (activeChatId === chat.id) renderMessages('bottom');
        return;
    }
    const chat = netEnsureChat(d.fromUser);
    if (findMsg(chat, d.id)) { netSend2({ t: 'delivered', id: d.id }); return; }   // duplicate push
    if (chat.blocked) { netSend2({ t: 'delivered', id: d.id }); return; }
    const o = await netOpen(d);
    if (o.g || o.gc || o.st || o.sd || o.sv) { if (!o.undecryptable) await rgOnIncoming(d, o, false); netSend2({ t: 'delivered', id: d.id }); return; }
    if (o.ctl) { netApplyCtl(chat, o.ctl, false); netSend2({ t: 'delivered', id: d.id }); return; }
    chat.groupOnly = false;
    const extra = netIncomingExtra(chat, o);
    if (o.undecryptable) extra.undecryptable = true;
    receiveMessage(chat.id, o.text, Object.assign({ id: d.id, timestamp: d.ts }, extra));
    (extra.media || []).filter(it => it.size <= AUTO_DOWNLOAD_BYTES).forEach(it => netFetchRemote(it.id, true));
    netSend2({ t: 'delivered', id: d.id });
    if (isViewing(chat.id)) netSend2({ t: 'read', with: chat.id });
}

// ---------- hooks used by app.js ----------
const netSendTries = {};
// ---------- low level: one encrypted envelope to one user, with retry bookkeeping ----------
// Used for control messages and for every group fan-out (a group message is one envelope per member).
const netPending = {};   // wireId -> { to, body, ts, mids, tries }
function netPost(to, wireId, body, ts, mids) {
    if (!netPending[wireId]) netPending[wireId] = { to, body, ts: ts || Date.now(), mids: mids || [], tries: 0 };
    netPostNow(wireId);
}
async function netPostNow(wireId) {
    const p = netPending[wireId];
    if (!p || !NET.ready || !E2E.ready) return;             // netFlushCtl() sends it after (re)connecting
    try {
        const env = await e2eEncrypt(p.to, wireId, p.body);
        const m = { t: 'send', id: wireId, to: p.to, ts: p.ts, enc: env };
        if (p.mids.length) m.mids = p.mids;
        netSend2(m);
    } catch (e) {
        delete netPending[wireId];
        if (e.message === 'peer_has_no_keys' && !netPostNow.warned) { netPostNow.warned = true; showToast("Someone can't receive encrypted messages yet. They need to open DUBI once."); }
    }
}
function netFlushCtl() { Object.keys(netPending).forEach(netPostNow); }

// ---------- control messages (reactions, edits, delete for everyone) ----------
// They travel inside the same end-to-end envelope as chat messages, so the server can't tell them apart.
function netApplyCtl(chat, ctl, mine, fromUser) {
    const msg = findMsg(chat, ctl.target);
    if (!msg || msg.deleted) return;
    const group = isGroup(chat);
    const authored = mine ? msg.sender === 'me' : group ? (msg.sender === 'them' && msg.from === fromUser) : msg.sender === 'them';
    if (ctl.op === 'react') {
        const reactions = Object.assign({}, msg.reactions), who = mine ? 'me' : 'them';
        if (ctl.emoji) reactions[who] = ctl.emoji; else delete reactions[who];
        if (group && !mine) { reactions.by = Object.assign({}, reactions.by); if (ctl.emoji) reactions.by[fromUser] = ctl.emoji; else delete reactions.by[fromUser]; }
        msg.reactions = reactions;
    } else if (ctl.op === 'vote') {
        if (!msg.poll) return;
        const who = mine ? 'me' : group ? fromUser : 'them', ok = new Set(msg.poll.options.map(o => o.id));
        let pick = (ctl.opts || []).filter(i => ok.has(i)); if (!msg.poll.multi) pick = pick.slice(0, 1);
        msg.poll.options.forEach(o => { o.voters = o.voters.filter(v => v !== who); if (pick.includes(o.id)) o.voters.push(who); });
    } else if (!authored) {
        return;                                              // only the author may edit or delete their own message
    } else if (ctl.op === 'edit') {
        if (msg.media || msg.contact || msg.poll || !ctl.text) return;
        msg.text = ctl.text; msg.edited = true;
    } else if (ctl.op === 'del') {
        msg.deleted = true; msg.text = ''; msg.starred = false; msg.forwarded = false; msg.edited = false;
        delete msg.media; delete msg.poll; delete msg.contact; delete msg.reactions; delete msg.replyTo;
        chat.pins = (chat.pins || []).filter(p => p.id !== msg.id);
    }
    saveData(); renderSidebar();
    if (activeChatId === chat.id) renderMessages('keep');
}
function netSendCtl(chat, ctl) {
    if (!NET.real || !chat || !chat.real) return;
    if (isGroup(chat)) { if (!chat.left) rgFanout(chat, newId(), { ctl, g: { id: chat.id } }); return; }
    netPost(chat.id, newId(), { ctl }, Date.now());
}

async function netSend(chat, msg) {
    if (isGroup(chat)) { if (NET.ready && E2E.ready) rgSend(chat, msg); return; }
    chat.groupOnly = false;
    if (!NET.ready) return;                    // flushPending() retries after reconnect
    if (!E2E.ready) { if (!netSend.warned) { netSend.warned = true; showToast(E2E.unavailable ? 'Encryption needs https:// or localhost' : 'Setting up encryption… your message will send in a moment'); } return; }
    wsChatOf[msg.id] = chat.id;
    try {
        const env = await e2eEncrypt(chat.id, msg.id, netBody(msg));
        netSend2({ t: 'send', id: msg.id, to: chat.id, ts: msg.timestamp, enc: env, mids: (msg.media || []).map(m => m.mid).filter(Boolean) });
    } catch (e) {
        if (e.message === 'peer_has_no_keys') showToast(`${chat.name} can't receive encrypted messages yet. They need to open DUBI once.`);
        else console.warn('encrypt failed', e);
    }
}
function netChatViewed(chat) {
    if (!(NET.real && NET.ready && chat && chat.real && isLookingAtApp())) return;
    if (isGroup(chat)) { rgMarkRead(chat); return; }
    netSend2({ t: 'read', with: chat.id });
}
let typingSentAt = 0, typingOffTimer = null;
function netTypingInput() {
    const chat = getActiveChat();
    if (!NET.real || !chat || !chat.real || isGroup(chat) || !NET.ready) return;
    const on = $('messageInput').value.length > 0;
    clearTimeout(typingOffTimer);
    if (!on) { netSend2({ t: 'typing', to: chat.id, on: false }); typingSentAt = 0; return; }
    if (Date.now() - typingSentAt > 3000) { netSend2({ t: 'typing', to: chat.id, on: true }); typingSentAt = Date.now(); }
    typingOffTimer = setTimeout(() => { netSend2({ t: 'typing', to: chat.id, on: false }); typingSentAt = 0; }, 4000);
}
function netStopTyping(chatId) { clearTimeout(typingOffTimer); typingSentAt = 0; netSend2({ t: 'typing', to: chatId, on: false }); }

let pushT = null;
function netPushProfile() {
    if (!NET.real) return;
    clearTimeout(pushT);
    pushT = setTimeout(() => { netApi('PATCH', '/api/me', { name: profile.name, about: profile.about }).catch(() => {}); }, 400);
}
function netPushPrivacy() {
    if (!NET.real) return;
    netApi('PATCH', '/api/me', { privacy: { lastSeen: settings.lastSeen, readReceipts: settings.readReceipts } }).catch(() => {});
}

function netOpenDevices() {   // Settings > Linked devices
    openSidePanel('Linked devices', async (body) => {
        body.innerHTML = '<div class="sp-sub" style="padding:16px">Loading…</div>';
        try {
            const d = await netApi('GET', '/api/sessions');
            body.innerHTML = '';
            d.sessions.sort((a, b) => b.lastUsed - a.lastUsed).forEach(s => {
                const row = el('div', 'sp-row', `<span class="sp-icon">${s.current ? '💻' : '🖥️'}</span><div class="sp-text"><div class="sp-title">${escapeHtml(s.device)}${s.current ? ' (this device)' : ''}</div><div class="sp-sub">Active ${escapeHtml(formatLastSeen(s.lastUsed))}</div></div>`);
                if (!s.current) {
                    const b = el('button', 'sess-out', 'Log out');
                    b.addEventListener('click', async () => {
                        b.disabled = true;
                        try { await netApi('DELETE', '/api/sessions/' + encodeURIComponent(s.id)); showToast('Device logged out'); row.remove(); } catch (e) { b.disabled = false; showToast('Could not log out that device'); }
                    });
                    row.appendChild(b);
                }
                body.appendChild(row);
            });
        } catch (e) { body.innerHTML = '<div class="sp-sub" style="padding:16px">Could not load devices.</div>'; }
    });
}

// the connection supervisor: only the active tab connects; reconnect with backoff
setInterval(() => {
    if (!NET.real || typeof isActiveTab === 'undefined') return;
    if (Date.now() - BOOT_TIME < 1700) return;              // let the two-tab check finish first
    if (isActiveTab && navigator.onLine && !NET.ws && !wsConnecting && Date.now() >= wsNextTry) netConnect();
    if ((!isActiveTab || !navigator.onLine) && NET.ws) netDisconnect();
    netUpdateBanner();
}, 500);
window.addEventListener('online', () => { wsNextTry = 0; });
window.addEventListener('beforeunload', () => { if (NET.ws) try { NET.ws.close(1000); } catch (e) { /* ignore */ } });


// =============================================
// Phase 12: media for real chats
// Files are uploaded to the server (POST /api/media) and referenced by id in the message;
// the receiver downloads them (auto for small files, on demand for big ones) into IndexedDB.
// =============================================
const AUTO_DOWNLOAD_BYTES = 8 * 1024 * 1024;
const netUploads = {};            // msgId -> {xhr, aborted}
const netMediaIndex = new Map();  // local blob id -> media item (for on-demand download)
const netDownloads = new Map();   // local blob id -> in-flight promise

// everything the server must NOT see goes into the encrypted body: text, file keys, names, thumbnails, contact, quote
function netBody(msg) {
    const b = { t: msg.text || '' };
    if (msg.media && msg.media.length) {
        b.media = msg.media.map(m => ({ mid: m.mid, key: m.key, iv: m.iv, kind: m.kind, name: m.name, mime: m.mime, size: m.size, w: m.w, h: m.h, duration: m.duration, peaks: m.peaks, thumb: m.thumb }));
    }
    if (msg.contact) b.contact = { name: msg.contact.name, phone: msg.contact.phone };
    if (msg.poll) b.poll = { q: msg.poll.question, multi: !!msg.poll.multi, opts: msg.poll.options.map(o => ({ id: o.id, text: o.text })) };
    if (msg.replyTo && !String(msg.replyTo.id).startsWith('status:')) b.reply = { id: msg.replyTo.id, text: String(msg.replyTo.text || '').slice(0, 200) };
    return b;
}

// server message -> extra fields for the local message object
function netIncomingExtra(chat, d) {
    const x = {};
    if (d.media && d.media.length) {
        x.media = d.media.map(m => {
            const it = { id: 'r_' + m.mid, mid: m.mid, key: m.key, iv: m.iv, kind: m.kind, name: m.name, mime: m.mime, size: m.size, w: m.w, h: m.h, duration: m.duration, thumb: m.thumb, peaks: m.peaks };
            netMediaIndex.set(it.id, it);
            return it;
        });
    }
    if (d.contact) x.contact = d.contact;
    if (d.poll) x.poll = { question: d.poll.q, multi: d.poll.multi, options: d.poll.opts.map(o => ({ id: o.id, text: o.text, voters: [] })) };
    if (d.reply) { const orig = findMsg(chat, d.reply.id); x.replyTo = { id: d.reply.id, sender: orig ? orig.sender : 'them', text: d.reply.text }; }
    return x;
}

async function netFreshToken() {
    if (netJwtExp(NET.auth.accessToken) - Date.now() < 20000) await netRefresh();
    return NET.auth.accessToken;
}

// ---------- download ----------
function netFindMediaItem(id) {
    if (netMediaIndex.has(id)) return netMediaIndex.get(id);
    for (const c of chats) for (const m of c.messages) for (const it of (m.media || [])) if (it.id === id && it.mid) { netMediaIndex.set(id, it); return it; }
    if (typeof status !== 'undefined') {       // a contact's status update
        const p = status.posts.find(x => x.mediaId === id && x.mid);
        if (p) { const it = { id, mid: p.mid, key: p.key, iv: p.iv, kind: p.kind, mime: p.mime, size: p.size, name: 'status' }; netMediaIndex.set(id, it); return it; }
    }
    return null;
}
function netSafeMime(it) {
    const mime = String(it.mime || '');
    if (it.kind === 'image' && /^image\/(jpeg|png|gif|webp|bmp|avif|svg\+xml)$/.test(mime)) return mime;
    if (it.kind === 'video' && /^video\//.test(mime)) return mime;
    if (it.kind === 'audio' && /^audio\//.test(mime)) return mime;
    return 'application/octet-stream';
}
// used by getBlob() in media.js when a file isn't on this device yet
function netFetchRemote(id, quiet) {
    if (!NET.real) return Promise.resolve(null);
    const it = netFindMediaItem(id);
    if (!it) return Promise.resolve(null);
    if (netDownloads.has(id)) return netDownloads.get(id);
    if (!quiet && it.size > 2 * 1024 * 1024) showToast('Downloading…');
    const p = (async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const r = await fetch('/api/media/' + encodeURIComponent(it.mid), { headers: { Authorization: 'Bearer ' + await netFreshToken() } });
                if (r.status === 401 && attempt === 0) { await netRefresh(); continue; }
                if (!r.ok) return null;
                let buf = await r.arrayBuffer();
                if (it.key) buf = await e2eDecryptFile(buf, it.key, it.iv);       // files are encrypted on the sender's device
                const blob = new Blob([buf], { type: netSafeMime(it) });
                await putBlob(id, blob);
                return blob;
            } catch (e) { if (attempt) return null; }
        }
        return null;
    })().finally(() => netDownloads.delete(id));
    netDownloads.set(id, p);
    return p;
}

// ---------- upload ----------
function netUploadBlob(blob, msgId, onProgress) {
    return new Promise(async (resolve, reject) => {
        let token;
        try { token = await netFreshToken(); } catch (e) { reject(e); return; }
        const rec = netUploads[msgId];
        if (!rec || rec.aborted) { reject(new Error('aborted')); return; }
        const xhr = new XMLHttpRequest();
        rec.xhr = xhr;
        xhr.open('POST', '/api/media');
        xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
        xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
        xhr.onload = () => {
            if (xhr.status === 200) { try { resolve(JSON.parse(xhr.responseText).mid); return; } catch (e) { /* fall through */ } }
            const err = new Error('upload_' + xhr.status); err.status = xhr.status; reject(err);
        };
        xhr.onerror = () => reject(new Error('network'));
        xhr.onabort = () => reject(new Error('aborted'));
        xhr.send(blob);
    });
}

function netPaintUpload(msgId, frac) {
    const el = document.querySelector(`#messages [data-msg-id="${msgId}"] .ring-fg`);
    if (el) el.setAttribute('stroke-dashoffset', (2 * Math.PI * 16 * (1 - frac)).toFixed(1));
}

async function netUploadMsg(chatId, msgId) {
    if (netUploads[msgId] || !NET.real) return;
    const chat = getChat(chatId), msg = findMsg(chat, msgId);
    if (!msg || !msg.media || msg.upload === undefined) return;
    const rec = netUploads[msgId] = { xhr: null, aborted: false };
    const todo = msg.media.filter(it => !it.mid);
    const total = todo.reduce((a, it) => a + (it.size || 1), 0) || 1;
    let done = 0;
    try {
        for (const it of todo) {
            const blob = await getBlob(it.id);
            if (!blob) throw Object.assign(new Error('missing_file'), { permanent: true });
            const sealed = await e2eEncryptFile(blob);                    // the server only ever stores ciphertext
            it.key = sealed.key; it.iv = sealed.iv;
            it.mid = await netUploadBlob(sealed.cipher, msgId, (f) => {
                msg.upload = Math.min(0.97, (done + f * (it.size || 1)) / total);
                netPaintUpload(msgId, msg.upload);
            });
            done += it.size || 1;
            saveData();
        }
        delete netUploads[msgId];
        delete msg._tries;
        if (findMsg(getChat(chatId), msgId)) {
            delete msg.upload;
            saveData();
            if (chatId === activeChatId) renderMessages('keep');
            dispatchMessage(chatId, msgId, { reply: false });
        }
    } catch (e) {
        delete netUploads[msgId];
        if (rec.aborted) return;                                  // the user cancelled
        msg._tries = (msg._tries || 0) + 1;
        const permanent = e.permanent || e.status === 413 || e.status === 401 && msg._tries > 2;
        if (permanent || msg._tries >= 4) {
            const c = getChat(chatId);
            if (c) { c.messages = c.messages.filter(m => m.id !== msgId); saveData(); renderSidebar(); if (activeChatId === chatId) renderMessages('keep'); }
            showToast(e.status === 413 ? 'That file is too large to send' : "Couldn't upload that file. Try again.");
            return;
        }
        saveData();
        setTimeout(() => { if (isActiveTab) netUploadMsg(chatId, msgId); }, 3000 * msg._tries);   // retry with a growing pause
    }
}
function netCancelUpload(msgId) { const r = netUploads[msgId]; if (r) { r.aborted = true; if (r.xhr) r.xhr.abort(); delete netUploads[msgId]; } }

// after a reload or reconnect: finish uploads that were interrupted
function netResumeUploads() {
    chats.forEach(c => { if (c.real) c.messages.forEach(m => { if (m.sender === 'me' && m.upload !== undefined && m.media && !netUploads[m.id]) netUploadMsg(c.id, m.id); }); });
}

// server-side blocking: tell the server who I blocked so it stops delivery, presence, typing and calls itself
function netPushBlocks() {
    if (!NET.real) return;
    netApi('PUT', '/api/blocks', { ids: chats.filter(c => c.real && !isGroup(c) && c.blocked).map(c => c.id) }).catch(() => {});
}

// ---------- push (wake-ups only: the server never sees message text, so the notification just says "New message") ----------
const netPushSupported = () => NET.real && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
async function netPushSync() {
    try {
        if (!netPushSupported() || Notification.permission !== 'granted') return;
        if (!settings.notifications) return netPushOff(false);
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
            const { key } = await netApi('GET', '/api/push/key');
            const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/')), k = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) k[i] = raw.charCodeAt(i);
            sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: k });
        }
        await netApi('POST', '/api/push/subscribe', { endpoint: sub.endpoint });
    } catch (e) { /* push is optional: the app keeps working with the socket */ }
}
async function netPushOff(unsubscribe) {
    try {
        if (!netPushSupported()) return;
        if (NET.auth) await netApi('DELETE', '/api/push/subscribe').catch(() => {});
        if (unsubscribe) { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); }
    } catch (e) { /* ignore */ }
}

// ---------- link / remove a sign-in address (phone or email) ----------
async function netIdRequest(kind, value) { return netApi('POST', '/api/me/identifier/request', { [kind]: value }); }
async function netIdVerify(kind, value, code) { const d = await netApi('POST', '/api/me/identifier/verify', { [kind]: value, code }); netIdApply(d.user); }
async function netIdRemove(kind, code) { const d = await netApi('POST', '/api/me/identifier/remove', { kind, code }); netIdApply(d.user); }
function netIdApply(u) {
    NET.auth.user = u; netStoreAuth();
    profile.phone = u.phone || ''; profile.email = u.email || ''; saveProfile();
}

// ---------- call links ----------
// A call link is an address anyone signed in to DUBI can open to call the person who made it (one-to-one; it rings like a normal call).
const NET_CALL_HASH = /^#call=([a-z0-9]{12,32})$/;      // /call/<token> on the server redirects here
const NET_CALL_PATH = /^\/call\/([a-z0-9]{12,32})\/?$/;
const netCallLinkUrl = (token) => location.origin + '/call/' + token;
let netCallPathDone = false;

function netCheckCallPath() {        // opened from a shared link: ask before calling
    if (netCallPathDone) return; netCallPathDone = true;
    const m = NET_CALL_HASH.exec(location.hash) || NET_CALL_PATH.exec(location.pathname);
    if (!m) return;
    try { history.replaceState(null, '', '/'); } catch (e) { /* ignore */ }
    setTimeout(() => netHandleCallToken(m[1]), 900);
}
async function netHandleCallToken(token) {
    if (typeof startCall !== 'function') return;
    let info;
    try { info = await netApi('GET', '/api/call-links/' + token); }
    catch (e) { showToast(e.status === 404 ? 'This call link is invalid or has expired' : 'Could not open the call link'); return; }
    if (info.mine) { showToast('That is your own call link. Share it so others can call you.'); return; }
    const kind = info.kind === 'video' ? 'video' : 'voice';
    const body = document.createElement('p'); body.className = 'modal-text';
    body.textContent = `${info.owner.name} shared a ${kind === 'video' ? 'video' : 'voice'} call link. Call them now?`;
    openModal({ title: kind === 'video' ? 'Video call' : 'Voice call', body, buttons: [{ label: 'Not now', kind: 'plain' }, { label: 'Call', kind: 'primary', onClick: () => {
        const chat = netEnsureChat(info.owner); renderSidebar();
        startCall(chat.id, kind);
    } }] });
}
function netJoinCallLink(text) {
    const t = String(text || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
    const m = /\/call\/([a-z0-9]{12,32})$/i.exec(t) || /^()([a-z0-9]{12,32})$/i.exec(t);
    if (!m) { showToast('This call link is invalid or has expired'); return; }
    m[1] = m[1] || m[2];
    netHandleCallToken(m[1].toLowerCase());
}
function netShowCallLink(link) {
    const url = netCallLinkUrl(link.code);
    const body = document.createElement('div');
    body.appendChild(Object.assign(document.createElement('p'), { className: 'modal-text', textContent: 'Anyone signed in to DUBI who opens this link can call you. Share it only with people you trust, and delete it when you no longer need it. It stops working after 30 days.' }));
    const input = Object.assign(document.createElement('input'), { className: 'field', readOnly: true, value: url, id: 'callLinkField' });
    body.appendChild(input);
    const share = () => { if (navigator.share) navigator.share({ title: 'DUBI call', url }).catch(() => {}); else copyToClipboard(url).then(() => showToast('Link copied')); };
    openModal({ title: 'Call link ready', body, buttons: [
        { label: 'Close', kind: 'plain' },
        { label: 'Delete link', kind: 'danger', onClick: () => { netApi('DELETE', '/api/call-links/' + link.code).catch(() => {}); calls.links = calls.links.filter(l => l.code !== link.code); saveCalls(); showToast('Link deleted'); } },
        { label: navigator.share ? 'Share' : 'Copy link', kind: 'primary', onClick: share }
    ] });
    input.select();
}
function netOpenCallLinkModal() {
    let kind = 'voice';
    const body = document.createElement('div');
    body.innerHTML = '<p class="modal-text">Create a link that lets people on DUBI call you with one tap.</p>' +
        '<label class="radio-row"><input type="radio" name="lkind" checked><span>📞 Voice call</span></label><label class="radio-row"><input type="radio" name="lkind"><span>🎥 Video call</span></label>';
    const inputs = body.querySelectorAll('input');
    inputs[0].addEventListener('change', () => { kind = 'voice'; });
    inputs[1].addEventListener('change', () => { kind = 'video'; });
    openModal({ title: 'New call link', body, buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Create link', kind: 'primary', onClick: () => {
        netApi('POST', '/api/call-links', { kind }).then(r => { const link = { code: r.token, kind, ts: Date.now() }; calls.links.push(link); saveCalls(); netShowCallLink(link); })
            .catch(e => showToast(e.message === 'too_many_links' ? 'You have too many active links. Delete some first.' : 'Could not create the link'));
    } }] });
}
// calls.js is loaded before this file, so its functions can be replaced here once everything exists
window.addEventListener('DOMContentLoaded', () => {
    window.callLinkUrl = (link) => netCallLinkUrl(link.code);          // the real address of this site, not a made-up domain
    if (!NET.real) return;
    window.openCallLinkModal = netOpenCallLinkModal;
    window.showCallLink = netShowCallLink;
    window.joinCallLink = netJoinCallLink;
    const orig = window.openStartCallModal;                            // "start a call" with nobody saved: go straight to adding a contact
    if (typeof orig === 'function') window.openStartCallModal = function () {
        if (!chats.some(c => !isGroup(c) && !c.groupOnly)) { showToast('Add a contact first, then you can call them.'); openContactForm(null); return; }
        return orig.apply(this, arguments);
    };
});

// ---------- install as an app (Phase 24) ----------
// Chrome only offers "Install" when the page has a valid manifest (with 192 + 512 PNG icons) and a service worker.
// This makes sure both are wired, then shows a small "Install DUBI" banner when the browser says it can.
let netInstallEvent = null;
(function netPwaInit() {
    const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const head = document.head || document.documentElement;
    const ensure = (sel, make) => { if (!document.querySelector(sel)) head.appendChild(make()); };
    const mk = (tag, attrs) => { const e = document.createElement(tag); Object.keys(attrs).forEach(k => e.setAttribute(k, attrs[k])); return e; };
    const man = document.querySelector('link[rel="manifest"]');
    if (man) { if (man.getAttribute('href') !== '/manifest.webmanifest') man.setAttribute('href', '/manifest.webmanifest'); }
    else head.appendChild(mk('link', { rel: 'manifest', href: '/manifest.webmanifest' }));
    ensure('meta[name="theme-color"]', () => mk('meta', { name: 'theme-color', content: '#D32F2F' }));
    ensure('link[rel="apple-touch-icon"]', () => mk('link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }));
    if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistration().then(r => { if (!r) navigator.serviceWorker.register('/sw.js').catch(() => null); }).catch(() => null);

    const DISMISS = 'dubi_install_dismissed';
    const dismissed = () => { try { return Date.now() - (+localStorage.getItem(DISMISS) || 0) < 7 * 86400000; } catch (e) { return false; } };
    const hideBanner = (remember) => { const b = document.getElementById('installBanner'); if (b) b.remove(); if (remember) { try { localStorage.setItem(DISMISS, String(Date.now())); } catch (e) { /* ignore */ } } };
    function showBanner(text, onGo, goLabel) {
        if (standalone() || dismissed() || document.getElementById('installBanner')) return;
        const b = document.createElement('div');
        b.id = 'installBanner'; b.className = 'install-banner'; b.setAttribute('role', 'region'); b.setAttribute('aria-label', 'Install DUBI');
        const img = document.createElement('img'); img.src = '/icon-192.png'; img.alt = '';
        const t = document.createElement('span'); t.textContent = text;
        b.append(img, t);
        if (onGo) { const go = document.createElement('button'); go.type = 'button'; go.className = 'ib-go'; go.textContent = goLabel || 'Install'; go.addEventListener('click', onGo); b.appendChild(go); }
        const x = document.createElement('button'); x.type = 'button'; x.className = 'ib-x'; x.setAttribute('aria-label', 'Not now'); x.textContent = '✕'; x.addEventListener('click', () => hideBanner(true));
        b.appendChild(x);
        document.body.appendChild(b);
    }
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault(); netInstallEvent = e;
        const go = () => showBanner('Install DUBI on this device for a faster, full-screen app.', async () => {
            const ev = netInstallEvent; if (!ev) return;
            hideBanner(false); netInstallEvent = null;
            try { await ev.prompt(); await ev.userChoice; } catch (err) { /* ignore */ }
        });
        if (document.body) go(); else document.addEventListener('DOMContentLoaded', go);
    });
    window.addEventListener('appinstalled', () => { netInstallEvent = null; hideBanner(false); if (typeof showToast === 'function') showToast('DUBI installed'); });
    // iPhone/iPad Safari has no install prompt: explain the manual way
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
    if (ios && !standalone()) window.addEventListener('load', () => setTimeout(() => showBanner('To install: tap Share, then "Add to Home Screen".'), 4000));
})();


// ---------- attachment camera: switch between front and rear camera (Phase 25) ----------
window.addEventListener('DOMContentLoaded', () => {
    if (typeof openCamera !== 'function' || !document.getElementById('camera')) return;
    let facing = 'user';
    const getCam = async (mode) => {
        const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
        try { return await navigator.mediaDevices.getUserMedia({ video: Object.assign({ facingMode: { exact: mode } }, size) }); }
        catch (e) {
            if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e;
            return navigator.mediaDevices.getUserMedia({ video: Object.assign({ facingMode: mode }, size) });   // single-camera laptop: just use it
        }
    };
    async function showFlip() {
        const box = document.getElementById('camera');
        let b = document.getElementById('camFlip');
        if (!b) {
            b = document.createElement('button');
            b.id = 'camFlip'; b.type = 'button'; b.className = 'cam-flip hidden'; b.title = 'Switch camera'; b.setAttribute('aria-label', 'Switch camera'); b.textContent = '🔄';
            box.appendChild(b);
            b.addEventListener('click', async () => {
                const next = facing === 'user' ? 'environment' : 'user';
                if (camStream) camStream.getTracks().forEach(t => t.stop());   // phones open one camera at a time
                try { camStream = await getCam(next); facing = next; }
                catch (e) {
                    try { camStream = await getCam(facing); showToast('Could not switch camera'); }
                    catch (e2) { closeCamera(); showToast('Camera stopped'); return; }
                }
                document.getElementById('camVideo').srcObject = camStream;
            });
        }
        let multi = false;
        try { multi = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput').length > 1; } catch (e) { /* ignore */ }
        b.classList.toggle('hidden', !multi);
    }
    window.openCamera = async function () {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { showToast('Camera is not available in this browser'); return; }
        facing = 'user';
        try { camStream = await getCam(facing); } catch (e) { showToast('Camera access was blocked or no camera was found'); return; }
        document.getElementById('camVideo').srcObject = camStream;
        document.getElementById('camera').classList.remove('hidden');
        showFlip();
    };
});

// ---------- move chat history to another of my devices (Phase 26) ----------
// New device: shows a 6-digit code.  Old device (the one that has the chats): types the code, both screens show the same
// check number, the old device confirms, and the history travels END-TO-END ENCRYPTED through the server (it only relays one blob).
// The key comes from an ephemeral ECDH exchange, so the server cannot read the chats.  Merging reuses restoreBackup().
const NETX = { enc: new TextEncoder() };
const netXB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); };
const netXUn64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const netXSleep = (ms) => new Promise(r => setTimeout(r, ms));
const netXCat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; parts.forEach(p => { out.set(p, o); o += p.length; }); return out; };

async function netXKeypair() {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    return { priv: kp.privateKey, pub: new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)) };
}
async function netXKey(priv, theirPubB64, id) {
    const their = await crypto.subtle.importKey('raw', netXUn64(theirPubB64), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: their }, priv, 256);
    const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: NETX.enc.encode(id), info: NETX.enc.encode('dubi-transfer-v1') }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// 8-digit check number both people can compare. A server that swapped keys in between would make the two numbers differ.
async function netXSas(pubNew, pubOld) {
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', netXCat(pubNew, pubOld)));
    const n = (((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) % 100000000;
    const s = String(n).padStart(8, '0');
    return s.slice(0, 4) + ' ' + s.slice(4);
}
async function netXGzip(u8) {
    if (typeof CompressionStream === 'undefined') return { flag: 0, data: u8 };
    const cs = new CompressionStream('gzip'), w = cs.writable.getWriter();
    w.write(u8).catch(() => {}); w.close().catch(() => {});
    return { flag: 1, data: new Uint8Array(await new Response(cs.readable).arrayBuffer()) };
}
async function netXGunzip(u8, max) {
    const ds = new DecompressionStream('gzip'), w = ds.writable.getWriter();
    w.write(u8).catch(() => {}); w.close().catch(() => {});
    const rd = ds.readable.getReader(), parts = []; let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > max) { rd.cancel().catch(() => {}); throw new Error('too_big'); } parts.push(value); }
    return netXCat(...parts);
}
async function netXSeal(key, id, obj) {
    const z = await netXGzip(NETX.enc.encode(JSON.stringify(obj)));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: NETX.enc.encode(id) }, key, netXCat(Uint8Array.of(z.flag), z.data)));
    return netXCat(iv, ct);
}
async function netXOpen(key, id, buf) {
    const u = new Uint8Array(buf);
    if (u.length < 30) throw new Error('bad_blob');
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12), additionalData: NETX.enc.encode(id) }, key, u.slice(12)));
    const body = plain[0] === 1 ? await netXGunzip(plain.slice(1), 60 * 1024 * 1024) : plain.slice(1);
    return JSON.parse(new TextDecoder().decode(body));
}
// the other device is mine, but still: drop prototype-poisoning keys and absurd sizes before anything touches the chat list
function netXClean(v, depth) {
    if (depth > 10) return null;
    if (typeof v === 'string') return v.length > 40000 ? v.slice(0, 40000) : v;
    if (Array.isArray(v)) return v.slice(0, 60000).map(x => netXClean(x, depth + 1));
    if (v && typeof v === 'object') {
        const o = {};
        Object.keys(v).slice(0, 200).forEach(k => { if (k !== '__proto__' && k !== 'constructor' && k !== 'prototype') o[k] = netXClean(v[k], depth + 1); });
        return o;
    }
    return v;
}
async function netApiBin(method, path, body, retried) {
    if (NET.auth && netJwtExp(NET.auth.accessToken) - Date.now() < 20000 && !retried) await netRefresh();
    const headers = { Authorization: 'Bearer ' + NET.auth.accessToken };
    if (body) headers['Content-Type'] = 'application/octet-stream';
    const r = await fetch(path, { method, headers, body });
    if (r.status === 401 && !retried) { await netRefresh(); return netApiBin(method, path, body, true); }
    if (!r.ok) { let d = {}; try { d = await r.json(); } catch (e) { /* empty */ } const err = new Error(d.error || 'request_failed'); err.status = r.status; throw err; }
    return method === 'GET' ? r.arrayBuffer() : r.json();
}

function netXModal(title, onCancel) {
    const body = document.createElement('div');
    body.className = 'xfer';
    const set = (html) => { body.innerHTML = html; };
    openModal({ title, body, buttons: [{ label: 'Cancel', kind: 'plain', onClick: onCancel }] });
    const done = () => { const b = document.querySelector('#modal .modal-btn'); if (b) b.textContent = 'Done'; };
    return { body, set, done };
}
const netXMsgCount = () => chats.reduce((n, c) => n + c.messages.length, 0);
const netXOk = () => !!(NET.real && window.crypto && crypto.subtle);

// ----- on the NEW device -----
async function netXferGet() {
    if (!netXOk()) { showToast('This needs a signed-in account and https:// or localhost'); return; }
    let stop = false, id = null;
    const m = netXModal('Get chats from another device', () => { stop = true; if (id) netApi('DELETE', '/api/transfer/' + id).catch(() => {}); });
    const fail = (t) => { stop = true; m.set(`<p class="modal-text">${escapeHtml(t)}</p>`); m.done(); };
    try {
        const kp = await netXKeypair();
        const r = await netApi('POST', '/api/transfer', { pub: netXB64(kp.pub) });
        id = r.id;
        m.set('<p class="modal-text">On the device that has your chats, open <b>Profile → Send chats to another device</b> and enter this code:</p>' +
            `<div class="xfer-code">${r.code.slice(0, 3)} ${r.code.slice(3)}</div><p class="modal-text sec-note">Waiting for the other device. The code works for 10 minutes.</p>`);
        let shown = false;
        const until = Date.now() + 10 * 60 * 1000;
        while (!stop && Date.now() < until) {
            await netXSleep(1800);
            if (stop) return;
            const s = await netApi('GET', '/api/transfer/' + id);
            if (s.state !== 'waiting' && !shown) {
                shown = true;
                const sas = await netXSas(kp.pub, netXUn64(s.pubOld));
                m.set('<p class="modal-text">Check that the other device shows the <b>same number</b>. If it does, confirm there.</p>' +
                    `<div class="xfer-code">${sas}</div><p class="modal-text sec-note">If the numbers differ, press Cancel and try again.</p>`);
            }
            if (s.state === 'ready') {
                const gid = id; id = null;
                m.set('<p class="modal-text">Importing your chats…</p>');
                const buf = await netApiBin('GET', '/api/transfer/' + gid + '/data');
                const key = await netXKey(kp.priv, s.pubOld, gid);
                const data = netXClean(await netXOpen(key, gid, buf), 0);
                if (!data || data.mode !== 'real' || data.account !== NET.auth.user.id || !Array.isArray(data.chats)) { fail('That data does not belong to this account.'); return; }
                const before = netXMsgCount();
                restoreBackup(data);
                const added = netXMsgCount() - before;
                m.set(`<p class="modal-text">✅ Done. ${added ? `${added} message${added === 1 ? '' : 's'} added from your other device.` : 'Nothing new was found: you already had these chats.'}</p>` +
                    '<p class="modal-text sec-note">New messages now arrive on both devices. Status updates and call history are not part of the transfer.</p>');
                m.done();
                return;
            }
        }
        if (!stop) fail('The code expired. Start again to get a new one.');
    } catch (e) { fail(e && e.status === 429 ? 'Too many attempts. Try again in a while.' : 'Something went wrong. Check your connection and try again.'); }
}

// ----- on the OLD device (it has the chats) -----
function netXferSend() {
    if (!netXOk()) { showToast('This needs a signed-in account and https:// or localhost'); return; }
    let stop = false, id = null;
    const m = netXModal('Send chats to another device', () => { stop = true; if (id) netApi('DELETE', '/api/transfer/' + id).catch(() => {}); });
    const fail = (t) => { stop = true; m.set(`<p class="modal-text">${escapeHtml(t)}</p>`); m.done(); };
    const askCode = (err) => {
        m.set('<p class="modal-text">On the new device open <b>Profile → Get chats from another device</b>, then type the 6-digit code it shows.</p>' +
            '<input class="field xfer-input" id="xferCode" inputmode="numeric" maxlength="7" autocomplete="off" placeholder="000 000">' +
            `<div class="form-error">${err ? escapeHtml(err) : ''}</div><button type="button" class="modal-btn primary xfer-go">Continue</button>`);
        const input = m.body.querySelector('#xferCode'), go = m.body.querySelector('.xfer-go');
        input.focus();
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
        go.addEventListener('click', async () => {
            const code = input.value.replace(/\D/g, '');
            if (code.length !== 6) { askCode('Enter the 6 digits shown on the other device.'); return; }
            go.disabled = true;
            try {
                let t;
                try { t = await netApi('GET', '/api/transfer/lookup?code=' + code); }
                catch (e) { askCode(e.status === 429 ? 'Too many tries. Wait a while.' : 'That code was not found. Check it, or start again on the other device.'); return; }
                id = t.id;
                const kp = await netXKeypair();
                await netApi('POST', '/api/transfer/' + id + '/offer', { pub: netXB64(kp.pub) });
                const sas = await netXSas(netXUn64(t.pub), kp.pub);
                m.set('<p class="modal-text">Does the other device show this same number?</p>' +
                    `<div class="xfer-code">${sas}</div>` +
                    '<button type="button" class="modal-btn primary xfer-yes">Yes, send my chats</button> <button type="button" class="modal-btn plain xfer-no">No</button>');
                m.body.querySelector('.xfer-no').addEventListener('click', () => { netApi('DELETE', '/api/transfer/' + id).catch(() => {}); id = null; fail('Cancelled. Nothing was sent.'); });
                m.body.querySelector('.xfer-yes').addEventListener('click', async () => {
                    const yes = m.body.querySelector('.xfer-yes'); yes.disabled = true;
                    m.set('<p class="modal-text">Encrypting and sending…</p>');
                    try {
                        const key = await netXKey(kp.priv, t.pub, id);
                        const data = { mode: 'real', account: NET.auth.user.id, exportedAt: Date.now(), chats: JSON.parse(JSON.stringify(chats)) };
                        const blob = await netXSeal(key, id, data);
                        await netApiBin('POST', '/api/transfer/' + id + '/data', blob);
                        id = null;
                        m.set(`<p class="modal-text">✅ Sent ${data.chats.length} chat${data.chats.length === 1 ? '' : 's'}. The other device is importing them now.</p>`); m.done();
                    } catch (e) { fail(e && e.message === 'too_large' ? 'Your history is too big to send this way. Use Back up chats instead.' : 'Sending failed. Start again.'); }
                });
            } catch (e) { fail('Something went wrong. Check your connection and try again.'); }
        });
    };
    askCode('');
}