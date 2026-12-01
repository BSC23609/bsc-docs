# docs.bharatsteels.in: BSC Documents

Company profile and document library for Bharat Steel (Chennai) Pvt. Ltd.
Stack: Node/Express on Vercel, Neon Postgres, and a **private** Vercel Blob store for files. Build stamp: `D01` (in `src/app.js`, plus `?v=` in `public/index.html`).

## Who sees what

| Role | Company profile | "All staff" docs | "Management only" docs | Upload / edit / delete | Users |
|---|---|---|---|---|---|
| Staff | ✓ | ✓ | – | – | – |
| Management | ✓ | ✓ | ✓ | – | – |
| Admin | ✓ (can edit) | ✓ | ✓ | ✓ | ✓ |

Everyone has to sign in. Files sit in a **private** Blob store. The app checks the user's role and then redirects to a signed link that is valid for 10 minutes, so a copied link expires quickly. Staff get a 404 for management documents, so they can't tell that those documents exist. Every open and download is logged; admins can see this under **Activity** on each document.

## First deploy

1. **GitHub**: create the repo `BSC23609/bsc-docs` and push this folder to it.
2. **Neon**: create a database `bscdocs` (ap-southeast-1) and copy its connection string.
3. **Vercel → Add New Project**: import `bsc-docs`, Framework preset **Other**, and leave the build settings at their defaults.
4. **Vercel → Storage → Create → Blob**: set **Access: Private** (this matters) and connect it to the project. Vercel adds `BLOB_READ_WRITE_TOKEN` automatically.
5. **Vercel → Settings → Environment Variables**:
   - `DATABASE_URL`: the Neon connection string
   - `JWT_SECRET`: a long random string
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`: the first admin, created on first boot only
   - `MAX_UPLOAD_MB` (optional, default 100)
6. Redeploy. Open `/api/health`: it should return `{"ok":true,"build":"D01"}`. The tables and the default company profile are created automatically.
7. **Domain**: Vercel → Settings → Domains → add `docs.bharatsteels.in`, then at the DNS provider add `CNAME docs → cname.vercel-dns.com`.
8. Sign in as the admin, change your password (top-right menu), add users under **Admin**, and upload the company profile PDF under the **Company Profile** category. The newest one appears as the "View company profile PDF" button.

## Using it
- **Upload**: Documents → + Upload document. Accepts PDF, JPG and PNG up to 100 MB. Files go straight from the browser to Blob, so Vercel's 4.5 MB limit doesn't apply.
- **Management only**: choose it under "Who can see it" when uploading or editing.
- **Key document**: tick this to pin the document on the Company Profile page.
- **Valid till**: for certificates. The card shows "Expires in N days" within 30 days of the date, and "Expired" after it.
- **Replace a file**: Edit → drop the new file. The old file is deleted from storage.
- **Edit the profile text**: Company Profile → Edit profile (admins only).

## Local run
```
npm install
cp .env.example .env   # fill in values
node server.js         # http://localhost:3000
```
`public/js/blob-client.js` is a bundled copy of `@vercel/blob/client`. To rebuild it after upgrading the package, run `npm run build:blob`.
