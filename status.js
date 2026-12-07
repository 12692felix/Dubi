// =============================================
// DUBI WEB - STATUS (Phase 8)
// 24-hour updates: list with segmented rings, text / photo / video posts,
// full-screen viewer (auto-advance, tap to skip, hold to pause), replies and
// reactions, view counts for your own posts, mute, privacy, expiry.
// Loaded after groups.js; uses app.js / media.js / panels.js globals at call time.
//
// Stored under its own key:  { posts:[{ id, owner:'me'|contactId, kind:'text'|'image'|'video',
//   text, bg, font, mediaId, thumb, w, h, duration, caption, timestamp, seen, viewedBy:[{id,ts}] }],
//   muted:[ids], privacy:{mode:'all'|'except'|'only', list:[ids]}, seeded }
// =============================================

const STATUS_KEY = 'dubi_status' + NET_SUFFIX;
const STATUS_TTL_MS = 24 * 3600 * 1000;
const STATUS_MAX_VIDEO_SECONDS = 60;      // WhatsApp trims to 30 s; verify before copying the number
const STATUS_MAX_TEXT = 700;
let STATUS_TIME_SCALE = 1;                // tests shrink this so "24 hours" takes seconds
let STATUS_PHOTO_MS = 5000;               // how long a photo / text update stays up
let STATUS_POST_CHANCE = 0.15;            // chance a contact posts something new, checked every 45 s
const STATUS_BGS = ['#d32f2f', '#1565c0', '#2e7d32', '#6a1b9a', '#ef6c00', '#00838f', '#ad1457', '#37474f'];
const STATUS_FONTS = ['Inter, sans-serif', 'Georgia, serif', '"Courier New", monospace', '"Comic Sans MS", cursive, sans-serif'];
const STATUS_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const STATUS_LINES = [
    'Good morning ☀️', 'Coffee first ☕', 'Shipping day 🚀', 'Golden hour 🌇', 'Weekend mode on 🎉',
    'Pull request merged ✅', 'Lunch break 🍜', 'Long day, good day 💪', 'Rain again 🌧️', 'New week, new goals 🎯'
];

const status = Object.assign({ posts: [], muted: [], privacy: { mode: 'all', list: [] }, seeded: false },
    (() => { try { return JSON.parse(localStorage.getItem(STATUS_KEY)) || {}; } catch (e) { return {}; } })());

function saveStatus() {
    if (!isActiveTab) return;
    try { localStorage.setItem(STATUS_KEY, JSON.stringify(status)); } catch (e) { console.warn('status not saved', e); }
}

// ---------- model helpers ----------
const postExpiry = (p) => p.timestamp + STATUS_TTL_MS * STATUS_TIME_SCALE;
function statusContact(id) { const c = getChat(id); return c && c.type !== 'group' && !c.blocked ? c : null; }
function ownerName(id) { return id === 'me' ? 'My status' : (getChat(id) ? getChat(id).name : 'Unknown'); }
function postsOf(owner) { return status.posts.filter(p => p.owner === owner).sort((a, b) => a.timestamp - b.timestamp); }
function isStatusMuted(id) { return status.muted.includes(id); }
function statusMediaIds() { return status.posts.filter(p => p.mediaId).map(p => p.mediaId); }

function ownerGroups() {
    const map = new Map();
    status.posts.forEach(p => {
        if (p.owner === 'me' || !statusContact(p.owner)) return;
        if (!map.has(p.owner)) map.set(p.owner, []);
        map.get(p.owner).push(p);
    });
    const out = [];
    map.forEach((posts, id) => {
        posts.sort((a, b) => a.timestamp - b.timestamp);
        out.push({ id, posts, unseen: posts.some(p => !p.seen), latest: posts[posts.length - 1].timestamp, muted: isStatusMuted(id) });
    });
    return out;
}

function statusSections() {
    const groups = ownerGroups();
    const byLatest = (a, b) => b.latest - a.latest;
    return {
        recent: groups.filter(g => !g.muted && g.unseen).sort(byLatest),
        viewed: groups.filter(g => !g.muted && !g.unseen).sort(byLatest),
        muted: groups.filter(g => g.muted).sort(byLatest)
    };
}

function statusTime(ts) {
    const mins = Math.floor((Date.now() - ts) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + ' minute' + (mins === 1 ? '' : 's') + ' ago';
    return formatDayLabel(ts) + ', ' + formatTime(ts);
}

// Removes updates older than 24 hours
function purgeStatus() {
    const now = Date.now();
    const before = status.posts.length;
    status.posts = status.posts.filter(p => postExpiry(p) > now);
    if (status.posts.length === before) return false;
    saveStatus();
    return true;
}

function unseenCount() { return ownerGroups().filter(g => !g.muted && g.unseen).length; }

function updateStatusDot() {
    const tab = $('tab-status');
    let dot = tab.querySelector('.tab-dot');
    if (!dot) { dot = document.createElement('span'); dot.className = 'tab-dot'; tab.appendChild(dot); }
    dot.classList.toggle('hidden', unseenCount() === 0);
}

// ---------- the list ----------
function ringSvg(posts, isMine) {
    const n = posts.length;
    const R = 25, C = 2 * Math.PI * R;
    const gap = n > 1 ? 4 : 0;
    const seg = C / n;
    let paths = '';
    posts.forEach((p, i) => {
        const seen = isMine ? false : !!p.seen;
        const color = seen ? '#b0bec5' : 'var(--primary-red)';
        paths += `<circle cx="30" cy="30" r="${R}" fill="none" stroke="${color}" stroke-width="3" stroke-linecap="butt" ` +
            `stroke-dasharray="${Math.max(1, seg - gap).toFixed(2)} ${(C - Math.max(1, seg - gap)).toFixed(2)}" stroke-dashoffset="${(-i * seg).toFixed(2)}" class="ring-seg ${seen ? 'seen' : 'unseen'}"/>`;
    });
    return `<svg class="status-ring-svg" viewBox="0 0 60 60" width="56" height="56">${paths}</svg>`;
}

function statusAvatarHtml(id, posts) {
    const mine = id === 'me';
    const letter = escapeHtml((mine ? profile.name : ownerName(id)).charAt(0).toUpperCase());
    const style = mine && profile.photo ? ` style="background-image:url(${profile.photo})"` : '';
    const inner = `<div class="avatar status-avatar"${style}>${mine && profile.photo ? '' : letter}</div>`;
    return `<div class="ring-wrap">${posts.length ? ringSvg(posts, mine) : ''}${inner}${mine && !posts.length ? '<span class="plus-badge">+</span>' : ''}</div>`;
}

function statusRowHtml(g) {
    return `<div class="status-row" data-owner="${escapeHtml(g.id)}">${statusAvatarHtml(g.id, g.posts)}` +
        `<div class="status-text"><h3>${escapeHtml(ownerName(g.id))}</h3><p>${statusTime(g.latest)}</p></div>` +
        `<button class="chat-row-chevron" type="button" aria-label="Status options">${CHEVRON_SVG}</button></div>`;
}

function renderStatusList() {
    const list = $('statusList');
    if (!list) return;
    const mine = postsOf('me');
    const s = statusSections();
    let html = `<div class="status-toolbar"><span>Status</span><span class="status-tools">` +
        `<button class="icon-btn" id="statusAddBtn" type="button" title="Add status" aria-label="Add status">＋</button>` +
        `<button class="icon-btn" id="statusMenuBtn" type="button" title="Status privacy" aria-label="Status menu">⋮</button></span></div>`;

    const lastMine = mine.length ? mine[mine.length - 1].timestamp : 0;
    html += `<div class="status-row me" data-owner="me">${statusAvatarHtml('me', mine)}` +
        `<div class="status-text"><h3>My status</h3><p>${mine.length ? `${mine.length} update${mine.length === 1 ? '' : 's'} · ${statusTime(lastMine)}` : 'Click to add status update'}</p></div></div>`;

    if (s.recent.length) html += '<div class="list-section">Recent updates</div>' + s.recent.map(statusRowHtml).join('');
    if (s.viewed.length) html += '<div class="list-section">Viewed updates</div>' + s.viewed.map(statusRowHtml).join('');
    if (s.muted.length) {
        html += `<div class="list-section muted-toggle" id="mutedToggle">Muted updates (${s.muted.length}) ${statusUi.mutedOpen ? '▾' : '▸'}</div>`;
        if (statusUi.mutedOpen) html += s.muted.map(statusRowHtml).join('');
    }
    if (!s.recent.length && !s.viewed.length && !s.muted.length) {
        html += '<div class="no-results">No status updates from your contacts yet.</div>';
    }
    list.innerHTML = html;
    updateStatusDot();
}

const statusUi = { mutedOpen: false };

// ---------- adding posts ----------
function addPost(fields) {
    const p = Object.assign({ id: newId(), owner: 'me', timestamp: Date.now(), seen: true, viewedBy: [] }, fields);
    status.posts.push(p);
    saveStatus();
    if (p.owner === 'me') scheduleViews(p);
    return p;
}

// Contacts who are allowed to see your status (privacy setting)
function allowedViewers() {
    const all = chats.filter(c => c.type !== 'group' && !c.blocked && !c.groupOnly);
    const { mode, list } = status.privacy;
    if (mode === 'except') return all.filter(c => !list.includes(c.id));
    if (mode === 'only') return all.filter(c => list.includes(c.id));
    return all;
}

function scheduleViews(post) {
    if (NET.real) return;                       // real views come from real people
    allowedViewers().forEach(c => {
        if (Math.random() < 0.7) later(() => addView(post.id, c.id), rand(3000, 15000));
    });
}

function addView(postId, contactId) {
    const p = status.posts.find(x => x.id === postId);
    if (!p || p.viewedBy.some(v => v.id === contactId)) return;
    p.viewedBy.push({ id: contactId, ts: Date.now() });
    saveStatus();
    if (sv.open && sv.posts[sv.pi] && sv.posts[sv.pi].id === postId) renderViewerFooter();
    if ($('tab-status').classList.contains('active')) renderStatusList();
}

// Simulated contact posting
function contactPosts() {
    const people = chats.filter(c => c.type !== 'group' && !c.blocked);
    if (!people.length) return;
    const c = people[Math.floor(Math.random() * people.length)];
    addPost({
        owner: c.id, kind: 'text', seen: false,
        text: STATUS_LINES[Math.floor(Math.random() * STATUS_LINES.length)],
        bg: STATUS_BGS[Math.floor(Math.random() * STATUS_BGS.length)], font: 0, viewedBy: []
    });
    if ($('tab-status').classList.contains('active')) renderStatusList(); else updateStatusDot();
}

function seedStatus() {
    if (NET.real) return;
    if (status.seeded) return;
    const now = Date.now();
    const mk = (owner, text, bg, minsAgo, seen) => status.posts.push({
        id: newId(), owner, kind: 'text', text, bg, font: 0, timestamp: now - minsAgo * 60000, seen, viewedBy: []
    });
    if (getChat('daniel')) { mk('daniel', 'Shipping day 🚀', STATUS_BGS[1], 300, false); mk('daniel', 'Coffee first ☕', STATUS_BGS[4], 45, false); }
    if (getChat('felix')) mk('felix', 'Pull request merged ✅', STATUS_BGS[2], 120, false);
    if (getChat('amina')) mk('amina', 'Golden hour 🌇', STATUS_BGS[6], 540, true);
    status.seeded = true;
    saveStatus();
}

// ---------- add menu + text composer ----------
const sc = { bg: 0, font: 0, mode: null, items: [] };

function openAddStatusMenu(anchor) {
    showPopover({
        anchor, alignRight: true,
        items: [
            { label: '🖼️ Photos & videos', action: () => $('fileInputStatus').click() },
            { label: '✏️ Text', action: openTextStatus }
        ]
    });
}

function openTextStatus() {
    sc.mode = 'text'; sc.bg = Math.floor(Math.random() * STATUS_BGS.length); sc.font = 0;
    $('scText').value = '';
    $('scCaptionWrap').classList.add('hidden');
    $('scText').classList.remove('hidden');
    $('scMedia').classList.add('hidden');
    $('scFont').classList.remove('hidden');
    $('statusCreate').classList.remove('hidden');
    applyTextStyle();
    $('scText').focus();
    updateCreateSend();
}

function applyTextStyle() {
    const box = $('statusCreate');
    box.style.background = sc.mode === 'text' ? STATUS_BGS[sc.bg] : '#101010';
    $('scText').style.fontFamily = STATUS_FONTS[sc.font];
}

function updateCreateSend() {
    $('scSend').disabled = sc.mode === 'text' ? !$('scText').value.trim() : !sc.items.length;
}

function closeCreate() {
    $('statusCreate').classList.add('hidden');
    sc.items.forEach(i => i.url && URL.revokeObjectURL(i.url));
    sc.items = []; sc.mode = null;
    $('scMedia').innerHTML = '';
}

async function openMediaStatus(files) {
    const ok = [];
    for (const f of files) {
        if (f.size > MAX_FILE_BYTES) { showToast(`${f.name} is larger than ${formatBytes(MAX_FILE_BYTES)}`); continue; }
        if (!/^(image|video)\//.test(f.type)) { showToast(`${f.name}: only photos and videos can be posted`); continue; }
        ok.push({ file: f, url: URL.createObjectURL(f), kind: f.type.startsWith('video/') ? 'video' : 'image' });
    }
    if (!ok.length) return;
    sc.mode = 'media'; sc.items = ok; sc.index = 0;
    $('scCaption').value = '';
    $('scCaptionWrap').classList.remove('hidden');
    $('scText').classList.add('hidden');
    $('scFont').classList.add('hidden');
    $('scMedia').classList.remove('hidden');
    $('statusCreate').classList.remove('hidden');
    renderCreateMedia();
    applyTextStyle();
    updateCreateSend();
    $('scCaption').focus();
}

function renderCreateMedia() {
    const it = sc.items[sc.index];
    const box = $('scMedia');
    box.innerHTML = '';
    if (!it) return;
    const el2 = document.createElement(it.kind === 'video' ? 'video' : 'img');
    el2.src = it.url;
    if (it.kind === 'video') { el2.controls = true; el2.muted = true; }
    box.appendChild(el2);
    if (sc.items.length > 1) {
        const note = document.createElement('div');
        note.className = 'sc-count';
        note.textContent = `${sc.index + 1} / ${sc.items.length}`;
        box.appendChild(note);
    }
}

async function submitStatus() {
    if ($('scSend').disabled) return;
    $('scSend').disabled = true;
    if (sc.mode === 'text') {
        const text = $('scText').value.trim().slice(0, STATUS_MAX_TEXT);
        if (!text) return;
        const tp = addPost({ kind: 'text', text, bg: STATUS_BGS[sc.bg], font: sc.font });
        if (NET.real) rsPublish(tp);
    } else {
        const caption = $('scCaption').value.trim();
        let posted = 0;
        for (const it of sc.items) {
            try {
                const prepared = await prepareItem(it.file);
                if (prepared.kind === 'video' && prepared.duration > STATUS_MAX_VIDEO_SECONDS) {
                    showToast(`${it.file.name} is longer than ${STATUS_MAX_VIDEO_SECONDS} seconds`);
                    continue;
                }
                if (prepared.kind !== 'image' && prepared.kind !== 'video') { showToast(`${it.file.name} can't be posted`); continue; }
                await putBlob(prepared.id, prepared.blob);
                const mp = addPost({ kind: prepared.kind, mediaId: prepared.id, thumb: prepared.thumb, w: prepared.w, h: prepared.h, duration: prepared.duration || 0, caption });
                if (NET.real) rsPublish(mp, prepared.blob);
                posted++;
            } catch (e) { console.error(e); showToast(`Couldn't post ${it.file.name}`); }
        }
        if (!posted) { closeCreate(); return; }
    }
    closeCreate();
    renderStatusList();
    showToast('Status posted');
}

// ---------- viewer ----------
const sv = { open: false, queue: [], qi: 0, posts: [], pi: 0, paused: false, elapsed: 0, dur: 5000, timer: 0, hold: 0, held: false, token: 0, muted: false };

function openStatusViewer(ownerId, queueIds) {
    const posts = postsOf(ownerId);
    if (!posts.length) return;
    sv.queue = queueIds && queueIds.length ? queueIds : [ownerId];
    sv.qi = Math.max(0, sv.queue.indexOf(ownerId));
    sv.open = true;
    $('statusViewer').classList.remove('hidden');
    loadOwner(sv.queue[sv.qi], true);
}

function loadOwner(ownerId, startAtUnseen) {
    sv.posts = postsOf(ownerId);
    if (!sv.posts.length) { nextOwner(); return; }
    sv.pi = 0;
    if (startAtUnseen && ownerId !== 'me') {
        const i = sv.posts.findIndex(p => !p.seen);
        sv.pi = i >= 0 ? i : 0;
    }
    showPost();
}

function currentPost() { return sv.posts[sv.pi]; }

function showPost() {
    const p = currentPost();
    if (!p) { closeStatusViewer(); return; }
    clearInterval(sv.timer);
    sv.elapsed = 0; sv.paused = false; sv.held = false;
    const owner = p.owner;
    const token = ++sv.token;

    // header
    $('svName').textContent = ownerName(owner) === 'My status' ? 'My status' : ownerName(owner);
    $('svTime').textContent = statusTime(p.timestamp);
    $('svAvatar').textContent = (owner === 'me' ? profile.name : ownerName(owner)).charAt(0).toUpperCase();
    $('svAvatar').style.backgroundImage = owner === 'me' && profile.photo ? `url(${profile.photo})` : '';
    if (owner === 'me' && profile.photo) $('svAvatar').textContent = '';
    $('svPause').textContent = '❚❚';

    // progress segments
    $('svBars').innerHTML = sv.posts.map((_, i) => `<div class="sv-bar"><i style="width:${i < sv.pi ? 100 : 0}%"></i></div>`).join('');

    // content
    const stage = $('svStage');
    stage.innerHTML = '';
    stage.style.background = p.kind === 'text' ? p.bg : '#000';
    $('svCaption').textContent = p.caption || '';
    $('svMute').classList.toggle('hidden', p.kind !== 'video');
    $('svMute').textContent = sv.muted ? '🔇' : '🔊';

    sv.dur = STATUS_PHOTO_MS;
    sv.video = null;
    if (p.kind === 'text') {
        const t = document.createElement('div');
        t.className = 'sv-text';
        t.style.fontFamily = STATUS_FONTS[p.font || 0];
        t.textContent = p.text;
        stage.appendChild(t);
    } else {
        const show = async () => {
            const url = await blobUrl(p.mediaId);
            if (sv.token !== token || !sv.open) return;
            if (!url) { stage.innerHTML = '<div class="sv-text">This update is no longer available.</div>'; return; }
            if (p.kind === 'video') {
                const v = document.createElement('video');
                v.src = url; v.autoplay = true; v.playsInline = true; v.muted = sv.muted;
                v.addEventListener('ended', () => { if (sv.token === token) nextPost(); });
                stage.appendChild(v);
                sv.video = v;
                sv.dur = Math.max(1000, (p.duration || 5) * 1000);
                v.play().catch(() => {});
            } else {
                const img = document.createElement('img');
                img.src = url; img.alt = '';
                stage.appendChild(img);
            }
        };
        if (p.thumb && p.kind === 'image') { const pre = document.createElement('img'); pre.src = p.thumb; pre.className = 'sv-pre'; stage.appendChild(pre); }
        show().then(() => { const pre = stage.querySelector('.sv-pre'); if (pre && stage.querySelectorAll('img').length > 1) pre.remove(); });
    }

    // seen + footer
    if (owner !== 'me' && !p.seen) { p.seen = true; saveStatus(); renderStatusList(); }
    if (owner !== 'me' && NET.real) rsSendView(p);
    renderViewerFooter();
    sv.timer = setInterval(tickViewer, 50);
}

function tickViewer() {
    if (!sv.open || sv.paused) return;
    let frac;
    if (sv.video) {
        const d = sv.video.duration;
        frac = d && isFinite(d) ? sv.video.currentTime / d : 0;
    } else {
        sv.elapsed += 50;
        frac = sv.elapsed / sv.dur;
    }
    const bar = $('svBars').children[sv.pi];
    if (bar) bar.firstChild.style.width = Math.min(100, frac * 100) + '%';
    if (!sv.video && frac >= 1) nextPost();
}

function nextPost() {
    if (sv.pi < sv.posts.length - 1) { sv.pi++; showPost(); }
    else nextOwner();
}

function prevPost() {
    if (sv.pi > 0) { sv.pi--; showPost(); }
    else if (sv.qi > 0) { sv.qi--; sv.posts = postsOf(sv.queue[sv.qi]); sv.pi = Math.max(0, sv.posts.length - 1); showPost(); }
    else showPost(); // first update: restart it
}

function nextOwner() {
    // skip owners that no longer have anything
    while (sv.qi < sv.queue.length - 1) {
        sv.qi++;
        if (postsOf(sv.queue[sv.qi]).length) { loadOwner(sv.queue[sv.qi], true); return; }
    }
    closeStatusViewer();
}

function setPaused(on) {
    sv.paused = on;
    if (sv.video) { if (on) sv.video.pause(); else sv.video.play().catch(() => {}); }
    $('svPause').textContent = on ? '▶' : '❚❚';
}

function closeStatusViewer() {
    clearInterval(sv.timer);
    sv.open = false; sv.token++; sv.video = null;
    $('statusViewer').classList.add('hidden');
    $('svStage').innerHTML = '';
    renderStatusList();
}

function renderViewerFooter() {
    const p = currentPost();
    if (!p) return;
    const mine = p.owner === 'me';
    $('svReply').classList.toggle('hidden', mine);
    $('svMine').classList.toggle('hidden', !mine);
    $('svMenuBtn').classList.toggle('hidden', !mine);
    if (mine) {
        const n = p.viewedBy.length;
        $('svViews').textContent = `👁 ${n} view${n === 1 ? '' : 's'}`;
    }
}

function openViewersList() {
    const p = currentPost();
    if (!p || p.owner !== 'me') return;
    setPaused(true);
    const body = document.createElement('div');
    body.className = 'viewers-list';
    if (!p.viewedBy.length) body.innerHTML = '<div class="drawer-hint">No views yet</div>';
    else p.viewedBy.slice().sort((a, b) => b.ts - a.ts).forEach(v => {
        const r = document.createElement('div');
        r.className = 'sp-row';
        r.innerHTML = `<div class="avatar small">${escapeHtml(ownerName(v.id).charAt(0).toUpperCase())}</div><div class="sp-text"><div class="sp-title">${escapeHtml(ownerName(v.id))}</div><div class="sp-sub">${statusTime(v.ts)}</div></div>`;
        body.appendChild(r);
    });
    openModal({ title: `Viewed by ${p.viewedBy.length}`, body, buttons: [{ label: 'Close', kind: 'primary', onClick: () => setPaused(false) }] });
}

function confirmDeletePost() {
    const p = currentPost();
    if (!p || p.owner !== 'me') return;
    setPaused(true);
    const body = document.createElement('p');
    body.className = 'modal-text';
    body.textContent = 'This status update will also be deleted for the contacts who have seen it.';
    openModal({
        title: 'Delete this status update?', body,
        buttons: [
            { label: 'Cancel', kind: 'plain', onClick: () => setPaused(false) },
            { label: 'Delete', kind: 'danger', onClick: () => deletePost(p.id) }
        ]
    });
}

function deletePost(id) {
    const gone = status.posts.find(p => p.id === id);
    if (NET.real && gone && gone.owner === 'me') rsDelete(gone);
    status.posts = status.posts.filter(p => p.id !== id);
    saveStatus();
    sv.posts = postsOf('me');
    if (!sv.posts.length) { closeStatusViewer(); showToast('Status deleted'); return; }
    sv.pi = Math.min(sv.pi, sv.posts.length - 1);
    showPost();
    renderStatusList();
    showToast('Status deleted');
}

// Reply / react: goes to the chat with the status quoted
function sendStatusReply(text) {
    const p = currentPost();
    if (!p || p.owner === 'me' || !text) return false;
    const chat = getChat(p.owner);
    if (!chat || !canSendTo(chat)) { showToast("You can't reply to this status"); return false; }
    const label = p.kind === 'text' ? p.text : (p.caption || (p.kind === 'video' ? '🎥 Video' : '📷 Photo'));
    const msg = queueOutgoing(chat, { text, replyTo: { id: 'status:' + p.id, sender: 'them', text: 'Status: ' + label.slice(0, 120) } });
    finishQueue(chat);
    dispatchMessage(chat.id, msg.id, { reply: true });
    showToast('Reply sent');
    return true;
}

// ---------- privacy ----------
function openStatusPrivacy() {
    const people = chats.filter(c => c.type !== 'group').sort((a, b) => a.name.localeCompare(b.name));
    let mode = status.privacy.mode;
    const picked = new Set(status.privacy.list);
    const body = document.createElement('div');
    const opts = [['all', 'My contacts'], ['except', 'My contacts except…'], ['only', 'Only share with…']];
    const list = document.createElement('div');
    list.className = 'privacy-list';
    const drawList = () => {
        list.innerHTML = '';
        list.classList.toggle('hidden', mode === 'all');
        people.forEach(c => {
            const l = document.createElement('label');
            l.className = 'check-row';
            l.innerHTML = `<input type="checkbox" ${picked.has(c.id) ? 'checked' : ''}><span>${escapeHtml(c.name)}</span>`;
            l.querySelector('input').addEventListener('change', (e) => { if (e.target.checked) picked.add(c.id); else picked.delete(c.id); });
            list.appendChild(l);
        });
    };
    opts.forEach(([v, label]) => {
        const r = document.createElement('label');
        r.className = 'radio-row';
        r.innerHTML = `<input type="radio" name="statusPrivacy" ${v === mode ? 'checked' : ''}><span>${label}</span>`;
        r.querySelector('input').addEventListener('change', () => { mode = v; drawList(); });
        body.appendChild(r);
    });
    body.appendChild(list);
    drawList();
    openModal({
        title: 'Status privacy',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Done', kind: 'primary', onClick: () => { status.privacy = { mode, list: [...picked] }; saveStatus(); showToast('Status privacy updated'); } }
        ]
    });
}

function toggleStatusMute(id) {
    if (isStatusMuted(id)) status.muted = status.muted.filter(x => x !== id);
    else status.muted.push(id);
    saveStatus();
    renderStatusList();
    showToast(isStatusMuted(id) ? `${ownerName(id)}'s status muted` : `${ownerName(id)}'s status unmuted`);
}

// ---------- wiring ----------
function statusEscape() {
    if (!$('statusCreate').classList.contains('hidden')) { closeCreate(); return true; }
    if (sv.open) { closeStatusViewer(); return true; }
    return false;
}

function setupStatus() {
    seedStatus();
    purgeStatus();
    renderStatusList();
    setInterval(() => {
        if (!isActiveTab) return;
        if (purgeStatus()) {
            if (sv.open) { sv.posts = postsOf(sv.posts[0] ? sv.posts[0].owner : 'me'); if (!sv.posts.length) closeStatusViewer(); else { sv.pi = Math.min(sv.pi, sv.posts.length - 1); } }
            renderStatusList();
        }
    }, 1000);
    setInterval(() => { if (!NET.real && isActiveTab && Math.random() < STATUS_POST_CHANCE) contactPosts(); }, 45000);

    const list = $('statusList');
    list.addEventListener('click', (e) => {
        if (e.target.closest('#statusAddBtn')) { openAddStatusMenu(e.target.closest('#statusAddBtn')); return; }
        if (e.target.closest('#statusMenuBtn')) {
            showPopover({ anchor: e.target.closest('#statusMenuBtn'), alignRight: true, items: [{ label: 'Status privacy', action: openStatusPrivacy }] });
            return;
        }
        if (e.target.closest('#mutedToggle')) { statusUi.mutedOpen = !statusUi.mutedOpen; renderStatusList(); return; }
        const chev = e.target.closest('.chat-row-chevron');
        const row = e.target.closest('.status-row');
        if (!row) return;
        const id = row.dataset.owner;
        if (chev) {
            e.stopPropagation();
            showPopover({ anchor: chev, alignRight: true, items: [{ label: isStatusMuted(id) ? 'Unmute status' : 'Mute status', action: () => toggleStatusMute(id) }] });
            return;
        }
        if (id === 'me') {
            if (postsOf('me').length) openStatusViewer('me', ['me']);
            else openAddStatusMenu(row);
            return;
        }
        const s = statusSections();
        const seq = (s.recent.some(g => g.id === id) ? s.recent : s.viewed.some(g => g.id === id) ? s.viewed : s.muted).map(g => g.id);
        openStatusViewer(id, seq);
    });
    list.addEventListener('contextmenu', (e) => {
        const row = e.target.closest('.status-row[data-owner]');
        if (!row || row.dataset.owner === 'me') return;
        e.preventDefault();
        const id = row.dataset.owner;
        showPopover({ point: { x: e.clientX, y: e.clientY }, items: [{ label: isStatusMuted(id) ? 'Unmute status' : 'Mute status', action: () => toggleStatusMute(id) }] });
    });

    // create
    $('fileInputStatus').addEventListener('change', (e) => { openMediaStatus(Array.from(e.target.files)); e.target.value = ''; });
    $('scClose').addEventListener('click', closeCreate);
    $('scText').addEventListener('input', updateCreateSend);
    $('scBg').addEventListener('click', () => { sc.bg = (sc.bg + 1) % STATUS_BGS.length; applyTextStyle(); });
    $('scFont').addEventListener('click', () => { sc.font = (sc.font + 1) % STATUS_FONTS.length; applyTextStyle(); });
    $('scSend').addEventListener('click', submitStatus);
    $('scCaption').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitStatus(); } });
    $('scText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitStatus(); } });

    // viewer
    $('svClose').addEventListener('click', closeStatusViewer);
    $('svPause').addEventListener('click', () => setPaused(!sv.paused));
    $('svMute').addEventListener('click', () => { sv.muted = !sv.muted; $('svMute').textContent = sv.muted ? '🔇' : '🔊'; if (sv.video) sv.video.muted = sv.muted; });
    $('svViews').addEventListener('click', openViewersList);
    $('svMenuBtn').addEventListener('click', (e) => {
        setPaused(true);
        showPopover({ anchor: e.currentTarget, alignRight: true, items: [{ label: 'Delete', danger: true, action: confirmDeletePost }] });
    });
    $('svStage').addEventListener('pointerdown', () => {
        sv.held = false;
        clearTimeout(sv.hold);
        sv.hold = setTimeout(() => { sv.held = true; setPaused(true); }, 250);
    });
    const release = (e) => {
        clearTimeout(sv.hold);
        if (sv.held) { sv.held = false; setPaused(false); return; }
        if (e.type !== 'pointerup') return;
        const r = $('svStage').getBoundingClientRect();
        if (e.clientX - r.left < r.width * 0.3) prevPost(); else nextPost();
    };
    $('svStage').addEventListener('pointerup', release);
    $('svStage').addEventListener('pointerleave', (e) => { if (sv.held) release(e); else clearTimeout(sv.hold); });
    $('svReplyInput').addEventListener('focus', () => setPaused(true));
    $('svReplyInput').addEventListener('blur', () => { if (sv.open) setPaused(false); });
    $('svReplyInput').addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
            const t = $('svReplyInput').value.trim();
            if (t && sendStatusReply(t)) { $('svReplyInput').value = ''; $('svReplyInput').blur(); }
        }
    });
    $('svReactions').innerHTML = STATUS_REACTIONS.map(r => `<button type="button" class="react-btn" data-emoji="${r}">${r}</button>`).join('');
    $('svReactions').addEventListener('click', (e) => {
        const b = e.target.closest('[data-emoji]');
        if (b) sendStatusReply(b.dataset.emoji);
    });
    document.addEventListener('keydown', (e) => {
        if (!sv.open || isModalOpen() || e.target === $('svReplyInput')) return;
        if (e.key === 'ArrowRight') nextPost();
        else if (e.key === 'ArrowLeft') prevPost();
        else if (e.key === ' ') { e.preventDefault(); setPaused(!sv.paused); }
    });
}