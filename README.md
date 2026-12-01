# docs.bharatsteels.in: BSC Document Register (internal)

An internal document register for Bharat Steel (Chennai) Pvt. Ltd., covering insurance, vehicle papers, licences, certificates and agreements.
Each upload is **read automatically by AI**, which fills in the document type, vehicle/asset, reference number, issuer and **expiry date**. The **Deadlines** page then shows what has expired, what is due soon and what is coming up, e.g. *"Vehicle Insurance for TN 18 AB 1234 expires in 4 days"*.

Stack: Node/Express on Vercel, Neon Postgres, a private Vercel Blob store, and the Claude API (`claude-haiku-5-5`) for reading documents. Build stamp: `D02`.

## Who sees what
| Role | "All staff" docs + their deadlines | "Management only" docs + their deadlines | Upload / edit / delete | Users |
|---|---|---|---|---|
| Staff | ✓ | – | – | – |
| Management | ✓ | ✓ | – | – |
| Admin | ✓ | ✓ | ✓ | ✓ |

Everyone has to sign in. Files sit in a private Blob store and are only reachable through a 10-minute signed link issued after a login and role check. Every open and download is logged.

## Environment variables (Vercel → Settings → Environment Variables)
| Key | Value |
|---|---|
| `DATABASE_URL` | Neon connection string |
| `JWT_SECRET` | Long random text |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First admin, created on first boot |
| `ANTHROPIC_API_KEY` | From console.anthropic.com → API Keys. Without it, uploads still work but details must be typed in by hand. |
| `BLOB_READ_WRITE_TOKEN` | Added automatically when you connect the private Blob store |
| `ANTHROPIC_MODEL` (optional) | Defaults to `claude-haiku-5-5` |
| `MAX_UPLOAD_MB` (optional) | Default 100 |

After adding or changing any of these, redeploy (Deployments → ⋯ → Redeploy). `/api/health` should return `{"ok":true,"build":"D02"}`.

## Using it
- **Upload**: + Upload document → choose the file. It uploads, then AI reads it (10–30 s) and fills in the form. Check the details, then click **Save document**.
- **Remind me**: how many days before expiry the document moves into "Due soon" (7 to 90 days, default 30).
- **Other dates**: extra deadlines found in the same file (e.g. a PUC date on an insurance copy) are tracked too.
- **Renewal**: on the Deadlines page, click **Upload renewal** and choose the new copy. It replaces the old file and the new expiry date is read automatically.
- **Archive**: Edit → tick Archived to keep an old copy without alerts.
- **Re-read with AI**: in Edit, if the details look wrong.
- Scanned PDFs and phone photos (JPG/PNG) can be read. Files over 25 MB are saved but not read automatically.

## Local run
```
npm install
cp .env.example .env   # fill in values
node server.js         # http://localhost:3000
```
