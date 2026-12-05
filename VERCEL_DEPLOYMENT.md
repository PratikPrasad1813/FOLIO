# Deploying Folio on Vercel

Folio's website and API run as one Next.js app. On Vercel that is a single **service** called `app`, set up in [`vercel.json`](vercel.json). The Windows desktop app is built by GitHub Actions (see `.github/workflows/release.yml`), not by Vercel, so `src-tauri/` and `desktop/` are left out of the upload (`.vercelignore`).

> **Status.** This setup follows Vercel's "services" documentation and was checked against Folio's own build and tests. It could not be deployed from the environment it was written in, so the first deploy is the real test. If Vercel shows an error, the "If something goes wrong" section at the end explains the usual causes.

## 1. What `vercel.json` does

```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "services": {
    "app": { "root": ".", "framework": "nextjs" }
  },
  "rewrites": [
    { "source": "/(.*)", "destination": { "service": "app" } }
  ]
}
```

- `app` is the Next.js project in the repository root (pages and every `/api/...` route).
- Services are private by default. The rewrite is what makes `app` the public site at `/`.
- There are no bindings: `app` does not call any other service, and Folio's code never uses a hard-coded address for one. The AI features call your AI provider directly with your own key.

## 2. Deploy

1. In Vercel choose **Add New → Project** and import the GitHub repository `PratikPrasad1813/FOLIO`. Leave the framework and build settings as they are; `vercel.json` provides them.
2. **Database.** Folio needs PostgreSQL. The simplest way is the **Neon** integration in the Vercel Marketplace. It adds two variables:
   - `DATABASE_URL`: the pooled address, used for everyday requests.
   - `DATABASE_URL_UNPOOLED`: the direct address. Folio uses it only for the few jobs that hold a lock across several statements (creating or updating tables, and the reminder scheduler). A pooled address cannot do that reliably, which is why the second variable matters.

   If you bring your own PostgreSQL instead, set `DATABASE_URL` and, if your provider has a pooled and a direct address, `DATABASE_URL_UNPOOLED` too. Folio creates and updates its own tables the first time it runs; there is nothing to run by hand.
3. Add the environment variables below, then deploy.

## 3. Environment variables

Copy everything you already use on Render, and check these in particular. Never put real values in the repository.

| Variable | What it is for |
| --- | --- |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | PostgreSQL (see above). |
| `FOLIO_ENCRYPTION_KEY` | Locks each person's saved AI key and Google tokens. **Use the same value you use today**, or saved keys cannot be opened and people must save them again. Make one with `openssl rand -hex 32`. When you change it on purpose, put the old value in `FOLIO_ENCRYPTION_KEY_PREVIOUS` so saved keys are re-locked on first use. |
| `APP_URL`, `NEXT_PUBLIC_APP_URL` | Your public address, for example `https://folio.example.com`. Sign-in with Google or GitHub and the Google Calendar connection need the exact address. If you leave both empty, Folio uses the address Vercel gives the deployment, which is fine for a first test. |
| `FOLIO_CRON_SECRET` | A long random value that allows the reminder check (section 5). |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in and Google Calendar (see [GOOGLE_CALENDAR.md](GOOGLE_CALENDAR.md)). |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Sign-in with GitHub. |
| `SMTP_URL`, `SMTP_FROM`, `NEXT_PUBLIC_EMAIL_FEATURES_ENABLED` | Optional, only if you send email. |

Variables whose name starts with `NEXT_PUBLIC_` are baked in when the site is built, so after changing one you must **redeploy**.

### Sign-in addresses to update

When the site moves to a new address, add the new one in the provider's console (keep the old one until you have switched over):

- GitHub OAuth app, callback URL: `https://YOUR-HOST/api/auth/oauth/github/callback`
- Google OAuth client, authorised redirect URIs: `https://YOUR-HOST/api/auth/oauth/google/callback` and `https://YOUR-HOST/api/integrations/google/callback`

## 4. Folio AI on Vercel

- Each AI reply and each approved plan is one request. Folio sets `maxDuration` to 300 seconds for writing a reply and 120 seconds for running a plan, which fits Vercel's default limits (Fluid compute, on by default). A normal reply takes seconds; the limit only matters for very long plans.
- Folio AI runs on each person's own key. Nothing about it needs extra setup on Vercel beyond `FOLIO_ENCRYPTION_KEY`.
- Running a plan no longer calls the server's own web address, so it works the same on Vercel, Render or anywhere else.

## 5. Reminders

Reminders are created by the endpoint `/api/notifications/process`. Something has to call it regularly:

- **Free (Hobby) Vercel plans** only allow a cron job to run **once a day**, and a cron expression that runs more often makes the **deployment fail**. That is why `vercel.json` has no `crons` section.
- **Use the GitHub Actions workflow** in `.github/workflows/reminders.yml`. It calls Folio every 10 minutes and works with any host. In the GitHub repository open **Settings → Secrets and variables → Actions** and add:
  - Variable `FOLIO_APP_URL`: your site address, for example `https://folio.example.com`
  - Secret `FOLIO_CRON_SECRET`: the same value as on Vercel

  Until both exist the workflow does nothing and does not fail. GitHub may start a scheduled run a few minutes late, which is fine for reminders.
- **On a Pro plan** you can use Vercel Cron instead. Vercel sends a `GET` with `Authorization: Bearer <CRON_SECRET>`, and Folio accepts that: set the Vercel variable `CRON_SECRET` to the same value as `FOLIO_CRON_SECRET`. Check Vercel's current documentation for where a `crons` entry goes when `services` is used before adding one.

## 6. The desktop app

The Windows app talks to your deployed website, and the sign-in with Google or GitHub only works at an address that is registered with Google and GitHub (section 3). Since V1.12 the app is built to use `https://folio-management-studio.vercel.app`. An older address that Folio no longer runs on (the Render one) is ignored, so a desktop app that had saved it moves over by itself.

If your Vercel address is different (for example a custom domain), add a GitHub Actions **variable** `NEXT_PUBLIC_FOLIO_API_URL` (**Settings → Secrets and variables → Actions → Variables**) with that address, then publish a new release. For one computer you can also type the address under **Sync server** on the desktop sign-in screen, without a new release.

## 7. Check it works

1. Open `https://YOUR-HOST/api/health`. It should answer `{"ok":true}`.
2. Create an account or sign in, then make a project and a task.
3. Open **Folio AI**, save your key in AI Settings and press **Test connection**.
4. Ask Folio AI to plan something small and approve the plan. The new items should appear in your workspace.
5. Reminders: in GitHub open **Actions → Folio reminders → Run workflow**. A green run means the endpoint answered.

## If something goes wrong

- **"Module not found: Can't resolve '@/lib/desktop/…'".** The upload is missing site code. `.vercelignore` must only list top-level folders, each starting with `/` (`/src-tauri/`, `/desktop/`, `/.github/`). A line like `desktop/` also hides `src/lib/desktop`. Run `node scripts/check-vercelignore.mjs` to check.
- **The build fails on `vercel.json`.** Services is a beta feature on Vercel. Make sure it is available on your plan, and that the `services` key was not changed. As a fallback you can delete the `services` and `rewrites` keys: a plain Next.js project in the repository root deploys without them.
- **"Database is unavailable".** Check `DATABASE_URL` and that the database allows connections from Vercel.
- **Saved AI keys stop working after the move.** `FOLIO_ENCRYPTION_KEY` is different from the one that locked them. Put the old value back, or ask people to save their keys again.
- **Sign-in with Google or GitHub goes to the wrong address.** Set `APP_URL` and `NEXT_PUBLIC_APP_URL`, add the address to the provider (section 3) and redeploy.
- **The deployment fails with a cron error.** A `crons` entry in `vercel.json` runs more often than once a day on the Hobby plan. Remove it and use the GitHub workflow.
