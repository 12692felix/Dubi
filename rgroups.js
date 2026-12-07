// =============================================
// DUBI WEB - REAL GROUPS (Phase 15)
// The server knows nothing about groups. A group is a roster that every member keeps; the admins
// keep it in sync by sending each member an encrypted "snapshot". A group message is sent once per
// member, each as its own end-to-end envelope (wire id = "<messageId>~<memberUserId>").
// Loaded after groups.js and net.js.
// =============================================
const RG_MAX_MEMBERS = 24;
let rgSilent = false;                       // true while applying a snapshot from someone else (don't echo it back)

const rgMe = () => NET.auth.user.id;
const rgIsReal = (c) => isGroup(c) && c.real;
const rgMemberIds = (chat) => chat.members.map(m => m.id);
function rgRoleOf(chat, uid) { if (uid === rgMe()) return chat.myRole; const m = groupMember(chat, uid); return m ? m.role : null; }
function rgActor(uid) { return uid === rgMe() ? 'You' : memberName(uid); }
function rgSys(chat, text, ts) {
    chat.messages.push({ id: newId(), type: 'system', sender: 'system', text, timestamp: ts || Date.now(), status: 'read' });
}

// ---------- sending ----------
function rgFanoutTo(targets, base, body, mids, ts) {
    const t = ts || Date.now();
    [...new Set(targets)].filter(u => u && u !== rgMe()).forEach(u => netPost(u, `${base}~${u}`, body, t, mids));
}
function rgFanout(chat, base, body, mids) { rgFanoutTo(rgMemberIds(chat), base, body, mids); return chat.members.length; }

function rgSend(chat, msg) {
    if (chat.left) return;
    const body = Object.assign(netBody(msg), { g: { id: chat.id, mid: msg.id } });
    const n = rgFanout(chat, msg.id, body, (msg.media || []).map(m => m.mid).filter(Boolean));
    if (!n) setMessageStatus(chat.id, msg.id, 'sent');
}

function rgSnapshot(chat) {
    return { gc: { op: 'snap', id: chat.id, v: chat.v, name: chat.name, desc: chat.description || '', sendMessages: chat.sendMessages,
        members: [{ id: rgMe(), role: chat.myRole }].concat(chat.members.map(m => ({ id: m.id, role: m.role }))) } };
}
const rgSigOf = (chat) => JSON.stringify([chat.name, chat.description || '', chat.sendMessages, chat.myRole, chat.members.map(m => m.id + ':' + m.role)]);
function rgPublish(chat) {
    if (!rgIsReal(chat) || chat.left) return;
    chat.v = (chat.v || 0) + 1;
    chat.rgSig = rgSigOf(chat);
    const now = rgMemberIds(chat);
    rgFanoutTo(now.concat(chat.rgKnown || []), newId(), rgSnapshot(chat));    // people just removed get the news too
    chat.rgKnown = now;
    saveData();
}
const rgTimers = {};
function rgPublishSoon(chat) {              // called from afterChatChange(); only publishes when the roster/settings really changed
    if (!rgIsReal(chat) || chat.left || rgSilent || chat.rgSig === rgSigOf(chat)) return;
    clearTimeout(rgTimers[chat.id]);
    rgTimers[chat.id] = setTimeout(() => { if (chat.rgSig !== rgSigOf(chat)) rgPublish(chat); }, 250);
}
function rgLeave(chat) {                    // exitGroup(): tell everyone, then it's local
    if (!rgIsReal(chat) || chat.left) return;
    rgFanout(chat, newId(), { gc: { op: 'leave', id: chat.id } });
}

// ---------- ticks: one status per member, combined ----------
function rgOnStatus(wireId, status) {
    const i = wireId.indexOf('~'); if (i < 1) return false;
    const mid = wireId.slice(0, i), uid = wireId.slice(i + 1);
    const chat = chats.find(c => rgIsReal(c) && findMsg(c, mid)); if (!chat) return true;
    const msg = findMsg(chat, mid); if (!msg || msg.sender !== 'me' || msg.deleted) return true;
    msg.acks = msg.acks || {};
    if ((STATUS_ORDER[status] || 0) > (STATUS_ORDER[msg.acks[uid]] || 0)) msg.acks[uid] = status;
    if (status === 'read') { msg.readBy = msg.readBy || {}; if (!msg.readBy[uid]) msg.readBy[uid] = Date.now(); }
    const ids = rgMemberIds(chat), vals = ids.map(u => STATUS_ORDER[msg.acks[u]] || 0);
    const min = vals.length ? Math.min(...vals) : 3, max = vals.length ? Math.max(...vals) : 3;
    const agg = min >= 3 ? 'read' : min >= 2 ? 'delivered' : max >= 1 ? 'sent' : null;
    if (agg) setMessageStatus(chat.id, mid, agg);
    saveData();
    return true;
}
function rgMarkRead(chat) {                 // I'm looking at the group: tell each sender, naming only this group's messages
    chat.members.forEach(m => {
        const ids0 = chat.messages.filter(x => x.sender === 'them' && x.from === m.id && x.wire && !x.readSent).slice(-150);
        const ids = ids0.map(x => x.wire);
        if (ids.length && netSend2({ t: 'read', with: m.id, ids })) ids0.forEach(x => { x.readSent = true; });
    });
}

// ---------- receiving ----------
async function rgOnIncoming(d, o, mine, opt) {
    opt = opt || {};
    const sender = mine ? rgMe() : d.from;
    if (o.st || o.sd || o.sv) { rsOnIncoming(d, o, mine, sender); return; }
    if (o.gc) { await rgApplyMgmt(sender, o.gc, d.ts, mine); return; }
    const g = o.g, chat = getChat(g.id);
    if (!chat || !rgIsReal(chat)) return;
    if (!mine) {
        if (chat.left || !groupMember(chat, sender)) return;                              // not a member (any more)
        if (chat.sendMessages === 'admins' && rgRoleOf(chat, sender) !== 'admin') return; // announcement-only group
    }
    if (o.ctl) { netApplyCtl(chat, o.ctl, mine, sender); return; }
    if (!g.mid || findMsg(chat, g.mid)) return;
    const extra = netIncomingExtra(chat, o);
    if (o.undecryptable) extra.undecryptable = true;
    if (mine) {
        chat.messages.push(Object.assign({ id: g.mid, text: o.text, sender: 'me', timestamp: d.ts, status: 'sent' }, extra));
        chat.hidden = false; touchChat(chat, d.ts); saveData(); renderSidebar();
        if (!opt.quiet && activeChatId === chat.id) renderMessages('bottom');
        return;
    }
    const mentions = profile.name && o.text.toLowerCase().includes('@' + profile.name.toLowerCase()) ? ['me'] : [];
    if (opt.quiet) {                                                                       // history sync: no sounds or toasts
        chat.messages.push(Object.assign({ id: g.mid, text: o.text, sender: 'them', from: sender, wire: d.id, timestamp: d.ts, status: 'read', mentions }, extra));
        chat.hidden = false; touchChat(chat, d.ts);
        if (!opt.seen) { chat.unread += 1; if (mentions.length) chat.mentioned = true; }
    } else {
        receiveMessage(chat.id, o.text, Object.assign({ id: g.mid, timestamp: d.ts, from: sender, wire: d.id, mentions }, extra));
        if (isViewing(chat.id)) netSend2({ t: 'read', with: sender, ids: [d.id] });
    }
    (extra.media || []).filter(it => it.size <= AUTO_DOWNLOAD_BYTES).forEach(it => netFetchRemote(it.id, true));
}

// make sure every roster member exists locally (name, number) so the UI can show them
async function rgKnowUsers(ids) {
    const unknown = ids.filter(i => i !== rgMe() && !getChat(i));
    if (!unknown.length) return;
    try { const r = await netApi('POST', '/api/users/batch', { ids: unknown }); (r.users || []).forEach(u => { const had = getChat(u.id); const c = netEnsureChat(u); if (!had) c.groupOnly = true; }); } catch (e) { /* names fall back to "Unknown" */ }
    unknown.forEach(i => { if (!getChat(i)) netEnsureChat({ id: i, name: 'Unknown', phone: '' }).groupOnly = true; });
}

function rgEnsureAdmin(chat) {              // same rule on every device, so no extra messages are needed
    if (chat.myRole === 'admin' || chat.members.some(m => m.role === 'admin')) return;
    const first = [rgMe()].concat(rgMemberIds(chat)).sort()[0];
    if (first === rgMe()) { chat.myRole = 'admin'; rgSys(chat, 'You are now an admin'); setTimeout(() => rgPublishSoon(chat), 0); }
    else { const m = groupMember(chat, first); if (m) { m.role = 'admin'; rgSys(chat, `${memberName(first)} is now an admin`); } }
}

async function rgApplyMgmt(sender, gc, ts, mine) {
    const me = rgMe();
    let chat = getChat(gc.id);
    if (chat && !rgIsReal(chat)) return;
    if (gc.op === 'leave') {
        if (!chat) return;
        if (mine) { if (!chat.left) { chat.left = true; rgSys(chat, 'You left', ts); rgRefresh(chat); } return; }
        if (!groupMember(chat, sender)) return;
        chat.members = chat.members.filter(m => m.id !== sender);
        rgSys(chat, `${memberName(sender)} left`, ts);
        rgEnsureAdmin(chat);
        chat.rgKnown = rgMemberIds(chat); chat.rgSig = rgSigOf(chat);
        rgRefresh(chat); return;
    }
    const roster = gc.members, meEntry = roster.find(m => m.id === me), sEntry = roster.find(m => m.id === sender);
    await rgKnowUsers(roster.map(m => m.id));
    chat = getChat(gc.id);                                   // may have been created meanwhile
    const others = roster.filter(m => m.id !== me).map(m => ({ id: m.id, role: m.role }));
    if (!chat) {
        if (!meEntry || !(mine || (sEntry && sEntry.role === 'admin')) || others.length > RG_MAX_MEMBERS) return;
        chat = normalizeChat({ id: gc.id, name: gc.name, type: 'group', real: true, v: gc.v, unread: 0, messages: [], members: others, myRole: meEntry.role,
            description: gc.desc, sendMessages: gc.sendMessages, editInfo: 'admins', addMembers: 'admins', createdBy: sender === me ? 'me' : sender });
        chat.rgKnown = others.map(m => m.id); chat.rgSig = rgSigOf(chat);
        chats.push(chat);
        rgSys(chat, sender === me ? `You created group "${chat.name}"` : `${memberName(sender)} added you to "${chat.name}"`, ts);
        touchChat(chat, ts); rgRefresh(chat);
        return;
    }
    if (gc.v <= (chat.v || 0)) return;                       // old news
    if (!mine && rgRoleOf(chat, sender) !== 'admin') return; // only admins change the roster, name or settings
    const actor = rgActor(sender), before = new Set(rgMemberIds(chat));
    others.forEach(m => { if (!before.has(m.id)) rgSys(chat, `${actor} added ${memberName(m.id)}`, ts); });
    [...before].forEach(id => { if (!others.some(m => m.id === id)) rgSys(chat, `${actor} removed ${memberName(id)}`, ts); });
    others.forEach(m => { const old = groupMember(chat, m.id); if (old && old.role !== m.role) rgSys(chat, m.role === 'admin' ? `${actor} made ${memberName(m.id)} an admin` : `${actor} dismissed ${memberName(m.id)} as admin`, ts); });
    if (meEntry && meEntry.role !== chat.myRole) rgSys(chat, meEntry.role === 'admin' ? `${actor} made you an admin` : `${actor} dismissed you as admin`, ts);
    if (gc.name !== chat.name) rgSys(chat, `${actor} changed the group name to "${gc.name}"`, ts);
    if ((gc.desc || '') !== (chat.description || '')) rgSys(chat, `${actor} changed the group description`, ts);
    if (!meEntry && !chat.left) { chat.left = true; rgSys(chat, `${actor} removed you`, ts); }
    if (meEntry && chat.left) { chat.left = false; chat.archived = false; rgSys(chat, `${actor} added you`, ts); }
    chat.name = gc.name; chat.description = gc.desc; chat.sendMessages = gc.sendMessages;
    chat.editInfo = 'admins'; chat.addMembers = 'admins';
    chat.members = others; if (meEntry) chat.myRole = meEntry.role;
    chat.v = gc.v; chat.rgKnown = others.map(m => m.id); chat.rgSig = rgSigOf(chat);
    touchChat(chat, ts);
    rgRefresh(chat);
}
function rgRefresh(chat) {
    rgSilent = true;
    try { afterChatChange(chat); if (activeChatId === chat.id) renderMessages('keep'); } finally { rgSilent = false; }
    saveData();
}

// ---------- creating ----------
function rgCreate(chat) { chat.v = 0; chat.rgKnown = []; rgPublish(chat); }