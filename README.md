# IDEA AI

IDEA AI is an Arabic-first (RTL) and English AI creation platform. It includes:

- An AI chat assistant that runs the tools itself: ask it for an image, a video, a website, a logo or a deck and the result appears in the chat
- An AI website builder
- An AI image generator with a gallery
- An AI video generator: text or photos become a narrated, subtitled MP4 of up to 10 minutes, built scene by scene
- A design studio
- A video studio
- Office AI (Word, Excel and PowerPoint)
- Windows app development
- A code workspace

It also has accounts, per-user storage, Stripe subscriptions, and a server-enforced free quota.

* **Frontend:** React 19, TypeScript and Vite (`client/`).
* **Backend:** Node.js, Express 5, TypeScript and SQLite (`server/`).
* All AI and payment secret keys stay on the server. The browser never sees them.

---

## 1. Quick start

Requirements: Node.js 24 or later, and `ffmpeg` on the PATH for the video tools.

```bash
npm install
cp server/.env.example server/.env      # then fill in the keys you have
cp client/.env.example client/.env      # optional, only for Google sign-in
npm run dev                             # API on :8787, web app on :5173
```

Open http://localhost:5173 and register. Any email you list in `ADMIN_EMAILS` gets the admin role.

Production:

```bash
npm run build          # builds client/dist and server/dist
NODE_ENV=production npm start   # one process serves the API, the SPA and published sites on PORT
```

Tests (quota rules, office file generation, a real ffmpeg export, and HTTP security flows):

```bash
npm test
```

## Try it in your browser (GitHub Codespaces)

No installs and no card: GitHub runs the whole app (server included) for you.

1. On the repository page on GitHub, pick the branch, then **Code → Codespaces → Create codespace on …**.
2. Optional: paste `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` when GitHub asks for them. Without them the site opens and every AI tool says which key is missing.
3. Wait a few minutes for the first setup (ffmpeg, dependencies, build). The app then opens in a new tab on port 8787. If it doesn't, open the **Ports** tab and click the address on port 8787.

The setup lives in `.devcontainer/`. Data is kept in the codespace; the app log is `~/idea-ai.log`.

## Deploy as a live website (Render)

The repository includes a `Dockerfile` (with ffmpeg) and a `render.yaml` blueprint.

1. Push this repository to GitHub.
2. On render.com: **New → Blueprint**, pick the repository and confirm. Render builds the Docker image and gives you a URL such as `https://idea-ai.onrender.com`.
3. In the service's **Environment** tab, set `APP_URL` and `PUBLIC_SITE_BASE_URL` to that URL, set `ADMIN_EMAILS`, and add the API keys you have (see the table below). `SESSION_SECRET` is generated automatically.
4. The blueprint attaches a persistent disk at `/data` for the SQLite database and uploads; persistent disks require a paid Render instance. Without a disk, data is lost on every redeploy.

Any other host that runs Docker works the same way: run the image with a volume on `/data` and the environment variables above.

## 2. Which feature needs which configuration

The AI is never simulated. If a provider is missing, the app shows a clear message that names the missing variable, and the free quota is not consumed.

| Feature | Variables |
|---|---|
| Chat, website builder, code, Office AI, Windows apps, brand and layouts, video scripts and storyboards | `ANTHROPIC_API_KEY` |
| Text-to-image, product images, AI photo edits, the AI video generator's scene pictures, subtitles and transcription, voice-over (TTS) | `OPENAI_API_KEY` |
| Image background removal | `REMOVEBG_API_KEY` |
| Generated video clips (the AI video generator's "clips" engine), video background removal | `REPLICATE_API_TOKEN`, `REPLICATE_VIDEO_MODEL`, `REPLICATE_VIDEO_BG_MODEL` |
| Trim, merge, crop, resize, transitions, effects, music, burned-in subtitles, MP4 export, and every AI video generator render | `ffmpeg` installed |
| Google sign-in | `FIREBASE_*` (server) and `VITE_FIREBASE_*` (client) |
| Subscriptions | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Email notifications | `SMTP_URL`, `MAIL_FROM` (in-app notifications always work) |
| Server-side `.exe` builds | `ENABLE_SERVER_BUILDS=true` and the .NET 8 SDK |

**Settings → Platform services** shows what is active on a running server, as does `GET /api/status`.

### AI video generator

The generator (`/video-generator`, or "make a video about…" in the chat) writes a storyboard, makes each scene, records the voice-over, adds subtitles, titles, transitions and optional music, and renders one MP4. Long videos are made scene by scene and joined, so the length is limited by `VIDEO_MAX_SECONDS`, not by the AI providers. A request for more than the limit is shortened, and the user is told.

It has two engines. The page shows an engine as not connected, with the missing variable, until its requirements are met:

| Engine | What each scene is | Needs |
|---|---|---|
| `motion` | An AI picture brought to life with camera moves (zoom, pan) | `OPENAI_API_KEY` and ffmpeg |
| `clips` | A clip from the generative video model you chose on Replicate (5–10 s each) | `REPLICATE_API_TOKEN`, `REPLICATE_VIDEO_MODEL` and ffmpeg |

The storyboard needs `ANTHROPIC_API_KEY`. A video made from the user's own photos skips it: one scene per photo, for free. A finished video costs one AI operation. Writing the storyboard first costs one more. A cancelled or failed render is not counted. A re-render that needs no new picture, voice-over or clip is free.

| Variable | Default | Meaning |
|---|---|---|
| `VIDEO_MAX_SECONDS` | `600` | Longest video, in seconds (10–1800). |
| `VIDEO_MAX_SCENES` | `120` | Most scenes in one video (1–200). |
| `VIDEO_PARALLEL_JOBS` | `1` | Videos rendered at the same time on this server; the others wait in a queue. |
| `VIDEO_IMAGE_CONCURRENCY`, `VIDEO_CLIP_CONCURRENCY`, `VIDEO_VOICE_CONCURRENCY` | `3`, `2`, `4` | Parallel AI calls inside one video. |
| `VIDEO_DEFAULT_ENGINE` | empty | `motion` or `clips` when a request doesn't choose. Empty means `clips` when `REPLICATE_VIDEO_MODEL` is set, otherwise `motion`. |
| `REPLICATE_POLL_MS` | `3000` | How often a running Replicate prediction is checked. |
| `REPLICATE_API_BASE` | `https://api.replicate.com` | Only to route Replicate calls through a proxy. |
| `OPENAI_TTS_MODEL` | `gpt-4o-mini-tts` | The voice-over model. OpenAI's Speech API TTS models shut down on 2027-01-06, so from that date the default becomes `OPENAI_REALTIME_TTS_MODEL`. If the configured model is gone, the server switches to that model by itself. |
| `OPENAI_REALTIME_TTS_MODEL` | `gpt-realtime-2.1-mini` | The Realtime voice model used for voice-overs after that date. |
| `OPENAI_REALTIME_URL` | derived | An explicit Realtime WebSocket URL, only if your OpenAI endpoint needs one. |

Burned-in subtitles use the Noto Sans Arabic and Noto Sans fonts. The Docker image includes them. On other hosts, install them (Debian and Ubuntu: `fonts-noto-core`); otherwise ffmpeg falls back to another installed font.

Long videos take a while. A 10-minute video has about 75 scenes, so it needs about 75 pictures (or clips) and 75 voice-overs before the final render. The page and the chat card show the real progress of each step. The user can leave the page while it renders.

## 3. Free quota and premium limits (server enforced)

- Free users get **5 successful AI operations**, shared across all tools.
- The 12-hour window starts at the first completed operation. Access is restored exactly 12 hours later. The UI counts down against server time and unlocks without a refresh.
- Each request takes a reservation inside a SQLite `IMMEDIATE` transaction. In-flight requests therefore count toward the limit, so parallel tabs, devices, re-logins or refreshes can't get past it.
- Failed, refused or cancelled operations (including a closed tab) release their reservation and are **not counted**.
- An `Idempotency-Key` header prevents double counting when a request is retried.
- Premium users get `PREMIUM_OPS_PER_WINDOW` operations per window.
- Premium-only features: publishing websites, video export above 720p, and server `.exe` builds.

## 4. Stripe subscriptions

- **Monthly:** $10 USD. **Annual:** $125 USD.
- Payment uses Stripe Checkout in subscription mode, so card data never reaches this server.
- A subscription becomes active only after Stripe confirms payment, through the webhook or a verified Checkout session.

### Test mode setup

1. Put your `sk_test_...` key in `STRIPE_SECRET_KEY`.
2. Create the product and both prices (idempotent):
   ```bash
   npm run stripe:setup
   ```
3. Forward webhooks locally with the Stripe CLI, and copy the `whsec_...` it prints into `STRIPE_WEBHOOK_SECRET`:
   ```bash
   stripe listen --forward-to localhost:8787/api/billing/webhook
   ```
4. Subscribe from **Plans** with card `4242 4242 4242 4242`, any future expiry date and any CVC. You can also try:
   - `4000 0000 0000 0341`: attaches, then fails on charge
   - `4000 0025 0000 3155`: requires 3-D Secure
5. Check **Billing** (status, renewal date, invoices, cancel and resume) and **Admin → Payments** (refunds).

### Webhook events to enable in production

Endpoint: `https://YOUR_DOMAIN/api/billing/webhook`

Enable these events:
- `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
- `invoice.finalized`, `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`, `invoice.upcoming`
- `charge.refunded`

Turn on the **Customer portal** in the Stripe dashboard so users can manage payment methods.

### Going live

Before switching to live keys, run through these checks:

- Switch to `sk_live_...`.
- Run `npm run stripe:setup` again in live mode.
- Create a live webhook endpoint.
- Make one real low-value purchase and refund it.

### Global payments: what is and isn't promised

- Checkout uses dynamic payment methods. Visa, Mastercard and other cards are accepted. Apple Pay, Google Pay and local methods appear **only where Stripe supports them** for the customer's country, device and currency, and only after you enable them in the dashboard.
- Prices are set in USD. Local-currency display at checkout needs Stripe **Adaptive Pricing** turned on in your dashboard. The local estimates on the Plans page come from public exchange rates and are labelled as approximate.
- VAT and sales tax: set `STRIPE_AUTOMATIC_TAX=true` after activating Stripe Tax and adding your tax registrations. Checkout collects the billing address and tax IDs.
- Stripe is not available to merchants in every country, and some cardholders' banks block international charges. The app doesn't claim worldwide coverage. It shows Stripe's own error message whenever a payment fails.

## 5. Publishing, GitHub and Windows builds

- **Publish (premium):** sites are served at `PUBLIC_SITE_BASE_URL/sites/<slug>/` with a CSP `sandbox` header, so published pages can't reach users' sessions. For full isolation in production, point `PUBLIC_SITE_BASE_URL` at a separate domain (for example `sites.yourdomain.com`) that routes to the same server.
- **GitHub export:** the user enters a personal access token with `repo` scope. It is used for one request and never stored.
- **Windows .exe:** every generated project includes `.github/workflows/build-windows.yml`. Push it to GitHub, and the Actions tab produces the `.exe` artifact. C# projects can also be built on your server with the .NET SDK when `ENABLE_SERVER_BUILDS=true`.

## 6. Security notes

- Sessions use HttpOnly, SameSite=Lax cookies. Tokens are stored as HMAC hashes. Passwords are hashed with bcrypt (cost 12). Changing a password revokes every session.
- Mutating requests are protected against CSRF by checking `Origin`.
- Every route validates input with zod and enforces ownership on projects and files.
- Uploads are limited by type and size per category. Unsafe types are always served as attachments with `nosniff`.
- Generated website previews run in sandboxed iframes with an opaque origin.
- Helmet sets the CSP and security headers, and auth and AI routes are rate-limited.
- The database never stores card numbers or CVCs. Payment rows keep only Stripe IDs, amounts, status and invoice links.

## 7. Project layout

```
server/src
  ai/          Claude (text/JSON/streaming) + media providers
  routes/      auth, account, projects, files, chat, website, sites, github, design,
               video, office, windows, code, billing (Stripe), admin
  services/    quota, subscription, stripe, ffmpeg, office builders, files, notify
  db.ts        SQLite schema (WAL)
client/src
  pages/       Landing, Auth, Dashboard, Chat, WebsiteBuilder, DesignStudio, VideoStudio,
               Office, WindowsDev, CodeWorkspace, Projects, Pricing, Billing, Settings, Admin
  components/  layout, preview iframe, code editor, file tree, usage meter, global notices
  lib/         api client, i18n (ar/en), theme, auth, usage countdown, canvas renderer, preview builder
```
