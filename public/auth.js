/* The two pages people see before they are signed in: signin.html and set-password.html. Rules: docs/ACCOUNTS.md. */
const $ = (s) => document.querySelector(s);
const say = (text) => { $('#msg').textContent = text; };

async function post(path, body) {
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard': '1' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, ...d } : { ok: false, gone: r.status === 410, error: d.error || `The server answered ${r.status}. Try again.` };
  } catch { return { ok: false, error: 'Could not reach the server. Check your connection and try again.' }; }
}

for (const box of document.querySelectorAll('[data-show]')) {
  box.addEventListener('change', () => { for (const i of box.form.querySelectorAll('[name=password], [name=again]')) i.type = box.checked ? 'text' : 'password'; });
}
function onSubmit(form, run) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    if (btn.disabled) return;
    say(''); btn.disabled = true;
    try { await run(form.elements); } finally { btn.disabled = false; }
  });
}

const signin = $('#signin');
if (signin) onSubmit(signin, async (f) => {
  const r = await post('/auth/signin', { name: f.name.value, password: f.password.value });
  if (r.ok) { location.assign('/'); return; }
  say(r.error); f.password.focus();
});

const setpw = $('#setpw');
if (setpw) {
  let token = '';
  const dead = (text) => { setpw.hidden = true; $('#wait').hidden = false; $('#wait').textContent = text; };
  // The key is after the # in the link, so it is never sent just by opening the page.
  const open = async () => {
    token = location.hash.slice(1);
    if (!token) { dead('This page needs the full link you were sent. Open it from the message again.'); return; }
    const r = await post('/auth/link', { token });
    if (!r.ok) { dead(r.error); return; }
    setpw.elements.name.value = r.name;
    $('#rule').textContent = `At least ${r.min} characters. It can’t contain your username.`;
    $('#wait').hidden = true; setpw.hidden = false;
    setpw.elements.password.focus();
  };
  addEventListener('hashchange', open);
  open();
  onSubmit(setpw, async (f) => {
    if (f.password.value !== f.again.value) { say('The two passwords are not the same.'); f.again.focus(); return; }
    const r = await post('/auth/password', { token, password: f.password.value });
    if (r.ok) { location.replace('/'); return; }
    if (r.gone) dead(r.error); else { say(r.error); f.password.focus(); }
  });
}
