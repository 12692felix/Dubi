// =============================================
// DUBI WEB - PANELS & SETTINGS (Phase 6)
// New chat panel, contacts (add/edit), my profile, contact-info drawer,
// settings (theme, wallpaper, privacy, chats, notifications), log out.
// Loaded before app.js; uses app.js / media.js globals at call time.
// =============================================

const SETTINGS_KEY = 'dubi_settings' + NET_SUFFIX;
const PROFILE_KEY = 'dubi_profile' + NET_SUFFIX;
const DEFAULT_ABOUT = 'Hey there! I am using DUBI.';

const WALLPAPERS = [
    { id: 'default', label: 'Doodles', color: null },
    { id: 'sand', label: 'Sand', color: '#efeae2' },
    { id: 'mint', label: 'Mint', color: '#dcefe6' },
    { id: 'sky', label: 'Sky', color: '#dbe8f5' },
    { id: 'blush', label: 'Blush', color: '#f6dede' },
    { id: 'graphite', label: 'Graphite', color: '#2b3338' }
];
const FONT_SIZES = { small: 13, medium: 15, large: 17 };

const settings = Object.assign({
    theme: 'system',          // light | dark | system
    wallpaper: 'default',
    fontSize: 'medium',
    enterSends: true,         // off: Enter makes a new line, Ctrl+Enter sends
    lastSeen: 'everyone',     // everyone | nobody (hiding yours also hides everyone else's)
    readReceipts: true,       // off: no blue ticks for you or for others
    sounds: true,
    notifications: true,
    previews: true            // off: desktop notifications say "New message"
}, (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { return {}; } })());

const profile = Object.assign({
    name: 'DUBI User',
    about: DEFAULT_ABOUT,
    phone: '+254 700 000 000',
    photo: null
}, (() => { try { return JSON.parse(localStorage.getItem(PROFILE_KEY)) || {}; } catch (e) { return {}; } })());

function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* ignore */ } }
function saveProfile() { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch (e) { /* ignore */ } }

// ---------- appearance ----------
const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function applyAppearance() {
    const dark = settings.theme === 'dark' || (settings.theme === 'system' && darkQuery && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    const wp = WALLPAPERS.find(w => w.id === settings.wallpaper) || WALLPAPERS[0];
    const root = document.documentElement.style;
    if (wp.color) { root.setProperty('--wallpaper-color', wp.color); root.setProperty('--wallpaper-image', 'none'); }
    else { root.removeProperty('--wallpaper-color'); root.removeProperty('--wallpaper-image'); }
    root.setProperty('--msg-font', (FONT_SIZES[settings.fontSize] || 15) + 'px');
}
applyAppearance();
if (darkQuery && darkQuery.addEventListener) darkQuery.addEventListener('change', applyAppearance);

function renderProfilePic() {
    const el = $('profilePic');
    if (!el) return;
    if (profile.photo) { el.style.backgroundImage = `url(${profile.photo})`; el.textContent = ''; }
    else { el.style.backgroundImage = ''; el.textContent = (profile.name || 'D').charAt(0).toUpperCase(); }
}

// ---------- side panel stack (new chat, profile, settings pages) ----------
const spStack = [];

function openSidePanel(title, render) {
    spStack.push({ title, render });
    showTopPanel();
}

function showTopPanel() {
    const top = spStack[spStack.length - 1];
    const panel = $('sidePanel');
    if (!top) { panel.classList.add('hidden'); $('spBody').innerHTML = ''; return; }
    $('spTitle').textContent = top.title;
    const body = $('spBody');
    const scroll = body.scrollTop;
    body.innerHTML = '';
    top.render(body);
    body.scrollTop = scroll;
    panel.classList.remove('hidden');
}

function sidePanelBack() {
    spStack.pop();
    showTopPanel();
}

function closeSidePanels() {
    spStack.length = 0;
    showTopPanel();
}

// ---------- tiny UI builders ----------
function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
}

function rowItem(icon, title, sub, onClick) {
    const r = el('div', 'sp-row', `<span class="sp-icon">${icon}</span><div class="sp-text"><div class="sp-title">${escapeHtml(title)}</div>${sub ? `<div class="sp-sub">${escapeHtml(sub)}</div>` : ''}</div>`);
    if (onClick) { r.classList.add('clickable'); r.addEventListener('click', onClick); }
    return r;
}

function toggleRow(title, sub, checked, onChange) {
    const r = el('label', 'sp-row clickable', `<div class="sp-text"><div class="sp-title">${escapeHtml(title)}</div>${sub ? `<div class="sp-sub">${escapeHtml(sub)}</div>` : ''}</div>` +
        `<span class="toggle"><input type="checkbox" ${checked ? 'checked' : ''}><span class="slider"></span></span>`);
    r.querySelector('input').addEventListener('change', (e) => onChange(e.target.checked));
    return r;
}

// Opens a small radio-button modal and calls onPick with the chosen value
function choiceModal(title, options, current, onPick) {
    let chosen = current;
    const body = el('div');
    options.forEach(o => {
        const label = el('label', 'radio-row', `<input type="radio" name="choice" ${o.value === current ? 'checked' : ''}><span>${escapeHtml(o.label)}</span>`);
        label.querySelector('input').addEventListener('change', () => { chosen = o.value; });
        body.appendChild(label);
    });
    openModal({
        title, body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'OK', kind: 'primary', onClick: () => onPick(chosen) }]
    });
}

// ---------- contacts ----------
function slug(name) { return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'contact'; }
function phoneDigits(p) { return String(p || '').replace(/\D/g, ''); }

function openContactForm(chat) {
    const editing = !!chat;
    const body = el('div', 'poll-form',
        '<label class="field-label">Name</label><input type="text" class="field" id="cfName" maxlength="40" autocomplete="off">' +
        '<label class="field-label">Phone number or email</label><input type="text" class="field" id="cfPhone" maxlength="120" placeholder="0712 345 678 or name@mail.com" autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '<div class="cf-help">Examples: 0712 345 678 · +254 712 345 678 · name@example.com</div>' +
        '<div class="cf-hint" id="cfHint" aria-live="polite"></div>' +
        '<div class="form-error" id="cfError"></div>');
    const nameI = body.querySelector('#cfName'), phoneI = body.querySelector('#cfPhone'), err = body.querySelector('#cfError');
    nameI.value = editing ? chat.name : '';
    phoneI.value = editing ? chat.phone : '';

    let saveBtn = null;
    const problem = () => {
        const asTyped = (NET.real && !phoneI.value.includes('@')) ? netNormalizePhoneInput(phoneI.value) : phoneI.value;
        const name = nameI.value.trim(), digits = phoneDigits(asTyped);
        if (!name) return 'Enter a name';
        if (phoneI.value.includes('@')) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(phoneI.value.trim()) ? '' : 'Enter a valid email address'; }
        if (digits.length < 7 || digits.length > 15) return 'Enter a valid phone number or email';
        const dup = chats.find(c => c !== chat && phoneDigits(c.phone) === digits);
        if (dup) return `That number is already saved as ${dup.name}`;
        return '';
    };
    const validate = () => {
        const p = problem();
        err.textContent = (nameI.value || phoneI.value) ? p : '';
        if (saveBtn) saveBtn.disabled = !!p || lookupBlock;
    };
    let lookupBlock = false;
    const hint = body.querySelector('#cfHint');
    nameI.addEventListener('input', validate);
    phoneI.addEventListener('input', () => { lookupBlock = false; hint.textContent = ''; validate(); });
    // WhatsApp-style check: once you finish typing the number, show whether that person is on DUBI (and fill in their name)
    phoneI.addEventListener('change', async () => {
        if (!NET.real || editing) return;
        const typed = phoneI.value.trim(), digits = phoneDigits(typed);
        if (!typed.includes('@') && (digits.length < 7 || digits.length > 15)) return;
        if (typed.includes('@') && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(typed)) return;
        hint.className = 'cf-hint'; hint.textContent = 'Checking…';
        let r;
        try { r = await netLookupContact(typed); } catch (e) { if (phoneI.value.trim() === typed) { hint.textContent = e.message; } return; }
        if (phoneI.value.trim() !== typed) return;      // edited meanwhile
        hint.textContent = '';
        if (!r) {
            lookupBlock = true; hint.className = 'cf-hint cf-no';
            hint.append('Not on DUBI yet. ');
            const inv = el('button', 'link-btn', 'Invite them'); inv.type = 'button'; inv.addEventListener('click', netInvite); hint.appendChild(inv);
        } else if (r.user.id === NET.auth.user.id) { lookupBlock = true; hint.className = 'cf-hint cf-no'; hint.textContent = 'That is you.'; }
        else {
            hint.className = 'cf-hint cf-yes'; hint.textContent = '✓ ' + r.user.name + ' is on DUBI' + (r.user.about ? ' · ' + r.user.about : '');
            if (!nameI.value.trim()) nameI.value = r.user.name;
        }
        validate();
    });

    openModal({
        title: editing ? 'Edit contact' : 'New contact',
        body,
        buttons: [
            { label: 'Cancel', kind: 'plain' },
            {
                label: 'Save', kind: 'primary', disabled: true, ref: (b) => { saveBtn = b; },
                onClick: () => {
                    const name = nameI.value.trim(), phone = phoneI.value.trim();
                    if (!editing && NET.real) {
                        netAddContact(name, phone).then(c => { renderSidebar(); closeSidePanels(); openChat(c.id); showToast('Contact saved'); })
                            .catch(e => showToast(e.message));
                        return;
                    }
                    if (editing) {
                        chat.name = name; chat.phone = phone;
                        saveData();
                        afterChatChange(chat);
                        refreshInfoDrawer();
                        showToast('Contact updated');
                    } else {
                        let id = slug(name);
                        while (getChat(id)) id += '-' + Math.floor(Math.random() * 100);
                        const c = normalizeChat({ id, name, phone, hidden: true, messages: [], lastSeen: Date.now() - 3 * 3600 * 1000 });
                        chats.push(c);
                        saveData();
                        showToast('Contact saved');
                        closeSidePanels();
                        openChat(c.id);
                    }
                    renderSidebar();
                }
            }
        ]
    });
    nameI.focus();
    validate();
}

function openNewChatPanel() {
    openSidePanel('Select contact', (body) => {
        const search = el('div', 'sp-search', '<input type="text" id="ncSearch" placeholder="Search name, number or email" autocomplete="off">');
        body.appendChild(search);
        const actions = el('div');
        actions.appendChild(rowItem('👥', 'New group', '', openNewGroupFlow));
        actions.appendChild(rowItem('➕', 'New contact', 'Add someone by phone number or email', () => openContactForm(null)));
        if (NET.real && navigator.contacts && navigator.contacts.select) actions.appendChild(rowItem('📇', 'Find friends in your phone contacts', 'Only the contacts you pick are checked', importPhoneContacts));
        if (NET.real) actions.appendChild(rowItem('🔗', 'Invite friends to DUBI', 'Share a link to this app', netInvite));
        body.appendChild(actions);
        const head = el('div', 'letter-head nc-head', '');
        body.appendChild(head);
        const list = el('div', 'nc-list');
        body.appendChild(list);

        const input = search.querySelector('input');
        const draw = () => {
            const q = input.value.trim().toLowerCase();
            const digits = phoneDigits(q);
            const all = chats.filter(c => !isGroup(c) && !c.groupOnly);
            const people = all
                .filter(c => !q || c.name.toLowerCase().includes(q) || (digits && phoneDigits(c.phone).includes(digits)))
                .sort((a, b) => a.name.localeCompare(b.name));
            head.textContent = 'Contacts on DUBI · ' + all.length;
            list.innerHTML = '';
            if (!people.length) {
                const none = el('div', 'no-results', all.length ? `No contacts found for "${escapeHtml(input.value.trim())}"` : 'No contacts yet.<br><span class="muted-note">Add a friend by phone number or email to start chatting.</span>');
                if (!all.length || (q && NET.real)) {
                    const add = el('button', 'login-btn nc-add', all.length ? 'Add as new contact' : 'New contact'); add.type = 'button';
                    add.addEventListener('click', () => openContactForm(null)); none.appendChild(add);
                }
                list.appendChild(none); return;
            }
            let letter = '';
            people.forEach(c => {
                const l = c.name.charAt(0).toUpperCase();
                if (l !== letter) { letter = l; list.appendChild(el('div', 'letter-head', escapeHtml(l))); }
                const row = el('div', 'chat-item', `<div class="avatar">${escapeHtml(l)}</div><div class="chat-info"><div class="chat-header-row"><h3>${escapeHtml(c.name)}</h3></div><p>${escapeHtml(c.about || DEFAULT_ABOUT)}</p></div>`);
                row.dataset.id = c.id;
                row.addEventListener('click', () => { closeSidePanels(); openChat(c.id); });
                list.appendChild(row);
            });
        };
        input.addEventListener('input', draw);
        draw();
        input.focus();
    });
}

// Android Chrome can let you pick contacts from the phone. Each picked number is checked against DUBI; the ones on DUBI are added.
async function importPhoneContacts() {
    let picked;
    try { picked = await navigator.contacts.select(['name', 'tel'], { multiple: true }); } catch (e) { showToast("Couldn't open your phone contacts"); return; }
    if (!picked || !picked.length) return;
    const list = picked.slice(0, 25);                       // the server limits lookups, so a batch is capped
    let added = 0, missing = 0, known = 0, stopped = '';
    showToast('Checking ' + list.length + ' contact' + (list.length === 1 ? '' : 's') + '…');
    for (const person of list) {
        const tel = person.tel && person.tel[0]; if (!tel) continue;
        const name = ((person.name && person.name[0]) || '').trim() || 'Contact';
        const who = netNormalizePhoneInput(tel), dig = phoneDigits(who);
        if (chats.some(c => !isGroup(c) && !c.groupOnly && phoneDigits(c.phone) === dig)) { known++; continue; }
        try { await netAddContact(name, who); added++; }
        catch (e) { if (/isn't on DUBI/.test(e.message)) missing++; else if (/own number/.test(e.message) || /country code/.test(e.message)) { /* skip */ } else { stopped = e.message; break; } }
    }
    renderSidebar(); showTopPanel();
    showToast(stopped ? stopped : `${added} added${missing ? `, ${missing} not on DUBI yet` : ''}${known ? `, ${known} already saved` : ''}`);
}

// the "Start chatting" buttons on an empty home screen
document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-empty-act]');
    if (!b) return;
    if (b.dataset.emptyAct === 'new-contact') openContactForm(null); else openNewChatPanel();
});

// ---------- my profile ----------
function cropSquare(file, size) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            const s = Math.min(img.naturalWidth, img.naturalHeight);
            const c = document.createElement('canvas');
            c.width = c.height = size;
            c.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
            URL.revokeObjectURL(url);
            resolve(c.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
        img.src = url;
    });
}

function openProfilePanel() {
    openSidePanel('Profile', (body) => {
        const pic = el('div', 'profile-hero');
        const big = el('div', 'profile-big');
        if (profile.photo) big.style.backgroundImage = `url(${profile.photo})`; else big.textContent = (profile.name || 'D').charAt(0).toUpperCase();
        const file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
        const change = el('button', 'link-btn', profile.photo ? 'Change photo' : 'Add photo');
        change.type = 'button';
        change.addEventListener('click', () => file.click());
        file.addEventListener('change', async () => {
            if (!file.files[0]) return;
            try { profile.photo = await cropSquare(file.files[0], 256); saveProfile(); renderProfilePic(); showTopPanel(); showToast('Profile photo updated'); }
            catch (e) { showToast("Couldn't use that image"); }
        });
        pic.append(big, change, file);
        if (profile.photo) {
            const rm = el('button', 'link-btn', 'Remove photo'); rm.type = 'button';
            rm.addEventListener('click', () => { profile.photo = null; saveProfile(); renderProfilePic(); showTopPanel(); });
            pic.appendChild(rm);
        }
        body.appendChild(pic);

        const field = (label, key, max, note) => {
            const box = el('div', 'profile-field', `<div class="field-label">${label}</div><input type="text" class="field" maxlength="${max}" autocomplete="off">${note ? `<div class="sp-sub">${note}</div>` : ''}`);
            const input = box.querySelector('input');
            input.value = profile[key];
            const commit = () => {
                const v = input.value.trim();
                if (!v) { input.value = profile[key]; return; }
                if (v !== profile[key]) { profile[key] = v; saveProfile(); netPushProfile(); renderProfilePic(); showToast('Saved'); }
            };
            input.addEventListener('blur', commit);
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
            body.appendChild(box);
        };
        field('Your name', 'name', 25, 'This is the name your contacts see.');
        field('About', 'about', 139);
        if (NET.real) {
            body.appendChild(el('div', 'sp-sub', 'Sign-in methods. Link both so you can sign in with either and always stay one account.'));
            [['phone', 'Phone', profile.phone], ['email', 'Email', profile.email]].forEach(([kind, label, value]) => {
                const row = el('div', 'profile-field id-row', `<div class="field-label">${label}</div><div class="id-line"><span class="sp-title"></span></div>`);
                row.querySelector('.sp-title').textContent = value || 'Not linked';
                const btn = el('button', 'link-btn', value ? 'Remove' : 'Link ' + label.toLowerCase());
                btn.type = 'button';
                btn.addEventListener('click', () => openIdentifierDialog(kind, !!value));
                row.querySelector('.id-line').appendChild(btn);
                body.appendChild(row);
            });
        } else {
            if (profile.phone) body.appendChild(el('div', 'profile-field', `<div class="field-label">Phone</div><div class="sp-title">${escapeHtml(profile.phone)}</div>`));
            if (profile.email) body.appendChild(el('div', 'profile-field', `<div class="field-label">Email</div><div class="sp-title">${escapeHtml(profile.email)}</div>`));
        }
    });
}

// ---------- settings ----------
function openSettings() {
    openSidePanel('Settings', (body) => {
        const me = el('div', 'sp-row clickable profile-card', '<div class="avatar"></div><div class="sp-text"><div class="sp-title"></div><div class="sp-sub"></div></div>');
        const av = me.querySelector('.avatar');
        if (profile.photo) av.style.backgroundImage = `url(${profile.photo})`; else av.textContent = profile.name.charAt(0).toUpperCase();
        me.querySelector('.sp-title').textContent = profile.name;
        me.querySelector('.sp-sub').textContent = profile.about;
        me.addEventListener('click', openProfilePanel);
        body.appendChild(me);

        body.appendChild(rowItem('🔒', 'Privacy', 'Last seen, read receipts, blocked contacts', openPrivacySettings));
        if (NET.real) body.appendChild(rowItem('🖥️', 'Linked devices', 'See where you\'re logged in, log out other devices', netOpenDevices));
        body.appendChild(rowItem('💬', 'Chats', 'Theme, wallpaper, font size, Enter key', openChatSettings));
        body.appendChild(rowItem('💾', 'Back up chats', 'Save an encrypted copy of your chats', openBackupExport));
        body.appendChild(rowItem('📥', 'Restore chats', 'Load an encrypted backup file', openBackupRestore));
        if (NET.real) {
            body.appendChild(rowItem('📲', 'Get chats from another device', 'Bring your chat history to this device with a code', netXferGet));
            body.appendChild(rowItem('📤', 'Send chats to another device', 'Send this device\'s history to a new device', netXferSend));
        }
        body.appendChild(rowItem('🔔', 'Notifications', 'Sounds, desktop alerts, previews', openNotificationSettings));
        body.appendChild(rowItem('⌨️', 'Keyboard shortcuts', '', openShortcuts));
        body.appendChild(rowItem('❓', 'Help', 'About DUBI', openHelp));
        const out = rowItem('🚪', 'Log out', NET.real ? 'Ends this session. Your messages stay on the server' : 'Removes all chats and media from this browser', confirmLogout);
        out.classList.add('danger');
        body.appendChild(out);
    });
}

function openPrivacySettings() {
    openSidePanel('Privacy', (body) => {
        body.appendChild(rowItem('👁️', 'Last seen', settings.lastSeen === 'everyone' ? 'Everyone' : 'Nobody (you also won\'t see others\' last seen)', () => {
            choiceModal('Last seen', [{ value: 'everyone', label: 'Everyone' }, { value: 'nobody', label: 'Nobody' }], settings.lastSeen,
                (v) => { settings.lastSeen = v; saveSettings(); netPushPrivacy(); renderHeaderStatus(); showTopPanel(); });
        }));
        body.appendChild(toggleRow('Read receipts', 'If turned off, you won\'t send or get read receipts (blue ticks).', settings.readReceipts,
            (v) => { settings.readReceipts = v; saveSettings(); netPushPrivacy(); }));
        const blocked = chats.filter(c => c.blocked);
        body.appendChild(rowItem('🟢', 'Status', { all: 'My contacts', except: 'My contacts except…', only: 'Only share with…' }[status.privacy.mode], openStatusPrivacy));
        body.appendChild(rowItem('🚫', 'Blocked contacts', blocked.length ? blocked.length + ' blocked' : 'None', blocked.length ? () => openBlockedList() : null));
    });
}

function openBlockedList() {
    openSidePanel('Blocked contacts', (body) => {
        const blocked = chats.filter(c => c.blocked);
        if (!blocked.length) { body.appendChild(el('div', 'no-results', 'No blocked contacts')); return; }
        blocked.forEach(c => {
            const row = el('div', 'chat-item', `<div class="avatar">${escapeHtml(c.name.charAt(0).toUpperCase())}</div><div class="chat-info"><div class="chat-header-row"><h3>${escapeHtml(c.name)}</h3></div><p>${escapeHtml(c.phone || '')}</p></div><button class="link-btn" type="button">Unblock</button>`);
            row.querySelector('button').addEventListener('click', () => { toggleBlock(c.id); showTopPanel(); });
            body.appendChild(row);
        });
    });
}

function openChatSettings() {
    openSidePanel('Chats', (body) => {
        const themeLabel = { light: 'Light', dark: 'Dark', system: 'System default' }[settings.theme];
        body.appendChild(rowItem('🎨', 'Theme', themeLabel, () => {
            choiceModal('Theme', [{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }, { value: 'system', label: 'System default' }], settings.theme,
                (v) => { settings.theme = v; saveSettings(); applyAppearance(); showTopPanel(); });
        }));

        const wp = el('div', 'wallpaper-block', '<div class="sp-title">Chat wallpaper</div>');
        const grid = el('div', 'wallpaper-grid');
        WALLPAPERS.forEach(w => {
            const sw = el('button', 'wp-swatch' + (w.id === settings.wallpaper ? ' active' : ''), escapeHtml(w.label));
            sw.type = 'button';
            sw.dataset.wallpaper = w.id;
            sw.style.background = w.color || 'repeating-linear-gradient(45deg,#efeae2,#efeae2 6px,#e6dfd3 6px,#e6dfd3 12px)';
            if (w.id === 'graphite') sw.style.color = '#fff';
            sw.addEventListener('click', () => { settings.wallpaper = w.id; saveSettings(); applyAppearance(); showTopPanel(); });
            grid.appendChild(sw);
        });
        wp.appendChild(grid);
        body.appendChild(wp);

        const sizeLabel = { small: 'Small', medium: 'Medium', large: 'Large' }[settings.fontSize];
        body.appendChild(rowItem('🔠', 'Font size', sizeLabel, () => {
            choiceModal('Font size', [{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }], settings.fontSize,
                (v) => { settings.fontSize = v; saveSettings(); applyAppearance(); showTopPanel(); });
        }));
        body.appendChild(toggleRow('Enter is send', 'Enter sends your message. Turn off to send with Ctrl+Enter and use Enter for a new line.', settings.enterSends,
            (v) => { settings.enterSends = v; saveSettings(); }));
    });
}

function openNotificationSettings() {
    openSidePanel('Notifications', (body) => {
        body.appendChild(toggleRow('Message sounds', 'Play a sound for incoming and sent messages.', settings.sounds,
            (v) => { settings.sounds = v; saveSettings(); }));
        body.appendChild(toggleRow('Desktop notifications', 'Show an alert when a message arrives while DUBI is in the background.', settings.notifications,
            (v) => {
                settings.notifications = v; saveSettings();
                if (v && 'Notification' in window && Notification.permission === 'default') enableNotifications();
                if (v && 'Notification' in window && Notification.permission === 'denied') showToast('Notifications are blocked in your browser settings');
                if (typeof netPushSync === 'function') netPushSync();
                updateNotifBanner();
            }));
        body.appendChild(toggleRow('Show previews', 'If turned off, notifications only say "New message".', settings.previews,
            (v) => { settings.previews = v; saveSettings(); }));
    });
}

function openShortcuts() {
    const rows = [
        [settings.enterSends ? 'Enter' : 'Ctrl + Enter', 'Send message'],
        [settings.enterSends ? 'Shift + Enter' : 'Enter', 'New line'],
        ['Esc', 'Close the top-most panel, menu or chat'],
        ['← / →', 'Previous / next photo in the viewer']
    ];
    const body = el('div', 'shortcut-list', rows.map(([k, d]) => `<div class="shortcut"><kbd>${k}</kbd><span>${d}</span></div>`).join(''));
    openModal({ title: 'Keyboard shortcuts', body, buttons: [{ label: 'Close', kind: 'primary' }] });
}

function openHelp() {
    const body = el('div', 'modal-text', 'DUBI Web is a WhatsApp-style messenger built with plain HTML, CSS and JavaScript. Everything is stored only in this browser: your chats, settings and media. The contacts are simulated.');
    openModal({ title: 'About DUBI', body, buttons: [{ label: 'Close', kind: 'primary' }] });
}

function confirmLogout() {
    const body = el('p', 'modal-text', 'This deletes all chats, media, contacts and settings from this browser. It cannot be undone.');
    openModal({
        title: 'Log out?', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Log out', kind: 'danger', onClick: logOut }]
    });
}

async function logOut() {
    await netLogout();
    [STORAGE_KEY, SETTINGS_KEY, PROFILE_KEY, NOTIF_DISMISS_KEY, RECENT_EMOJI_KEY, GROUPS_SEEDED_KEY, STATUS_KEY, CALLS_KEY].forEach(k => { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } });
    if (!NET.real) try { await new Promise(r => { const q = indexedDB.deleteDatabase(MEDIA_DB); q.onsuccess = q.onerror = q.onblocked = r; }); } catch (e) { /* ignore */ }
    isActiveTab = false; // stops anything from saving again before the reload
    location.reload();
}

// ---------- contact info drawer ----------
let infoTab = 'media';

function isInfoDrawerOpen() { return !$('infoDrawer').classList.contains('hidden'); }

function openInfoDrawer() {
    if (!getActiveChat()) return;
    closeInChatSearch();
    $('infoDrawer').classList.remove('hidden');
    infoTab = 'media';
    refreshInfoDrawer();
}

function closeInfoDrawer() {
    $('infoDrawer').classList.add('hidden');
    $('infoBody').innerHTML = '';
}

function linksOf(chat) {
    const out = [];
    chat.messages.forEach(m => {
        if (m.deleted || !m.text) return;
        (m.text.match(/https?:\/\/[^\s<>"']+/g) || []).forEach(u => out.push({ url: u, msg: m }));
    });
    return out.reverse();
}

function refreshInfoDrawer() {
    if (!isInfoDrawerOpen()) return;
    const chat = getActiveChat();
    if (!chat) { closeInfoDrawer(); return; }
    const body = $('infoBody');
    const scroll = body.scrollTop;
    body.innerHTML = '';

    if (isGroup(chat)) groupInfoTop(chat, body);
    else {
    const hero = el('div', 'info-hero', `<div class="avatar info-avatar">${escapeHtml(chat.name.charAt(0).toUpperCase())}</div>` +
        `<h2>${escapeHtml(chat.name)}</h2><div class="sp-sub">${escapeHtml(chat.phone || '')}</div>`);
    const edit = el('button', 'link-btn', 'Edit contact'); edit.type = 'button';
    edit.addEventListener('click', () => openContactForm(chat));
    hero.appendChild(edit);
    body.appendChild(hero);

    body.appendChild(el('div', 'info-section', `<div class="sp-sub">About</div><div>${escapeHtml(chat.about || DEFAULT_ABOUT)}</div>`));
    if (chat.real) {
        const enc = el('button', 'info-section info-enc', '<div class="sp-sub">🔒 Encryption</div><div>Messages and files are end-to-end encrypted. Tap to verify the security code.</div>');
        enc.type = 'button';
        enc.addEventListener('click', () => openSecurityCode(chat));
        body.appendChild(enc);
    }
    }

    // Media, links and docs
    const media = [], docs = [];
    chat.messages.forEach(m => {
        if (m.deleted || !m.media) return;
        const visual = m.media.filter(isVisual);
        visual.forEach((x, i) => media.push({ msgId: m.id, idx: i, x }));
        m.media.filter(x => x.kind === 'doc').forEach(x => docs.push({ msg: m, x }));
    });
    media.reverse(); docs.reverse();
    const links = linksOf(chat);

    const tabs = el('div', 'info-tabs');
    [['media', 'Media', media.length], ['links', 'Links', links.length], ['docs', 'Docs', docs.length]].forEach(([id, label, n]) => {
        const t = el('button', 'info-tab' + (infoTab === id ? ' active' : ''), `${label} <span>${n}</span>`);
        t.type = 'button'; t.dataset.tab = id;
        t.addEventListener('click', () => { infoTab = id; refreshInfoDrawer(); });
        tabs.appendChild(t);
    });
    body.appendChild(tabs);

    const pane = el('div', 'info-pane');
    if (infoTab === 'media') {
        if (!media.length) pane.appendChild(el('div', 'drawer-hint', 'No media shared yet'));
        else {
            const grid = el('div', 'media-grid');
            media.forEach(({ msgId, idx, x }) => {
                const c = el('button', 'media-cell', x.thumb ? `<img src="${x.thumb}" alt="">` : '');
                c.type = 'button';
                if (x.kind === 'video') c.appendChild(el('span', 'mp-badge', '▶'));
                c.addEventListener('click', () => openViewer(msgId, idx));
                grid.appendChild(c);
            });
            pane.appendChild(grid);
        }
    } else if (infoTab === 'links') {
        if (!links.length) pane.appendChild(el('div', 'drawer-hint', 'No links shared yet'));
        links.forEach(({ url, msg }) => {
            const a = el('a', 'link-row', `<div class="link-url">${escapeHtml(url)}</div><div class="sp-sub">${formatSidebarTime(msg.timestamp)}</div>`);
            a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
            pane.appendChild(a);
        });
    } else {
        if (!docs.length) pane.appendChild(el('div', 'drawer-hint', 'No documents shared yet'));
        docs.forEach(({ msg, x }) => {
            const ext = fileExt(x.name);
            const r = el('div', 'sp-row clickable', `<div class="doc-icon" style="background:${docColor(ext)}">${escapeHtml(ext.slice(0, 4))}</div><div class="sp-text"><div class="sp-title">${escapeHtml(x.name)}</div><div class="sp-sub">${formatBytes(x.size)} · ${formatSidebarTime(msg.timestamp)}</div></div>`);
            r.addEventListener('click', () => downloadMedia(x));
            pane.appendChild(r);
        });
    }
    body.appendChild(pane);

    // Settings for this chat
    const starred = chat.messages.filter(m => m.starred && !m.deleted).length;
    body.appendChild(rowItem('⭐', 'Starred messages', String(starred), openStarred));
    body.appendChild(toggleRow('Mute notifications', isMuted(chat) ? 'Muted' : '', isMuted(chat), (on) => { if (on) openMuteModal(chat.id); else unmuteChat(chat.id); }));
    const dis = DISAPPEAR_OPTIONS.find(o => o.secs === chat.disappearing);
    body.appendChild(rowItem('🕘', 'Disappearing messages', dis ? dis.label : 'Off', () => openDisappearingModal(chat.id)));
    body.appendChild(rowItem('🔐', 'Encryption', 'Messages and calls are end-to-end encrypted.'));
    if (isGroup(chat)) groupInfoBottom(chat, body);
    else {
    const block = rowItem('🚫', chat.blocked ? `Unblock ${chat.name}` : `Block ${chat.name}`, '', () => toggleBlock(chat.id));
    block.classList.add('danger');
    body.appendChild(block);
    const del = rowItem('🗑️', 'Delete chat', '', () => openDeleteChatModal(chat.id));
    del.classList.add('danger');
    body.appendChild(del);
    }
    body.scrollTop = scroll;
}

// ---------- hooks used by app.js ----------
function panelsReset() { closeInfoDrawer(); }

function panelsEscape() {
    if (isInfoDrawerOpen()) { closeInfoDrawer(); return true; }
    if (spStack.length) { sidePanelBack(); return true; }
    return false;
}

function setupPanels() {
    renderProfilePic();
    $('profilePic').addEventListener('click', openProfilePanel);
    $('newChatBtn').addEventListener('click', openNewChatPanel);
    // floating "new chat" button, like WhatsApp: always one tap from the chat list
    if (!document.getElementById('fabNewChat')) {
        const fab = document.createElement('button');
        fab.id = 'fabNewChat'; fab.type = 'button'; fab.className = 'fab'; fab.setAttribute('aria-label', 'New chat'); fab.title = 'New chat';
        fab.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="currentColor" d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zm-3 9h-4v4h-2v-4H7V9h4V5h2v4h4v2z"/></svg>';
        fab.addEventListener('click', openNewChatPanel);
        (document.querySelector('.sidebar') || document.body).appendChild(fab);
        if (!document.body.dataset.tab) document.body.dataset.tab = 'chats';
    }
    $('spBack').addEventListener('click', sidePanelBack);
    $('infoClose').addEventListener('click', closeInfoDrawer);
    $('chatHeaderInfo').addEventListener('click', openInfoDrawer);
}


// =============================================
// Phase 12: security code + encrypted backup
// =============================================
async function openSecurityCode(chat) {
    if (!NET.real || E2E.unavailable) { showToast('Encryption is not available here'); return; }
    let groups;
    try { groups = await e2eSafetyNumber(chat.id); } catch (e) { showToast("Couldn't load the security code. Check your connection."); return; }
    const code = groups.join(' ');
    const verified = e2eIsVerified(chat.id, code);
    const body = document.createElement('div');
    body.innerHTML = `<p class="modal-text">To check that messages with <b>${escapeHtml(chat.name)}</b> are end-to-end encrypted, compare this code with the one on their screen, in person or over a call. If both match, nobody is in the middle.</p>` +
        `<div class="sec-code">${groups.map(g => `<span>${g}</span>`).join('')}</div>` +
        `<p class="modal-text sec-state">${verified ? '✅ You marked this code as verified.' : 'Not verified yet.'}</p>` +
        '<p class="modal-text sec-note">DUBI uses a simplified, educational encryption scheme. The code changes when either of you adds or removes a device.</p>';
    openModal({
        title: 'Verify security code', body,
        buttons: [{ label: 'Close', kind: 'plain' },
            { label: verified ? 'Remove verification' : 'Mark as verified', kind: 'primary', onClick: () => { e2eSetVerified(chat.id, code, !verified); showToast(verified ? 'Verification removed' : 'Marked as verified'); } }]
    });
}

function downloadTextFile(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function openBackupExport(errorText) {
    if (E2E.unavailable && !window.crypto.subtle) { showToast('Backups need https:// or localhost'); return; }
    const body = document.createElement('div');
    body.className = 'poll-form';
    body.innerHTML = '<p class="modal-text">Your chats are encrypted with a passphrase before they are saved. <b>If you forget it, the backup cannot be opened.</b> Files are re-downloaded from the server when needed (demo-mode photos are not included).</p>' +
        '<label class="field-label">Passphrase (at least 8 characters)</label><input type="password" class="field" id="bkPass" autocomplete="new-password">' +
        '<label class="field-label">Repeat passphrase</label><input type="password" class="field" id="bkPass2" autocomplete="new-password">' +
        `<div class="form-error">${typeof errorText === 'string' ? escapeHtml(errorText) : ''}</div>`;
    openModal({
        title: 'Back up chats', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Create backup', kind: 'primary', onClick: async () => {
            const p1 = body.querySelector('#bkPass').value, p2 = body.querySelector('#bkPass2').value;
            if (p1.length < 8) return openBackupExport('Use at least 8 characters.');
            if (p1 !== p2) return openBackupExport('The passphrases do not match.');
            showToast('Encrypting backup…');
            const data = { mode: NET.real ? 'real' : 'demo', account: NET.real ? NET.auth.user.id : null, exportedAt: Date.now(),
                chats: JSON.parse(JSON.stringify(chats.filter(c => NET.real ? c.real : true))) };
            const text = await e2eBackupEncrypt(data, p1);
            downloadTextFile(`dubi-backup-${new Date().toISOString().slice(0, 10)}.dubibak`, text);
            showToast('Backup saved');
        } }]
    });
    body.querySelector('#bkPass').focus();
}

function openBackupRestore() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.dubibak,application/octet-stream';
    input.addEventListener('change', async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        if (file.size > 200 * 1024 * 1024) { showToast('That file is too large to be a DUBI backup'); return; }
        askBackupPassphrase(await file.text());
    });
    input.click();
}

function askBackupPassphrase(text, errorText) {
    const body = document.createElement('div');
    body.className = 'poll-form';
    body.innerHTML = '<label class="field-label">Backup passphrase</label><input type="password" class="field" id="bkRestorePass" autocomplete="off">' +
        `<div class="form-error">${errorText ? escapeHtml(errorText) : ''}</div>`;
    openModal({
        title: 'Restore chats', body,
        buttons: [{ label: 'Cancel', kind: 'plain' }, { label: 'Restore', kind: 'primary', onClick: async () => {
            try {
                showToast('Decrypting…');
                restoreBackup(await e2eBackupDecrypt(text, body.querySelector('#bkRestorePass').value));
            } catch (e) {
                askBackupPassphrase(text, e.message === 'not_a_backup' ? 'This is not a DUBI backup file.' : 'Wrong passphrase.');
            }
        } }]
    });
    body.querySelector('#bkRestorePass').focus();
}

// merge a decrypted backup into the current chats (never deletes anything; skips messages that already exist)
function restoreBackup(data) {
    if (!data || !Array.isArray(data.chats) || data.mode !== (NET.real ? 'real' : 'demo')) { showToast(`That backup is for ${data && data.mode === 'real' ? 'a real account' : 'demo mode'}. Switch modes to restore it.`); return; }
    if (NET.real && data.account !== NET.auth.user.id) { showToast('That backup belongs to a different account'); return; }
    let added = 0, touched = 0;
    data.chats.forEach(bc => {
        if (!bc || typeof bc.id !== 'string' || !Array.isArray(bc.messages)) return;
        let c = getChat(bc.id);
        if (!c) { c = normalizeChat(Object.assign({}, bc, { messages: [] })); c.hidden = false; chats.push(c); }
        const have = new Set(c.messages.map(m => m.id));
        const fresh = bc.messages.filter(m => m && m.id && !have.has(m.id));
        if (fresh.length) { fresh.forEach(m => { delete m.upload; c.messages.push(m); }); c.messages.sort((a, b) => a.timestamp - b.timestamp); touchChat(c, c.messages[c.messages.length - 1].timestamp); touched++; added += fresh.length; }
    });
    saveData(); renderSidebar();
    if (activeChatId) renderMessages('keep');
    showToast(added ? `Restored ${added} message${added === 1 ? '' : 's'} in ${touched} chat${touched === 1 ? '' : 's'}` : 'Nothing new to restore');
}

// ---------- link / remove a sign-in address ----------
// Adding sends a code to the NEW address; removing sends a code to the address being removed. Either way you prove you control it.
function openIdentifierDialog(kind, removing) {
    const nice = kind === 'phone' ? 'phone number' : 'email address';
    const current = kind === 'phone' ? profile.phone : profile.email;
    const body = el('div', 'poll-form',
        (removing ? `<div class="sp-sub" id="idInfo">We will send a code to ${escapeHtml(current)} to confirm you want to remove it. You can only remove it while your other sign-in method is linked.</div>`
                  : `<label class="field-label" for="idValue">Your ${nice}</label><input type="${kind === 'email' ? 'email' : 'tel'}" class="field" id="idValue" maxlength="120" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${kind === 'email' ? 'you@example.com' : '+254 7XX XXX XXX'}">`) +
        '<div id="idCodeBox" class="hidden"><label class="field-label" for="idCode">6-digit code</label><input class="field" id="idCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></div>' +
        '<div class="form-error" id="idErr"></div><button type="button" class="login-btn" id="idGo">Send code</button>');
    const valueI = body.querySelector('#idValue'), codeBox = body.querySelector('#idCodeBox'), codeI = body.querySelector('#idCode'), err = body.querySelector('#idErr'), go = body.querySelector('#idGo');
    let sent = false, target = removing ? current : '';
    const messages = { invalid_phone: 'Enter the number with the country code', invalid_email: 'Enter a valid email address', wrong: 'That code is not right.', expired: 'The code expired. Tap Send code again.',
        too_many_attempts: 'Too many attempts. Tap Send code for a new one.', too_many_requests: 'Too many codes requested. Try again later.', identifier_in_use: 'That ' + nice + ' already belongs to another DUBI account. Sign in there, remove it from that account, then link it here. (Chats do not move between accounts.)',
        remove_first: 'You already have a ' + (kind === 'phone' ? 'phone number' : 'email') + ' linked. Remove it first, then link the new one.', last_identifier: 'Link your other sign-in method first. You need at least one.', email_disabled: 'Email sign-in is off on this server.' };
    go.addEventListener('click', async () => {
        err.textContent = ''; go.disabled = true;
        try {
            if (!sent) {
                if (!removing) target = valueI.value.trim();
                const r = await netIdRequest(kind, target);
                sent = true; codeBox.classList.remove('hidden'); go.textContent = removing ? 'Remove' : 'Link';
                if (valueI) valueI.readOnly = true;
                err.textContent = r.via === 'console' ? '(Demo: the code is printed in the server console.)' : 'Code sent. Check your ' + (kind === 'email' ? 'inbox and spam folder.' : 'messages.');
                codeI.focus();
            } else if (removing) { await netIdRemove(kind, codeI.value.trim()); closeModal(); showTopPanel(); showToast('Removed'); }
            else { await netIdVerify(kind, target, codeI.value.trim()); closeModal(); showTopPanel(); showToast('Linked'); }
        } catch (e) { err.textContent = messages[e.message] || 'Something went wrong. Try again.'; }
        go.disabled = false;
    });
    openModal({ title: removing ? 'Remove ' + nice : 'Link your ' + nice, body, buttons: [{ label: 'Close', kind: 'plain' }] });
}