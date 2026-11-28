// ==========================================
// DUBI WEB - APP LOGIC (Phase 3: Message actions)
// ==========================================

const STORAGE_KEY = 'dubi_data_v2';
const NOTIF_DISMISS_KEY = 'dubi_notif_dismissed';
const RECENT_EMOJI_KEY = 'dubi_recent_emojis';
const SOUND_ON = true;
const STATUS_ORDER = { pending: 0, sent: 1, delivered: 2, read: 3 };

// WhatsApp limits (verify against the real app, they change over time)
const EDIT_WINDOW_MS = 15 * 60 * 1000;                 // edit within 15 minutes
const DELETE_EVERYONE_MS = (2 * 24 + 12) * 3600 * 1000; // delete for everyone within 2 days 12 hours
const MAX_PINS = 3;
const MAX_FORWARD_CHATS = 5;
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const CONTACT_REACTIONS = ['👍', '❤️', '😂', '🔥', '🙏'];
let REACTION_CHANCE = 0.25; // chance a contact reacts to a message of yours after reading it

const CHEVRON_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

// ---- saved data ----
// chat:    { id, name, unread, lastSeen, pins:[{id, until}], messages:[...] }
// message: { id, text, sender:'me'|'them', timestamp, status, deliveredAt, readAt,
//            replyTo:{id,sender,text}, forwarded, starred, edited, deleted, reactions:{me,them} }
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
    c.unread = c.unread || 0;
    c.pins = Array.isArray(c.pins) ? c.pins : [];
    c.messages = Array.isArray(c.messages) ? c.messages : [];
    c.messages.forEach(m => {
        if (!Object.prototype.hasOwnProperty.call(STATUS_ORDER, m.status)) m.status = 'read';
    });
    if (!c.lastSeen) {
        const lastIn = [...c.messages].reverse().find(m => m.sender === 'them');
        c.lastSeen = lastIn ? lastIn.timestamp : null;
    }
    return c;
}

function loadData() {
    try {
        const saved = JSON.parse(safeGet(STORAGE_KEY));
        if (Array.isArray(saved) && saved.length) {
            chats = saved.map(normalizeChat);
            return;
        }
    } catch (e) { /* corrupted storage -> fall through to seed */ }
    chats = seedData();
    saveData();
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
    if (msg.deleted) return msg.sender === 'me' ? '🚫 You deleted this message' : '🚫 This message was deleted';
    return msg.text;
}

function senderName(chat, msg) { return msg.sender === 'me' ? 'You' : chat.name; }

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

    let text = '';
    let accent = false;
    if (typingChats.has(chat.id)) { text = 'typing…'; accent = true; }
    else if (isOnline(chat.id)) text = 'online';
    else if (chat.lastSeen) text = 'last seen ' + formatLastSeen(chat.lastSeen);

    el.textContent = text;
    el.classList.toggle('accent', accent);
}

// ------------------------------------------
// 4. ATTENTION (tab title, favicon, sound, notifications)
// ------------------------------------------
function updateAttention() {
    const unreadChats = chats.filter(c => c.unread > 0).length;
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
    if (!SOUND_ON || !audioCtx || audioCtx.state !== 'running') return;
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
    Promise.resolve(Notification.requestPermission()).then(updateNotifBanner).catch(() => {});
}

function dismissNotifBanner() {
    safeSet(NOTIF_DISMISS_KEY, '1');
    updateNotifBanner();
}

function showNotification(chat, msg) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
        const n = new Notification(chat.name, { body: msg.text, tag: chat.id });
        n.onclick = () => { window.focus(); openChat(chat.id); n.close(); };
    } catch (e) { /* some browsers block constructing notifications */ }
}

// ------------------------------------------
// 5. SIDEBAR (chat list rendered from data)
// ------------------------------------------
function renderSidebar() {
    const list = $('chatList');
    const q = searchQuery.trim().toLowerCase();

    const visible = chats
        .filter(c => c.name.toLowerCase().includes(q))
        .sort((a, b) => {
            const la = lastMessage(a), lb = lastMessage(b);
            return (lb ? lb.timestamp : 0) - (la ? la.timestamp : 0);
        });

    if (!visible.length) {
        list.innerHTML = `<div class="no-results">${q ? 'No chats found' : 'No chats yet'}</div>`;
        return;
    }

    list.innerHTML = visible.map(chat => {
        const last = lastMessage(chat);
        const typing = typingChats.has(chat.id);
        const ticks = last && last.sender === 'me' && !last.deleted
            ? `<span class="ticks ${last.status}">${tickIcon(last.status)}</span>`
            : '';
        const preview = typing
            ? '<p class="chat-preview typing">typing…</p>'
            : `<p class="chat-preview">${ticks}<span class="preview-text">${last ? escapeHtml(previewText(last)) : ''}</span></p>`;
        const badge = chat.unread > 0 ? `<span class="unread-badge">${chat.unread}</span>` : '';

        return `
            <div class="chat-item ${chat.id === activeChatId ? 'active' : ''} ${chat.unread > 0 ? 'has-unread' : ''}" data-id="${chat.id}">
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
                        ${badge}
                    </div>
                </div>
            </div>`;
    }).join('');
}

// ------------------------------------------
// 6. OPEN / CLOSE CHAT
// ------------------------------------------
function showPanel(chat) {
    $('chatName').textContent = chat.name;
    $('chatAvatar').textContent = chat.name.charAt(0).toUpperCase();
    $('emptyState').classList.add('hidden');
    $('chatPanel').classList.remove('hidden');
    renderHeaderStatus();
}

// Clears anything tied to the chat you are leaving
function resetTransientUI() {
    hidePopover();
    closeEmojiPicker();
    exitSelectMode();
    composerMode = null;
    renderComposerBar();
}

function openChat(id) {
    const chat = getChat(id);
    if (!chat) return;

    if (id === activeChatId) { $('messageInput').focus(); return; }

    resetTransientUI();
    $('messageInput').value = '';
    autoResizeInput();

    activeChatId = id;
    newWhileScrolled = 0;

    // Remember where the unread messages begin so we can draw the divider
    divider = null;
    if (chat.unread > 0) {
        const first = chat.messages[Math.max(0, chat.messages.length - chat.unread)];
        if (first) divider = { chatId: id, msgId: first.id };
    }
    chat.unread = 0;
    saveData();

    showPanel(chat);
    renderSidebar();
    renderMessages('open');
    updateAttention();
    $('messageInput').focus();
}

function closeChat() {
    resetTransientUI();
    activeChatId = null;
    divider = null;
    newWhileScrolled = 0;
    $('chatPanel').classList.add('hidden');
    $('emptyState').classList.remove('hidden');
    renderSidebar();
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
    const list = [msg.reactions.me, msg.reactions.them].filter(Boolean);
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

    if (msg.deleted) {
        html += `<span class="msg-text deleted-text">🚫 ${outgoing ? 'You deleted this message' : 'This message was deleted'}</span>`;
    } else {
        if (msg.forwarded) html += '<div class="forwarded-label">↪ Forwarded</div>';

        if (msg.replyTo) {
            const orig = findMsg(chat, msg.replyTo.id);
            const quoteSender = orig ? orig.sender : msg.replyTo.sender;
            const quoteText = orig ? previewText(orig) : msg.replyTo.text;
            html += `<div class="quote ${quoteSender === 'me' ? 'mine' : 'theirs'}" data-quote-id="${escapeHtml(msg.replyTo.id)}">` +
                    `<div class="quote-name">${quoteSender === 'me' ? 'You' : escapeHtml(chat.name)}</div>` +
                    `<div class="quote-text">${escapeHtml(quoteText)}</div></div>`;
        }
        html += `<span class="msg-text">${escapeHtml(msg.text)}</span>`;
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

    const notice = document.createElement('div');
    notice.className = 'encryption-notice';
    notice.textContent = '🔒 Messages and calls are end-to-end encrypted. No one outside of this chat, not even DUBI, can read or listen to them.';
    container.appendChild(notice);

    const frag = document.createDocumentFragment();
    let prev = null;

    chat.messages.forEach((msg, index) => {
        const newDay = !prev || startOfDay(prev.timestamp) !== startOfDay(msg.timestamp);

        if (newDay) {
            const sep = document.createElement('div');
            sep.className = 'date-separator';
            sep.textContent = formatDayLabel(msg.timestamp);
            frag.appendChild(sep);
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
        const isFirstInGroup = newDay || dividerHere || prev.sender !== msg.sender;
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
    if (!chat || !isActiveTab) return;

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

    if (composerMode && composerMode.type === 'reply') {
        const orig = findMsg(chat, composerMode.msgId);
        if (orig) msg.replyTo = { id: orig.id, sender: orig.sender, text: previewText(orig).slice(0, 200) };
    }
    composerMode = null;
    renderComposerBar();

    chat.messages.push(msg);
    saveData();

    input.value = '';
    autoResizeInput();
    newWhileScrolled = 0;
    renderMessages('bottom');
    renderSidebar();
    playSound('out');

    dispatchMessage(chat.id, msg.id, { reply: true });
}

// Fake network: pending -> sent -> delivered -> read.  Does nothing while offline;
// flushPending() picks it up again when the connection comes back.
function dispatchMessage(chatId, msgId, opts = {}) {
    if (!navigator.onLine) return;
    later(() => setMessageStatus(chatId, msgId, 'sent'), 300);
    later(() => setMessageStatus(chatId, msgId, 'delivered'), 1100);
    later(() => setMessageStatus(chatId, msgId, 'read'), 2500);
    if (opts.reply) scheduleReply(chatId);
}

function setMessageStatus(chatId, msgId, status) {
    if (!navigator.onLine) return;
    const chat = getChat(chatId);
    if (!chat) return;
    const msg = findMsg(chat, msgId);
    if (!msg || msg.deleted || STATUS_ORDER[status] <= STATUS_ORDER[msg.status]) return;

    msg.status = status;
    const now = Date.now();
    if (status === 'delivered') msg.deliveredAt = now;
    if (status === 'read') {
        msg.readAt = now;
        if (!msg.deliveredAt) msg.deliveredAt = now;
        if (Math.random() < REACTION_CHANCE) later(() => contactReact(chatId, msgId), rand(1500, 4500));
    }
    saveData();

    // Update the tick in place so the chat doesn't jump/scroll
    if (chatId === activeChatId) {
        const el = document.querySelector(`#messages [data-msg-id="${msgId}"] .ticks`);
        if (el) {
            el.className = `ticks ${status}`;
            el.innerHTML = tickIcon(status);
        }
    }
    renderSidebar();
}

// Sends everything that is still waiting (after reconnecting / after a refresh)
function flushPending() {
    if (!navigator.onLine || !isActiveTab) return;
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

function receiveMessage(chatId, text) {
    const chat = getChat(chatId);
    if (!chat) return;

    // They can't reply without having read everything we sent
    const now = Date.now();
    chat.messages.forEach(m => {
        if (m.sender === 'me' && !m.deleted && m.status !== 'pending' && m.status !== 'read') {
            m.status = 'read';
            m.readAt = now;
            if (!m.deliveredAt) m.deliveredAt = now;
        }
    });

    const msg = { id: newId(), text: text, sender: 'them', timestamp: now, status: 'read' };
    chat.messages.push(msg);
    chat.lastSeen = now;

    const viewing = isViewing(chatId);
    if (!viewing) {
        chat.unread += 1;
        // Chat is open but the tab isn't focused: show the divider at the first missed message
        if (activeChatId === chatId && !divider) divider = { chatId, msgId: msg.id };
    }
    saveData();

    playSound('in');
    if (!isLookingAtApp()) showNotification(chat, msg);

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
    return msg.sender === 'me' && !msg.deleted && !msg.forwarded && (Date.now() - msg.timestamp) <= EDIT_WINDOW_MS;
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
        ? msgs[0].text
        : msgs.map(m => `[${formatTime(m.timestamp)}, ${formatDate(m.timestamp)}] ${senderName(chat, m)}: ${m.text}`).join('\n');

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
            msg.deleted = true;
            msg.text = '';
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
        chats.filter(c => c.name.toLowerCase().includes(q)).forEach(c => {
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
        if (!target) return;
        msgs.forEach((m, i) => {
            const copy = {
                id: newId(),
                text: m.text,
                sender: 'me',
                timestamp: Date.now() + i, // keeps the order stable
                status: 'pending',
                forwarded: true
            };
            target.messages.push(copy);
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

    const fmt = (ts) => {
        if (!ts) return '—';
        const s = formatLastSeen(ts);
        return s.charAt(0).toUpperCase() + s.slice(1);
    };

    const body = document.createElement('div');
    body.className = 'info-body';
    body.innerHTML =
        `<div class="info-preview"><div class="message-bubble outgoing tail info-bubble">` +
        `<span class="msg-text">${escapeHtml(msg.text)}</span></div></div>` +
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
                <div class="starred-bubble ${msg.sender === 'me' ? 'outgoing' : 'incoming'}">${escapeHtml(msg.text)}</div>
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
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
}

// ------------------------------------------
// 17. TAB SWITCHING (Chats / Status / Calls)
// ------------------------------------------
function switchTab(tabName) {
    const lists = { chats: 'chatList', status: 'statusList', calls: 'callsList' };
    Object.keys(lists).forEach(name => {
        $('tab-' + name).classList.toggle('active', name === tabName);
        $(lists[name]).classList.toggle('active-list', name === tabName);
    });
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
    updateAttention();
    updateConnectionUI();
    updateNotifBanner();
}

// Coming back to the tab counts as reading the open chat
function markViewedIfLooking() {
    const chat = getActiveChat();
    if (chat && chat.unread > 0 && isLookingAtApp()) {
        chat.unread = 0;
        saveData();
        renderSidebar();
        updateAttention();
    }
}

// Escape closes the top-most thing first (like WhatsApp Web)
function handleEscape() {
    if (isModalOpen()) { closeModal(); return; }
    if (isPopoverOpen()) { hidePopover(); return; }
    if (isEmojiPickerOpen()) { closeEmojiPicker(); return; }
    if (composerMode) { cancelComposerMode(); return; }
    if (selectMode) { exitSelectMode(); return; }
    if (!$('starredPanel').classList.contains('hidden')) { closeStarred(); return; }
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
    $('selStar').addEventListener('click', () => toggleStar([...selectedIds]));
    $('selCopy').addEventListener('click', () => copyMessages(orderedSelected(getActiveChat()).map(m => m.id)));
    $('selForward').addEventListener('click', () => openForwardModal(orderedSelected(getActiveChat()).map(m => m.id)));
    $('selDelete').addEventListener('click', () => openDeleteModal(orderedSelected(getActiveChat()).map(m => m.id)));

    // ⋮ menus
    $('sidebarMenuBtn').addEventListener('click', (e) => {
        showPopover({
            anchor: e.currentTarget, alignRight: true,
            items: [{ label: 'Starred messages', action: openStarred }]
        });
    });
    $('chatMenuBtn').addEventListener('click', (e) => {
        showPopover({
            anchor: e.currentTarget, alignRight: true,
            items: [
                { label: 'Select messages', action: () => enterSelectMode(null) },
                { label: 'Close chat', action: closeChat }
            ]
        });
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

document.addEventListener('DOMContentLoaded', () => {
    loadData();
    setupTabChannel();
    renderAll();
    flushPending();
    setupMessageActions();

    // Click on a chat in the sidebar (event delegation)
    $('chatList').addEventListener('click', (e) => {
        const item = e.target.closest('.chat-item');
        if (item) openChat(item.dataset.id);
    });

    // Sidebar search
    $('searchInput').addEventListener('input', (e) => {
        searchQuery = e.target.value;
        renderSidebar();
    });

    // Message box: Enter = send, Shift+Enter = new line
    const input = $('messageInput');
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            sendMessage();
        }
    });
    input.addEventListener('input', autoResizeInput);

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

    // Keep "last seen", "Yesterday" etc. fresh
    setInterval(() => {
        if (!isActiveTab) return;
        renderSidebar();
        renderHeaderStatus();
    }, 30000);
});