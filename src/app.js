// docs.bharatsteels.in — BSC internal document register with AI deadline tracking
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { head, del, get, issueSignedToken, presignUrl } = require('@vercel/blob');
const { handleUpload } = require('@vercel/blob/client');
const { q, ensureDb } = require('./db');
const { CATEGORIES, guessCategory } = require('./categories');
const { readDocument } = require('./ai');

const BUILD = 'D09';
const COOKIE = 'bscdocs';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-change-me';
const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 100);
const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const ROLES = ['admin', 'management', 'staff'];

if (IS_PROD && JWT_SECRET === 'dev-only-change-me') console.warn('[auth] JWT_SECRET not set!');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// ---------- helpers ----------
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const dateOrNull = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const canSeeManagement = (u) => u.role === 'admin' || u.role === 'management';
// Hard timeout around Blob calls so a storage hiccup never hangs a request
const withTimeout = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`${what} timed out, please retry`), { status: 504 })), ms)),
]);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'file';

function setSession(res, user) {
  const token = jwt.sign({ uid: user.id }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: IS_PROD, maxAge: 7 * 24 * 3600 * 1000, path: '/',
  });
}

async function loadUser(req) {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  try {
    const { uid } = jwt.verify(token, JWT_SECRET);
    const { rows } = await q('SELECT id, name, email, role, active FROM users WHERE id=$1', [uid]);
    return rows[0] && rows[0].active ? rows[0] : null;
  } catch { return null; }
}

const requireUser = wrap(async (req, res, next) => {
  await ensureDb();
  const u = await loadUser(req);
  if (!u) return res.status(401).json({ error: 'Please sign in' });
  req.user = u;
  next();
});
const requireAdmin = (req, res, next) =>
  req.user && req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' });

async function visibleDoc(id, user) {
  const { rows } = await q('SELECT * FROM documents WHERE id=$1', [id]);
  const d = rows[0];
  if (!d) return null;
  if (d.visibility === 'management' && !canSeeManagement(user)) return null; // 404, don't reveal it exists
  return d;
}

// ---------- auth ----------
app.post('/api/auth/login', wrap(async (req, res) => {
  await ensureDb();
  const email = clean(req.body.email, 200).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const { rows } = await q('SELECT * FROM users WHERE email=$1', [email]);
  const u = rows[0];
  if (!u || !u.active || !(await bcrypt.compare(password, u.password_hash))) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  await q('UPDATE users SET last_login=now() WHERE id=$1', [u.id]);
  setSession(res, u);
  res.json({ ok: true });
}));

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => res.json({ user: req.user, build: BUILD, categories: CATEGORIES, aiEnabled: !!process.env.ANTHROPIC_API_KEY }));

app.post('/api/me/password', requireUser, wrap(async (req, res) => {
  const { current, next: nextPw } = req.body || {};
  if (typeof nextPw !== 'string' || nextPw.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  const { rows } = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(String(current || ''), rows[0].password_hash))) return res.status(400).json({ error: 'Current password is wrong' });
  await q('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(nextPw, 10), req.user.id]);
  res.json({ ok: true });
}));

// ---------- documents ----------
const DOC_COLS = `d.id, d.title, d.description, d.category, d.visibility, d.file_name, d.content_type,
  d.size_bytes, d.doc_date, d.expiry_date, d.featured, d.created_at, d.updated_at, u.name AS uploaded_by_name,
  d.doc_type, d.subject, d.reference_no, d.issuer, d.issue_date, d.deadline_label, d.other_deadlines, d.summary,
  d.remind_days, d.archived, d.ai_status, d.ai_error`;

app.get('/api/docs', requireUser, wrap(async (req, res) => {
  const mgmt = canSeeManagement(req.user);
  const { rows } = await q(
    `SELECT ${DOC_COLS} FROM documents d LEFT JOIN users u ON u.id=d.uploaded_by
     WHERE ($1 OR d.visibility='all')
     ORDER BY d.archived, d.category, d.expiry_date NULLS LAST, d.id DESC`,
    [mgmt]
  );
  res.json({ docs: rows });
}));

// Step 1 of upload: browser asks for a client token, then sends the file straight to Vercel Blob
// (bypasses the 4.5 MB function body limit).
app.post('/api/upload', requireUser, requireAdmin, wrap(async (req, res) => {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(500).json({ error: 'BLOB_READ_WRITE_TOKEN is not set in Vercel. Connect the Blob store to this project (Storage → your store → Connect Project) and redeploy.' });
  }
  const result = await handleUpload({
    body: req.body,
    request: req,
    onBeforeGenerateToken: async (pathname) => {
      if (!pathname.startsWith('docs/')) throw Object.assign(new Error('Invalid upload path'), { status: 400 });
      return {
        allowedContentTypes: ALLOWED_TYPES,
        maximumSizeInBytes: MAX_UPLOAD_MB * 1024 * 1024,
        addRandomSuffix: true,
      };
    },
  });
  res.json(result);
}));

async function verifyBlob(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('docs/')) throw Object.assign(new Error('Invalid file reference'), { status: 400 });
  try { return await withTimeout(head(pathname), 10000, 'Storage'); }
  catch { throw Object.assign(new Error('Uploaded file not found in storage'), { status: 400 }); }
}

function readMeta(body) {
  const title = clean(body.title, 200);
  if (!title) throw Object.assign(new Error('Title is required'), { status: 400 });
  // No category chosen ("Auto-detect") → work it out from the document details / file name
  const category = CATEGORIES.includes(body.category) ? body.category
    : guessCategory(body.doc_type, title, body.file_name, body.summary);
  const others = Array.isArray(body.other_deadlines) ? body.other_deadlines
    .map((d) => ({ label: clean(d && d.label, 60), date: dateOrNull(d && d.date) }))
    .filter((d) => d.label && d.date).slice(0, 5) : [];
  const remind = Number.parseInt(body.remind_days, 10);
  return {
    title, category,
    visibility: body.visibility === 'management' ? 'management' : 'all',
    description: clean(body.description, 2000) || null,
    doc_date: dateOrNull(body.doc_date),
    expiry_date: dateOrNull(body.expiry_date),
    featured: !!body.featured,
    doc_type: clean(body.doc_type, 80) || null,
    subject: clean(body.subject, 120) || null,
    reference_no: clean(body.reference_no, 120) || null,
    issuer: clean(body.issuer, 160) || null,
    issue_date: dateOrNull(body.issue_date),
    deadline_label: clean(body.deadline_label, 60) || null,
    other_deadlines: JSON.stringify(others),
    summary: clean(body.summary, 400) || null,
    remind_days: Number.isFinite(remind) && remind >= 1 && remind <= 365 ? remind : 30,
    archived: !!body.archived,
    ai_status: ['done', 'failed', 'skipped', 'manual'].includes(body.ai_status) ? body.ai_status : null,
    ai_error: clean(body.ai_error, 300) || null,
  };
}
const META_FIELDS = ['title', 'description', 'category', 'visibility', 'doc_date', 'expiry_date', 'featured', 'doc_type', 'subject',
  'reference_no', 'issuer', 'issue_date', 'deadline_label', 'other_deadlines', 'summary', 'remind_days', 'archived', 'ai_status', 'ai_error'];

// AI read: download the private file and let Claude extract type, numbers and deadline dates
async function aiRead(pathname, contentType) {
  const r = await withTimeout(get(pathname, { access: 'private' }), 15000, 'Storage');
  if (!r || r.statusCode !== 200) throw new Error('Could not fetch the file from storage');
  const buf = Buffer.from(await new Response(r.stream).arrayBuffer());
  return readDocument(buf, contentType || r.blob.contentType);
}

app.post('/api/analyze', requireUser, requireAdmin, wrap(async (req, res) => {
  const blob = await verifyBlob(req.body && req.body.pathname);
  try { res.json({ ok: true, extracted: await aiRead(blob.pathname, blob.contentType) }); }
  catch (e) { console.warn('[ai]', e.message); res.json({ ok: false, error: e.message }); }
}));

// Re-read a saved document. With { save: true } the extracted details are written straight to the record.
app.post('/api/docs/:id/reread', requireUser, requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await q('SELECT * FROM documents WHERE id=$1', [id]);
  const d = rows[0];
  if (!d) return res.status(404).json({ error: 'Document not found' });
  let x;
  try { x = await aiRead(d.blob_pathname, d.content_type); }
  catch (e) {
    console.warn('[ai]', e.message);
    if (req.body && req.body.save) await q(`UPDATE documents SET ai_status='failed', ai_error=$1, updated_at=now() WHERE id=$2`, [e.message.slice(0, 300), id]);
    return res.json({ ok: false, error: e.message });
  }
  if (req.body && req.body.save) {
    await q(`UPDATE documents SET doc_type=$1, subject=$2, reference_no=$3, issuer=$4, issue_date=$5, expiry_date=$6,
      deadline_label=$7, other_deadlines=$8, summary=$9, category=$10, ai_status='done', ai_error=NULL, updated_at=now() WHERE id=$11`,
      [x.doc_type, x.subject, x.reference_no, x.issuer, x.issue_date, x.expiry_date, x.deadline_label,
       JSON.stringify(x.other_deadlines || []), x.summary, x.category, id]);
  }
  res.json({ ok: true, extracted: x });
}));

// Step 2 of upload: save metadata once the blob exists
app.post('/api/docs', requireUser, requireAdmin, wrap(async (req, res) => {
  const m = readMeta(req.body || {});
  const blob = await verifyBlob(req.body.pathname);
  const fileName = clean(req.body.file_name, 255) || blob.pathname.split('/').pop();
  const cols = [...META_FIELDS, 'file_name', 'blob_pathname', 'blob_url', 'content_type', 'size_bytes', 'uploaded_by'];
  const vals = [...META_FIELDS.map((k) => m[k]), fileName, blob.pathname, blob.url, blob.contentType, blob.size, req.user.id];
  const { rows } = await q(
    `INSERT INTO documents(${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, vals);
  res.json({ ok: true, id: rows[0].id });
}));

app.put('/api/docs/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await q('SELECT * FROM documents WHERE id=$1', [id]);
  const d = rows[0];
  if (!d) return res.status(404).json({ error: 'Document not found' });
  const m = readMeta(req.body || {});
  let file = { file_name: d.file_name, blob_pathname: d.blob_pathname, blob_url: d.blob_url, content_type: d.content_type, size_bytes: d.size_bytes };
  let oldToDelete = null;
  if (req.body.pathname && req.body.pathname !== d.blob_pathname) { // file replaced
    const blob = await verifyBlob(req.body.pathname);
    file = { file_name: clean(req.body.file_name, 255) || blob.pathname.split('/').pop(), blob_pathname: blob.pathname, blob_url: blob.url, content_type: blob.contentType, size_bytes: blob.size };
    oldToDelete = d.blob_url;
  }
  const sets = { ...Object.fromEntries(META_FIELDS.map((k) => [k, m[k]])), ...file };
  const keys = Object.keys(sets);
  await q(`UPDATE documents SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(', ')}, updated_at=now() WHERE id=$${keys.length + 1}`,
    [...keys.map((k) => sets[k]), id]);
  if (oldToDelete) await withTimeout(del(oldToDelete), 8000, 'Storage').catch((e) => console.warn('[blob] old file delete failed', e.message));
  res.json({ ok: true });
}));

// Delete many at once (Select all → Delete selected)
app.post('/api/docs/delete-many', requireUser, requireAdmin, wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 1000) : [];
  if (!ids.length) return res.status(400).json({ error: 'No documents selected' });
  const { rows } = await q('DELETE FROM documents WHERE id = ANY($1::int[]) RETURNING blob_url', [ids]);
  const urls = rows.map((r) => r.blob_url);
  const batches = [];
  for (let i = 0; i < urls.length; i += 100) batches.push(urls.slice(i, i + 100)); // remove the files from storage in parallel batches
  await Promise.all(batches.map((b) => withTimeout(del(b), 10000, 'Storage').catch((e) => console.warn('[blob] bulk delete failed', e.message))));
  res.json({ ok: true, deleted: rows.length });
}));

app.delete('/api/docs/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const { rows } = await q('DELETE FROM documents WHERE id=$1 RETURNING blob_url', [Number(req.params.id)]);
  if (!rows[0]) return res.status(404).json({ error: 'Document not found' });
  await withTimeout(del(rows[0].blob_url), 8000, 'Storage').catch((e) => console.warn('[blob] delete failed', e.message));
  res.json({ ok: true });
}));

// Open / download: check login + visibility, then redirect to a 10-minute signed link.
// The private blob URL itself never reaches the browser.
app.get('/api/docs/:id/file', requireUser, wrap(async (req, res) => {
  const d = await visibleDoc(Number(req.params.id), req.user);
  if (!d) return res.status(404).send('Document not found');
  const download = req.query.dl === '1';
  await q('INSERT INTO access_log(user_id, document_id, action) VALUES ($1,$2,$3)', [req.user.id, d.id, download ? 'download' : 'view']);
  res.set('Cache-Control', 'no-store');
  try {
    const validUntil = Date.now() + 10 * 60 * 1000;
    const token = await withTimeout(issueSignedToken({ pathname: d.blob_pathname, operations: ['get'], validUntil }), 8000, 'Storage');
    const { presignedUrl } = await presignUrl(token, { operation: 'get', pathname: d.blob_pathname, access: 'private', validUntil });
    const url = new URL(presignedUrl);
    if (download) url.searchParams.set('download', '1');
    return res.redirect(302, url.toString());
  } catch (e) {
    // Fallback: stream through the function (fine for files up to ~4 MB)
    console.warn('[blob] presign failed, streaming instead:', e.message);
    const r = await withTimeout(get(d.blob_pathname, { access: 'private' }), 12000, 'Storage').catch(() => null);
    if (!r || r.statusCode !== 200) return res.status(502).send('Could not reach file storage. Please try again in a minute.');
    res.set('Content-Type', r.blob.contentType || 'application/pdf');
    res.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${d.file_name.replace(/"/g, '')}"`);
    const { Readable } = require('stream');
    Readable.fromWeb(r.stream).pipe(res);
  }
}));

app.get('/api/docs/:id/activity', requireUser, requireAdmin, wrap(async (req, res) => {
  const { rows } = await q(
    `SELECT a.action, a.at, u.name, u.email FROM access_log a LEFT JOIN users u ON u.id=a.user_id
     WHERE a.document_id=$1 ORDER BY a.at DESC LIMIT 100`, [Number(req.params.id)]);
  res.json({ activity: rows });
}));

// ---------- users (admin) ----------
app.get('/api/users', requireUser, requireAdmin, wrap(async (req, res) => {
  const { rows } = await q('SELECT id, name, email, role, active, created_at, last_login FROM users ORDER BY active DESC, role, name');
  res.json({ users: rows });
}));

app.post('/api/users', requireUser, requireAdmin, wrap(async (req, res) => {
  const name = clean(req.body.name, 120);
  const email = clean(req.body.email, 200).toLowerCase();
  const role = ROLES.includes(req.body.role) ? req.body.role : 'staff';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Name and a valid email are required' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  try {
    await q('INSERT INTO users(name,email,password_hash,role) VALUES ($1,$2,$3,$4)', [name, email, await bcrypt.hash(password, 10), role]);
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'A user with this email already exists' });
    throw e;
  }
  res.json({ ok: true });
}));

app.put('/api/users/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await q('SELECT * FROM users WHERE id=$1', [id]);
  const u = rows[0];
  if (!u) return res.status(404).json({ error: 'User not found' });
  const name = clean(req.body.name, 120) || u.name;
  const role = ROLES.includes(req.body.role) ? req.body.role : u.role;
  const active = typeof req.body.active === 'boolean' ? req.body.active : u.active;
  if (u.role === 'admin' && (role !== 'admin' || !active)) {
    const c = await q(`SELECT COUNT(*)::int AS n FROM users WHERE role='admin' AND active AND id<>$1`, [id]);
    if (c.rows[0].n === 0) return res.status(400).json({ error: 'At least one active admin is required' });
  }
  await q('UPDATE users SET name=$1, role=$2, active=$3 WHERE id=$4', [name, role, active, id]);
  if (req.body.password) {
    if (String(req.body.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    await q('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(String(req.body.password), 10), id]);
  }
  res.json({ ok: true });
}));

// ---------- health + static ----------
app.get('/api/health', wrap(async (req, res) => {
  await ensureDb();
  res.json({
    ok: true, build: BUILD,
    blob_token: !!process.env.BLOB_READ_WRITE_TOKEN,
    ai_key: !!process.env.ANTHROPIC_API_KEY,
    jwt_secret: !!process.env.JWT_SECRET,
  });
}));

// Admin self-test: open /api/diag in the browser while signed in as admin
app.get('/api/diag', requireUser, requireAdmin, wrap(async (req, res) => {
  const out = { build: BUILD, checks: {} };
  const c = out.checks;
  c.anthropic_key = process.env.ANTHROPIC_API_KEY ? 'set (' + process.env.ANTHROPIC_API_KEY.slice(0, 10) + '…)' : 'MISSING: add ANTHROPIC_API_KEY in Vercel and redeploy';
  c.ai_model = require('./ai').MODEL;
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: c.ai_model, max_tokens: 10, messages: [{ role: 'user', content: 'Reply OK' }] }),
        signal: AbortSignal.timeout(20000),
      });
      const j = await r.json().catch(() => ({}));
      c.ai_call = r.ok ? 'OK' : `FAILED (${r.status}): ${j?.error?.message || 'unknown'}`;
    } catch (e) { c.ai_call = 'FAILED: ' + e.message; }
  }
  c.blob_token = process.env.BLOB_READ_WRITE_TOKEN ? 'set' : 'MISSING';
  const { rows } = await q('SELECT id, title, blob_pathname, content_type, ai_status, ai_error FROM documents ORDER BY id DESC LIMIT 1');
  if (rows[0]) {
    c.last_document = `#${rows[0].id} ${rows[0].title} (ai_status: ${rows[0].ai_status || '-'}${rows[0].ai_error ? ', error: ' + rows[0].ai_error : ''})`;
    try {
      const r = await withTimeout(get(rows[0].blob_pathname, { access: 'private' }), 15000, 'Storage');
      c.file_read = r && r.statusCode === 200 ? `OK (${r.blob.contentType || 'file'}${r.blob.size ? ', ' + Math.round(r.blob.size / 1024) + ' KB' : ''})` : 'FAILED: not found in storage';
    } catch (e) { c.file_read = 'FAILED: ' + e.message; }
  }
  res.json(out);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

const PUBLIC = path.join(__dirname, '..', 'public');
app.use(express.static(PUBLIC, { extensions: ['html'] }));
app.get('/{*splat}', (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error: ' + err.message : err.message });
});

module.exports = app;
