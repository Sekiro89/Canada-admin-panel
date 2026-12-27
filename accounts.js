// Named sign-ins with a password the person sets themselves, beside the web server's own sign-in list.
// Setup and rules: docs/ACCOUNTS.md. Off unless ACCOUNTS=on in the dashboard's .env; off = everything works as before.
//
// Two kinds of people reach the dashboard:
//   team      let through by the web server's basic auth, which has already checked the password. Everything as before.
//   account   listed in data/accounts.json, signed in here with a session cookie. Sees and prints. One account at most,
//             the one named as `editor` in that file, may also save job postings. None reaches payment settings or pricing.
//
// The web server MUST check every request that carries an Authorization header; this file trusts the name in it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const DATA = process.env.ACCOUNTS_DIR || path.join(__dirname, 'data');   // ACCOUNTS_DIR: tests only
const FILE = path.join(DATA, 'accounts.json');
const AUDIT = path.join(DATA, 'accounts-audit.jsonl');
const LINK_DAYS = 7, SESSION_DAYS = 14, DAY = 24 * 60 * 60 * 1000;
const MIN_PASSWORD = 10, MAX_PASSWORD = 200, BODY_LIMIT = 4 * 1024;
const COOKIE = '__Host-dash', TEAM_COOKIE = '__Host-dash-team';

const enabled = () => process.env.ACCOUNTS === 'on';
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const cleanName = (v) => String(v || '').trim().toLowerCase();

// ---------------------------------------------------------------- the file
// Passwords, links and sessions are stored as hashes only. The command line and the running dashboard both write here,
// so every write holds a lock file and replaces the file in one step.
function read() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return { editor: null, accounts: {} }; throw e; }
}
const find = (store, name) => (Object.hasOwn(store.accounts, name) ? store.accounts[name] : null);

function update(change) {
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const lock = `${FILE}.lock`;
  for (let tries = 0; ; tries++) {
    try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
      if (age > 10000) fs.rmSync(lock, { force: true });   // left behind by a crash
      else if (tries > 100) throw new Error('The accounts file is busy. Try again.');
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const store = read();
    const result = change(store);
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
    if (process.getuid && process.getuid() === 0) { const o = fs.statSync(DATA); fs.chownSync(tmp, o.uid, o.gid); }
    fs.renameSync(tmp, FILE);
    return result;
  } finally { fs.rmSync(lock, { force: true }); }
}

function audit(entry) {
  try {
    fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
    fs.appendFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch (e) { console.error('[accounts] audit write failed', e.message); }
}

// ---------------------------------------------------------------- what the command line does (scripts/account.js)
function mustFind(store, name) {
  const a = find(store, name);
  if (!a) throw new Error(`There is no account called "${name}".`);
  return a;
}
function newLink(a) {
  const token = crypto.randomBytes(32).toString('hex');   // hex: chat apps cut trailing - and _ off links
  a.link = { hash: sha(token), expires: Date.now() + LINK_DAYS * DAY };
  return { token, expires: a.link.expires };
}
function add(rawName) {
  const name = cleanName(rawName);
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(name)) throw new Error('A username is 3 to 32 letters, digits, dots, dashes or underscores, and starts with a letter or digit.');
  const link = update((s) => {
    if (find(s, name)) throw new Error(`"${name}" already exists. Use "link" for a new link.`);
    s.accounts[name] = { off: false, password: null, sessions: [], created: new Date().toISOString() };
    return newLink(s.accounts[name]);
  });
  audit({ account: name, action: 'created' });
  return { name, ...link };
}
function link(rawName) {
  const name = cleanName(rawName);
  const l = update((s) => {
    const a = mustFind(s, name);
    if (a.off) throw new Error(`"${name}" is turned off. Turn it on first.`);
    return newLink(a);
  });
  audit({ account: name, action: 'new link' });
  return { name, ...l };
}
// Only one account can edit, so naming a new editor takes it from the one before. null = no account edits.
function setEditor(rawName) {
  const name = rawName === null ? null : cleanName(rawName);
  const before = update((s) => {
    if (name !== null && mustFind(s, name).off) throw new Error(`"${name}" is turned off. Turn it on first.`);
    const was = s.editor || null;
    s.editor = name;
    return was;
  });
  audit({ account: name, action: 'editor', before });
  return { name, before };
}
const editorAccount = () => (enabled() && read().editor) || null;
function setOff(rawName, off) {
  const name = cleanName(rawName);
  update((s) => { const a = mustFind(s, name); a.off = off; if (off) { a.sessions = []; a.link = null; if (s.editor === name) s.editor = null; } });
  audit({ account: name, action: off ? 'turned off' : 'turned on' });
}
function list() {
  const store = read();
  return Object.entries(store.accounts).map(([name, a]) => ({
    name, edits: store.editor === name, off: a.off, hasPassword: !!a.password,
    linkUntil: a.link && a.link.expires > Date.now() ? a.link.expires : null,
  }));
}

// ---------------------------------------------------------------- passwords
async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `scrypt:${salt.toString('base64')}:${(await scrypt(password, salt, 32)).toString('base64')}`;
}
// Same work whether or not the account exists, so the answer time does not tell which names are real.
async function passwordMatches(stored, given) {
  const [, salt, hash] = (stored || `scrypt:${Buffer.alloc(16).toString('base64')}:${Buffer.alloc(32).toString('base64')}`).split(':');
  const want = Buffer.from(hash, 'base64');
  const same = crypto.timingSafeEqual(await scrypt(given, Buffer.from(salt, 'base64'), want.length), want);
  return !!stored && same;
}
function passwordProblem(name, v) {
  if (typeof v !== 'string' || v.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (v.length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  if (v.toLowerCase().includes(name) || new Set(v).size < 4) return 'That password is too easy to guess. It can’t contain your username or repeat the same few characters.';
  return null;
}

// Ten tries per address in 15 minutes. Counted before the check, so many at once cannot slip past. Per address and not per
// account, so a stranger cannot lock the real person out.
const TRIES = new Map();
const MAX_TRIES = 10, WINDOW = 15 * 60 * 1000;
function tooMany(ip) {
  const now = Date.now();
  if (TRIES.size > 5000) for (const [k, t] of TRIES) if (now - t.since > WINDOW) TRIES.delete(k);
  let t = TRIES.get(ip);
  if (!t || now - t.since > WINDOW) TRIES.set(ip, t = { n: 0, since: now });
  return ++t.n > MAX_TRIES;
}

// ---------------------------------------------------------------- who is asking
function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => { const i = c.indexOf('='); return [c.slice(0, i).trim(), c.slice(i + 1).trim()]; }));
}
function teamName(req) {
  const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
  return m ? Buffer.from(m[1], 'base64').toString('utf8').split(':')[0] || null : null;
}
function accountOf(req) {
  const token = cookies(req)[COOKIE];
  if (!token) return null;
  const hash = sha(token), now = Date.now();
  const store = read();
  for (const [name, a] of Object.entries(store.accounts)) {
    if (!a.off && a.sessions.some((s) => s.hash === hash && s.expires > now)) return { name, team: false, edits: store.editor === name, label: `account:${name}` };
  }
  return null;
}
// null, or { name, team, edits, label }; `edits` is about accounts, the team's editor is in postings.js. `label` is the name written to the logs, so an account is never mistaken for a team
// name. An account's own sign-in comes first: it is always something the person did on the sign-in page.
function who(req) {
  if (req.who === undefined) {
    const team = teamName(req);
    req.who = (enabled() && accountOf(req)) || (team || !enabled() ? { name: team, team: true, edits: false, label: team } : null);
  }
  return req.who;
}

// ---------------------------------------------------------------- sessions
const cookie = (name, value, days) => `${name}=${value}; Path=/; Max-Age=${days * 86400}; Secure; HttpOnly; SameSite=Lax`;
const liveSessions = (a) => a.sessions.filter((s) => s.expires > Date.now()).slice(-19);
function startSession(res, a) {
  const token = crypto.randomBytes(32).toString('hex');
  a.sessions = [...liveSessions(a), { hash: sha(token), expires: Date.now() + SESSION_DAYS * DAY }];
  res.setHeader('Set-Cookie', [cookie(COOKIE, token, SESSION_DAYS), cookie(TEAM_COOKIE, '', 0)]);
}
function endSession(req) {
  const token = cookies(req)[COOKIE];
  if (!token || !accountOf(req)) return;
  const hash = sha(token);
  update((s) => { for (const a of Object.values(s.accounts)) a.sessions = a.sessions.filter((x) => x.hash !== hash); });
}

// ---------------------------------------------------------------- HTTP
const BASE = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
function send(res, code, body, headers = {}) {
  res.writeHead(code, { ...BASE, 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}
function sendPage(res, file, code = 200, headers = {}) {
  res.writeHead(code, { ...BASE, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", ...headers });
  res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
}
function redirect(res, to) { res.writeHead(302, { ...BASE, Location: to }); res.end(); }
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > BODY_LIMIT) reject(new Error('too large')); else parts.push(c); });   // the rest is read and dropped
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); resolve(v && typeof v === 'object' ? v : {}); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
// Same CSRF guard as settings.js: custom header + JSON + same origin.
function csrfOk(req) {
  if (req.headers['x-dashboard'] !== '1') return false;
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return false;
  const origin = req.headers.origin;
  return !origin || origin === `https://${req.headers.host}`;
}
// The web server appends the address it saw as the last X-Forwarded-For entry; earlier ones can be forged.
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',').pop().trim();

const LINK_GONE = 'This link has expired or was already used. Ask for a new one.';
function linkOwner(store, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const hash = sha(token);
  return Object.entries(store.accounts).find(([, a]) => !a.off && a.link && a.link.hash === hash && a.link.expires > Date.now()) || null;
}

async function handleAuth(req, res, url) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
  if (!csrfOk(req)) return send(res, 403, { error: 'This request did not come from the dashboard page.' });
  let body;
  try { body = await readJson(req); } catch { return send(res, 400, { error: 'The request body was not valid JSON.' }); }
  const ip = clientIp(req);

  if (url === '/auth/signout') {
    endSession(req);
    res.setHeader('Set-Cookie', cookie(COOKIE, '', 0));
    return send(res, 200, { ok: true });
  }
  if (url === '/auth/link') {   // which account a link is for. Looking never uses the link up.
    const found = linkOwner(read(), body.token);
    return found ? send(res, 200, { name: found[0], min: MIN_PASSWORD }) : send(res, 410, { error: LINK_GONE });
  }
  if (url === '/auth/password') {
    const found = linkOwner(read(), body.token);
    if (!found) return send(res, 410, { error: LINK_GONE });
    const problem = passwordProblem(found[0], body.password);
    if (problem) return send(res, 400, { error: problem });
    const password = await hashPassword(body.password);
    const saved = update((s) => {   // looked up again under the lock: the same link sent twice at once saves only once
      const again = linkOwner(s, body.token);
      if (!again) return false;
      Object.assign(again[1], { password, link: null, sessions: [] });
      startSession(res, again[1]);
      return true;
    });
    if (!saved) return send(res, 410, { error: LINK_GONE });
    audit({ account: found[0], action: 'password set', ip });
    return send(res, 200, { ok: true });
  }
  if (url === '/auth/signin') {
    if (tooMany(ip)) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
    const name = cleanName(body.name).slice(0, 64);
    const a = find(read(), name);
    const given = typeof body.password === 'string' ? body.password.slice(0, MAX_PASSWORD + 1) : '';
    const right = await passwordMatches(a && a.password, given);
    const ok = right && update((s) => {
      const now = find(s, name);
      if (!now || now.off || now.password !== a.password) return false;   // changed while we were checking
      startSession(res, now);
      return true;
    });
    if (!ok) { if (a) audit({ account: name, action: 'sign-in refused', ip }); return send(res, 403, { error: 'That username or password is not right.' }); }
    TRIES.delete(ip);
    audit({ account: name, action: 'signed in', ip });
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'not found' });
}

const OPEN_FILES = /^\/(app\.css|auth\.js|fonts\/[a-z0-9-]+\.(css|woff2))$/;
const ACCOUNT_API = /^\/api\/(data|me|postings\/[^/]+\/[^/]+)$/;   // everything else under /api/ is for the team
const CHALLENGE = { 'WWW-Authenticate': 'Basic realm="restricted"' };

// First stop for every request. Returns true when it answered; false = go on, and who(req) is allowed to be there.
async function gate(req, res) {
  const url = req.url.split('?')[0];
  if (enabled()) {
    if (url.startsWith('/auth/')) { await handleAuth(req, res, url); return true; }
    if (url === '/signin' || url === '/set-password') { sendPage(res, `${url.slice(1)}.html`); return true; }
    if (OPEN_FILES.test(url)) return false;
    if (url === '/team') {   // the team's own way in: the browser asks for the name and password the web server knows
      if (!teamName(req)) { sendPage(res, 'signin.html', 401, CHALLENGE); return true; }
      endSession(req);
      res.setHeader('Set-Cookie', [cookie(COOKIE, '', 0), cookie(TEAM_COOKIE, '1', 365)]);
      redirect(res, '/');
      return true;
    }
    const me = who(req);
    if (!me) {
      // A browser the team has used before gets the same prompt as always; anyone else gets the sign-in page.
      const ask = cookies(req)[TEAM_COOKIE] === '1' ? CHALLENGE : null;
      if (url.startsWith('/api/')) send(res, 401, { error: 'Please sign in.' }, ask || {});
      else if (ask) sendPage(res, 'signin.html', 401, ask);
      else redirect(res, '/signin');
      return true;
    }
    if (me.team && url === '/' && cookies(req)[TEAM_COOKIE] !== '1') res.setHeader('Set-Cookie', cookie(TEAM_COOKIE, '1', 365));
    if (!me.team && url.startsWith('/api/') && !ACCOUNT_API.test(url)) { send(res, 403, { error: 'Your sign-in does not include this page.' }); return true; }
  }
  if (url === '/api/me') { const { name, team } = who(req); send(res, 200, { name, team }); return true; }
  return false;
}

module.exports = { gate, who, add, link, setEditor, editorAccount, setOff, list, LINK_DAYS };
