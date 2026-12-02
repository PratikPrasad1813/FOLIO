# Changelog

Folio versions follow `V<major>.<minor>`: every release bumps the minor number (V1.1 → V1.2 → V1.3 …) and a major release moves to the next whole number (V2).
The version lives in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `package.json` and `src/lib/desktop-downloads.ts` (installer file names).

## V1.11 — 2026-12-02

### Added
- **Folio AI can ask structured multiple-choice questions for missing context.** It can present up to four contextual questions with selectable answers and an optional custom answer, then continue with the person's actual choices.
- Conversation titles now summarize the first request instead of showing raw or overly generic text. Test prompts become names such as "Test preparation plan", while app prompts become plans named after the app.
- Reloading Folio AI now opens a fresh chat while preserving the database-backed conversation history in the sidebar.

### Changed
- Action previews and partial-output cards now wrap long values, scroll when needed and keep status badges from forcing the card wider than the chat.
- Small-screen clarification answers and action cards use compact, wrapping layouts.

### Fixed
- Reload no longer silently resumes the previous active chat by accident; the saved conversations remain available and every reload begins in a new chat.
- The partial-output UI no longer shows raw action JSON or lets long plan values escape the card.
- The AI prompt requires honest, verified claims: action success is reported only after Folio confirms the workspace operation.

## V1.10 — 2026-12-02

### Added
- **Folio AI now turns a goal with listed topics into a practical workspace plan.** It reads the real project and task context, recognizes the subject and deadline, chooses a clear project name, creates prioritized topic tasks, and sets urgent preparation work for the test or exam date.
- **Folio AI can now plan and edit complete projects.** App, website, product and software prompts can create a project, milestones, dated tasks, priorities and smaller subtasks. Plans can include research, requirements, design, implementation, testing, documentation and launch work.
- **Milestone and subtask actions are available to Folio AI.** It can create, update and delete milestones and subtasks, link tasks to milestones, and keep all actions inside the normal Folio confirmation and workspace validation flow.
- The AI workspace context now includes project details, task details, milestones and subtasks so it can avoid duplicates and reference the user's real work when planning changes.
- A focused math-test intent test verifies that a prompt about a test, arithmetic progression, geometric progression, propositions, surface area and linear equations creates a named project and concrete dated tasks.
- An app-building intent test verifies that a simple prompt creates a named project, milestones and dated, prioritized tasks.

### Changed
- The AI system prompt now explicitly instructs Folio AI to inspect existing workspace context, avoid duplicate projects or tasks, identify difficult or high-impact work, use relative dates from the current date, and ask for clarification only when essential.
- Large plans now use milestones and subtasks for structure; tasks receive deadlines and priorities based on urgency and impact.
- The fallback action parser now derives a test-preparation project instead of using unrelated generic project steps, with topic-based titles and priorities rather than hard-coded industry milestones.
- AI action execution now resolves the deployed public Folio API origin instead of relying on the request origin, so project and task creation also works reliably in the desktop app and production hosting environments.

### Security
- Scanner-triggering fake provider and encryption-key values in unit tests were replaced with unmistakably synthetic test-only strings. Production validation and encryption behavior are unchanged.

## V1.9 — 2026-12-02

### Fixed
- **Folio AI now answers in the real app (web on Render and the Windows desktop app).** In the production build, the browser code that reads the AI's reply was left out of the bundle, because two files imported each other and the build tool dropped one. The reply arrived in under a second and then the chat crashed, stayed on "Running", and after a minute the server wrote "Folio lost contact" or "Worker stopped before completion". It did not happen in development mode, which is why earlier checks missed it. The two files no longer depend on each other.
- **The chat can no longer be left stuck by a bug in reading a reply.** If turning a request into a Folio action ever fails, the reply is still saved and shown.
- The plan card now lists the tasks by name instead of showing raw code, creating several tasks no longer asks you to tick a "destructive or bulk change" box, and the "Review only" button that did nothing was removed.

### Added
- **A build safety check** (`scripts/check-client-bundle.mjs`, run at the end of `npm run build`). It opens the finished browser bundle and stops the build with a plain message if any code Folio AI needs is missing. A broken build can no longer reach Render or the installer.
- Unit tests for reading AI replies (`intent-pipeline.test.ts`), added to the GitHub release check.

## V1.8 — 2026-12-02

### Security
- **Your AI key is now encrypted and kept on the server, not in your browser.** The key is sealed with AES-256-GCM (its own encryption key per saved key, derived from the server's `FOLIO_ENCRYPTION_KEY` with a fresh random salt and IV) and is bound to your account and provider, so a copied value will not open for anyone else. After you save it, Folio shows only its last four characters (`••••••••ab12`); the browser and the desktop app never hold the key again, and chat requests no longer carry it.
- **Old keys are moved automatically.** The first time Folio AI opens after the update, a key still stored in the browser (V1.6 and earlier) is uploaded to the encrypted store and wiped from the browser.
- **Rotating the server secret is safe.** Put the old secret in `FOLIO_ENCRYPTION_KEY_PREVIOUS`: saved keys keep working and are sealed again with the new one. If the old secret is simply dropped, people are asked to paste their key again.
- A server without an encryption secret refuses to save AI keys and says so in AI Settings instead of storing them weakly. Keys are deleted with the account. Privacy page updated.
- Keys are checked before they are saved (spaces, odd characters, a key that belongs to another provider) with a plain-English message.

### Fixed
- **"Worker stopped before completion" can no longer happen to a reply that is still streaming.** The server now knows which replies it is writing and the task checker never closes those, whatever happens to the browser's or the database's check-ins. A task is closed only when its reply is really over and nothing has checked in for 60 seconds, with a plain message ("Folio lost contact with this request… Press Retry").
- **Provider errors are specific for all four providers.** Anthropic, OpenAI, OpenRouter and Google now explain, in plain English, a key that was not accepted, no credit left, a used-up quota, a missing model, a provider outage, a dropped connection or a region block, instead of one generic line. Problems in the middle of a reply read the same way.
- **GPT-5 and o-series models could write no reply** for the same reason Gemini could: they think first and the thinking counts toward the length limit. They now get the same lighter thinking level and room as Gemini, with a retry if the model refuses the option. OpenRouter now uses `max_tokens`, the name OpenRouter documents.
- The default Anthropic models were retired versions; the list now offers Claude Sonnet 5.5 (default), Haiku 5.5 and Opus 5.5.

### Added
- **Test connection** in AI Settings: sends one tiny message and tells you whether the key, the model and the provider work, how fast, or exactly what is wrong.
- **Refresh list** in AI Settings: loads the models your key can really use from the provider. The Model box accepts any model name the provider offers.
- Saved keys show as "saved & encrypted" with Replace key and Remove key. A tick marks each provider that has a key.
- One log line per reply on the server (`reply started`, `reply finished` with the time to the first word, or `reply failed` with the reason). Keys never appear in logs.
- Docs: new "How your API key is protected" section; "When a reply is slow or fails" now covers every provider and Test connection.
- Tests: encryption vault (tampering, other account, rotation), key rules, provider error messages, limits for every provider. All are in the release pipeline.

### Changed
- `GET/PUT/DELETE /api/ai/keys`, `POST /api/ai/keys/test` and `POST /api/ai/keys/models` are new. Folio apps older than V1.8 still send the key in headers and keep working until they update; the server then stores nothing for them.
- Database: new table `folio_ai_keys` (migration `0014_folio_ai_keys`, applied automatically on start).

## V1.6 — 2026-11-29

### Fixed
- **"Worker stopped before completion" on every prompt (web and desktop).** Folio AI marked a reply as stopped when the browser's own check-ins did not reach the server for 60 seconds, even while your AI provider was still working. The server now keeps the task alive itself while it waits on the provider, so a late or blocked check-in can no longer fail a working reply. The message now appears only when both sides have really gone quiet (for example the tab was closed).
- **A provider that never answers left "Running" on screen forever.** After two minutes of silence the request now ends with "Your AI provider is taking too long to answer. Try again, or pick a faster model in AI Settings." and a Retry button.
- **Provider problems showed as "network error".** The server closed the stream in a way that threw away the message it had just sent (a rejected key, a rate limit, an empty reply). The message now reaches the screen.
- **The screen said "Running" next to an "Interrupted" message.** When the server has already closed a task, the browser now notices at its next check-in, stops waiting and shows the same state (with Retry), instead of an endless "Running" and a Stop button that did nothing.
- **Retry task was always refused** with "This task has already started an AI request". A retry now starts a fresh request.
- **Google Gemini 3 and 4 could write no reply.** These models think first and Google counts the thinking toward the length limit, so a 1,024-token limit could be used up before the first word. For Google, Folio now asks for a lighter thinking level and a 4,096-token limit, and asks again without the thinking option if a model refuses it. Other providers are unchanged.
- **The "Start a new conversation?" and "Delete this conversation?" boxes had their buttons touching the edge.** The buttons now line up with the text, and the duplicated sentence is gone.

### Changed
- **"Explore Folio AI" now opens the Folio AI chapter of the docs** (`/docs/ai`) in a new tab. The desktop app opens the same page of the Folio website in your normal browser.
- Your own messages show your initials in the avatar instead of a second "You".
- Docs: new section "When a reply is slow or fails" in the Folio AI chapter.
- New test for the Gemini limits (`src/lib/folio-ai/byok-service.test.ts`), added to the release pipeline.

## V1.5 — 2026-11-29

### Fixed
- **Google Calendar on the desktop app took you to the overview page.** The Connect button opened a web address that does not exist inside the app. It now finishes the connection in your normal web browser using a one-time link (valid for 10 minutes, works once), shows a "Google Calendar is connected" page, and the app notices by itself and starts syncing.
- **After signing in at Google, Folio sent you to `https://0.0.0.0:10000/…` ("This site can't be reached").** On Render the server only sees its own internal address, and Folio used it for the return trip. Folio now builds the address from `APP_URL` / `NEXT_PUBLIC_APP_URL`, then the forwarded host, then the Host header (ignoring `0.0.0.0`).
- The Google account was sometimes labelled "unknown Google account". It is now named after the account's primary calendar when Google does not share an email.
- The Calendar page now shows the result of connecting (connected or a plain-English reason) instead of silently ignoring it.
- Desktop: every Google Calendar route (status, calendars, events, sync) now accepts the desktop sign-in and answers with the right permission headers.

### Added
- **"Before you go to Google" page.** Google shows "Google hasn't verified this app" because Folio is open source and has not completed Google's review yet. Before anyone is sent to Google, Folio now explains why the warning appears, exactly what to click (*Advanced → Go to … (unsafe)*), what Folio can and cannot see, and how to disconnect. It appears on the web and in the desktop app.
- **A new face for Folio AI.** The assistant is now a small paper page with a folded corner in Folio's lavender (`src/components/folio-ai-mark.tsx`). It works in light and dark and respects "reduce motion". The Folio AI screen now shows the Folio logo once, in its header.
- **18 emotions for the assistant.** Besides idle, thinking, working, answering, done and error, it can now look happy, excited, in love, wink, calm, curious, listening, focused, surprised, confused, sleepy and sad. It reacts to what is happening: it listens while you type, narrows its eyes on a long message, is surprised when you reach the 4,000-character limit, looks curious while connecting, smiles when a reply is ready, winks when an action plan is waiting for you, is excited when every action worked, confused when only some did, and sad when something failed. When nothing is going on it follows the time of day (cheerful in the morning, calm in the evening, sleepy at night). Tap the assistant on the Folio AI home screen to say hi. The mood logic is in `src/lib/folio-ai/mascot-mood.ts`, with tests.
- **Documentation:** new `GOOGLE_CALENDAR.md`; new in-app docs sections ("Not verified" warning, Connecting from the desktop app); README, privacy page, terms page, website and onboarding text updated.
- Unit tests for the public-address logic (`src/lib/google-origin.test.ts`) and the mascot's moods (`src/lib/folio-ai/mascot-mood.test.ts`), added to the release pipeline.

### Removed
- **AI usage limits and counters.** Folio AI runs on your own provider key, so any limit is between you and your provider. The "AI usage" card, the "10,000 tokens / day" labels, the usage bar on the website, the daily allowance and the usage reservation routes are gone. Prompts are still capped at 4,000 characters per message. (`GET /api/ai/usage` stays as a fixed "nothing used" answer so desktop apps older than V1.5 keep working; existing usage tables are left untouched.)

## V1.4 — 2026-11-17

### Fixed
- **Desktop "My tasks" showed "You appear to be offline" and 0 tasks.** The Tasks page asked the website for its list instead of reading the copy stored on your computer. It now reads the local copy like Projects and Ideas do, so tasks appear instantly and work without internet.
- **Desktop Folio AI said it was offline and could not check an API key that works on the web.** The Folio AI services refused requests coming from the desktop app and never told Windows it was allowed to talk to them (the key check also sends custom key headers that needed approval). The AI routes (chat, conversations, tasks, usage, preferences, key check) and the workspace route now accept the desktop sign-in and answer with the right permission headers. AI actions started from the desktop (for example "create a project") also keep the desktop sign-in.
- **No scrolling in the Folio AI panel.** The panel was taller than the window with nothing allowed to scroll, so the bottom was cut off. The chats list, the conversation, and the side cards now scroll inside their own boxes; on small windows the whole screen scrolls.

### Changed
- **Folio AI now uses the real Folio logo** in the header, the chats sidebar and next to every assistant message (the old purple "AI" badge and robot face are gone).
- Routes that answer the desktop app now never fail silently: if one of them crashes, the app receives a plain-English message instead of a misleading "offline" notice.

## V1.3 — 2026-11-15

### Fixed
- **Release pipeline test failure** (`workspace-sync.test.ts`, "soft-deleted entities are hidden…"): the in-memory demo/test database now understands sub-queries (`groupBy`, `as`, and sub-query joins), which the Projects list uses. Real PostgreSQL was never affected.
- **Expired or missing sign-in returned a generic server error.** `/api/workspace` and the notification routes now answer HTTP 401 with "Your session has expired. Please sign in again." so the app can send you to the sign-in page, instead of 500 "couldn't be loaded".

## V1.2 — 2026-11-15

### Fixed
- **Projects page showed 0 projects / "We couldn't complete that request."** The database layer wrapped every query in a way that broke Drizzle sub-queries, so `/api/workspace/browse` crashed for projects and tasks. Fixed.
- **Desktop app "hanging" when the same account is open on web and desktop.** Two causes: (1) a single failed database connection permanently switched the server to an in-memory fallback, so sessions and data vanished until a restart; the server now retries, reconnects on its own and never swaps your data for a fake store. (2) The sync engine could wait forever on a stalled request, replaced the whole desktop workspace when a sign-in expired, and did not restart after signing in again. It now has timeouts, back-off retries, keeps your local data and asks you to sign in again with a small banner.
- **Sync push no longer loses changes silently.** Each change is applied in its own savepoint, so one bad change cannot roll back the rest.
- **Windows uninstall: "Folio is currently running… unable to kill Folio".** The program was installed as `app.exe` while the installer tried to close `Folio.exe`. It is now `folio.exe`, and the installer closes Folio in several independent ways (window close, process search by install folder including WebView2 helpers, `taskkill`) so it works with McAfee and other antivirus products. If Folio still cannot be closed, a plain-English dialog explains how to close it by hand and offers Retry.

### Changed
- **Folio AI now uses the same theme as the rest of Folio** in both light and dark. The separate "Synapse" palette and photo background were removed; the AI page follows the app-wide theme and its theme button switches the whole app.
- **Plain-English errors everywhere.** The "A little pause" screen is replaced by a clear message that says what happened, that your work is safe, and exactly what to try (with technical details tucked away for support). A broken view no longer takes down the whole app. API errors (database down, timeouts, expired sign-in, blocked requests) use simple sentences.
- Cargo package renamed `app` → `folio`; package metadata (description, author, license, repository) filled in.
- `tsconfig.json` no longer type-checks the unused `tests/` folder, so `npm run typecheck` is clean.

### Removed
- Unused `public/synapse-dusk.jpg`.