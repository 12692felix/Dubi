'use strict';
// Run before going live:  node server/preflight.js   (reads the same environment variables as the server)
const e = process.env, out = [];
const add = (level, msg) => out.push([level, msg]);
if (e.NODE_ENV !== 'production') add('warn', 'NODE_ENV is not "production".');
if (e.DUBI_HTTPS !== '1') add('warn', 'DUBI_HTTPS=1 is not set: no HSTS header. Set it once your HTTPS proxy works.');
if (e.DUBI_REQUIRE_E2EE === '0') add('fail', 'DUBI_REQUIRE_E2EE=0 allows unencrypted messages.');
if (e.DUBI_FIXED_OTP) add('fail', 'DUBI_FIXED_OTP is set: everyone can log in with that code. Remove it.');
const p = (e.DUBI_SMS_PROVIDER || '').toLowerCase();
if (!p) add(e.DUBI_ALLOW_CONSOLE_OTP === '1' ? 'warn' : 'fail', 'No SMS provider: login codes would only appear in the server log' + (e.DUBI_ALLOW_CONSOLE_OTP === '1' ? ' (allowed by DUBI_ALLOW_CONSOLE_OTP=1; fine for a private trial only).' : '.'));
else { try { require('./sms').createSms(e); add('ok', 'SMS provider: ' + p); } catch (x) { add('fail', x.message); } }
if (e.DUBI_TRUST_PROXY !== '1') add('warn', 'DUBI_TRUST_PROXY is not 1: behind a proxy every user would share one IP for rate limits.');
else add('ok', 'DUBI_TRUST_PROXY=1: only correct if the server is reachable ONLY through your proxy (never expose port 3000 directly).');
{ const mp = (e.DUBI_MAIL_PROVIDER || '').toLowerCase();
  if (!mp) add('warn', 'No email provider: email sign-in is switched off in production (phone sign-in still works).');
  else { try { require('./mailer').createMailer(e); add('ok', 'Email provider: ' + mp); } catch (x) { add('fail', x.message); } } }
if (!e.DUBI_TURN_URL) add('warn', 'No TURN server: calls can fail between some mobile networks.'); else if (!e.DUBI_TURN_SECRET) add('fail', 'DUBI_TURN_URL needs DUBI_TURN_SECRET.');
if (!e.DUBI_DB) add('warn', 'DUBI_DB not set: data goes to the default folder; make sure it is a persistent, backed-up volume.');
out.forEach(([l, m]) => console.log({ ok: '  ok  ', warn: ' warn ', fail: ' FAIL ' }[l] + m));
const fails = out.filter(o => o[0] === 'fail').length;
console.log(fails ? `\n${fails} problem(s) to fix before going live.` : '\nNo blocking problems.');
process.exit(fails ? 1 : 0);