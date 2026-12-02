// Installable app: registers the service worker and offers an "Install" banner where the browser supports it.
(function () {
    'use strict';
    const secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if ('serviceWorker' in navigator && secure) {
        window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { /* app works without it */ }));
    }
    let deferred = null;
    const KEY = 'dubi_install_dismissed';
    const dismissed = () => { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; } };
    const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

    function showBanner() {
        if (!deferred || dismissed() || standalone() || document.getElementById('installBanner')) return;
        const b = document.createElement('div'); b.id = 'installBanner'; b.setAttribute('role', 'region'); b.setAttribute('aria-label', 'Install DUBI');
        const t = document.createElement('strong'); t.textContent = 'Install DUBI on this device';
        const go = document.createElement('button'); go.type = 'button'; go.className = 'inst-go'; go.textContent = 'Install';
        const x = document.createElement('button'); x.type = 'button'; x.className = 'inst-x'; x.textContent = '✕'; x.setAttribute('aria-label', 'Dismiss');
        b.append(t, go, x);
        const header = document.querySelector('.sidebar-header'); if (!header) return;
        header.after(b);
        go.addEventListener('click', async () => { b.remove(); try { deferred.prompt(); await deferred.userChoice; } catch (e) { /* ignore */ } deferred = null; });
        x.addEventListener('click', () => { b.remove(); try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignore */ } });
    }
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; showBanner(); });
    window.addEventListener('appinstalled', () => { deferred = null; const b = document.getElementById('installBanner'); if (b) b.remove(); });
})();