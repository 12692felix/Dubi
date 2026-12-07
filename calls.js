// =============================================
// DUBI WEB - CALLS (Phase 9)
// Calls tab (favourites, recent log with grouping), call details, call screen
// (calling > ringing > connected timer, mute, camera, speaker, screen share,
// add participant, minimize, end), incoming-call popup with ringtone,
// missed calls, call links. All simulated: no audio or video goes anywhere.
// Loaded after status.js; uses app.js / media.js / panels.js globals at call time.
//
// Stored under dubi_calls: { log:[{id, contact, kind:'voice'|'video', dir:'in'|'out',
//   outcome:'answered'|'missed'|'declined'|'noanswer', ts, duration}], favourites:[ids],
//   links:[{code, kind, ts}], seenAt, seeded }
// =============================================

const CALLS_KEY = 'dubi_calls' + NET_SUFFIX;
let CALL_OUTCOME = null;            // test hook: 'answered' | 'declined' | 'noanswer' (null = random)
let CALL_SPEED = 1;                 // test hook: 0.1 makes ringing/calling phases 10x shorter
let INCOMING_CHANCE = 0.12;         // chance of a simulated incoming call, checked every 60 s
const RING_MS = 6000;               // how long an outgoing call rings before "no answer"
const INCOMING_RING_MS = 25000;     // how long an incoming call rings before it is missed

const calls = Object.assign({ log: [], favourites: [], links: [], seenAt: 0, seeded: false },
    (() => { try { return JSON.parse(localStorage.getItem(CALLS_KEY)) || {}; } catch (e) { return {}; } })());

function saveCalls() {
    if (!isActiveTab) return;
    try { localStorage.setItem(CALLS_KEY, JSON.stringify(calls)); } catch (e) { console.warn('calls not saved', e); }
}

const callUi = { detail: null, query: '' };

// ---------- helpers ----------
function callContact(id) { const c = getChat(id); return c && c.type !== 'group' ? c : null; }
function isMissedEntry(e) { return e.dir === 'in' && e.outcome === 'missed'; }
function callLabel(e) {
    const kind = e.kind === 'video' ? 'video' : 'voice';
    if (e.outcome === 'answered') return `${e.dir === 'in' ? 'Incoming' : 'Outgoing'} ${kind} call`;
    if (e.outcome === 'missed') return `Missed ${kind} call`;
    if (e.outcome === 'declined') return e.dir === 'in' ? `Declined ${kind} call` : `${kind[0].toUpperCase() + kind.slice(1)} call declined`;
    return `${kind[0].toUpperCase() + kind.slice(1)} call, no answer`;
}
function callDuration(sec) {
    sec = Math.round(sec || 0);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
function callWhen(ts) { return `${formatDayLabel(ts)}, ${formatTime(ts)}`; }
function unseenMissed() { return calls.log.filter(e => isMissedEntry(e) && e.ts > calls.seenAt && callContact(e.contact)).length; }

function updateCallsDot() {
    const tab = $('tab-calls');
    let dot = tab.querySelector('.tab-dot');
    if (!dot) { dot = document.createElement('span'); dot.className = 'tab-dot'; tab.appendChild(dot); }
    dot.classList.toggle('hidden', unseenMissed() === 0);
}

function logCall(entry) {
    const e = Object.assign({ id: newId(), ts: Date.now(), duration: 0 }, entry);
    calls.log.push(e);
    saveCalls();
    // WhatsApp also leaves a line in the chat
    const chat = callContact(e.contact);
    if (chat) {
        const icon = e.kind === 'video' ? '🎥' : '📞';
        const text = e.outcome === 'answered' ? `${icon} ${e.kind === 'video' ? 'Video' : 'Voice'} call, ${callDuration(e.duration)}` : `${icon} ${callLabel(e)}`;
        addSystemMessage(chat, text);
    }
    renderCalls();
    updateCallsDot();
    return e;
}

// Newest first; consecutive entries with the same contact, direction, type and "kind of outcome" fold into one row
function groupedLog() {
    const entries = calls.log.filter(e => callContact(e.contact)).sort((a, b) => b.ts - a.ts);
    const rows = [];
    entries.forEach(e => {
        const last = rows[rows.length - 1];
        const same = last && last.contact === e.contact && last.dir === e.dir && last.kind === e.kind && isMissedEntry(last.first) === isMissedEntry(e) && (last.first.outcome === 'answered') === (e.outcome === 'answered');
        if (same) last.items.push(e);
        else rows.push({ contact: e.contact, dir: e.dir, kind: e.kind, first: e, items: [e] });
    });
    return rows;
}

// ---------- the Calls list ----------
function callRowHtml(row) {
    const c = callContact(row.contact);
    const e = row.first;
    const missed = isMissedEntry(e);
    const arrow = e.dir === 'in' ? '↙' : '↗';
    const typeIcon = e.kind === 'video' ? '🎥' : '📞';
    return `<div class="chat-item call-row${missed ? ' missed' : ''}" data-contact="${escapeHtml(c.id)}">` +
        `<div class="avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>` +
        `<div class="chat-info"><div class="chat-header-row"><h3>${escapeHtml(c.name)}${row.items.length > 1 ? ` (${row.items.length})` : ''}</h3></div>` +
        `<p class="call-sub"><span class="call-arrow">${arrow}</span> ${callWhen(e.ts)}</p></div>` +
        `<button class="call-icon call-again" type="button" data-kind="${e.kind}" title="${e.kind === 'video' ? 'Video call' : 'Voice call'}" aria-label="Call back">${typeIcon}</button></div>`;
}

function favRowHtml(id) {
    const c = callContact(id);
    if (!c) return '';
    return `<div class="chat-item call-row" data-contact="${escapeHtml(c.id)}"><div class="avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>` +
        `<div class="chat-info"><div class="chat-header-row"><h3>${escapeHtml(c.name)}</h3></div><p>${escapeHtml(c.about || '')}</p></div>` +
        `<button class="call-icon call-again" type="button" data-kind="voice" aria-label="Voice call">📞</button></div>`;
}

function renderCalls() {
    const list = $('callsList');
    if (!list) return;
    const q = callUi.query.trim().toLowerCase();
    let html = `<div class="status-toolbar"><span>Calls</span><span class="status-tools">` +
        `<button class="icon-btn" id="callsNewBtn" type="button" title="New call" aria-label="New call">＋</button>` +
        `<button class="icon-btn" id="callsMenuBtn" type="button" title="Menu" aria-label="Calls menu">⋮</button></span></div>` +
        `<div class="sp-search"><input type="text" id="callsSearch" placeholder="Search name" value="${escapeHtml(callUi.query)}" autocomplete="off"></div>`;

    const favs = calls.favourites.filter(callContact).filter(id => !q || callContact(id).name.toLowerCase().includes(q));
    html += '<div class="list-section">Favourites</div>';
    html += `<div class="call-row add-fav" id="addFavRow"><span class="sp-icon">⭐</span><span>Add favourite</span></div>`;
    html += favs.map(favRowHtml).join('');

    const rows = groupedLog().filter(r => !q || callContact(r.contact).name.toLowerCase().includes(q));
    html += '<div class="list-section">Recent</div>';
    html += rows.length ? rows.map(callRowHtml).join('') : '<div class="no-results">No calls yet</div>';
    list.innerHTML = html;
}

// ---------- the right-hand pane ----------
function renderCallPane() {
    const pane = $('callPane');
    const c = callUi.detail && callContact(callUi.detail);
    if (!c) {
        pane.innerHTML = `<div class="call-home"><div class="empty-icon">📞</div><h2>Voice and video calling</h2>` +
            `<p>Call your contacts right from your browser.<br>Calls here are simulated: no audio or video is sent anywhere.</p>` +
            `<div class="call-home-actions">` +
            `<button class="home-action" data-act="start"><span>📞</span>Start call</button>` +
            `<button class="home-action" data-act="link"><span>🔗</span>New call link</button>` +
            `<button class="home-action" data-act="number"><span>#️⃣</span>Call a number</button></div></div>`;
        return;
    }
    const history = calls.log.filter(e => e.contact === c.id).sort((a, b) => b.ts - a.ts);
    const fav = calls.favourites.includes(c.id);
    let html = `<header class="call-detail-head"><button class="icon-btn" id="cdBack" aria-label="Back">←</button><h2>Call info</h2></header>` +
        `<div class="call-detail"><div class="info-hero"><div class="avatar info-avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div><h2>${escapeHtml(c.name)}</h2><div class="sp-sub">${escapeHtml(c.phone || '')}</div></div>` +
        `<div class="cd-actions">` +
        `<button class="home-action" data-act="voice" data-contact="${escapeHtml(c.id)}"><span>📞</span>Voice call</button>` +
        `<button class="home-action" data-act="video" data-contact="${escapeHtml(c.id)}"><span>🎥</span>Video call</button>` +
        `<button class="home-action" data-act="message" data-contact="${escapeHtml(c.id)}"><span>💬</span>Message</button>` +
        `<button class="home-action" data-act="fav" data-contact="${escapeHtml(c.id)}"><span>${fav ? '★' : '☆'}</span>${fav ? 'Remove favourite' : 'Add favourite'}</button></div>` +
        `<div class="members-head">Call history</div>`;
    if (!history.length) html += '<div class="drawer-hint">No calls with this contact</div>';
    history.forEach(e => {
        html += `<div class="sp-row call-hist${isMissedEntry(e) ? ' missed' : ''}"><span class="sp-icon">${e.kind === 'video' ? '🎥' : '📞'}</span>` +
            `<div class="sp-text"><div class="sp-title">${callLabel(e)}</div><div class="sp-sub">${callWhen(e.ts)}${e.outcome === 'answered' ? ' · ' + callDuration(e.duration) : ''}</div></div>` +
            `<button class="link-btn" type="button" data-act="del" data-id="${escapeHtml(e.id)}">Delete</button></div>`;
    });
    pane.innerHTML = html + '</div>';
}

function callsTabChanged(tabName) {
    const on = tabName === 'calls';
    $('chatScreen').classList.toggle('calls-mode', on);
    if (on) {
        calls.seenAt = Date.now();
        saveCalls();
        updateCallsDot();
        renderCalls();
        renderCallPane();
    }
}

function showCallDetail(id) { callUi.detail = id; renderCallPane(); syncMobileView(); }

// ---------- starting calls ----------
let call = null; // the call in progress

function startCall(contactId, kind) {
    const c = callContact(contactId);
    if (!c) return;
    if (c.blocked) { showToast(`You blocked ${c.name}. Unblock to call.`); return; }
    if (call) { showToast("You're already on a call"); return; }
    if (!navigator.onLine) { showToast("You're offline. Check your connection to make a call."); return; }
    if (isGroup(c)) { showToast('Group calls are coming later. Call a member from their chat.'); return; }
    if (c.real) { rtcStartCall(c, kind); return; } // real WebRTC call (rtc.js)
    beginCall({ contact: c.id, kind, dir: 'out', state: 'calling' });
    const speed = CALL_SPEED;
    later(() => { if (call && call.state === 'calling') setCallState('ringing'); }, 1500 * speed);
    const outcome = CALL_OUTCOME || (() => { const r = Math.random(); return r < 0.7 ? 'answered' : r < 0.85 ? 'declined' : 'noanswer'; })();
    const id = call.id;
    if (outcome === 'answered') later(() => { if (call && call.id === id && call.state === 'ringing') connectCall(); }, (1500 + rand(1500, 3500)) * speed);
    else if (outcome === 'declined') later(() => { if (call && call.id === id && call.state === 'ringing') endCall('declined'); }, (1500 + rand(1500, 3000)) * speed);
    else later(() => { if (call && call.id === id && call.state === 'ringing') endCall('noanswer'); }, (1500 + RING_MS) * speed);
}

function beginCall(o) {
    call = Object.assign({ id: newId(), participants: [], muted: false, camera: o.kind === 'video', speaker: true, sharing: false, minimized: false, seconds: 0, timer: 0, stream: null, screen: null }, o);
    renderCallScreen();
    $('callScreen').classList.remove('hidden');
    $('callMini').classList.add('hidden');
    if (call.dir === 'out') startRingback();
}

function setCallState(s) {
    if (!call) return;
    call.state = s;
    renderCallScreen();
}

async function connectCall() {
    if (!call) return;
    stopRing();
    call.state = 'connected';
    call.startedAt = Date.now();
    call.seconds = 0;
    clearInterval(call.timer);
    call.timer = setInterval(() => { call.seconds++; updateCallClock(); }, 1000);
    renderCallScreen();
    if (call.kind === 'video' && call.camera) await startSelfView();
}

async function startSelfView() {
    if (!call || call.stream) return;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (!call || !call.camera) { stream.getTracks().forEach(t => t.stop()); return; }
        call.stream = stream;
        $('callSelf').srcObject = stream;
        $('callSelf').classList.remove('hidden');
    } catch (e) { call.cameraFailed = true; showToast('Camera not available. Others see your picture instead.'); }
}

function stopSelfView() {
    if (call && call.stream) call.stream.getTracks().forEach(t => t.stop());
    if (call) call.stream = null;
    $('callSelf').srcObject = null;
    $('callSelf').classList.add('hidden');
}

function endCall(outcomeIfUnanswered) {
    if (!call) return;
    if (call.real) { rtcHangup(); return; }
    const c = call;
    clearInterval(c.timer);
    stopRing();
    stopSelfView();
    if (c.screen) { c.screen.getTracks().forEach(t => t.stop()); }
    const answered = c.state === 'connected';
    // not answered: a timer decides (declined / noanswer); hanging up yourself while it rings = no answer
    const outcome = answered ? 'answered' : (outcomeIfUnanswered || (c.dir === 'out' ? 'noanswer' : 'declined'));
    const label = answered ? 'Call ended' : outcome === 'declined' ? 'Call declined' : 'No answer';
    $('callState').textContent = label;
    $('callControls').classList.add('hidden');
    call.state = 'ended';
    const done = () => {
        $('callScreen').classList.add('hidden');
        $('callMini').classList.add('hidden');
        $('callControls').classList.remove('hidden');
        call = null;
    };
    logCall({ contact: c.contact, kind: c.kind, dir: c.dir, outcome, duration: answered ? c.seconds : 0 });
    later(done, 1200 * CALL_SPEED);
    // locked tabs can't run timers: close right away
    if (!isActiveTab) done();
}

function updateCallClock() {
    if (!call) return;
    const t = callDuration(call.seconds);
    if (call.state === 'connected') $('callState').textContent = call.real && call.reconnecting ? 'Reconnecting…' : call.real && call.connecting ? 'Connecting…' : t;
    $('callMiniTime').textContent = t;
}

function callTitle() {
    const names = [callContact(call.contact).name, ...call.participants.map(id => callContact(id) ? callContact(id).name : '')].filter(Boolean);
    return names.join(', ');
}

function renderCallScreen() {
    if (!call) return;
    const c = callContact(call.contact);
    $('callName').textContent = callTitle();
    $('callAvatar').textContent = c.name.charAt(0).toUpperCase();
    $('callKind').textContent = call.kind === 'video' ? 'DUBI video call' : 'DUBI voice call';
    let text = { calling: 'Calling…', ringing: 'Ringing…', connected: callDuration(call.seconds), incoming: 'Incoming call', ended: 'Call ended' }[call.state];
    if (call.real && call.state === 'connected' && call.reconnecting) text = 'Reconnecting…';
    else if (call.real && call.state === 'connected' && call.connecting) text = 'Connecting…';
    if (call.state !== 'ended') $('callState').textContent = text;
    $('callMiniName').textContent = callTitle();
    $('callMiniTime').textContent = call.state === 'connected' ? callDuration(call.seconds) : (text || '');
    const connected = call.state === 'connected';
    $('callScreen').classList.toggle('is-video', call.kind === 'video' || !!call.remoteVideo || call.sharing);
    $('callScreen').classList.toggle('is-connected', connected);
    $('callMute').classList.toggle('on', call.muted);
    $('callCam').classList.toggle('on', call.kind === 'video' && !call.camera);
    $('callCam').classList.toggle('hidden', call.kind !== 'video');
    $('callCam').classList.toggle('on', call.kind === 'video' && !call.camera);
    $('callSpeaker').classList.toggle('on', !call.speaker);
    $('callShare').classList.toggle('on', call.sharing);
    $('callAdd').disabled = !connected || !!call.real; // real group calls are a later step
    $('callDevices').classList.toggle('hidden', !call.real);
    $('callPeerMuted').classList.toggle('hidden', !(call.real && call.peerMuted));
    $('callPeerMuted').textContent = '🔇 ' + callContact(call.contact).name + ' is muted';
    $('callRemote').classList.toggle('real', !!call.real);
    $('callShare').disabled = !connected;
    $('callMute').title = call.muted ? 'Unmute' : 'Mute';
    $('callMuteIndicator').classList.toggle('hidden', !call.muted);
    $('callSharing').classList.toggle('hidden', !call.sharing);
    $('callRemote').classList.toggle('hidden', call.real ? !call.remoteVideo : !(call.kind === 'video' && connected));
}

// ---------- in-call controls ----------
function toggleMute() { if (!call) return; if (call.real) { rtcToggleMute(); return; } call.muted = !call.muted; renderCallScreen(); }
function toggleSpeaker() { if (!call) return; if (call.real) { rtcToggleSpeaker(); return; } call.speaker = !call.speaker; renderCallScreen(); showToast(call.speaker ? 'Speaker on' : 'Speaker off'); }

async function toggleCamera() {
    if (!call || call.kind !== 'video') return;
    if (call.real) { await rtcToggleCamera(); return; }
    call.camera = !call.camera;
    if (call.camera) { if (call.state === 'connected') await startSelfView(); }
    else stopSelfView();
    renderCallScreen();
}

async function toggleShare() {
    if (!call || call.state !== 'connected') return;
    if (call.real) { await rtcToggleShare(); return; }
    if (call.sharing) {
        if (call.screen) call.screen.getTracks().forEach(t => t.stop());
        call.screen = null; call.sharing = false; renderCallScreen(); return;
    }
    try {
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true });
        call.screen = s; call.sharing = true;
        s.getVideoTracks()[0].addEventListener('ended', () => { if (call) { call.sharing = false; call.screen = null; renderCallScreen(); } });
        renderCallScreen();
    } catch (e) { showToast('Screen sharing is not available or was cancelled'); }
}

function openAddParticipant() {
    if (!call || call.state !== 'connected') return;
    const taken = new Set([call.contact, ...call.participants]);
    const candidates = chats.filter(c => c.type !== 'group' && !c.blocked && !taken.has(c.id)).sort((a, b) => a.name.localeCompare(b.name));
    if (!candidates.length) { showToast('No one else to add'); return; }
    let chosen = candidates[0].id;
    const body = document.createElement('div');
    candidates.forEach((c, i) => {
        const l = document.createElement('label');
        l.className = 'radio-row';
        l.innerHTML = `<input type="radio" name="callAdd" ${i === 0 ? 'checked' : ''}><span>${escapeHtml(c.name)}</span>`;
        l.querySelector('input').addEventListener('change', () => { chosen = c.id; });
        body.appendChild(l);
    });
    openModal({
        title: 'Add participant', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, {
            label: 'Add', kind: 'primary', onClick: () => {
                if (!call) return;
                call.participants.push(chosen);
                renderCallScreen();
                showToast(`${callContact(chosen).name} was added to the call`);
            }
        }]
    });
}

function setMinimized(on) {
    if (!call) return;
    call.minimized = on;
    $('callScreen').classList.toggle('hidden', on);
    $('callMini').classList.toggle('hidden', !on);
}

// ---------- ringing sounds ----------
let ringTimer = 0;
function startRing(tone) {
    stopRing();
    const beep = () => { playSound(tone); setTimeout(() => playSound(tone), 220); };
    beep();
    ringTimer = setInterval(beep, 1800);
}
function startRingback() { startRing('out'); }
function stopRing() { clearInterval(ringTimer); ringTimer = 0; }

// ---------- incoming calls ----------
let incoming = null; // { id, contact, kind, timer }

function simulateIncomingCall(contactId, kind) {
    const people = chats.filter(c => c.type !== 'group' && !c.blocked);
    const c = contactId ? callContact(contactId) : people[Math.floor(Math.random() * people.length)];
    if (!c || c.blocked || incoming) return;
    kind = kind || (Math.random() < 0.3 ? 'video' : 'voice');
    if (call) { // busy: it simply goes unanswered
        logCall({ contact: c.id, kind, dir: 'in', outcome: 'missed' });
        notifyMissed(c, kind);
        return;
    }
    incoming = { id: newId(), contact: c.id, kind };
    $('incName').textContent = c.name;
    $('incAvatar').textContent = c.name.charAt(0).toUpperCase();
    $('incKind').textContent = kind === 'video' ? 'DUBI video call' : 'DUBI voice call';
    $('incomingCall').classList.remove('hidden');
    startRing('in');
    const id = incoming.id;
    incoming.timer = later(() => { if (incoming && incoming.id === id) missIncoming(); }, INCOMING_RING_MS * CALL_SPEED);
}

function closeIncoming() {
    if (!incoming) return null;
    clearTimeout(incoming.timer);
    const i = incoming;
    incoming = null;
    stopRing();
    $('incomingCall').classList.add('hidden');
    return i;
}

function acceptIncoming() {
    const i = closeIncoming();
    if (!i) return;
    if (i.real) { rtcAccept(i); return; }
    beginCall({ contact: i.contact, kind: i.kind, dir: 'in', state: 'ringing' });
    stopRing();
    connectCall();
}

function declineIncoming() {
    const i = closeIncoming();
    if (!i) return;
    if (i.real) { rtcDecline(i); return; }
    logCall({ contact: i.contact, kind: i.kind, dir: 'in', outcome: 'declined' });
}

function missIncoming() {
    const i = closeIncoming();
    if (!i) return;
    const c = callContact(i.contact);
    logCall({ contact: i.contact, kind: i.kind, dir: 'in', outcome: 'missed' });
    if (c) notifyMissed(c, i.kind);
}

function notifyMissed(c, kind) {
    showToast(`Missed ${kind} call from ${c.name}`);
    if (settings.notifications && 'Notification' in window && Notification.permission === 'granted' && !isLookingAtApp()) {
        try { new Notification(c.name, { body: `Missed ${kind} call`, tag: 'call-' + c.id }); } catch (e) { /* ignore */ }
    }
}

// ---------- favourites, links, dialling ----------
function openAddFavourite() {
    const candidates = chats.filter(c => c.type !== 'group' && !calls.favourites.includes(c.id)).sort((a, b) => a.name.localeCompare(b.name));
    if (!candidates.length) { showToast('All your contacts are already favourites'); return; }
    const picked = new Set();
    const body = document.createElement('div');
    candidates.forEach(c => {
        const l = document.createElement('label');
        l.className = 'check-row';
        l.innerHTML = `<input type="checkbox"><span>${escapeHtml(c.name)}</span>`;
        l.querySelector('input').addEventListener('change', (e) => { if (e.target.checked) picked.add(c.id); else picked.delete(c.id); });
        body.appendChild(l);
    });
    openModal({
        title: 'Add favourites', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Add', kind: 'primary', onClick: () => { calls.favourites.push(...picked); saveCalls(); renderCalls(); } }]
    });
}

function toggleFavourite2(id) {
    if (calls.favourites.includes(id)) calls.favourites = calls.favourites.filter(x => x !== id);
    else calls.favourites.push(id);
    saveCalls();
    renderCalls();
    renderCallPane();
}

function openStartCallModal() {
    const people = chats.filter(c => c.type !== 'group').sort((a, b) => a.name.localeCompare(b.name));
    if (!people.length) { showToast(NET.real ? 'No contacts yet. Use "Call a number" or start a new chat first.' : 'No contacts yet'); return; }
    let chosen = people[0] && people[0].id, kind = 'voice';
    const body = document.createElement('div');
    const types = document.createElement('div');
    types.className = 'call-type-pick';
    types.innerHTML = '<label class="radio-row"><input type="radio" name="ctype" checked><span>📞 Voice call</span></label><label class="radio-row"><input type="radio" name="ctype"><span>🎥 Video call</span></label>';
    const inputs = types.querySelectorAll('input');
    inputs[0].addEventListener('change', () => { kind = 'voice'; });
    inputs[1].addEventListener('change', () => { kind = 'video'; });
    body.appendChild(types);
    const list = document.createElement('div');
    list.className = 'privacy-list';
    people.forEach((c, i) => {
        const l = document.createElement('label');
        l.className = 'radio-row';
        l.innerHTML = `<input type="radio" name="cpick" ${i === 0 ? 'checked' : ''}><span>${escapeHtml(c.name)}</span>`;
        l.querySelector('input').addEventListener('change', () => { chosen = c.id; });
        list.appendChild(l);
    });
    body.appendChild(list);
    openModal({
        title: 'Start call', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Call', kind: 'primary', onClick: () => chosen && startCall(chosen, kind) }]
    });
}

function openCallNumberModal() {
    const body = document.createElement('div');
    body.className = 'poll-form';
    body.innerHTML = '<label class="field-label">Phone number</label><input type="tel" class="field" id="callNumber" placeholder="+254 7XX XXX XXX" autocomplete="off">';
    const go = async (kind) => {
        const raw = body.querySelector('input').value;
        if (NET.real) {   // look the number up on the server (it doesn't have to be a saved contact)
            try {
                const c = await netAddContact('', raw);
                renderSidebar();
                startCall(c.id, kind);
            } catch (e) { showToast(e.message); }
            return;
        }
        const d = phoneDigits(raw);
        const c = d.length >= 7 && chats.find(x => x.type !== 'group' && phoneDigits(x.phone) === d);
        if (c) startCall(c.id, kind); else showToast("That number isn't on DUBI yet");
    };
    openModal({
        title: 'Call a number', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Video call', kind: 'plain', onClick: () => go('video') }, { label: 'Voice call', kind: 'primary', onClick: () => go('voice') }]
    });
    body.querySelector('input').focus();
}

function newLinkCode() {
    const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
    let s = '';
    for (let i = 0; i < 16; i++) s += abc[Math.floor(Math.random() * abc.length)];
    return s;
}

function openCallLinkModal() {
    let kind = 'voice';
    const body = document.createElement('div');
    body.innerHTML = '<p class="modal-text">Create a link anyone can use to join a call with you.</p>' +
        '<label class="radio-row"><input type="radio" name="lkind" checked><span>📞 Voice call</span></label><label class="radio-row"><input type="radio" name="lkind"><span>🎥 Video call</span></label>';
    const inputs = body.querySelectorAll('input');
    inputs[0].addEventListener('change', () => { kind = 'voice'; });
    inputs[1].addEventListener('change', () => { kind = 'video'; });
    openModal({
        title: 'New call link', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, {
            label: 'Create link', kind: 'primary', onClick: () => {
                const link = { code: newLinkCode(), kind, ts: Date.now() };
                calls.links.push(link); saveCalls();
                showCallLink(link);
            }
        }]
    });
}

function callLinkUrl(link) { return 'https://dubi.chat/call/' + link.code; }

function showCallLink(link) {
    const body = document.createElement('div');
    body.appendChild(Object.assign(document.createElement('p'), { className: 'modal-text', textContent: 'Anyone with this link can join the call. Share it only with people you trust.' }));
    const input = Object.assign(document.createElement('input'), { className: 'field', readOnly: true, value: callLinkUrl(link), id: 'callLinkField' });
    body.appendChild(input);
    openModal({
        title: 'Call link ready', body,
        buttons: [{ label: 'Close', kind: 'plain' }, { label: 'Copy link', kind: 'primary', onClick: () => copyToClipboard(callLinkUrl(link)).then(() => showToast('Link copied')) }]
    });
    input.select();
}

function openJoinLinkModal() {
    const body = document.createElement('div');
    body.className = 'poll-form';
    body.innerHTML = '<label class="field-label">Call link</label><input type="text" class="field" id="joinCallInput" placeholder="https://dubi.chat/call/…" autocomplete="off">';
    openModal({
        title: 'Join call via link', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Join', kind: 'primary', onClick: () => joinCallLink(body.querySelector('input').value) }]
    });
    body.querySelector('input').focus();
}

// A call link opens a call with you in the room; a contact joins a few seconds later
function joinCallLink(text) {
    const m = /call\/([a-z0-9]+)/i.exec(String(text || '').trim());
    const link = m && calls.links.find(l => l.code === m[1].toLowerCase());
    if (!link) { showToast('This call link is invalid or has expired'); return; }
    if (call) { showToast("You're already on a call"); return; }
    if (NET.real) { showToast('Call links with real people arrive in a later phase'); return; }
    const people = chats.filter(c => c.type !== 'group' && !c.blocked);
    if (!people.length) return;
    const guest = people[Math.floor(Math.random() * people.length)];
    beginCall({ contact: guest.id, kind: link.kind, dir: 'out', state: 'ringing', viaLink: true });
    $('callState').textContent = 'Waiting for others to join…';
    const id = call.id;
    later(() => { if (call && call.id === id) { stopRing(); connectCall(); } }, 3000 * CALL_SPEED);
}

function clearCallLog() {
    if (!calls.log.length) { showToast('The call log is already empty'); return; }
    const body = Object.assign(document.createElement('p'), { className: 'modal-text', textContent: 'All calls will be removed from this device.' });
    openModal({
        title: 'Clear call log?', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Clear', kind: 'danger', onClick: () => { calls.log = []; saveCalls(); renderCalls(); renderCallPane(); updateCallsDot(); showToast('Call log cleared'); } }]
    });
}

function seedCalls() {
    if (NET.real) return;
    if (calls.seeded) return;
    const now = Date.now();
    const add = (contact, kind, dir, outcome, minsAgo, duration) => calls.log.push({ id: newId(), contact, kind, dir, outcome, ts: now - minsAgo * 60000, duration: duration || 0 });
    if (getChat('daniel')) { add('daniel', 'voice', 'in', 'missed', 55); add('daniel', 'voice', 'in', 'missed', 40); }
    if (getChat('felix')) add('felix', 'video', 'out', 'answered', 26 * 60, 192);
    if (getChat('amina')) add('amina', 'voice', 'in', 'answered', 2 * 24 * 60, 425);
    if (getChat('brian')) add('brian', 'voice', 'out', 'noanswer', 3 * 24 * 60);
    calls.seenAt = now; // the starter data should not light up the missed-call dot
    calls.seeded = true;
    saveCalls();
}

// ---------- wiring ----------
function setupCalls() {
    seedCalls();
    renderCalls();
    renderCallPane();
    updateCallsDot();
    setInterval(() => { if (!NET.real && isActiveTab && !call && !incoming && Math.random() < INCOMING_CHANCE) simulateIncomingCall(); }, 60000);

    const list = $('callsList');
    list.addEventListener('input', (e) => { if (e.target.id === 'callsSearch') { callUi.query = e.target.value; const pos = e.target.selectionStart; renderCalls(); const i = $('callsSearch'); i.focus(); i.setSelectionRange(pos, pos); } });
    list.addEventListener('click', (e) => {
        if (e.target.closest('#callsNewBtn')) { openStartCallModal(); return; }
        if (e.target.closest('#callsMenuBtn')) {
            showPopover({
                anchor: e.target.closest('#callsMenuBtn'), alignRight: true,
                items: [
                    { label: 'New call link', action: openCallLinkModal },
                    { label: 'Join call via link', action: openJoinLinkModal },
                    ...(NET.real ? [] : [{ label: 'Simulate incoming call', action: () => simulateIncomingCall() }]),
                    { label: 'Clear call log', danger: true, action: clearCallLog }
                ]
            });
            return;
        }
        if (e.target.closest('#addFavRow')) { openAddFavourite(); return; }
        const again = e.target.closest('.call-again');
        const row = e.target.closest('.call-row[data-contact]');
        if (!row) return;
        if (again) { startCall(row.dataset.contact, again.dataset.kind); return; }
        showCallDetail(row.dataset.contact);
    });

    $('callPane').addEventListener('click', (e) => {
        const b = e.target.closest('[data-act], #cdBack');
        if (!b) return;
        if (b.id === 'cdBack') { mobileBack(); return; }
        const act = b.dataset.act, id = b.dataset.contact;
        if (act === 'start') openStartCallModal();
        else if (act === 'link') openCallLinkModal();
        else if (act === 'number') openCallNumberModal();
        else if (act === 'voice') startCall(id, 'voice');
        else if (act === 'video') startCall(id, 'video');
        else if (act === 'message') { switchTab('chats'); openChat(id); }
        else if (act === 'fav') toggleFavourite2(id);
        else if (act === 'del') { calls.log = calls.log.filter(x => x.id !== b.dataset.id); saveCalls(); renderCalls(); renderCallPane(); }
    });

    // call screen
    $('callMute').addEventListener('click', toggleMute);
    $('callCam').addEventListener('click', toggleCamera);
    $('callSpeaker').addEventListener('click', toggleSpeaker);
    $('callShare').addEventListener('click', toggleShare);
    $('callAdd').addEventListener('click', openAddParticipant);
    $('callDevices').addEventListener('click', rtcOpenDevices);
    $('callEnd').addEventListener('click', () => endCall());
    $('callMinimize').addEventListener('click', () => setMinimized(true));
    $('callMini').addEventListener('click', (e) => { if (e.target.closest('#callMiniEnd')) endCall(); else setMinimized(false); });

    // incoming popup
    $('incAccept').addEventListener('click', acceptIncoming);
    $('incDecline').addEventListener('click', declineIncoming);

    // calling from a chat header
    $('chatCallBtn').addEventListener('click', () => { const c = getActiveChat(); if (c) startCall(c.id, 'voice'); });
    $('chatVideoBtn').addEventListener('click', () => { const c = getActiveChat(); if (c) startCall(c.id, 'video'); });
}