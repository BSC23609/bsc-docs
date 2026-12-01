// Neon Postgres pool + self-bootstrapping schema (no separate migration step needed)
const { Pool, types } = require('pg');
types.setTypeParser(1082, (v) => v); // DATE columns stay 'YYYY-MM-DD' (no timezone shift)
const bcrypt = require('bcryptjs');
const { DEFAULT_PROFILE } = require('./profile-default');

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
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS access_log (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  document_id INTEGER REFERENCES documents(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS access_log_doc_idx ON access_log(document_id);
`;

let ready = null;
function ensureDb() {
  if (!ready) {
    ready = (async () => {
      await q(SCHEMA);
      await q(
        `INSERT INTO settings(key, value) VALUES ('profile', $1) ON CONFLICT (key) DO NOTHING`,
        [JSON.stringify(DEFAULT_PROFILE)]
      );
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
