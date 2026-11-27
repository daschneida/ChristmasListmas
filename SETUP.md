# One-time setup

Everything here is done once. Afterwards, pushing to `main` redeploys the site.

## 1. Supabase project

1. Sign in at https://supabase.com/dashboard and click **New project**.
2. Any name is fine (something boring like `household`). Pick the region closest
   to you and set a strong database password (you will not need it day to day).
3. Wait for the project to finish provisioning (about a minute).

## 2. Database schema and security

1. Open **SQL Editor** in the left sidebar and click **New query**.
2. Open `supabase/schema.sql` from this repo, paste the whole file in.
3. Near the top, replace the two placeholder emails in the `household_members`
   insert with the two real sign-in emails.
4. Click **Run**. It should finish with "Success. No rows returned".

What this does: creates the `gifts` table, a private `household_members` table,
and row-level security policies so that only a signed-in user whose email is in
`household_members` can read or change anything. The anon key alone can do nothing.

## 3. The two accounts

1. Go to **Authentication → Users → Add user → Create new user**.
2. Enter the first email and a password, tick **Auto Confirm User**, click Create.
3. Repeat for the second email.
4. Go to **Authentication → Sign In / Providers → Email** (older dashboards:
   **Authentication → Providers → Email**) and turn **Allow new users to sign up**
   off. Save.

Even if sign-ups were left on, the database policies would still block any other
account, but turning them off keeps the auth list clean.

## 4. Connection values

1. Go to **Project Settings → API** (older dashboards) or **Project Settings → Data API**.
2. Copy the **Project URL** (looks like `https://abcdefghij.supabase.co`).
3. Copy the **anon public** key under **Project API keys** (older dashboards) or
   the **publishable** key under **API Keys**. Either one is the public key that is
   safe in a browser because row-level security is on. Never use the
   `service_role` / secret key anywhere.

## 5. Repository variables

The deploy workflow writes these into `env.js` at build time, so the key is never
committed. In the GitHub repo: **Settings → Secrets and variables → Actions →
Variables tab → New repository variable**:

| Name | Value |
|---|---|
| `SUPABASE_URL` | the Project URL |
| `SUPABASE_ANON_KEY` | the anon / publishable key |

Or from a terminal with the GitHub CLI signed in:

```bash
gh variable set SUPABASE_URL --body "https://YOUR-REF.supabase.co"
```

```bash
gh variable set SUPABASE_ANON_KEY --body "YOUR-ANON-KEY"
```

## 6. GitHub Pages

**Settings → Pages → Build and deployment → Source: GitHub Actions.** Then either
push a commit or open the **Actions** tab, choose **Deploy to GitHub Pages**, and
click **Run workflow**. The site URL appears on the workflow run and under
Settings → Pages.

## 7. Names in the app

Edit `config.js`: the second buyer name and the two grandparent source names are
placeholders. Commit and push; the site redeploys.

## Notes

- Supabase free-tier projects pause after about a week with no activity. If the
  site says it cannot load, open the Supabase dashboard and click **Restore**.
  Nothing is lost.
- Add the site to a phone home screen (Share → Add to Home Screen on iPhone). It
  shows as "Listmas".
- The page has a `noindex` tag and shows only a sign-in form until logged in.
