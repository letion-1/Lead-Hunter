# Lead Hunter

Lead Hunter is INTRIGUE's local prospecting tool. It finds businesses (OpenStreetMap, Google Maps scraping, or Brave keyword search), researches their websites, has an LLM (via OpenRouter) draft a grounded review note, and puts every lead in a review queue for a person to approve before any contact. It runs on one Windows machine and keeps its data in a SQLite database, `lead_data/lead_hunter.db`.

## Layout

| Path | What it is |
| --- | --- |
| `lead-hunter-dashboard/` | Next.js 16 / React 19 dashboard and API routes (overview, discovery, research, review, proposals) |
| `lead_discovery.py`, `lead_research.py`, `lead_qualify.py`, `lead_ai_analyst.py`, `lead_review_queue.py` | Batch pipeline: discover → research → qualify → AI review → review queue |
| `research_engine.py` | Polite website crawler (up to 6 pages, robots.txt) and evidence-backed signal detection |
| `opportunity.py` | Service matching rules, optional verified AI review, and the 0-100 opportunity score |
| `db/services.json` | INTRIGUE service catalogue used for matching |
| `lead_research_one.py` | Researches and scores one prospect (called by the dashboard's Research page) |
| `lead_research_batch.py` | Researches many prospects in one run (called by the Top opportunities page) |
| `x_leads.py` | Read-only X (Twitter) search for businesses posting about a need (called by the dashboard) |
| `maps_discovery.py` | Google Maps discovery for any industry, city and country (called by the dashboard) |
| `intrigue_osm_discovery.py` | OpenStreetMap discovery fallback (called by the dashboard) |
| `intrigue_email_enrichment.py`, `intrigue_discovery_emails.py` | Website-only contact email scanning (called by the dashboard) |
| `db/schema.sql` | SQLite schema, shared by the dashboard and the Python workers |
| `lead_db.py` | Python access to the database (used by the workers) |
| `lead_db_migrate.py` | Imports the legacy CSV/JSON files into the database; safe to re-run |
| `lead_data/` | All lead data, including `lead_hunter.db`. **Not in git.** |

The dashboard treats its parent folder as the project root: it reads `../lead_data`, runs `../.venv/Scripts/python.exe`, and runs the Google Maps scraper from the repo root. Keep this layout.

## Setup (Windows)

1. Python 3.12 virtual env in the repo root:
   ```powershell
   py -3.12 -m venv .venv
   .venv\Scripts\pip install -r requirements.txt
   ```
2. Dashboard dependencies:
   ```powershell
   cd lead-hunter-dashboard
   npm install
   ```
3. Secrets: copy `lead-hunter-dashboard/.env.example` to `lead-hunter-dashboard/.env.local` and fill it in (see below).
4. Data: restore `lead_data/` into the repo root from your backup, then build the database from it:
   ```powershell
   .venv\Scripts\python lead_db_migrate.py --dry-run   # shows what would be imported
   .venv\Scripts\python lead_db_migrate.py
   ```
   Run the import again whenever the batch pipeline rewrites `intrigue_review_queue.csv`. It refreshes pipeline fields but never overwrites reviews, proposals or approvals made in the dashboard, and backs up the existing database to `lead_data/db_backups/` first.
5. For Google Maps discovery (any industry, any city or country): get the scraper (below). Without it, Discovery falls back to OpenStreetMap, which only knows common categories.

## Run

```powershell
cd lead-hunter-dashboard
npm run dev
```

Open http://localhost:3000. All API routes only accept same-origin requests from localhost in development mode, on any port.

Node.js 22.13 or newer is required (the dashboard uses the built-in `node:sqlite`).

## Tests

```powershell
.venv\Scripts\python -m unittest discover tests
cd lead-hunter-dashboard; npm test
```

## Research and ranking

- **Top opportunities** (dashboard) ranks every researched, non-rejected prospect by a 0-100 score and shows the best-fitting service, the reasons, a quote from the website, and an insight question. "Why this score" opens the breakdown and all evidence.
- Research reads up to six public pages per website (home, contact, services, booking, about, careers, prices/FAQ), one request at a time, respecting robots.txt. It detects signals such as phone-only booking, quote requests, hiring, several locations, no video, no HTTPS or no mobile layout. Every signal keeps the page URL and the literal text it came from.
- Signals are matched to the five services in `db/services.json` by explainable rules. Score = service fit (50) + evidence (20) + business activity from reviews and hiring (20) + reachability (10).
- **AI review** (optional, needs `OPENROUTER_API_KEY`) reads the pages and proposes up to three opportunities. An AI finding is kept only if its quote appears word for word on the cited page; everything else is discarded and counted.
- Websites that time out or block the crawler are stored but left unscored, and are retried later (6 hours, or 7 days when blocked).
- From the command line:
  ```powershell
  .venv\Scripts\python lead_research_batch.py --limit 30          # add --ai for the AI review
  .venv\Scripts\python lead_research_batch.py --rescore           # re-apply the rules to stored research, no web requests
  ```

## Outreach drafts

**My business** (Settings): enter your website and click **Analyze my website**. The AI reads the site (home page plus up to five service, work or team pages) and suggests your services, ideal clients, tone and proof points. Check them, pick the service to **lead with**, write your own offer sentence for each service, and click Save. Prospects that fit the lead service are then ranked first, first drafts pitch that service when the evidence supports it, and your offer sentence replaces the default one. Each workspace has its own profile. Nothing is saved until you click Save, and the AI never adds facts to an email.

The Outreach page (and **Write drafts** on Top opportunities) writes a short first email for a researched prospect:

- It opens with one piece of verified evidence: a sentence from their website or X post that describes how they work (quoted word for word), or a checkable fact (no website on Google Maps, no https, their Google rating).
- It asks one insight question about their work, names the one matching service in a sentence, and offers an easy no. No prices.
- German for German-speaking markets, English elsewhere; you can switch per draft. Signed with `OUTREACH_SENDER_NAME`.
- Optional AI wording (needs `OPENROUTER_API_KEY`): the rewrite is thrown away if it drops the quote or adds numbers, links or email addresses.
- A draft stays valid while its evidence is still found in the latest research; if the website changes, it must be rewritten before approval.

## Sending, Sheets and do-not-contact

Lead Hunter sends one first email per prospect, from your Outlook mailbox, only when you click **Send** on an approved draft and confirm it. Before every send it checks again that:

- the draft is approved, unchanged, and its evidence still holds, and the prospect is still shortlisted;
- the opt-out line ("antworten Sie einfach mit Abmelden" / "reply unsubscribe") is still in the text;
- the address (or its whole domain) is not on the do-not-contact list;
- the prospect has not been emailed before, and today's limit (`OUTREACH_DAILY_LIMIT`, default 20) is not reached.

Every attempt, including test sends and refused ones, is written to the send log. When someone opts out, click **They opted out** on their draft, or add the address or domain on the **Connections** page.

**Test mode is the default.** Send only writes to the log. Set `OUTREACH_TEST_RECIPIENT` to your own address to receive the emails yourself (subject starts with `[TEST for …]`), and `OUTREACH_SEND_MODE=live` when you are ready to send to prospects.

### Follow-ups and replies

After a first email, the Outreach page shows each prospect's stage: waiting, follow-up due, replied, opted out or bounced.

- **Follow-ups:** at most two, due 3 and 7 days after the first email (`FOLLOW_UP_DAYS`). When one comes due, Lead Hunter writes the draft by itself (on the **Replies & pipeline** page, and every 30 minutes on the PC worker) in the same language. The first repeats the question from the first email and links the service's page; the second is a polite last note. Both keep the opt-out line. Each one is still approved and sent with a click, and goes as a reply in the first email's Outlook conversation (first email quoted below) when that email is found in Sent Items; otherwise as a new email with the same "Re:" subject. It counts toward the daily limit.
- **Replies & pipeline** (`/replies`): every reply next to the email it answers, the follow-ups waiting for approval, and a pipeline per prospect: Contacted, Replied, Interested, Call booked, Won, Lost. The first three move on their own; any stage can be set by hand. From Interested on, follow-ups stop. Opt-outs and bounces go on the do-not-contact list at once.
- **Service pages:** in Settings > My business, each service can have the link to its page on your website. Every email (first and follow-ups) links only the page of the service you lead with, and the website address from My business closes the signature.
- **Replies:** **Check replies** reads your Outlook inbox since the first email and matches messages to prospects by address (or company domain, except free-mail providers). Opt-out replies and bounces put the address on the do-not-contact list at once. Out-of-office replies are recorded but don't stop follow-ups. Any other reply stops them; mark it Interested or Not interested. Replies that came in elsewhere can be logged by hand.
- In test mode, test sends count as contacted, so you can try the whole flow without emailing anyone.

### Connect Outlook (one time)

Lead Hunter signs in on Microsoft's own page and never sees your password. Every email still needs your approval and a click on **Send**.

**One shared app for every workspace.** The person running Lead Hunter registers one Microsoft app (steps below) and puts `MS_CLIENT_ID` and `MS_CLIENT_SECRET` in the server's environment (on Vercel: Project > Settings > Environment Variables, then redeploy). Every workspace then just clicks **Connect Outlook** and signs in; clients never touch Azure. Leave `MS_TENANT` unset (or `common`) so any company or personal account can sign in. A workspace may still enter its own app id and secret on its Settings page; that overrides the shared app for that workspace only.

Limits to know:
- Some companies do not let staff approve apps themselves. Their staff then see **Need admin approval**. The Connections page has an **admin approval link** they can send to their IT admin, who opens it once to approve Lead Hunter for the whole company.
- Until the app is publisher-verified, Microsoft shows it as "unverified" and more companies block staff approval. Verifying needs a free Microsoft AI Cloud Partner Program account and a domain you own, set as the app's publisher domain (App registration > Branding & properties).
- Personal Outlook.com accounts can always approve the app themselves.

1. In the Microsoft Entra admin center (entra.microsoft.com), go to **App registrations > New registration**. (With a personal Outlook.com account and no "App registrations" menu, first sign up for a free Azure account with the same login; that creates the directory the app lives in.)
2. Name it "Lead Hunter" and choose **Accounts in any organizational directory and personal Microsoft accounts**. Under **Redirect URI**, pick **Web** and enter your dashboard's address followed by `/api/connections/outlook/callback`, for example `https://lead-hunter-liart-mu.vercel.app/api/connections/outlook/callback` (locally `http://localhost:3000/api/connections/outlook/callback`). The Connections page shows the exact address.
3. Under **Certificates & secrets > Client secrets > New client secret**, make a secret and copy its **Value** (shown only once).
4. Under **API permissions**, add Microsoft Graph delegated permissions **Mail.Send**, **Mail.Read** (to find replies) and **User.Read**.
5. Put the **Application (client) ID** in `MS_CLIENT_ID` and the secret value in `MS_CLIENT_SECRET`: in Vercel's environment variables (shared by every workspace) or `.env.local`, or for one workspace only on its **Settings** page (stored encrypted).
6. Click **Connect Outlook** on the Connections page, sign in, and click **Send me a test email** to check it works.

Without `MS_CLIENT_SECRET`, Lead Hunter falls back to a device code (enter a short code at microsoft.com/devicelogin); that needs **Allow public client flows** set to **Yes** under Authentication, and some companies block it. Client secrets expire (at most after 24 months): make a new one and update `MS_CLIENT_SECRET` when Outlook sign-in starts failing.

### Connect Google Sheets (one time)

1. In Google Cloud Console, create a project, enable the **Google Sheets API**, and create a **service account**. Under its **Keys**, add a JSON key and save the file outside the repo.
2. Share your Google Sheet with the service account's email address as an **Editor**.
3. Set `GOOGLE_SERVICE_ACCOUNT_FILE` (path to the JSON key) and `GOOGLE_SHEET_ID` (the sheet's link or id) in `.env.local`, restart, and click **Sync now** on the Connections page. Each sync replaces the Prospects, Send log, Replies and Do not contact tabs; edits in the sheet are not read back.

## Social posts and videos

The **Social** page turns one idea (or a service's standard angle) into a draft for each platform you tick: YouTube Shorts, X, LinkedIn, Instagram, a Facebook Page and TikTok. Each draft has copy written for that platform and its limits, plus an image card or a short video. Nothing is published until you approve the exact text and media and click **Publish** for that post. Editing the text or making the media again withdraws the approval. Each post is published once, and every approval, publish and failure is logged.

- **Image cards** (1080×1080) and **short videos** (1080×1920, about 15 to 40 seconds) are made locally by `social_media.py` with ffmpeg. The video follows the same steps as MoneyPrinterV2's Shorts pipeline (script, voice-over, visuals, captions, one MP4), rebuilt from scratch so none of its AGPL code or Selenium uploads come along.
- **Voice-over:** Windows' built-in voices, in the post's language. This PC has English voices only. For German, add "Deutsch" under Windows Settings > Time & language > Speech. Without a matching voice the video has captions only, and you can add music in the app when posting.
- **AI wording** (with `OPENROUTER_API_KEY`) rewrites the copy but may not add numbers, prices or links.
- Needs ffmpeg (`winget install Gyan.FFmpeg`).

### Connect the platforms (one time each)

Every platform stays off until its keys are in `.env.local`. You sign in on the platform's own page; tokens are kept in `lead_data/connections/` (git-ignored). Use `http://localhost:3200/api/social/callback/<platform>` as the redirect URL where one is asked for.

| Platform | What to create | Keys |
|---|---|---|
| YouTube | Google Cloud project with the YouTube Data API v3, OAuth client of type "TVs and Limited Input devices". Until Google verifies the app, uploads may stay private | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, optional `YOUTUBE_PRIVACY` (public, unlisted, private) |
| X | Developer app with OAuth 2.0 (read and write), redirect URL as above. Posting uses paid API credits | `X_CLIENT_ID`, `X_CLIENT_SECRET` for a confidential client |
| LinkedIn | Developer app with "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect", redirect URL as above | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, optional `LINKEDIN_VERSION` |
| Facebook Page | Meta app; a long-lived Page access token with `pages_manage_posts` from the Graph API Explorer | `META_PAGE_TOKEN`, `FACEBOOK_PAGE_ID`, optional `META_GRAPH_VERSION` |
| Instagram | Instagram professional account linked to that Page; the token also needs `instagram_content_publish`. Videos upload directly. Images must be at a public https address, under `SOCIAL_PUBLIC_BASE_URL` (the files in `lead_data/social/`) | `INSTAGRAM_USER_ID`, optional `SOCIAL_PUBLIC_BASE_URL` |
| TikTok | Developer app with Login Kit (desktop) and Content Posting API (Direct Post), redirect URL as above. Until TikTok audits the app, posts are private | `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` |

## Ads (Meta campaigns)

The **Ads** page builds a Facebook and Instagram campaign from a website:

1. The AI reads the website (home page plus up to five service pages) and describes the offer, the audience and a few search words.
2. With `META_AD_LIBRARY_TOKEN` it searches the Meta Ad Library for competitors' **active** ads in the chosen country (EU countries only: Meta shares ordinary ads only for the EU). Advertisers are ranked by how long their ads have been running and how many they run; long-running ads usually pay off. Without the token, or outside the EU, the plan uses the website only and says so.
3. The AI lists what the long-running ads have in common and writes one campaign: goal, countries, ages, interests, daily budget (never above `ADS_DAILY_BUDGET_MAX`, default 50 EUR), days and three ads. Each ad gets three pictures from `ADS_IMAGE_MODEL` on OpenRouter (default `google/gemini-2.5-flash-image`); "Make 3 more pictures" adds more. Numbers the website never states are flagged on the ad.
4. A person edits, picks the pictures (each picked picture becomes its own ad in one ad set) and **approves** the exact plan. Any change afterwards withdraws the approval.
5. **Create in Meta (paused)** creates campaign, ad set, pictures, creatives and ads in `META_AD_ACCOUNT_ID`, all `PAUSED`, using `META_ADS_TOKEN` (a system user token with `ads_management`) and `FACEBOOK_PAGE_ID`. If a step fails, the half-made campaign is deleted. EU ad sets carry `META_DSA_NAME` as beneficiary and payer.
6. **Launch** (owners and admins, with a confirmation that shows the total budget) switches ads, ad set (with an end date) and campaign to `ACTIVE`. **Pause** stops it.

Building runs as a job (`ads_build`): on the worker when hosted, so after merging, the PC worker needs `git pull` and a restart. Every approval, Meta step, launch and pause is logged in `ad_events`. For your own ad account Meta's standard access is enough; advanced access (app review, business verification) is only needed to manage other businesses' ad accounts.

## Video studio (AI video ads and clips)

The **Video studio** page (`/studio`) makes short ads and social videos shot by shot, through OpenRouter. It is **on by default**, but nothing is generated or spent until you confirm a price. Set `VIDEO_STUDIO_ENABLED` to `0` (Settings > Video studio) to switch it off; then you can still plan videos.

1. **Start** from a recipe (product hero, property tour, service promo, scroll-stopper, film teaser), a blank shot, an ad on the Ads page ("Make a video ad from this", which reuses the ad's chosen pictures), or let the AI plan the shots from a brief.
2. **Pictures first**: each shot gets a still from `VIDEO_IMAGE_MODEL` (default `google/gemini-2.5-flash-image`, "Nano Banana") in the video's format and style, so the look is right before any video money is spent. A project takes up to 10 reference photos (face, clothes, logos, a car) and sends all of them to every picture and lip-synced clip. The price check says when the chosen model cannot use that many: Gemini 2.5 Flash Image follows about 3 well, Nano Banana 3 (`google/gemini-nano-banana-3`) takes 14. "Use my own picture" in a shot uploads a finished picture instead of making one.
3. **Animate**: each still is the first frame of a clip from `VIDEO_MODEL` (default `bytedance/seedance-2.5`), with the shot's camera move and the style from the preset library (`app/lib/video-presets.ts`).
4. **Finish** (on the worker, with ffmpeg): clips are joined in order, captions and a music track you upload (MP3/M4A/WAV, up to 4 MB) are added, and the video can be upscaled 2x with `black-forest-labs/flux-video-upscale`. In a music video the captions are the lyrics: one line per row in each shot, shown in turn while the shot plays (timed by line length, not by the voice). An empty box uses the lyrics quoted in "What happens" (`He raps: "..."`).
5. **Upscale a finished video**: "Upscale" doubles the size of the video finished here, and "Use my own" does it for a video from your computer (MP4 or MOV, up to 60 s and 50 MB, for example one edited elsewhere). The price comes from the length and size in the file, and the original sound is kept. If the result is too large for your Supabase storage (50 MB per file unless raised), a smaller copy goes online and the full file stays on the worker PC.

**Editing studio** (the Edit button at the top of the page, or "Edit" on a video in the Gallery; `app/video-editor.ts`): change a finished video or your own (MP4 or MOV, up to 3 minutes and 50 MB). Stop the video, press "Pick this second" and move its start and end by 0.1 s, then:

- **Fix the lips** (paid, needs `FAL_KEY` in Settings > AI): only that part, with a little around it (at least 3 s in all), goes to sync.so's sync-3 on fal.ai (list price $8 per minute, so about $0.40 for one second). The new picture is laid over the video for the picked part only; every other second and the whole sound stay as they are. Lips follow the voice on its own when there is one: it is taken from the video's project, or add it with "Add voice only" (as long as the video). A result that was paid for is picked up after a lost connection.
- **Cut it out** or **Keep only this**: free.
- **Mood** (color grading, free): pick one of 8 looks, or let the AI watch a few stills and suggest three, following what you typed (less than a cent, OpenRouter). The page previews it live; the worker applies the same numbers as a 3D table (`app/lib/video-grade.ts`), to the whole video or only the picked part.
- **Auto-correct**: free. Measures the whole video and gently changes light, contrast, colours and loudness, only where they are clearly off.

Every change is a new version with Undo and Redo; the original and the last 6 versions are kept. Lip fixes also go to the Gallery. Everything runs on the worker with ffmpeg: after merging, git pull and restart it.

**Voice** (the Voice button at the top of the page; `app/video-voice.ts`): turns a text into speech with an accent or in a language you pick: Nigerian, Ghanaian, Kenyan, Tanzanian, Ugandan and South African English, Swahili, Igbo, Hausa, Amharic, Somali, Afrikaans and more. Yoruba and Nigerian Pidgin are marked experimental, because Google does not list them as supported. It runs on Gemini TTS through the OpenRouter key and costs about one to three cents a minute, shown first. A voice can be downloaded, used for a talking person ("Make someone say it" opens quick create, which lip-syncs a photo to it), or laid over a shot-by-shot video. Accents are described in `app/lib/voice-presets.ts`; add one there. Free voices were left out on purpose: Microsoft gives commercial rights only on its paid tier.

**Gallery** (the Gallery button at the top of the page): every picture, clip and finished video, also ones a newer one replaced in its shot and ones whose video was deleted. Each shows its prompt, model, settings and reference photos. "Make again" fills quick create with all of it (the usual price check follows), and "Put in this shot" uses it in a video for free. Records are in `video_assets` (`app/video-gallery.ts`); studio files are only deleted through `releaseFiles()`, once no video and no gallery item uses them. The worker records what it makes, so after merging: git pull and restart it. An older worker still deletes what it replaces. Kept files count towards your Supabase storage.

**Money**: every paid step shows its price line by line first (live prices from OpenRouter's `/api/v1/videos/models`, with list prices as fallback). Only an owner or admin can confirm, the server recomputes the price and refuses if anything changed, and one click never spends more than `VIDEO_MAX_SPEND_USD` (default 15). What OpenRouter really charged is shown per project and logged in `video_events`. Finished videos are listed by `finishedVideos()` in `app/video-store.ts` for the social posting phase. New job kind `video_studio`: after merging, the PC worker needs `git pull` and a restart, and ffmpeg (`winget install Gyan.FFmpeg`).

## Workspaces, team and hosting

Lead Hunter can hold several businesses. Each **workspace** has its own database file, connections, media, job files and keys, so one business never sees another's prospects, emails or posts. The existing data is the **default** workspace (`lead_data/lead_hunter.db`). New workspaces live in `lead_data/workspaces/<name>/`. `lead_data/control.db` holds the workspaces, users, roles, sign-in sessions and the audit log.

**Local mode** is the default and works as before: only this PC, at `http://localhost`, no sign-in. On the **Settings** page you can create and switch workspaces, set each workspace's keys, and read the audit log.

**Hosted mode** (`LEAD_HUNTER_MODE=hosted`) needs a sign-in for every page and API call:

- **Roles:** owners and admins manage the team, keys and connections. Members review, approve and send. Viewers can only look. A workspace always keeps at least one owner.
- **First start:** set `LEAD_HUNTER_SETUP_TOKEN` (a long random string). Open `/login` and create the first owner with that code.
- **Invites:** owners and admins create an invite link in Settings and send it themselves. Nothing is emailed. Links work once, for 7 days.
- **Security:** passwords are hashed with scrypt. Repeated wrong passwords are slowed down. Session cookies are HttpOnly, SameSite=Lax and Secure. Writes need a same-origin request. Every write and every team or settings change goes to the audit log.
- **Keys per workspace:** values saved in Settings override `.env.local` for that workspace only. Other workspaces never fall back to the server's own keys or sender details. The exceptions are app-level settings such as OAuth app ids, API versions and limits, plus any key listed in `LEAD_HUNTER_SHARED_SETTINGS`. Saved keys are encrypted with `LEAD_HUNTER_SECRET_KEY`, which hosted mode requires before any key can be saved. Background workers only receive their own workspace's keys.

| Variable | Purpose |
|---|---|
| `LEAD_HUNTER_MODE` | `hosted` to require sign-in (default: local) |
| `LEAD_HUNTER_SETUP_TOKEN` | One-time code to create the first owner |
| `LEAD_HUNTER_SECRET_KEY` | Encrypts saved keys; keep it safe and never change it |
| `LEAD_HUNTER_PUBLIC_URL` | The public address, e.g. `https://leads.example.com` |
| `LEAD_HUNTER_TRUST_PROXY` | `1` behind a reverse proxy that sets X-Forwarded-Host |
| `LEAD_HUNTER_ALLOW_NEW_WORKSPACES` | `1` lets any signed-in user create a workspace (default: owners only) |
| `LEAD_HUNTER_SHARED_SETTINGS` | Comma-separated keys every workspace may use from the server |
| `LEAD_HUNTER_PYTHON` | Python for the workers (default: the repo's `.venv`) |
| `LEAD_HUNTER_INSECURE_COOKIES` | `1` only for testing hosted mode over plain http |

**Docker:** `docker build -t lead-hunter .`, then run `docker run -p 3000:3000 -v lead-hunter-data:/app/lead_data --env-file .env.hosted lead-hunter`. Put HTTPS in front of it, for example with Caddy or nginx. `/api/health` is for uptime checks. In the container, Google Maps discovery needs the Linux scraper binary (`GOOGLE_MAPS_SCRAPER`), and videos get captions only because there are no Windows voices.

**Backups:** `node tools/backup.mjs [folder]` from `lead-hunter-dashboard` makes a consistent copy of every workspace database, the control database and the connection tokens, even while Lead Hunter runs. Add `--media` for social images and videos. The backup holds personal data and sign-in tokens, so keep it private.

Not included yet: billing and two-factor sign-in.

**Forgot password:** "Forgot password?" on the sign-in page emails a one-time link (30 minutes) to the account's own address, from the Outlook mailbox connected in one of that person's workspaces. Without a connected Outlook no link can be sent. Signed in, change the password in Settings > Your password.

## Hosting on Vercel and Supabase

The dashboard can run on Vercel with its data in Supabase. Locally nothing changes: without `DATABASE_URL` it keeps using the SQLite files in `lead_data/`.

How it fits together:

- **Supabase Postgres** holds everything that was in SQLite. Each workspace gets its own schema (`ws_default`, `ws_<name>`), and the workspaces, users, sessions, audit log and job queue live in `lh_control`. Tables are created on first use.
- **Supabase Storage** holds the social images and videos (bucket `lead-hunter-media`, private, created automatically). Small files the dashboard reads (discovery results, research progress, the contacts file) and the sign-in tokens of connected accounts are stored in the database. Tokens are encrypted with `LEAD_HUNTER_SECRET_KEY`.
- **Vercel** runs the dashboard pages and quick actions: reviewing, drafts, approvals, sending approved emails, checking Outlook replies, publishing approved posts.
- **The worker** runs the heavy jobs Vercel cannot: Google Maps discovery, website research, contact scans and image or video rendering. The dashboard puts these in a queue table, and the worker picks them up. Run it on your PC (or any server with the repo, Python and ffmpeg). When it is off, the jobs wait and run once it starts. The worker never sends emails or publishes posts.

**Data traffic (egress).** Supabase's free plan includes about 5 GB a month. List pages therefore keep rows in memory and only download new or changed ones (`app/lib/row-cache.ts`), pages refresh only while they are in view and something is running (`usePolling`), and videos load straight from Storage. New code that lists every business should use `cachedRows()`, `listProspects()` or `researchBriefs()` instead of `SELECT *` from `research_results`: that table holds the full text of every website read.

### 1. Create the Supabase project

1. At [supabase.com](https://supabase.com), create a project. Pick a region near you and set the same area in `vercel.json` ("regions"): it is `dub1` (Dublin), next to West EU (Ireland, eu-west-1). Save the database password somewhere safe.
2. Click **Connect** at the top of the project. Copy two connection strings and put your database password in each:
   - **Transaction pooler** (port 6543) for Vercel.
   - **Session pooler** (port 5432) for the worker and the migration script.
3. In **Project Settings → API keys**, copy the project URL and the **service_role** secret key. This key can read and write everything, so it goes only into Vercel and your own `.env.local`, never into the browser, a chat or git.

### 2. Copy your existing data (optional)

In `lead-hunter-dashboard/.env.local`, add `DATABASE_URL` (the session pooler string), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `LEAD_HUNTER_SECRET_KEY`. Then run:

```powershell
cd lead-hunter-dashboard
npm run migrate:supabase -- --dry-run
npm run migrate:supabase
```

It copies the control database, every workspace's tables, the discovery and research files, connected accounts and social media. Your local files are not changed, and running it twice is safe. With `DATABASE_URL` in `.env.local`, `npm run dev` on your PC also uses Supabase. Remove the line to go back to the local files.

### 3. Deploy to Vercel

1. In Vercel, import the GitHub repository and set **Root Directory** to `lead-hunter-dashboard`. The framework is detected as Next.js.
2. Under **Settings → Environment Variables**, add:

| Variable | Value |
|---|---|
| `DATABASE_URL` | The transaction pooler string (port 6543) |
| `SUPABASE_URL` | `https://<project>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | The service_role key |
| `LEAD_HUNTER_MODE` | `hosted` |
| `LEAD_HUNTER_SETUP_TOKEN` | A long random string, used once to create the first owner |
| `LEAD_HUNTER_SECRET_KEY` | A long random string. Use the same value everywhere and never change it, or saved keys and tokens can no longer be read |
| `LEAD_HUNTER_PUBLIC_URL` | Your address, for example `https://lead-hunter.vercel.app` |

   Then add your own keys (`OPENROUTER_API_KEY`, `MS_CLIENT_ID` and so on) here, or later per workspace on the Settings page.
3. Deploy, open `/login`, and create the first owner with the setup code.
4. For Outlook, X, LinkedIn and TikTok sign-ins, add the Vercel address to each app's allowed redirect URLs, as in the sections above.

### 4. Start the worker

On your PC, with the setup steps above done once (Python `.venv`, and ffmpeg or the Maps scraper if you use them), put the **session pooler** string as `DATABASE_URL` plus the same `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `LEAD_HUNTER_SECRET_KEY` in `lead-hunter-dashboard/.env.local`, then:

```powershell
cd lead-hunter-dashboard
npm run worker
```

Leave the window open. It prints each job as it runs. Stop it with Ctrl+C. To run it on a server instead, build the Docker image as above and run `docker run -d --restart unless-stopped --no-healthcheck --env-file .env.worker lead-hunter npm run worker`, with the same variables in `.env.worker`.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Supabase Postgres. Unset means local SQLite |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Storage for images and videos |
| `SUPABASE_STORAGE_BUCKET` | Bucket name (default `lead-hunter-media`) |
| `DATABASE_POOL_MAX` | Connections per server instance (default 3) |
| `DATABASE_SSL` | `off` only for a local Postgres without SSL |
| `LEAD_HUNTER_WORK_DIR` | Where the worker keeps working copies (default `lead_data/work`) |
| `LEAD_HUNTER_RUN_JOBS_HERE` | `1` to run heavy jobs inside the dashboard instead of the worker (a server you run yourself, not Vercel) |

## Analytics

The **Analytics** page only reads data; it never sends or changes anything. It shows:

- **Funnel:** found, researched, shortlisted, drafted, approved, emailed, replied, interested.
- **Reply rates by group:** service offered, type of business, place, lead score, strongest evidence, language and lead source. Small groups are pulled towards the average, so two replies out of two do not read as 100%. The tables download as CSV.
- **Lessons:** a group becomes a lesson only when it has at least `ANALYTICS_MIN_SAMPLE` emailed leads (default 10) and its 90% range is clearly above or below the average.
- **Contact next:** researched prospects you have not emailed, ranked by how similar leads have answered. Rejected and do-not-contact leads are left out. With too little data this is the normal score order.
- **Timing:** which email in the sequence got the reply, the typical time to a reply, sends by weekday and by week.
- **Social:** drafts, approvals, publishes and failures per platform. Views and likes would need each platform's analytics access, which is not connected.

Numbers use live sends once there is one, and test sends until then. Opt-outs, bounces and auto-replies are not counted as replies.

## Review and approval

- **Review decision** (Prospects page): Pending, Shortlist, Needs research or Reject. Every change is kept in `review_events` and shown as a history.
- **Outreach approval** (Outreach page): a shortlisted prospect's draft can be approved for outreach. Approval is tied to the exact text: editing the draft, the evidence disappearing from the research, or moving the prospect off the shortlist withdraws it. Every approve, revoke and withdrawal is logged in `approval_events`.
- Sending (above) calls `isApprovedForOutreach()` immediately before every send.

The batch pipeline can also be run by hand from the repo root, for example `.venv\Scripts\python lead_research.py`. Batch scripts that call OpenRouter need the env vars set in your shell.

## Roadmap

Each phase ships as its own pull request. Nothing is ever sent or posted without a person approving that exact item.

1. Lead discovery and qualification (done)
2. SQLite storage, review and outreach approval (done)
3. Website research, opportunity detection and ranking; Google Maps discovery for any location; read-only X leads (done)
4. Personalised insight-question outreach drafts matched to the five services (done)
5. Outlook sending (approved drafts only) and Google Sheets sync (done)
6. Follow-ups and response tracking (done)
7. Social media content and publishing for INTRIGUE Studios: create the content (post copy and images per platform, and short videos built with MoneyPrinterV2's Shorts pipeline: script, voice-over, stock footage, subtitles), then schedule it on YouTube, X, LinkedIn, Instagram, Facebook and TikTok through each platform's official API, with approval before every post (done; posts are published when you click Publish, no scheduler yet)
8. Analytics and conversion learning (done)
9. SaaS-ready (accounts, hosting, billing): done except billing and two-factor sign-in

Markets: North Rhine-Westphalia first, then the rest of Europe, then the US.

## Environment variables

| Name | Used by | Notes |
| --- | --- | --- |
| `OUTREACH_SENDER_NAME` | Outreach drafts | Optional. The name that signs first emails, above "INTRIGUE Studios" |
| `OUTREACH_SIGNATURE` | Outreach drafts | Optional. Company lines under the name instead of "INTRIGUE Studios", separated by `\n` (for example your legal name and address) |
| `OUTREACH_SEND_MODE` | Sending | `live` to send to prospects. Anything else is test mode |
| `OUTREACH_TEST_RECIPIENT` | Sending | Optional. In test mode, emails go only to this address |
| `OUTREACH_DAILY_LIMIT` | Sending | Optional. First emails per day in live mode. Defaults to 20 |
| `FOLLOW_UP_DAYS` | Follow-ups | Optional. Days after the first email when follow-ups 1 and 2 are due. Defaults to `3,7` |
| `MS_CLIENT_ID` | Outlook | Application (client) ID of your app registration |
| `MS_CLIENT_SECRET` | Outlook | Client secret value of your app registration (browser sign-in, needed on a hosted dashboard) |
| `MS_TENANT` | Outlook | Optional. Your tenant id or domain to allow only work accounts. Defaults to `common` |
| `GOOGLE_SERVICE_ACCOUNT_FILE` | Google Sheets | Path to the service account's JSON key |
| `GOOGLE_SHEET_ID` | Google Sheets | The sheet's link or id |
| `LEAD_HUNTER_REVIEWER` | Review and approval history | Your name, recorded on decisions. Defaults to `local reviewer` |
| `LEAD_HUNTER_DB` | Dashboard, workers | Optional path to a different database file (useful for testing) |
| `OPENROUTER_API_KEY` | AI analyst, single-lead research, discovery planner | Required for AI steps |
| `OPENROUTER_MODEL` | same | Defaults to `openai/gpt-4o-mini` in `lead_research_one.py` |
| `X_BEARER_TOKEN` | X lead search through the official X API (paid per post read, about $0.005 each; a run reads at most its target) | Optional |
| `BRAVE_SEARCH_API_KEY` | Keyword discovery for niche searches | Optional |
| `AGENT_SITE_SEARCH` | `1` looks for a real estate agent's own website when their listing has none or only a brokerage page (one Brave search per agent, about $0.005; off by default) | Optional |
| `BRAVE_STORAGE_RIGHTS_CONFIRMED` | Keyword discovery | Set to `1` only if your Brave plan permits storing results |

Never commit `.env`, `.env.local` or `config.json`. They are in `.gitignore`.

## External dependencies

- **OpenRouter** (https://openrouter.ai) for LLM calls.
- **Brave Search API** (https://brave.com/search/api/) for keyword discovery (optional).
- **OpenStreetMap / Overpass** as the discovery fallback (no key).
- **gosom/google-maps-scraper v1.18.1** (third party, MIT): https://github.com/gosom/google-maps-scraper. Not included here. Download the Windows release (or build it with Go) and save it in the repo root as `google-maps-scraper-diagnostic.exe` or `google-maps-scraper.exe`, or point `GOOGLE_MAPS_SCRAPER` in `.env.local` at it. `maps_discovery.py` runs it in fast mode around the city (looked up on OpenStreetMap Nominatim), searching more points of the city for bigger targets; the scraper's scrolling mode stopped returning results in December 2026.

## Known hard-wired assumptions

These are left as they are for now and noted for a later cleanup:

- Windows only: the Python path is `.venv\Scripts\python.exe`.
- The dashboard must be started from `lead-hunter-dashboard/`, because paths are built from `process.cwd()/..`.
- Discovery runs return 10 to 100 businesses; Google Maps fast mode gives about 20 per search point. Imported businesses are researched and ranked automatically (AI review too when `OPENROUTER_API_KEY` is set).
- Batch scripts (`lead_discovery.py` … `lead_review_queue.py`) still write CSV files in `lead_data/`; run `lead_db_migrate.py` to load their output.
- Website email scan results stay in `lead_data/intrigue_email_contacts.csv` for now.
- There is no authentication. The reviewer name comes from `LEAD_HUNTER_REVIEWER`.
