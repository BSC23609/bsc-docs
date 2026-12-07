// Neon Postgres pool + self-bootstrapping schema (no separate migration step needed)
const { Pool, types } = require('pg');
types.setTypeParser(1082, (v) => v); // DATE columns stay 'YYYY-MM-DD' (no timezone shift)
const bcrypt = require('bcryptjs');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) console.warn('[db] DATABASE_URL is not set');

const pool = new Pool({
  connectionString,
  ssl: /localhost|127\.0\.0\.1/.test(connectionString || '') ? false : { rejectUnauthorized: false },
  max: 3,
});

const q = (text, params) => pool.query(text, params);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin','management','staff')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login    TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS documents (
  id            SERIAL PRIMARY KEY,
  title         TEXT NOT NULL,
  description   TEXT,
  category      TEXT NOT NULL,
  visibility    TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','management')),
  file_name     TEXT NOT NULL,
  blob_pathname TEXT NOT NULL,
  blob_url      TEXT NOT NULL,
  content_type  TEXT,
  size_bytes    BIGINT,
  doc_date      DATE,
  expiry_date   DATE,
  featured      BOOLEAN NOT NULL DEFAULT FALSE,
  uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS documents_category_idx ON documents(category);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS doc_type        TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS subject         TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS reference_no    TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS issuer          TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS issue_date      DATE;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS deadline_label  TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS other_deadlines JSONB NOT NULL DEFAULT '[]';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary         TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS remind_days     INTEGER NOT NULL DEFAULT 30;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS archived        BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ai_status       TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ai_error        TEXT;
CREATE INDEX IF NOT EXISTS documents_expiry_idx ON documents(expiry_date);
-- "Only selected people": visibility='restricted' + the user ids allowed to see it (no role overrides this)
ALTER TABLE documents ADD COLUMN IF NOT EXISTS allowed_users   INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_visibility_check;
ALTER TABLE documents ADD CONSTRAINT documents_visibility_check CHECK (visibility IN ('all','management','restricted'));
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS emp_code     TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone        TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS designation  TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS department   TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change  BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS users_emp_code_uq ON users (lower(emp_code)) WHERE emp_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_uq ON users (right(phone, 10)) WHERE phone IS NOT NULL;
CREATE TABLE IF NOT EXISTS access_log (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS access_log_doc_idx ON access_log(document_id);
-- Folders: a folder's visibility applies to everything inside it (on top of each document's own setting)
CREATE TABLE IF NOT EXISTS folders (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  visibility    TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','management','restricted')),
  allowed_users INTEGER[] NOT NULL DEFAULT '{}',
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS folders_name_uq ON folders (lower(name));
ALTER TABLE documents ADD COLUMN IF NOT EXISTS folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS app_flags (key TEXT PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now());
`;

let ready = null;
function ensureDb() {
  if (!ready) {
    ready = (async () => {
      await q(SCHEMA);
      // One-time setup (Dec 2026): "Management Documents" folder, Management only, holding every Management-only document
      const flag = await q(`INSERT INTO app_flags(key) VALUES ('mgmt_folder_seed') ON CONFLICT DO NOTHING RETURNING key`);
      if (flag.rows.length) {
        const f = await q(`INSERT INTO folders(name, visibility) VALUES ('Management Documents', 'management')
                           ON CONFLICT (lower(name)) DO UPDATE SET visibility='management' RETURNING id`);
        const moved = await q(`UPDATE documents SET folder_id=$1 WHERE visibility='management' AND folder_id IS NULL`, [f.rows[0].id]);
        console.log('[db] Management Documents folder ready, moved', moved.rowCount, 'documents');
      }
      const { rows } = await q('SELECT COUNT(*)::int AS n FROM users');
      if (rows[0].n === 0) {
        const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
        const pass = process.env.ADMIN_PASSWORD || '';
        if (email && pass) {
          await q(
            `INSERT INTO users(name, email, password_hash, role) VALUES ($1,$2,$3,'admin')`,
            [process.env.ADMIN_NAME || 'Administrator', email, await bcrypt.hash(pass, 10)]
          );
          console.log('[db] seeded admin', email);
        } else {
          console.warn('[db] no users and ADMIN_EMAIL/ADMIN_PASSWORD not set — nobody can log in');
        }
      }
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

module.exports = { pool, q, ensureDb };
