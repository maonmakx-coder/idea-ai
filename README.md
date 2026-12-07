# IDEA AI

IDEA AI is an Arabic-first (RTL) and English AI creation platform. It includes:

- An AI chat assistant
- An AI website builder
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
| Chat, website builder, code, Office AI, Windows apps, brand and layouts, video scripts | `ANTHROPIC_API_KEY` |
| Text-to-image, product images, AI photo edits, subtitles and transcription, voice-over (TTS) | `OPENAI_API_KEY` |
| Image background removal | `REMOVEBG_API_KEY` |
| Text-to-video, video background removal | `REPLICATE_API_TOKEN`, `REPLICATE_VIDEO_MODEL`, `REPLICATE_VIDEO_BG_MODEL` |
| Trim, merge, crop, resize, transitions, effects, music, burned-in subtitles, MP4 export | `ffmpeg` installed |
| Google sign-in | `FIREBASE_*` (server) and `VITE_FIREBASE_*` (client) |
| Subscriptions | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` |
| Email notifications | `SMTP_URL`, `MAIL_FROM` (in-app notifications always work) |
| Server-side `.exe` builds | `ENABLE_SERVER_BUILDS=true` and the .NET 8 SDK |

**Settings → Platform services** shows what is active on a running server, as does `GET /api/status`.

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
