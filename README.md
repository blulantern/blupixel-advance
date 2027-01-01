What started as an obsession with sneaking in Pokémon sessions wherever I could has grown into a web-based Game Boy emulator. Load your own ROMs, play in the browser on any device, and pick up right where you left off from anywhere.

This project focuses on Game Boy emulation, but it is also the foundation for **blupixel-max**, which extends the same idea across handhelds and consoles all the way up to the Dreamcast.

# BluPixel Advance

A personal Game Boy Advance / Game Boy / Game Boy Color emulator that runs in the browser
(mGBA core, compiled to WebAssembly), with your games, save files and save states kept in
private cloud storage behind a password.

This folder is ready to deploy to Vercel. It has no build step.

```
public/     the app (static files: HTML, JS modules, the mGBA core)
api/        server functions: sign-in, the library records, file storage
scripts/    a small local dev server
```

## Deploy to Vercel

1. **Create the project.** Either push this folder to a *private* Git repository and import it
   at vercel.com/new, or from this folder run `npx vercel` and follow the prompts.
   Framework preset: **Other**. No build command. Output directory: `public` (already set in `vercel.json`).

2. **Add storage.** In the project: **Storage → Create Storage → Blob → Continue**, set access to
   **Private**, and tick **"Add a read-write token env var to this connection"**. The upload
   route needs that token (`BLOB_READ_WRITE_TOKEN`) to let your browser send large ROM files
   straight to storage.

3. **Set your password.** **Settings → Environment Variables**: add `APP_PASSWORD` (use a long
   one) for Production, and Preview if you use it. Optionally add `SESSION_SECRET` (any random
   string).

4. **Redeploy** so the new variables take effect (`npx vercel --prod`, or Redeploy in the dashboard).

5. **Bring your games over.** In the claude.ai version of the app, press **Export library**; it
   downloads `blupixel-library.zip` (ROMs, save files, save states, cheats and names). Open your
   Vercel site, sign in, press **Import library** and choose that zip. Importing twice is safe:
   anything already there is skipped.

If the page says the deployment is not finished being set up, it lists which variable is missing.

## Run it on your own computer

```
npm install
APP_PASSWORD="something long" npm run dev
```

Open http://localhost:3000. Data is kept in `./.data`; no Vercel account is needed.

## How it is protected

- The password is checked **on the server** (`api/login.js`) against `APP_PASSWORD`. Signing in
  sets a signed, HttpOnly cookie that lasts 30 days. **Lock** in the app signs you out.
- Every data route checks that cookie. The Blob store is private, so files cannot be fetched by URL.
- ROMs are never part of the deployed site: they exist only in the private store. Keep
  `blupixel-library.zip` out of the repository (`.gitignore` already excludes it and ROM files).
- To change the password, change `APP_PASSWORD` and redeploy. That also signs every browser out.

## Things to know

- **One library.** This is a single-user setup: one password, one library. If the same library
  is open on two devices at once, the last change written wins. Per-user accounts would replace
  `api/_auth.js` and give each user their own prefix in `api/_storage.js`.
- **Storage use.** ROMs are stored gzip-compressed. Check your Vercel plan's Blob allowance
  against the size of your library.
- **Only the games you own.** Don't share the site password or the library zip.
- `public/blob-client.js` is Vercel's browser upload client, pre-bundled from `@vercel/blob`.
  Rebuild it after upgrading that package with `npm run build:blob-client`.

## Credits

Emulation by [mGBA](https://mgba.io) (MPL-2.0), WebAssembly build from `@thenick775/mgba-wasm`
1.1.1. See `public/vendor/NOTICE.txt`.
