// Named sign-ins for the dashboard (docs/ACCOUNTS.md). Run in the dashboard's folder, as the user the dashboard runs as.
const fs = require('fs');
const path = require('path');
const A = require('../accounts');

const USAGE = `Usage:
  node scripts/account.js add <username>              create an account (see and print) and print its one-time link
  node scripts/account.js link <username>             print a new link (forgot the password, or the link ran out)
  node scripts/account.js editor <username>           let this one account change job postings; the one before no longer can
  node scripts/account.js editor --none               no account can change job postings
  node scripts/account.js off <username>              stop the account and sign it out everywhere
  node scripts/account.js on <username>
  node scripts/account.js list`;

// The dashboard's own settings: a link only works once ACCOUNTS=on, and needs DASHBOARD_URL, e.g. https://dashboard.example
function setting(key) {
  if (process.env[key]) return process.env[key];
  try { return new RegExp(`^${key}=(.*)$`, 'm').exec(fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8'))?.[1].trim(); } catch { return undefined; }
}
function dashboardUrl() {
  if (setting('ACCOUNTS') !== 'on') throw new Error('Accounts are not switched on yet. Follow "Switching it on" in docs/ACCOUNTS.md first.');
  const url = setting('DASHBOARD_URL') || '';
  if (!/^https:\/\/[^/\s]+\/?$/.test(url)) throw new Error('Set DASHBOARD_URL in the dashboard\'s .env first, e.g. DASHBOARD_URL=https://dashboard.example');
  return url.replace(/\/$/, '');
}
const when = (t) => new Date(t).toUTCString();
function printLink(base, { name, token, expires }) {
  // After the # so it never reaches the web server's logs; the page itself hands it over.
  console.log(`\nLink for "${name}":\n\n${base}/set-password#${token}\n\nWorks once, until ${when(expires)}. Opening it does not use it up; saving a password does.\nAnyone with the link can set the password, so send it only to the person it is for.`);
}

const [action, name, extra] = process.argv.slice(2);
try {
  if (extra !== undefined) throw new Error(USAGE);
  if (action === 'add') printLink(dashboardUrl(), A.add(name));
  else if (action === 'link') printLink(dashboardUrl(), A.link(name));
  else if (action === 'editor') {
    if (!name) throw new Error(USAGE);
    const r = A.setEditor(name === '--none' ? null : name);
    if (r.before && r.before !== r.name) console.log(`"${r.before}" can now only see and print.`);
    console.log(r.name ? `"${r.name}" can now change job postings.` : 'No account can change job postings.');
    const team = setting('POSTING_EDITORS');
    if (r.name && team) console.log(`These team names can too (POSTING_EDITORS in .env): ${team}. Empty that line for only one editor in all.`);
  }
  else if (action === 'off' || action === 'on') { A.setOff(name, action === 'off'); console.log(`"${name}" is ${action}.`); }
  else if (action === 'list') {
    const all = A.list();
    if (!all.length) console.log('No accounts yet.');
    for (const a of all) console.log([a.name, a.edits ? 'can edit' : 'see and print', a.off ? 'off' : 'on', a.hasPassword ? 'password set' : 'no password yet', a.linkUntil ? `open link until ${when(a.linkUntil)}` : ''].filter(Boolean).join('  '));
  } else { console.log(USAGE); process.exitCode = action ? 1 : 0; }
} catch (e) { console.error(e.message); process.exitCode = 1; }
