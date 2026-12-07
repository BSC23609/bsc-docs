// BSC Document Register — front end (no framework)
import { upload } from './blob-client.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let savedView = 'grid'; try { savedView = localStorage.getItem('bscdocs_view') || 'grid'; } catch {}
const state = { view: savedView, user: null, categories: [], docs: [], folders: [], folder: '', aiEnabled: false, cat: '', search: '', vis: '', status: '', selected: new Set() };
const isAdmin = () => state.user?.role === 'admin';
const isMgmt = () => ['admin', 'management'].includes(state.user?.role);
const ROLE_LABEL = { admin: 'Admin', management: 'Management', staff: 'Staff' };

// ---------------- visibility helpers ----------------
function visBadge(d) {
  if (d.visibility === 'restricted') return `<span class="badge lock" title="Only these people can see this document">🔒 Only: ${esc(d.allowed_names || 'selected people')}</span>`;
  if (d.visibility === 'management') return '<span class="badge mgmt">Management only</span>';
  return '';
}
const VIS_OPTIONS = (v) => `
  <option value="all" ${v === 'all' || !v ? 'selected' : ''}>All staff</option>
  <option value="management" ${v === 'management' ? 'selected' : ''}>Management only</option>
  <option value="restricted" ${v === 'restricted' ? 'selected' : ''}>Only selected people…</option>`;
let peopleCache = null;
async function loadPeople() {
  if (!peopleCache) peopleCache = (await api('/api/users')).users.filter((u) => u.active);
  return peopleCache;
}
// Checkbox list of people, shown when "Only selected people…" is chosen
async function mountPeoplePicker(box, selected = []) {
  const sel = new Set((selected || []).map(Number));
  const people = await loadPeople();
  box.innerHTML = `<div class="picker-h">Only these people can open, see or find this document. Nobody else, including other admins.</div>
    <div class="picker">${people.map((p) => `<label class="check"><input type="checkbox" value="${p.id}" ${sel.has(p.id) ? 'checked' : ''}>
      <span>${esc(p.name)}${p.id === state.user.id ? ' <span class="muted">(you)</span>' : ''} <span class="muted small">${esc([p.emp_code, p.designation].filter(Boolean).join(' · '))}</span></span></label>`).join('')}</div>
    <div class="picker-warn small hidden">You are not ticked: after saving you will not be able to see this document.</div>`;
  const warn = () => $('.picker-warn', box).classList.toggle('hidden', pickedPeople(box).includes(state.user.id));
  box.addEventListener('change', warn); warn();
}
const pickedPeople = (box) => $$('input[type=checkbox]:checked', box).map((i) => Number(i.value));
function bindVisSelect(select, box, selected) {
  const sync = async () => {
    box.classList.toggle('hidden', select.value !== 'restricted');
    if (select.value === 'restricted' && !box.dataset.ready) { box.dataset.ready = '1'; await mountPeoplePicker(box, selected); }
  };
  select.addEventListener('change', sync); sync();
}

// ---------------- api ----------------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && path !== '/api/auth/login') { showLogin(); throw new Error(data.error || 'Please sign in'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 3500);
}

const fmtSize = (b) => !b ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`;
const fmtDate = (d) => d ? new Date(String(d).length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
const isoDate = (d) => d ? String(d).slice(0, 10) : '';
const initials = (n) => (n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const fileUrl = (d, dl) => `/api/docs/${d.id}/file${dl ? '?dl=1' : ''}`;

// ---------------- deadline logic ----------------
const today = () => new Date(new Date().toDateString());
const daysUntil = (iso) => Math.round((new Date(iso + 'T00:00:00') - today()) / 86400000);

// Every dated obligation (main expiry + extra deadlines found in the document), non-archived docs only
function deadlineItems(docs = state.docs) {
  const out = [];
  docs.filter((d) => !d.archived).forEach((d) => {
    const remind = d.remind_days || 30;
    const push = (label, date, main) => {
      if (!date) return;
      const days = daysUntil(isoDate(date));
      out.push({ doc: d, label, date: isoDate(date), days, main, status: days < 0 ? 'expired' : days <= remind ? 'due' : 'ok' });
    };
    push('Valid till', d.expiry_date, true);
    (d.other_deadlines || []).forEach((o) => push(o.label, o.date, false));
  });
  return out.sort((a, b) => a.days - b.days);
}

function docStatus(d) {
  if (d.archived) return 'archived';
  const items = deadlineItems([d]);
  if (!items.length) return 'none';
  if (items.some((i) => i.status === 'expired')) return 'expired';
  if (items.some((i) => i.status === 'due')) return 'due';
  return 'ok';
}

const docName = (d) => d.doc_type || d.title;
// "valid till 05 Dec 2026 · 4 days left" / "expired on 05 Dec 2026 · 11 days ago"
function validText(date, days) {
  const n = Math.abs(days), d = fmtDate(date);
  if (days < 0) return `expired on ${d} (${n} day${n === 1 ? '' : 's'} ago)`;
  if (days === 0) return `valid till ${d} (expires today)`;
  return `valid till ${d} (${n} day${n === 1 ? '' : 's'} left)`;
}
function whenText(days) {
  if (days < -1) return `expired ${-days} days ago`;
  if (days === -1) return 'expired yesterday';
  if (days === 0) return 'expires today';
  if (days === 1) return 'expires tomorrow';
  return `expires in ${days} days`;
}
// e.g. "Vehicle Insurance for TN 18 AB 1234 expires in 5 days"
function alertHeadline(i) {
  const d = i.doc;
  const what = i.main ? docName(d) : `${i.label} (${docName(d)})`;
  return `${what}${d.subject ? ' for ' + d.subject : ''}: ${i.main ? validText(i.date, i.days) : whenText(i.days) + ' (' + fmtDate(i.date) + ')'}`;
}

function deadlineBadge(d) {
  const items = deadlineItems([d]);
  if (d.archived) return '<span class="badge arch">Archived</span>';
  if (!items.length) return d.expiry_date ? '' : '<span class="badge none">No valid-till date</span>';
  const i = items[0];
  const cls = i.status === 'expired' ? 'exp' : i.status === 'due' ? 'soon' : 'valid';
  const n = Math.abs(i.days);
  const txt = i.main
    ? (i.days < 0 ? `Expired on ${fmtDate(i.date)}` : i.status === 'due' ? `Valid till ${fmtDate(i.date)} · ${n === 0 ? 'expires today' : n + ' day' + (n === 1 ? '' : 's') + ' left'}` : `Valid till ${fmtDate(i.date)}`)
    : `${i.label}: ${fmtDate(i.date)}${i.days < 0 ? ' (expired)' : i.status === 'due' ? ` · ${n} days left` : ''}`;
  return `<span class="badge ${cls}">${esc(txt)}</span>`;
}

// ---------------- auth ----------------
// "Sign in with Bharat Steel Group" button, shown once the hub connection is set up
fetch('/api/group-hub').then((r) => r.json()).then((h) => { if (h.enabled) { $('#hubBtn').href = h.url; $('#hubBtn').classList.remove('hidden'); } }).catch(() => {});
function showLogin() {
  state.user = null;
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#loginError').textContent = '';
  const btn = $('button[type=submit]', e.target); btn.disabled = true;
  try {
    await api('/api/auth/login', { method: 'POST', body: { login: f.get('login'), password: f.get('password') } });
    e.target.reset();
    await boot();
  } catch (err) { $('#loginError').textContent = err.message; }
  finally { btn.disabled = false; }
});

async function boot() {
  let me;
  try { me = await api('/api/me'); } catch { return showLogin(); }
  Object.assign(state, { user: me.user, categories: me.categories, aiEnabled: me.aiEnabled });
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#build').textContent = 'Build ' + me.build;
  $('#avatar').textContent = initials(me.user.name);
  $('#userName').textContent = me.user.name;
  $('#ddName').textContent = me.user.name;
  $('#ddRole').textContent = ROLE_LABEL[me.user.role];
  $('#ddRole').className = 'role-pill ' + me.user.role;
  $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin()));
  $$('.mgmt-only').forEach((el) => el.classList.toggle('hidden', !isMgmt()));
  await loadDocs();
  route();
  if (me.user.must_change) passwordModal(true);
}

$('#userBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#userDrop').classList.toggle('hidden'); });
document.addEventListener('click', () => $('#userDrop').classList.add('hidden'));
$('#userDrop').addEventListener('click', async (e) => {
  const a = e.target.dataset.action;
  if (a === 'logout') { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); showLogin(); }
  if (a === 'password') passwordModal();
});

// ---------------- routing ----------------
function route() {
  if (!state.user) return;
  let tab = (location.hash.replace(/^#\//, '') || 'deadlines').split('/')[0];
  if (!['deadlines', 'docs', 'admin'].includes(tab) || (tab === 'admin' && !isAdmin())) tab = 'deadlines';
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $('#view-' + tab).classList.remove('hidden');
  $$('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (tab === 'deadlines') renderDeadlines();
  if (tab === 'docs') renderDocs();
  if (tab === 'admin') loadUsers();
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });

async function loadDocs() {
  const [docs, folders] = await Promise.all([api('/api/docs'), api('/api/folders')]);
  state.docs = docs.docs; state.folders = folders.folders;
  if (state.folder && state.folder !== 'none' && !state.folders.some((f) => f.id === state.folder)) state.folder = '';
  const n = deadlineItems().filter((i) => i.status !== 'ok').length;
  $('#alertCount').textContent = n;
  $('#alertCount').classList.toggle('hidden', !n);
}
const refresh = async () => { await loadDocs(); route(); };

// ---------------- deadlines view ----------------
function alertRow(i) {
  const d = i.doc;
  const bits = [
    `${esc(i.label)}: <b>${fmtDate(i.date)}</b>`,
    d.reference_no ? `Ref ${esc(d.reference_no)}` : '',
    d.issuer ? esc(d.issuer) : '',
    visBadge(d),
  ].filter(Boolean).join(' · ');
  return `<div class="alert ${i.status}">
    <div class="alert-days"><b>${i.days < 0 ? -i.days : i.days}</b><span>${i.days < 0 ? 'days over' : i.days === 1 ? 'day left' : 'days left'}</span></div>
    <div class="alert-main"><div class="alert-h">${esc(alertHeadline(i))}</div><div class="alert-s">${bits}</div></div>
    <div class="alert-actions">
      <a class="btn sm" href="${fileUrl(d)}" target="_blank" rel="noopener">Open</a>
      ${isAdmin() && i.main ? `<button class="btn sm primary" data-renew="${d.id}">Upload renewal</button>` : ''}
      ${isAdmin() ? `<button class="btn sm" data-edit="${d.id}">Edit</button>` : ''}
    </div>
  </div>`;
}

function renderDeadlines() {
  const items = deadlineItems();
  const expired = items.filter((i) => i.status === 'expired');
  const due = items.filter((i) => i.status === 'due');
  const week = due.filter((i) => i.days <= 7);
  const upcoming = items.filter((i) => i.status === 'ok' && i.days <= 90);
  const active = state.docs.filter((d) => !d.archived);
  const noDate = active.filter((d) => !d.expiry_date && !(d.other_deadlines || []).length);
  const okDocs = active.filter((d) => docStatus(d) === 'ok');

  const card = (cls, n, label, href) => `<a class="stat ${cls}" href="${href}"><b>${n}</b><span>${label}</span></a>`;
  $('#view-deadlines').innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">Deadline tracker</div><h1>Deadlines</h1></div>
      ${isAdmin() ? '<button class="btn primary" type="button" data-add>+ Upload document</button>' : ''}
    </div>
    <div class="stats">
      ${card('red', expired.length, 'Expired', '#/docs')}
      ${card('amber', week.length, 'Due in 7 days', '#/docs')}
      ${card('amber2', due.length, 'Due soon (reminder window)', '#/docs')}
      ${card('green', okDocs.length, 'Valid documents', '#/docs')}
      ${card('grey', noDate.length, 'No valid-till date', '#/docs')}
    </div>
    ${!state.docs.length ? `<div class="empty"><h3>No documents yet</h3>${isAdmin() ? 'Upload insurance copies, vehicle papers, licences and certificates. Each file is read automatically and its valid-till date is tracked here.' : 'Documents will appear once the administrator uploads them.'}</div>` : ''}
    ${state.docs.length && !expired.length && !due.length ? '<div class="allclear">All clear: nothing has expired and nothing is due within its reminder window.</div>' : ''}
    ${expired.length ? `<h2 class="sec-h red">Expired, action needed (${expired.length})</h2>${expired.map(alertRow).join('')}` : ''}
    ${due.length ? `<h2 class="sec-h amber">Due soon (${due.length})</h2>${due.map(alertRow).join('')}` : ''}
    ${upcoming.length ? `<h2 class="sec-h">Coming up in the next 90 days (${upcoming.length})</h2>${upcoming.map(alertRow).join('')}` : ''}
    ${noDate.length && isAdmin() ? `<p class="muted small" style="margin-top:22px">${noDate.length} document(s) have no valid-till date. If one should have one, open <a href="#/docs">Documents</a> and edit it.</p>` : ''}`;
  bindDocActions($('#view-deadlines'));
}

// ---------------- folders ----------------
const folderName = (id) => state.folders.find((f) => f.id === id)?.name || 'Folder';
const folderOptions = (sel) => `<option value="">No folder</option>` +
  state.folders.map((f) => `<option value="${f.id}" ${f.id === sel ? 'selected' : ''}>📁 ${esc(f.name)}${f.visibility === 'management' ? ' (Management only)' : f.visibility === 'restricted' ? ' (🔒 selected people)' : ''}</option>`).join('');
const folderVisLabel = (f) => f.visibility === 'management' ? '<span class="badge mgmt">Management only</span>'
  : f.visibility === 'restricted' ? `<span class="badge lock" title="${esc(f.allowed_names || '')}">🔒 ${esc(f.allowed_names || 'Selected people')}</span>` : '<span class="badge none">All staff</span>';
function renderFolderBar() {
  const bar = $('#folderBar'); if (!bar) return;
  const loose = state.docs.filter((d) => !d.folder_id && !d.archived).length;
  const tile = (key, icon, name, count, extra = '') => `<button type="button" class="ftile ${String(state.folder) === String(key) ? 'active' : ''}" data-folder-key="${key}">
    <span class="ficn">${icon}</span><span class="fname2">${esc(name)}</span><span class="fcount">${count}</span>${extra}</button>`;
  const cur = typeof state.folder === 'number' ? state.folders.find((f) => f.id === state.folder) : null;
  bar.innerHTML = `<div class="ftiles">
      ${tile('', '🗂️', 'All documents', state.docs.filter((d) => !d.archived).length)}
      ${state.folders.map((f) => tile(f.id, '📁', f.name, f.doc_count, `<span class="fvis">${folderVisLabel(f)}</span>`)).join('')}
      ${state.folders.length ? tile('none', '📄', 'Not in a folder', loose) : ''}
      ${isAdmin() ? '<button type="button" class="ftile add" data-new-folder><span class="ficn">＋</span><span class="fname2">New folder</span></button>' : ''}
    </div>
    ${cur && isAdmin() ? `<div class="fcur">📁 <b>${esc(cur.name)}</b> ${folderVisLabel(cur)} <button type="button" class="btn sm" data-edit-folder="${cur.id}">Edit folder</button></div>` : ''}`;
}
$('#folderBar').addEventListener('click', (e) => {
  const t = e.target.closest('[data-folder-key],[data-new-folder],[data-edit-folder]'); if (!t) return;
  if (t.dataset.newFolder !== undefined) return folderModal();
  if (t.dataset.editFolder) return folderModal(state.folders.find((f) => f.id === Number(t.dataset.editFolder)));
  const k = t.dataset.folderKey;
  state.folder = k === '' ? '' : k === 'none' ? 'none' : Number(k);
  state.cat = ''; state.selected.clear(); renderDocs();
});
function folderModal(f) {
  const editing = !!f;
  const body = openModal(editing ? 'Edit folder' : 'New folder', `
    <label>Folder name<input id="fName" maxlength="80" value="${esc(f?.name)}" placeholder="e.g. Management Documents"></label>
    <label>Who can see this folder<select id="fVis">${VIS_OPTIONS(f?.visibility || 'all')}</select></label>
    <div class="people-box hidden" id="fPeople"></div>
    <p class="muted small">This applies to everything inside the folder. A document in a Management only folder is hidden from staff, whatever its own setting.</p>
    <div class="form-error" id="fErr"></div>
    <div class="modal-foot">
      ${editing ? '<button type="button" class="btn danger" id="fDel" style="margin-right:auto">Delete folder</button>' : ''}
      <button type="button" class="btn" id="fCancel">Cancel</button><button type="button" class="btn primary" id="fSave">${editing ? 'Save' : 'Create folder'}</button>
    </div>`);
  bindVisSelect($('#fVis', body), $('#fPeople', body), f?.allowed_users);
  $('#fCancel', body).onclick = closeModal;
  $('#fSave', body).onclick = async () => {
    const visibility = $('#fVis', body).value;
    const payload = { name: $('#fName', body).value.trim(), visibility, allowed_users: visibility === 'restricted' ? pickedPeople($('#fPeople', body)) : [] };
    if (!payload.name) { $('#fErr', body).textContent = 'Give the folder a name'; return; }
    if (visibility === 'restricted' && !payload.allowed_users.length) { $('#fErr', body).textContent = 'Tick at least one person'; return; }
    try {
      const r = editing ? await api(`/api/folders/${f.id}`, { method: 'PUT', body: payload }) : await api('/api/folders', { method: 'POST', body: payload });
      if (!editing) state.folder = r.id;
      closeModal(); await refresh(); toast(editing ? 'Folder saved' : 'Folder created');
    } catch (err) { $('#fErr', body).textContent = err.message; }
  };
  $('#fDel', body)?.addEventListener('click', async () => {
    if (!confirm(`Delete the folder "${f.name}"? The documents inside are kept: they move to "Not in a folder" and keep their own visibility.`)) return;
    try { await api(`/api/folders/${f.id}`, { method: 'DELETE' }); state.folder = ''; closeModal(); await refresh(); toast('Folder deleted'); }
    catch (err) { $('#fErr', body).textContent = err.message; }
  });
}
$('#selMove').addEventListener('click', () => {
  const ids = [...state.selected]; if (!ids.length) return;
  const body = openModal(`Move ${ids.length} document(s)`, `
    <label>Move to<select id="mvTo">${folderOptions(null)}</select></label>
    <p class="muted small">"No folder" takes the documents out of their folder.</p>
    <div class="form-error" id="mvErr"></div>
    <div class="modal-foot"><button type="button" class="btn" id="mvCancel">Cancel</button><button type="button" class="btn primary" id="mvSave">Move</button></div>`);
  $('#mvCancel', body).onclick = closeModal;
  $('#mvSave', body).onclick = async () => {
    const v = $('#mvTo', body).value;
    try {
      const r = await api('/api/docs/move', { method: 'POST', body: { ids, folder_id: v ? Number(v) : null } });
      state.selected.clear(); closeModal(); await refresh(); toast(`${r.moved} document(s) moved`);
    } catch (err) { $('#mvErr', body).textContent = err.message; }
  };
});

// ---------------- documents view ----------------
function filteredDocs() {
  const s = state.search.toLowerCase();
  return state.docs.filter((d) =>
    (!state.folder || (state.folder === 'none' ? !d.folder_id : d.folder_id === state.folder)) &&
    (!state.cat || d.category === state.cat) &&
    (!state.vis || d.visibility === state.vis) &&
    (!state.status ? !d.archived : docStatus(d) === state.status) &&
    (!s || [d.title, d.description, d.file_name, d.category, d.doc_type, d.subject, d.reference_no, d.issuer, d.summary].join(' ').toLowerCase().includes(s)));
}

function docCard(d) {
  const img = d.content_type?.startsWith('image');
  const extra = (d.other_deadlines || []).map((o) => `${esc(o.label)}: ${fmtDate(o.date)}`).join(' · ');
  return `<div class="doc st-${docStatus(d)} ${d.archived ? 'archived' : ''} ${state.selected.has(d.id) ? 'sel' : ''}">
    <div class="doc-side">${isAdmin() ? `<input type="checkbox" class="doc-sel" data-sel="${d.id}" ${state.selected.has(d.id) ? 'checked' : ''} aria-label="Select">` : ''}
    <div class="ficon ${img ? 'img' : ''}">${img ? 'IMG' : 'PDF'}</div></div>
    <div class="doc-main">
      <h4>${esc(d.title)}</h4>
      <div class="badges">
        ${deadlineBadge(d)}
        ${visBadge(d)}
      </div>
      <div class="kv">
        ${d.doc_type ? `<span><i>Type</i>${esc(d.doc_type)}</span>` : ''}
        ${d.subject ? `<span><i>For</i>${esc(d.subject)}</span>` : ''}
        ${d.reference_no ? `<span><i>Ref no.</i>${esc(d.reference_no)}</span>` : ''}
        ${d.issuer ? `<span><i>Issued by</i>${esc(d.issuer)}</span>` : ''}
        ${d.issue_date ? `<span><i>Valid from</i>${fmtDate(d.issue_date)}</span>` : ''}
        ${d.expiry_date ? `<span><i>Valid till</i><b>${fmtDate(d.expiry_date)}</b></span>` : ''}
      </div>
      ${extra ? `<div class="meta">Other dates: ${extra}</div>` : ''}
      ${d.summary ? `<p class="desc">${esc(d.summary)}</p>` : ''}
      ${d.description ? `<p class="desc note">${esc(d.description)}</p>` : ''}
      <div class="meta">
        <span>${fmtSize(d.size_bytes)}</span>
        ${d.folder_id ? `<span>📁 ${esc(folderName(d.folder_id))}</span>` : ''}
        <span>Added ${fmtDate(d.created_at)}${d.uploaded_by_name ? ' by ' + esc(d.uploaded_by_name) : ''}</span>
        ${d.ai_status === 'done' ? '<span class="ai-tag">✦ Read by AI</span>' : ''}
        ${d.ai_status === 'failed' && isAdmin() ? `<span class="ai-tag fail" title="${esc(d.ai_error)}">AI could not read this file</span>` : ''}
      </div>
      <div class="doc-actions">
        <a class="btn sm primary" href="${fileUrl(d)}" target="_blank" rel="noopener">Open</a>
        <a class="btn sm" href="${fileUrl(d, true)}">Download</a>
        ${isAdmin() ? `<span class="act-sep"></span>
          <button class="btn sm ghost" data-edit="${d.id}" title="Edit details">✎ Edit</button>
          <button class="btn sm ghost ai-btn" data-check="${d.id}" title="Read this file with AI">✦ ${d.ai_status === 'done' ? 'Re-check' : 'AI check'}</button>
          <button class="btn sm ghost" data-activity="${d.id}" title="Who opened it">◷ Activity</button>
          <button class="btn sm ghost danger" data-del="${d.id}" title="Delete">🗑</button>` : ''}
      </div>
    </div>
  </div>`;
}

function docRow(d) {
  const img = d.content_type?.startsWith('image');
  const sub = [d.doc_type, d.subject, d.reference_no ? 'Ref ' + d.reference_no : ''].filter(Boolean).map(esc).join(' · ');
  return `<tr class="drow st-${docStatus(d)} ${d.archived ? 'archived' : ''} ${state.selected.has(d.id) ? 'sel' : ''}">
    ${isAdmin() ? `<td class="c-sel"><input type="checkbox" class="doc-sel" data-sel="${d.id}" ${state.selected.has(d.id) ? 'checked' : ''} aria-label="Select"></td>` : ''}
    <td class="c-doc"><div class="dcell"><span class="ficon sm ${img ? 'img' : ''}">${img ? 'IMG' : 'PDF'}</span>
      <div><a class="dtitle" href="${fileUrl(d)}" target="_blank" rel="noopener">${esc(d.title)}</a>${sub ? `<div class="dsub">${sub}</div>` : ''}</div></div></td>
    <td class="c-cat">${esc(d.category)}${d.folder_id ? `<div class="dsub">📁 ${esc(folderName(d.folder_id))}</div>` : ''}</td>
    <td class="c-valid">${deadlineBadge(d) || '<span class="muted small">-</span>'}</td>
    <td class="c-vis">${visBadge(d) || '<span class="muted small">All staff</span>'}</td>
    <td class="c-act"><a class="btn sm" href="${fileUrl(d, true)}" title="Download">⤓</a>
      ${isAdmin() ? `<button class="btn sm ghost" data-edit="${d.id}" title="Edit">✎</button><button class="btn sm ghost ai-btn" data-check="${d.id}" title="Read with AI">✦</button>` : ''}</td>
  </tr>`;
}
const docTable = (rows) => `<div class="table-wrap dtable"><table class="table"><thead><tr>
  ${isAdmin() ? '<th class="c-sel"></th>' : ''}<th>Document</th><th>Category / folder</th><th>Valid till</th><th>Who can see</th><th></th></tr></thead>
  <tbody>${rows.map(docRow).join('')}</tbody></table></div>`;

// Clickable status boxes (counts follow the selected folder; click again to clear)
function renderStatusBoxes() {
  const inFolder = state.docs.filter((d) => !state.folder || (state.folder === 'none' ? !d.folder_id : d.folder_id === state.folder));
  const n = { expired: 0, due: 0, ok: 0, none: 0, archived: 0 };
  inFolder.forEach((d) => { n[docStatus(d)]++; });
  const active = inFolder.length - n.archived;
  const box = (key, cls, icon, label, count, hint) => `<button type="button" class="sbox ${cls} ${state.status === key ? 'active' : ''}" data-status="${key}" title="${hint}">
    <span class="sicon">${icon}</span><span class="stext"><b>${count}</b><span>${label}</span></span></button>`;
  $('#statusBoxes').innerHTML =
    box('', 'all', '📊', 'Total', active, 'Show all active documents') +
    box('expired', 'red', '⛔', 'Expired', n.expired, 'Valid-till date has passed') +
    box('due', 'amber', '⏳', 'Due soon', n.due, 'Expiring within the reminder window') +
    box('ok', 'green', '✅', 'Valid', n.ok, 'Valid, not due yet') +
    box('none', 'grey', '📄', 'No valid-till date', n.none, 'Documents without an expiry date') +
    box('archived', 'arch', '🗄️', 'Archived', n.archived, 'Old copies kept for records');
}
$('#statusBoxes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-status]'); if (!b) return;
  state.status = state.status === b.dataset.status ? '' : b.dataset.status;
  $('#docStatusFilter').value = state.status;
  state.selected.clear(); renderDocs();
});

function renderDocs() {
  renderStatusBoxes();
  renderFolderBar();
  $$('#viewToggle [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const counts = {};
  const pool = state.docs.filter((d) => (state.status === 'archived' || !d.archived)
    && (!state.folder || (state.folder === 'none' ? !d.folder_id : d.folder_id === state.folder)));
  pool.forEach((d) => { counts[d.category] = (counts[d.category] || 0) + 1; });
  const cats = state.categories.filter((c) => counts[c]);
  if (state.cat && !counts[state.cat]) state.cat = '';
  $('#catChips').innerHTML = `<button class="chip ${!state.cat ? 'active' : ''}" data-cat="">All<span class="n">${pool.length}</span></button>` +
    cats.map((c) => `<button class="chip ${state.cat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}<span class="n">${counts[c]}</span></button>`).join('');

  const list = filteredDocs();
  const el = $('#docList');
  updateSelBar(list);
  if (!state.docs.length) {
    el.innerHTML = `<div class="empty"><h3>No documents yet</h3>${isAdmin() ? 'Use <b>+ Upload document</b>. The file is read automatically and its valid-till date is filled in for you.' : 'Documents will appear here once the administrator uploads them.'}</div>`;
    return;
  }
  if (!list.length) { el.innerHTML = '<div class="empty"><h3>No matches</h3>Try a different search, status or category.</div>'; return; }
  const group = (docs) => state.view === 'list' ? docTable(docs) : `<div class="doc-grid">${docs.map(docCard).join('')}</div>`;
  if (state.cat || state.search) { el.innerHTML = group(list); }
  else {
    el.innerHTML = state.categories.filter((c) => list.some((d) => d.category === c)).map((c) => {
      const docs = list.filter((d) => d.category === c);
      return `<div class="cat-title">${esc(c)} <span class="cat-n">${docs.length}</span></div>${group(docs)}`;
    }).join('');
  }
}

$('#viewToggle').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]'); if (!b) return;
  state.view = b.dataset.view; try { localStorage.setItem('bscdocs_view', state.view); } catch {}
  renderDocs();
});
$('#catChips').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; state.cat = b.dataset.cat; renderDocs(); });
$('#docSearch').addEventListener('input', (e) => { state.search = e.target.value.trim(); renderDocs(); });
$('#docVisFilter').addEventListener('change', (e) => { state.vis = e.target.value; renderDocs(); });
$('#docStatusFilter').addEventListener('change', (e) => { state.status = e.target.value; renderDocs(); });
$('#addDocBtn').addEventListener('click', () => docModal());
$('#addFolderBtn').addEventListener('click', () => pickFolder());

// ---------------- select / delete many ----------------
function updateSelBar(list = filteredDocs()) {
  // drop selections that are no longer visible (filter changed or deleted)
  const shown = new Set(list.map((d) => d.id));
  [...state.selected].forEach((id) => { if (!shown.has(id)) state.selected.delete(id); });
  const n = state.selected.size;
  $('#selBar').classList.toggle('hidden', !isAdmin() || !list.length);
  $('#selAll').checked = n > 0 && n === list.length;
  $('#selAll').indeterminate = n > 0 && n < list.length;
  $('#selAllLabel').textContent = `Select all shown (${list.length})`;
  $('#selCount').textContent = n ? `${n} selected` : '';
  $('#selDelete').disabled = !n; $('#selCheck').disabled = !n;
  $('#selDelete').textContent = n ? `Delete selected (${n})` : 'Delete selected';
  $('#selCheck').textContent = n ? `✦ Check selected with AI (${n})` : '✦ Check selected with AI';
  $('#selVis').disabled = !n; $('#selMove').disabled = !n;
  $('#selMove').textContent = n ? `📁 Move to folder (${n})` : '📁 Move to folder';
  $('#selVis').textContent = n ? `🔒 Change who can see (${n})` : '🔒 Change who can see';
}
$('#selVis').addEventListener('click', () => {
  const ids = [...state.selected]; if (!ids.length) return;
  const body = openModal(`Who can see ${ids.length} document(s)`, `
    <label>Who can see these<select id="svVis">${VIS_OPTIONS('restricted')}</select></label>
    <div class="people-box hidden" id="svPeople"></div>
    <div class="form-error" id="svErr"></div>
    <div class="modal-foot"><button type="button" class="btn" id="svCancel">Cancel</button><button type="button" class="btn primary" id="svSave">Apply to ${ids.length} document(s)</button></div>`);
  bindVisSelect($('#svVis', body), $('#svPeople', body), []);
  $('#svCancel', body).onclick = closeModal;
  $('#svSave', body).onclick = async () => {
    const visibility = $('#svVis', body).value;
    const allowed_users = visibility === 'restricted' ? pickedPeople($('#svPeople', body)) : [];
    if (visibility === 'restricted' && !allowed_users.length) { $('#svErr', body).textContent = 'Tick at least one person'; return; }
    if (visibility === 'restricted' && !allowed_users.includes(state.user.id)
      && !confirm(`You are not ticked. After this, these ${ids.length} document(s) will disappear from your view. Continue?`)) return;
    const btn = $('#svSave', body); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const r = await api('/api/docs/set-visibility', { method: 'POST', body: { ids, visibility, allowed_users } });
      state.selected.clear(); closeModal(); await refresh(); toast(`${r.updated} document(s) updated`);
    } catch (err) { $('#svErr', body).textContent = err.message; btn.disabled = false; btn.textContent = 'Apply'; }
  };
});
$('#docList').addEventListener('change', (e) => {
  const id = e.target.dataset.sel; if (id === undefined) return;
  e.target.checked ? state.selected.add(Number(id)) : state.selected.delete(Number(id));
  e.target.closest('.doc, .drow').classList.toggle('sel', e.target.checked);
  updateSelBar();
});
$('#selAll').addEventListener('change', (e) => {
  state.selected = new Set(e.target.checked ? filteredDocs().map((d) => d.id) : []);
  renderDocs();
});
$('#selDelete').addEventListener('click', async () => {
  const ids = [...state.selected]; if (!ids.length) return;
  const word = prompt(`Delete ${ids.length} document(s) permanently? The files cannot be recovered.\n\nType DELETE to confirm:`);
  if (word === null) return;
  if (word.trim().toUpperCase() !== 'DELETE') return toast('Not deleted: you must type DELETE', true);
  const btn = $('#selDelete'); btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Deleting…';
  try {
    const r = await api('/api/docs/delete-many', { method: 'POST', body: { ids } });
    state.selected.clear(); await refresh(); toast(`${r.deleted} document(s) deleted`);
  } catch (err) { toast(err.message, true); }
  finally { updateSelBar(); }
});
$('#selCheck').addEventListener('click', async () => {
  const ids = [...state.selected]; if (!ids.length) return;
  const btn = $('#selCheck'); $('#selDelete').disabled = true; btn.disabled = true;
  let done = 0, ok = 0, failed = 0, lastErr = '';
  const queue = [...ids];
  const tick = () => { btn.innerHTML = `<span class="spin"></span>Reading ${done} / ${ids.length}…`; };
  tick();
  await Promise.all([0, 1, 2].map(async () => {
    while (queue.length) {
      const id = queue.shift();
      try { const r = await api(`/api/docs/${id}/reread`, { method: 'POST', body: { save: true } }); r.ok ? ok++ : (failed++, lastErr = r.error); }
      catch (err) { failed++; lastErr = err.message; }
      done++; tick();
    }
  }));
  state.selected.clear(); await refresh();
  toast(`${ok} document(s) read by AI${failed ? `, ${failed} failed (${lastErr})` : ''}`, !!failed && !ok);
});

function bindDocActions(root) {
  root.addEventListener('click', async (e) => {
    const t = e.target.closest('button'); if (!t) return;
    const find = (id) => state.docs.find((d) => d.id === Number(id));
    if (t.dataset.add !== undefined) docModal();
    if (t.dataset.edit) docModal(find(t.dataset.edit));
    if (t.dataset.renew) docModal(find(t.dataset.renew), { renew: true });
    if (t.dataset.activity) activityModal(find(t.dataset.activity));
    if (t.dataset.check) {
      const d = find(t.dataset.check);
      t.disabled = true; t.innerHTML = '<span class="spin"></span>Reading…';
      try {
        const r = await api(`/api/docs/${d.id}/reread`, { method: 'POST', body: { save: true } });
        await refresh();
        if (r.ok) {
          const x = r.extracted;
          toast(`${x.doc_type || 'Document'} → ${x.category}. ${x.expiry_date ? 'Valid till ' + fmtDate(x.expiry_date) : 'No valid-till date in this document'}`);
        } else toast('Could not read: ' + r.error, true);
      } catch (err) { toast(err.message, true); t.disabled = false; t.textContent = '✦ Check with AI'; }
    }
    if (t.dataset.del) {
      const d = find(t.dataset.del);
      if (!confirm(`Delete "${d.title}"? The file will be removed permanently.\n\nTip: to keep an old copy for records, use Edit → Archive instead.`)) return;
      try { await api(`/api/docs/${d.id}`, { method: 'DELETE' }); await refresh(); toast('Document deleted'); }
      catch (err) { toast(err.message, true); }
    }
  });
}
bindDocActions($('#docList'));

// ---------------- modal helpers ----------------
function openModal(title, html, wide = false) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('.modal').classList.toggle('wide', wide);
  $('#modalBack').classList.remove('hidden');
  return $('#modalBody');
}
function closeModal() { if ($('#modalBack').dataset.locked) return; $('#modalBack').classList.add('hidden'); $('#modalBody').innerHTML = ''; }
$('#modalClose').addEventListener('click', closeModal);
$('#modalBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBack') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ---------------- upload / edit with AI reading ----------------
const ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'file';
const safeName = (n) => { const m = n.match(/^(.*?)(\.[a-z0-9]+)?$/i); return slug(m[1]) + (m[2] || '').toLowerCase(); };
const titleFromFile = (n) => n.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
const REMIND = [7, 15, 30, 45, 60, 90];

function docModal(doc, opts = {}) {
  const editing = !!doc;
  const r = doc?.remind_days || 30;
  const body = openModal(opts.renew ? 'Upload renewal' : editing ? 'Edit document' : 'Upload document', `
    <form id="docForm">
      ${opts.renew ? `<p class="info">Upload the renewed copy of <b>${esc(doc.title)}</b>. It replaces the old file, and the new valid-till date is read automatically.</p>` : ''}
      <div class="drop" id="drop">
        <input type="file" id="fileInput" accept="${ACCEPT}" ${editing ? '' : 'multiple'} hidden>
        <div id="dropText">${editing ? `Current file: <b>${esc(doc.file_name)}</b><br><strong>Click or drop</strong> to ${opts.renew ? 'choose the renewed copy' : 'replace it (optional)'}` : '<strong>Click to choose files</strong> or drop files / a folder here<br><span class="muted small">Select several files at once to bulk upload</span><div style="margin-top:10px"><button type="button" class="btn sm" data-folder>📁 Choose a folder</button></div>'}</div>
      </div>
      <div class="progress hidden" id="prog"><div></div></div>
      <div class="ai-status hidden" id="aiStatus"></div>

      <label>Title<input name="title" required maxlength="200" value="${esc(doc?.title)}"></label>
      <div class="grid2">
        <label>Category<select name="category"><option value="">Auto-detect from document</option>${state.categories.map((c) => `<option ${doc?.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label>Folder<select name="folder_id">${folderOptions(editing ? doc.folder_id : (typeof state.folder === 'number' ? state.folder : null))}</select></label>
        <label>Who can see it<select name="visibility">${VIS_OPTIONS(doc?.visibility)}</select></label>
        <div class="people-box hidden" id="peopleBox"></div>
        <label>Document type<input name="doc_type" maxlength="80" placeholder="e.g. Vehicle Insurance" value="${esc(doc?.doc_type)}"></label>
        <label>For (vehicle no. / asset / party)<input name="subject" maxlength="120" placeholder="e.g. TN 18 AB 1234" value="${esc(doc?.subject)}"></label>
        <label>Reference / policy no.<input name="reference_no" maxlength="120" value="${esc(doc?.reference_no)}"></label>
        <label>Issued by<input name="issuer" maxlength="160" value="${esc(doc?.issuer)}"></label>
        <label>Valid from (issue date)<input type="date" name="issue_date" value="${isoDate(doc?.issue_date)}"></label>
        <label>Deadline name<input name="deadline_label" maxlength="60" placeholder="e.g. Policy expiry" value="${esc(doc?.deadline_label)}"></label>
        <label class="hl">Valid till<input type="date" name="expiry_date" value="${isoDate(doc?.expiry_date)}"></label>
        <label>Remind me<select name="remind_days">${REMIND.map((d) => `<option value="${d}" ${d === r ? 'selected' : ''}>${d} days before</option>`).join('')}</select></label>
      </div>
      <div class="edit-h">Other dates in this document</div>
      <div id="others"></div>
      <button type="button" class="btn sm" id="addOther">+ Add date</button>
      <label style="margin-top:14px">Summary<textarea name="summary" rows="2" maxlength="400">${esc(doc?.summary)}</textarea></label>
      <label>Notes <span class="muted">(optional)</span><textarea name="description" rows="2" maxlength="2000">${esc(doc?.description)}</textarea></label>
      ${editing ? `<label class="check"><input type="checkbox" name="archived" ${doc.archived ? 'checked' : ''}> Archived (old copy kept for records, no deadline alerts)</label>` : ''}
      <div class="form-error" id="docErr"></div>
      <div class="modal-foot">
        ${editing && state.aiEnabled ? '<button type="button" class="btn" id="rereadBtn" style="margin-right:auto">✦ Re-read with AI</button>' : ''}
        <button type="button" class="btn" id="cancelDoc">Cancel</button>
        <button class="btn primary" type="submit" id="saveDoc">${editing ? 'Save' : 'Save document'}</button>
      </div>
    </form>`, true);

  const form = $('#docForm', body);
  bindVisSelect(form.elements.visibility, $('#peopleBox', body), doc?.allowed_users);
  const otherRow = (o = {}) => `<div class="repeat-row two" style="grid-template-columns:1fr 170px auto"><input data-k="label" placeholder="What (e.g. PUC expiry)" value="${esc(o.label)}"><input type="date" data-k="date" value="${isoDate(o.date)}"><button type="button" class="btn sm danger" data-rm>✕</button></div>`;
  const setOthers = (list) => { $('#others', body).innerHTML = (list || []).map(otherRow).join(''); };
  setOthers(doc?.other_deadlines);
  $('#addOther', body).onclick = () => $('#others', body).insertAdjacentHTML('beforeend', otherRow());
  body.addEventListener('click', (e) => { if (e.target.matches('[data-rm]')) e.target.closest('.repeat-row').remove(); });
  $('#cancelDoc', body).onclick = closeModal;

  let uploaded = null; // { pathname, file_name }
  let ai = { status: editing ? doc.ai_status : null, error: editing ? doc.ai_error : null };
  let busy = false;
  const saveBtn = $('#saveDoc', body);
  const aiBox = $('#aiStatus', body);
  const showAi = (cls, html) => { aiBox.className = 'ai-status ' + cls; aiBox.innerHTML = html; };

  function applyExtracted(x) {
    const set = (name, v) => { if (v) form.elements[name].value = v; };
    set('title', x.title); set('doc_type', x.doc_type); set('subject', x.subject); set('reference_no', x.reference_no);
    set('issuer', x.issuer); set('issue_date', x.issue_date); set('deadline_label', x.deadline_label); set('summary', x.summary);
    form.elements.expiry_date.value = x.expiry_date || '';
    if (x.category) form.elements.category.value = x.category;
    setOthers(x.other_deadlines);
    const dl = x.expiry_date
      ? `<b>Valid till ${fmtDate(x.expiry_date)}</b> (${validText(x.expiry_date, daysUntil(x.expiry_date)).replace(/^.*\(|\)$/g, '')})`
      : '<b>No valid-till date found</b> in the document. Add one below if it has one.';
    showAi('ok', `✦ Read automatically: ${esc(x.doc_type || 'document')}${x.subject ? ' for ' + esc(x.subject) : ''}. ${dl}<br><span class="small">Please check the details before saving.</span>`);
  }

  async function runAi(promise) {
    showAi('busy', '<span class="spin"></span> Reading the document and finding its valid-till date… (10–30 seconds)');
    const r = await promise;
    if (r.ok) { ai = { status: 'done', error: null }; applyExtracted(r.extracted); }
    else { ai = { status: 'failed', error: r.error }; showAi('fail', `Couldn't read this file automatically (${esc(r.error)}). Please fill in the details below.`); }
  }

  async function pick(f) {
    if (!f || busy) return;
    if (!/\.(pdf|jpe?g|png)$/i.test(f.name)) { $('#docErr', body).textContent = 'Only PDF, JPG or PNG files'; return; }
    $('#docErr', body).textContent = '';
    busy = true; saveBtn.disabled = true;
    $('#dropText', body).innerHTML = `<b>${esc(f.name)}</b> · ${fmtSize(f.size)}`;
    if (!form.elements.title.value) form.elements.title.value = titleFromFile(f.name);
    const prog = $('#prog', body); prog.classList.remove('hidden'); $('div', prog).style.width = '0';
    try {
      const blob = await upload(`docs/${slug(form.elements.category.value || 'uploads')}/${safeName(f.name)}`, f, {
        access: 'private', handleUploadUrl: '/api/upload', multipart: f.size > 20 * 1024 * 1024,
        onUploadProgress: ({ percentage }) => { $('div', prog).style.width = percentage + '%'; },
      });
      uploaded = { pathname: blob.pathname, file_name: f.name };
      prog.classList.add('hidden');
      if (state.aiEnabled) await runAi(api('/api/analyze', { method: 'POST', body: { pathname: blob.pathname } }));
      else { ai = { status: 'manual', error: null }; showAi('fail', 'Uploaded. Automatic reading is switched off (no ANTHROPIC_API_KEY), so please fill in the details.'); }
    } catch (err) {
      prog.classList.add('hidden'); $('#docErr', body).textContent = 'Upload failed: ' + await explainUploadError(err);
    } finally { busy = false; saveBtn.disabled = false; }
  }

  const drop = $('#drop', body), input = $('#fileInput', body);
  drop.addEventListener('click', (e) => { if (e.target.closest('[data-folder]')) return; input.click(); });
  $('[data-folder]', body)?.addEventListener('click', (e) => { e.stopPropagation(); pickFolder(); });
  const many = (files) => { if (!editing && files.length > 1) { closeModal(); bulkModal([...files]); return true; } return false; };
  input.addEventListener('change', () => { if (!many(input.files)) pick(input.files[0]); });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault(); drop.classList.remove('over');
    if (!editing) {
      const hasFolder = [...(e.dataTransfer.items || [])].some((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()?.isDirectory);
      if (hasFolder) { startFolderUpload(await filesFromDrop(e.dataTransfer)); return; }
    }
    if (!many(e.dataTransfer.files)) pick(e.dataTransfer.files[0]);
  });
  if (opts.renew) setTimeout(() => input.click(), 50);

  $('#rereadBtn', body)?.addEventListener('click', async (e) => {
    if (busy) return; busy = true; e.target.disabled = true; saveBtn.disabled = true;
    try { await runAi(uploaded ? api('/api/analyze', { method: 'POST', body: { pathname: uploaded.pathname } }) : api(`/api/docs/${doc.id}/reread`, { method: 'POST' })); }
    catch (err) { showAi('fail', esc(err.message)); }
    finally { busy = false; e.target.disabled = false; saveBtn.disabled = false; }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!editing && !uploaded) { $('#docErr', body).textContent = 'Choose a file to upload'; return; }
    if (opts.renew && !uploaded) { $('#docErr', body).textContent = 'Choose the renewed file'; return; }
    const f = new FormData(form);
    const meta = Object.fromEntries(['title', 'category', 'visibility', 'doc_type', 'subject', 'reference_no', 'issuer', 'issue_date',
      'deadline_label', 'expiry_date', 'remind_days', 'summary', 'description'].map((k) => [k, f.get(k) || '']));
    meta.archived = !!f.get('archived');
    meta.folder_id = f.get('folder_id') ? Number(f.get('folder_id')) : null;
    meta.other_deadlines = $$('#others .repeat-row', body).map((row) => ({ label: $('[data-k=label]', row).value.trim(), date: $('[data-k=date]', row).value })).filter((o) => o.label && o.date);
    meta.ai_status = ai.status || 'manual';
    meta.ai_error = ai.error || '';
    if (meta.visibility === 'restricted') {
      meta.allowed_users = pickedPeople($('#peopleBox', body));
      if (!meta.allowed_users.length) { $('#docErr', body).textContent = 'Tick at least one person who can see this document'; return; }
    }
    if (uploaded) Object.assign(meta, uploaded);
    saveBtn.disabled = true; saveBtn.textContent = 'Saving…';
    try {
      if (editing) await api(`/api/docs/${doc.id}`, { method: 'PUT', body: meta });
      else await api('/api/docs', { method: 'POST', body: meta });
      closeModal(); await refresh(); toast(opts.renew ? 'Renewal saved' : editing ? 'Document updated' : 'Document saved');
    } catch (err) {
      $('#docErr', body).textContent = err.message; saveBtn.disabled = false; saveBtn.textContent = editing ? 'Save' : 'Save document';
    }
  });
}

// Turn the SDK's generic "Failed to retrieve the client token" into the real reason
async function explainUploadError(err) {
  if (!/client token/i.test(err.message)) return err.message;
  try {
    const h = await (await fetch('/api/health')).json();
    if (!h.blob_token) return 'File storage is not connected: BLOB_READ_WRITE_TOKEN is missing in Vercel. Connect the Blob store to this project, then redeploy.';
  } catch {}
  return err.message + '. Please sign out and sign in again; if it continues, check the Blob store in Vercel.';
}

// ---------------- folder upload ----------------
const SUPPORTED = /\.(pdf|jpe?g|png)$/i;
const JUNK = /^(\.|~\$|thumbs\.db$|desktop\.ini$)/i;
const relPath = (f) => f.relPath || f.webkitRelativePath || f.name;
// Read every file inside dropped folders (and subfolders)
async function filesFromDrop(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length || !entries.some((e) => e.isDirectory)) return [...dt.files];
  const out = [];
  const walk = async (entry, path) => {
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      f.relPath = path + f.name; out.push(f);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do { // readEntries returns at most ~100 at a time
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, path + entry.name + '/');
      } while (batch.length);
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}
// Keep only PDF/JPG/PNG, tell the user what was skipped, then open the bulk table
function startFolderUpload(all) {
  const files = all.filter((f) => !JUNK.test(f.name));
  const ok = files.filter((f) => SUPPORTED.test(f.name));
  const skipped = files.length - ok.length;
  if (!ok.length) { toast(`No PDF, JPG or PNG files found${skipped ? ` (${skipped} other file(s) skipped)` : ''}`, true); return; }
  closeModal();
  bulkModal(ok, { folder: true, skipped });
}
function pickFolder() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.multiple = true; inp.webkitdirectory = true;
  inp.addEventListener('change', () => { if (inp.files.length) startFolderUpload([...inp.files]); });
  inp.click();
}

// ---------------- bulk upload ----------------
function bulkModal(files, opts = {}) {
  const okType = (f) => /\.(pdf|jpe?g|png)$/i.test(f.name);
  const rows = files.map((f, i) => ({ id: i, file: f, status: okType(f) ? 'waiting' : 'bad', meta: { title: titleFromFile(f.name), category: '', subject: '', expiry_date: '', doc_type: '', reference_no: '', issuer: '', issue_date: '', deadline_label: '', summary: '' }, open: false }));
  const catOpts = (sel) => '<option value="">Auto-detect</option>' + state.categories.map((c) => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const STATUS = {
    waiting: '<span class="st muted">Waiting</span>', uploading: '<span class="st"><span class="spin"></span>Uploading</span>',
    reading: '<span class="st"><span class="spin"></span>Reading</span>', ready: '<span class="st ok">✦ Read</span>',
    manual: '<span class="st warn">Check details</span>', failed: '<span class="st bad">Upload failed</span>',
    bad: '<span class="st bad">Not PDF/JPG/PNG</span>', saving: '<span class="st"><span class="spin"></span>Saving</span>',
    saved: '<span class="st ok">Saved ✓</span>', error: '<span class="st bad">Save failed</span>',
  };
  const body = openModal(`${opts.folder ? 'Folder upload' : 'Bulk upload'} (${files.length} files${opts.skipped ? `, ${opts.skipped} other file(s) skipped` : ''})`, `
    <div class="bulk-top">
      <label>Folder<select id="bFolder">${folderOptions(typeof state.folder === 'number' ? state.folder : null)}</select></label>
      <label>Who can see these<select id="bVis">${VIS_OPTIONS('all')}</select></label>
      <label>Remind me<select id="bRemind">${REMIND.map((d) => `<option value="${d}" ${d === 30 ? 'selected' : ''}>${d} days before</option>`).join('')}</select></label>
      <div class="bulk-prog" id="bProg"></div>
    </div>
    <div class="people-box hidden" id="bPeople"></div>
    <div class="table-wrap"><table class="table bulk"><thead><tr><th>File</th><th>Title</th><th>Category</th><th>For (vehicle / asset)</th><th>Valid till</th><th>Status</th><th></th></tr></thead>
      <tbody id="bRows"></tbody></table></div>
    <p class="muted small">AI fills in each row once the file is read. Check the titles and valid-till dates, then click Save all. Rows marked "Check details" could not be read automatically, so fill them in by hand.</p>
    <div class="form-error" id="bErr"></div>
    <div class="modal-foot"><button type="button" class="btn" id="bCancel">Close</button><button type="button" class="btn primary" id="bSave" disabled>Save all</button></div>`, true);
  $('.modal').classList.add('xwide');
  bindVisSelect($('#bVis', body), $('#bPeople', body), []);

  const rowHtml = (r) => `<tr data-row="${r.id}" class="${['saved'].includes(r.status) ? 'done' : ''}">
    <td class="fname" title="${esc(relPath(r.file))}">${esc(r.file.name)}<div class="muted small">${relPath(r.file) !== r.file.name ? esc(relPath(r.file).split('/').slice(0, -1).join(' / ')) + ' · ' : ''}${fmtSize(r.file.size)}${r.extracted?.doc_type ? ' · ' + esc(r.extracted.doc_type) : ''}</div></td>
    <td><input data-f="title" value="${esc(r.meta.title)}" ${r.status === 'saved' ? 'disabled' : ''}></td>
    <td><select data-f="category" ${r.status === 'saved' ? 'disabled' : ''}>${catOpts(r.meta.category)}</select></td>
    <td><input data-f="subject" value="${esc(r.meta.subject)}" ${r.status === 'saved' ? 'disabled' : ''}></td>
    <td><input type="date" data-f="expiry_date" value="${esc(r.meta.expiry_date)}" ${r.status === 'saved' ? 'disabled' : ''}></td>
    <td>${STATUS[r.status]}${r.error ? `<div class="small bad-t" title="${esc(r.error)}">${esc(r.error.slice(0, 60))}</div>` : ''}</td>
    <td class="nowrap"><button type="button" class="btn sm" data-toggle="${r.id}">${r.open ? 'Hide' : 'Details'}</button>
      ${['saved', 'saving', 'uploading', 'reading'].includes(r.status) ? '' : `<button type="button" class="btn sm danger" data-rmrow="${r.id}">✕</button>`}</td></tr>
    ${r.open ? `<tr class="detail-row" data-row="${r.id}"><td colspan="7"><div class="detail-grid">
      ${[['doc_type', 'Document type'], ['reference_no', 'Reference / policy no.'], ['issuer', 'Issued by'], ['deadline_label', 'Deadline name']].map(([k, l]) =>
        `<label>${l}<input data-f="${k}" value="${esc(r.meta[k])}" ${r.status === 'saved' ? 'disabled' : ''}></label>`).join('')}
      <label>Valid from (issue date)<input type="date" data-f="issue_date" value="${esc(r.meta.issue_date)}" ${r.status === 'saved' ? 'disabled' : ''}></label>
      <label class="span2">Summary<input data-f="summary" value="${esc(r.meta.summary)}" ${r.status === 'saved' ? 'disabled' : ''}></label>
      ${(r.extracted?.other_deadlines || []).length ? `<div class="span3 muted small">Other dates found: ${r.extracted.other_deadlines.map((o) => `${esc(o.label)} ${fmtDate(o.date)}`).join(' · ')}</div>` : ''}
    </div></td></tr>` : ''}`;
  const tbody = $('#bRows', body);
  const draw = () => {
    // keep the cursor where the user is typing while other rows update
    const fa = document.activeElement;
    const keep = fa && tbody.contains(fa) && fa.dataset.f ? { row: fa.closest('tr[data-row]').dataset.row, f: fa.dataset.f, s: fa.selectionStart, e: fa.selectionEnd } : null;
    tbody.innerHTML = rows.map(rowHtml).join('');
    if (keep) {
      const el = $(`tr[data-row="${keep.row}"] [data-f="${keep.f}"]`, tbody);
      if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.e); } catch {} }
    }
    const done = rows.filter((r) => ['ready', 'manual'].includes(r.status)).length;
    const busy = rows.filter((r) => ['waiting', 'uploading', 'reading', 'saving'].includes(r.status)).length;
    const saved = rows.filter((r) => r.status === 'saved').length;
    const valid = rows.filter((r) => r.status !== 'bad').length;
    $('#bProg', body).textContent = busy ? `Processing… ${valid - busy} of ${valid} done` : saved && saved === valid ? `All ${saved} saved` : `${done} ready to save${saved ? `, ${saved} saved` : ''}`;
    $('#bSave', body).disabled = !done || rows.some((r) => r.status === 'saving');
  };
  const redrawRow = () => draw();
  // keep typed edits in row state
  tbody.addEventListener('input', (e) => { const tr = e.target.closest('tr'); const f = e.target.dataset.f; if (tr && f) rows.find((r) => r.id === Number(tr.dataset.row)).meta[f] = e.target.value; });
  tbody.addEventListener('click', (e) => {
    const tg = e.target.dataset.toggle;
    if (tg !== undefined) { const r = rows.find((x) => x.id === Number(tg)); r.open = !r.open; draw(); return; }
    const id = e.target.dataset.rmrow; if (id === undefined) return;
    const i = rows.findIndex((r) => r.id === Number(id)); rows.splice(i, 1); draw();
  });
  let cancelled = false;
  $('#bCancel', body).onclick = () => {
    const pending = rows.filter((r) => ['ready', 'manual'].includes(r.status)).length;
    if (pending && !confirm(`${pending} file(s) are uploaded but not saved yet. Close anyway?`)) return;
    cancelled = true; closeModal(); refresh();
  };

  async function processRow(r) {
    if (cancelled) return;
    r.status = 'uploading'; draw();
    try {
      const blob = await upload(`docs/bulk/${safeName(r.file.name)}`, r.file, {
        access: 'private', handleUploadUrl: '/api/upload', multipart: r.file.size > 20 * 1024 * 1024,
      });
      r.pathname = blob.pathname;
    } catch (err) { r.status = 'failed'; r.error = await explainUploadError(err); return draw(); }
    if (!state.aiEnabled) { r.status = 'manual'; r.ai = { status: 'manual' }; return draw(); }
    r.status = 'reading'; draw();
    try {
      const res = await api('/api/analyze', { method: 'POST', body: { pathname: r.pathname } });
      if (res.ok) {
        const x = res.extracted; r.extracted = x; r.ai = { status: 'done' };
        Object.assign(r.meta, { title: x.title || r.meta.title, category: x.category || r.meta.category, subject: x.subject || '', expiry_date: x.expiry_date || '',
          doc_type: x.doc_type || '', reference_no: x.reference_no || '', issuer: x.issuer || '', issue_date: x.issue_date || '', deadline_label: x.deadline_label || '', summary: x.summary || '' });
        r.status = 'ready';
      } else { r.ai = { status: 'failed', error: res.error }; r.error = 'AI: ' + res.error; r.status = 'manual'; }
    } catch (err) { r.ai = { status: 'failed', error: err.message }; r.error = err.message; r.status = 'manual'; }
    redrawRow(r);
  }
  // 3 files at a time
  (async () => {
    const queue = rows.filter((r) => r.status === 'waiting');
    draw();
    await Promise.all([0, 1, 2].map(async () => { while (queue.length && !cancelled) await processRow(queue.shift()); }));
    draw();
  })();

  $('#bSave', body).onclick = async () => {
    $('#bErr', body).textContent = '';
    const vis = $('#bVis', body).value, remind = $('#bRemind', body).value;
    const allowed = vis === 'restricted' ? pickedPeople($('#bPeople', body)) : [];
    if (vis === 'restricted' && !allowed.length) { $('#bErr', body).textContent = 'Tick at least one person who can see these documents'; return; }
    for (const r of rows.filter((x) => ['ready', 'manual', 'error'].includes(x.status) && x.pathname)) {
      if (!r.meta.title.trim()) { r.status = 'error'; r.error = 'Title is required'; redrawRow(r); continue; }
      r.status = 'saving'; r.error = null; redrawRow(r);
      const x = r.extracted || {};
      try {
        await api('/api/docs', { method: 'POST', body: {
          pathname: r.pathname, file_name: r.file.name, visibility: vis, allowed_users: allowed, remind_days: remind,
          folder_id: $('#bFolder', body).value ? Number($('#bFolder', body).value) : null,
          title: r.meta.title, category: r.meta.category, subject: r.meta.subject, expiry_date: r.meta.expiry_date,
          doc_type: r.meta.doc_type, reference_no: r.meta.reference_no, issuer: r.meta.issuer, issue_date: r.meta.issue_date,
          deadline_label: r.meta.deadline_label, other_deadlines: x.other_deadlines || [], summary: r.meta.summary,
          ai_status: r.ai?.status || 'manual', ai_error: r.ai?.error || '',
          description: relPath(r.file) !== r.file.name ? 'Folder: ' + relPath(r.file).split('/').slice(0, -1).join(' / ') : '',
        } });
        r.status = 'saved';
      } catch (err) { r.status = 'error'; r.error = err.message; }
      redrawRow(r);
    }
    await loadDocs();
    const savedN = rows.filter((r) => r.status === 'saved').length;
    const skipped = rows.filter((r) => r.status === 'bad').length;
    const left = rows.filter((r) => !['saved', 'bad'].includes(r.status)).length;
    if (!left) { closeModal(); route(); toast(`${savedN} documents saved${skipped ? `, ${skipped} unsupported file(s) skipped` : ''}`); }
    else $('#bErr', body).textContent = `${left} file(s) not saved. Fix or remove them, then click Save all again.`;
  };
}

async function activityModal(doc) {
  const body = openModal('Activity · ' + doc.title, '<p class="muted">Loading…</p>');
  try {
    const { activity } = await api(`/api/docs/${doc.id}/activity`);
    body.innerHTML = activity.length
      ? `<div class="table-wrap"><table class="table"><tr><th>When</th><th>Who</th><th>Action</th></tr>${activity.map((a) =>
        `<tr><td>${new Date(a.at).toLocaleString('en-IN')}</td><td>${esc(a.name || 'Deleted user')}</td><td>${a.action === 'download' ? 'Downloaded' : 'Opened'}</td></tr>`).join('')}</table></div>
        <p class="muted small">Last 100 views and downloads.</p>`
      : '<p class="muted">Nobody has opened this document yet.</p>';
  } catch (err) { body.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
}

// ---------------- users (admin) ----------------
let users = [];
const ROLE_HELP = 'Staff: All-staff documents · Management: also Management-only documents · Admin: everything + upload, edit, users';
async function loadUsers() {
  try { users = (await api('/api/users')).users; } catch (err) { return toast(err.message, true); }
  $('#userTable').innerHTML = `<tr><th>Name</th><th>Emp code</th><th>Mobile</th><th>Designation / Dept</th><th>Role</th><th>Status</th><th>Last sign-in</th><th></th></tr>` +
    users.map((u) => `<tr class="${u.active ? '' : 'off'}">
      <td><strong>${esc(u.name)}</strong>${u.id === state.user.id ? ' <span class="muted small">(you)</span>' : ''}${u.email ? `<div class="muted small">${esc(u.email)}</div>` : ''}</td>
      <td>${esc(u.emp_code || '')}</td>
      <td>${u.phone ? esc(u.phone) : ''}</td>
      <td>${esc(u.designation || '')}${u.department ? `<div class="muted small">${esc(u.department)}</div>` : ''}</td>
      <td><span class="role-pill ${u.role}">${ROLE_LABEL[u.role]}</span></td>
      <td>${u.active ? (u.must_change ? 'Active <span class="muted small">(temp password)</span>' : 'Active') : 'Disabled'}</td>
      <td>${u.last_login ? new Date(u.last_login).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '<span class="muted">Never</span>'}</td>
      <td><button class="btn sm" data-user="${u.id}">Edit</button></td></tr>`).join('');
}
$('#addUserBtn').addEventListener('click', () => userModal());
$('#bulkUserBtn').addEventListener('click', () => bulkUserModal());
$('#userTable').addEventListener('click', (e) => { if (e.target.dataset.user) userModal(users.find((u) => u.id === Number(e.target.dataset.user))); });

const loginLine = (u, pw) => `${u.name}\nLogin: ${u.emp_code || u.phone || u.email}${u.emp_code && u.phone ? ' (or mobile ' + u.phone + ')' : ''}\nPassword: ${pw}\nLink: ${location.origin}`;
function showPasswords(title, list) {
  const text = list.map((r) => loginLine(r, r.password)).join('\n\n');
  const body = openModal(title, `
    <p class="info">Share the sign-in details with each person. Everyone starts with the common temporary password and must set their own password at first sign-in.</p>
    <div class="table-wrap"><table class="table"><tr><th>Name</th><th>Sign in with</th><th>Temporary password</th></tr>
    ${list.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.emp_code || r.phone || r.email || '')}${r.emp_code && r.phone ? `<div class="muted small">or ${esc(r.phone)}</div>` : ''}</td><td><code class="pw">${esc(r.password)}</code></td></tr>`).join('')}
    </table></div>
    <div class="modal-foot"><button type="button" class="btn" id="pwCopy">Copy all</button><button type="button" class="btn primary" id="pwDone">Done</button></div>`);
  $('#pwCopy', body).onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy failed: select the text manually', true); } };
  $('#pwDone', body).onclick = closeModal;
}

function userModal(u) {
  const editing = !!u;
  const roleOpts = ['staff', 'management', 'admin'].map((r) => `<option value="${r}" ${u?.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('');
  const body = openModal(editing ? 'Edit user' : 'Add user', `
    <form id="userForm">
      <label>Name<input name="name" required value="${esc(u?.name)}"></label>
      <div class="grid2">
        <label>Employee code<input name="emp_code" placeholder="e.g. BSC/119" value="${esc(u?.emp_code)}"></label>
        <label>Mobile<input name="phone" inputmode="tel" placeholder="10-digit mobile" value="${esc(u?.phone)}"></label>
        <label>Designation<input name="designation" value="${esc(u?.designation)}"></label>
        <label>Department<input name="department" value="${esc(u?.department)}"></label>
        <label>Email <span class="muted">(optional)</span><input type="email" name="email" value="${esc(u?.email)}"></label>
        <label>Role<select name="role">${roleOpts}</select></label>
        ${editing ? `<label>Status<select name="active"><option value="1" ${u.active ? 'selected' : ''}>Active</option><option value="0" ${!u.active ? 'selected' : ''}>Disabled</option></select></label>` : ''}
      </div>
      <p class="muted small">${ROLE_HELP}. They can sign in with the employee code, mobile or email.</p>
      ${editing ? '<label class="check"><input type="checkbox" name="reset_password"> Reset password to the common temporary password</label>' : '<p class="muted small">The user starts with the common temporary password and sets their own at first sign-in.</p>'}
      <div class="form-error" id="userErr"></div>
      <div class="modal-foot"><button type="button" class="btn" id="cancelUser">Cancel</button><button class="btn primary" type="submit">${editing ? 'Save' : 'Add user'}</button></div>
    </form>`, true);
  $('#cancelUser', body).onclick = closeModal;
  $('#userForm', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const data = Object.fromEntries(['name', 'emp_code', 'phone', 'designation', 'department', 'email', 'role'].map((k) => [k, (f.get(k) || '').trim()]));
    try {
      let r;
      if (editing) r = await api(`/api/users/${u.id}`, { method: 'PUT', body: { ...data, active: f.get('active') === '1', reset_password: !!f.get('reset_password') } });
      else r = await api('/api/users', { method: 'POST', body: data });
      await loadUsers();
      if (r.password) showPasswords(editing ? 'New temporary password' : 'User added', [{ ...data, phone: data.phone.replace(/\D/g, '').slice(-10), password: r.password }]);
      else { closeModal(); toast('User updated'); }
    } catch (err) { $('#userErr', body).textContent = err.message; }
  });
}

// Paste rows like: "1 BSC/006<TAB>BAKTHAVACHALAM C<TAB>General Manager<TAB>Accounts<TAB>919444085016"
function parseUserRows(text) {
  const out = [];
  text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((line) => {
    let cells = line.includes('\t') ? line.split('\t') : line.split(/\s{2,}/);
    cells = cells.flatMap((c) => c.split(/\s{2,}/)).map((c) => c.trim()).filter((c, i) => c || i > 0);
    const emailIdx = cells.findIndex((c) => /\S+@\S+\.\S+/.test(c));
    const email = emailIdx >= 0 ? cells.splice(emailIdx, 1)[0].match(/\S+@\S+\.\S+/)[0].toLowerCase() : '';
    if (/^\d+$/.test(cells[0])) cells.shift();                       // separate serial-number column
    else if (/^\d+\s+\S/.test(cells[0])) cells[0] = cells[0].replace(/^\d+\s+/, ''); // "1 BSC/006"
    const phoneIdx = cells.findIndex((c) => c.replace(/\D/g, '').length >= 10);
    const phone = phoneIdx >= 0 ? cells.splice(phoneIdx, 1)[0].replace(/\D/g, '').slice(-10) : '';
    const [emp_code = '', name = '', designation = '', department = ''] = cells;
    if (!name && !emp_code) return;
    const mgmt = /management|ceo|director|general manager|\bgm\b|chairman|\bmd\b/i.test(designation + ' ' + department);
    out.push({ emp_code, name, designation, department, phone, email, role: mgmt ? 'management' : 'staff' });
  });
  return out;
}

function bulkUserModal() {
  const body = openModal('Bulk add users', `
    <p class="muted small" style="margin-top:0">Paste one person per line, straight from Excel: <b>Emp code · Name · Designation · Department · Mobile · Email</b> (serial number at the start and email are optional).</p>
    <textarea id="buText" rows="6" placeholder="1 BSC/006&#9;BAKTHAVACHALAM C&#9;General Manager&#9;Accounts&#9;919444085016"></textarea>
    <div style="margin:10px 0"><button type="button" class="btn" id="buParse">Preview</button></div>
    <div id="buPreview"></div>
    <div class="form-error" id="buErr"></div>`, true);
  let rows = [];
  const draw = () => {
    if (!rows.length) { $('#buPreview', body).innerHTML = ''; return; }
    $('#buPreview', body).innerHTML = `<div class="table-wrap"><table class="table bulk">
      <tr><th>Emp code</th><th>Name</th><th>Designation</th><th>Department</th><th>Mobile</th><th>Email</th><th>Role</th><th></th></tr>
      ${rows.map((r, i) => `<tr data-i="${i}">
        ${['emp_code', 'name', 'designation', 'department', 'phone', 'email'].map((k) => `<td><input data-k="${k}" value="${esc(r[k])}"></td>`).join('')}
        <td><select data-k="role">${['staff', 'management', 'admin'].map((x) => `<option value="${x}" ${r.role === x ? 'selected' : ''}>${ROLE_LABEL[x]}</option>`).join('')}</select></td>
        <td><button type="button" class="btn sm danger" data-rm="${i}">✕</button></td></tr>`).join('')}
      </table></div>
      <p class="muted small">${ROLE_HELP}. Check the roles, then create.</p>
      <div class="modal-foot"><button type="button" class="btn" id="buCancel">Cancel</button><button type="button" class="btn primary" id="buCreate">Create ${rows.length} user(s)</button></div>`;
    $('#buCancel', body).onclick = closeModal;
    $('#buCreate', body).onclick = create;
  };
  body.addEventListener('input', (e) => { const tr = e.target.closest('tr[data-i]'); if (tr && e.target.dataset.k) rows[tr.dataset.i][e.target.dataset.k] = e.target.value; });
  body.addEventListener('click', (e) => { if (e.target.dataset.rm !== undefined) { rows.splice(Number(e.target.dataset.rm), 1); draw(); } });
  $('#buParse', body).onclick = () => {
    rows = parseUserRows($('#buText', body).value);
    $('#buErr', body).textContent = rows.length ? '' : 'Nothing recognised. Paste one person per line.';
    draw();
  };
  async function create() {
    const btn = $('#buCreate', body); btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const { results } = await api('/api/users/bulk', { method: 'POST', body: { users: rows } });
      await loadUsers();
      const ok = results.filter((r) => r.ok), bad = results.filter((r) => !r.ok);
      if (ok.length) showPasswords(`${ok.length} user(s) added`, ok);
      else closeModal();
      if (bad.length) setTimeout(() => toast(`${bad.length} not added: ${bad.map((b) => `${b.name} (${b.error})`).join('; ')}`, true), 300);
    } catch (err) { $('#buErr', body).textContent = err.message; btn.disabled = false; btn.textContent = 'Create'; }
  }
}

function passwordModal(forced = false) {
  const body = openModal(forced ? 'Set your own password' : 'Change password', `
    <form id="pwForm">
      ${forced ? '<p class="info">You signed in with a temporary password. Please set your own password to continue.</p>' : ''}
      <label>${forced ? 'Temporary password' : 'Current password'}<input type="password" name="current" required autocomplete="current-password"></label>
      <label>New password<input type="password" name="next" required minlength="8" autocomplete="new-password" placeholder="At least 8 characters"></label>
      <div class="form-error" id="pwErr"></div>
      <div class="modal-foot">${forced ? '' : '<button type="button" class="btn" id="cancelPw">Cancel</button>'}<button class="btn primary" type="submit">Save password</button></div>
    </form>`);
  if (forced) { $('#modalClose').classList.add('hidden'); $('#modalBack').dataset.locked = '1'; }
  $('#cancelPw', body)?.addEventListener('click', closeModal);
  $('#pwForm', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      await api('/api/me/password', { method: 'POST', body: { current: f.get('current'), next: f.get('next') } });
      $('#modalClose').classList.remove('hidden'); delete $('#modalBack').dataset.locked;
      closeModal(); toast('Password saved');
    } catch (err) { $('#pwErr', body).textContent = err.message; }
  });
}

boot();
