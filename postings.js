// Job postings for every portal: see one, edit it, print it. HTTP side of docs/POSTINGS-API.md.
// Like pricing.js, this module only relays through the per-portal bridge: each portal's own lib/remote-postings.js
// decides what may be edited (fields locked after publishing stay locked), validates it and saves it.
//
//   GET  /api/postings/:key/:id   → { available, canEdit, posting, printUrl }
//   POST /api/postings/:key/:id   { changes, seenAt } → { changed, posting, printUrl }
//
// Who may edit: exactly one person, the sign-in name in POSTING_EDITOR (the dashboard's .env). Not set = nobody.
// It holds one name on purpose: a value with a comma or a space is treated as a mistake and lets nobody edit.
// Everyone signed in to the dashboard can still see and print.
const fs = require('fs');
const path = require('path');
const PORTALS = require('./portals');
const { bridge } = require('./settings');

const AUDIT = path.join(__dirname, 'data', 'postings-audit.jsonl');
const BODY_LIMIT = 128 * 1024;   // a full posting's text is up to about 25,000 characters

function audit(entry) {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true, mode: 0o700 });
    fs.appendFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch (e) { console.error('[postings] audit write failed', e.message); }
}
// The name the web server's sign-in let through (never the password).
function whoami(req) {
  const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  try { return Buffer.from(m[1], 'base64').toString('utf8').split(':')[0] || null; } catch { return null; }
}
function canEdit(user) {
  const editor = String(process.env.POSTING_EDITOR || '').trim();
  return !!editor && !/[\s,;]/.test(editor) && user === editor;
}
function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  res.end(JSON.stringify(body));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > BODY_LIMIT) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(size ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } });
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
const printUrl = (p, posting) => (posting && posting.print_path ? `https://${p.domain}${posting.print_path}` : null);

const HTTP_CODE = { not_found: 404, stale: 409, locked: 403, read_only: 403, invalid: 400 };

async function handle(req, res, portals = PORTALS) {
  const m = /^\/api\/postings\/([a-z0-9]+)\/(\d{1,15})$/.exec(req.url.split('?')[0]);
  if (!m) return false;
  const p = portals.find((x) => x.key === m[1]);
  if (!p) { send(res, 404, { error: 'Unknown portal.' }); return true; }
  const id = Number(m[2]), user = whoami(req);

  if (req.method === 'GET') {
    try {
      const r = await bridge(p, 'posting', { id });
      if (!r.available) send(res, 200, { available: false });
      else if (!r.found) send(res, 404, { error: 'That posting no longer exists.' });
      else send(res, 200, { available: true, canEdit: canEdit(user), posting: r.posting, printUrl: printUrl(p, r.posting) });
    } catch (e) { console.error(`[postings] ${p.key} read`, e.message); send(res, 502, { error: `${p.name} could not be read just now.` }); }
    return true;
  }
  if (req.method !== 'POST') { send(res, 405, { error: 'Use GET or POST.' }); return true; }
  if (!csrfOk(req)) { send(res, 403, { error: 'This request did not come from the dashboard page.' }); return true; }
  if (!canEdit(user)) {
    audit({ user, portal: p.key, id, result: 'blocked: not an editor' });
    send(res, 403, { error: 'Your sign-in can see and print postings, but not edit them.' });
    return true;
  }
  let body;
  try { body = await readJson(req); } catch { send(res, 400, { error: 'The request body was not valid JSON.' }); return true; }
  const changes = body.changes && typeof body.changes === 'object' && !Array.isArray(body.changes) ? body.changes : {};
  try {
    const r = await bridge(p, 'postingSave', { id, changes, seenAt: body.seenAt, by: user });
    if (!r.ok) {
      audit({ user, portal: p.key, id, fields: Object.keys(changes), result: `refused: ${r.code}` });
      send(res, HTTP_CODE[r.code] || 400, { error: r.error, code: r.code, errors: r.errors });
      return true;
    }
    if (r.changed.length) audit({ user, portal: p.key, id, public_id: r.posting.public_id, fields: r.changed, result: 'saved' });
    send(res, 200, { changed: r.changed, posting: r.posting, printUrl: printUrl(p, r.posting) });
  } catch (e) {
    console.error(`[postings] ${p.key} save`, e.message);
    audit({ user, portal: p.key, id, fields: Object.keys(changes), result: 'error' });
    send(res, 502, { error: `${p.name} could not save this just now. Nothing was changed unless you see it after reopening the posting.` });
  }
  return true;
}

module.exports = { handle };
