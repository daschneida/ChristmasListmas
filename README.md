# ChristmasListmas

A small, private, phone-first tracker. Static front end on GitHub Pages, data and
login in Supabase. Nothing is shown until an allowed account signs in, and the
database enforces that with row-level security, so the public repo holds code only.

## Layout

| File | Purpose |
|---|---|
| `index.html`, `styles.css`, `app.js` | The app. No build step, plain ES modules. |
| `config.js` | Names and options (children, sources, buyers). Safe to commit. |
| `env.js` | Supabase URL and anon key. **Git-ignored**; generated at deploy time from repository variables. Copy `env.example.js` for local use. |
| `supabase/schema.sql` | Tables, trigger, and row-level security policies. Run once in the Supabase SQL editor. |
| `supabase/functions/fetch-product/` | Edge function that reads a product name and price from a pasted store link. Deployed by `.github/workflows/deploy-function.yml` (see SETUP.md step 8). |
| `manifest.webmanifest`, `sw.js`, `icons/` | Home-screen install: app name, icon, standalone mode, and a network-first service worker so it opens instantly. |
| `.github/workflows/deploy.yml` | Builds `dist/` and deploys it to GitHub Pages on every push to `main`. |
| `dev/mock-client.js` | In-memory stand-in for Supabase for local UI testing (set `MOCK: true` in `env.js`). Never deployed. |

## Setup

See [SETUP.md](SETUP.md) for the one-time steps: Supabase project, SQL, the two
accounts, repository variables, and enabling Pages.

## Local development

```bash
cp env.example.js env.js   # fill in, or set MOCK: true to use sample data
python3 -m http.server 8765
```

Then open http://localhost:8765/.

## How the balance works

- Only gifts from **Us** and **Santa** count toward the balance.
- Grandparent gifts are tracked and shown per child but never counted.
- Gifts for **Family** are listed separately and left out.
- Bottom tabs: Overview, Add gift, Gifts (tap a row to edit, tap the status pill to advance it), Wrap (wrapping night checklist), Report (one column per child, Print / PDF, Share list).
- Share a gift as a text from its edit sheet; share a whole child's list from the Report.
- Open the app with `?add=<link>` (or share to it on Android) and the add sheet opens pre-filled (SETUP.md step 9).
- Paste a store link into **Store or link** and the name and price fill in (needs the edge function from SETUP.md step 8).
- The balance is feedback only: it shows how far each child is behind the child with
  the most, in dollars and gift count. There are no limits or warnings.
