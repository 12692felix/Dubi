// =============================================
// DUBI - rtc.js  (Phase 11: real 1-to-1 voice/video calls, WebRTC)
// Signalling goes over the app WebSocket (net.js), the server tracks call state and
// writes the call log.  Media flows peer-to-peer (STUN) or through TURN if configured.
// Phase 23: honest "Connecting…" vs "Reconnecting…", timer starts when audio flows, one ICE retry then a clear failure,
// warm ICE config + candidate pool for a faster connect.
// Phase 24: call screen - tap a card to swap, tap the big picture to hide controls, double-tap fit/fill, flip camera.  Loaded after calls.js.  Real chats only; demo mode keeps the simulated calls.
// =============================================

const RTC = {
    pc: null, local: null, remote: null, vsender: null, camTrack: null, screenTrack: null,
    polite: false, makingOffer: false, negotiable: false, chain: Promise.resolve(), pending: [],
    ice: null, iceAt: 0, icePromise: null, triedRestart: false, statsTimer: 0, discTimer: 0, giveUp: 0, lastIn: { rec: 0, lost: 0 },
    stats: { rtt: null, loss: 0, q: 'good' }, ended: new Set()
};

// ---------- setup ----------
async function rtcGetIce() {
    if (RTC.ice && Date.now() - RTC.iceAt < 30 * 60 * 1000) return RTC.ice;
    if (!RTC.icePromise) RTC.icePromise = (async () => {
        try { RTC.ice = (await netApi('GET', '/api/ice')).iceServers; RTC.iceAt = Date.now(); }
        catch (e) { RTC.ice = RTC.ice || [{ urls: 'stun:stun.l.google.com:19302' }]; }
        finally { RTC.icePromise = null; }
        return RTC.ice;
    })();
    return RTC.icePromise;
}

function rtcMediaError(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone/camera permission was denied. Allow it in the browser to make calls.';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone found on this device.';
    if (n === 'NotReadableError') return 'Your microphone or camera is being used by another app.';
    return 'Could not start the microphone or camera.';
}

async function rtcMedia(kind) {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (kind === 'video') {
        try { return await navigator.mediaDevices.getUserMedia({ audio, video: { width: { ideal: 1280 }, height: { ideal: 720 } } }); }
        catch (e) {
            if (e && e.name === 'NotAllowedError') throw e;
            const s = await navigator.mediaDevices.getUserMedia({ audio });   // camera missing: continue with voice
            showToast('Camera not available. Continuing with audio only.');
            return s;
        }
    }
    return navigator.mediaDevices.getUserMedia({ audio });
}

async function rtcCreatePc(polite) {
    const pc = new RTCPeerConnection({ iceServers: await rtcGetIce(), iceCandidatePoolSize: 2 });
    RTC.pc = pc; RTC.polite = polite; RTC.triedRestart = false; RTC.negotiable = false; RTC.makingOffer = false; RTC.pending = [];
    RTC.remote = new MediaStream(); RTC.vsender = null; RTC.lastIn = { rec: 0, lost: 0 };
    $('callRemoteAudio').srcObject = RTC.remote;
    $('callRemoteVideo').srcObject = RTC.remote;
    RTC.local.getTracks().forEach(t => { const s = pc.addTrack(t, RTC.local); if (t.kind === 'video') { RTC.vsender = s; RTC.camTrack = t; } });
    pc.onicecandidate = (e) => { if (e.candidate) rtcSignal({ candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
        if (!RTC.remote.getTracks().includes(e.track)) RTC.remote.addTrack(e.track);
        e.track.onmute = e.track.onunmute = e.track.onended = rtcUpdateRemoteVideo;
        rtcUpdateRemoteVideo();
    };
    pc.onnegotiationneeded = () => { if (RTC.negotiable) rtcNegotiate(); };
    pc.oniceconnectionstatechange = rtcIceState;
    return pc;
}

function rtcSignal(data) { if (call && call.real) netSend2({ t: 'call', op: 'signal', callId: call.id, data }); }
function rtcSendMedia() { if (call && call.real) netSend2({ t: 'call', op: 'media', callId: call.id, muted: call.muted, camera: call.camera || call.sharing, sharing: !!call.sharing }); }

async function rtcNegotiate() {
    const pc = RTC.pc;
    if (!pc || !call) return;
    try {
        RTC.makingOffer = true;
        await pc.setLocalDescription(await pc.createOffer());
        rtcSignal({ sdp: pc.localDescription.toJSON() });
    } catch (e) { console.warn('negotiate failed', e); }
    finally { RTC.makingOffer = false; }
}

function rtcQueueSignal(data) { RTC.chain = RTC.chain.then(() => rtcHandleSignal(data)).catch(e => console.warn('signal error', e)); }
async function rtcHandleSignal(d) {
    const pc = RTC.pc;
    if (!pc) return;
    if (d.sdp) {   // "perfect negotiation": the callee (polite) yields on collisions
        const collision = d.sdp.type === 'offer' && (RTC.makingOffer || pc.signalingState !== 'stable');
        if (collision && !RTC.polite) return;
        await pc.setRemoteDescription(d.sdp);
        for (const c of RTC.pending.splice(0)) { try { await pc.addIceCandidate(c); } catch (e) { /* stale */ } }
        if (d.sdp.type === 'offer') {
            await pc.setLocalDescription(await pc.createAnswer());
            rtcSignal({ sdp: pc.localDescription.toJSON() });
        }
        RTC.negotiable = true;
    } else if (d.candidate) {
        if (pc.remoteDescription) { try { await pc.addIceCandidate(d.candidate); } catch (e) { /* ignore */ } }
        else RTC.pending.push(d.candidate);
    }
}

// ---------- outgoing ----------
async function rtcStartCall(c, kind) {
    if (!NET.ready) { showToast('Connecting to DUBI… try again in a moment'); return; }
    rtcGetIce();   // warm the ICE/TURN config while the microphone prompt is open
    let stream;
    try { stream = await rtcMedia(kind); } catch (e) { showToast(rtcMediaError(e)); return; }
    if (call) { stream.getTracks().forEach(t => t.stop()); return; }
    RTC.local = stream; RTC.camTrack = stream.getVideoTracks()[0] || null;
    beginCall({ id: newId(), contact: c.id, kind, dir: 'out', state: 'calling', real: true, peer: c.id, camera: stream.getVideoTracks().length > 0 });
    rtcAttachSelf();
    netSend2({ t: 'call', op: 'invite', callId: call.id, to: c.id, kind });
}

// ---------- incoming ----------
function rtcOnInvite(d) {
    rtcGetIce();
    const chat = netEnsureChat(d.fromUser);
    if (incoming && incoming.id === d.callId) return;
    if (call || incoming || chat.blocked || RTC.ended.has(d.callId)) { netSend2({ t: 'call', op: 'decline', callId: d.callId }); return; }
    incoming = { id: d.callId, contact: chat.id, kind: d.kind, real: true };
    $('incName').textContent = chat.name;
    $('incAvatar').textContent = chat.name.charAt(0).toUpperCase();
    $('incKind').textContent = d.kind === 'video' ? 'DUBI video call' : 'DUBI voice call';
    $('incomingCall').classList.remove('hidden');
    startRing('in');
    if (!isLookingAtApp() && settings.notifications && 'Notification' in window && Notification.permission === 'granted') {
        try { new Notification(chat.name, { body: `Incoming ${d.kind} call`, tag: 'call-' + chat.id }); } catch (e) { /* ignore */ }
    }
}

async function rtcAccept(i) {
    let stream;
    try { stream = await rtcMedia(i.kind); } catch (e) { showToast(rtcMediaError(e)); netSend2({ t: 'call', op: 'decline', callId: i.id }); return; }
    if (RTC.ended.has(i.id) || call) { stream.getTracks().forEach(t => t.stop()); return; }   // caller hung up meanwhile
    RTC.local = stream; RTC.camTrack = stream.getVideoTracks()[0] || null;
    beginCall({ id: i.id, contact: i.contact, kind: i.kind, dir: 'in', state: 'ringing', real: true, peer: i.contact, camera: stream.getVideoTracks().length > 0 });
    stopRing();
    await rtcCreatePc(true);
    rtcMarkConnected();
    rtcAttachSelf();
    netSend2({ t: 'call', op: 'accept', callId: i.id });
}
function rtcDecline(i) { netSend2({ t: 'call', op: 'decline', callId: i.id }); }

// ---------- server events ----------
async function rtcOnEvent(d) {
    switch (d.op) {
        case 'invite': rtcOnInvite(d); break;
        case 'ringing': if (call && call.id === d.callId && call.state === 'calling') setCallState('ringing'); break;
        case 'accepted':
            if (!call || call.id !== d.callId) break;
            stopRing();
            await rtcCreatePc(false);
            rtcMarkConnected();
            await rtcNegotiate();
            break;
        case 'handled':   // another of my devices picked up
            if (incoming && incoming.id === d.callId) { closeIncoming(); }
            break;
        case 'signal': if (call && call.id === d.callId) rtcQueueSignal(d.data); break;
        case 'media':
            if (call && call.id === d.callId) { call.peerMuted = !!d.muted; call.peerCamOff = !d.camera; call.peerSharing = !!d.sharing; rtcUpdateRemoteVideo(); }
            break;
        case 'ended': rtcFinish(d.record); break;
        case 'active':   // after a reload / reconnect: the server thinks I'm in a call
            if (!call || call.id !== d.callId) netSend2({ t: 'call', op: 'end', callId: d.callId });
            else if (RTC.pc && ['disconnected', 'failed'].includes(RTC.pc.iceConnectionState)) RTC.pc.restartIce();
            break;
        case 'error':
            if (call && call.id === d.callId) { showToast(d.code === 'already_in_call' ? 'You are already on a call on another device' : 'Call could not be started'); rtcLocalTeardown(); }
            break;
    }
}

// ---------- call state ----------
function rtcMarkConnected() {
    call.state = 'connected';
    call.seconds = 0;
    call.connecting = true;      // shows "Connecting…" until the media path is up; the timer starts then
    call.everConnected = false;
    clearTimeout(RTC.giveUp);
    RTC.giveUp = setTimeout(() => { if (call && !call.everConnected) rtcConnectFail(); }, 20000);
    renderCallScreen();
}

function rtcConnectFail() {
    showToast('Could not connect the call. Check both internet connections, or ask your admin to set up a relay (TURN).');
    rtcHangup();
}

function rtcIceState() {
    const pc = RTC.pc;
    if (!pc || !call) return;
    const s = pc.iceConnectionState;
    if (s === 'connected' || s === 'completed') {
        clearTimeout(RTC.discTimer); clearTimeout(RTC.giveUp); RTC.discTimer = RTC.giveUp = 0;
        if (!call.everConnected) {   // first time audio can flow: the clock starts now, like WhatsApp
            call.everConnected = true; call.startedAt = Date.now(); call.seconds = 0;
            clearInterval(call.timer);
            call.timer = setInterval(() => { call.seconds++; updateCallClock(); }, 1000);
        }
        call.connecting = false; call.reconnecting = false;
        renderCallScreen();
        rtcUiPoke(); rtcUpdateFlip();
        if (call.camera || call.remoteVideo) rtcHint();
        if (!RTC.statsTimer) RTC.statsTimer = setInterval(rtcPollStats, 2000);
    } else if (s === 'disconnected' || s === 'failed') {
        if (!call.everConnected) {   // still setting up: this is "Connecting…", never "Reconnecting…"
            if (s === 'failed') { if (RTC.triedRestart) rtcConnectFail(); else { RTC.triedRestart = true; RTC.pc.restartIce(); } }
            return;
        }
        call.reconnecting = true;
        renderCallScreen();
        clearTimeout(RTC.discTimer);
        RTC.discTimer = setTimeout(() => { if (RTC.pc) RTC.pc.restartIce(); }, s === 'failed' ? 0 : 3000);   // restartIce -> negotiationneeded -> ICE-restart offer
        if (!RTC.giveUp) RTC.giveUp = setTimeout(() => { if (call && call.reconnecting) rtcHangup(); }, 25000);
    }
}

async function rtcPollStats() {
    if (!RTC.pc || !call) return;
    let rtt = null, rec = 0, lost = 0;
    try {
        (await RTC.pc.getStats()).forEach(r => {
            if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && r.currentRoundTripTime != null) rtt = r.currentRoundTripTime * 1000;
            if (r.type === 'inbound-rtp') { rec += r.packetsReceived || 0; lost += r.packetsLost || 0; }
        });
    } catch (e) { return; }
    const dRec = rec - RTC.lastIn.rec, dLost = Math.max(0, lost - RTC.lastIn.lost);
    RTC.lastIn = { rec, lost };
    const loss = dRec + dLost > 0 ? dLost / (dRec + dLost) : 0;
    const q = (loss > 0.1 || (rtt != null && rtt > 800)) ? 'poor' : (loss > 0.03 || (rtt != null && rtt > 300)) ? 'fair' : 'good';
    RTC.stats = { rtt, loss, q };
    call.quality = q;
    const el = $('callQuality');
    el.textContent = q === 'poor' ? '📶 Poor connection' : q === 'fair' ? '📶 Weak connection' : '';
    el.classList.toggle('hidden', q === 'good');
}

function rtcUpdateRemoteVideo() {
    if (!call || !call.real || !RTC.remote) return;
    call.remoteVideo = !call.peerCamOff && RTC.remote.getVideoTracks().some(t => t.readyState === 'live' && !t.muted);
    renderCallScreen();
    const rm = $('callRemote'); if (rm) rm.classList.toggle('sharing', !!call.peerSharing);   // a shared screen is shown whole, never cropped
    rtcCheckSwap(); rtcUiPoke();
}

function rtcAttachSelf() {
    const v = $('callSelf');
    const track = call && call.sharing ? RTC.screenTrack : (call && call.camera ? RTC.camTrack : null);
    if (track) { v.srcObject = new MediaStream([track]); v.classList.remove('hidden'); }
    else { v.srcObject = null; v.classList.add('hidden'); }
    v.classList.toggle('screen', !!(call && call.sharing));   // your screen is not a selfie: no mirroring
    rtcCheckSwap(); rtcUpdateFlip();
}

// ---------- controls ----------
function rtcToggleMute() {
    call.muted = !call.muted;
    if (RTC.local) RTC.local.getAudioTracks().forEach(t => { t.enabled = !call.muted; });
    rtcSendMedia(); renderCallScreen();
}
function rtcToggleSpeaker() {
    call.speaker = !call.speaker;
    $('callRemoteAudio').muted = !call.speaker;
    renderCallScreen(); showToast(call.speaker ? 'Speaker on' : 'Speaker off');
}
async function rtcToggleCamera() {
    if (call.camera) {
        if (RTC.camTrack) { RTC.camTrack.stop(); RTC.local.removeTrack(RTC.camTrack); }
        if (!call.sharing && RTC.vsender) await RTC.vsender.replaceTrack(null);
        RTC.camTrack = null; call.camera = false;
    } else {
        try {
            const t = (await navigator.mediaDevices.getUserMedia({ video: true })).getVideoTracks()[0];
            RTC.camTrack = t; RTC.local.addTrack(t); call.camera = true; call.facing = 'user';
            if (!call.sharing) { if (RTC.vsender) await RTC.vsender.replaceTrack(t); else RTC.vsender = RTC.pc.addTrack(t, RTC.local); }
        } catch (e) { showToast(rtcMediaError(e)); return; }
    }
    rtcSendMedia(); rtcAttachSelf(); renderCallScreen();
}
async function rtcToggleShare() {
    if (!call.sharing) {
        let track;
        if (!rtcCanShare()) { showToast('This browser cannot share its screen. Use DUBI on a computer to share your screen.'); return; }
        try {
            track = (await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' })).getVideoTracks()[0];
            try { track.contentHint = 'detail'; } catch (e2) { /* text stays sharp */ }
        } catch (e) { if (!e || e.name !== 'NotAllowedError') showToast('Screen sharing is not available'); return; }   // NotAllowedError = you closed the picker
        RTC.screenTrack = track; call.sharing = true;
        track.onended = () => { if (call && call.sharing) rtcToggleShare(); };
        if (RTC.vsender) await RTC.vsender.replaceTrack(track); else RTC.vsender = RTC.pc.addTrack(track, RTC.local);
    } else {
        if (RTC.screenTrack) RTC.screenTrack.stop();
        RTC.screenTrack = null; call.sharing = false;
        if (RTC.vsender) await RTC.vsender.replaceTrack(call.camera ? RTC.camTrack : null);
    }
    rtcSendMedia(); rtcAttachSelf(); renderCallScreen();
}

async function rtcOpenDevices() {
    if (!call || !call.real) return;
    let devs = [];
    try { devs = await navigator.mediaDevices.enumerateDevices(); } catch (e) { /* ignore */ }
    const body = document.createElement('div');
    body.className = 'poll-form';
    const pick = (label, kind, onChange, current) => {
        const list = devs.filter(d => d.kind === kind);
        if (!list.length) return;
        body.insertAdjacentHTML('beforeend', `<label class="field-label">${label}</label>`);
        const sel = document.createElement('select');
        sel.className = 'field';
        list.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `${label} ${i + 1}`; if (d.deviceId === current) o.selected = true; sel.appendChild(o); });
        sel.addEventListener('change', () => onChange(sel.value));
        body.appendChild(sel);
    };
    const curTrack = (k) => { const t = RTC.local && RTC.local[k === 'audio' ? 'getAudioTracks' : 'getVideoTracks']()[0]; return t && t.getSettings().deviceId; };
    pick('Microphone', 'audioinput', async (id) => {
        try {
            const t = (await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id } } })).getAudioTracks()[0];
            const old = RTC.local.getAudioTracks()[0]; t.enabled = !call.muted;
            const sender = RTC.pc.getSenders().find(s => s.track && s.track.kind === 'audio' || (s.track === old));
            if (sender) await sender.replaceTrack(t);
            if (old) { old.stop(); RTC.local.removeTrack(old); } RTC.local.addTrack(t);
        } catch (e) { showToast('Could not switch microphone'); }
    }, curTrack('audio'));
    if (call.camera) pick('Camera', 'videoinput', async (id) => {
        try {
            const t = (await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id } } })).getVideoTracks()[0];
            if (RTC.camTrack) { RTC.camTrack.stop(); RTC.local.removeTrack(RTC.camTrack); }
            RTC.camTrack = t; RTC.local.addTrack(t);
            if (!call.sharing && RTC.vsender) await RTC.vsender.replaceTrack(t);
            rtcAttachSelf();
        } catch (e) { showToast('Could not switch camera'); }
    }, curTrack('video'));
    if ('setSinkId' in HTMLMediaElement.prototype) pick('Speaker', 'audiooutput', (id) => { $('callRemoteAudio').setSinkId(id).catch(() => showToast('Could not switch speaker')); }, $('callRemoteAudio').sinkId);
    if (!body.querySelector('select')) body.innerHTML = '<p class="modal-text">No other devices found.</p>';
    openModal({ title: 'Audio and video devices', body, buttons: [{ label: 'Done', kind: 'primary' }] });
}

// ---------- ending ----------
function rtcHangup() {
    if (!call || !call.real || call.state === 'ended') return;
    const c = call;
    if (!netSend2({ t: 'call', op: 'end', callId: c.id })) {   // signalling is down: leave locally; the server logs it when it notices
        rtcFinish({ id: c.id, from: c.dir === 'out' ? NET.auth.user.id : c.contact, to: c.dir === 'out' ? c.contact : NET.auth.user.id, kind: c.kind, ts: c.startedAt || Date.now(),
            outcome: c.startedAt ? 'answered' : 'missed', duration: c.seconds || 0, fromUser: null, toUser: null });
    }
}

function rtcCleanup() {
    clearInterval(RTC.statsTimer); clearTimeout(RTC.discTimer); clearTimeout(RTC.giveUp);
    RTC.statsTimer = RTC.discTimer = RTC.giveUp = 0; RTC.triedRestart = false;
    if (RTC.pc) { RTC.pc.ontrack = RTC.pc.onicecandidate = RTC.pc.oniceconnectionstatechange = RTC.pc.onnegotiationneeded = null; try { RTC.pc.close(); } catch (e) { /* ignore */ } }
    [RTC.local && RTC.local.getTracks(), RTC.screenTrack && [RTC.screenTrack]].forEach(a => a && a.forEach(t => t.stop()));
    RTC.pc = RTC.local = RTC.remote = RTC.vsender = RTC.camTrack = RTC.screenTrack = null;
    RTC.pending = []; RTC.chain = Promise.resolve();
    ['callRemoteAudio', 'callRemoteVideo', 'callSelf'].forEach(id => { const el = $(id); if (el) el.srcObject = null; });
    $('callSelf').classList.add('hidden'); $('callSelf').classList.remove('rear', 'fit');
    $('callQuality').classList.add('hidden');
    $('callScreen').classList.remove('swap', 'ui-off'); $('callRemote').classList.remove('fit'); clearTimeout(RTCUI.hide);
    const fl = $('callFlip'); if (fl) fl.classList.add('hidden');
}

function rtcLocalTeardown() {
    if (!call) return;
    clearInterval(call.timer); stopRing(); rtcCleanup();
    $('callScreen').classList.add('hidden'); $('callMini').classList.add('hidden');
    call = null;
}

function rtcFinish(r) {
    RTC.ended.add(r.id);
    if (incoming && incoming.id === r.id) closeIncoming();
    const c = call;
    if (!c || c.id !== r.id) { rtcMergeRecord(r, true); return; }
    clearInterval(c.timer); stopRing(); rtcCleanup();
    const answered = r.outcome === 'answered';
    const mine = c.dir === 'out';
    $('callState').textContent = answered ? 'Call ended' : r.outcome === 'declined' ? (mine ? 'Call declined' : 'Call ended') : r.outcome === 'busy' ? 'Busy' : mine ? 'No answer' : 'Call ended';
    $('callControls').classList.add('hidden');
    c.state = 'ended';
    rtcMergeRecord(r, true);
    const done = () => {
        $('callScreen').classList.add('hidden'); $('callMini').classList.add('hidden'); $('callControls').classList.remove('hidden');
        if (call === c) call = null;
    };
    later(done, 1200 * CALL_SPEED);
    if (!isActiveTab) done();
}

// server call record -> local log (idempotent by id)
function rtcMergeRecord(r, live) {
    if (!NET.real || calls.log.some(e => e.id === r.id)) return;
    const me = NET.auth.user.id, out = r.from === me, peerId = out ? r.to : r.from, peerUser = out ? r.toUser : r.fromUser;
    if (!live && r.ts <= (calls.realSeen || 0)) return;           // already merged once (maybe deleted since)
    if (peerUser) netEnsureChat(peerUser);
    if (!getChat(peerId)) return;
    const outcome = r.outcome === 'answered' ? 'answered' : r.outcome === 'declined' ? 'declined' : out ? 'noanswer' : 'missed';
    if (!live) calls.realSeen = Math.max(calls.realSeen || 0, r.ts);
    logCall({ id: r.id, contact: peerId, kind: r.kind, dir: out ? 'out' : 'in', outcome, ts: r.ts, duration: r.duration || 0 });
    if (live && !out && outcome === 'missed') notifyMissed(getChat(peerId), r.kind);
}
function rtcMergeSync(list) { (list || []).forEach(r => rtcMergeRecord(r, false)); }

window.addEventListener('online', () => { if (RTC.pc && call && call.real) RTC.pc.restartIce(); });
window.addEventListener('beforeunload', () => { if (call && call.real && call.state !== 'ended') netSend2({ t: 'call', op: 'end', callId: call.id }); });
// ---------- call screen behaviour (Phase 24) ----------
const RTCUI = { hide: 0 };
const rtcOn = (id) => { const e = $(id); return !!e && !e.classList.contains('hidden'); };

function rtcUiPoke() {   // show the controls; on a connected video call they fade out after a few quiet seconds
    const s = $('callScreen');
    if (!s) return;
    s.classList.remove('ui-off');
    clearTimeout(RTCUI.hide);
    if (call && call.real && call.state === 'connected' && !call.connecting && s.classList.contains('is-video'))
        RTCUI.hide = setTimeout(() => { if (call && s.classList.contains('is-video')) s.classList.add('ui-off'); }, 5000);
}
function rtcToggleUi() {
    const s = $('callScreen');
    if (s.classList.contains('ui-off')) rtcUiPoke(); else { clearTimeout(RTCUI.hide); s.classList.add('ui-off'); }
}
function rtcSetSwap(on) { $('callScreen').classList.toggle('swap', !!on); rtcUiPoke(); }
function rtcCheckSwap() {   // swapping needs both pictures on screen
    const s = $('callScreen');
    if (s && s.classList.contains('swap') && !(rtcOn('callSelf') && rtcOn('callRemote'))) s.classList.remove('swap');
}
function rtcHint() {
    try { if (localStorage.getItem('dubi_call_hint')) return; localStorage.setItem('dubi_call_hint', '1'); } catch (e) { /* ignore */ }
    if (rtcOn('callSelf') && rtcOn('callRemote')) showToast('Tap a small picture to swap. Tap the big one to hide the buttons.');
}

async function rtcUpdateFlip() {
    const b = $('callFlip');
    if (!b) return;
    let multi = false;
    if (call && call.real && call.camera && !call.sharing) {
        try { multi = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput').length > 1; } catch (e) { /* ignore */ }
    }
    b.classList.toggle('hidden', !(multi && call && call.camera && !call.sharing));
}

async function rtcFlipCamera() {
    if (!call || !call.real || !call.camera || call.sharing || !RTC.local) return;
    const cur = call.facing || 'user', next = cur === 'user' ? 'environment' : 'user';
    if (RTC.camTrack) { RTC.camTrack.stop(); RTC.local.removeTrack(RTC.camTrack); }   // phones can open only one camera at a time
    let t = null, used = next;
    try { t = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: next } } })).getVideoTracks()[0]; }
    catch (e) {
        used = cur;
        try { t = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: cur } })).getVideoTracks()[0]; } catch (e2) { /* camera lost */ }
        showToast('Could not switch camera');
    }
    if (!t) { call.camera = false; RTC.camTrack = null; if (RTC.vsender) await RTC.vsender.replaceTrack(null); rtcSendMedia(); rtcAttachSelf(); renderCallScreen(); return; }
    RTC.camTrack = t; RTC.local.addTrack(t);
    if (RTC.vsender) await RTC.vsender.replaceTrack(t);
    call.facing = used;
    $('callSelf').classList.toggle('rear', used === 'environment');
    rtcAttachSelf();
}

const rtcCanShare = () => !!(navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function');

function rtcSetupCallUi() {
    if (!rtcCanShare() && $('callShare')) $('callShare').classList.add('hidden');   // phone browsers cannot share their screen: no dead button
    const s = $('callScreen'), self = $('callSelf'), rem = $('callRemote'), end = $('callEnd');
    if (!s || !self || !rem) return;
    const real = () => call && call.real;
    self.addEventListener('click', () => {
        if (!real()) return;
        if (!s.classList.contains('swap') && rtcOn('callRemote')) rtcSetSwap(true); else rtcToggleUi();   // card -> swap, big picture -> controls
    });
    rem.addEventListener('click', () => {
        if (!real()) return;
        if (s.classList.contains('swap')) rtcSetSwap(false); else rtcToggleUi();
    });
    rem.addEventListener('dblclick', () => { if (real() && !s.classList.contains('swap')) rem.classList.toggle('fit'); });
    self.addEventListener('dblclick', () => { if (real() && s.classList.contains('swap')) self.classList.toggle('fit'); });
    ['mousemove', 'touchstart'].forEach(ev => s.addEventListener(ev, () => { if (real() && !s.classList.contains('ui-off')) rtcUiPoke(); }, { passive: true }));
    if (!$('callFlip') && end && end.parentNode) {
        const b = document.createElement('button');
        b.id = 'callFlip'; b.type = 'button'; b.className = 'call-btn hidden'; b.title = 'Flip camera'; b.setAttribute('aria-label', 'Flip camera'); b.textContent = '🔄';
        end.parentNode.insertBefore(b, end);
        b.addEventListener('click', rtcFlipCamera);
    }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rtcSetupCallUi); else rtcSetupCallUi();