// Local dev: node server.js  (needs DATABASE_URL in env or .env)
try { require('fs').readFileSync('.env', 'utf8').split(/\r?\n/).forEach((l) => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, ''); }); } catch {}
const app = require('./src/app');
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`docs portal on http://localhost:${port}`));
