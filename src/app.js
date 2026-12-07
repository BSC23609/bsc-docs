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

const BUILD = 'D19';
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
const digits = (v) => String(v || '').replace(/\D/g, '');
const normPhone = (v) => { const d = digits(v); return d.length >= 10 ? d.slice(-10) : null; }; // stored as last 10 digits
// Common temporary password for new users and resets (can be changed with DEFAULT_PASSWORD in Vercel).
// Users must replace it with their own password at first sign-in.
const DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD || 'Bsc@123';
const genPassword = () => DEFAULT_PASSWORD;
const USER_COLS = 'id, name, email, emp_code, phone, designation, department, role, active, must_change, created_at, last_login';
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'file';

// embed=true: opened inside the group hub's tab (cross-site iframe), so the cookie must be SameSite=None
function setSession(res, user, embed = false) {
  const token = jwt.sign({ uid: user.id }, JWT_SECRET, { expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: embed ? 'none' : 'lax', secure: IS_PROD || embed, maxAge: 7 * 24 * 3600 * 1000, path: '/',
  });
}

async function loadUser(req) {
  const token = req.cookies[COOKIE];
  if (!token) return null;
  try {
    const { uid } = jwt.verify(token, JWT_SECRET);
    const { rows } = await q('SELECT id, name, email, emp_code, role, active, must_change FROM users WHERE id=$1', [uid]);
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

// Who may see a document. 'restricted' = only the listed people — not even admins outside the list.
function visAllows(visibility, allowed, user) {
  if (visibility === 'restricted') return (allowed || []).map(Number).includes(Number(user.id));
  if (visibility === 'management') return canSeeManagement(user);
  return true;
}
// A document is visible only if its own setting AND its folder's setting both allow it
function canSeeDoc(d, user) {
  return visAllows(d.visibility, d.allowed_users, user) && (!d.folder_id || visAllows(d.f_visibility, d.f_allowed, user));
}
// Same rules in SQL ($1 = can see management docs, $2 = user id)
const FOLDER_VISIBLE = (a) => `(${a}.visibility='all' OR (${a}.visibility='management' AND $1) OR (${a}.visibility='restricted' AND $2 = ANY(${a}.allowed_users)))`;
const VISIBLE_SQL = `(${FOLDER_VISIBLE('d')} AND (d.folder_id IS NULL OR EXISTS (SELECT 1 FROM folders vf WHERE vf.id=d.folder_id AND ${FOLDER_VISIBLE('vf')})))`;

async function visibleDoc(id, user) {
  const { rows } = await q(`SELECT d.*, f.visibility AS f_visibility, f.allowed_users AS f_allowed
    FROM documents d LEFT JOIN folders f ON f.id=d.folder_id WHERE d.id=$1`, [id]);
  const d = rows[0];
  if (!d || !canSeeDoc(d, user)) return null; // 404, don't reveal it exists
  return d;
}
async function visibleFolder(id, user) {
  if (!id) return null;
  const { rows } = await q('SELECT * FROM folders WHERE id=$1', [Number(id)]);
  return rows[0] && visAllows(rows[0].visibility, rows[0].allowed_users, user) ? rows[0] : null;
}
// folder_id from a request body: undefined = not sent, null = no folder, number = must be a folder the user can see
async function readFolderId(body, user) {
  if (!body || !('folder_id' in body)) return undefined;
  if (body.folder_id === null || body.folder_id === '' ) return null;
  const f = await visibleFolder(body.folder_id, user);
  if (!f) throw Object.assign(new Error('Folder not found'), { status: 400 });
  return f.id;
}

// ---------- auth ----------
app.post('/api/auth/login', wrap(async (req, res) => {
  await ensureDb();
  // One box accepts email, employee code (e.g. BSC/119) or mobile number
  const id = clean(req.body.login || req.body.email, 200).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!id) return res.status(401).json({ error: 'Enter your email, employee code or mobile number' });
  const { rows } = await q(
    `SELECT * FROM users WHERE lower(email)=$1 OR lower(emp_code)=$1 OR ($2::text IS NOT NULL AND phone=$2) ORDER BY active DESC LIMIT 1`,
    [id, normPhone(id)]);
  const u = rows[0];
  if (!u || !u.active || !(await bcrypt.compare(password, u.password_hash))) {
    return res.status(401).json({ error: 'Wrong login or password' });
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
  if (nextPw === DEFAULT_PASSWORD) return res.status(400).json({ error: 'Choose your own password, not the common temporary one' });
  const { rows } = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(String(current || ''), rows[0].password_hash))) return res.status(400).json({ error: 'Current password is wrong' });
  await q('UPDATE users SET password_hash=$1, must_change=FALSE WHERE id=$2', [await bcrypt.hash(nextPw, 10), req.user.id]);
  res.json({ ok: true });
}));

// ---------- documents ----------
const DOC_COLS = `d.id, d.title, d.description, d.category, d.visibility, d.file_name, d.content_type,
  d.size_bytes, d.doc_date, d.expiry_date, d.featured, d.created_at, d.updated_at, u.name AS uploaded_by_name,
  d.doc_type, d.subject, d.reference_no, d.issuer, d.issue_date, d.deadline_label, d.other_deadlines, d.summary,
  d.remind_days, d.archived, d.ai_status, d.ai_error, d.allowed_users, d.folder_id,
  (SELECT string_agg(x.name, ', ' ORDER BY x.name) FROM users x WHERE x.id = ANY(d.allowed_users)) AS allowed_names`;

app.get('/api/docs', requireUser, wrap(async (req, res) => {
  const { rows } = await q(
    `SELECT ${DOC_COLS} FROM documents d LEFT JOIN users u ON u.id=d.uploaded_by
     WHERE ${VISIBLE_SQL}
     ORDER BY d.archived, d.category, d.expiry_date NULLS LAST, d.id DESC`,
    [canSeeManagement(req.user), req.user.id]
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
  const visibility = ['management', 'restricted'].includes(body.visibility) ? body.visibility : 'all';
  const allowed = visibility === 'restricted' && Array.isArray(body.allowed_users)
    ? [...new Set(body.allowed_users.map(Number).filter(Number.isInteger))].slice(0, 200) : [];
  if (visibility === 'restricted' && !allowed.length) throw Object.assign(new Error('Pick at least one person who can see this document'), { status: 400 });
  return {
    title, category, visibility,
    allowed_users: allowed,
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
const META_FIELDS = ['title', 'description', 'category', 'visibility', 'allowed_users', 'doc_date', 'expiry_date', 'featured', 'doc_type', 'subject',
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
  const d = await visibleDoc(id, req.user);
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
  const folderId = (await readFolderId(req.body, req.user)) ?? null;
  const cols = [...META_FIELDS, 'file_name', 'blob_pathname', 'blob_url', 'content_type', 'size_bytes', 'uploaded_by', 'folder_id'];
  const vals = [...META_FIELDS.map((k) => m[k]), fileName, blob.pathname, blob.url, blob.contentType, blob.size, req.user.id, folderId];
  const { rows } = await q(
    `INSERT INTO documents(${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, vals);
  res.json({ ok: true, id: rows[0].id });
}));

app.put('/api/docs/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const d = await visibleDoc(id, req.user);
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
  const folderId = await readFolderId(req.body, req.user);
  if (folderId !== undefined) sets.folder_id = folderId;
  const keys = Object.keys(sets);
  await q(`UPDATE documents SET ${keys.map((k, i) => `${k}=$${i + 1}`).join(', ')}, updated_at=now() WHERE id=$${keys.length + 1}`,
    [...keys.map((k) => sets[k]), id]);
  if (oldToDelete) await withTimeout(del(oldToDelete), 8000, 'Storage').catch((e) => console.warn('[blob] old file delete failed', e.message));
  res.json({ ok: true });
}));

// ---------- folders ----------
function readFolderBody(body) {
  const name = clean(body.name, 80);
  if (!name) throw Object.assign(new Error('Folder name is required'), { status: 400 });
  const visibility = ['all', 'management', 'restricted'].includes(body.visibility) ? body.visibility : 'all';
  const allowed = visibility === 'restricted' && Array.isArray(body.allowed_users)
    ? [...new Set(body.allowed_users.map(Number).filter(Number.isInteger))].slice(0, 200) : [];
  if (visibility === 'restricted' && !allowed.length) throw Object.assign(new Error('Pick at least one person'), { status: 400 });
  return { name, visibility, allowed };
}
app.get('/api/folders', requireUser, wrap(async (req, res) => {
  const p = [canSeeManagement(req.user), req.user.id];
  const { rows } = await q(`SELECT f.id, f.name, f.visibility, f.allowed_users,
      (SELECT string_agg(x.name, ', ' ORDER BY x.name) FROM users x WHERE x.id = ANY(f.allowed_users)) AS allowed_names,
      (SELECT COUNT(*)::int FROM documents d WHERE d.folder_id=f.id AND ${VISIBLE_SQL}) AS doc_count
    FROM folders f WHERE ${FOLDER_VISIBLE('f')} ORDER BY lower(f.name)`, p);
  res.json({ folders: rows });
}));
app.post('/api/folders', requireUser, requireAdmin, wrap(async (req, res) => {
  const v = readFolderBody(req.body || {});
  try {
    const { rows } = await q(`INSERT INTO folders(name, visibility, allowed_users, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [v.name, v.visibility, v.allowed, req.user.id]);
    res.json({ ok: true, id: rows[0].id });
  } catch (e) { if (e.code === '23505') return res.status(400).json({ error: 'A folder with this name already exists' }); throw e; }
}));
app.put('/api/folders/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const f = await visibleFolder(req.params.id, req.user);
  if (!f) return res.status(404).json({ error: 'Folder not found' });
  const v = readFolderBody(req.body || {});
  try {
    await q('UPDATE folders SET name=$1, visibility=$2, allowed_users=$3 WHERE id=$4', [v.name, v.visibility, v.allowed, f.id]);
  } catch (e) { if (e.code === '23505') return res.status(400).json({ error: 'A folder with this name already exists' }); throw e; }
  res.json({ ok: true });
}));
// Deleting a folder keeps its documents (they move out of the folder, keeping their own visibility)
app.delete('/api/folders/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const f = await visibleFolder(req.params.id, req.user);
  if (!f) return res.status(404).json({ error: 'Folder not found' });
  await q('DELETE FROM folders WHERE id=$1', [f.id]);
  res.json({ ok: true });
}));
app.post('/api/docs/move', requireUser, requireAdmin, wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 1000) : [];
  if (!ids.length) return res.status(400).json({ error: 'No documents selected' });
  const folderId = (await readFolderId(req.body, req.user)) ?? null;
  const { rowCount } = await q(`UPDATE documents d SET folder_id=$4, updated_at=now() WHERE d.id = ANY($3::int[]) AND ${VISIBLE_SQL}`,
    [canSeeManagement(req.user), req.user.id, ids, folderId]);
  res.json({ ok: true, moved: rowCount });
}));

// Change who can see many documents at once (Select → 🔒 Change who can see)
app.post('/api/docs/set-visibility', requireUser, requireAdmin, wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 1000) : [];
  if (!ids.length) return res.status(400).json({ error: 'No documents selected' });
  const visibility = ['all', 'management', 'restricted'].includes(req.body.visibility) ? req.body.visibility : null;
  if (!visibility) return res.status(400).json({ error: 'Choose who can see the documents' });
  const allowed = visibility === 'restricted' && Array.isArray(req.body.allowed_users)
    ? [...new Set(req.body.allowed_users.map(Number).filter(Number.isInteger))].slice(0, 200) : [];
  if (visibility === 'restricted' && !allowed.length) return res.status(400).json({ error: 'Pick at least one person' });
  const { rowCount } = await q(
    `UPDATE documents d SET visibility=$4, allowed_users=$5, updated_at=now() WHERE d.id = ANY($3::int[]) AND ${VISIBLE_SQL}`,
    [canSeeManagement(req.user), req.user.id, ids, visibility, allowed]);
  res.json({ ok: true, updated: rowCount });
}));

// Delete many at once (Select all → Delete selected)
app.post('/api/docs/delete-many', requireUser, requireAdmin, wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 1000) : [];
  if (!ids.length) return res.status(400).json({ error: 'No documents selected' });
  const { rows } = await q(`DELETE FROM documents d WHERE d.id = ANY($3::int[]) AND ${VISIBLE_SQL} RETURNING d.blob_url`,
    [canSeeManagement(req.user), req.user.id, ids]);
  const urls = rows.map((r) => r.blob_url);
  const batches = [];
  for (let i = 0; i < urls.length; i += 100) batches.push(urls.slice(i, i + 100)); // remove the files from storage in parallel batches
  await Promise.all(batches.map((b) => withTimeout(del(b), 10000, 'Storage').catch((e) => console.warn('[blob] bulk delete failed', e.message))));
  res.json({ ok: true, deleted: rows.length });
}));

app.delete('/api/docs/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const { rows } = await q(`DELETE FROM documents d WHERE d.id=$3 AND ${VISIBLE_SQL} RETURNING d.blob_url`,
    [canSeeManagement(req.user), req.user.id, Number(req.params.id)]);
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
  if (!(await visibleDoc(Number(req.params.id), req.user))) return res.status(404).json({ error: 'Document not found' });
  const { rows } = await q(
    `SELECT a.action, a.at, u.name, u.email FROM access_log a LEFT JOIN users u ON u.id=a.user_id
     WHERE a.document_id=$1 ORDER BY a.at DESC LIMIT 100`, [Number(req.params.id)]);
  res.json({ activity: rows });
}));

// ---------- users (admin) ----------
app.get('/api/users', requireUser, requireAdmin, wrap(async (req, res) => {
  const { rows } = await q(`SELECT ${USER_COLS} FROM users ORDER BY active DESC, role, name`);
  res.json({ users: rows });
}));

function readUser(body, existing) {
  const v = {
    name: clean(body.name, 120) || existing?.name || '',
    email: body.email !== undefined ? (clean(body.email, 200).toLowerCase() || null) : existing?.email ?? null,
    emp_code: body.emp_code !== undefined ? (clean(body.emp_code, 40).toUpperCase() || null) : existing?.emp_code ?? null,
    phone: body.phone !== undefined ? normPhone(body.phone) : existing?.phone ?? null,
    designation: body.designation !== undefined ? (clean(body.designation, 120) || null) : existing?.designation ?? null,
    department: body.department !== undefined ? (clean(body.department, 120) || null) : existing?.department ?? null,
    role: ROLES.includes(body.role) ? body.role : existing?.role || 'staff',
  };
  if (!v.name) throw Object.assign(new Error('Name is required'), { status: 400 });
  if (v.email && !/^\S+@\S+\.\S+$/.test(v.email)) throw Object.assign(new Error('Email looks wrong'), { status: 400 });
  if (body.phone && !v.phone) throw Object.assign(new Error('Mobile number needs at least 10 digits'), { status: 400 });
  if (!v.email && !v.emp_code && !v.phone) throw Object.assign(new Error('Give at least one of: employee code, mobile number or email (used to sign in)'), { status: 400 });
  return v;
}
const dupMsg = (e) => {
  const m = String(e.constraint || e.detail || '');
  return /emp_code/.test(m) ? 'This employee code is already used by another user'
    : /phone/.test(m) ? 'This mobile number is already used by another user'
    : 'This email is already used by another user';
};

app.post('/api/users', requireUser, requireAdmin, wrap(async (req, res) => {
  const v = readUser(req.body || {});
  const password = typeof req.body.password === 'string' && req.body.password ? req.body.password : genPassword();
  if (password !== DEFAULT_PASSWORD && password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  try {
    await q(`INSERT INTO users(name,email,emp_code,phone,designation,department,role,password_hash,must_change)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)`,
      [v.name, v.email, v.emp_code, v.phone, v.designation, v.department, v.role, await bcrypt.hash(password, 10)]);
  } catch (e) { if (e.code === '23505') return res.status(400).json({ error: dupMsg(e) }); throw e; }
  res.json({ ok: true, password });
}));

// Paste many users at once. Each gets a generated password, shown once to the admin.
app.post('/api/users/bulk', requireUser, requireAdmin, wrap(async (req, res) => {
  const list = Array.isArray(req.body && req.body.users) ? req.body.users.slice(0, 500) : [];
  if (!list.length) return res.status(400).json({ error: 'No users to add' });
  const results = [];
  for (const row of list) {
    try {
      const v = readUser(row);
      const password = genPassword();
      await q(`INSERT INTO users(name,email,emp_code,phone,designation,department,role,password_hash,must_change)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE)`,
        [v.name, v.email, v.emp_code, v.phone, v.designation, v.department, v.role, await bcrypt.hash(password, 10)]);
      results.push({ ok: true, name: v.name, emp_code: v.emp_code, phone: v.phone, role: v.role, password });
    } catch (e) {
      results.push({ ok: false, name: row.name || '?', emp_code: row.emp_code || '', error: e.code === '23505' ? dupMsg(e) : e.message });
    }
  }
  res.json({ results });
}));

app.put('/api/users/:id', requireUser, requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { rows } = await q('SELECT * FROM users WHERE id=$1', [id]);
  const u = rows[0];
  if (!u) return res.status(404).json({ error: 'User not found' });
  const v = readUser(req.body || {}, u);
  const active = typeof req.body.active === 'boolean' ? req.body.active : u.active;
  if (u.role === 'admin' && (v.role !== 'admin' || !active)) {
    const c = await q(`SELECT COUNT(*)::int AS n FROM users WHERE role='admin' AND active AND id<>$1`, [id]);
    if (c.rows[0].n === 0) return res.status(400).json({ error: 'At least one active admin is required' });
  }
  try {
    await q(`UPDATE users SET name=$1, email=$2, emp_code=$3, phone=$4, designation=$5, department=$6, role=$7, active=$8 WHERE id=$9`,
      [v.name, v.email, v.emp_code, v.phone, v.designation, v.department, v.role, active, id]);
  } catch (e) { if (e.code === '23505') return res.status(400).json({ error: dupMsg(e) }); throw e; }
  let password;
  if (req.body.reset_password) password = genPassword();
  else if (req.body.password) password = String(req.body.password);
  if (password) {
    if (password !== DEFAULT_PASSWORD && password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    await q('UPDATE users SET password_hash=$1, must_change=TRUE WHERE id=$2', [await bcrypt.hash(password, 10), id]);
  }
  res.json({ ok: true, password });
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
  const { rows } = await q(`SELECT d.id, d.title, d.blob_pathname, d.content_type, d.ai_status, d.ai_error FROM documents d
    WHERE ${VISIBLE_SQL} ORDER BY d.id DESC LIMIT 1`, [canSeeManagement(req.user), req.user.id]);
  if (rows[0]) {
    c.last_document = `#${rows[0].id} ${rows[0].title} (ai_status: ${rows[0].ai_status || '-'}${rows[0].ai_error ? ', error: ' + rows[0].ai_error : ''})`;
    try {
      const r = await withTimeout(get(rows[0].blob_pathname, { access: 'private' }), 15000, 'Storage');
      c.file_read = r && r.statusCode === 200 ? `OK (${r.blob.contentType || 'file'}${r.blob.size ? ', ' + Math.round(r.blob.size / 1024) + ' KB' : ''})` : 'FAILED: not found in storage';
    } catch (e) { c.file_read = 'FAILED: ' + e.message; }
  }
  res.json(out);
}));

// ---------- Group single sign-on (app.thebharatsteelgroup.com) ----------
// The hub signs the person in once, then sends them to /api/sso?token=… with a one-minute HS256 token
// signed with GROUP_SSO_SECRET (shared only by the hub and this app). We find the person by the ID the
// hub sends (employee code or email), then email, then mobile; first-time visitors get a Staff account.
const GROUP_HUB_URL = (process.env.GROUP_HUB_URL || 'https://app.thebharatsteelgroup.com').replace(/\/+$/, '');
function ssoFail(res, msg, status = 401) {
  const e = String(msg).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  res.status(status).set('Cache-Control', 'no-store').type('html').send(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
<body style="font-family:Inter,system-ui,sans-serif;max-width:460px;margin:15vh auto;padding:0 16px;color:#1A1D21">
<h2 style="font-family:Oswald,sans-serif;color:#0B2540">Could not sign you in</h2><p style="color:#4a525c">${e}</p>
<p><a href="/" style="color:#0069AA">Sign in with your employee code and password</a> · <a href="${GROUP_HUB_URL}" style="color:#0069AA">Back to the group portal</a></p>`);
}
app.get('/api/sso', wrap(async (req, res) => {
  const secret = process.env.GROUP_SSO_SECRET || '';
  if (!secret) return ssoFail(res, 'Group sign-in is not set up on this app yet (GROUP_SSO_SECRET is missing).', 503);
  let c;
  try {
    c = jwt.verify(String(req.query.token || ''), secret, {
      algorithms: ['HS256'], issuer: 'bsg-hub', audience: process.env.GROUP_SSO_APP_KEY || 'docs', clockTolerance: 10,
    });
  } catch (e) {
    return ssoFail(res, e.name === 'TokenExpiredError'
      ? 'That sign-in link expired. Open the Document Register again from the group portal.'
      : 'Group sign-in could not be verified.');
  }
  await ensureDb();
  const sub = String(c.sub || c.emp_no || '').trim();
  const email = String(c.email || '').trim().toLowerCase() || (sub.includes('@') ? sub.toLowerCase() : '');
  const code = sub && !sub.includes('@') ? sub : '';
  const find = async (sql, v) => (v ? (await q(`SELECT * FROM users WHERE ${sql} ORDER BY active DESC LIMIT 1`, [v])).rows[0] : null);
  let u = (await find('lower(emp_code)=lower($1)', code)) || (await find('lower(email)=$1', email))
    || (await find('phone=$1', normPhone(c.phone || '')));
  if (u && !u.active) return ssoFail(res, 'Your Document Register account is disabled. Ask the administrator to enable it.', 403);
  if (!u) {
    // First visit from the hub: create a Staff account (sees "All staff" documents only). An admin can raise the role later.
    const name = clean(c.name, 120) || email || code || 'Group user';
    try {
      const r = await q(`INSERT INTO users(name, email, emp_code, role, password_hash, must_change)
        VALUES ($1,$2,$3,'staff',$4,FALSE) RETURNING *`,
        [name, email || null, code || null, await bcrypt.hash(require('crypto').randomBytes(24).toString('base64url'), 10)]);
      u = r.rows[0];
    } catch (e) {
      if (e.code === '23505') return ssoFail(res, 'An account with your email or employee code already exists but could not be matched. Ask the administrator to check it.', 409);
      throw e;
    }
  }
  // The hub already makes people choose their own password, so this app doesn't ask again
  await q('UPDATE users SET last_login=now(), must_change=FALSE WHERE id=$1', [u.id]);
  setSession(res, u, req.query.embed === '1');
  const next = String(req.query.next || '');
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.redirect(303, next.startsWith('/') && !next.startsWith('//') ? next : '/');
}));
app.get('/api/group-hub', (req, res) => res.json({ url: GROUP_HUB_URL + '/launch/' + (process.env.GROUP_SSO_APP_KEY || 'docs'), enabled: !!process.env.GROUP_SSO_SECRET }));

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
