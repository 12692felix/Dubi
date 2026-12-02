// Accessibility layer: keyboard access, ARIA roles/labels, live regions and dialog focus handling.
// Kept separate so the rest of the app doesn't need to know about it; runs after app.js.
(function () {
    'use strict';
    const $ = (id) => document.getElementById(id);
    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

    function label(el, text) { if (el && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', text); }

    function enhance() {
        document.querySelectorAll('[role="button"]:not([tabindex])').forEach(el => el.setAttribute('tabindex', '0'));
        document.querySelectorAll('.chat-item:not([tabindex])').forEach(el => {
            el.setAttribute('tabindex', '0'); el.setAttribute('role', 'button');
        });
        document.querySelectorAll('.filters .filter').forEach(el => {
            el.setAttribute('role', 'tab'); el.setAttribute('tabindex', '0');
            el.setAttribute('aria-selected', el.classList.contains('active') ? 'true' : 'false');
        });
        document.querySelectorAll('.chat-filters .chip').forEach(el => el.setAttribute('aria-pressed', el.classList.contains('active') ? 'true' : 'false'));
        document.querySelectorAll('.sp-row[data-id], .sp-row.clickable, .call-row, .status-row').forEach(el => {
            if (!el.hasAttribute('tabindex') && el.tagName !== 'BUTTON') { el.setAttribute('tabindex', '0'); el.setAttribute('role', 'button'); }
        });
        document.querySelectorAll('img:not([alt])').forEach(el => el.setAttribute('alt', ''));
    }

    function once() {
        const tabs = document.querySelector('.filters'); if (tabs) tabs.setAttribute('role', 'tablist');
        const msgs = $('messages'); if (msgs) { msgs.setAttribute('role', 'log'); msgs.setAttribute('aria-live', 'polite'); msgs.setAttribute('aria-relevant', 'additions'); msgs.setAttribute('aria-label', 'Messages'); }
        const toast = $('toast'); if (toast) { toast.setAttribute('role', 'status'); toast.setAttribute('aria-live', 'polite'); }
        const ob = $('offlineBanner'); if (ob) ob.setAttribute('role', 'alert');
        label($('searchInput'), 'Search or start a new chat');
        label($('messageInput'), 'Type a message');
        label($('chatList'), 'Chats');
        const nav = document.querySelector('.sidebar'); if (nav) nav.setAttribute('aria-label', 'Chats');
        const win = $('chatScreen'); if (win) win.setAttribute('role', 'main');
        const v = $('viewer'); if (v) { v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true'); v.setAttribute('aria-label', 'Media viewer'); }
        enhance();
    }

    // one keyboard handler for every custom "button"
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const t = e.target;
        if (!t || !t.matches || !t.matches('[role="button"], [role="tab"], .chat-item, .chip')) return;
        if (t.matches('input, textarea, select, button, a[href]')) return;
        e.preventDefault(); t.click();
    });
    // arrow keys move through the chat list
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const t = document.activeElement;
        if (!t || !t.classList || !t.classList.contains('chat-item')) return;
        const next = e.key === 'ArrowDown' ? t.nextElementSibling : t.previousElementSibling;
        if (next && next.classList.contains('chat-item')) { e.preventDefault(); next.focus(); }
    });

    // dialogs: move focus in, keep it inside, give it back when closed
    let returnTo = null, lastOutside = null;
    document.addEventListener('focusin', (e) => { const m = $('modal'); if (m && !m.contains(e.target)) lastOutside = e.target; });
    function watchModal() {
        const ov = $('modalOverlay'), modal = $('modal'); if (!ov || !modal) return;
        new MutationObserver(() => {
            const open = !ov.classList.contains('hidden');
            if (open && !ov.dataset.a11y) {
                ov.dataset.a11y = '1'; returnTo = lastOutside;
                const h = modal.querySelector('.modal-title'); if (h) { h.id = 'modalTitle'; modal.setAttribute('aria-labelledby', 'modalTitle'); }
                const first = modal.querySelector('input, textarea, select') || modal.querySelector('.modal-btn, button') || modal;
                if (first === modal) modal.setAttribute('tabindex', '-1');
                setTimeout(() => first.focus(), 30);
            } else if (!open && ov.dataset.a11y) {
                delete ov.dataset.a11y;
                if (returnTo && document.contains(returnTo) && returnTo.focus) returnTo.focus();
                returnTo = null;
            }
        }).observe(ov, { attributes: true, attributeFilter: ['class'] });
        ov.addEventListener('keydown', (e) => {
            if (e.key !== 'Tab') return;
            const f = [...modal.querySelectorAll(FOCUSABLE)].filter(x => x.offsetParent !== null);
            if (!f.length) { e.preventDefault(); return; }
            const first = f[0], last = f[f.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        });
    }

    // touch: long-press a message or chat row = right-click menu (iOS Safari never fires "contextmenu" itself)
    let lpTimer = 0, lpX = 0, lpY = 0, lastSynth = 0;
    const lpClear = () => { clearTimeout(lpTimer); lpTimer = 0; };
    document.addEventListener('pointerdown', (e) => {
        if (e.pointerType !== 'touch' || !e.target.closest || !e.target.closest('#messages, #chatList')) return;
        if (e.target.closest('button, a, input, textarea, video, audio')) return;
        lpX = e.clientX; lpY = e.clientY; const target = e.target; lpClear();
        lpTimer = setTimeout(() => {
            lpTimer = 0; lastSynth = Date.now();
            if (navigator.vibrate) try { navigator.vibrate(15); } catch (x) { /* ignore */ }
            target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: lpX, clientY: lpY }));
        }, 450);
    }, { passive: true });
    document.addEventListener('pointermove', (e) => { if (lpTimer && Math.hypot(e.clientX - lpX, e.clientY - lpY) > 10) lpClear(); }, { passive: true });
    ['pointerup', 'pointercancel', 'scroll'].forEach(t => document.addEventListener(t, lpClear, { passive: true, capture: true }));
    document.addEventListener('contextmenu', (e) => { if (e.isTrusted && Date.now() - lastSynth < 1500) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

    let raf = 0;
    function init() {
        once(); watchModal();
        new MutationObserver(() => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; enhance(); }); })
            .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();