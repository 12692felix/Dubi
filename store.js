'use strict';
// Tiny JSON-file store with debounced atomic writes.
// Stand-in for SQLite/Postgres: everything else talks to this module only.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function openStore(file) {
    let db = { secret: crypto.randomBytes(32).toString('hex'), users: {}, sessions: {}, messages: {}, calls: {}, media: {}, seq: 0 };
    if (file) {
        try { db = Object.assign(db, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { /* new db */ }
    }
    let timer = null;
    function flush() {
        timer = null;
        if (!file) return;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(db));
        fs.renameSync(tmp, file);
    }
    function save() { if (!timer) timer = setTimeout(flush, 150); }
    function close() { if (timer) { clearTimeout(timer); flush(); } }
    save();
    return { db, save, close };
}
module.exports = { openStore };