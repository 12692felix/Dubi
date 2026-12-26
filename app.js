// ==========================================
// DUBI WEB - APP LOGIC (Phase 9: Calls)
// ==========================================

const STORAGE_KEY = 'dubi_data_v2' + NET_SUFFIX;
const NOTIF_DISMISS_KEY = 'dubi_notif_dismissed' + NET_SUFFIX;
const RECENT_EMOJI_KEY = 'dubi_recent_emojis' + NET_SUFFIX;
const SOUND_ON = true;
const STATUS_ORDER = { pending: 0, sent: 1, delivered: 2, read: 3 };

// WhatsApp limits (verify against the real app, they change over time)
const EDIT_WINDOW_MS = 15 * 60 * 1000;                 // edit within 15 minutes
const DELETE_EVERYONE_MS = (2 * 24 + 12) * 3600 * 1000; // delete for everyone within 2 days 12 hours
const MAX_PINS = 3;
const MAX_FORWARD_CHATS = 5;
const MAX_PINNED_CHATS = 3;
const RENDER_PAGE = 100;                 // messages drawn at a time; older ones load as you scroll up
let DISAPPEAR_TIME_SCALE = 1;            // tests shrink this so "24 hours" takes a second

const MUTE_OPTIONS = [
    { label: '8 hours', ms: 8 * 3600 * 1000 },
    { label: '1 week', ms: 7 * 24 * 3600 * 1000 },
    { label: 'Always', ms: 'always' }
];
const DISAPPEAR_OPTIONS = [
    { label: 'Off', secs: 0 },
    { label: '24 hours', secs: 86400 },
    { label: '7 days', secs: 7 * 86400 },
    { label: '90 days', secs: 90 * 86400 }
];

// People you can start a chat with from the search box (until the real contacts list in Phase 6)
const DEFAULT_CONTACTS = [
    { id: 'amina', name: 'Amina' },
    { id: 'brian', name: 'Brian' },
    { id: 'cheryl', name: 'Cheryl' },
    { id: 'kevin', name: 'Kevin' },
    { id: 'zawadi', name: 'Zawadi' }
];
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const CONTACT_REACTIONS = ['👍', '❤️', '😂', '🔥', '🙏'];
let REACTION_CHANCE = 0.25; // chance a contact reacts to a message of yours after reading it

const CHEVRON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

// ---- saved data ----
// chat:    { id, name, type:'direct'|'group', unread, markedUnread, lastSeen, activityAt,
//            pinnedAt, archived, mutedUntil (ms | 'always' | null), favourite, blocked,
//            hidden (no conversation yet / deleted), disappearing (seconds, 0 = off),
//            pins:[{id, until}] (pinned MESSAGES), messages:[...] }
// message: { id, text, sender:'me'|'them', timestamp, status, deliveredAt, readAt,
//            replyTo:{id,sender,text}, forwarded, starred, edited, deleted, reactions:{me,them},
//            expiresAt }   (system notices: { id, type:'system', sender:'system', text, timestamp })
let chats = [];
let activeChatId = null;
let searchQuery = '';

// ---- runtime-only state (never saved) ----
const typingChats = new Set();
const replyPending = new Set();
const chatsNeedingReply = new Set();
const onlineUntil = {};
const presenceTimers = {};
let divider = null;
let newWhileScrolled = 0;
let isActiveTab = true;
const TAB_ID = newId();
const BOOT_TIME = Date.now();
let channel = null;

let composerMode = null;          // { type:'reply'|'edit', msgId }
let selectMode = false;
const selectedIds = new Set();
const pinCycle = {};              // chatId -> which pinned message the bar is showing
let toastTimer = null;

let chatFilter = 'all';           // all | unread | favourites | groups
let listView = 'main';            // main | archived
let renderLimit = RENDER_PAGE;    // how many of the newest messages are drawn
let loadingOlder = false;
let inChatQuery = '';             // in-chat search
let inChatHits = [];
let inChatIndex = -1;

const $ = (id) => document.getElementById(id);

// ------------------------------------------
// 0. SMALL HELPERS
// ------------------------------------------
function safeGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function safeSet(key, val) { try { localStorage.setItem(key, val); } catch (e) { /* storage blocked/full */ } }

// setTimeout that does nothing if this tab was locked by another tab
function later(fn, ms) {
    return setTimeout(() => { if (isActiveTab) fn(); }, ms);
}

function rand(min, max) { return min + Math.random() * (max - min); }

function showToast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}

// ------------------------------------------
// 1. DATA (load / save / seed)
// ------------------------------------------
function todayAt(hours, minutes) {
    const d = new Date();
    d.setHours(hours, minutes, 0, 0);
    if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1); // never in the future
    return d.getTime();
}

function seedData() {
    return [
        {
            id: 'daniel', name: 'Daniel', unread: 0, lastSeen: todayAt(10, 30), pins: [],
            messages: [
                { id: 'seed-d1', text: "Bro, the UI looks insane. Let's do the JS!", sender: 'them', timestamp: todayAt(10, 30), status: 'read' }
            ]
        },
        {
            id: 'felix', name: 'Felix', unread: 0, lastSeen: todayAt(9, 15), pins: [],
            messages: [
                { id: 'seed-f1', text: 'I just pushed the new CSS. Pull it!', sender: 'them', timestamp: todayAt(9, 15), status: 'read' }
            ]
        }
    ];
}

function normalizeChat(c) {
    c.type = c.type || 'direct';
    c.unread = c.unread || 0;
    c.pins = Array.isArray(c.pins) ? c.pins : [];
    c.messages = Array.isArray(c.messages) ? c.messages : [];
    c.pinnedAt = c.pinnedAt || null;
    c.archived = !!c.archived;
    c.mutedUntil = c.mutedUntil || null;
    c.markedUnread = !!c.markedUnread;
    c.favourite = !!c.favourite;
    c.blocked = !!c.blocked;
    c.hidden = !!c.hidden;
    if (c.type !== 'group' && !c.real) c.phone = c.phone || fakePhone(c.name);   // real accounts may have no phone (email sign-in)
    c.about = c.about || DEFAULT_ABOUT;
    c.disappearing = c.disappearing || 0;
    c.messages.forEach(m => {
        // an unfinished upload is treated as sent after a refresh (demo); real chats resume it (net.js)
        if (!(NET.real && m.sender === 'me' && m.media && m.media.some(it => !it.mid))) delete m.upload;
        if (!Object.prototype.hasOwnProperty.call(STATUS_ORDER, m.status)) m.status = 'read';
    });
    if (!c.lastSeen) {
        const lastIn = [...c.messages].reverse().find(m => m.sender === 'them');
        c.lastSeen = lastIn ? lastIn.timestamp : null;
    }
    if (!c.activityAt) {
        const last = c.messages[c.messages.length - 1];
        c.activityAt = last ? last.timestamp : 0;
    }
    if (c.type === 'group') normalizeGroup(c);
    return c;
}

function loadData() {
    try {
        const saved = JSON.parse(safeGet(STORAGE_KEY));
        if (Array.isArray(saved) && saved.length) {
            chats = saved.map(normalizeChat);
            ensureContacts();
            return;
        }
    } catch (e) { /* corrupted storage -> fall through to seed */ }
    chats = NET.real ? [] : seedData().map(normalizeChat);
    ensureContacts();
    saveData();
}

// Adds the default contacts as empty (hidden) chats so you can find them with search
function ensureContacts() {
    if (NET.real) return; // real accounts only have chats with real users
    DEFAULT_CONTACTS.forEach(c => {
        if (getChat(c.id)) return;
        chats.push(normalizeChat({
            id: c.id, name: c.name, unread: 0, hidden: true, messages: [],
            lastSeen: Date.now() - Math.round(rand(1, 40)) * 3600 * 1000
        }));
    });
    ensureGroups(); // groups.js: one demo group the first time
}

function saveData() {
    if (!isActiveTab) return; // a locked tab must never overwrite the active tab's data
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(chats));
    } catch (e) {
        console.warn('Could not save to localStorage', e);
    }
}

function getChat(id) { return chats.find(c => c.id === id) || null; }
function getActiveChat() { return getChat(activeChatId); }
function lastMessage(chat) { return chat.messages[chat.messages.length - 1] || null; }
function findMsg(chat, id) { return chat ? chat.messages.find(m => m.id === id) || null : null; }

// Text shown in sidebar previews, reply quotes, pinned bar, etc.
function previewText(msg) {
    if (msg.type === 'system') return msg.text;
    if (msg.deleted) return msg.sender === 'me' ? '🚫 You deleted this message' : '🚫 This message was deleted';
    return mediaPreviewText(msg); // media.js: photo / voice note / poll labels, else the text
}

function senderName(chat, msg) { return senderLabel(chat, msg); }

// ------------------------------------------
// 2. FORMAT HELPERS (escape, time, ticks)
// ------------------------------------------
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function pad(n) { return String(n).padStart(2, '0'); }

function formatTime(ts) {
    const d = new Date(ts);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDate(ts) {
    const d = new Date(ts);
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function startOfDay(ts) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

// 0 = today, 1 = yesterday, ...
function dayDiff(ts) {
    return Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86400000);
}

function formatSidebarTime(ts) {
    const diff = dayDiff(ts);
    if (diff <= 0) return formatTime(ts);
    if (diff === 1) return 'Yesterday';
    return formatDate(ts);
}

function formatDayLabel(ts) {
    const diff = dayDiff(ts);
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return new Date(ts).toLocaleDateString([], { weekday: 'long' });
    return formatDate(ts);
}

function formatLastSeen(ts) {
    const diff = dayDiff(ts);
    if (diff <= 0) return `today at ${formatTime(ts)}`;
    if (diff === 1) return `yesterday at ${formatTime(ts)}`;
    return `${formatDate(ts)} at ${formatTime(ts)}`;
}

function newId() {
    return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// pending = clock, sent = 1 grey tick, delivered = 2 grey ticks, read = 2 blue ticks
function tickIcon(status) {
    if (status === 'pending') {
        return '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.3 1.5"/></svg>';
    }
    const first = '<path d="M1 5.5 L4.5 9 L11 1.5"/>';
    const second = '<path d="M5.5 7.5 L7.5 9.5 L14 1.5"/>';
    const body = status === 'sent' ? first : first + second;
    return `<svg viewBox="0 0 16 11" width="16" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

// ------------------------------------------
// 3. PRESENCE (online / typing / last seen)
// ------------------------------------------
function isOnline(id) { return (onlineUntil[id] || 0) > Date.now(); }

function goOnline(id, ms) {
    const chat = getChat(id);
    if (!chat) return;
    onlineUntil[id] = Date.now() + ms;
    chat.lastSeen = Date.now();
    saveData();

    clearTimeout(presenceTimers[id]);
    presenceTimers[id] = later(() => {
        if (isOnline(id)) return;
        const c = getChat(id);
        if (!c) return;
        c.lastSeen = Date.now(); // they just went offline
        saveData();
        if (activeChatId === id) renderHeaderStatus();
    }, ms + 50);

    if (activeChatId === id) renderHeaderStatus();
}

function setTyping(id, on) {
    if (on) typingChats.add(id); else typingChats.delete(id);
    renderSidebar();
    if (activeChatId === id) renderHeaderStatus();
}

function renderHeaderStatus() {
    const chat = getActiveChat();
    if (!chat) return;
    const el = $('chatStatus');

    if (chat.blocked) { el.textContent = ''; el.classList.remove('accent'); return; }
    if (isGroup(chat)) { groupHeaderStatus(chat, el); return; }

    let text = '';
    let accent = false;
    if (typingChats.has(chat.id)) { text = 'typing…'; accent = true; }
    else if (isOnline(chat.id)) text = 'online';
    else if (chat.lastSeen && settings.lastSeen === 'everyone') text = 'last seen ' + formatLastSeen(chat.lastSeen);

    el.textContent = text;
    el.classList.toggle('accent', accent);
}

// ------------------------------------------
// 4. ATTENTION (tab title, favicon, sound, notifications)
// ------------------------------------------
function updateAttention() {
    const unreadChats = chats.filter(c => !c.hidden && !isMuted(c) && (c.unread > 0 || c.markedUnread)).length;
    document.title = (unreadChats > 0 ? `(${unreadChats}) ` : '') + 'DUBI Web';
    updateFavicon(unreadChats);
}

function updateFavicon(count) {
    const link = $('favicon');
    if (!link) return;
    try {
        const c = document.createElement('canvas');
        c.width = c.height = 64;
        const g = c.getContext('2d');
        g.fillStyle = '#D32F2F';
        g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff';
        g.font = 'bold 34px sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('D', 32, 35);
        if (count > 0) {
            g.fillStyle = '#FFB300';
            g.beginPath(); g.arc(48, 16, 16, 0, Math.PI * 2); g.fill();
            g.fillStyle = '#111b21';
            g.font = 'bold 20px sans-serif';
            g.fillText(count > 9 ? '9+' : String(count), 48, 17);
        }
        link.href = c.toDataURL('image/png');
    } catch (e) { /* canvas blocked: keep old icon */ }
}

let audioCtx = null;
function unlockAudio() {
    try {
        if (!audioCtx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (AC) audioCtx = new AC();
        }
        if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* no audio */ }
}

// Browsers only allow sound after the user has clicked/typed once
function playSound(kind) {
    if (!SOUND_ON || !settings.sounds || !audioCtx || audioCtx.state !== 'running') return;
    const notes = kind === 'in' ? [[880, 0], [1175, 0.09]] : [[660, 0]];
    const now = audioCtx.currentTime;
    notes.forEach(([freq, offset]) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.15, now + offset + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.14);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.16);
    });
}

function isLookingAtApp() {
    return document.visibilityState === 'visible' && document.hasFocus();
}

function isViewing(chatId) {
    return activeChatId === chatId && isLookingAtApp();
}

function updateNotifBanner() {
    const supported = 'Notification' in window;
    const show = supported && Notification.permission === 'default' && !safeGet(NOTIF_DISMISS_KEY);
    $('notifBanner').classList.toggle('hidden', !show);
}

function enableNotifications() {
    if (!('Notification' in window)) return;
    Promise.resolve(Notification.requestPermission()).then(() => { updateNotifBanner(); if (typeof netPushSync === 'function') netPushSync(); }).catch(() => {});
}

function dismissNotifBanner() {
    safeSet(NOTIF_DISMISS_KEY, '1');
    updateNotifBanner();
}

function showNotification(chat, msg) {
    if (!settings.notifications || !('Notification' in window) || Notification.permission !== 'granted') return;
    try {
        const n = new Notification(chat.name, { body: settings.previews ? (isGroup(chat) && msg.from ? memberName(msg.from) + ': ' : '') + previewText(msg) : 'New message', tag: chat.id });
        n.onclick = () => { window.focus(); openChat(chat.id); n.close(); };
    } catch (e) { /* some browsers block constructing notifications */ }
}

// ------------------------------------------
// 5. SIDEBAR (chat list rendered from data)
// ------------------------------------------
function touchChat(chat, ts) {
    chat.activityAt = Math.max(chat.activityAt || 0, ts || Date.now());
}

function isMuted(chat) {
    return chat.mutedUntil === 'always' || (typeof chat.mutedUntil === 'number' && chat.mutedUntil > Date.now());
}

function isUnreadChat(chat) { return chat.unread > 0 || chat.markedUnread; }

// Pinned chats first, then newest activity first
function sortChats(list) {
    return list.sort((a, b) => {
        if (!!a.pinnedAt !== !!b.pinnedAt) return a.pinnedAt ? -1 : 1;
        return (b.activityAt || 0) - (a.activityAt || 0);
    });
}

function chatPassesFilter(chat) {
    if (chatFilter === 'unread') return isUnreadChat(chat);
    if (chatFilter === 'favourites') return chat.favourite;
    if (chatFilter === 'groups') return chat.type === 'group';
    return true;
}

// Wraps every match of q in <mark>. The text is escaped piece by piece, so it is safe in innerHTML.
function highlightHtml(text, q) {
    if (!q) return escapeHtml(text);
    const lower = text.toLowerCase();
    const ql = q.toLowerCase();
    let out = '';
    let i = 0;
    for (;;) {
        const j = lower.indexOf(ql, i);
        if (j === -1) { out += escapeHtml(text.slice(i)); break; }
        out += escapeHtml(text.slice(i, j)) + '<mark>' + escapeHtml(text.slice(j, j + ql.length)) + '</mark>';
        i = j + ql.length;
    }
    return out;
}

// A short excerpt around the first match, for search results
function snippetHtml(text, q) {
    const idx = text.toLowerCase().indexOf(q.toLowerCase());
    const cut = idx > 30 ? '…' + text.slice(idx - 25) : text;
    return highlightHtml(cut, q);
}

function chatRowHtml(chat) {
    const last = lastMessage(chat);
    const typing = typingChats.has(chat.id);
    const muted = isMuted(chat);
    const ticks = last && last.sender === 'me' && !last.deleted
        ? `<span class="ticks ${last.status}">${tickIcon(last.status)}</span>`
        : '';
    const preview = typing
        ? `<p class="chat-preview typing">${isGroup(chat) ? escapeHtml(groupTypingText(chat)) : 'typing…'}</p>`
        : `<p class="chat-preview">${ticks}<span class="preview-text">${last ? escapeHtml((isGroup(chat) && last.type !== 'system' && last.sender !== 'me' && last.from && !last.deleted ? memberName(last.from) + ': ' : isGroup(chat) && last.sender === 'me' && !last.deleted ? 'You: ' : '') + previewText(last)) : ''}</span></p>`;

    let badge = '';
    if (chat.unread > 0) badge = `<span class="unread-badge${muted ? ' muted' : ''}">${chat.unread}</span>`;
    else if (chat.markedUnread) badge = `<span class="unread-badge dot${muted ? ' muted' : ''}" title="Marked as unread"></span>`;

    const icons = (muted ? '<span class="row-icon" title="Muted">🔕</span>' : '') +
                  (chat.pinnedAt ? '<span class="row-icon" title="Pinned">📌</span>' : '');

    return `
        <div class="chat-item ${chat.id === activeChatId ? 'active' : ''} ${isUnreadChat(chat) ? 'has-unread' : ''}" data-id="${escapeHtml(chat.id)}">
            <div class="avatar">${escapeHtml(chat.name.charAt(0).toUpperCase())}</div>
            <div class="chat-info">
                <div class="chat-header-row">
                    <h3>${escapeHtml(chat.name)}</h3>
                    <div class="chat-meta">
                        <span class="chat-time">${last ? formatSidebarTime(last.timestamp) : ''}</span>
                    </div>
                </div>
                <div class="chat-sub-row">
                    ${preview}
                    <span class="row-icons">${icons}</span>
                    ${chat.mentioned && chat.unread > 0 ? '<span class="at-badge" title="You were mentioned">@</span>' : ''}
                    ${badge}
                    <button class="chat-row-chevron" type="button" aria-label="Chat options">${CHEVRON_SVG}</button>
                </div>
            </div>
        </div>`;
}

function contactRowHtml(chat) {
    return `
        <div class="chat-item" data-id="${escapeHtml(chat.id)}">
            <div class="avatar">${escapeHtml(chat.name.charAt(0).toUpperCase())}</div>
            <div class="chat-info">
                <div class="chat-header-row"><h3>${escapeHtml(chat.name)}</h3></div>
                <p>Click to start a chat</p>
            </div>
        </div>`;
}

function hitRowHtml(chat, msg, q) {
    return `
        <div class="chat-item search-hit" data-chat="${escapeHtml(chat.id)}" data-msg="${escapeHtml(msg.id)}">
            <div class="avatar">${escapeHtml(chat.name.charAt(0).toUpperCase())}</div>
            <div class="chat-info">
                <div class="chat-header-row">
                    <h3>${escapeHtml(chat.name)}</h3>
                    <span class="chat-time">${formatSidebarTime(msg.timestamp)}</span>
                </div>
                <p>${msg.sender === 'me' ? 'You: ' : ''}${snippetHtml(msg.text, q)}</p>
            </div>
        </div>`;
}

// The All / Unread / Favourites / Groups pills (only on the Chats tab, main list, no search)
function renderFilterBar() {
    const bar = $('chatFilters');
    const show = $('tab-chats').classList.contains('active') && listView === 'main' && !searchQuery.trim();
    bar.classList.toggle('hidden', !show);

    const listed = chats.filter(c => !c.hidden && !c.archived);
    const counts = {
        unread: listed.filter(isUnreadChat).length,
        groups: listed.filter(c => c.type === 'group').length
    };
    bar.querySelectorAll('.chip').forEach(chip => {
        const f = chip.dataset.filter;
        chip.classList.toggle('active', f === chatFilter);
        const badge = chip.querySelector('.chip-count');
        if (badge) badge.textContent = counts[f] ? counts[f] : '';
    });
}

function emptyListHtml(hasAnyChats) {
    if (chatFilter === 'all') {
        if (hasAnyChats) return `<div class="no-results">No chats<br><span class="muted-note">Use the search box or the new chat button to start one.</span></div>`;
        return `<div class="empty-start"><div class="empty-icon" aria-hidden="true">💬</div><h3>Start chatting on DUBI</h3><p>Add a friend by phone number or email, then send your first message.</p>` +
            `<button type="button" class="login-btn" data-empty-act="new-contact">New contact</button><button type="button" class="login-link" data-empty-act="select">Select from contacts</button></div>`;
    }
    const text = {
        unread: 'No unread chats',
        favourites: 'No favourites yet',
        groups: 'No groups yet'
    }[chatFilter];
    const note = chatFilter === 'favourites' ? '<span class="muted-note">Add one from a chat\'s menu.</span><br>' : '';
    return `<div class="no-results">${text}<br>${note}<button class="link-btn" data-action="clear-filter">Show all chats</button></div>`;
}

function renderSearchResults(list, qRaw) {
    const q = qRaw.trim();
    const ql = q.toLowerCase();

    const chatMatches = sortChats(chats.filter(c => !c.hidden && c.name.toLowerCase().includes(ql)));
    const contactMatches = chats.filter(c => c.hidden && c.name.toLowerCase().includes(ql));
    const hits = [];
    chats.forEach(c => {
        if (c.hidden) return;
        c.messages.forEach(m => {
            if (m.type !== 'system' && !m.deleted && m.text.toLowerCase().includes(ql)) hits.push({ chat: c, msg: m });
        });
    });
    hits.sort((a, b) => b.msg.timestamp - a.msg.timestamp);

    let html = '';
    if (chatMatches.length) html += '<div class="list-section">Chats</div>' + chatMatches.map(chatRowHtml).join('');
    if (contactMatches.length) html += '<div class="list-section">Contacts</div>' + contactMatches.map(contactRowHtml).join('');
    if (hits.length) html += '<div class="list-section">Messages</div>' + hits.slice(0, 50).map(h => hitRowHtml(h.chat, h.msg, q)).join('');
    if (!html) html = `<div class="no-results">No chats, contacts or messages found for "${escapeHtml(q)}"</div>`;
    list.innerHTML = html;
}

function renderSidebar() {
    const list = $('chatList');
    renderFilterBar();

    const q = searchQuery.trim();
    if (q) { renderSearchResults(list, q); return; }

    if (listView === 'archived') {
        const archived = sortChats(chats.filter(c => !c.hidden && c.archived));
        list.innerHTML =
            '<div class="list-back"><button class="icon-btn" data-action="back" aria-label="Back">←</button><span>Archived</span></div>' +
            (archived.length ? archived.map(chatRowHtml).join('') : '<div class="no-results">No archived chats</div>');
        return;
    }

    const base = chats.filter(c => !c.hidden && !c.archived);
    const visible = sortChats(base.filter(chatPassesFilter));
    const archivedCount = chats.filter(c => !c.hidden && c.archived).length;

    let html = '';
    if (archivedCount && chatFilter === 'all') {
        html += `<div class="archived-row" data-action="open-archived"><span class="archived-icon">🗄️</span><span class="archived-label">Archived</span><span class="archived-count">${archivedCount}</span></div>`;
    }
    html += visible.length ? visible.map(chatRowHtml).join('') : emptyListHtml(base.length > 0);
    list.innerHTML = html;
}

// ------------------------------------------
// 6. OPEN / CLOSE CHAT
// ------------------------------------------
function renderHeaderName(chat) {
    $('chatName').textContent = chat.name + (chat.disappearing ? ' 🕘' : '');
    $('chatAvatar').textContent = chat.name.charAt(0).toUpperCase();
    $('chatCallBtn').classList.toggle('hidden', isGroup(chat)); // group calls aren't supported
    $('chatVideoBtn').classList.toggle('hidden', isGroup(chat));
}

// Blocked chats replace the text box with an "unblock" bar
function renderComposerState() {
    const chat = getActiveChat();
    const blocked = !!(chat && chat.blocked);
    const groupBlock = chat ? groupSendBlock(chat) : '';
    const restricted = blocked || !!groupBlock;
    $('inputArea').classList.toggle('hidden', restricted);
    $('blockedBar').classList.toggle('hidden', !restricted);
    $('unblockBtn').classList.toggle('hidden', !blocked);
    updateSendButton();
    if (restricted) {
        composerMode = null;
        $('composerBar').classList.add('hidden');
        $('blockedText').textContent = blocked ? `You blocked ${chat.name}. Unblock to send a message.` : groupBlock;
    }
}

function showPanel(chat) {
    renderHeaderName(chat);
    $('chatAvatar').textContent = chat.name.charAt(0).toUpperCase();
    $('emptyState').classList.add('hidden');
    $('chatPanel').classList.remove('hidden');
    renderHeaderStatus();
    renderComposerState();
}

// Clears anything tied to the chat you are leaving
function resetTransientUI() {
    closeInChatSearch();
    panelsReset(); // panels.js: close the contact-info drawer
    mediaReset(); // media.js: stop recording, close preview/viewer/audio
    hidePopover();
    closeEmojiPicker();
    exitSelectMode();
    composerMode = null;
    renderComposerBar();
}

// Phone layout: one pane at a time. body.m-open = the chat (or call details) pane is showing.
const isPhone = () => window.matchMedia('(max-width: 760px)').matches;
function syncMobileView() {
    const calls = $('chatScreen').classList.contains('calls-mode');
    const open = calls ? !!(typeof callUi !== 'undefined' && callUi.detail) : activeChatId !== null;
    const was = document.body.classList.contains('m-open');
    document.body.classList.toggle('m-open', open);
    if (open && !was && isPhone()) { try { history.pushState({ dubi: 1 }, ''); } catch (e) { /* ignore */ } }   // phone Back button closes the chat
}
function mobileBack() {
    if (history.state && history.state.dubi) { history.back(); return; }
    if ($('chatScreen').classList.contains('calls-mode')) { callUi.detail = null; renderCallPane(); } else closeChat();
}
window.addEventListener('popstate', () => {
    if (!document.body.classList.contains('m-open')) return;
    if ($('chatScreen').classList.contains('calls-mode')) { callUi.detail = null; renderCallPane(); } else closeChat();
});

function openChat(id) {
    const chat = getChat(id);
    if (!chat) return;

    if (id === activeChatId) { $('messageInput').focus(); return; }

    resetTransientUI();
    $('messageInput').value = '';
    autoResizeInput();

    activeChatId = id;
    newWhileScrolled = 0;
    netChatViewed(chat);

    // Remember where the unread messages begin so we can draw the divider
    divider = null;
    renderLimit = RENDER_PAGE;
    if (chat.unread > 0) {
        let seen = 0, first = null;
        for (let i = chat.messages.length - 1; i >= 0 && seen < chat.unread; i--) {
            if (chat.messages[i].sender === 'them') { seen++; first = chat.messages[i]; }
        }
        if (first) {
            divider = { chatId: id, msgId: first.id };
            renderLimit = Math.max(RENDER_PAGE, chat.messages.length - chat.messages.indexOf(first) + 5);
        }
    }
    chat.unread = 0;
    chat.markedUnread = false;
    chat.mentioned = false;
    saveData();

    showPanel(chat);
    renderSidebar();
    renderMessages('open');
    updateAttention();
    syncMobileView();
    if (!isPhone()) $('messageInput').focus();   // on phones this would pop the keyboard up over the chat
}

function closeChat() {
    resetTransientUI();
    activeChatId = null;
    divider = null;
    newWhileScrolled = 0;
    $('chatPanel').classList.add('hidden');
    $('emptyState').classList.remove('hidden');
    renderSidebar();
    syncMobileView();
}

// ------------------------------------------
// 7. MESSAGES (date pills, tails, ticks, unread divider)
// ------------------------------------------
function distanceFromBottom() {
    const c = $('messages');
    return c.scrollHeight - c.scrollTop - c.clientHeight;
}

function hasReactions(msg) {
    return !!(msg.reactions && (msg.reactions.me || msg.reactions.them));
}

function reactionsHtml(msg) {
    const list = [msg.reactions.me].concat(msg.reactions.by ? Object.values(msg.reactions.by) : [msg.reactions.them]).filter(Boolean);
    const unique = [...new Set(list)];
    const count = list.length > 1 ? `<span class="reaction-count">${list.length}</span>` : '';
    return `<div class="reactions" title="Reactions">${unique.join('')}${count}</div>`;
}

function isPinned(chat, id) {
    return chat.pins.some(p => p.id === id);
}

function buildBubble(chat, msg, isFirstInGroup) {
    const outgoing = msg.sender === 'me';
    const el = document.createElement('div');
    el.className = 'message-bubble ' + (outgoing ? 'outgoing' : 'incoming') +
        (isFirstInGroup ? ' tail' : '') +
        (msg.deleted ? ' deleted' : '') +
        (hasReactions(msg) ? ' has-reactions' : '') +
        (selectedIds.has(msg.id) ? ' selected' : '');
    el.dataset.msgId = msg.id;

    let html = '<span class="select-check">✓</span>';
    html += `<button class="bubble-chevron" type="button" aria-label="Message options">${CHEVRON_SVG}</button>`;

    if (isGroup(chat) && !outgoing && isFirstInGroup && msg.type !== 'system') {
        html += `<div class="sender-name" style="color:${memberColor(msg.from)}">${escapeHtml(senderLabel(chat, msg))}</div>`;
    }

    if (msg.deleted) {
        html += `<span class="msg-text deleted-text">🚫 ${outgoing ? 'You deleted this message' : 'This message was deleted'}</span>`;
    } else {
        if (msg.forwarded) html += '<div class="forwarded-label">↪ Forwarded</div>';

        if (msg.replyTo) {
            const orig = findMsg(chat, msg.replyTo.id);
            const quoteSender = orig ? orig.sender : msg.replyTo.sender;
            const quoteText = orig ? previewText(orig) : msg.replyTo.text;
            html += `<div class="quote ${quoteSender === 'me' ? 'mine' : 'theirs'}" data-quote-id="${escapeHtml(msg.replyTo.id)}">` +
                    `<div class="quote-name">${escapeHtml(orig ? senderLabel(chat, orig) : senderLabel(chat, msg.replyTo))}</div>` +
                    `<div class="quote-text">${escapeHtml(quoteText)}</div></div>`;
        }
        html += mediaBodyHtml(chat, msg);   // media.js: images, voice note, poll, contact card
        if (msg.text) html += `<span class="msg-text">${mentionify(chat, highlightHtml(msg.text, inChatQuery))}</span>`;
    }

    html += '<span class="msg-meta">';
    if (msg.starred && !msg.deleted) html += '<span class="meta-star" title="Starred">★</span>';
    if (isPinned(chat, msg.id)) html += '<span class="meta-pin" title="Pinned">📌</span>';
    if (msg.edited && !msg.deleted) html += '<span class="meta-edited">Edited</span>';
    html += `<span class="msg-time">${formatTime(msg.timestamp)}</span>`;
    if (outgoing && !msg.deleted) html += `<span class="ticks ${msg.status}">${tickIcon(msg.status)}</span>`;
    html += '</span>';

    if (hasReactions(msg) && !msg.deleted) html += reactionsHtml(msg);

    el.innerHTML = html;
    return el;
}

// Centered notices such as "You turned on disappearing messages"
function buildSystemMessage(msg) {
    const el = document.createElement('div');
    el.className = 'system-message';
    el.textContent = msg.text;
    return el;
}

// mode: 'open'   -> jump to the unread divider (or bottom)
//       'bottom' -> always scroll to the bottom (you just sent something)
//       'keep'   -> stay at the bottom if you were there, otherwise don't move
function renderMessages(mode = 'keep') {
    const container = $('messages');
    const wasAtBottom = distanceFromBottom() < 60;
    const prevTop = container.scrollTop;
    container.innerHTML = '';

    const chat = getActiveChat();
    if (!chat) return;

    // Only the newest `renderLimit` messages are drawn; older ones load when you scroll up
    const startIdx = Math.max(0, chat.messages.length - renderLimit);

    if (startIdx === 0) {
        const notice = document.createElement('div');
        notice.className = 'encryption-notice';
        notice.textContent = '🔒 Messages and calls are end-to-end encrypted. No one outside of this chat, not even DUBI, can read or listen to them.';
        container.appendChild(notice);
    } else {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'load-older';
        more.textContent = 'Load older messages';
        more.addEventListener('click', loadOlder);
        container.appendChild(more);
    }

    const frag = document.createDocumentFragment();
    let prev = null;

    chat.messages.slice(startIdx).forEach((msg, i) => {
        const index = startIdx + i;
        const newDay = !prev || startOfDay(prev.timestamp) !== startOfDay(msg.timestamp);

        if (newDay) {
            const sep = document.createElement('div');
            sep.className = 'date-separator';
            sep.textContent = formatDayLabel(msg.timestamp);
            frag.appendChild(sep);
        }

        if (msg.type === 'system') {
            frag.appendChild(buildSystemMessage(msg));
            prev = msg;
            return;
        }

        const dividerHere = divider && divider.chatId === chat.id && divider.msgId === msg.id;
        if (dividerHere) {
            const n = chat.messages.slice(index).filter(m => m.sender === 'them').length;
            const el = document.createElement('div');
            el.className = 'unread-divider';
            el.id = 'unreadDivider';
            el.textContent = `${n} UNREAD MESSAGE${n === 1 ? '' : 'S'}`;
            frag.appendChild(el);
        }

        // Tail only on the first bubble of a group from the same sender
        const isFirstInGroup = newDay || dividerHere || prev.sender !== msg.sender || (prev.from || '') !== (msg.from || '');
        frag.appendChild(buildBubble(chat, msg, isFirstInGroup));
        prev = msg;
    });

    container.appendChild(frag);

    if (mode === 'open') {
        const d = $('unreadDivider');
        if (d) container.scrollTop = Math.max(0, d.offsetTop - 80);
        else container.scrollTop = container.scrollHeight;
    } else if (mode === 'bottom' || wasAtBottom) {
        container.scrollTop = container.scrollHeight;
    } else {
        container.scrollTop = prevTop;
    }

    renderPinnedBar();
    if (selectMode) updateSelectHeader();
    updateScrollButton();
    refreshInfoDrawer(); // keeps Media / Links / Docs current
}

function updateScrollButton() {
    const dist = distanceFromBottom();
    if (dist < 40) newWhileScrolled = 0;

    $('scrollDown').classList.toggle('hidden', dist <= 150);

    const badge = $('scrollBadge');
    badge.textContent = newWhileScrolled;
    badge.classList.toggle('hidden', newWhileScrolled === 0);
}

function scrollToBottom() {
    const c = $('messages');
    c.scrollTo({ top: c.scrollHeight, behavior: 'smooth' });
}

// Scroll to a message and flash it (used by reply quotes, pinned bar, starred list)
function scrollToMessage(id) {
    ensureRendered(id); // the message may be older than what is currently drawn
    const el = document.querySelector(`#messages [data-msg-id="${id}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth; // restart the animation
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 1800);
    return true;
}

// ------------------------------------------
// 8. SENDING + DELIVERY (works offline too)
// ------------------------------------------
function sendMessage() {
    const chat = getActiveChat();
    if (!chat || !isActiveTab || !canSendTo(chat)) return;

    const input = $('messageInput');
    const text = input.value.trim();
    if (text === '') return; // Don't send empty messages

    if (composerMode && composerMode.type === 'edit') {
        commitEdit(chat, text);
        return;
    }

    const msg = {
        id: newId(),
        text: text,
        sender: 'me',
        timestamp: Date.now(),
        status: 'pending' // clock icon until the "server" accepts it
    };
    const expires = expiryFor(chat, msg.timestamp);
    if (expires) msg.expiresAt = expires;
    if (isGroup(chat)) { const mm = mentionsIn(chat, text); if (mm.length) msg.mentions = mm; }

    if (composerMode && composerMode.type === 'reply') {
        const orig = findMsg(chat, composerMode.msgId);
        if (orig) msg.replyTo = { id: orig.id, sender: orig.sender, from: orig.from, text: previewText(orig).slice(0, 200) };
    }
    composerMode = null;
    renderComposerBar();

    chat.messages.push(msg);
    chat.hidden = false;   // a new chat appears in the list on its first message
    chat.archived = false; // writing to an archived chat brings it back
    touchChat(chat, msg.timestamp);
    saveData();

    input.value = '';
    autoResizeInput();
    newWhileScrolled = 0;
    renderMessages('bottom');
    renderSidebar();
    playSound('out');

    if (chat.real && !isGroup(chat)) netStopTyping(chat.id);
    dispatchMessage(chat.id, msg.id, { reply: true });
}

// Fake network: pending -> sent -> delivered -> read.  Does nothing while offline;
// flushPending() picks it up again when the connection comes back.
function dispatchMessage(chatId, msgId, opts = {}) {
    if (!navigator.onLine) return;
    const pendingMsg = findMsg(getChat(chatId), msgId);
    if (pendingMsg && pendingMsg.upload !== undefined) return; // still uploading; media.js dispatches when done
    if (NET.real) { // real server: net.js sends it; the server's acks/status events drive the ticks
        const rc = getChat(chatId);
        if (rc && rc.real && pendingMsg && pendingMsg.status === 'pending') netSend(rc, pendingMsg);
        return;
    }
    later(() => setMessageStatus(chatId, msgId, 'sent'), 300);
    later(() => setMessageStatus(chatId, msgId, 'delivered'), 1100);
    if (isGroup(getChat(chatId))) groupDispatch(chatId, msgId); // groups.js: read once everyone has read
    else later(() => setMessageStatus(chatId, msgId, 'read'), 2500);
    if (opts.reply) scheduleReply(chatId);
}

function setMessageStatus(chatId, msgId, status) {
    if (!navigator.onLine) return;
    const chat = getChat(chatId);
    if (!chat) return;
    const msg = findMsg(chat, msgId);
    if (!msg || msg.deleted || STATUS_ORDER[status] <= STATUS_ORDER[msg.status]) return;
    if (status === 'read' && !settings.readReceipts) return; // read receipts turned off

    msg.status = status;
    const now = Date.now();
    if (status === 'delivered') msg.deliveredAt = now;
    if (status === 'read') {
        msg.readAt = now;
        if (!msg.deliveredAt) msg.deliveredAt = now;
        if (!chat.real && Math.random() < REACTION_CHANCE) later(() => contactReact(chatId, msgId), rand(1500, 4500));
    }
    saveData();

    // Update the tick in place so the chat doesn't jump/scroll
    if (chatId === activeChatId) {
        const el = document.querySelector(`#messages [data-msg-id="${msgId}"] .ticks`);
        if (el) {
            el.className = `ticks ${status}`;
            el.innerHTML = tickIcon(status);
        }
        if (status === 'read') markVoiceHeard(msgId); // media.js: outgoing voice note mic turns blue
    }
    renderSidebar();
}

// Sends everything that is still waiting (after reconnecting / after a refresh)
function flushPending() {
    if (!navigator.onLine || !isActiveTab) return;
    if (NET.real) netFlushCtl();
    chats.forEach(chat => {
        chat.messages.forEach(m => {
            if (m.sender !== 'me' || m.deleted || m.status === 'read') return;
            dispatchMessage(chat.id, m.id, { reply: m.status === 'pending' });
        });
    });
    chatsNeedingReply.forEach(id => scheduleReply(id));
    chatsNeedingReply.clear();
}

// ------------------------------------------
// 9. FAKE CONTACT (online -> typing -> reply, reactions)
// ------------------------------------------
const REPLIES = {
    daniel: ["Bro, that's fire 🔥", "Haha I'm coding right now", "Let's test it on the phone later", "Did you push it to GitHub?", "Send me the new files", "Wait, let me check that"],
    felix: ["The CSS looks sick man", "I'm working on the Android version", "Pull my latest changes", "Check the blue ticks!", "Nice, that works on my side too", "I'll fix the sidebar tomorrow"],
    _default: ["Cool!", "Okay 👍", "Sounds good", "Haha true", "Let me check"]
};

function pickReply(chat) {
    const pool = REPLIES[chat.id] || REPLIES._default;
    const lastIn = [...chat.messages].reverse().find(m => m.sender === 'them' && !m.deleted);
    const options = pool.filter(t => !lastIn || t !== lastIn.text);
    return options[Math.floor(Math.random() * options.length)];
}

function scheduleReply(chatId) {
    if (!isActiveTab || replyPending.has(chatId)) return;
    const target = getChat(chatId);
    if (isGroup(target)) { groupScheduleReply(chatId); return; }
    if (target && (target.blocked || target.real)) return; // blocked contacts stay silent; real people reply for themselves
    if (!navigator.onLine) { chatsNeedingReply.add(chatId); return; }

    replyPending.add(chatId);
    const count = Math.random() < 0.3 ? 2 : 1; // sometimes they send two messages in a row

    later(() => goOnline(chatId, 40000), 1400);          // they open the app
    later(() => typeAndSend(chatId, count), 2600);       // then start typing
}

function abortReply(chatId) {
    setTyping(chatId, false);
    replyPending.delete(chatId);
    chatsNeedingReply.add(chatId); // try again once we're back online
}

function typeAndSend(chatId, remaining) {
    const chat = getChat(chatId);
    if (!chat) { replyPending.delete(chatId); return; }
    if (chat.blocked) { setTyping(chatId, false); replyPending.delete(chatId); return; }
    if (!navigator.onLine) { abortReply(chatId); return; }

    const text = pickReply(chat);
    setTyping(chatId, true);
    goOnline(chatId, 40000);

    const typingTime = Math.min(3200, Math.max(1200, text.length * 70 + rand(0, 500)));
    later(() => {
        setTyping(chatId, false);
        if (!navigator.onLine) { abortReply(chatId); return; }

        receiveMessage(chatId, text);

        if (remaining > 1) later(() => typeAndSend(chatId, remaining - 1), 700);
        else replyPending.delete(chatId);
    }, typingTime);
}

function receiveMessage(chatId, text, extra = {}) {
    const chat = getChat(chatId);
    if (!chat || chat.blocked || chat.left) return;

    // They can't reply without having read everything we sent
    const now = Date.now();
    if (isGroup(chat) && extra.from) groupMemberReplied(chat, extra.from);
    (isGroup(chat) || chat.real ? [] : chat.messages).forEach(m => {
        if (m.sender === 'me' && !m.deleted && m.status !== 'pending' && m.status !== 'read') {
            m.status = 'read';
            m.readAt = now;
            if (!m.deliveredAt) m.deliveredAt = now;
        }
    });

    const msg = Object.assign({ id: newId(), text: text, sender: 'them', timestamp: now, status: 'read' }, extra);
    const expires = expiryFor(chat, now);
    if (expires) msg.expiresAt = expires;
    chat.messages.push(msg);
    chat.lastSeen = now;
    chat.hidden = false;
    touchChat(chat, now);
    if (chat.archived && !isMuted(chat)) chat.archived = false; // new messages unarchive (unless muted)

    const viewing = isViewing(chatId);
    if (!viewing) {
        chat.unread += 1;
        if (extra.mentions && extra.mentions.includes('me')) chat.mentioned = true;
        // Chat is open but the tab isn't focused: show the divider at the first missed message
        if (activeChatId === chatId && !divider) divider = { chatId, msgId: msg.id };
    }
    saveData();

    const muted = isMuted(chat);
    if (!muted) playSound('in');
    if (!muted && !isLookingAtApp()) showNotification(chat, msg);

    updateAttention();
    renderSidebar();

    if (activeChatId === chatId) {
        if (viewing && distanceFromBottom() >= 60) newWhileScrolled += 1;
        renderMessages('keep');
    }
}

// The contact reacts to one of your messages
function contactReact(chatId, msgId) {
    if (!navigator.onLine) return;
    const chat = getChat(chatId);
    const msg = findMsg(chat, msgId);
    if (!msg || msg.deleted || (msg.reactions && msg.reactions.them)) return;

    msg.reactions = Object.assign({}, msg.reactions, { them: CONTACT_REACTIONS[Math.floor(Math.random() * CONTACT_REACTIONS.length)] });
    saveData();
    if (activeChatId === chatId) renderMessages('keep');
}

// ------------------------------------------
// 10. POPOVER (message menu, reaction bar, dropdowns)
// ------------------------------------------
function hidePopover() {
    const pop = $('popover');
    pop.classList.add('hidden');
    pop.innerHTML = '';
}

function isPopoverOpen() { return !$('popover').classList.contains('hidden'); }

// opts: { anchor (element) | point {x,y}, alignRight, reactBar: {current, onPick, onMore}, items: [{label, icon, danger, action}] }
function showPopover(opts) {
    const pop = $('popover');
    pop.innerHTML = '';

    if (opts.reactBar) {
        const bar = document.createElement('div');
        bar.className = 'react-bar';
        QUICK_REACTIONS.forEach(emoji => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'react-btn' + (opts.reactBar.current === emoji ? ' chosen' : '');
            b.textContent = emoji;
            b.addEventListener('click', () => { hidePopover(); opts.reactBar.onPick(emoji); });
            bar.appendChild(b);
        });
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'react-btn more';
        more.textContent = '+';
        more.setAttribute('aria-label', 'More reactions');
        more.addEventListener('click', () => {
            const r = pop.getBoundingClientRect();
            hidePopover();
            opts.reactBar.onMore(r);
        });
        bar.appendChild(more);
        pop.appendChild(bar);
    }

    if (opts.items && opts.items.length) {
        const menu = document.createElement('div');
        menu.className = 'ctx-menu';
        opts.items.forEach(item => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'ctx-item' + (item.danger ? ' danger' : '');
            b.textContent = item.label;
            b.addEventListener('click', () => { hidePopover(); item.action(); });
            menu.appendChild(b);
        });
        pop.appendChild(menu);
    }

    // Measure first, then place it inside the viewport
    pop.style.left = '0px';
    pop.style.top = '0px';
    pop.classList.remove('hidden');
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const margin = 8;

    let left, top;
    if (opts.anchor) {
        const r = opts.anchor.getBoundingClientRect();
        left = opts.alignRight ? r.right - w : r.left;
        top = r.bottom + 4;
        if (top + h > window.innerHeight - margin) top = Math.max(margin, r.top - h - 4);
    } else {
        left = opts.point.x;
        top = opts.point.y;
        if (top + h > window.innerHeight - margin) top = Math.max(margin, opts.point.y - h);
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - h - margin));
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
}

// ------------------------------------------
// 11. MESSAGE MENU + ACTIONS
// ------------------------------------------
function canEdit(msg) {
    const ac = getActiveChat();
    return msg.sender === 'me' && !msg.deleted && !msg.forwarded && !msg.media && !msg.poll && !msg.contact && (Date.now() - msg.timestamp) <= EDIT_WINDOW_MS;
}

function messageMenuItems(chat, msg) {
    const id = msg.id;
    if (msg.deleted) {
        return [
            { label: 'Select', action: () => enterSelectMode(id) },
            { label: 'Delete', danger: true, action: () => openDeleteModal([id]) }
        ];
    }
    const items = [];
    if (msg.sender === 'me') items.push({ label: 'Message info', action: () => openInfoModal(id) });
    items.push({ label: 'Reply', action: () => startReply(id) });
    items.push({ label: 'Copy', action: () => copyMessages([id]) });
    if (canEdit(msg)) items.push({ label: 'Edit', action: () => startEdit(id) });
    items.push({ label: 'Forward', action: () => openForwardModal([id]) });
    items.push({ label: isPinned(chat, id) ? 'Unpin' : 'Pin', action: () => togglePin(id) });
    items.push({ label: msg.starred ? 'Unstar' : 'Star', action: () => toggleStar([id]) });
    items.push({ label: 'Select', action: () => enterSelectMode(id) });
    items.push({ label: 'Delete', danger: true, action: () => openDeleteModal([id]) });
    return items;
}

// anchor: the chevron button (or null when right-clicking, then `point` is used)
function openMessageMenu(id, anchor, point) {
    const chat = getActiveChat();
    const msg = findMsg(chat, id);
    if (!msg) return;

    showPopover({
        anchor: anchor || null,
        point: point || null,
        alignRight: msg.sender === 'me',
        reactBar: msg.deleted ? null : {
            current: msg.reactions && msg.reactions.me,
            onPick: (emoji) => toggleReaction(id, emoji),
            onMore: (rect) => openEmojiPicker({
                x: rect.left, y: rect.bottom + 6,
                onPick: (emoji) => { closeEmojiPicker(); toggleReaction(id, emoji); }
            })
        },
        items: messageMenuItems(chat, msg)
    });
}

// ---- reactions ----
function toggleReaction(id, emoji) {
    const chat = getActiveChat();
    const msg = findMsg(chat, id);
    if (!msg || msg.deleted) return;
    const reactions = Object.assign({}, msg.reactions);
    if (reactions.me === emoji) delete reactions.me; else reactions.me = emoji;
    msg.reactions = reactions;
    saveData();
    renderMessages('keep');
    if (chat.real) netSendCtl(chat, { op: 'react', target: id, emoji: reactions.me || '' });
}

// ---- star ----
function toggleStar(ids) {
    const chat = getActiveChat();
    const msgs = ids.map(id => findMsg(chat, id)).filter(m => m && !m.deleted);
    if (!msgs.length) return;
    const allStarred = msgs.every(m => m.starred);
    msgs.forEach(m => { m.starred = !allStarred; });
    saveData();
    exitSelectMode();
    renderMessages('keep');
    showToast(allStarred ? 'Removed from starred messages' : 'Added to starred messages');
}

// ---- reply ----
function startReply(id) {
    const chat = getActiveChat();
    if (!findMsg(chat, id)) return;
    composerMode = { type: 'reply', msgId: id };
    renderComposerBar();
    $('messageInput').focus();
}

// ---- edit ----
function startEdit(id) {
    const chat = getActiveChat();
    const msg = findMsg(chat, id);
    if (!msg || !canEdit(msg)) { showToast("You can't edit this message anymore"); return; }
    composerMode = { type: 'edit', msgId: id };
    const input = $('messageInput');
    input.value = msg.text;
    autoResizeInput();
    renderComposerBar();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
}

function commitEdit(chat, text) {
    const msg = findMsg(chat, composerMode.msgId);
    if (!msg || !canEdit(msg)) {
        showToast("You can't edit this message anymore");
        cancelComposerMode();
        return;
    }
    if (text !== msg.text) {
        msg.text = text;
        msg.edited = true;
        saveData();
        if (chat.real) netSendCtl(chat, { op: 'edit', target: msg.id, text });
    }
    $('messageInput').value = '';
    autoResizeInput();
    composerMode = null;
    renderComposerBar();
    renderMessages('keep');
    renderSidebar();
}

function cancelComposerMode() {
    if (!composerMode) return;
    if (composerMode.type === 'edit') {
        $('messageInput').value = '';
        autoResizeInput();
    }
    composerMode = null;
    renderComposerBar();
}

// The bar above the text box that shows what you're replying to / editing
function renderComposerBar() {
    const bar = $('composerBar');
    const container = $('messages');
    const wasBottom = distanceFromBottom() < 60;
    const chat = getActiveChat();
    const msg = composerMode && chat ? findMsg(chat, composerMode.msgId) : null;

    if (!composerMode || !msg) {
        composerMode = null;
        bar.classList.add('hidden');
        bar.innerHTML = '';
    } else {
        if (composerMode.type === 'reply') {
            bar.innerHTML =
                `<div class="composer-quote ${msg.sender === 'me' ? 'mine' : 'theirs'}">` +
                `<div class="quote-name">${escapeHtml(senderName(chat, msg))}</div>` +
                `<div class="quote-text">${escapeHtml(previewText(msg))}</div></div>` +
                `<button class="icon-btn" data-cancel aria-label="Cancel reply">✕</button>`;
        } else {
            bar.innerHTML =
                `<div class="composer-quote edit">` +
                `<div class="quote-name">Edit message</div>` +
                `<div class="quote-text">${escapeHtml(msg.text)}</div></div>` +
                `<button class="icon-btn" data-cancel aria-label="Cancel edit">✕</button>`;
        }
        bar.classList.remove('hidden');
    }

    if (wasBottom) container.scrollTop = container.scrollHeight;
    updateScrollButton();
}

// ---- copy ----
function copyToClipboard(text) {
    const fallback = () => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (e) { /* ignore */ }
        ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).catch(fallback);
    }
    fallback();
    return Promise.resolve();
}

function copyMessages(ids) {
    const chat = getActiveChat();
    const msgs = chat.messages.filter(m => ids.includes(m.id) && !m.deleted);
    if (!msgs.length) return;

    const text = msgs.length === 1
        ? (msgs[0].text || previewText(msgs[0]))
        : msgs.map(m => `[${formatTime(m.timestamp)}, ${formatDate(m.timestamp)}] ${senderName(chat, m)}: ${m.text || previewText(m)}`).join('\n');

    copyToClipboard(text).then(() => showToast('Copied'));
    exitSelectMode();
}

// ---- pin ----
const PIN_OPTIONS = [
    { label: '24 hours', ms: 24 * 3600 * 1000 },
    { label: '7 days', ms: 7 * 24 * 3600 * 1000 },
    { label: '30 days', ms: 30 * 24 * 3600 * 1000 }
];

// Active pins only: drops expired ones and ones whose message is gone/deleted
function activePins(chat) {
    const now = Date.now();
    const before = chat.pins.length;
    chat.pins = chat.pins.filter(p => {
        const m = findMsg(chat, p.id);
        return p.until > now && m && !m.deleted;
    });
    if (chat.pins.length !== before) saveData();
    return chat.pins;
}

function togglePin(id) {
    const chat = getActiveChat();
    if (isPinned(chat, id)) {
        chat.pins = chat.pins.filter(p => p.id !== id);
        saveData();
        renderMessages('keep');
        showToast('Unpinned');
        return;
    }

    let chosen = 1;
    const body = document.createElement('div');
    body.className = 'pin-options';
    PIN_OPTIONS.forEach((opt, i) => {
        const label = document.createElement('label');
        label.className = 'radio-row';
        label.innerHTML = `<input type="radio" name="pinDuration" value="${i}" ${i === 1 ? 'checked' : ''}><span>${opt.label}</span>`;
        label.querySelector('input').addEventListener('change', () => { chosen = i; });
        body.appendChild(label);
    });
    // 7 days is WhatsApp's default
    openModal({
        title: 'Choose how long your pin lasts',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Pin', kind: 'primary', onClick: () => doPin(id, PIN_OPTIONS[chosen].ms) }
        ]
    });
}

function doPin(id, ms) {
    const chat = getActiveChat();
    if (!chat || !findMsg(chat, id)) return;
    chat.pins.push({ id, until: Date.now() + ms });
    if (chat.pins.length > MAX_PINS) {
        chat.pins.shift();
        showToast(`You can pin up to ${MAX_PINS} messages. The oldest pin was replaced.`);
    } else {
        showToast('Pinned');
    }
    pinCycle[chat.id] = chat.pins.length - 1;
    saveData();
    renderMessages('keep');
}

function renderPinnedBar() {
    const bar = $('pinnedBar');
    const chat = getActiveChat();
    const pins = chat ? activePins(chat) : [];
    if (!pins.length) { bar.classList.add('hidden'); return; }

    let idx = pinCycle[chat.id] || 0;
    if (idx >= pins.length || idx < 0) idx = pins.length - 1;
    pinCycle[chat.id] = idx;

    const msg = findMsg(chat, pins[idx].id);
    $('pinnedLabel').textContent = pins.length > 1 ? `Pinned message (${idx + 1} of ${pins.length})` : 'Pinned message';
    $('pinnedSnippet').textContent = previewText(msg);
    bar.dataset.msgId = msg.id;
    bar.classList.remove('hidden');
}

// ---- delete ----
function openDeleteModal(ids) {
    const chat = getActiveChat();
    const msgs = chat.messages.filter(m => ids.includes(m.id));
    if (!msgs.length) return;

    const canEveryone = msgs.every(m => m.sender === 'me' && !m.deleted && (Date.now() - m.timestamp) <= DELETE_EVERYONE_MS);
    const buttons = [];
    if (canEveryone) buttons.push({ label: 'Delete for everyone', kind: 'danger', onClick: () => performDelete(ids, true) });
    buttons.push({ label: 'Delete for me', kind: 'danger', onClick: () => performDelete(ids, false) });
    buttons.push({ label: 'Cancel', kind: 'plain' });

    openModal({
        title: msgs.length === 1 ? 'Delete message?' : `Delete ${msgs.length} messages?`,
        body: null,
        stacked: true,
        buttons
    });
}

function performDelete(ids, everyone) {
    const chat = getActiveChat();
    if (!chat) return;

    ids.forEach(id => {
        const msg = findMsg(chat, id);
        if (!msg) return;
        if (everyone) {
            if (chat.real) netSendCtl(chat, { op: 'del', target: id });
            msg.deleted = true;
            msg.text = '';
            delete msg.media; delete msg.poll; delete msg.contact;
            msg.starred = false;
            msg.forwarded = false;
            msg.edited = false;
            delete msg.reactions;
            delete msg.replyTo;
        } else {
            chat.messages.splice(chat.messages.indexOf(msg), 1);
        }
        chat.pins = chat.pins.filter(p => p.id !== id);
        if (divider && divider.msgId === id) divider = null;
        if (composerMode && composerMode.msgId === id) cancelComposerMode();
    });

    saveData();
    exitSelectMode();
    renderMessages('keep');
    renderSidebar();
    showToast(ids.length === 1 ? 'Message deleted' : `${ids.length} messages deleted`);
}

// ---- forward ----
function openForwardModal(ids) {
    const source = getActiveChat();
    const msgs = source.messages.filter(m => ids.includes(m.id) && !m.deleted);
    if (!msgs.length) return;

    const picked = new Set();
    const body = document.createElement('div');
    body.className = 'forward-body';

    const search = document.createElement('input');
    search.className = 'modal-search';
    search.placeholder = 'Search';
    search.autocomplete = 'off';

    const list = document.createElement('div');
    list.className = 'forward-list';

    const sendBtnHolder = { btn: null };
    const updateSend = () => {
        if (sendBtnHolder.btn) {
            sendBtnHolder.btn.disabled = picked.size === 0;
            sendBtnHolder.btn.textContent = picked.size ? `Send (${picked.size})` : 'Send';
        }
    };

    const renderList = () => {
        const q = search.value.trim().toLowerCase();
        list.innerHTML = '';
        chats.filter(c => canSendTo(c) && c.name.toLowerCase().includes(q)).forEach(c => {
            const row = document.createElement('label');
            row.className = 'forward-row';
            row.innerHTML =
                `<input type="checkbox" value="${escapeHtml(c.id)}" ${picked.has(c.id) ? 'checked' : ''}>` +
                `<div class="avatar small">${escapeHtml(c.name.charAt(0).toUpperCase())}</div>` +
                `<span>${escapeHtml(c.name)}</span>`;
            row.querySelector('input').addEventListener('change', (e) => {
                if (e.target.checked) {
                    if (picked.size >= MAX_FORWARD_CHATS) {
                        e.target.checked = false;
                        showToast(`You can share with up to ${MAX_FORWARD_CHATS} chats`);
                        return;
                    }
                    picked.add(c.id);
                } else picked.delete(c.id);
                updateSend();
            });
            list.appendChild(row);
        });
        if (!list.children.length) list.innerHTML = '<div class="no-results">No chats found</div>';
    };
    search.addEventListener('input', renderList);
    renderList();

    body.appendChild(search);
    body.appendChild(list);

    openModal({
        title: msgs.length === 1 ? 'Forward message to' : `Forward ${msgs.length} messages to`,
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            {
                label: 'Send', kind: 'primary', disabled: true, keepOpen: false,
                ref: (btn) => { sendBtnHolder.btn = btn; },
                onClick: () => doForward(msgs, [...picked])
            }
        ]
    });
}

function doForward(msgs, chatIds) {
    let sentToActive = false;
    chatIds.forEach(chatId => {
        const target = getChat(chatId);
        if (!target || !canSendTo(target)) return;
        msgs.forEach((m, i) => {
            const copy = {
                id: newId(),
                text: m.text,
                sender: 'me',
                timestamp: Date.now() + i, // keeps the order stable
                status: 'pending',
                forwarded: true
            };
            if (m.media) copy.media = JSON.parse(JSON.stringify(m.media)); // blobs are shared by id
            if (m.contact) copy.contact = { ...m.contact };
            if (m.poll) copy.poll = { ...m.poll, options: m.poll.options.map(o => ({ id: o.id, text: o.text, voters: [] })) };
            const expires = expiryFor(target, copy.timestamp);
            if (expires) copy.expiresAt = expires;
            target.messages.push(copy);
            target.hidden = false;
            target.archived = false;
            touchChat(target, copy.timestamp);
            dispatchMessage(target.id, copy.id, { reply: false });
        });
        if (chatId === activeChatId) sentToActive = true;
    });

    saveData();
    exitSelectMode();
    renderSidebar();
    if (sentToActive) renderMessages('bottom');
    playSound('out');
    showToast(msgs.length === 1 ? 'Message forwarded' : 'Messages forwarded');
}

// ---- message info ----
function openInfoModal(id) {
    const chat = getActiveChat();
    const msg = findMsg(chat, id);
    if (!msg || msg.sender !== 'me') return;
    if (isGroup(chat)) { openGroupMessageInfo(chat, msg); return; }

    const fmt = (ts) => {
        if (!ts) return '—';
        const s = formatLastSeen(ts);
        return s.charAt(0).toUpperCase() + s.slice(1);
    };

    const body = document.createElement('div');
    body.className = 'info-body';
    body.innerHTML =
        `<div class="info-preview"><div class="message-bubble outgoing tail info-bubble">` +
        `<span class="msg-text">${escapeHtml(previewText(msg))}</span></div></div>` +
        `<div class="info-row"><span class="info-label"><span class="ticks read">${tickIcon('read')}</span> Read</span><span>${msg.status === 'read' ? fmt(msg.readAt) : '—'}</span></div>` +
        `<div class="info-row"><span class="info-label"><span class="ticks delivered">${tickIcon('delivered')}</span> Delivered</span><span>${STATUS_ORDER[msg.status] >= 2 ? fmt(msg.deliveredAt) : '—'}</span></div>` +
        `<div class="info-row"><span class="info-label">Sent</span><span>${msg.status === 'pending' ? 'Not sent yet' : fmt(msg.timestamp)}</span></div>`;

    openModal({ title: 'Message info', body, buttons: [{ label: 'Close', kind: 'plain' }] });
}

// ------------------------------------------
// 12. SELECT MODE (multi-select)
// ------------------------------------------
function orderedSelected(chat) {
    return chat.messages.filter(m => selectedIds.has(m.id));
}

function enterSelectMode(id) {
    hidePopover();
    selectMode = true;
    selectedIds.clear();
    if (id) selectedIds.add(id);
    $('messages').classList.add('select-mode');
    $('chatHeader').classList.add('hidden');
    $('selectHeader').classList.remove('hidden');
    document.querySelectorAll('#messages .message-bubble').forEach(b => {
        b.classList.toggle('selected', selectedIds.has(b.dataset.msgId));
    });
    updateSelectHeader();
}

function exitSelectMode() {
    if (!selectMode) return;
    selectMode = false;
    selectedIds.clear();
    $('messages').classList.remove('select-mode');
    $('selectHeader').classList.add('hidden');
    $('chatHeader').classList.remove('hidden');
    document.querySelectorAll('#messages .message-bubble.selected').forEach(b => b.classList.remove('selected'));
}

function toggleSelect(id) {
    if (selectedIds.has(id)) selectedIds.delete(id); else selectedIds.add(id);
    const el = document.querySelector(`#messages [data-msg-id="${id}"]`);
    if (el) el.classList.toggle('selected', selectedIds.has(id));
    updateSelectHeader();
}

function updateSelectHeader() {
    const chat = getActiveChat();
    if (!chat) return;
    // Drop selections that no longer exist
    [...selectedIds].forEach(id => { if (!findMsg(chat, id)) selectedIds.delete(id); });

    const sel = orderedSelected(chat);
    const hasDeleted = sel.some(m => m.deleted);
    $('selCount').textContent = `${sel.length} selected`;
    $('selStar').disabled = !sel.length || hasDeleted;
    $('selCopy').disabled = !sel.length || hasDeleted;
    $('selForward').disabled = !sel.length || hasDeleted;
    $('selDelete').disabled = !sel.length;
}

// ------------------------------------------
// 12b. CHAT ACTIONS (archive, mute, pin, block, clear, delete, export)
// ------------------------------------------
function afterChatChange(chat) {
    if (chat.real && isGroup(chat)) rgPublishSoon(chat);   // real groups: tell the other members
    refreshInfoDrawer();
    saveData();
    renderSidebar();
    updateAttention();
    if (chat.id === activeChatId) {
        renderHeaderName(chat);
        renderHeaderStatus();
        renderComposerState();
    }
}

function toggleArchive(id) {
    const chat = getChat(id);
    if (!chat) return;
    chat.archived = !chat.archived;
    if (chat.archived) chat.pinnedAt = null; // archived chats can't stay pinned
    afterChatChange(chat);
    showToast(chat.archived ? 'Chat archived' : 'Chat unarchived');
}

function togglePinChat(id) {
    const chat = getChat(id);
    if (!chat) return;
    if (chat.pinnedAt) {
        chat.pinnedAt = null;
        showToast('Chat unpinned');
    } else {
        if (chats.filter(c => c.pinnedAt && !c.hidden).length >= MAX_PINNED_CHATS) {
            showToast(`You can only pin up to ${MAX_PINNED_CHATS} chats`);
            return;
        }
        chat.pinnedAt = Date.now();
        showToast('Chat pinned');
    }
    afterChatChange(chat);
}

function toggleMarkUnread(id) {
    const chat = getChat(id);
    if (!chat) return;
    if (isUnreadChat(chat)) { chat.unread = 0; chat.markedUnread = false; }
    else chat.markedUnread = true;
    afterChatChange(chat);
}

function toggleFavourite(id) {
    const chat = getChat(id);
    if (!chat) return;
    chat.favourite = !chat.favourite;
    afterChatChange(chat);
    showToast(chat.favourite ? 'Added to favourites' : 'Removed from favourites');
}

function openMuteModal(id) {
    const chat = getChat(id);
    if (!chat) return;
    let chosen = 0;
    const body = document.createElement('div');
    const note = document.createElement('p');
    note.className = 'modal-text';
    note.textContent = "Muted chats won't make a sound or show desktop notifications.";
    body.appendChild(note);
    MUTE_OPTIONS.forEach((opt, i) => {
        const label = document.createElement('label');
        label.className = 'radio-row';
        label.innerHTML = `<input type="radio" name="muteDuration" ${i === 0 ? 'checked' : ''}><span>${opt.label}</span>`;
        label.querySelector('input').addEventListener('change', () => { chosen = i; });
        body.appendChild(label);
    });
    openModal({
        title: `Mute notifications from ${chat.name}?`,
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Mute', kind: 'primary', onClick: () => setMute(id, MUTE_OPTIONS[chosen].ms) }
        ]
    });
}

function setMute(id, ms) {
    const chat = getChat(id);
    if (!chat) return;
    chat.mutedUntil = ms === 'always' ? 'always' : Date.now() + ms;
    afterChatChange(chat);
    showToast('Notifications muted');
}

function unmuteChat(id) {
    const chat = getChat(id);
    if (!chat) return;
    chat.mutedUntil = null;
    afterChatChange(chat);
    showToast('Notifications unmuted');
}

function toggleBlock(id) {
    const chat = getChat(id);
    if (!chat) return;
    if (chat.blocked) {
        chat.blocked = false;
        netPushBlocks();
        afterChatChange(chat);
        showToast(`${chat.name} unblocked`);
        return;
    }
    const body = document.createElement('p');
    body.className = 'modal-text';
    body.textContent = "Blocked contacts can't message you, and you won't see their status. You can unblock them any time.";
    openModal({
        title: `Block ${chat.name}?`,
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Block', kind: 'danger', onClick: () => doBlock(id) }
        ]
    });
}

function doBlock(id) {
    const chat = getChat(id);
    if (!chat) return;
    chat.blocked = true;
    netPushBlocks();
    replyPending.delete(id);
    onlineUntil[id] = 0;
    setTyping(id, false);
    afterChatChange(chat);
    showToast(`${chat.name} blocked`);
}

function openClearModal(id) {
    const chat = getChat(id);
    if (!chat) return;
    const body = document.createElement('div');
    body.innerHTML =
        '<p class="modal-text">All messages in this chat will be removed from this device.</p>' +
        '<label class="check-row"><input type="checkbox"><span>Also delete starred messages</span></label>';
    openModal({
        title: 'Clear this chat?',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Clear chat', kind: 'danger', onClick: () => performClear(id, body.querySelector('input').checked) }
        ]
    });
}

function performClear(id, deleteStarred) {
    const chat = getChat(id);
    if (!chat) return;
    chat.messages = deleteStarred ? [] : chat.messages.filter(m => m.starred && !m.deleted);
    chat.pins = chat.pins.filter(p => chat.messages.some(m => m.id === p.id));
    chat.unread = 0;
    chat.markedUnread = false;
    if (divider && divider.chatId === id) divider = null;
    if (id === activeChatId) {
        composerMode = null;
        renderComposerBar();
        renderMessages('bottom');
    }
    afterChatChange(chat);
    showToast('Chat cleared');
}

function openDeleteChatModal(id) {
    const chat = getChat(id);
    if (!chat) return;
    const body = document.createElement('p');
    body.className = 'modal-text';
    body.textContent = 'Messages will be removed from this device and the chat will leave your list. You can start a new chat from the search box.';
    openModal({
        title: `Delete chat with ${chat.name}?`,
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Delete chat', kind: 'danger', onClick: () => performDeleteChat(id) }
        ]
    });
}

function performDeleteChat(id) {
    const chat = getChat(id);
    if (!chat) return;
    if (isGroup(chat)) { // groups are removed completely
        chats.splice(chats.indexOf(chat), 1);
        if (id === activeChatId) closeChat();
        saveData(); renderSidebar(); updateAttention();
        showToast('Group deleted');
        return;
    }
    chat.messages = [];
    chat.pins = [];
    chat.unread = 0;
    chat.markedUnread = false;
    chat.pinnedAt = null;
    chat.archived = false;
    chat.mutedUntil = null;
    chat.hidden = true; // gone from the list, still findable as a contact
    replyPending.delete(id);
    setTyping(id, false);
    if (id === activeChatId) closeChat();
    afterChatChange(chat);
    showToast('Chat deleted');
}

// Downloads the conversation as a .txt file
function exportChat(id) {
    const chat = getChat(id);
    if (!chat) return;
    const lines = chat.messages.map(m => {
        const stamp = `${formatDate(m.timestamp)}, ${formatTime(m.timestamp)}`;
        if (m.type === 'system') return `${stamp} - ${m.text}`;
        const who = senderLabel(chat, m);
        const body = m.deleted ? (m.sender === 'me' ? 'You deleted this message' : 'This message was deleted') : (m.text || previewText(m));
        return `${stamp} - ${who}: ${body}`;
    });
    if (!lines.length) { showToast('Nothing to export'); return; }

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DUBI chat with ${chat.name.replace(/[\\/:*?"<>|]/g, '')}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Chat exported');
}

// ---- the menus ----
function chatRowMenuItems(chat) {
    const id = chat.id;
    const items = [];
    items.push({ label: chat.archived ? 'Unarchive chat' : 'Archive chat', action: () => toggleArchive(id) });
    items.push(isMuted(chat)
        ? { label: 'Unmute notifications', action: () => unmuteChat(id) }
        : { label: 'Mute notifications', action: () => openMuteModal(id) });
    if (!chat.archived) items.push({ label: chat.pinnedAt ? 'Unpin chat' : 'Pin chat', action: () => togglePinChat(id) });
    items.push({ label: isUnreadChat(chat) ? 'Mark as read' : 'Mark as unread', action: () => toggleMarkUnread(id) });
    items.push({ label: chat.favourite ? 'Remove from favourites' : 'Add to favourites', action: () => toggleFavourite(id) });
    items.push({ label: chat.blocked ? 'Unblock' : 'Block', action: () => toggleBlock(id) });
    items.push({ label: 'Export chat', action: () => exportChat(id) });
    items.push({ label: 'Clear chat', action: () => openClearModal(id) });
    items.push({ label: 'Delete chat', danger: true, action: () => openDeleteChatModal(id) });
    return groupAdjustMenu(chat, items);
}

function headerMenuItems(chat) {
    const id = chat.id;
    return groupAdjustMenu(chat, [
        { label: 'Select messages', action: () => enterSelectMode(null) },
        isMuted(chat)
            ? { label: 'Unmute notifications', action: () => unmuteChat(id) }
            : { label: 'Mute notifications', action: () => openMuteModal(id) },
        { label: 'Disappearing messages', action: () => openDisappearingModal(id) },
        { label: chat.favourite ? 'Remove from favourites' : 'Add to favourites', action: () => toggleFavourite(id) },
        { label: chat.blocked ? 'Unblock' : 'Block', action: () => toggleBlock(id) },
        { label: 'Export chat', action: () => exportChat(id) },
        { label: 'Clear chat', action: () => openClearModal(id) },
        { label: 'Delete chat', danger: true, action: () => openDeleteChatModal(id) },
        { label: 'Close chat', action: closeChat }
    ]);
}

function openChatRowMenu(id, anchor, point) {
    const chat = getChat(id);
    if (!chat) return;
    showPopover({ anchor: anchor || null, point: point || null, alignRight: !!anchor, items: chatRowMenuItems(chat) });
}

// ---- disappearing messages ----
function expiryFor(chat, ts) {
    return chat.disappearing ? ts + chat.disappearing * 1000 * DISAPPEAR_TIME_SCALE : undefined;
}

function openDisappearingModal(id) {
    const chat = getChat(id);
    if (!chat) return;
    let chosen = DISAPPEAR_OPTIONS.findIndex(o => o.secs === chat.disappearing);
    if (chosen < 0) chosen = 0;

    const body = document.createElement('div');
    const note = document.createElement('p');
    note.className = 'modal-text';
    note.textContent = 'Make messages in this chat disappear. New messages will be removed after the time you choose. Messages already sent are not changed.';
    body.appendChild(note);
    DISAPPEAR_OPTIONS.forEach((opt, i) => {
        const label = document.createElement('label');
        label.className = 'radio-row';
        label.innerHTML = `<input type="radio" name="disappear" ${i === chosen ? 'checked' : ''}><span>${opt.label}</span>`;
        label.querySelector('input').addEventListener('change', () => { chosen = i; });
        body.appendChild(label);
    });
    openModal({
        title: 'Disappearing messages',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Save', kind: 'primary', onClick: () => setDisappearing(id, DISAPPEAR_OPTIONS[chosen].secs) }
        ]
    });
}

function setDisappearing(id, secs) {
    const chat = getChat(id);
    if (!chat || chat.disappearing === secs) return;
    chat.disappearing = secs;
    const label = DISAPPEAR_OPTIONS.find(o => o.secs === secs).label;
    addSystemMessage(chat, secs
        ? `You turned on disappearing messages. New messages will disappear from this chat after ${label}.`
        : 'You turned off disappearing messages.');
    afterChatChange(chat);
}

function addSystemMessage(chat, text) {
    const msg = { id: newId(), type: 'system', sender: 'system', text, timestamp: Date.now(), status: 'read' };
    chat.messages.push(msg);
    chat.hidden = false;
    touchChat(chat, msg.timestamp);
    saveData();
    if (chat.id === activeChatId) renderMessages('bottom');
    renderSidebar();
}

// Removes messages whose timer ran out
function purgeExpired() {
    const now = Date.now();
    let any = false;
    let activeChanged = false;
    chats.forEach(chat => {
        const before = chat.messages.length;
        if (!before) return;
        chat.messages = chat.messages.filter(m => {
            if (!m.expiresAt || m.expiresAt > now) return true;
            if (m.sender === 'them' && chat.unread > 0) chat.unread -= 1;
            return false;
        });
        if (chat.messages.length !== before) {
            any = true;
            if (chat.id === activeChatId) activeChanged = true;
            chat.pins = chat.pins.filter(p => chat.messages.some(m => m.id === p.id));
        }
    });
    if (!any) return;
    saveData();
    renderSidebar();
    updateAttention();
    if (activeChanged) renderMessages('keep');
}

// ---- long chats: draw only the newest messages ----
function loadOlder() {
    const chat = getActiveChat();
    if (!chat || loadingOlder || chat.messages.length <= renderLimit) return;
    loadingOlder = true;
    const c = $('messages');
    const prevHeight = c.scrollHeight;
    const prevTop = c.scrollTop;
    renderLimit += RENDER_PAGE;
    renderMessages('keep');
    c.scrollTop = prevTop + (c.scrollHeight - prevHeight); // keep what you were reading in place
    loadingOlder = false;
}

// Makes sure a (possibly old) message is actually in the DOM before we scroll to it
function ensureRendered(id) {
    const chat = getActiveChat();
    if (!chat) return;
    const idx = chat.messages.findIndex(m => m.id === id);
    if (idx < 0) return;
    const needed = chat.messages.length - idx + 10;
    if (needed > renderLimit) {
        renderLimit = needed;
        renderMessages('keep');
    }
}

// ---- search inside the open chat ----
function openInChatSearch() {
    if (!getActiveChat()) return;
    $('searchDrawer').classList.remove('hidden');
    const input = $('inChatSearchInput');
    input.focus();
    input.select();
    runInChatSearch();
}

function closeInChatSearch() {
    const drawer = $('searchDrawer');
    if (drawer.classList.contains('hidden') && !inChatQuery) return;
    drawer.classList.add('hidden');
    $('inChatSearchInput').value = '';
    inChatQuery = '';
    inChatHits = [];
    inChatIndex = -1;
    if (getActiveChat()) renderMessages('keep');
}

function runInChatSearch() {
    const chat = getActiveChat();
    const q = $('inChatSearchInput').value.trim();
    const box = $('inChatResults');
    inChatQuery = q;
    inChatHits = [];
    inChatIndex = -1;

    if (!chat || !q) {
        box.innerHTML = '<div class="drawer-hint">Search for messages in this chat.</div>';
        $('inChatCount').textContent = '';
        renderMessages('keep');
        return;
    }

    const ql = q.toLowerCase();
    inChatHits = chat.messages
        .filter(m => m.type !== 'system' && !m.deleted && m.text.toLowerCase().includes(ql))
        .reverse(); // newest first

    $('inChatCount').textContent = inChatHits.length ? `${inChatHits.length} result${inChatHits.length === 1 ? '' : 's'}` : '';
    box.innerHTML = inChatHits.length
        ? inChatHits.map((m, i) =>
            `<div class="hit-row" data-index="${i}"><div class="hit-date">${formatSidebarTime(m.timestamp)}</div>` +
            `<div class="hit-text">${m.sender === 'me' ? 'You: ' : ''}${snippetHtml(m.text, q)}</div></div>`).join('')
        : `<div class="drawer-hint">No messages found for "${escapeHtml(q)}"</div>`;

    renderMessages('keep'); // draws the yellow highlights
    if (inChatHits.length) focusHit(0);
}

function focusHit(i) {
    if (i < 0 || i >= inChatHits.length) return;
    inChatIndex = i;
    $('inChatResults').querySelectorAll('.hit-row').forEach(r => r.classList.toggle('current', Number(r.dataset.index) === i));
    scrollToMessage(inChatHits[i].id);
}

function stepHit(dir) {
    if (!inChatHits.length) return;
    const next = inChatIndex < 0 ? 0 : (inChatIndex + dir + inChatHits.length) % inChatHits.length;
    focusHit(next);
    const row = $('inChatResults').querySelector(`.hit-row[data-index="${next}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
}

// Click on a message in the sidebar search results
function openSearchHit(chatId, msgId) {
    if (activeChatId !== chatId) openChat(chatId);
    setTimeout(() => scrollToMessage(msgId), 60);
}

// ------------------------------------------
// 13. STARRED MESSAGES PANEL
// ------------------------------------------
function openStarred() {
    const items = [];
    chats.forEach(c => c.messages.forEach(m => { if (m.starred && !m.deleted) items.push({ chat: c, msg: m }); }));
    items.sort((a, b) => b.msg.timestamp - a.msg.timestamp);

    const list = $('starredList');
    if (!items.length) {
        list.innerHTML = '<div class="starred-empty"><div class="empty-icon small">⭐</div>' +
            '<p>No starred messages</p><span>Hover a message, open its menu and choose Star to find it here later.</span></div>';
    } else {
        list.innerHTML = items.map(({ chat, msg }) => `
            <div class="starred-item" data-chat="${escapeHtml(chat.id)}" data-msg="${escapeHtml(msg.id)}">
                <div class="starred-head">
                    <span class="starred-from">${msg.sender === 'me' ? 'You' : escapeHtml(chat.name)} › ${msg.sender === 'me' ? escapeHtml(chat.name) : 'You'}</span>
                    <span class="starred-date">${formatSidebarTime(msg.timestamp)}</span>
                </div>
                <div class="starred-bubble ${msg.sender === 'me' ? 'outgoing' : 'incoming'}">${escapeHtml(previewText(msg))}</div>
            </div>`).join('');
    }
    $('starredPanel').classList.remove('hidden');
}

function closeStarred() {
    $('starredPanel').classList.add('hidden');
}

// ------------------------------------------
// 14. MODAL + TOAST
// ------------------------------------------
function isModalOpen() { return !$('modalOverlay').classList.contains('hidden'); }

// opts: { title, body (Element|null), buttons:[{label, kind, onClick, disabled, ref}], stacked }
function openModal(opts) {
    const modal = $('modal');
    modal.innerHTML = '';
    modal.classList.toggle('stacked', !!opts.stacked);

    const title = document.createElement('h3');
    title.className = 'modal-title';
    title.textContent = opts.title;
    modal.appendChild(title);

    if (opts.body) modal.appendChild(opts.body);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    opts.buttons.forEach(def => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'modal-btn ' + (def.kind || 'plain');
        b.textContent = def.label;
        if (def.disabled) b.disabled = true;
        b.addEventListener('click', () => {
            closeModal();
            if (def.onClick) def.onClick();
        });
        if (def.ref) def.ref(b);
        actions.appendChild(b);
    });
    modal.appendChild(actions);

    $('modalOverlay').classList.remove('hidden');
    const first = modal.querySelector('input, .modal-btn.primary, .modal-btn');
    if (first) first.focus();
}

function closeModal() {
    $('modalOverlay').classList.add('hidden');
    $('modal').innerHTML = '';
}

// ------------------------------------------
// 15. EMOJI PICKER
// ------------------------------------------
// Each entry is "emoji keywords", entries separated by |
const EMOJI_CATEGORIES = [
    { name: 'Smileys', icon: '😀', items: '😀 grin smile happy|😃 smile happy|😄 laugh happy|😁 beam grin|😆 laughing|😅 sweat nervous|🤣 rofl lol laughing|😂 joy tears lol|🙂 slight smile|😉 wink|😊 blush happy|😇 angel halo|🥰 love hearts|😍 heart eyes love|🤩 star struck wow|😘 kiss|😋 yum tasty|😛 tongue|😜 crazy wink|🤪 zany|🤔 thinking hmm|🤐 zipper quiet|😐 neutral|😑 expressionless|😶 silent|😏 smirk|😒 unamused|🙄 eye roll|😬 grimace|😌 relieved|😔 pensive sad|😴 sleep tired|🤒 sick|🤕 hurt|🤢 nauseated|🤮 vomit|🥵 hot|🥶 cold|😎 cool sunglasses|🤓 nerd|😕 confused|😟 worried|😮 surprised wow|😲 astonished|😳 flushed|🥺 pleading|😢 cry sad|😭 sob crying|😱 scream scared|😖 confounded|😞 disappointed|😤 triumph|😡 angry|😠 mad|🤬 cursing|😈 devil|💀 skull dead|💩 poop|🤡 clown|👻 ghost|👽 alien|🤖 robot' },
    { name: 'Gestures', icon: '👍', items: '👍 thumbs up like yes good|👎 thumbs down dislike no|👌 ok perfect|✌️ peace victory|🤞 fingers crossed luck|🤟 love you|🤘 rock|🤙 call me|👈 left|👉 right|👆 up|👇 down|☝️ point up|✋ hand stop high five|🖐️ hand|👋 wave hi bye hello|👏 clap applause|🙌 raised hands praise|🤝 handshake deal|🙏 pray thanks please|💪 muscle strong flex|🫶 heart hands|✍️ writing|💅 nails|🤳 selfie|👀 eyes look|🧠 brain smart' },
    { name: 'Hearts & symbols', icon: '❤️', items: '❤️ red heart love|🧡 orange heart|💛 yellow heart|💚 green heart|💙 blue heart|💜 purple heart|🖤 black heart|🤍 white heart|💔 broken heart|❣️ heart exclamation|💕 two hearts|💞 revolving hearts|💓 beating heart|💗 growing heart|💖 sparkling heart|💘 cupid arrow|💝 gift heart|💯 hundred perfect|💢 anger|💥 boom collision|💫 dizzy|💦 sweat drops water|💨 dash wind|🔥 fire hot lit|✨ sparkles shine|⭐ star|🌟 glowing star|🎉 party tada celebrate|🎊 confetti|✅ check done yes|❌ cross no wrong|❗ exclamation|❓ question|⚠️ warning|🚫 prohibited no|➕ plus|➖ minus' },
    { name: 'Animals', icon: '🐶', items: '🐶 dog puppy|🐱 cat kitten|🐭 mouse|🐹 hamster|🐰 rabbit bunny|🦊 fox|🐻 bear|🐼 panda|🐨 koala|🐯 tiger|🦁 lion|🐮 cow|🐷 pig|🐸 frog|🐵 monkey|🐔 chicken|🐧 penguin|🐦 bird|🦅 eagle|🦉 owl|🐴 horse|🦄 unicorn|🐝 bee|🦋 butterfly|🐢 turtle|🐍 snake|🐙 octopus|🐬 dolphin|🐳 whale|🦈 shark|🌹 rose flower|🌻 sunflower|🌴 palm tree|🌵 cactus|🍀 clover luck' },
    { name: 'Food', icon: '🍕', items: '🍎 apple|🍌 banana|🍉 watermelon|🍇 grapes|🍓 strawberry|🍍 pineapple|🥭 mango|🍅 tomato|🥑 avocado|🌽 corn|🍞 bread|🧀 cheese|🍔 burger|🍟 fries chips|🍕 pizza|🌭 hotdog|🌮 taco|🍗 chicken leg|🍖 meat|🍚 rice|🍜 noodles|🍝 spaghetti pasta|🍣 sushi|🍩 donut|🍪 cookie|🎂 cake birthday|🍫 chocolate|🍿 popcorn|☕ coffee|🍵 tea|🍺 beer|🥤 soda drink|🍷 wine' },
    { name: 'Activities & travel', icon: '⚽', items: '⚽ football soccer|🏀 basketball|🏈 american football|🎾 tennis|🏐 volleyball|🎮 game controller|🎧 headphones music|🎤 microphone sing|🎬 movie clapper|🎵 music note|🏆 trophy win|🥇 gold medal first|🚗 car|🚕 taxi|🚌 bus matatu|🏍️ motorbike bike boda|🚲 bicycle|✈️ plane flight|🚀 rocket|🏠 house home|🏫 school|🌍 earth world|🌙 moon night|☀️ sun|⛅ cloud|🌧️ rain|⚡ lightning|❄️ snow' },
    { name: 'Objects', icon: '💡', items: '📱 phone mobile|💻 laptop computer|⌨️ keyboard|🖥️ desktop computer|📷 camera|📚 books|📖 book|✏️ pencil|📎 paperclip|📌 pin|🔑 key|🔒 lock|💡 idea bulb|🔋 battery|💰 money bag|💵 cash dollar|🎁 gift present|🛒 cart shopping|⏰ alarm clock|⌛ hourglass|🔔 bell|📢 loudspeaker|🔍 search magnifier|🧾 receipt|📅 calendar|📝 memo note' }
];

let emojiCategory = 0;
let pickerOnPick = null;
let pickerKeepOpen = false;

function parseEmojiItems(str) {
    return str.split('|').map(s => {
        const i = s.indexOf(' ');
        return { emoji: s.slice(0, i), keywords: s.slice(i + 1) };
    });
}

function getRecentEmojis() {
    try { return JSON.parse(safeGet(RECENT_EMOJI_KEY)) || []; } catch (e) { return []; }
}

function addRecentEmoji(emoji) {
    const list = getRecentEmojis().filter(e => e !== emoji);
    list.unshift(emoji);
    safeSet(RECENT_EMOJI_KEY, JSON.stringify(list.slice(0, 24)));
}

function pickerCategories() {
    const recents = getRecentEmojis();
    const cats = EMOJI_CATEGORIES.map(c => ({ name: c.name, icon: c.icon, list: parseEmojiItems(c.items) }));
    if (recents.length) cats.unshift({ name: 'Recent', icon: '🕘', list: recents.map(e => ({ emoji: e, keywords: '' })) });
    return cats;
}

function renderEmojiPicker() {
    const cats = pickerCategories();
    if (emojiCategory >= cats.length) emojiCategory = 0;
    const query = $('emojiSearch').value.trim().toLowerCase();

    const tabs = $('emojiTabs');
    tabs.innerHTML = '';
    tabs.classList.toggle('dim', !!query);
    cats.forEach((c, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-tab' + (i === emojiCategory && !query ? ' active' : '');
        b.textContent = c.icon;
        b.title = c.name;
        b.addEventListener('click', () => { $('emojiSearch').value = ''; emojiCategory = i; renderEmojiPicker(); });
        tabs.appendChild(b);
    });

    let list;
    if (query) {
        const seen = new Set();
        list = [];
        cats.forEach(c => c.list.forEach(item => {
            if (!seen.has(item.emoji) && (item.keywords.toLowerCase().includes(query) || item.emoji === query)) {
                seen.add(item.emoji);
                list.push(item);
            }
        }));
    } else {
        list = cats[emojiCategory].list;
    }

    const grid = $('emojiGrid');
    grid.innerHTML = '';
    if (!list.length) {
        grid.innerHTML = '<div class="emoji-empty">No emoji found</div>';
        return;
    }
    list.forEach(item => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'emoji-item';
        b.textContent = item.emoji;
        b.addEventListener('click', () => {
            addRecentEmoji(item.emoji);
            if (pickerOnPick) pickerOnPick(item.emoji);
            if (!pickerKeepOpen) closeEmojiPicker();
        });
        grid.appendChild(b);
    });
}

// opts: { x, y, above (element to sit above), onPick, keepOpen }
function openEmojiPicker(opts) {
    const picker = $('emojiPicker');
    pickerOnPick = opts.onPick;
    pickerKeepOpen = !!opts.keepOpen;
    $('emojiSearch').value = '';
    emojiCategory = getRecentEmojis().length ? 0 : 0;
    renderEmojiPicker();

    picker.style.left = '0px';
    picker.style.top = '0px';
    picker.classList.remove('hidden');
    const w = picker.offsetWidth, h = picker.offsetHeight;
    const margin = 8;
    let left, top;
    if (opts.above) {
        const r = opts.above.getBoundingClientRect();
        left = r.left;
        top = r.top - h - 8;
    } else {
        left = opts.x;
        top = opts.y;
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - h - margin));
    picker.style.left = left + 'px';
    picker.style.top = top + 'px';
    $('emojiSearch').focus();
}

function closeEmojiPicker() {
    $('emojiPicker').classList.add('hidden');
    pickerOnPick = null;
}

function isEmojiPickerOpen() { return !$('emojiPicker').classList.contains('hidden'); }

function insertAtCaret(text) {
    const el = $('messageInput');
    const s = el.selectionStart, e = el.selectionEnd;
    el.value = el.value.slice(0, s) + text + el.value.slice(e);
    const pos = s + text.length;
    el.focus();
    el.setSelectionRange(pos, pos);
    autoResizeInput();
}

// ------------------------------------------
// 16. TEXTAREA (auto-grow, Enter / Shift+Enter)
// ------------------------------------------
function autoResizeInput() {
    const input = $('messageInput');
    input.style.height = 'auto';
    input.style.height = Math.max(44, Math.min(input.scrollHeight, 120)) + 'px';   // 44 floor: a hidden panel reports scrollHeight 0
}

// ------------------------------------------
// 17. TAB SWITCHING (Chats / Status / Calls)
// ------------------------------------------
function switchTab(tabName) {
    document.body.dataset.tab = tabName;     // the floating new-chat button only shows on Chats
    const lists = { chats: 'chatList', status: 'statusList', calls: 'callsList' };
    Object.keys(lists).forEach(name => {
        $('tab-' + name).classList.toggle('active', name === tabName);
        $(lists[name]).classList.toggle('active-list', name === tabName);
    });
    renderFilterBar();
    if (tabName === 'status') renderStatusList();
    callsTabChanged(tabName); // calls.js: right pane switches to the call card on the Calls tab
    syncMobileView();
}

// ------------------------------------------
// 18. CONNECTION + "OPEN IN ANOTHER WINDOW"
// ------------------------------------------
function updateConnectionUI() {
    $('offlineBanner').classList.toggle('hidden', navigator.onLine);
}

function onWentOffline() {
    updateConnectionUI();
    typingChats.clear();
    renderSidebar();
    renderHeaderStatus();
}

function onBackOnline() {
    updateConnectionUI();
    flushPending();
}

function lockThisTab() {
    isActiveTab = false;
    replyPending.clear();
    typingChats.clear();
    hidePopover();
    closeEmojiPicker();
    closeModal();
    $('lockOverlay').classList.remove('hidden');
}

function useHere() {
    if (channel) channel.postMessage({ type: 'claim', id: TAB_ID }); // tell the other tab to lock
    isActiveTab = true;
    $('lockOverlay').classList.add('hidden');
    loadData(); // the other tab may have changed things while we were locked
    renderAll();
    flushPending();
}

function setupTabChannel() {
    try { channel = new BroadcastChannel('dubi-tabs'); } catch (e) { return; }

    channel.onmessage = (e) => {
        const d = e.data || {};
        if (d.id === TAB_ID) return;
        if (d.type === 'hello' && isActiveTab) channel.postMessage({ type: 'present', id: TAB_ID });
        if (d.type === 'present' && Date.now() - BOOT_TIME < 1500) lockThisTab(); // newest tab loses
        if (d.type === 'claim' && isActiveTab) lockThisTab();
    };

    channel.postMessage({ type: 'hello', id: TAB_ID });
}

// ------------------------------------------
// 19. FULL REDRAW + MENUS + INIT
// ------------------------------------------
function renderAll() {
    renderSidebar();
    const chat = getActiveChat();
    if (chat) {
        showPanel(chat);
        renderMessages('bottom');
    } else {
        activeChatId = null;
        divider = null;
        $('chatPanel').classList.add('hidden');
        $('emptyState').classList.remove('hidden');
    }
    syncMobileView();
    updateAttention();
    updateConnectionUI();
    updateNotifBanner();
}

// Coming back to the tab counts as reading the open chat
function markViewedIfLooking() {
    const chat = getActiveChat();
    netChatViewed(chat);
    if (chat && chat.unread > 0 && isLookingAtApp()) {
        chat.unread = 0;
        saveData();
        renderSidebar();
        updateAttention();
    }
}

// Escape closes the top-most thing first (like WhatsApp Web)
function handleEscape() {
    if (statusEscape()) return;  // status.js: viewer / composer
    if (mediaEscape()) return;   // media.js: viewer, preview, camera, recorder
    if (isModalOpen()) { closeModal(); return; }
    if (isPopoverOpen()) { hidePopover(); return; }
    if (isEmojiPickerOpen()) { closeEmojiPicker(); return; }
    if (composerMode) { cancelComposerMode(); return; }
    if (selectMode) { exitSelectMode(); return; }
    if (isInfoDrawerOpen()) { closeInfoDrawer(); return; }
    if (!$('searchDrawer').classList.contains('hidden')) { closeInChatSearch(); return; }
    if (!$('sidePanel').classList.contains('hidden')) { sidePanelBack(); return; }
    if (!$('starredPanel').classList.contains('hidden')) { closeStarred(); return; }
    if (listView === 'archived') { listView = 'main'; renderSidebar(); return; }
    if (activeChatId) closeChat();
}

function setupMessageActions() {
    const messages = $('messages');

    // Click on a bubble: chevron = menu, quote = jump, reactions = menu, select mode = toggle
    messages.addEventListener('click', (e) => {
        const bubble = e.target.closest('.message-bubble');
        if (!bubble) return;
        const id = bubble.dataset.msgId;

        if (selectMode) { toggleSelect(id); return; }

        const chevron = e.target.closest('.bubble-chevron');
        if (chevron) { openMessageMenu(id, chevron); return; }

        if (e.target.closest('.reactions')) { openMessageMenu(id, bubble); return; }

        const quote = e.target.closest('.quote');
        if (quote) {
            const target = quote.dataset.quoteId;
            if (!scrollToMessage(target)) showToast('Original message not found');
        }
    });

    // Right-click on a bubble opens the same menu
    messages.addEventListener('contextmenu', (e) => {
        const bubble = e.target.closest('.message-bubble');
        if (!bubble || selectMode) return;
        e.preventDefault();
        openMessageMenu(bubble.dataset.msgId, null, { x: e.clientX, y: e.clientY });
    });

    messages.addEventListener('scroll', hidePopover);

    // Reply / edit bar: cancel button
    $('composerBar').addEventListener('click', (e) => {
        if (e.target.closest('[data-cancel]')) cancelComposerMode();
    });

    // Pinned bar: click = jump to that message and move to the next pin, ✕ = unpin
    $('pinnedBar').addEventListener('click', (e) => {
        const chat = getActiveChat();
        if (!chat) return;
        const id = $('pinnedBar').dataset.msgId;
        if (e.target.closest('#pinnedUnpin')) {
            chat.pins = chat.pins.filter(p => p.id !== id);
            saveData();
            renderMessages('keep');
            showToast('Unpinned');
            return;
        }
        scrollToMessage(id);
        const pins = activePins(chat);
        if (pins.length > 1) {
            pinCycle[chat.id] = ((pinCycle[chat.id] || 0) + 1) % pins.length;
            renderPinnedBar();
        }
    });

    // Select-mode header buttons
    $('selClose').addEventListener('click', exitSelectMode);
    $('chatBack').addEventListener('click', mobileBack);
    $('selStar').addEventListener('click', () => toggleStar([...selectedIds]));
    $('selCopy').addEventListener('click', () => copyMessages(orderedSelected(getActiveChat()).map(m => m.id)));
    $('selForward').addEventListener('click', () => openForwardModal(orderedSelected(getActiveChat()).map(m => m.id)));
    $('selDelete').addEventListener('click', () => openDeleteModal(orderedSelected(getActiveChat()).map(m => m.id)));

    // ⋮ menus
    $('sidebarMenuBtn').addEventListener('click', (e) => {
        showPopover({
            anchor: e.currentTarget, alignRight: true,
            items: [
                { label: 'New group', action: openNewGroupFlow },
                ...(NET.real ? [] : [{ label: 'Join group via link', action: openJoinByLinkModal }]),
                { label: 'Starred messages', action: openStarred },
                { label: 'Settings', action: openSettings },
                { label: 'Log out', danger: true, action: confirmLogout }
            ]
        });
    });
    $('chatMenuBtn').addEventListener('click', (e) => {
        const chat = getActiveChat();
        if (!chat) return;
        showPopover({ anchor: e.currentTarget, alignRight: true, items: headerMenuItems(chat) });
    });

    // Starred panel
    $('starredBack').addEventListener('click', closeStarred);
    $('starredList').addEventListener('click', (e) => {
        const item = e.target.closest('.starred-item');
        if (!item) return;
        const chatId = item.dataset.chat, msgId = item.dataset.msg;
        closeStarred();
        if (activeChatId !== chatId) openChat(chatId);
        setTimeout(() => scrollToMessage(msgId), 50);
    });

    // Emoji button + picker search
    $('emojiBtn').addEventListener('click', () => {
        if (isEmojiPickerOpen()) { closeEmojiPicker(); return; }
        openEmojiPicker({ above: $('emojiBtn'), keepOpen: true, onPick: insertAtCaret });
    });
    $('emojiSearch').addEventListener('input', renderEmojiPicker);

    // Click on the dark backdrop closes the modal
    $('modalOverlay').addEventListener('mousedown', (e) => {
        if (e.target === $('modalOverlay')) closeModal();
    });

    // Click anywhere else closes floating menus
    document.addEventListener('mousedown', (e) => {
        if (!e.target.closest('#popover')) hidePopover();
        if (!e.target.closest('#emojiPicker') && !e.target.closest('#emojiBtn') && !e.target.closest('#popover')) closeEmojiPicker();
    });
}

// Filters, chat-list menus, in-chat search drawer, blocked bar
function setupChatManagement() {
    // All / Unread / Favourites / Groups
    $('chatFilters').addEventListener('click', (e) => {
        const chip = e.target.closest('.chip');
        if (!chip) return;
        chatFilter = chip.dataset.filter;
        renderSidebar();
    });

    // Chat list: chevron menu, archived row, search hits, opening chats
    $('chatList').addEventListener('click', (e) => {
        const chevron = e.target.closest('.chat-row-chevron');
        if (chevron) {
            e.stopPropagation();
            openChatRowMenu(chevron.closest('.chat-item').dataset.id, chevron);
            return;
        }
        const actionEl = e.target.closest('[data-action]');
        if (actionEl) {
            const action = actionEl.dataset.action;
            if (action === 'open-archived') listView = 'archived';
            else if (action === 'back') listView = 'main';
            else if (action === 'clear-filter') chatFilter = 'all';
            renderSidebar();
            return;
        }
        const hit = e.target.closest('.search-hit');
        if (hit) { openSearchHit(hit.dataset.chat, hit.dataset.msg); return; }
        const item = e.target.closest('.chat-item');
        if (item) openChat(item.dataset.id);
    });

    // Right-click on a chat opens the same menu
    $('chatList').addEventListener('contextmenu', (e) => {
        const item = e.target.closest('.chat-item[data-id]');
        if (!item) return;
        const chat = getChat(item.dataset.id);
        if (!chat || chat.hidden) return;
        e.preventDefault();
        openChatRowMenu(chat.id, null, { x: e.clientX, y: e.clientY });
    });

    // In-chat search drawer
    $('chatSearchBtn').addEventListener('click', openInChatSearch);
    $('drawerClose').addEventListener('click', closeInChatSearch);
    $('inChatSearchInput').addEventListener('input', runInChatSearch);
    $('inChatSearchInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); stepHit(e.shiftKey ? -1 : 1); }
    });
    $('inChatPrev').addEventListener('click', () => stepHit(-1));
    $('inChatNext').addEventListener('click', () => stepHit(1));
    $('inChatResults').addEventListener('click', (e) => {
        const row = e.target.closest('.hit-row');
        if (row) focusHit(Number(row.dataset.index));
    });

    // "You blocked ..." bar
    $('unblockBtn').addEventListener('click', () => { if (activeChatId) toggleBlock(activeChatId); });

    // Scrolling to the top loads older messages
    $('messages').addEventListener('scroll', () => { if ($('messages').scrollTop < 60) loadOlder(); });
}

document.addEventListener('DOMContentLoaded', () => {
    // (no inline onclick="" attributes any more: the Content-Security-Policy forbids inline scripts)
    document.querySelectorAll('[data-tab]').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    $('notifEnableLink').addEventListener('click', (e) => { e.preventDefault(); enableNotifications(); });
    $('notifBannerClose').addEventListener('click', () => dismissNotifBanner());
    $('scrollDown').addEventListener('click', () => scrollToBottom());
    $('sendBtn').addEventListener('click', () => onSendOrMic());
    $('useHereBtn').addEventListener('click', () => useHere());
    loadData();
    setupTabChannel();
    renderAll();
    flushPending();
    purgeExpired();
    setupMessageActions();
    setupChatManagement();
    setupMedia();
    setupPanels();
    setupGroups();
    setupStatus();
    setupCalls();

    // Sidebar search
    $('searchInput').addEventListener('input', (e) => {
        searchQuery = e.target.value;
        renderSidebar();
    });

    // Message box: Enter = send, Shift+Enter = new line
    const input = $('messageInput');
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) {
            // Enter sends (default). With "Enter is send" off, only Ctrl/Cmd+Enter sends.
            const send = settings.enterSends ? !e.shiftKey : (e.ctrlKey || e.metaKey);
            if (send) { e.preventDefault(); sendMessage(); }
            else if (!settings.enterSends && !e.shiftKey && !e.ctrlKey && !e.metaKey) { /* plain Enter = newline */ }
        }
    });
    input.addEventListener('input', () => { autoResizeInput(); updateSendButton(); netTypingInput(); });

    // Scroll-to-bottom button appears/disappears as you scroll
    $('messages').addEventListener('scroll', updateScrollButton);

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isActiveTab) handleEscape();
    });

    // Sound can only start after the first click/keypress
    document.addEventListener('pointerdown', unlockAudio);
    document.addEventListener('keydown', unlockAudio);

    // Online / offline
    window.addEventListener('offline', onWentOffline);
    window.addEventListener('online', onBackOnline);

    // Returning to the tab = you've seen the open chat
    window.addEventListener('focus', markViewedIfLooking);
    document.addEventListener('visibilitychange', markViewedIfLooking);

    // Disappearing messages vanish when their timer runs out
    setInterval(() => { if (isActiveTab) purgeExpired(); }, 1000);

    // Keep "last seen", "Yesterday" etc. fresh
    setInterval(() => {
        if (!isActiveTab) return;
        renderSidebar();
        renderHeaderStatus();
    }, 30000);
});