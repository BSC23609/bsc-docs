// BSC Documents portal — front end (no framework)
import { upload } from './blob-client.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = { user: null, categories: [], docs: [], profile: null, cat: '', search: '', vis: '' };
const isAdmin = () => state.user?.role === 'admin';
const isMgmt = () => ['admin', 'management'].includes(state.user?.role);
const ROLE_LABEL = { admin: 'Admin', management: 'Management', staff: 'Staff' };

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
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 3200);
}

const fmtSize = (b) => !b ? '' : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`;
const fmtDate = (d) => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
const isoDate = (d) => d ? String(d).slice(0, 10) : '';
const initials = (n) => (n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

// ---------------- auth ----------------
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
    await api('/api/auth/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
    e.target.reset();
    await boot();
  } catch (err) { $('#loginError').textContent = err.message; }
  finally { btn.disabled = false; }
});

async function boot() {
  let me;
  try { me = await api('/api/me'); } catch { return showLogin(); }
  state.user = me.user; state.categories = me.categories;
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
  await Promise.all([loadDocs(), loadProfile()]);
  route();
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
  let tab = (location.hash.replace(/^#\//, '') || 'profile').split('/')[0];
  if (!['profile', 'docs', 'admin'].includes(tab) || (tab === 'admin' && !isAdmin())) tab = 'profile';
  $$('.view').forEach((v) => v.classList.add('hidden'));
  $('#view-' + tab).classList.remove('hidden');
  $$('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  if (tab === 'profile') renderProfile();
  if (tab === 'docs') renderDocs();
  if (tab === 'admin') loadUsers();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

// ---------------- data ----------------
async function loadDocs() { state.docs = (await api('/api/docs')).docs; }
async function loadProfile() { state.profile = (await api('/api/profile')).profile; }

const fileUrl = (d, dl) => `/api/docs/${d.id}/file${dl ? '?dl=1' : ''}`;

function expiryBadge(d) {
  if (!d.expiry_date) return '';
  const days = Math.round((new Date(isoDate(d.expiry_date) + 'T00:00:00') - new Date(new Date().toDateString())) / 86400000);
  if (days < 0) return `<span class="badge exp">Expired ${fmtDate(d.expiry_date)}</span>`;
  if (days <= 30) return `<span class="badge soon">Expires in ${days} day${days === 1 ? '' : 's'}</span>`;
  return `<span class="badge valid">Valid till ${fmtDate(d.expiry_date)}</span>`;
}

// ---------------- profile view ----------------
function renderProfile() {
  const p = state.profile || {};
  const profilePdf = state.docs.filter((d) => d.category === 'Company Profile').sort((a, b) => b.featured - a.featured)[0];
  const keyDocs = state.docs.filter((d) => d.featured).slice(0, 8);
  const sectionHtml = (s) => {
    const items = (s.items || []).filter(Boolean);
    const short = items.length && items.every((i) => i.length <= 24);
    return `<div class="card"><h3>${esc(s.title)}</h3>${short
      ? `<div class="tags">${items.map((i) => `<span>${esc(i)}</span>`).join('')}</div>`
      : `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`}</div>`;
  };
  $('#view-profile').innerHTML = `
    <div class="hero">
      <div class="eyebrow light">Company profile</div>
      <h1>${esc(p.name)}</h1>
      <div class="tag">${esc(p.tagline)}</div>
      <div class="hero-actions">
        ${profilePdf ? `<a class="btn light" href="${fileUrl(profilePdf)}" target="_blank" rel="noopener">View company profile PDF</a>
                        <a class="btn" href="${fileUrl(profilePdf, true)}">Download PDF</a>` : ''}
        <a class="btn" href="#/docs">Browse all documents (${state.docs.length})</a>
        ${isAdmin() ? `<button class="btn" type="button" id="editProfileBtn">Edit profile</button>` : ''}
      </div>
    </div>
    <div class="facts">${(p.facts || []).map((f) => `<div class="fact"><div class="l">${esc(f.label)}</div><div class="v">${esc(f.value)}</div></div>`).join('')}</div>
    <div class="prof-grid">
      <div>
        <div class="card"><h3>About us</h3>${(p.intro || []).map((t) => `<p>${esc(t)}</p>`).join('')}
          ${p.website ? `<p><a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website.replace(/^https?:\/\//, ''))}</a></p>` : ''}</div>
        ${(p.sections || []).map(sectionHtml).join('')}
      </div>
      <div>
        ${keyDocs.length ? `<div class="card key-docs"><h3>Key documents</h3>${keyDocs.map((d) => `
          <a href="${fileUrl(d)}" target="_blank" rel="noopener"><span class="ficon ${d.content_type?.startsWith('image') ? 'img' : ''}" style="flex-basis:30px;height:36px;font-size:9px">${d.content_type?.startsWith('image') ? 'IMG' : 'PDF'}</span>${esc(d.title)}</a>`).join('')}</div>` : ''}
        ${(p.milestones || []).length ? `<div class="card"><h3>Milestones</h3><ul class="timeline">${p.milestones.map((m) => `<li><span class="y">${esc(m.year)}</span><span class="t">${esc(m.text)}</span></li>`).join('')}</ul></div>` : ''}
        ${(p.offices || []).length ? `<div class="card"><h3>Offices</h3>${p.offices.map((o) => `
          <div class="office"><strong>${esc(o.name)}</strong><div>${esc(o.address)}</div>
          <div>${o.phone ? `Ph: ${esc(o.phone)}` : ''}${o.phone && o.email ? ' · ' : ''}${o.email ? `<a href="mailto:${esc(o.email)}">${esc(o.email)}</a>` : ''}</div></div>`).join('')}</div>` : ''}
      </div>
    </div>`;
  $('#editProfileBtn')?.addEventListener('click', profileModal);
}

// ---------------- documents view ----------------
function filteredDocs() {
  const s = state.search.toLowerCase();
  return state.docs.filter((d) =>
    (!state.cat || d.category === state.cat) &&
    (!state.vis || d.visibility === state.vis) &&
    (!s || [d.title, d.description, d.file_name, d.category].join(' ').toLowerCase().includes(s)));
}

function docCard(d) {
  const img = d.content_type?.startsWith('image');
  return `<div class="doc">
    <div class="ficon ${img ? 'img' : ''}">${img ? 'IMG' : 'PDF'}</div>
    <div class="doc-main">
      <h4>${esc(d.title)}</h4>
      ${d.description ? `<p class="desc">${esc(d.description)}</p>` : ''}
      <div class="badges">
        ${d.visibility === 'management' ? '<span class="badge mgmt">Management only</span>' : ''}
        ${d.featured ? '<span class="badge feat">Key document</span>' : ''}
        ${expiryBadge(d)}
      </div>
      <div class="meta">
        ${d.doc_date ? `<span>Dated ${fmtDate(d.doc_date)}</span>` : ''}
        <span>${fmtSize(d.size_bytes)}</span>
        <span>Added ${fmtDate(d.created_at)}${d.uploaded_by_name ? ' by ' + esc(d.uploaded_by_name) : ''}</span>
      </div>
      <div class="doc-actions">
        <a class="btn sm primary" href="${fileUrl(d)}" target="_blank" rel="noopener">Open</a>
        <a class="btn sm" href="${fileUrl(d, true)}">Download</a>
        ${isAdmin() ? `<button class="btn sm" data-edit="${d.id}">Edit</button>
          <button class="btn sm" data-activity="${d.id}">Activity</button>
          <button class="btn sm danger" data-del="${d.id}">Delete</button>` : ''}
      </div>
    </div>
  </div>`;
}

function renderDocs() {
  const counts = {};
  state.docs.forEach((d) => { counts[d.category] = (counts[d.category] || 0) + 1; });
  const cats = state.categories.filter((c) => counts[c]);
  $('#catChips').innerHTML = `<button class="chip ${!state.cat ? 'active' : ''}" data-cat="">All<span class="n">${state.docs.length}</span></button>` +
    cats.map((c) => `<button class="chip ${state.cat === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)}<span class="n">${counts[c]}</span></button>`).join('');

  const list = filteredDocs();
  const el = $('#docList');
  if (!state.docs.length) {
    el.innerHTML = `<div class="empty"><h3>No documents yet</h3>${isAdmin() ? 'Use <b>+ Upload document</b> to add the company profile PDF, certificates and brochures.' : 'Documents will appear here once the administrator uploads them.'}</div>`;
    return;
  }
  if (!list.length) { el.innerHTML = '<div class="empty"><h3>No matches</h3>Try a different search or category.</div>'; return; }
  if (state.cat || state.search) { el.innerHTML = `<div class="doc-grid">${list.map(docCard).join('')}</div>`; return; }
  el.innerHTML = state.categories.filter((c) => list.some((d) => d.category === c)).map((c) =>
    `<div class="cat-title">${esc(c)}</div><div class="doc-grid">${list.filter((d) => d.category === c).map(docCard).join('')}</div>`).join('');
}

$('#catChips').addEventListener('click', (e) => { const b = e.target.closest('[data-cat]'); if (!b) return; state.cat = b.dataset.cat; renderDocs(); });
$('#docSearch').addEventListener('input', (e) => { state.search = e.target.value.trim(); renderDocs(); });
$('#docVisFilter').addEventListener('change', (e) => { state.vis = e.target.value; renderDocs(); });
$('#addDocBtn').addEventListener('click', () => docModal());
$('#docList').addEventListener('click', async (e) => {
  const t = e.target;
  if (t.dataset.edit) docModal(state.docs.find((d) => d.id === Number(t.dataset.edit)));
  if (t.dataset.activity) activityModal(state.docs.find((d) => d.id === Number(t.dataset.activity)));
  if (t.dataset.del) {
    const d = state.docs.find((x) => x.id === Number(t.dataset.del));
    if (!confirm(`Delete "${d.title}"? The file will be removed permanently.`)) return;
    try { await api(`/api/docs/${d.id}`, { method: 'DELETE' }); await loadDocs(); renderDocs(); toast('Document deleted'); }
    catch (err) { toast(err.message, true); }
  }
});

// ---------------- modal helpers ----------------
function openModal(title, html, wide = false) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  $('.modal').classList.toggle('wide', wide);
  $('#modalBack').classList.remove('hidden');
  return $('#modalBody');
}
function closeModal() { $('#modalBack').classList.add('hidden'); $('#modalBody').innerHTML = ''; }
$('#modalClose').addEventListener('click', closeModal);
$('#modalBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBack') closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ---------------- upload / edit document ----------------
const ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png';
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'file';
const safeName = (n) => { const m = n.match(/^(.*?)(\.[a-z0-9]+)?$/i); return slug(m[1]) + (m[2] || '').toLowerCase(); };
const titleFromFile = (n) => n.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

function docModal(doc) {
  const editing = !!doc;
  const body = openModal(editing ? 'Edit document' : 'Upload document', `
    <form id="docForm">
      <div class="drop" id="drop">
        <input type="file" id="fileInput" accept="${ACCEPT}" hidden>
        <div id="dropText">${editing ? `Current file: <b>${esc(doc.file_name)}</b><br><strong>Click or drop</strong> to replace it (optional)` : '<strong>Click to choose</strong> or drop a PDF / JPG / PNG here'}</div>
      </div>
      <div class="progress hidden" id="prog"><div></div></div>
      <label>Title<input name="title" required maxlength="200" value="${esc(doc?.title)}"></label>
      <div class="grid2">
        <label>Category<select name="category" required>${state.categories.map((c) => `<option ${doc?.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
        <label>Who can see it<select name="visibility">
          <option value="all" ${doc?.visibility !== 'management' ? 'selected' : ''}>All staff</option>
          <option value="management" ${doc?.visibility === 'management' ? 'selected' : ''}>Management only</option></select></label>
        <label>Document date <span class="muted">(optional)</span><input type="date" name="doc_date" value="${isoDate(doc?.doc_date)}"></label>
        <label>Valid till / expiry <span class="muted">(certificates)</span><input type="date" name="expiry_date" value="${isoDate(doc?.expiry_date)}"></label>
      </div>
      <label>Description <span class="muted">(optional)</span><textarea name="description" rows="3" maxlength="2000">${esc(doc?.description)}</textarea></label>
      <label class="check"><input type="checkbox" name="featured" ${doc?.featured ? 'checked' : ''}> Key document (pinned on the Company Profile page)</label>
      <div class="form-error" id="docErr"></div>
      <div class="modal-foot"><button type="button" class="btn" id="cancelDoc">Cancel</button><button class="btn primary" type="submit" id="saveDoc">${editing ? 'Save changes' : 'Upload'}</button></div>
    </form>`);

  let file = null;
  const drop = $('#drop', body), input = $('#fileInput', body);
  const pick = (f) => {
    if (!f) return;
    if (!/\.(pdf|jpe?g|png)$/i.test(f.name)) { $('#docErr', body).textContent = 'Only PDF, JPG or PNG files'; return; }
    file = f; $('#docErr', body).textContent = '';
    $('#dropText', body).innerHTML = `<b>${esc(f.name)}</b> · ${fmtSize(f.size)}<br><span class="muted small">Click to choose a different file</span>`;
    const t = $('[name=title]', body); if (!t.value) t.value = titleFromFile(f.name);
  };
  drop.addEventListener('click', () => input.click());
  input.addEventListener('change', () => pick(input.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); });
  $('#cancelDoc', body).addEventListener('click', closeModal);

  $('#docForm', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const meta = {
      title: f.get('title'), category: f.get('category'), visibility: f.get('visibility'),
      doc_date: f.get('doc_date'), expiry_date: f.get('expiry_date'), description: f.get('description'), featured: !!f.get('featured'),
    };
    if (!editing && !file) { $('#docErr', body).textContent = 'Choose a file to upload'; return; }
    const btn = $('#saveDoc', body); btn.disabled = true; $('#docErr', body).textContent = '';
    try {
      if (file) {
        const prog = $('#prog', body); prog.classList.remove('hidden');
        btn.textContent = 'Uploading…';
        const blob = await upload(`docs/${slug(meta.category)}/${safeName(file.name)}`, file, {
          access: 'private',
          handleUploadUrl: '/api/upload',
          multipart: file.size > 20 * 1024 * 1024,
          onUploadProgress: ({ percentage }) => { $('div', prog).style.width = percentage + '%'; },
        });
        Object.assign(meta, { pathname: blob.pathname, file_name: file.name });
      }
      btn.textContent = 'Saving…';
      if (editing) await api(`/api/docs/${doc.id}`, { method: 'PUT', body: meta });
      else await api('/api/docs', { method: 'POST', body: meta });
      closeModal(); await loadDocs(); route(); toast(editing ? 'Document updated' : 'Document uploaded');
    } catch (err) {
      $('#docErr', body).textContent = err.message; btn.disabled = false; btn.textContent = editing ? 'Save changes' : 'Upload';
    }
  });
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

// ---------------- profile editor ----------------
function profileModal() {
  const p = JSON.parse(JSON.stringify(state.profile || {}));
  const row = (cls, fields) => `<div class="repeat-row ${cls}">${fields}<button type="button" class="btn sm danger" data-rm>✕</button></div>`;
  const factRow = (f = {}) => row('', `<input data-k="label" placeholder="Label" value="${esc(f.label)}"><input data-k="value" placeholder="Value" value="${esc(f.value)}">`);
  const msRow = (m = {}) => row('two', `<input data-k="year" placeholder="Year" value="${esc(m.year)}"><input data-k="text" placeholder="What happened" value="${esc(m.text)}">`);
  const secBox = (s = {}) => `<div class="edit-sec" data-sec><div class="repeat-row two" style="grid-template-columns:1fr auto">
      <input data-k="title" placeholder="Section title (e.g. Product range)" value="${esc(s.title)}"><button type="button" class="btn sm danger" data-rm-sec>Remove</button></div>
      <textarea data-k="items" rows="4" placeholder="One point per line">${esc((s.items || []).join('\n'))}</textarea></div>`;
  const offBox = (o = {}) => `<div class="edit-sec" data-off><div class="repeat-row office">
      <input data-k="name" placeholder="Office name" value="${esc(o.name)}"><input data-k="phone" placeholder="Phone" value="${esc(o.phone)}"><button type="button" class="btn sm danger" data-rm-sec>Remove</button></div>
      <input data-k="email" placeholder="Email" value="${esc(o.email)}" style="margin-bottom:8px"><textarea data-k="address" rows="2" placeholder="Address">${esc(o.address)}</textarea></div>`;

  const body = openModal('Edit company profile', `
    <form id="profForm">
      <label>Company name<input name="name" required value="${esc(p.name)}"></label>
      <div class="grid2">
        <label>Tagline<input name="tagline" value="${esc(p.tagline)}"></label>
        <label>Website<input name="website" value="${esc(p.website)}"></label>
      </div>
      <label>About us <span class="muted">(leave a blank line between paragraphs)</span><textarea name="intro" rows="6">${esc((p.intro || []).join('\n\n'))}</textarea></label>
      <div class="edit-h">Key facts</div><div id="facts">${(p.facts || []).map(factRow).join('')}</div>
      <button type="button" class="btn sm" id="addFact">+ Add fact</button>
      <div class="edit-h">Sections</div><p class="muted small" style="margin:0 0 8px">Short points (24 characters or fewer) show as tags, longer ones as a list.</p>
      <div id="secs">${(p.sections || []).map(secBox).join('')}</div>
      <button type="button" class="btn sm" id="addSec">+ Add section</button>
      <div class="edit-h">Milestones</div><div id="ms">${(p.milestones || []).map(msRow).join('')}</div>
      <button type="button" class="btn sm" id="addMs">+ Add milestone</button>
      <div class="edit-h">Offices</div><div id="offs">${(p.offices || []).map(offBox).join('')}</div>
      <button type="button" class="btn sm" id="addOff">+ Add office</button>
      <div class="form-error" id="profErr" style="margin-top:14px"></div>
      <div class="modal-foot"><button type="button" class="btn" id="cancelProf">Cancel</button><button class="btn primary" type="submit">Save profile</button></div>
    </form>`, true);

  const add = (id, html) => $(id, body).insertAdjacentHTML('beforeend', html);
  $('#addFact', body).onclick = () => add('#facts', factRow());
  $('#addSec', body).onclick = () => add('#secs', secBox());
  $('#addMs', body).onclick = () => add('#ms', msRow());
  $('#addOff', body).onclick = () => add('#offs', offBox());
  $('#cancelProf', body).onclick = closeModal;
  body.addEventListener('click', (e) => {
    if (e.target.matches('[data-rm]')) e.target.closest('.repeat-row').remove();
    if (e.target.matches('[data-rm-sec]')) e.target.closest('.edit-sec').remove();
  });
  const read = (el) => Object.fromEntries($$('[data-k]', el).map((i) => [i.dataset.k, i.value.trim()]));

  $('#profForm', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const profile = {
      name: f.get('name').trim(), tagline: f.get('tagline').trim(), website: f.get('website').trim(),
      intro: f.get('intro').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean),
      facts: $$('#facts .repeat-row', body).map(read).filter((x) => x.label || x.value),
      sections: $$('[data-sec]', body).map((el) => { const r = read(el); return { title: r.title, items: r.items.split('\n').map((s) => s.trim()).filter(Boolean) }; }).filter((s) => s.title),
      milestones: $$('#ms .repeat-row', body).map(read).filter((x) => x.year || x.text),
      offices: $$('[data-off]', body).map(read).filter((x) => x.name || x.address),
    };
    try {
      await api('/api/profile', { method: 'PUT', body: { profile } });
      state.profile = profile; closeModal(); renderProfile(); toast('Profile saved');
    } catch (err) { $('#profErr', body).textContent = err.message; }
  });
}

// ---------------- users (admin) ----------------
let users = [];
async function loadUsers() {
  try { users = (await api('/api/users')).users; } catch (err) { return toast(err.message, true); }
  $('#userTable').innerHTML = `<tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th><th></th></tr>` +
    users.map((u) => `<tr class="${u.active ? '' : 'off'}">
      <td><strong>${esc(u.name)}</strong>${u.id === state.user.id ? ' <span class="muted small">(you)</span>' : ''}</td>
      <td>${esc(u.email)}</td>
      <td><span class="role-pill ${u.role}">${ROLE_LABEL[u.role]}</span></td>
      <td>${u.active ? 'Active' : 'Disabled'}</td>
      <td>${u.last_login ? new Date(u.last_login).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '<span class="muted">Never</span>'}</td>
      <td><button class="btn sm" data-user="${u.id}">Edit</button></td></tr>`).join('');
}
$('#addUserBtn').addEventListener('click', () => userModal());
$('#userTable').addEventListener('click', (e) => { if (e.target.dataset.user) userModal(users.find((u) => u.id === Number(e.target.dataset.user))); });

function userModal(u) {
  const editing = !!u;
  const roleOpts = ['staff', 'management', 'admin'].map((r) => `<option value="${r}" ${u?.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('');
  const body = openModal(editing ? 'Edit user' : 'Add user', `
    <form id="userForm">
      <label>Name<input name="name" required value="${esc(u?.name)}"></label>
      <label>Email<input type="email" name="email" required value="${esc(u?.email)}" ${editing ? 'disabled' : ''}></label>
      <div class="grid2">
        <label>Role<select name="role">${roleOpts}</select></label>
        ${editing ? `<label>Status<select name="active"><option value="1" ${u.active ? 'selected' : ''}>Active</option><option value="0" ${!u.active ? 'selected' : ''}>Disabled</option></select></label>` : '<div></div>'}
      </div>
      <label>${editing ? 'Reset password <span class="muted">(leave blank to keep)</span>' : 'Password'}<input type="text" name="password" minlength="8" ${editing ? '' : 'required'} autocomplete="new-password" placeholder="At least 8 characters"></label>
      <p class="muted small">Share the password with the user directly; they can change it from the menu after signing in.</p>
      <div class="form-error" id="userErr"></div>
      <div class="modal-foot"><button type="button" class="btn" id="cancelUser">Cancel</button><button class="btn primary" type="submit">${editing ? 'Save' : 'Add user'}</button></div>
    </form>`);
  $('#cancelUser', body).onclick = closeModal;
  $('#userForm', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      if (editing) await api(`/api/users/${u.id}`, { method: 'PUT', body: { name: f.get('name'), role: f.get('role'), active: f.get('active') === '1', password: f.get('password') || undefined } });
      else await api('/api/users', { method: 'POST', body: { name: f.get('name'), email: f.get('email'), role: f.get('role'), password: f.get('password') } });
      closeModal(); loadUsers(); toast(editing ? 'User updated' : 'User added');
    } catch (err) { $('#userErr', body).textContent = err.message; }
  });
}

function passwordModal() {
  const body = openModal('Change password', `
    <form id="pwForm">
      <label>Current password<input type="password" name="current" required autocomplete="current-password"></label>
      <label>New password<input type="password" name="next" required minlength="8" autocomplete="new-password"></label>
      <div class="form-error" id="pwErr"></div>
      <div class="modal-foot"><button type="button" class="btn" id="cancelPw">Cancel</button><button class="btn primary" type="submit">Update</button></div>
    </form>`);
  $('#cancelPw', body).onclick = closeModal;
  $('#pwForm', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try { await api('/api/me/password', { method: 'POST', body: { current: f.get('current'), next: f.get('next') } }); closeModal(); toast('Password changed'); }
    catch (err) { $('#pwErr', body).textContent = err.message; }
  });
}

boot();
