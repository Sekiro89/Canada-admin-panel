/* One job posting from any portal: see it, edit it, print it. Contract: docs/POSTINGS-API.md.
   Which fields can be edited comes from the portal itself; this file only draws them. */
import { esc, STATUS_LABEL, STATUS_TONE } from '/shared/data.js';

const GROUPS = [
  ['Position', ['title', 'category', 'job_type', 'work_arrangement', 'employment_term', 'employment_term_other', 'vacancies', 'noc_code']],
  ['Pay and hours', ['salary_min', 'salary_max', 'salary_period', 'hours_amount', 'hours_period']],
  ['Description', ['description', 'requirements', 'benefits', 'skills']],
  ['Who can apply', ['experience_level', 'experience_other', 'education', 'education_other', 'languages', 'language_other', 'audiences']],
  ['Applications', ['apply_email', 'apply_url', 'application_deadline']],
];
const LABEL = {
  title: 'Job title', category: 'Category', job_type: 'Job type', work_arrangement: 'Work arrangement', employment_term: 'Terms of employment',
  employment_term_other: 'Terms of employment, if other', vacancies: 'Vacancies', noc_code: 'NOC code',
  salary_min: 'Pay from', salary_max: 'Pay to', salary_period: 'Pay period', hours_amount: 'Hours', hours_period: 'Hours per',
  description: 'Job description', requirements: 'Requirements', benefits: 'Benefits', skills: 'Skills, separated by commas',
  experience_level: 'Experience', experience_other: 'Experience, if other', education: 'Education', education_other: 'Education, if other',
  languages: 'Language of work', language_other: 'Other language', audiences: 'Welcomes',
  apply_email: 'Application email', apply_url: 'Other platform link', application_deadline: 'Applications close on',
};
const AREAS = { description: 14, requirements: 8, benefits: 5, skills: 2 };
const LISTS = ['languages', 'audiences'];
const OPTIONAL = ['experience_level', 'education', 'employment_term'];   // selects the portal lets an employer leave blank

const S = { portal: null, id: null, d: null, onSaved: null, dirty: false, saving: false };
const dlg = () => document.getElementById('posting');
const $ = (s) => dlg().querySelector(s);

export async function openPosting(portal, id, onSaved) {
  if (!portal) return;
  Object.assign(S, { portal, id, d: null, onSaved, dirty: false, saving: false });
  wire();
  dlg().innerHTML = `${bar('Loading…')}<div class="post__body"><p class="note">Reading the posting from ${esc(portal.name)}.</p></div>`;
  if (!dlg().open) dlg().showModal();
  await read();
}

async function read() {
  const { portal, id } = S;
  let r, d;
  try {
    r = await fetch(`/api/postings/${encodeURIComponent(portal.key)}/${encodeURIComponent(id)}`, { cache: 'no-store' });
    d = await r.json();
  } catch (e) { d = { error: `Could not reach the dashboard server (${e.message}).` }; }
  if (S.portal !== portal || S.id !== id || !dlg().open) return;   // closed, or another posting opened meanwhile
  if (!r || !r.ok) return problem(d.error || `The server answered ${r.status}.`);
  if (!d.available) return problem(`${portal.name} does not have this feature yet. Its own update has to go live first.`);
  S.d = d; S.dirty = false;
  draw();
}

const bar = (title) => `<header class="post__bar"><h2 id="posting-h">${esc(title)}</h2>
  <button type="button" class="btn btn--sm" data-act="close">Close</button></header>`;
function problem(text) {
  dlg().innerHTML = `${bar('Posting')}<div class="post__body"><div class="notice notice--bad" role="alert"><p>${esc(text)}</p></div></div>`;
}

// ---------------------------------------------------------------- drawing
function control(f, p, on) {
  const id = `post-${f}`, v = p.values[f], opts = p.options[f];
  const at = `id="${id}" name="${f}" aria-describedby="${id}-e"${on ? '' : ' disabled'}`;
  if (LISTS.includes(f)) {
    return `<div class="post__checks" id="${id}" role="group" aria-label="${esc(LABEL[f])}">${opts.map(([k, n]) =>
      `<label class="check"><input type="checkbox" name="${f}" value="${esc(k)}"${v.includes(k) ? ' checked' : ''}${on ? '' : ' disabled'}> ${esc(n)}</label>`).join('')}</div>`;
  }
  if (opts) {
    const known = opts.some(([k]) => k === v);
    return `<select ${at}>${OPTIONAL.includes(f) || !known ? `<option value="${known ? '' : esc(v)}">${known || !v ? 'Not stated' : esc(v)}</option>` : ''}${
      opts.map(([k, n]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
  }
  if (AREAS[f]) return `<textarea ${at} rows="${AREAS[f]}">\n${esc(v)}</textarea>`;
  return `<input ${at} type="${f === 'application_deadline' ? 'date' : 'text'}" value="${esc(v)}" autocomplete="off">`;
}

function draw(message = '') {
  const { d, portal } = S, p = d.posting;
  const edit = d.canEdit && !p.read_only;
  const fact = (k, v) => (v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '');
  const why = p.read_only || (!d.canEdit ? 'Your sign-in can see and print this posting, but not edit it.'
    : p.locked ? 'This posting has been published, so its title, company and work locations are locked, the same as on the portal.' : '');
  const field = (f) => {
    const on = edit && p.editable.includes(f);
    const tag = LISTS.includes(f) ? 'div' : 'label';
    return `<${tag} class="field${AREAS[f] || LISTS.includes(f) ? ' field--wide' : ''}"><span class="field__l">${esc(LABEL[f])}${edit && !on ? ' (locked)' : ''}</span>${control(f, p, on)}<span class="post__err" id="post-${f}-e" data-err="${f}"></span></${tag}>`;
  };
  dlg().innerHTML = `${bar(p.values.title || 'Posting')}
    <div class="post__body">
      <dl class="post__facts">
        ${fact('Portal', esc(portal.name))}
        ${fact('Status', `<span class="tag tag--${STATUS_TONE[p.status] || 'neutral'}">${esc(STATUS_LABEL(p.status))}</span>`)}
        ${fact('Posting ID', esc(p.public_id))}
        ${fact('Company', esc(p.company) + (p.legal_name && p.legal_name !== p.company ? ` <span class="muted">(${esc(p.legal_name)})</span>` : ''))}
        ${fact('Work location', p.locations.map(esc).join('<br>'))}
        ${fact('Posted', esc(p.published_at))}
        ${fact('Applications', esc(p.applicants))}
      </dl>
      <div class="post__print">
        ${d.printUrl ? `<a class="btn" href="${esc(d.printUrl)}" target="_blank" rel="noopener" data-act="print">Print</a>
          <p class="note">Opens the posting on ${esc(portal.domain)} with its own print layout.</p>`
    : `<button type="button" class="btn" disabled>Print</button>
          <p class="note">Only a posting that is live can be printed, because the portal’s print layout is on its public page.</p>`}
      </div>
      ${why ? `<p class="note">${esc(why)}</p>` : ''}
      <form id="post-form" novalidate>
        ${GROUPS.map(([name, fs]) => `<fieldset class="post__group"><legend>${name}</legend><div class="post__grid">${
    fs.filter((f) => f in p.values).map(field).join('')}</div></fieldset>`).join('')}
        <div class="post__foot">
          <div id="post-msg" aria-live="polite">${message}</div>
          ${edit ? `<div class="actions"><button type="submit" class="btn btn--primary">Save changes</button>
            <span class="note">${p.status === 'active' ? 'This posting is live. Changes show on the portal as soon as you save.' : 'Saved in the portal. This does not publish the posting.'}</span></div>` : ''}
        </div>
      </form>
    </div>`;
}

// ---------------------------------------------------------------- saving
function collect() {
  const p = S.d.posting, out = {};
  for (const f of p.editable) {
    const now = LISTS.includes(f) ? [...dlg().querySelectorAll(`input[name="${f}"]:checked`)].map((x) => x.value) : ($(`#post-${f}`)?.value ?? p.values[f]);
    const was = p.values[f];
    if (LISTS.includes(f) ? [...now].sort().join('|') !== [...was].sort().join('|') : now.trim() !== was.replace(/\r\n/g, '\n').trim()) out[f] = now;
  }
  return out;
}
const say = (tone, text) => `<p class="res res--${tone}"${tone === 'bad' ? ' role="alert"' : ''}>${esc(text)}</p>`;

async function save() {
  if (S.saving) return;
  dlg().querySelectorAll('[data-err]').forEach((e) => { e.textContent = ''; });
  const changes = collect();
  if (!Object.keys(changes).length) { $('#post-msg').innerHTML = say('ok', 'Nothing has changed.'); return; }
  const { portal, id } = S, btn = $('button[type=submit]');
  S.saving = true; btn.disabled = true; btn.textContent = 'Saving…';
  let r, d;
  try {
    r = await fetch(`/api/postings/${encodeURIComponent(portal.key)}/${encodeURIComponent(id)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dashboard': '1' }, body: JSON.stringify({ changes, seenAt: S.d.posting.updated_at }),
    });
    d = await r.json();
  } catch (e) { d = { error: `Could not reach the dashboard server (${e.message}).` }; }
  if (S.portal !== portal || S.id !== id) return;
  S.saving = false;
  if (r && r.ok) {
    Object.assign(S.d, { posting: d.posting, printUrl: d.printUrl }); S.dirty = false;
    draw(say('ok', `Saved: ${d.changed.map((f) => LABEL[f] || f).join(', ')}.`));
    S.onSaved?.();
    return;
  }
  btn.disabled = false; btn.textContent = 'Save changes';
  const loose = [];
  for (const [f, text] of Object.entries(d.errors || {})) { const e = $(`[data-err="${f}"]`); if (e) e.textContent = text; else loose.push(text); }
  $('#post-msg').innerHTML = say('bad', [d.error || `The server answered ${r.status}.`, ...loose].join(' '));
  dlg().querySelector('[data-err]:not(:empty)')?.closest('.field')?.querySelector('input, select, textarea')?.focus();
}

// ---------------------------------------------------------------- events
function mayLeave() { return !S.dirty || window.confirm('Leave without saving your changes?'); }
function wire() {
  const el = dlg();
  if (el.dataset.wired) return;
  el.dataset.wired = '1';
  el.addEventListener('input', () => { S.dirty = true; });
  el.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  el.addEventListener('cancel', (e) => { if (!mayLeave()) e.preventDefault(); });   // Esc
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close' && mayLeave()) el.close();
    if (act === 'print' && S.dirty && !window.confirm('Your changes are not saved yet, so they will not be on the printout. Print anyway?')) e.preventDefault();
  });
  el.addEventListener('close', () => { S.dirty = false; });
}
