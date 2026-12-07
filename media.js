// =============================================
// DUBI WEB - MEDIA (Phase 5)
// Attachments, photo/video albums, documents, voice notes, camera,
// polls, contact cards, full-screen viewer, drag-and-drop, paste.
// Loaded before app.js; uses app.js globals at call time.
//
// Files live in IndexedDB (key = media id). The chat data in localStorage only holds
// small metadata and a tiny thumbnail, so refreshing never loses a photo.
// =============================================

const MEDIA_DB = 'dubi_media';
const MEDIA_STORE = 'blobs';
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const IMG_MAX_SIDE = 1600;     // photos are shrunk to this before storing
const THUMB_MAX_SIDE = NET.real ? 160 : 240;   // real chats send the thumbnail inside the message, so keep it small
const ALBUM_VISIBLE = 4;       // an album shows 4 cells, the last says "+N"
const MAX_POLL_OPTIONS = 12;
const VOICE_BARS = 40;
const VOICE_SPEEDS = [1, 1.5, 2];

// ---------- storage (IndexedDB, with an in-memory fallback) ----------
const memBlobs = new Map();
const urlCache = new Map();
let mediaDbPromise = null;

function mediaDb() {
    if (!mediaDbPromise) {
        mediaDbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(MEDIA_DB, 1);
                req.onupgradeneeded = () => req.result.createObjectStore(MEDIA_STORE);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (e) { resolve(null); }
        });
    }
    return mediaDbPromise;
}

async function putBlob(id, blob) {
    const db = await mediaDb();
    if (!db) { memBlobs.set(id, blob); return; }
    await new Promise((resolve) => {
        const tx = db.transaction(MEDIA_STORE, 'readwrite');
        tx.objectStore(MEDIA_STORE).put(blob, id);
        tx.oncomplete = resolve;
        tx.onerror = tx.onabort = () => { memBlobs.set(id, blob); resolve(); };
    });
}

async function getBlob(id) {
    const local = await getBlobLocal(id);
    return local || netFetchRemote(id);   // net.js: a file someone sent us that isn't downloaded yet
}

async function getBlobLocal(id) {
    if (memBlobs.has(id)) return memBlobs.get(id);
    const db = await mediaDb();
    if (!db) return null;
    return new Promise((resolve) => {
        const req = db.transaction(MEDIA_STORE).objectStore(MEDIA_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
    });
}

async function blobUrl(id) {
    if (urlCache.has(id)) return urlCache.get(id);
    const blob = await getBlob(id);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urlCache.set(id, url);
    return url;
}

// Removes stored files that no message points to any more (runs once at start-up)
async function purgeUnusedBlobs() {
    const db = await mediaDb();
    if (!db || !isActiveTab) return;
    const used = new Set();
    chats.forEach(c => c.messages.forEach(m => (m.media || []).forEach(x => used.add(x.id))));
    statusMediaIds().forEach(id => used.add(id)); // status.js
    const req = db.transaction(MEDIA_STORE).objectStore(MEDIA_STORE).getAllKeys();
    req.onsuccess = () => {
        const stale = req.result.filter(k => !used.has(k));
        if (!stale.length) return;
        const tx = db.transaction(MEDIA_STORE, 'readwrite');
        stale.forEach(k => tx.objectStore(MEDIA_STORE).delete(k));
    };
}

// ---------- small helpers ----------
function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function formatDuration(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    return Math.floor(sec / 60) + ':' + pad(sec % 60);
}

function fileExt(name) {
    const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
    return m ? m[1].toUpperCase() : 'FILE';
}

function fileKind(file) {
    if (file.type.startsWith('image/')) return 'image';
    if (file.type.startsWith('video/')) return 'video';
    return 'doc';
}

const DOC_COLORS = { PDF: '#e53935', DOC: '#1e88e5', DOCX: '#1e88e5', XLS: '#43a047', XLSX: '#43a047', PPT: '#fb8c00', PPTX: '#fb8c00', ZIP: '#8e24aa', TXT: '#607d8b' };
function docColor(ext) { return DOC_COLORS[ext] || '#607d8b'; }

function isVisual(m) { return m.kind === 'image' || m.kind === 'video'; }

function loadImg(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

function drawScaled(source, w, h, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(source, 0, 0, cw, ch);
    return canvas;
}

const canvasBlob = (canvas, type, q) => new Promise(r => canvas.toBlob(r, type, q));

// ---------- turning a File into a storable item ----------
async function prepareItem(file) {
    const kind = fileKind(file);
    const base = { id: newId(), kind, name: file.name || (kind === 'image' ? 'photo.jpg' : 'file'), mime: file.type };

    if (kind === 'image') {
        const url = URL.createObjectURL(file);
        try {
            const img = await loadImg(url);
            const w = img.naturalWidth, h = img.naturalHeight;
            const thumb = drawScaled(img, w, h, THUMB_MAX_SIDE).toDataURL('image/jpeg', 0.6);
            if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
                return { ...base, blob: file, size: file.size, w, h, thumb };
            }
            const big = drawScaled(img, w, h, IMG_MAX_SIDE);
            const blob = await canvasBlob(big, 'image/jpeg', 0.82);
            return { ...base, mime: 'image/jpeg', blob, size: blob.size, w: big.width, h: big.height, thumb };
        } catch (e) {
            return { ...base, kind: 'doc', blob: file, size: file.size };
        } finally { URL.revokeObjectURL(url); }
    }

    if (kind === 'video') {
        const info = await videoInfo(file);
        return { ...base, blob: file, size: file.size, ...info };
    }
    return { ...base, blob: file, size: file.size };
}

// Duration, size and a thumbnail frame of a video file
function videoInfo(file) {
    return new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const v = document.createElement('video');
        v.muted = true; v.preload = 'auto'; v.playsInline = true;
        let done = false;
        const finish = (info) => {
            if (done) return;
            done = true;
            URL.revokeObjectURL(url);
            resolve(info);
        };
        const timer = setTimeout(() => finish({ w: 640, h: 360, duration: 0, thumb: null }), 5000);
        v.onloadedmetadata = () => { try { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); } catch (e) { /* ignore */ } };
        v.onseeked = () => {
            clearTimeout(timer);
            let thumb = null;
            try { thumb = drawScaled(v, v.videoWidth, v.videoHeight, THUMB_MAX_SIDE).toDataURL('image/jpeg', 0.6); } catch (e) { /* ignore */ }
            finish({ w: v.videoWidth || 640, h: v.videoHeight || 360, duration: isFinite(v.duration) ? v.duration : 0, thumb });
        };
        v.onerror = () => { clearTimeout(timer); finish({ w: 640, h: 360, duration: 0, thumb: null }); };
        v.src = url;
    });
}

// ---------- labels ----------
function mediaPreviewText(msg) {
    if (msg.poll) return '📊 ' + msg.poll.question;
    if (msg.contact) return '👤 ' + msg.contact.name;
    if (msg.media && msg.media.length) {
        const first = msg.media[0];
        if (first.kind === 'audio') return '🎤 ' + formatDuration(first.duration);
        if (first.kind === 'doc') return '📄 ' + first.name + (msg.text ? ' ' + msg.text : '');
        const n = msg.media.length;
        const allVideo = msg.media.every(m => m.kind === 'video');
        const icon = allVideo ? '🎥' : '📷';
        if (msg.text) return icon + ' ' + msg.text;
        if (n > 1) return `${icon} ${n} ${allVideo ? 'videos' : 'photos'}`;
        return icon + (allVideo ? ' Video' : ' Photo');
    }
    return msg.text;
}

// ---------- bubble content ----------
function mediaBodyHtml(chat, msg) {
    let html = '';
    if (msg.media && msg.media.length) {
        const first = msg.media[0];
        if (first.kind === 'audio') html += voiceHtml(msg, first);
        else if (first.kind === 'doc') html += docHtml(msg, first);
        else html += albumHtml(msg);
    }
    if (msg.poll) html += pollHtml(msg);
    if (msg.contact) html += contactHtml(msg);
    return html;
}

function uploadOverlayHtml(msg) {
    if (msg.upload === undefined) return '';
    const C = 2 * Math.PI * 16;
    return `<div class="upload-overlay"><svg viewBox="0 0 40 40" width="44" height="44">` +
        `<circle cx="20" cy="20" r="16" class="ring-bg"/>` +
        `<circle cx="20" cy="20" r="16" class="ring-fg" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - msg.upload)).toFixed(1)}"/></svg>` +
        `<button class="upload-cancel" type="button" aria-label="Cancel upload">✕</button></div>`;
}

function albumHtml(msg) {
    const items = msg.media.filter(isVisual);
    const shown = items.slice(0, ALBUM_VISIBLE);
    const extra = items.length - ALBUM_VISIBLE;
    let style = '';
    if (items.length === 1) {
        const m = items[0];
        const ratio = m.w && m.h ? Math.max(0.6, Math.min(1.8, m.w / m.h)) : 1.33;
        style = ` style="aspect-ratio:${ratio.toFixed(3)}"`;
    }
    const cells = shown.map((m, i) => {
        const bg = m.thumb ? `<img src="${m.thumb}" alt="" draggable="false">` : '<div class="no-thumb"></div>';
        const play = m.kind === 'video'
            ? `<span class="play-badge">▶</span><span class="vid-len">${formatDuration(m.duration)}</span>` : '';
        const more = (i === ALBUM_VISIBLE - 1 && extra > 0) ? `<span class="album-more">+${extra + 1}</span>` : '';
        return `<div class="album-cell" data-media-index="${items.indexOf(m)}">${bg}${play}${more}</div>`;
    }).join('');
    return `<div class="album n${Math.min(items.length, ALBUM_VISIBLE)}"${style}>${cells}${uploadOverlayHtml(msg)}</div>`;
}

function docHtml(msg, m) {
    const ext = fileExt(m.name);
    return `<div class="doc-card" data-media-index="0">` +
        `<div class="doc-icon" style="background:${docColor(ext)}">${escapeHtml(ext.slice(0, 4))}</div>` +
        `<div class="doc-info"><div class="doc-name">${escapeHtml(m.name)}</div>` +
        `<div class="doc-meta">${formatBytes(m.size)} · ${escapeHtml(ext)}</div></div>` +
        (msg.upload !== undefined ? uploadOverlayHtml(msg) : '<button class="doc-dl" type="button" aria-label="Download">⬇</button>') +
        `</div>`;
}

function peaksFor(m) {
    if (m.peaks && m.peaks.length) return m.peaks;
    return Array.from({ length: VOICE_BARS }, (_, i) => 0.3 + 0.5 * Math.abs(Math.sin(i * 1.7)));
}

function voiceHtml(msg, m) {
    const bars = peaksFor(m).map(p => `<i style="height:${Math.round(4 + p * 22)}px"></i>`).join('');
    const heard = msg.sender === 'me' ? msg.status === 'read' : !!msg.played;
    const playing = voice.msgId === msg.id && !voice.audio.paused;
    return `<div class="voice" data-voice="${escapeHtml(msg.id)}">` +
        `<button class="voice-play" type="button" aria-label="${playing ? 'Pause' : 'Play'}">${playing ? '❚❚' : '▶'}</button>` +
        `<div class="voice-body"><div class="voice-wave">${bars}</div>` +
        `<div class="voice-row"><span class="voice-time">${formatDuration(m.duration)}</span>` +
        `<button class="voice-speed" type="button" title="Playback speed">${voice.speed}×</button></div></div>` +
        `<span class="voice-mic ${heard ? 'played' : ''}" title="${heard ? 'Played' : 'Not played yet'}">🎤</span>` +
        (msg.upload !== undefined ? '<span class="voice-uploading">…</span>' : '') +
        `</div>`;
}

function pollTotals(poll) {
    const voters = new Set();
    poll.options.forEach(o => o.voters.forEach(v => voters.add(v)));
    return voters.size;
}

function pollHtml(msg) {
    const p = msg.poll;
    const total = pollTotals(p);
    const opts = p.options.map(o => {
        const n = o.voters.length;
        const mine = o.voters.includes('me');
        const pct = total ? Math.round(n / total * 100) : 0;
        return `<div class="poll-opt ${mine ? 'voted' : ''}" data-opt="${escapeHtml(o.id)}">` +
            `<span class="poll-check ${p.multi ? 'multi' : ''}">${mine ? '✓' : ''}</span>` +
            `<div class="poll-main"><div class="poll-line"><span class="poll-text">${escapeHtml(o.text)}</span><span class="poll-count">${n}</span></div>` +
            `<div class="poll-track"><div class="poll-bar" style="width:${pct}%"></div></div></div></div>`;
    }).join('');
    return `<div class="poll" data-poll="${escapeHtml(msg.id)}"><div class="poll-q">${escapeHtml(p.question)}</div>` +
        `<div class="poll-hint">${p.multi ? 'Select one or more' : 'Select one'}</div>${opts}` +
        `<div class="poll-total">${total} vote${total === 1 ? '' : 's'}</div></div>`;
}

function contactHtml(msg) {
    const c = msg.contact;
    return `<div class="contact-card"><div class="contact-top"><div class="avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>` +
        `<div><div class="contact-name">${escapeHtml(c.name)}</div><div class="contact-phone">${escapeHtml(c.phone)}</div></div></div>` +
        `<button class="contact-msg" type="button" data-contact="${escapeHtml(c.name)}">Message</button></div>`;
}

// ---------- sending ----------
function queueOutgoing(chat, fields) {
    const msg = { id: newId(), text: '', sender: 'me', timestamp: Date.now(), status: 'pending', ...fields };
    const expires = expiryFor(chat, msg.timestamp);
    if (expires) msg.expiresAt = expires;
    if (composerMode && composerMode.type === 'reply' && !queueOutgoing.replyUsed) {
        const orig = findMsg(chat, composerMode.msgId);
        if (orig) msg.replyTo = { id: orig.id, sender: orig.sender, from: orig.from, text: previewText(orig).slice(0, 200) };
        queueOutgoing.replyUsed = true;
    }
    chat.messages.push(msg);
    chat.hidden = false;
    chat.archived = false;
    touchChat(chat, msg.timestamp);
    return msg;
}

function finishQueue(chat) {
    queueOutgoing.replyUsed = false;
    if (composerMode && composerMode.type === 'reply') { composerMode = null; renderComposerBar(); }
    saveData();
    newWhileScrolled = 0;
    if (chat.id === activeChatId) renderMessages('bottom');
    renderSidebar();
    playSound('out');
}

// Fake upload: a ring fills up, then the message goes out like any other
function startUpload(chatId, msgId, bytes) {
    const total = Math.min(4000, Math.max(600, 500 + bytes / (3 * 1024 * 1024) * 1000));
    const steps = Math.ceil(total / 100);
    let step = 0;
    const tick = () => {
        const chat = getChat(chatId);
        const msg = findMsg(chat, msgId);
        if (!msg || msg.upload === undefined) return; // cancelled or deleted
        step++;
        if (step >= steps) {
            delete msg.upload;
            saveData();
            if (chatId === activeChatId) renderMessages('keep');
            dispatchMessage(chatId, msgId, { reply: true });
            return;
        }
        msg.upload = step / steps;
        const el = document.querySelector(`#messages [data-msg-id="${msgId}"] .ring-fg`);
        if (el) {
            const C = 2 * Math.PI * 16;
            el.setAttribute('stroke-dashoffset', (C * (1 - msg.upload)).toFixed(1));
        }
        later(tick, 100);
    };
    later(tick, 100);
}

function cancelUpload(msgId) {
    const chat = getActiveChat();
    const msg = findMsg(chat, msgId);
    if (!msg || msg.upload === undefined) return;
    netCancelUpload(msgId);
    chat.messages.splice(chat.messages.indexOf(msg), 1);
    saveData();
    renderMessages('keep');
    renderSidebar();
    showToast('Upload cancelled');
}

// items: prepared items (with blobs). Photos/videos go out as one album; documents one by one.
async function sendPrepared(chatId, items, caption) {
    const chat = getChat(chatId);
    if (!chat || !canSendTo(chat) || !isActiveTab) return;

    for (const it of items) await putBlob(it.id, it.blob);
    const meta = (it) => {
        const { blob, ...rest } = it;
        return rest;
    };

    const visuals = items.filter(isVisual);
    const docs = items.filter(it => !isVisual(it));
    const queued = [];
    let captionLeft = caption;

    if (visuals.length) {
        queued.push(queueOutgoing(chat, { media: visuals.map(meta), text: captionLeft, upload: 0, _bytes: visuals.reduce((a, b) => a + b.size, 0) }));
        captionLeft = '';
    }
    docs.forEach(d => {
        queued.push(queueOutgoing(chat, { media: [meta(d)], text: captionLeft, upload: 0, _bytes: d.size }));
        captionLeft = '';
    });
    finishQueue(chat);
    queued.forEach(m => {
        const bytes = m._bytes; delete m._bytes;
        if (NET.real) netUploadMsg(chatId, m.id); else startUpload(chatId, m.id, bytes);
    });
}

// ---------- preview before sending ----------
const pv = { items: [], index: 0, open: false, busy: false, chatId: null };

function openPreview(files) {
    const chat = getActiveChat();
    if (!chat || !canSendTo(chat)) return;
    const ok = [];
    files.forEach(f => {
        if (f.size > MAX_FILE_BYTES) showToast(`${f.name} is larger than ${formatBytes(MAX_FILE_BYTES)}`);
        else ok.push(f);
    });
    if (!ok.length) return;

    if (!pv.open) { pv.items = []; pv.index = 0; $('mpCaption').value = ''; }
    pv.chatId = chat.id;
    ok.forEach(f => pv.items.push({ file: f, url: URL.createObjectURL(f), kind: fileKind(f) }));
    pv.index = Math.min(pv.index, pv.items.length - 1);
    pv.open = true;
    $('mediaPreview').classList.remove('hidden');
    renderPreview();
    $('mpCaption').focus();
}

function renderPreview() {
    const it = pv.items[pv.index];
    if (!it) { closePreview(); return; }
    $('mpTitle').textContent = it.file.name;
    const stage = $('mpStage');
    stage.innerHTML = '';
    if (it.kind === 'image') {
        const img = document.createElement('img');
        img.src = it.url; img.alt = '';
        stage.appendChild(img);
    } else if (it.kind === 'video') {
        const v = document.createElement('video');
        v.src = it.url; v.controls = true;
        stage.appendChild(v);
    } else {
        const ext = fileExt(it.file.name);
        stage.innerHTML = `<div class="mp-doc"><div class="doc-icon big" style="background:${docColor(ext)}">${escapeHtml(ext.slice(0, 4))}</div>` +
            `<div class="mp-doc-name">${escapeHtml(it.file.name)}</div><div class="mp-doc-size">${formatBytes(it.file.size)}</div><div class="mp-doc-note">No preview available</div></div>`;
    }

    const strip = $('mpStrip');
    strip.innerHTML = '';
    pv.items.forEach((x, i) => {
        const t = document.createElement('button');
        t.type = 'button';
        t.className = 'mp-thumb' + (i === pv.index ? ' active' : '');
        t.dataset.index = i;
        if (x.kind === 'image') t.innerHTML = `<img src="${x.url}" alt="">`;
        else if (x.kind === 'video') t.innerHTML = `<video src="${x.url}" muted></video><span class="mp-badge">▶</span>`;
        else t.innerHTML = `<span class="mp-badge doc">${escapeHtml(fileExt(x.file.name).slice(0, 4))}</span>`;
        strip.appendChild(t);
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'mp-thumb add';
    add.id = 'mpAdd';
    add.textContent = '+';
    add.setAttribute('aria-label', 'Add more files');
    strip.appendChild(add);
}

function closePreview() {
    pv.items.forEach(x => URL.revokeObjectURL(x.url));
    pv.items = [];
    pv.open = false;
    pv.busy = false;
    $('mediaPreview').classList.add('hidden');
    $('mpStage').innerHTML = '';
    $('mpStrip').innerHTML = '';
}

async function sendPreview() {
    if (pv.busy || !pv.items.length) return;
    pv.busy = true;
    const files = pv.items.map(x => x.file);
    const caption = $('mpCaption').value.trim();
    const chatId = pv.chatId;
    $('mpSend').disabled = true;
    try {
        const prepared = [];
        for (const f of files) prepared.push(await prepareItem(f));
        closePreview();
        await sendPrepared(chatId, prepared, caption);
    } catch (e) {
        console.error(e);
        showToast("Couldn't send those files");
        closePreview();
    } finally {
        $('mpSend').disabled = false;
        pv.busy = false;
    }
}

function handleFiles(files) {
    if (!files || !files.length) return;
    openPreview(Array.from(files));
}

// ---------- attach menu ----------
function openAttachMenu() {
    const chat = getActiveChat();
    if (!chat || !canSendTo(chat)) return;
    showPopover({
        anchor: $('attachBtn'),
        items: [
            { label: '📄 Document', action: () => $('fileInputDoc').click() },
            { label: '🖼️ Photos & videos', action: () => $('fileInputMedia').click() },
            { label: '📷 Camera', action: openCamera },
            { label: '👤 Contact', action: openContactModal },
            ...(NET.real ? [] : [{ label: '📊 Poll', action: openPollModal }])
        ]
    });
}

// ---------- camera ----------
let camStream = null;

async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { showToast('Camera is not available in this browser'); return; }
    try {
        camStream = await navigator.mediaDevices.getUserMedia({ video: true });
    } catch (e) { showToast('Camera access was blocked or no camera was found'); return; }
    $('camVideo').srcObject = camStream;
    $('camera').classList.remove('hidden');
}

function closeCamera() {
    if (camStream) camStream.getTracks().forEach(t => t.stop());
    camStream = null;
    $('camVideo').srcObject = null;
    $('camera').classList.add('hidden');
}

async function takePhoto() {
    const v = $('camVideo');
    if (!v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    canvas.getContext('2d').drawImage(v, 0, 0);
    const blob = await canvasBlob(canvas, 'image/jpeg', 0.9);
    closeCamera();
    openPreview([new File([blob], `photo-${Date.now()}.jpg`, { type: 'image/jpeg' })]);
}

// ---------- voice notes ----------
const rec = { active: false, recorder: null, stream: null, chunks: [], start: 0, peaks: [], timer: null, raf: 0, ctx: null, analyser: null, chatId: null, cancelled: false };
const voice = { audio: new Audio(), msgId: null, speed: 1 };

function updateSendButton() {
    const input = $('messageInput');
    const btn = $('sendBtn');
    if (!input || !btn) return;
    const mic = !input.value.trim() && !(composerMode && composerMode.type === 'edit');
    btn.classList.toggle('is-mic', mic);
    btn.setAttribute('aria-label', mic ? 'Record voice note' : 'Send');
    btn.innerHTML = mic
        ? '<svg viewBox="0 0 24 24" width="24" height="24" fill="white"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg>'
        : '<svg viewBox="0 0 24 24" width="24" height="24" fill="white"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>';
}

function onSendOrMic() {
    if ($('messageInput').value.trim() || (composerMode && composerMode.type === 'edit')) sendMessage();
    else startRecording();
}

async function startRecording() {
    const chat = getActiveChat();
    if (!chat || !canSendTo(chat) || rec.active) return;
    if (!navigator.mediaDevices || !window.MediaRecorder) { showToast('Voice notes are not supported in this browser'); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { showToast('Microphone access was blocked or no microphone was found'); return; }

    rec.active = true; rec.cancelled = false; rec.stream = stream; rec.chunks = []; rec.peaks = []; rec.chatId = chat.id;
    rec.recorder = new MediaRecorder(stream);
    rec.recorder.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    rec.recorder.onstop = onRecordingStopped;
    rec.start = Date.now();
    rec.recorder.start(250);

    // live waveform
    try {
        rec.ctx = new (window.AudioContext || window.webkitAudioContext)();
        const src = rec.ctx.createMediaStreamSource(stream);
        rec.analyser = rec.ctx.createAnalyser();
        rec.analyser.fftSize = 256;
        src.connect(rec.analyser);
    } catch (e) { rec.analyser = null; }

    $('inputArea').classList.add('hidden');
    $('recorder').classList.remove('hidden');
    const buf = rec.analyser ? new Uint8Array(rec.analyser.fftSize) : null;
    const bars = [];
    let lastPeak = 0;
    const draw = () => {
        if (!rec.active) return;
        let level = 0.15 + Math.random() * 0.1;
        if (buf) {
            rec.analyser.getByteTimeDomainData(buf);
            let max = 0;
            for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i] - 128));
            level = Math.min(1, max / 90 + 0.05);
        }
        const now = performance.now();
        if (now - lastPeak > 100) { lastPeak = now; rec.peaks.push(level); bars.push(level); if (bars.length > 60) bars.shift(); }
        const c = $('recWave'), g = c.getContext('2d');
        g.clearRect(0, 0, c.width, c.height);
        g.fillStyle = '#d32f2f';
        bars.forEach((b, i) => { const h = 4 + b * 28; g.fillRect(i * 5, (c.height - h) / 2, 3, h); });
        rec.raf = requestAnimationFrame(draw);
    };
    draw();
    $('recTime').textContent = '0:00';
    rec.timer = setInterval(() => { $('recTime').textContent = formatDuration((Date.now() - rec.start) / 1000); }, 250);
}

function teardownRecorder() {
    clearInterval(rec.timer);
    cancelAnimationFrame(rec.raf);
    if (rec.stream) rec.stream.getTracks().forEach(t => t.stop());
    if (rec.ctx) { try { rec.ctx.close(); } catch (e) { /* ignore */ } }
    rec.stream = null; rec.ctx = null; rec.analyser = null;
    rec.active = false;
    $('recorder').classList.add('hidden');
    renderComposerState();
}

function stopRecording(send) {
    if (!rec.active) return;
    rec.cancelled = !send;
    rec.duration = (Date.now() - rec.start) / 1000;
    if (rec.recorder && rec.recorder.state !== 'inactive') rec.recorder.stop();
    else onRecordingStopped();
    teardownRecorder();
}

async function onRecordingStopped() {
    if (rec.cancelled) return;
    const duration = rec.duration || 0;
    if (duration < 0.5 || !rec.chunks.length) { showToast('Voice note too short'); return; }
    const mime = (rec.recorder && rec.recorder.mimeType) || 'audio/webm';
    const blob = new Blob(rec.chunks, { type: mime });

    // squeeze the recorded levels down to a fixed number of bars
    const peaks = [];
    for (let i = 0; i < VOICE_BARS; i++) {
        const a = Math.floor(i * rec.peaks.length / VOICE_BARS), b = Math.max(a + 1, Math.floor((i + 1) * rec.peaks.length / VOICE_BARS));
        const slice = rec.peaks.slice(a, b);
        peaks.push(slice.length ? Math.max(...slice) : 0.15);
    }
    const item = { id: newId(), kind: 'audio', name: 'Voice note', mime, size: blob.size, duration, peaks, blob };
    await sendPrepared(rec.chatId, [item], '');
}

// Outgoing voice notes get a blue mic once the other person has read them
function markVoiceHeard(msgId) {
    document.querySelectorAll(`#messages [data-voice="${msgId}"] .voice-mic`).forEach(el => el.classList.add('played'));
}

function setVoiceUi(msgId) {
    const root = document.querySelector(`#messages [data-voice="${msgId}"]`);
    return root;
}

function updateVoiceProgress() {
    const root = voice.msgId && setVoiceUi(voice.msgId);
    if (!root) return;
    const a = voice.audio;
    const dur = voice.duration || a.duration || 1;
    const frac = Math.min(1, a.currentTime / dur);
    root.querySelectorAll('.voice-wave i').forEach((b, i, all) => b.classList.toggle('done', i / all.length < frac));
    root.querySelector('.voice-time').textContent = formatDuration(a.paused && a.currentTime === 0 ? dur : a.currentTime);
    const playBtn = root.querySelector('.voice-play');
    playBtn.textContent = a.paused ? '▶' : '❚❚';
}

async function toggleVoice(msgId, seekFrac) {
    const chat = getActiveChat();
    const msg = findMsg(chat, msgId);
    if (!msg || !msg.media) return;
    const m = msg.media[0];

    if (voice.msgId === msgId && seekFrac === undefined) {
        if (voice.audio.paused) await voice.audio.play(); else voice.audio.pause();
        updateVoiceProgress();
        return;
    }
    if (voice.msgId !== msgId) {
        stopVoice();
        const url = await blobUrl(m.id);
        if (!url) { showToast('This voice note is no longer available'); return; }
        voice.msgId = msgId;
        voice.duration = m.duration;
        voice.audio.src = url;
    }
    voice.audio.playbackRate = voice.speed;
    // webm files from MediaRecorder have no duration header, so seek using our stored length
    if (seekFrac !== undefined) { try { voice.audio.currentTime = seekFrac * m.duration; } catch (e) { /* ignore */ } }
    try { await voice.audio.play(); } catch (e) { return; }
    if (msg.sender === 'them' && !msg.played) { msg.played = true; saveData(); }
    updateVoiceProgress();
    document.querySelectorAll(`#messages [data-voice="${msgId}"] .voice-mic`).forEach(el => el.classList.add('played'));
}

function stopVoice() {
    voice.audio.pause();
    const old = voice.msgId;
    voice.msgId = null;
    if (old) {
        const root = setVoiceUi(old);
        if (root) {
            root.querySelectorAll('.voice-wave i').forEach(b => b.classList.remove('done'));
            const m = (findMsg(getActiveChat(), old) || {}).media;
            if (m) root.querySelector('.voice-time').textContent = formatDuration(m[0].duration);
            root.querySelector('.voice-play').textContent = '▶';
        }
    }
}

function cycleVoiceSpeed() {
    voice.speed = VOICE_SPEEDS[(VOICE_SPEEDS.indexOf(voice.speed) + 1) % VOICE_SPEEDS.length];
    voice.audio.playbackRate = voice.speed;
    document.querySelectorAll('.voice-speed').forEach(b => { b.textContent = voice.speed + '×'; });
}

// ---------- polls ----------
function openPollModal() {
    const chat = getActiveChat();
    if (!chat) return;
    const body = document.createElement('div');
    body.className = 'poll-form';
    body.innerHTML =
        '<label class="field-label">Question</label><input type="text" class="field" id="pollQ" maxlength="200" placeholder="Ask a question" autocomplete="off">' +
        '<label class="field-label">Options</label><div id="pollOpts"></div>' +
        '<button type="button" class="link-btn" id="pollAdd">+ Add option</button>' +
        '<label class="check-row"><input type="checkbox" id="pollMulti"><span>Allow multiple answers</span></label>';
    const optsBox = body.querySelector('#pollOpts');
    let sendBtn = null;
    const validate = () => {
        const q = body.querySelector('#pollQ').value.trim();
        const filled = [...optsBox.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
        const uniq = new Set(filled.map(x => x.toLowerCase()));
        if (sendBtn) sendBtn.disabled = !(q && filled.length >= 2 && uniq.size === filled.length);
    };
    const addOption = () => {
        if (optsBox.children.length >= MAX_POLL_OPTIONS) return;
        const inp = document.createElement('input');
        inp.type = 'text'; inp.className = 'field'; inp.maxLength = 100; inp.placeholder = 'Option ' + (optsBox.children.length + 1);
        inp.addEventListener('input', validate);
        optsBox.appendChild(inp);
        if (optsBox.children.length >= MAX_POLL_OPTIONS) body.querySelector('#pollAdd').classList.add('hidden');
    };
    addOption(); addOption();
    body.querySelector('#pollAdd').addEventListener('click', () => { addOption(); validate(); optsBox.lastChild.focus(); });
    body.querySelector('#pollQ').addEventListener('input', validate);

    openModal({
        title: 'Create poll',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            {
                label: 'Send', kind: 'primary', disabled: true, ref: (b) => { sendBtn = b; },
                onClick: () => {
                    const options = [...optsBox.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean)
                        .map(text => ({ id: newId(), text, voters: [] }));
                    sendPoll(chat.id, body.querySelector('#pollQ').value.trim(), options, body.querySelector('#pollMulti').checked);
                }
            }
        ]
    });
    body.querySelector('#pollQ').focus();
}

function sendPoll(chatId, question, options, multi) {
    const chat = getChat(chatId);
    if (!chat || !canSendTo(chat)) return;
    const msg = queueOutgoing(chat, { poll: { question, options, multi } });
    finishQueue(chat);
    dispatchMessage(chatId, msg.id, { reply: false });
    if (!chat.real) later(() => contactVotes(chatId, msg.id), rand(3000, 6000));
}

// The fake contact answers your poll
function contactVotes(chatId, msgId) {
    const chat = getChat(chatId);
    const msg = findMsg(chat, msgId);
    if (!msg || !msg.poll || !canSendTo(chat)) return;
    if (msg.poll.options.some(o => o.voters.some(v => v !== 'me'))) return;
    const pick = () => msg.poll.options[Math.floor(Math.random() * msg.poll.options.length)];
    if (isGroup(chat)) currentMembers(chat).slice(0, 3).forEach(mm => pick().voters.push(mm.id)); // members vote
    else pick().voters.push('them');
    saveData();
    if (chatId === activeChatId) renderMessages('keep');
}

function votePoll(msgId, optId) {
    const chat = getActiveChat();
    const msg = findMsg(chat, msgId);
    if (!msg || !msg.poll || msg.deleted) return;
    const opt = msg.poll.options.find(o => o.id === optId);
    if (!opt) return;
    const had = opt.voters.includes('me');
    if (!msg.poll.multi) msg.poll.options.forEach(o => { o.voters = o.voters.filter(v => v !== 'me'); });
    if (had) opt.voters = opt.voters.filter(v => v !== 'me');
    else if (!opt.voters.includes('me')) opt.voters.push('me');
    saveData();
    renderMessages('keep');
    if (chat.real) netSendCtl(chat, { op: 'vote', target: msgId, opts: msg.poll.options.filter(o => o.voters.includes('me')).map(o => o.id) });
}

// ---------- contact cards ----------
function fakePhone(name) {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const d = String(h).padStart(8, '0').slice(-8);
    return `+254 7${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5)}`;
}

function openContactModal() {
    const chat = getActiveChat();
    if (!chat) return;
    const names = [...new Set(chats.filter(c => !isGroup(c)).map(c => c.name))].filter(n => n !== chat.name);
    let chosen = names[0];
    const body = document.createElement('div');
    names.forEach((n, i) => {
        const label = document.createElement('label');
        label.className = 'radio-row';
        label.innerHTML = `<input type="radio" name="contactPick" ${i === 0 ? 'checked' : ''}><span>${escapeHtml(n)}</span>`;
        label.querySelector('input').addEventListener('change', () => { chosen = n; });
        body.appendChild(label);
    });
    if (!names.length) { showToast('No contacts to share'); return; }
    openModal({
        title: 'Share a contact',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            {
                label: 'Send', kind: 'primary', onClick: () => {
                    const shared = chats.find(x => !isGroup(x) && x.name === chosen);
                    const msg = queueOutgoing(chat, { contact: { name: chosen, phone: (NET.real && shared && shared.phone) || fakePhone(chosen) } });
                    finishQueue(chat);
                    dispatchMessage(chat.id, msg.id, { reply: true });
                }
            }
        ]
    });
}

// ---------- full-screen viewer ----------
const viewer = { items: [], index: 0, open: false, zoom: 1 };

function collectViewerItems() {
    const chat = getActiveChat();
    const list = [];
    if (!chat) return list;
    chat.messages.forEach(msg => {
        if (msg.deleted || !msg.media) return;
        msg.media.filter(isVisual).forEach((m, i) => list.push({ msgId: msg.id, idx: i, media: m, msg }));
    });
    return list;
}

function openViewer(msgId, idx) {
    viewer.items = collectViewerItems();
    const i = viewer.items.findIndex(x => x.msgId === msgId && x.idx === idx);
    if (i < 0) return;
    viewer.index = i;
    viewer.open = true;
    $('viewer').classList.remove('hidden');
    showViewerItem();
}

async function showViewerItem() {
    const it = viewer.items[viewer.index];
    if (!it) { closeViewer(); return; }
    viewer.zoom = 1;
    const chat = getActiveChat();
    const msg = findMsg(chat, it.msgId) || it.msg;
    $('viewerWho').textContent = msg.sender === 'me' ? 'You' : chat.name;
    $('viewerWhen').textContent = `${formatDayLabel(msg.timestamp)} at ${formatTime(msg.timestamp)}`;
    $('viewerCaption').textContent = msg.text || '';
    $('vStar').textContent = msg.starred ? '🌟' : '⭐';
    $('vPrev').classList.toggle('invisible', viewer.index === 0);
    $('vNext').classList.toggle('invisible', viewer.index === viewer.items.length - 1);

    const stage = $('viewerStage');
    stage.innerHTML = '';
    const token = ++viewer.token || (viewer.token = 1);
    const m = it.media;
    const url = await blobUrl(m.id);
    if (viewer.token !== token || !viewer.open) return; // user moved on while the file loaded
    if (!url) {
        stage.innerHTML = `<div class="viewer-missing">${m.thumb ? `<img src="${m.thumb}" alt="" class="blur">` : ''}<p>This file is no longer available on this device.</p></div>`;
        return;
    }
    if (m.kind === 'video') {
        const v = document.createElement('video');
        v.src = url; v.controls = true; v.autoplay = true;
        stage.appendChild(v);
    } else {
        const img = document.createElement('img');
        img.src = url; img.alt = ''; img.draggable = false;
        stage.appendChild(img);
    }
}

function viewerStep(dir) {
    const n = viewer.index + dir;
    if (n < 0 || n >= viewer.items.length) return;
    viewer.index = n;
    showViewerItem();
}

function closeViewer() {
    viewer.open = false;
    viewer.token = (viewer.token || 0) + 1;
    $('viewer').classList.add('hidden');
    $('viewerStage').innerHTML = '';
}

function setViewerZoom(z, ox, oy) {
    const img = $('viewerStage').querySelector('img');
    if (!img) return;
    viewer.zoom = Math.max(1, Math.min(4, z));
    img.style.transformOrigin = `${ox}% ${oy}%`;
    img.style.transform = `scale(${viewer.zoom})`;
    img.classList.toggle('zoomed', viewer.zoom > 1);
}

async function downloadMedia(m) {
    const url = await blobUrl(m.id);
    if (!url) { showToast('This file is no longer available on this device'); return; }
    const a = document.createElement('a');
    a.href = url;
    a.download = m.name || 'file';
    document.body.appendChild(a);
    a.click();
    a.remove();
}

// ---------- drag and drop ----------
function hasFiles(e) { return e.dataTransfer && [...e.dataTransfer.types].includes('Files'); }

// ---------- wiring ----------
function mediaReset() {
    if (rec.active) { rec.cancelled = true; stopRecording(false); }
    if (pv.open) closePreview();
    if (viewer.open) closeViewer();
    if (camStream) closeCamera();
    stopVoice();
    $('dropOverlay').classList.add('hidden');
}

// Escape closes media overlays first. Returns true if it handled the key.
function mediaEscape() {
    if (!$('camera').classList.contains('hidden')) { closeCamera(); return true; }
    if (pv.open) { closePreview(); return true; }
    if (viewer.open) { closeViewer(); return true; }
    if (rec.active) { stopRecording(false); return true; }
    return false;
}

function setupMedia() {
    updateSendButton();
    purgeUnusedBlobs();

    $('attachBtn').addEventListener('click', openAttachMenu);
    $('fileInputDoc').addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });
    $('fileInputMedia').addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });

    // preview
    $('mpClose').addEventListener('click', closePreview);
    $('mpSend').addEventListener('click', sendPreview);
    $('mpCaption').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendPreview(); } });
    $('mpRemove').addEventListener('click', () => {
        const [gone] = pv.items.splice(pv.index, 1);
        if (gone) URL.revokeObjectURL(gone.url);
        pv.index = Math.max(0, Math.min(pv.index, pv.items.length - 1));
        renderPreview();
    });
    $('mpStrip').addEventListener('click', (e) => {
        if (e.target.closest('#mpAdd')) {
            (pv.items.every(x => x.kind !== 'doc') ? $('fileInputMedia') : $('fileInputDoc')).click();
            return;
        }
        const t = e.target.closest('.mp-thumb');
        if (t) { pv.index = Number(t.dataset.index); renderPreview(); }
    });

    // camera
    $('camClose').addEventListener('click', closeCamera);
    $('camShot').addEventListener('click', takePhoto);

    // recorder
    $('recCancel').addEventListener('click', () => stopRecording(false));
    $('recSend').addEventListener('click', () => stopRecording(true));

    // voice playback
    voice.audio.addEventListener('timeupdate', updateVoiceProgress);
    voice.audio.addEventListener('ended', () => {
        const id = voice.msgId;
        voice.audio.currentTime = 0;
        updateVoiceProgress();
        voice.msgId = null;
        if (id) {
            const root = setVoiceUi(id);
            if (root) {
                root.querySelectorAll('.voice-wave i').forEach(b => b.classList.remove('done'));
                const msg = findMsg(getActiveChat(), id);
                if (msg) root.querySelector('.voice-time').textContent = formatDuration(msg.media[0].duration);
                root.querySelector('.voice-play').textContent = '▶';
            }
        }
    });

    // clicks inside message bubbles
    $('messages').addEventListener('click', (e) => {
        if (selectMode) return;
        const bubble = e.target.closest('.message-bubble');
        if (!bubble) return;
        const id = bubble.dataset.msgId;

        if (e.target.closest('.upload-cancel')) { cancelUpload(id); return; }
        if (e.target.closest('.bubble-chevron') || e.target.closest('.reactions') || e.target.closest('.quote')) return;

        const cell = e.target.closest('.album-cell');
        if (cell) {
            const msg = findMsg(getActiveChat(), id);
            if (msg && msg.upload === undefined) openViewer(id, Number(cell.dataset.mediaIndex));
            return;
        }
        const doc = e.target.closest('.doc-card');
        if (doc) {
            const msg = findMsg(getActiveChat(), id);
            if (msg && msg.upload === undefined) downloadMedia(msg.media[0]);
            return;
        }
        const v = e.target.closest('.voice');
        if (v) {
            if (e.target.closest('.voice-speed')) { cycleVoiceSpeed(); return; }
            const wave = e.target.closest('.voice-wave');
            if (wave) {
                const r = wave.getBoundingClientRect();
                toggleVoice(id, Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
                return;
            }
            if (e.target.closest('.voice-play')) toggleVoice(id);
            return;
        }
        const opt = e.target.closest('.poll-opt');
        if (opt) { votePoll(id, opt.dataset.opt); return; }
        const cm = e.target.closest('.contact-msg');
        if (cm) {
            const target = chats.find(c => c.name === cm.dataset.contact);
            if (target) { target.hidden = false; openChat(target.id); }
        }
    });

    // viewer
    $('vClose').addEventListener('click', closeViewer);
    $('vPrev').addEventListener('click', () => viewerStep(-1));
    $('vNext').addEventListener('click', () => viewerStep(1));
    $('viewer').addEventListener('click', (e) => { if (e.target === $('viewer') || e.target === $('viewerStage')) closeViewer(); });
    $('viewerStage').addEventListener('click', (e) => {
        const img = e.target.closest('img');
        if (!img) return;
        const r = img.getBoundingClientRect();
        const ox = (e.clientX - r.left) / r.width * 100, oy = (e.clientY - r.top) / r.height * 100;
        setViewerZoom(viewer.zoom > 1 ? 1 : 2.5, ox, oy);
    });
    $('viewerStage').addEventListener('wheel', (e) => {
        const img = e.target.closest('img');
        if (!img) return;
        e.preventDefault();
        const r = img.getBoundingClientRect();
        setViewerZoom(viewer.zoom + (e.deltaY < 0 ? 0.3 : -0.3), (e.clientX - r.left) / r.width * 100, (e.clientY - r.top) / r.height * 100);
    }, { passive: false });
    $('vDownload').addEventListener('click', () => { const it = viewer.items[viewer.index]; if (it) downloadMedia(it.media); });
    $('vStar').addEventListener('click', () => { const it = viewer.items[viewer.index]; if (it) { toggleStar([it.msgId]); showViewerItem(); } });
    $('vReply').addEventListener('click', () => { const it = viewer.items[viewer.index]; if (it) { closeViewer(); startReply(it.msgId); } });
    $('vForward').addEventListener('click', () => { const it = viewer.items[viewer.index]; if (it) openForwardModal([it.msgId]); });
    document.addEventListener('keydown', (e) => {
        if (!viewer.open || isModalOpen()) return;
        if (e.key === 'ArrowLeft') viewerStep(-1);
        if (e.key === 'ArrowRight') viewerStep(1);
    });

    // drag and drop
    let dragDepth = 0;
    document.addEventListener('dragenter', (e) => {
        if (!hasFiles(e) || !activeChatId) return;
        dragDepth++;
        $('dropOverlay').classList.remove('hidden');
    });
    document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    document.addEventListener('dragleave', (e) => {
        if (!hasFiles(e)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (!dragDepth) $('dropOverlay').classList.add('hidden');
    });
    document.addEventListener('drop', (e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth = 0;
        $('dropOverlay').classList.add('hidden');
        if (activeChatId && isActiveTab) handleFiles(e.dataTransfer.files);
    });

    // paste an image or file into the message box
    $('messageInput').addEventListener('paste', (e) => {
        const files = e.clipboardData && e.clipboardData.files;
        if (files && files.length) { e.preventDefault(); handleFiles(files); }
    });
}