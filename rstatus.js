// =============================================
// DUBI WEB - REAL STATUS UPDATES (Phase 16)
// A status update is sent, end-to-end encrypted, to each contact allowed to see it (one envelope each).
// Photos/videos are encrypted once, uploaded once, and the key travels inside each envelope.
// Views come back to the poster as small encrypted messages; deleting sends a delete notice.
// Loaded after status.js and rgroups.js.
// =============================================
const rsMe = () => NET.auth.user.id;
const rsAudience = () => allowedViewers().filter(c => c.real && !isGroup(c) && !c.groupOnly).map(c => c.id);

function rsFanout(ids, base, body, mids, ts) {
    [...new Set(ids)].filter(u => u && u !== rsMe()).forEach(u => netPost(u, `${base}~${u}`, body, ts || Date.now(), mids || []));
}

async function rsPublish(post, blob) {
    try {
        const st = { id: post.id, kind: post.kind, ts: post.timestamp };
        let mids = [];
        if (post.kind === 'text') { st.text = post.text; st.bg = post.bg; st.font = post.font || 0; }
        else {
            if (!blob) throw new Error('no_file');
            const sealed = await e2eEncryptFile(blob);                     // the server only ever stores ciphertext
            netUploads[post.id] = { xhr: null, aborted: false };
            let mid;
            try { mid = await netUploadBlob(sealed.cipher, post.id, () => {}); } finally { delete netUploads[post.id]; }
            Object.assign(post, { mid, key: sealed.key, iv: sealed.iv, size: blob.size, mime: blob.type || (post.kind === 'image' ? 'image/jpeg' : 'video/mp4') });
            st.caption = post.caption || '';
            st.media = { mid, key: sealed.key, iv: sealed.iv, mime: post.mime, size: blob.size, w: post.w, h: post.h, duration: post.duration || 0, thumb: post.thumb };
            mids = [mid];
        }
        post.audience = rsAudience();
        saveStatus();
        rsFanout(post.audience, post.id, { st }, mids, post.timestamp);
    } catch (e) {
        console.warn('status not sent', e);
        status.posts = status.posts.filter(p => p.id !== post.id); saveStatus();
        if (typeof renderStatusList === 'function') renderStatusList();
        showToast(e.status === 413 ? 'That file is too large for a status' : "Couldn't post your status. Try again.");
    }
}

function rsDelete(post) {
    const ids = (post.audience || []).filter(id => { const c = getChat(id); return c && !c.blocked; });
    rsFanout(ids, 'd' + post.id, { sd: { id: post.id } });
}

function rsSendView(post) {
    if (post.viewSent || !settings.readReceipts || post.owner === 'me') return;     // views follow the read-receipts setting
    post.viewSent = true; saveStatus();
    netPost(post.owner, `v${post.id}~${rsMe()}`, { sv: { id: post.id } }, Date.now());
}

function rsOnIncoming(d, o, mine, sender) {
    if (o.st) {
        const s = o.st;
        if (status.posts.some(p => p.id === s.id)) return;
        if (Date.now() - s.ts > STATUS_TTL_MS) return;                                // already expired
        const owner = mine ? 'me' : sender;
        if (!mine) { const c = getChat(sender); if (!c || c.blocked) return; }
        const post = { id: s.id, owner, kind: s.kind, timestamp: Math.min(s.ts, Date.now()), seen: mine, viewedBy: [] };
        if (s.kind === 'text') Object.assign(post, { text: s.text, bg: s.bg, font: s.font });
        else {
            const m = s.media;
            Object.assign(post, { caption: s.caption, mediaId: 'r_st_' + m.mid, mid: m.mid, key: m.key, iv: m.iv, mime: m.mime, size: m.size, w: m.w, h: m.h, duration: m.duration, thumb: m.thumb });
            if (m.size <= AUTO_DOWNLOAD_BYTES && !mine) netFetchRemote(post.mediaId, true);
        }
        status.posts.push(post); saveStatus();
        if ($('tab-status').classList.contains('active')) renderStatusList(); else updateStatusDot();
        return;
    }
    if (o.sd) {                                                                        // only the poster can delete their own update
        const owner = mine ? 'me' : sender;
        const had = status.posts.length;
        status.posts = status.posts.filter(p => !(p.id === o.sd.id && p.owner === owner));
        if (status.posts.length !== had) { saveStatus(); if (sv.open) { sv.posts = postsOf(sv.posts[0] ? sv.posts[0].owner : 'me'); if (!sv.posts.length) closeStatusViewer(); else sv.pi = Math.min(sv.pi, sv.posts.length - 1); } renderStatusList(); }
        return;
    }
    if (o.sv && !mine) {                                                               // somebody viewed my update
        const p = status.posts.find(x => x.id === o.sv.id && x.owner === 'me');
        if (p && getChat(sender)) addView(p.id, sender);
    }
}