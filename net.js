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
    if (!r.ok) { const err = new Error(data.error || 'request_failed'); err.status = r.status; throw err; }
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
    if (NET.real && NET.auth) { try { await netApi('POST', '/api/auth/logout'); } catch (e) { /* offline: server session expires unused */ } }
    try { localStorage.removeItem(AUTH_KEY); localStorage.removeItem(MODE_KEY); localStorage.removeItem(netSeqKey()); } catch (e) { /* ignore */ }
    if (NET.ws) try { NET.ws.close(); } catch (e) { /* ignore */ }
}

// ---------- login screen ----------
function netBuildLogin() {
    const o = document.createElement('div');
    o.id = 'loginOverlay'; o.className = 'login-overlay';
    o.innerHTML = `
      <div class="login-card">
        <div class="login-logo">DUBI</div>
        <div class="login-step" id="lgPhone">
          <h2>Enter your phone number</h2>
          <p class="login-sub">DUBI will send you a 6-digit code to confirm it.</p>
          <input id="lgPhoneInput" class="field" type="tel" placeholder="+254 7XX XXX XXX" autocomplete="tel" maxlength="20">
          <div class="form-error" id="lgPhoneErr"></div>
          <button class="login-btn" id="lgPhoneBtn">Next</button>
          <button class="login-link" id="lgDemo">Use offline demo mode</button>
        </div>
        <div class="login-step hidden" id="lgOtp">
          <h2>Verify your number</h2>
          <p class="login-sub" id="lgOtpSub"></p>
          <input id="lgCodeInput" class="field" inputmode="numeric" placeholder="6-digit code" maxlength="6" autocomplete="one-time-code">
          <input id="lgNameInput" class="field hidden" placeholder="Your name" maxlength="25">
          <div class="form-error" id="lgOtpErr"></div>
          <button class="login-btn" id="lgOtpBtn">Verify</button>
          <button class="login-link" id="lgBack">Wrong number?</button>
        </div>
      </div>`;
    document.body.appendChild(o);

    let phone = '', isNew = false;
    const show = (id) => { ['lgPhone', 'lgOtp'].forEach(x => netEl(x).classList.toggle('hidden', x !== id)); };
    const phoneErr = netEl('lgPhoneErr'), otpErr = netEl('lgOtpErr');

    netEl('lgDemo').addEventListener('click', () => {
        try { localStorage.removeItem('dubi_data_v2_pending'); localStorage.setItem(MODE_KEY, 'demo'); } catch (e) { /* ignore */ }
        location.reload();
    });
    netEl('lgBack').addEventListener('click', () => { show('lgPhone'); netEl('lgPhoneInput').focus(); });

    async function requestOtp() {
        phoneErr.textContent = '';
        const btn = netEl('lgPhoneBtn'); btn.disabled = true;
        try {
            phone = netEl('lgPhoneInput').value.trim();
            const d = await netApi('POST', '/api/auth/request-otp', { phone });
            isNew = d.isNew;
            netEl('lgOtpSub').textContent = 'We sent a code to ' + phone + '. (Demo: it is printed in the server console.)';
            netEl('lgNameInput').classList.toggle('hidden', !isNew);
            netEl('lgCodeInput').value = ''; netEl('lgNameInput').value = '';
            show('lgOtp'); netEl('lgCodeInput').focus();
        } catch (e) {
            phoneErr.textContent = e.message === 'invalid_phone' ? 'Enter your number with the country code, e.g. +254 712 345 678'
                : e.message === 'too_many_requests' ? 'Too many codes requested. Try again in a few minutes.' : 'Could not reach the server.';
        }
        btn.disabled = false;
    }
    async function verify() {
        otpErr.textContent = '';
        const btn = netEl('lgOtpBtn'); btn.disabled = true;
        try {
            const d = await netApi('POST', '/api/auth/verify-otp', { phone, code: netEl('lgCodeInput').value.trim(), name: netEl('lgNameInput').value.trim(), device: netDeviceName() });
            NET.auth = { user: d.user, accessToken: d.accessToken, refreshToken: d.refreshToken, sessionId: d.sessionId };
            netStoreAuth();
            try {
                localStorage.removeItem('dubi_data_v2_pending');
                const pk = 'dubi_profile_u_' + d.user.id;   // seed this account's profile once
                if (!localStorage.getItem(pk)) localStorage.setItem(pk, JSON.stringify({ name: d.user.name, about: d.user.about, phone: d.user.phone, photo: null }));
                localStorage.setItem('dubi_settings_u_' + d.user.id, JSON.stringify({ lastSeen: d.user.privacy.lastSeen, readReceipts: d.user.privacy.readReceipts }));
            } catch (e) { /* ignore */ }
            location.reload();
        } catch (e) {
            otpErr.textContent = ({ wrong: 'That code is not right.', expired: 'The code expired. Go back and request a new one.', too_many_attempts: 'Too many attempts. Request a new code.',
                name_required: 'Enter your name to create your account.' })[e.message] || 'Could not verify. Try again.';
            btn.disabled = false;
        }
    }
    netEl('lgPhoneBtn').addEventListener('click', requestOtp);
    netEl('lgOtpBtn').addEventListener('click', verify);
    netEl('lgPhoneInput').addEventListener('keydown', e => { if (e.key === 'Enter') requestOtp(); });
    [netEl('lgCodeInput'), netEl('lgNameInput')].forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') verify(); }));
    netEl('lgPhoneInput').focus();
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

async function netAddContact(name, phone) {   // used by "New contact" in real mode
    let d;
    try { d = await netApi('GET', '/api/users/lookup?phone=' + encodeURIComponent(phone)); }
    catch (e) { throw new Error(e.message === 'not_on_dubi' ? 'That number isn\'t on DUBI' : e.message === 'invalid_phone' ? 'Enter the number with the country code' : 'Could not reach the server'); }
    if (d.user.id === NET.auth.user.id) throw new Error('That\'s your own number');
    const c = netEnsureChat(d.user);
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
async function netSync() {
    const d = await netApi('GET', '/api/sync');
    const me = NET.auth.user.id, since = netGetSeq();
    let maxSeq = since, changed = false;
    d.peers.forEach(p => { netEnsureChat(p.user); });
    d.messages.forEach(m => {
        maxSeq = Math.max(maxSeq, m.seq || 0);
        const mine = m.from === me, peerId = mine ? m.to : m.from;
        const chat = getChat(peerId); if (!chat) return;
        const local = findMsg(chat, m.id);
        if (local) { if (mine) setMessageStatus(chat.id, m.id, m.status); return; }
        if ((m.seq || 0) <= since) return;                 // already seen on this device (maybe deleted since)
        if (!mine && m.status === 'sent') return;          // the socket will push it
        const msg = { id: m.id, text: m.text, sender: mine ? 'me' : 'them', timestamp: m.ts, status: mine ? m.status : 'read' };
        chat.messages.push(msg); changed = true;
        chat.hidden = false; touchChat(chat, m.ts);
        if (!mine && m.status !== 'read') { chat.unread += 1; netSend2({ t: 'delivered', id: m.id }); }
    });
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
            wsConnecting = false; wsRetry = 0; NET.ready = true;
            NET.auth.user = d.user; netStoreAuth();
            netUpdateBanner();
            netSync().then(() => flushPending()).catch(() => {});
            break;
        case 'ack': {
            const cid = wsChatOf[d.id] || netFindChatOfMsg(d.id);
            if (cid) setMessageStatus(cid, d.id, d.status);
            delete wsChatOf[d.id];
            break;
        }
        case 'status': {
            const cid = netFindChatOfMsg(d.id);
            if (cid) setMessageStatus(cid, d.id, d.status);
            break;
        }
        case 'msg': netIncoming(d); break;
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
            if (d.id) { const cid = netFindChatOfMsg(d.id); if (cid) showToast('Message could not be sent'); }
            break;
        }
    }
}
const netTypingTimers = {};

function netFindChatOfMsg(id) {
    for (const c of chats) if (c.real && c.messages.some(m => m.id === id)) return c.id;
    return null;
}

function netIncoming(d) {
    netSetSeq(d.seq || 0);
    if (d.mine) {      // sent from my other device
        const chat = netEnsureChat(d.toUser);
        if (findMsg(chat, d.id)) return;
        chat.messages.push({ id: d.id, text: d.text, sender: 'me', timestamp: d.ts, status: 'sent' });
        chat.hidden = false; touchChat(chat, d.ts); saveData(); renderSidebar();
        if (activeChatId === chat.id) renderMessages('bottom');
        return;
    }
    const chat = netEnsureChat(d.fromUser);
    if (findMsg(chat, d.id)) { netSend2({ t: 'delivered', id: d.id }); return; }   // duplicate push
    if (chat.blocked) { netSend2({ t: 'delivered', id: d.id }); return; }
    receiveMessage(chat.id, d.text, { id: d.id, timestamp: d.ts });
    netSend2({ t: 'delivered', id: d.id });
    if (isViewing(chat.id)) netSend2({ t: 'read', with: chat.id });
}

// ---------- hooks used by app.js ----------
function netSend(chat, msg) {
    if (!NET.ready) return;                    // flushPending() retries after reconnect
    wsChatOf[msg.id] = chat.id;
    netSend2({ t: 'send', id: msg.id, to: chat.id, text: msg.text, ts: msg.timestamp });
}
function netChatViewed(chat) {
    if (NET.real && NET.ready && chat && chat.real && isLookingAtApp()) netSend2({ t: 'read', with: chat.id });
}
let typingSentAt = 0, typingOffTimer = null;
function netTypingInput() {
    const chat = getActiveChat();
    if (!NET.real || !chat || !chat.real || !NET.ready) return;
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