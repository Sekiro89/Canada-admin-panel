// Named sign-ins, end to end over HTTP, with made-up names. A small stand-in plays the web server: it checks a name and
// password when a request carries one, and passes everything else on (docs/ACCOUNTS.md, step 3).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
process.env.ACCOUNTS_DIR = DIR;
process.env.ACCOUNTS = 'on';
process.env.DASHBOARD_URL = 'https://dashboard.example';
const A = require('../accounts');
const FILE = path.join(DIR, 'accounts.json');
const TEAM = `Basic ${Buffer.from('teammate:right').toString('base64')}`;
const GOOD = 'maple leaf 42 river';

const app = http.createServer(async (req, res) => {
  if (await A.gate(req, res)) return;
  const me = A.who(req);
  res.writeHead(200); res.end(JSON.stringify({ reached: req.url, me }));
});
const front = http.createServer((req, res) => {
  if (req.headers.authorization !== undefined && req.headers.authorization !== TEAM) { res.writeHead(401, { 'X-From': 'front' }); res.end(); return; }
  const up = http.request({ port: app.address().port, path: req.url, method: req.method, headers: { ...req.headers, 'x-forwarded-for': `${req.headers['x-forwarded-for'] || ''}, ${req.headers['x-test-ip'] || '10.0.0.1'}` } },
    (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  req.pipe(up);
});
const listen = (s) => new Promise((r) => { s.listen(0, '127.0.0.1', r); });
test.before(async () => { await listen(app); await listen(front); });
test.after(() => { for (const s of [app, front]) { s.closeAllConnections(); s.close(); } fs.rmSync(DIR, { recursive: true, force: true }); });

const call = async (url, { body, headers = {}, jar } = {}) => {
  const r = await fetch(`http://127.0.0.1:${front.address().port}${url}`, {
    redirect: 'manual', method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { ...(body && { 'Content-Type': 'application/json', 'X-Dashboard': '1' }), ...(jar && { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') }), ...headers },
  });
  for (const c of r.headers.getSetCookie()) {
    assert.match(c, /Path=\/; Max-Age=\d+; Secure; HttpOnly; SameSite=Lax$/);
    const [, k, v] = /^([^=]+)=([^;]*)/.exec(c);
    if (jar) { if (v) jar[k] = v; else delete jar[k]; }
  }
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* a page */ }
  return { code: r.status, text, json, headers: r.headers };
};
const cli = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'account.js'), ...args], { encoding: 'utf8', stdio: 'pipe' });
const tokenIn = (out) => /https:\/\/dashboard\.example\/set-password#([0-9a-f]{64})\n/.exec(out)[1];
const setUp = async (name, ip) => {
  const jar = {};
  const r = await call('/auth/password', { body: { token: A.add(name).token, password: GOOD }, jar, headers: { 'x-test-ip': ip } });
  assert.equal(r.code, 200);
  return jar;
};
const edit = (change) => { const s = JSON.parse(fs.readFileSync(FILE)); change(s.accounts); fs.writeFileSync(FILE, JSON.stringify(s)); };

test('nobody gets in without a sign-in', async () => {
  for (const u of ['/', '/app.js', '/index.html', '/nothing', '/api', '//api/data']) {
    const r = await call(u); assert.equal(r.code, 302, u); assert.equal(r.headers.get('location'), '/signin');
  }
  for (const u of ['/api/data', '/api/me', '/api/settings', '/api/pricing', '/api/postings/cc/1']) assert.equal((await call(u)).code, 401, u);
  assert.equal((await call('/api/data', { jar: { '__Host-dash': 'f'.repeat(64) } })).code, 401);
  for (const u of ['/signin', '/set-password']) assert.match((await call(u)).text, /<form/);
  for (const u of ['/app.css', '/auth.js', '/fonts/fonts.css']) assert.equal((await call(u)).json.reached, u);
});

test('the team signs in as before and reaches everything', async () => {
  const h = { headers: { Authorization: TEAM } };
  for (const u of ['/', '/api/data', '/api/settings', '/api/pricing']) assert.deepEqual((await call(u, h)).json.me, { name: 'teammate', team: true, edits: false, label: 'teammate' }, u);
  const wrong = await call('/api/data', { headers: { Authorization: `Basic ${Buffer.from('teammate:wrong').toString('base64')}` } });
  assert.equal(wrong.headers.get('x-from'), 'front');
  const jar = {};
  const ask = await call('/team', { jar });
  assert.equal(ask.code, 401); assert.match(ask.headers.get('www-authenticate'), /^Basic /); assert.deepEqual(jar, {});
  const inn = await call('/team', { ...h, jar });
  assert.equal(inn.code, 302); assert.equal(inn.headers.get('location'), '/');
  const later = await call('/', { jar });   // same browser, password no longer remembered: the usual prompt, not a way in
  assert.equal(later.code, 401); assert.match(later.headers.get('www-authenticate'), /^Basic /);
});

test('link, password, sign in, sign out', async () => {
  const token = tokenIn(cli('add', 'Sample-Client'));
  assert.match(cli('list'), /^sample-client {2}see and print {2}on {2}no password yet {2}open link until /);
  assert(!fs.readFileSync(FILE, 'utf8').includes(token));

  for (let i = 0; i < 5; i++) {   // previews and second looks do not use it up
    assert.equal((await call('/set-password')).code, 200);
    assert.deepEqual((await call('/auth/link', { body: { token } })).json, { name: 'sample-client', min: 10 });
  }
  assert.equal((await call('/auth/signin', { body: { name: 'sample-client', password: '' }, headers: { 'x-test-ip': '10.1.0.1' } })).code, 403);
  for (const password of ['short', 'my sample-client pw', 'aaaaaaaaaaaa', 'x'.repeat(201), 12345678901, null]) assert.equal((await call('/auth/password', { body: { token, password } })).code, 400, String(password));

  const jar = {};
  const both = await Promise.all([1, 2].map((n) => call('/auth/password', { body: { token, password: `${GOOD} ${n}` }, jar: n === 1 ? jar : {} })));
  assert.deepEqual(both.map((r) => r.code).sort(), [200, 410]);   // sent twice at once: saved once
  const password = `${GOOD} ${both[0].code === 200 ? 1 : 2}`;
  assert.equal((await call('/auth/link', { body: { token } })).code, 410);
  assert.equal((await call('/auth/password', { body: { token, password: GOOD } })).code, 410);
  assert(!fs.readFileSync(FILE, 'utf8').includes(GOOD));
  assert.equal(fs.statSync(FILE).mode & 0o777, 0o600);

  const phone = { '__Host-dash-team': '1' };
  assert.equal((await call('/auth/signin', { body: { name: ' SAMPLE-client ', password }, jar: phone })).code, 200);
  assert.deepEqual(Object.keys(phone), ['__Host-dash']);
  assert.deepEqual((await call('/api/me', { jar: phone })).json, { name: 'sample-client', team: false });
  const copy = { ...phone };
  assert.equal((await call('/auth/signout', { body: {}, jar: phone })).code, 200);
  assert.deepEqual(phone, {});
  assert.equal((await call('/api/data', { jar: copy })).code, 401);
});

test('what an account reaches, and only one can edit', async () => {
  const jar = await setUp('viewer-1', '10.2.0.1');
  for (const u of ['/', '/app.js', '/api/data', '/api/postings/cc/1']) assert.equal((await call(u, { jar })).json.me.edits, false, u);
  for (const u of ['/api/settings', '/api/settings/cc/keys', '/api/pricing', '/api/pricing/cc/save', '/api/tickets', '/api/postings', '/api/data/../settings']) {
    assert.equal((await call(u, { jar })).code, 403, u);
    assert.equal((await call(u, { jar, body: {} })).code, 403, u);
  }
  const other = await setUp('viewer-1b', '10.2.0.2');
  const edits = async () => Promise.all([jar, other].map(async (j) => (await call('/api/data', { jar: j })).json.me.edits));
  cli('editor', 'viewer-1');
  assert.deepEqual((await call('/api/data', { jar })).json.me, { name: 'viewer-1', team: false, edits: true, label: 'account:viewer-1' });
  assert.deepEqual(await edits(), [true, false]);
  assert.match(cli('editor', 'viewer-1b'), /"viewer-1" can now only see and print/);   // moved in one step, no new sign-in
  assert.deepEqual(await edits(), [false, true]);
  assert.throws(() => cli('editor', 'missing')); assert.throws(() => cli('editor'));
  assert.deepEqual(await edits(), [false, true]);
  cli('off', 'viewer-1b'); cli('on', 'viewer-1b');   // comes back as see and print
  assert.match(cli('list'), /viewer-1b {2}see and print/);
  cli('editor', 'viewer-1'); cli('editor', '--none');
  assert.equal((await call('/api/data', { jar })).json.me.edits, false);
  // the browser also remembers a team password: the account stays an account until "Team sign-in" is pressed
  assert.equal((await call('/api/settings', { jar, headers: { Authorization: TEAM } })).code, 403);
  await call('/team', { jar, headers: { Authorization: TEAM } });
  assert.equal((await call('/api/settings', { jar, headers: { Authorization: TEAM } })).json.me.team, true);
});

test('expired links and sessions, new links, turning off', async () => {
  const jar = await setUp('viewer-2', '10.3.0.1');
  const first = tokenIn(cli('link', 'viewer-2')), second = tokenIn(cli('link', 'viewer-2'));
  assert.equal((await call('/auth/link', { body: { token: first } })).code, 410);
  assert.equal((await call('/api/data', { jar })).code, 200);   // still signed in until the new password is saved
  edit((a) => { assert(Math.abs(a['viewer-2'].link.expires - Date.now() - 7 * 864e5) < 60000); a['viewer-2'].link.expires = Date.now() - 1; });
  assert.equal((await call('/auth/password', { body: { token: second, password: GOOD } })).code, 410);
  const third = tokenIn(cli('link', 'viewer-2'));
  assert.equal((await call('/auth/password', { body: { token: third, password: `${GOOD} new` } })).code, 200);
  assert.equal((await call('/api/data', { jar })).code, 401);
  assert.equal((await call('/auth/signin', { body: { name: 'viewer-2', password: GOOD } })).code, 403);
  assert.equal((await call('/auth/signin', { body: { name: 'viewer-2', password: `${GOOD} new` }, jar })).code, 200);
  edit((a) => { a['viewer-2'].sessions.forEach((s) => { s.expires = Date.now() - 1; }); });
  assert.equal((await call('/api/data', { jar })).code, 401);
  assert.equal((await call('/auth/signin', { body: { name: 'viewer-2', password: `${GOOD} new` }, jar })).code, 200);
  const open = tokenIn(cli('link', 'viewer-2'));
  cli('off', 'viewer-2');
  assert.equal((await call('/api/data', { jar })).code, 401);
  assert.equal((await call('/auth/link', { body: { token: open } })).code, 410);
  assert.equal((await call('/auth/signin', { body: { name: 'viewer-2', password: `${GOOD} new` } })).code, 403);
  assert.throws(() => cli('link', 'viewer-2'), /turned off/);
});

test('requests from other sites, bad input and guessing', async () => {
  const ip = { 'x-test-ip': '10.4.0.1' }, body = { name: 'nobody-here', password: 'x' };
  assert.equal((await call('/auth/signin', { body, headers: { ...ip, 'X-Dashboard': '' } })).code, 403);
  assert.equal((await call('/auth/signin', { body, headers: { ...ip, Origin: 'https://evil.example' } })).json.error, 'This request did not come from the dashboard page.');
  assert.equal((await call('/auth/signin')).code, 405);
  for (const name of ['__proto__', 'constructor', { a: 1 }, null]) assert.equal((await call('/auth/signin', { body: { name, password: 'x' }, headers: { 'x-test-ip': '10.4.0.2' } })).code, 403);
  for (const token of ['', null, {}, 'x'.repeat(64)]) assert.equal((await call('/auth/link', { body: { token } })).code, 410);
  assert.equal((await call('/auth/link', { body: { token: 'x'.repeat(5000) } })).code, 400);
  await setUp('viewer-3', '10.4.0.3');
  const codes = (await Promise.all(Array.from({ length: 14 }, (_, i) => call('/auth/signin', { body: { name: 'viewer-3', password: `guess ${i}` }, headers: { ...ip, 'X-Forwarded-For': `1.2.3.${i}` } })))).map((r) => r.code);
  assert.deepEqual(codes.sort(), [...Array(10).fill(403), ...Array(4).fill(429)]);
  assert.equal((await call('/auth/signin', { body: { name: 'viewer-3', password: GOOD }, headers: ip })).code, 429);
  assert.equal((await call('/auth/signin', { body: { name: 'viewer-3', password: GOOD }, headers: { 'x-test-ip': '10.4.0.4' } })).code, 200);   // the real person, elsewhere
});

test('the command refuses mistakes', () => {
  cli('add', 'taken');
  for (const args of [['add', 'x'], ['add', '__proto__'], ['add', 'someone', 'edit'], ['add'], ['add', 'taken'], ['link', 'missing'], ['off', 'missing'], ['bogus']]) assert.throws(() => cli(...args), args.join(' '));
  assert.throws(() => execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'account.js'), 'add', 'someone'], { env: { ...process.env, ACCOUNTS: 'no' }, stdio: 'pipe' }), /not switched on/);
  assert(!cli('list').includes('someone'));
});

test('switched off, nothing changes', async () => {
  process.env.ACCOUNTS = '';
  try {
    assert.equal((await call('/api/settings', { headers: { Authorization: TEAM } })).json.me.name, 'teammate');
    assert.equal((await call('/signin', { headers: { Authorization: TEAM } })).json.reached, '/signin');
    assert.deepEqual((await call('/api/me', { headers: { Authorization: TEAM } })).json, { name: 'teammate', team: true });
  } finally { process.env.ACCOUNTS = 'on'; }
});
