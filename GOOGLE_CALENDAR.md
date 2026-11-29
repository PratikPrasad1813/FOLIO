# Google Calendar in Folio

This guide covers three things:

1. [“Google hasn’t verified this app”](#google-hasnt-verified-this-app): why Google shows it and exactly what to click.
2. [Connecting from the desktop app](#connecting-from-the-desktop-app).
3. [Setting it up on your own server](#setting-it-up-on-your-own-server).

Everything else in Folio works without Google Calendar, so you can skip the connection at no cost.

---

## “Google hasn’t verified this app”

### Why it appears

Before an app can ask to read people’s calendars, Google reviews it. The review is called **verification**. It looks at things such as the app’s privacy policy and how it handles calendar data.

Folio is an independent, free and open-source project, and it has **not completed that review yet**. Until an app is verified, Google puts a “not verified” screen in front of it for every account, whatever the app does. The warning is about the review status. It does not mean Google found a problem with Folio.

Folio’s code is public, so you do not have to take our word for it. The Google permissions Folio asks for are listed in [`src/lib/google.ts`](src/lib/google.ts).

This screen is shown by Google, so Folio cannot remove it. Only Google’s review changes it, and Google decides how long that takes.

### What Folio does about it

Folio never sends anyone to Google without explaining the warning first. When you press **Connect Google Calendar**, Folio opens a page that says:

- what Google will show and why,
- the exact buttons to press,
- what Folio can and cannot see,
- how to undo the connection.

Nothing is sent to Google until you press **Continue to Google** (web) or **Continue in my browser** (desktop).

### What to click

| Step | What you see | What to do |
| ---- | ------------ | ---------- |
| 1 | Folio’s explanation page | Read it, then press **Continue to Google** |
| 2 | Google asks which account | Choose the account whose calendar you want in Folio |
| 3 | “Google hasn’t verified this app” | Click the small **Advanced** link near the bottom. Do **not** press *Back to safety*; that cancels the connection |
| 4 | “Go to … (unsafe)” appears | Click it. Google adds “unsafe” to every app it has not reviewed |
| 5 | The permission list | Read it and press **Continue** (or **Allow**) |
| 6 | Back in Folio | Your events appear after a moment |

### What Folio asks for

| Permission | When | What it allows |
| ---------- | ---- | -------------- |
| `calendar.readonly` | Always, when you connect | See your calendars and their events. Nothing is changed |
| `calendar.events` | Only if you turn on event writing later; Google asks separately | Create and edit events from Folio |
| Anything else | Never | Folio does not ask for Gmail, Drive, contacts, or your password |

Google’s access key is stored encrypted (AES-256-GCM) on Folio’s server so your calendar can stay up to date.

### Changing your mind

- In Folio: **Settings → Integrations → Manage connection → Disconnect**.
- At Google: open [myaccount.google.com/permissions](https://myaccount.google.com/permissions), choose Folio, and remove access.

Nothing in your Google Calendar is deleted either way.

### “Access blocked” instead of the warning

If Google shows **“Access blocked: Folio has not completed the Google verification process”** or **Error 403: access_denied**, the Google Cloud project is in *Testing* mode and your Google account is not on its list of test users. That is a project setting, not something you did wrong.

- **Hosted Folio:** open an [issue on GitHub](https://github.com/PratikPrasad1813/FOLIO/issues) and ask to be added.
- **Your own server:** in Google Cloud, open **Google Auth platform → Audience → Test users** and add the account, or publish the consent screen.

---

## Connecting from the desktop app

The desktop app has no Google session of its own, and Google does not allow sign-in inside an embedded window. So the connection is finished in your normal web browser, and the app notices when it is done.

1. The app shows the same explanation page, then asks the server for a one-time link: `POST /api/integrations/google/connect-link` (Bearer sign-in).
2. The server returns `{ url }`. The link is signed, valid for **10 minutes**, and works **once**.
3. The app opens the link in your default browser. The browser goes through Google, including the warning above.
4. The browser shows a **Google Calendar is connected** page (`/google-connected`) and opens `folio://google` to bring the app forward. If the app does not come forward, open it from your taskbar.
5. The app checks the connection every 3 seconds for up to 10 minutes, and again when its window regains focus. When it sees *Connected*, it closes the explanation page and starts the first sync.

If something goes wrong, the browser page gives a plain-English reason (for example *This link has expired* or *This link was already used*) and the app’s waiting panel offers **Open a new link**.

Before V1.5, the desktop button opened an address that does not exist inside the app, which sent people to the overview page. That is fixed.

---

## Setting it up on your own server

1. Go to the [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. Enable the **Google Calendar API**.
3. Configure the OAuth consent screen: app name, support email, privacy policy and terms links, and the two scopes above.
4. Create an **OAuth 2.0 Client ID** (Web application) and add this **Authorized redirect URI**:

   ```
   https://YOUR-HOST/api/integrations/google/callback
   ```

5. Set these environment variables on the server only:

   | Variable | Purpose |
   | -------- | ------- |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The OAuth client from step 4 |
   | `FOLIO_ENCRYPTION_KEY` | Seals Google’s tokens and signs the one-time desktop link. Keep it stable |
   | `APP_URL`, `NEXT_PUBLIC_APP_URL` | Your public HTTPS address |
   | `GOOGLE_REDIRECT_URI` | Optional. Only if you must set the callback address by hand |

6. Until your project is verified, people will see the “not verified” screen described above. While it is in *Testing* mode, add every person who should connect as a test user.

### Why `APP_URL` matters

Folio builds the redirect and return links from, in order: `NEXT_PUBLIC_APP_URL` or `APP_URL`, the forwarded host, the `Host` header (ignoring `0.0.0.0`), and finally the request address. Hosts such as Render run Folio behind a proxy, where the server only sees an internal address like `0.0.0.0:10000`. Earlier versions could send people there after Google (“This site can’t be reached”). Setting `APP_URL` removes any doubt.

### Routes

| Route | What it does |
| ----- | ------------ |
| `GET /api/integrations/google/connect` | Web: without `ack=1` sends people to the explanation page; with it, redirects to Google. With `?handoff=<token>`, starts the desktop connection |
| `POST /api/integrations/google/connect-link` | Desktop (Bearer): returns a signed, single-use link |
| `GET /api/integrations/google/callback` | Finishes the connection and redirects to `/calendar?google=<outcome>` (web) or `/google-connected` (desktop link) |
| `GET /google-connected` | The page shown in the browser after a desktop connection. It shows fixed messages chosen by a short outcome code, never text taken from the address |
| `GET /api/integrations/google`, `/calendars`, `/events`, `/sync` | Status, calendar list, events, and sync. Also answer the desktop app (Bearer + CORS) |

The explanation page itself is `src/components/integrations/google-connect-notice.tsx`. It shows the address of the site it is running on, so a self-hosted copy explains itself correctly.
