// =============================================
// DUBI WEB - GROUPS (Phase 7)
// Create group, member bubbles, system notices, group info (members, admins,
// permissions, invite link), @mentions, per-member read receipts, exit group.
// Loaded after panels.js; uses app.js / panels.js globals at call time.
//
// Group chat: { type:'group', members:[{id, role:'admin'|'member'}], myRole, description,
//   editInfo:'all'|'admins', sendMessages:'all'|'admins', addMembers:'all'|'admins',
//   inviteCode, createdBy:'me'|memberId, left, mentioned }
// Messages from others carry `from: <member id>`; mine carry `readBy:{memberId: time}`.
// =============================================

const GROUPS_SEEDED_KEY = 'dubi_groups_seeded' + NET_SUFFIX;
const MAX_GROUP_MEMBERS = 30;
const MAX_GROUP_NAME = 25;
const MEMBER_COLORS = ['#b71c1c', '#1565c0', '#2e7d32', '#6a1b9a', '#ef6c00', '#00838f', '#ad1457', '#4e342e', '#283593', '#558b2f'];
let GROUP_REPLY_CHANCE = 1;       // test hook
const typingWho = {};             // groupId -> member id currently "typing"

// ---------- basics ----------
function isGroup(chat) { return !!chat && chat.type === 'group'; }
function memberName(id) { const c = getChat(id); return c ? c.name : 'Unknown'; }

function memberColor(id) {
    let h = 0;
    for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return MEMBER_COLORS[h % MEMBER_COLORS.length];
}

function currentMembers(chat) { return chat.members.filter(m => getChat(m.id)); }
function groupMember(chat, id) { return chat.members.find(m => m.id === id) || null; }

// "You" / the member's name / the contact's name, for quotes, exports and notifications
function senderLabel(chat, msg) {
    if (msg.sender === 'me') return 'You';
    if (isGroup(chat)) return msg.from ? memberName(msg.from) : 'Someone';
    return chat.name;
}

function amAdmin(chat) { return isGroup(chat) && !chat.left && chat.myRole === 'admin'; }
function canEditInfo(chat) { return isGroup(chat) && !chat.left && ((!chat.real && chat.editInfo === 'all') || chat.myRole === 'admin'); }
function canAddMembers(chat) { return isGroup(chat) && !chat.left && ((!chat.real && chat.addMembers === 'all') || chat.myRole === 'admin'); }

// Why you can't write in this chat ('' = you can)
function groupSendBlock(chat) {
    if (!isGroup(chat)) return '';
    if (chat.left) return "You can't send messages to this group because you're no longer a participant.";
    if (chat.sendMessages === 'admins' && chat.myRole !== 'admin') return 'Only admins can send messages to this group.';
    return '';
}
function canSendTo(chat) { return !!chat && !chat.blocked && !groupSendBlock(chat); }

function newInviteCode() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 12; i++) s += abc[Math.floor(Math.random() * abc.length)];
    return s;
}
function inviteLink(chat) { return 'https://dubi.chat/join/' + chat.inviteCode; }

function normalizeGroup(c) {
    c.members = Array.isArray(c.members) ? c.members : [];
    c.myRole = c.myRole === 'admin' ? 'admin' : 'member';
    c.description = c.description || '';
    c.editInfo = c.editInfo === 'all' ? 'all' : 'admins';
    c.sendMessages = c.sendMessages === 'admins' ? 'admins' : 'all';
    c.addMembers = c.addMembers === 'all' ? 'all' : 'admins';
    c.inviteCode = c.inviteCode || newInviteCode();
    c.left = !!c.left;
    c.mentioned = !!c.mentioned;
    c.createdBy = c.createdBy || 'me';
    c.hidden = false;
}

// ---------- header / list helpers ----------
function groupHeaderStatus(chat, el) {
    let text, accent = false;
    if (chat.left) text = 'You left';
    else if (typingWho[chat.id] && typingChats.has(chat.id)) { text = memberName(typingWho[chat.id]) + ' is typing…'; accent = true; }
    else {
        const names = currentMembers(chat).map(m => memberName(m.id)).sort((a, b) => a.localeCompare(b));
        text = ['You', ...names].join(', ');
    }
    el.textContent = text;
    el.classList.toggle('accent', accent);
}

function groupTypingText(chat) {
    return typingWho[chat.id] ? `${memberName(typingWho[chat.id])} is typing…` : 'typing…';
}

// Adjusts the chat menus for groups (no Block, "Exit group", ...)
function groupAdjustMenu(chat, items) {
    if (!isGroup(chat)) return items;
    const out = items.filter(i => i.label !== 'Block' && i.label !== 'Unblock');
    const del = out.findIndex(i => i.label === 'Delete chat');
    const extra = [];
    if (!chat.left) extra.push({ label: 'Exit group', danger: true, action: () => confirmExitGroup(chat.id) });
    if (del >= 0) { out[del] = { label: 'Delete group', danger: true, action: out[del].action }; out.splice(del, 0, ...extra); }
    else out.push(...extra);
    return out;
}

// ---------- @mentions ----------
function mentionNames(chat) {
    const names = currentMembers(chat).map(m => memberName(m.id));
    names.push(profile.name);
    return [...new Set(names)].sort((a, b) => b.length - a.length);
}

// Wraps "@Name" for people in this group in a highlight span (works on already-escaped HTML)
function mentionify(chat, html) {
    if (!isGroup(chat) || html.indexOf('@') === -1) return html;
    mentionNames(chat).forEach(name => {
        const token = '@' + escapeHtml(name);
        let out = '', i = 0;
        for (;;) {
            const j = html.indexOf(token, i);
            if (j === -1) { out += html.slice(i); break; }
            const after = html.charAt(j + token.length);
            const ok = !after || /[\s.,!?:;)<]/.test(after);
            out += html.slice(i, j) + (ok ? `<span class="mention${name === profile.name ? ' me' : ''}">${token}</span>` : token);
            i = j + token.length;
        }
        html = out;
    });
    return html;
}

// Who a text mentions: member ids, plus 'me' for your own name
function mentionsIn(chat, text) {
    const ids = [];
    currentMembers(chat).forEach(m => {
        if (new RegExp('@' + memberName(m.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])').test(text)) ids.push(m.id);
    });
    if (new RegExp('@' + profile.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])').test(text)) ids.push('me');
    return ids;
}

let mentionState = null; // { chatId, start, items, index }

function closeMentionPopup() {
    mentionState = null;
    $('mentionPop').classList.add('hidden');
}

function updateMentionPopup() {
    const chat = getActiveChat();
    const input = $('messageInput');
    if (!isGroup(chat) || chat.left) { closeMentionPopup(); return; }
    const before = input.value.slice(0, input.selectionStart);
    const m = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!m) { closeMentionPopup(); return; }
    const q = m[2].toLowerCase();
    const items = currentMembers(chat).map(x => x.id).filter(id => memberName(id).toLowerCase().startsWith(q));
    if (!items.length) { closeMentionPopup(); return; }
    mentionState = { chatId: chat.id, start: before.length - m[2].length - 1, items, index: 0 };
    renderMentionPopup();
}

function renderMentionPopup() {
    const pop = $('mentionPop');
    pop.innerHTML = '';
    mentionState.items.forEach((id, i) => {
        const row = document.createElement('div');
        row.className = 'mention-row' + (i === mentionState.index ? ' active' : '');
        row.dataset.id = id;
        row.innerHTML = `<div class="avatar small">${escapeHtml(memberName(id).charAt(0).toUpperCase())}</div><span>${escapeHtml(memberName(id))}</span>`;
        row.addEventListener('mousedown', (e) => { e.preventDefault(); pickMention(id); });
        pop.appendChild(row);
    });
    pop.classList.remove('hidden');
}

function pickMention(id) {
    if (!mentionState) return;
    const input = $('messageInput');
    const caret = input.selectionStart;
    const insert = '@' + memberName(id) + ' ';
    input.value = input.value.slice(0, mentionState.start) + insert + input.value.slice(caret);
    const pos = mentionState.start + insert.length;
    input.setSelectionRange(pos, pos);
    closeMentionPopup();
    input.focus();
    autoResizeInput();
    updateSendButton();
}

// ---------- receiving (fake members) ----------
function groupScheduleReply(chatId) {
    if (!isActiveTab || replyPending.has(chatId)) return;
    const chat = getChat(chatId);
    if (!chat || chat.left) return;
    if (!navigator.onLine) { chatsNeedingReply.add(chatId); return; }
    if (Math.random() > GROUP_REPLY_CHANCE) return;

    const pool = currentMembers(chat).filter(m => { const c = getChat(m.id); return c && !c.blocked; });
    if (!pool.length) return;
    replyPending.add(chatId);
    const speakers = [...pool].sort(() => Math.random() - 0.5).slice(0, Math.random() < 0.4 ? Math.min(2, pool.length) : 1);
    speakers.forEach((m, i) => {
        later(() => groupMemberSpeaks(chatId, m.id, i === speakers.length - 1), 1800 + i * 2600);
    });
}

function groupMemberSpeaks(chatId, memberId, last) {
    const chat = getChat(chatId);
    const finish = () => { if (last) replyPending.delete(chatId); };
    if (!chat || chat.left || !groupMember(chat, memberId)) { finish(); return; }
    if (!navigator.onLine) { replyPending.delete(chatId); chatsNeedingReply.add(chatId); return; }

    const pool = REPLIES[memberId] || REPLIES._default;
    let text = pool[Math.floor(Math.random() * pool.length)];
    const mention = Math.random() < 0.25;
    if (mention) text = `@${profile.name} ${text}`;

    typingWho[chatId] = memberId;
    setTyping(chatId, true);
    if (activeChatId === chatId) renderHeaderStatus();
    later(() => {
        setTyping(chatId, false);
        delete typingWho[chatId];
        if (!navigator.onLine) { replyPending.delete(chatId); chatsNeedingReply.add(chatId); return; }
        const c = getChat(chatId);
        if (!c || c.left || !groupMember(c, memberId)) { finish(); return; }
        receiveMessage(chatId, text, { from: memberId, mentions: mention ? ['me'] : [] });
        finish();
    }, Math.min(3000, Math.max(1100, text.length * 70 + rand(0, 400))));
}

// ---------- group ticks ----------
function groupDispatch(chatId, msgId) {
    const chat = getChat(chatId);
    if (!chat) return;
    if (!settings.readReceipts) return;
    const members = currentMembers(chat);
    if (!members.length) { later(() => setMessageStatus(chatId, msgId, 'read'), 2500); return; }
    members.forEach(m => later(() => groupMemberRead(chatId, msgId, m.id), rand(2500, 8000)));
}

function groupMemberRead(chatId, msgId, memberId) {
    const chat = getChat(chatId);
    const msg = findMsg(chat, msgId);
    if (!msg || msg.deleted || !groupMember(chat, memberId)) return;
    msg.readBy = msg.readBy || {};
    if (!msg.readBy[memberId]) msg.readBy[memberId] = Date.now();
    saveData();
    checkGroupRead(chat, msg);
}

function checkGroupRead(chat, msg) {
    const members = currentMembers(chat);
    if (members.length && members.every(m => msg.readBy && msg.readBy[m.id])) setMessageStatus(chat.id, msg.id, 'read');
}

// A member who writes has obviously read everything you sent before
function groupMemberReplied(chat, memberId) {
    const now = Date.now();
    chat.messages.forEach(m => {
        if (m.sender !== 'me' || m.deleted || m.status === 'pending' || m.status === 'read') return;
        m.readBy = m.readBy || {};
        if (!m.readBy[memberId]) m.readBy[memberId] = now;
        if (settings.readReceipts) checkGroupRead(chat, m);
    });
}

function openGroupMessageInfo(chat, msg) {
    const fmt = (ts) => { if (!ts) return '—'; const s = formatLastSeen(ts); return s.charAt(0).toUpperCase() + s.slice(1); };
    const members = currentMembers(chat);
    const readBy = members.filter(m => msg.readBy && msg.readBy[m.id]).sort((a, b) => msg.readBy[a.id] - msg.readBy[b.id]);
    const waiting = members.filter(m => !(msg.readBy && msg.readBy[m.id]));
    const body = document.createElement('div');
    body.className = 'info-body';
    const list = (arr, withTime) => arr.length
        ? arr.map(m => `<div class="info-row"><span class="info-label">${escapeHtml(memberName(m.id))}</span><span>${withTime ? fmt(msg.readBy[m.id]) : ''}</span></div>`).join('')
        : '<div class="info-row"><span class="info-label">—</span></div>';
    body.innerHTML =
        `<div class="info-preview"><div class="message-bubble outgoing tail info-bubble"><span class="msg-text">${escapeHtml(previewText(msg))}</span></div></div>` +
        `<div class="info-section-title"><span class="ticks read">${tickIcon('read')}</span> Read by</div>${list(readBy, true)}` +
        `<div class="info-section-title"><span class="ticks delivered">${tickIcon('delivered')}</span> Delivered to</div>${list(waiting, false)}` +
        `<div class="info-row"><span class="info-label">Sent</span><span>${msg.status === 'pending' ? 'Not sent yet' : fmt(msg.timestamp)}</span></div>`;
    openModal({ title: 'Message info', body, buttons: [{ label: 'Close', kind: 'plain' }] });
}

// ---------- creating a group ----------
function openNewGroupFlow() {
    const people = chats.filter(c => !isGroup(c)).sort((a, b) => a.name.localeCompare(b.name));
    const selected = new Set();
    openSidePanel('Add group members', (body) => {
        const chips = el('div', 'member-chips');
        const search = el('div', 'sp-search', '<input type="text" placeholder="Search name" autocomplete="off">');
        const list = el('div', 'nc-list');
        const nextBtn = el('button', 'fab-next', '→');
        nextBtn.type = 'button';
        nextBtn.setAttribute('aria-label', 'Next');
        const refreshChips = () => {
            chips.innerHTML = [...selected].map(id => `<span class="member-chip" data-id="${escapeHtml(id)}">${escapeHtml(memberName(id))} ✕</span>`).join('');
            chips.classList.toggle('hidden', !selected.size);
            nextBtn.disabled = !selected.size;
            list.querySelectorAll('.pick-row').forEach(r => r.classList.toggle('picked', selected.has(r.dataset.id)));
        };
        const draw = () => {
            const q = search.querySelector('input').value.trim().toLowerCase();
            list.innerHTML = '';
            const shown = people.filter(c => !q || c.name.toLowerCase().includes(q));
            if (!shown.length) list.appendChild(el('div', 'no-results', 'No contacts found'));
            shown.forEach(c => {
                const row = el('div', 'chat-item pick-row', `<div class="avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div><div class="chat-info"><div class="chat-header-row"><h3>${escapeHtml(c.name)}</h3></div><p>${escapeHtml(c.about || '')}</p></div><span class="pick-check">✓</span>`);
                row.dataset.id = c.id;
                row.addEventListener('click', () => {
                    if (selected.has(c.id)) selected.delete(c.id);
                    else if (selected.size >= (NET.real ? RG_MAX_MEMBERS : MAX_GROUP_MEMBERS)) { showToast(`A group can have up to ${NET.real ? RG_MAX_MEMBERS : MAX_GROUP_MEMBERS} members here`); return; }
                    else selected.add(c.id);
                    refreshChips();
                });
                list.appendChild(row);
            });
            refreshChips();
        };
        chips.addEventListener('click', (e) => {
            const chip = e.target.closest('.member-chip');
            if (chip) { selected.delete(chip.dataset.id); refreshChips(); }
        });
        search.querySelector('input').addEventListener('input', draw);
        nextBtn.addEventListener('click', () => { if (selected.size) openGroupNameStep([...selected]); });
        body.append(chips, search, list, nextBtn);
        draw();
    });
}

function openGroupNameStep(memberIds) {
    openSidePanel('New group', (body) => {
        const form = el('div', 'profile-field', '<div class="field-label">Group name</div><input type="text" class="field" id="groupNameInput" maxlength="' + MAX_GROUP_NAME + '" placeholder="Group name (required)" autocomplete="off">');
        body.appendChild(form);
        body.appendChild(el('div', 'sp-sub group-members-note', `${memberIds.length} member${memberIds.length === 1 ? '' : 's'}: ${memberIds.map(memberName).map(escapeHtml).join(', ')}`));
        let disappearing = 0;
        const dis = rowItem('🕘', 'Disappearing messages', 'Off', () => {
            choiceModal('Disappearing messages', DISAPPEAR_OPTIONS.map(o => ({ value: o.secs, label: o.label })), disappearing, (v) => {
                disappearing = Number(v);
                dis.querySelector('.sp-sub').textContent = DISAPPEAR_OPTIONS.find(o => o.secs === disappearing).label;
            });
        });
        body.appendChild(dis);
        const create = el('button', 'fab-next', '✓');
        create.type = 'button';
        create.id = 'createGroupBtn';
        create.disabled = true;
        const input = form.querySelector('input');
        input.addEventListener('input', () => { create.disabled = !input.value.trim(); });
        const go = () => { const n = input.value.trim(); if (n) createGroup(n, memberIds, disappearing); };
        create.addEventListener('click', go);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        body.appendChild(create);
        input.focus();
    });
}

function createGroup(name, memberIds, disappearing) {
    const id = 'g-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const chat = normalizeChat({
        id, name: name.slice(0, MAX_GROUP_NAME), type: 'group', unread: 0, messages: [], createdBy: 'me', myRole: 'admin', real: !!NET.real, editInfo: 'admins', addMembers: 'admins',
        members: memberIds.map(m => ({ id: m, role: 'member' })), disappearing: disappearing || 0
    });
    chats.push(chat);
    const t = Date.now();
    chat.messages.push({ id: newId(), type: 'system', sender: 'system', text: `You created group "${chat.name}"`, timestamp: t, status: 'read' });
    chat.messages.push({ id: newId(), type: 'system', sender: 'system', text: `You added ${memberIds.map(memberName).join(', ')}`, timestamp: t + 1, status: 'read' });
    if (disappearing) {
        const label = DISAPPEAR_OPTIONS.find(o => o.secs === disappearing).label;
        chat.messages.push({ id: newId(), type: 'system', sender: 'system', text: `You turned on disappearing messages. New messages will disappear from this chat after ${label}.`, timestamp: t + 2, status: 'read' });
    }
    touchChat(chat, t + 2);
    if (chat.real) rgCreate(chat);
    saveData();
    closeSidePanels();
    renderSidebar();
    openChat(id);
    showToast('Group created');
}

// ---------- group info (inside the contact-info drawer) ----------
function groupInfoTop(chat, body) {
    const editable = canEditInfo(chat);
    const hero = el('div', 'info-hero', `<div class="avatar info-avatar">${escapeHtml(chat.name.charAt(0).toUpperCase())}</div><h2>${escapeHtml(chat.name)}</h2>` +
        `<div class="sp-sub">Group · ${currentMembers(chat).length + (chat.left ? 0 : 1)} members</div>`);
    if (editable) {
        const b = el('button', 'link-btn', 'Edit group name'); b.type = 'button'; b.id = 'editGroupName';
        b.addEventListener('click', () => openGroupTextModal(chat, 'name'));
        hero.appendChild(b);
    }
    body.appendChild(hero);

    const desc = el('div', 'info-section', `<div class="sp-sub">Group description</div><div class="group-desc">${chat.description ? escapeHtml(chat.description) : '<span class="sp-sub">No description</span>'}</div>`);
    if (editable) {
        const b = el('button', 'link-btn', chat.description ? 'Edit description' : 'Add description'); b.type = 'button'; b.id = 'editGroupDesc';
        b.addEventListener('click', () => openGroupTextModal(chat, 'description'));
        desc.appendChild(b);
    }
    const by = chat.createdBy === 'me' ? 'you' : memberName(chat.createdBy);
    desc.appendChild(el('div', 'sp-sub', `Group created by ${escapeHtml(by)}`));
    body.appendChild(desc);
}

function openGroupTextModal(chat, field) {
    const isName = field === 'name';
    const body = el('div', 'poll-form', `<input type="text" class="field" id="gtInput" maxlength="${isName ? MAX_GROUP_NAME : 500}" autocomplete="off">`);
    const input = body.querySelector('input');
    input.value = isName ? chat.name : chat.description;
    let saveBtn = null;
    input.addEventListener('input', () => { if (saveBtn) saveBtn.disabled = isName && !input.value.trim(); });
    openModal({
        title: isName ? 'Group name' : 'Group description',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            {
                label: 'Save', kind: 'primary', ref: (b) => { saveBtn = b; },
                onClick: () => {
                    const v = input.value.trim();
                    if (isName) {
                        if (!v || v === chat.name) return;
                        const old = chat.name;
                        chat.name = v;
                        addSystemMessage(chat, `You changed the group name from "${old}" to "${v}"`);
                    } else {
                        if (v === chat.description) return;
                        chat.description = v;
                        addSystemMessage(chat, v ? 'You changed this group\'s description' : 'You deleted the group description');
                    }
                    afterChatChange(chat);
                }
            }
        ]
    });
    input.focus();
}

function groupInfoBottom(chat, body) {
    const members = currentMembers(chat);
    const total = members.length + (chat.left ? 0 : 1);
    const section = el('div', 'members-section');
    section.appendChild(el('div', 'members-head', `${total} member${total === 1 ? '' : 's'}`));

    if (canAddMembers(chat)) {
        const add = rowItem('➕', 'Add member', '', () => openAddMembersModal(chat.id));
        add.id = 'addMemberRow';
        section.appendChild(add);
    }
    if (!chat.real && (amAdmin(chat) || chat.addMembers === 'all')) {   // invite links need a directory service; real groups add people by name
        const link = rowItem('🔗', 'Invite to group via link', '', () => openInviteModal(chat.id));
        link.id = 'inviteRow';
        section.appendChild(link);
    }

    const rows = [];
    if (!chat.left) rows.push({ id: 'me', name: 'You', role: chat.myRole, me: true });
    members.forEach(m => rows.push({ id: m.id, name: memberName(m.id), role: m.role }));
    rows.sort((a, b) => (a.me ? -1 : b.me ? 1 : a.name.localeCompare(b.name)));
    rows.forEach(r => {
        const row = el('div', 'sp-row member-row' + (r.me ? '' : ' clickable'),
            `<div class="avatar small">${escapeHtml(r.name.charAt(0).toUpperCase())}</div><div class="sp-text"><div class="sp-title">${escapeHtml(r.name)}</div></div>` +
            (r.role === 'admin' ? '<span class="admin-tag">Admin</span>' : ''));
        row.dataset.member = r.id;
        if (!r.me) row.addEventListener('click', () => openMemberMenu(chat, r.id, row));
        section.appendChild(row);
    });
    body.appendChild(section);

    if (amAdmin(chat)) {
        const perm = el('div', 'members-section');
        perm.appendChild(el('div', 'members-head', 'Group permissions'));
        const labels = { all: 'All members', admins: 'Only admins' };
        const addPerm = (icon, title, key, text) => {
            const r = rowItem(icon, title, labels[chat[key]], () => {
                choiceModal(title, [{ value: 'all', label: labels.all }, { value: 'admins', label: labels.admins }], chat[key], (v) => {
                    if (v === chat[key]) return;
                    chat[key] = v;
                    addSystemMessage(chat, `You changed this group's settings to allow ${v === 'all' ? 'all members' : 'only admins'} to ${text}`);
                    afterChatChange(chat);
                });
            });
            r.dataset.perm = key;
            perm.appendChild(r);
        };
        if (!chat.real) addPerm('✏️', 'Edit group info', 'editInfo', 'edit this group\'s info');
        addPerm('💬', 'Send messages', 'sendMessages', 'send messages');
        if (!chat.real) addPerm('➕', 'Add members', 'addMembers', 'add other members');
        body.appendChild(perm);
    }

    if (!chat.left) {
        const exit = rowItem('🚪', 'Exit group', '', () => confirmExitGroup(chat.id));
        exit.classList.add('danger');
        exit.id = 'exitGroupRow';
        body.appendChild(exit);
    }
    const del = rowItem('🗑️', 'Delete group', '', () => openDeleteChatModal(chat.id));
    del.classList.add('danger');
    body.appendChild(del);
}

function openMemberMenu(chat, id, anchor) {
    const m = groupMember(chat, id);
    if (!m) return;
    const items = [
        { label: 'Message ' + memberName(id), action: () => openChat(id) }
    ];
    if (amAdmin(chat)) {
        items.push(m.role === 'admin'
            ? { label: 'Dismiss as admin', action: () => setMemberRole(chat.id, id, 'member') }
            : { label: 'Make group admin', action: () => setMemberRole(chat.id, id, 'admin') });
        items.push({ label: 'Remove from group', danger: true, action: () => removeMember(chat.id, id) });
    }
    showPopover({ anchor, alignRight: true, items });
}

function setMemberRole(chatId, id, role) {
    const chat = getChat(chatId);
    const m = chat && groupMember(chat, id);
    if (!m || !amAdmin(chat)) return;
    m.role = role;
    addSystemMessage(chat, role === 'admin' ? `You made ${memberName(id)} an admin` : `You dismissed ${memberName(id)} as admin`);
    afterChatChange(chat);
}

function removeMember(chatId, id) {
    const chat = getChat(chatId);
    if (!chat || !amAdmin(chat) || !groupMember(chat, id)) return;
    const name = memberName(id);
    chat.members = chat.members.filter(m => m.id !== id);
    replyPending.delete(chatId);
    addSystemMessage(chat, `You removed ${name}`);
    afterChatChange(chat);
    // a removed person no longer holds anyone back from "read by everyone"
    chat.messages.forEach(msg => { if (msg.sender === 'me' && !msg.deleted && msg.status !== 'read' && msg.status !== 'pending') checkGroupRead(chat, msg); });
}

function openAddMembersModal(chatId) {
    const chat = getChat(chatId);
    if (!chat || !canAddMembers(chat)) return;
    const candidates = chats.filter(c => !isGroup(c) && !groupMember(chat, c.id)).sort((a, b) => a.name.localeCompare(b.name));
    if (!candidates.length) { showToast('Everyone you know is already in this group'); return; }
    const room = (chat.real ? RG_MAX_MEMBERS : MAX_GROUP_MEMBERS) - chat.members.length;
    if (room <= 0) { showToast(`A group can have up to ${MAX_GROUP_MEMBERS} members here`); return; }
    const chosen = new Set();
    const body = el('div');
    let addBtn = null;
    candidates.forEach(c => {
        const label = el('label', 'check-row', `<input type="checkbox"><span>${escapeHtml(c.name)}</span>`);
        label.querySelector('input').addEventListener('change', (e) => {
            if (e.target.checked) {
                if (chosen.size >= room) { e.target.checked = false; showToast(`A group can have up to ${MAX_GROUP_MEMBERS} members here`); return; }
                chosen.add(c.id);
            } else chosen.delete(c.id);
            if (addBtn) addBtn.disabled = !chosen.size;
        });
        body.appendChild(label);
    });
    openModal({
        title: 'Add member',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            {
                label: 'Add', kind: 'primary', disabled: true, ref: (b) => { addBtn = b; },
                onClick: () => {
                    const ids = [...chosen];
                    ids.forEach(id => chat.members.push({ id, role: 'member' }));
                    addSystemMessage(chat, `You added ${ids.map(memberName).join(', ')}`);
                    afterChatChange(chat);
                }
            }
        ]
    });
}

function openInviteModal(chatId) {
    const chat = getChat(chatId);
    if (!chat) return;
    const body = el('div');
    body.appendChild(el('p', 'modal-text', 'Anyone with this link can join the group. Only share it with people you trust.'));
    const input = el('input', 'field'); input.readOnly = true; input.value = inviteLink(chat); input.id = 'inviteLinkField';
    body.appendChild(input);
    openModal({
        title: 'Invite to group via link',
        body,
        buttons: [
            { label: 'Reset link', kind: 'danger', onClick: () => { chat.inviteCode = newInviteCode(); saveData(); showToast('Invite link reset'); } },
            { label: 'Copy link', kind: 'primary', onClick: () => copyToClipboard(inviteLink(chat)).then(() => showToast('Link copied')) }
        ]
    });
    input.select();
}

function openJoinByLinkModal() {
    const body = el('div', 'poll-form', '<label class="field-label">Invite link</label><input type="text" class="field" id="joinLinkInput" placeholder="https://dubi.chat/join/…" autocomplete="off">');
    openModal({
        title: 'Join group via link',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            { label: 'Join', kind: 'primary', onClick: () => joinByLink(body.querySelector('input').value) }
        ]
    });
    body.querySelector('input').focus();
}

function joinByLink(text) {
    const m = /join\/([A-Za-z0-9]+)/.exec(String(text || '').trim());
    const chat = m && chats.find(c => isGroup(c) && c.inviteCode === m[1].toUpperCase());
    if (!chat) { showToast('This invite link is invalid or has been reset'); return; }
    if (!chat.left) { showToast("You're already in this group"); openChat(chat.id); return; }
    chat.left = false;
    chat.myRole = 'member';
    chat.archived = false;
    addSystemMessage(chat, "You joined using this group's invite link");
    afterChatChange(chat);
    openChat(chat.id);
}

function confirmExitGroup(chatId) {
    const chat = getChat(chatId);
    if (!chat || chat.left) return;
    const body = el('p', 'modal-text', 'You will no longer be able to send or receive messages in this group. You can delete the group afterwards.');
    openModal({
        title: `Exit "${chat.name}"?`,
        body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Exit group', kind: 'danger', onClick: () => exitGroup(chatId) }]
    });
}

function exitGroup(chatId) {
    const chat = getChat(chatId);
    if (!chat || chat.left) return;
    if (chat.real) rgLeave(chat);
    const wasAdmin = chat.myRole === 'admin';
    chat.left = true;
    chat.pinnedAt = null;
    replyPending.delete(chatId);
    setTyping(chatId, false);
    delete typingWho[chatId];
    composerMode = null;
    addSystemMessage(chat, 'You left');
    // somebody has to stay in charge
    const others = currentMembers(chat);
    if (wasAdmin && others.length && !others.some(m => m.role === 'admin')) {
        others[0].role = 'admin';
        addSystemMessage(chat, `${memberName(others[0].id)} is now an admin`);
    }
    chat.myRole = 'member';
    afterChatChange(chat);
    showToast('You left the group');
}

// ---------- demo group ----------
function ensureGroups() {
    if (NET.real) return;
    if (safeGet(GROUPS_SEEDED_KEY) || chats.some(isGroup)) return;
    if (!getChat('daniel') || !getChat('felix') || !getChat('kevin')) return;
    const base = {
        id: 'g-crew', name: 'DUBI Crew', type: 'group', createdBy: 'daniel', myRole: 'member',
        members: [{ id: 'daniel', role: 'admin' }, { id: 'felix', role: 'member' }, { id: 'kevin', role: 'member' }],
        description: 'Weekend plans and project chat', unread: 1, mentioned: true, messages: [
            { id: 'gs0', type: 'system', sender: 'system', text: 'Daniel created group "DUBI Crew"', timestamp: todayAt(8, 40), status: 'read' },
            { id: 'gs1', text: 'Okay team, Saturday hike at 7am?', sender: 'them', from: 'daniel', timestamp: todayAt(8, 50), status: 'read' },
            { id: 'gs2', text: 'Count me in 🙌', sender: 'them', from: 'felix', timestamp: todayAt(8, 55), status: 'read' },
            { id: 'gs3', text: "I'll bring snacks", sender: 'them', from: 'kevin', timestamp: todayAt(9, 2), status: 'read' },
            { id: 'gs4', text: `@${profile.name} can you book the cab?`, sender: 'them', from: 'daniel', timestamp: todayAt(9, 5), status: 'read', mentions: ['me'] }
        ]
    };
    chats.push(normalizeChat(base));
    safeSet(GROUPS_SEEDED_KEY, '1');
    saveData();
}

function setupGroups() {
    const input = $('messageInput');
    // Registered before app.js's Enter handler so the @ popup can take the key first
    input.addEventListener('keydown', (e) => {
        if (!mentionState) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            mentionState.index = (mentionState.index + (e.key === 'ArrowDown' ? 1 : -1) + mentionState.items.length) % mentionState.items.length;
            renderMentionPopup();
        } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault(); e.stopImmediatePropagation();
            pickMention(mentionState.items[mentionState.index]);
        } else if (e.key === 'Escape') {
            e.preventDefault(); e.stopImmediatePropagation();
            closeMentionPopup();
        }
    });
    input.addEventListener('input', updateMentionPopup);
    input.addEventListener('click', updateMentionPopup);
    input.addEventListener('blur', () => setTimeout(closeMentionPopup, 120));
}