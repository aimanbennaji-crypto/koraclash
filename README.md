# Legends Clash (ليجندز كلاش) — Production Repository v2

منصة ثنائية اللغة (عربي RTL / إنجليزي LTR) لمقارنة اللاعبين والأندية، جدول مباريات اليوم مع بروكسي حافة مجاني (Cloudflare Pages Functions)، إعلانات موجهة حسب الدولة، سجل انتقالات اللاعبين وتاريخ بطولات الأندية، استطلاع أسبوعي، لعبة يومية، وقابلية التحويل إلى تطبيق جوال (PWA / Capacitor).

---

## 1. What’s New in v2
- **Player Profile & Transfer Timeline Modal**: Button right under each player name showing career summary badges, full transfer timeline (start → transfers → current/retired), and verified official links only.
- **Club Info & Trophy History Modal**: Button right under each club name with official website link (where verified), major trophies with years, **Ascending / Descending sort toggle**, and **By Year/Decade vs By Competition view toggle**.
- **Top Navigation Upgrades**:
  - **مباريات اليوم / Today's Matches** view (`Live` / `Upcoming` / `Finished` filters + 3.5 min auto-refresh countdown when live proxy is active + static fallback `data/matches.json`).
  - **أعلن معنا / Advertise** button directly next to the **AR / EN** toggle.
  - Smooth, pause-on-hover **horizontal sponsor ticker strip** right below the header.
- **Geo-Targeted Sponsor Ads (`functions/api/geo.js`)**: Each sponsor in `SITE_CONFIG.sponsors` accepts `countries: ["YE"]`, `["SA"]`, `["EG"]`, or `["ALL"]`. Includes a discreet footer **country-preview selector** for testing targeting locally.
- **Live Edge-Cached Proxy (`functions/api/live.js`)**: Proxies `API_FOOTBALL_KEY` strictly server-side with **210-second (3.5 min) Cloudflare Edge Cache** so thousands of concurrent visitors share ONE upstream API call. Falls back cleanly to `data/matches.json` when no key is set.
- **App Download + Notifications & Optional Email Funnel**: Instant PWA install (`beforeinstallprompt`), browser `Notification` API toggle, `SITE_CONFIG.oneSignalAppId` placeholder (OneSignal Web Push free up to 10,000 subscribers/send), `SITE_CONFIG.googlePlayUrl`, and `SITE_CONFIG.requireEmailForAppDownload` switch (`false` by default).

---

## 2. Quick Deployment (Windows PowerShell → GitHub → Cloudflare Pages)

### Step A — Push to GitHub
```powershell
cd path\to\koraclash-v2
git init
git add .
git commit -m "Legends Clash v2 production release"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/koraclash.git
git push -u origin main
```

### Step B — Deploy on Cloudflare Pages (includes `functions/` automatically)
1. Open Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Select your `koraclash` repo.
3. Build settings:
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: **`/`**
4. Click **Save and Deploy**. Cloudflare automatically detects `functions/api/geo.js` and `functions/api/live.js` and deploys them at `/api/geo` and `/api/live`.

### Step C — Configure Secrets (NEVER commit API keys!)
- **Cloudflare Pages** (for `/api/live`): Settings → **Variables and Secrets** → Add secret **`API_FOOTBALL_KEY`**.
- **GitHub Actions** (for daily `data/stats.json` workflow): Repo → **Settings → Secrets and variables → Actions** → New repository secret **`API_FOOTBALL_KEY`**.

### Step D — Swap Domain, Sponsors & OneSignal
1. In `index.html`, edit **`SITE_CONFIG`**:
   - `domain`, `socialHandle`, `contactEmail`
   - `sponsors` (each item has `countries: ['YE']`, `['SA']`, `['EG']`, or `['ALL']`)
   - `requireEmailForAppDownload` (`false` default; set `true` to gate download behind email)
   - `googlePlayUrl` (future Play Store link)
   - `oneSignalAppId` (optional free Web Push app ID from OneSignal dashboard)
   - `votingApiUrl` / `newsletterApiUrl` (optional Cloudflare D1 / Supabase / Brevo endpoints)
2. Replace `https://legendsclash.app` in `robots.txt`, `sitemap.xml`, and `index.html` SEO/JSON-LD tags.
3. Submit `https://YOUR_DOMAIN/sitemap.xml` in **Google Search Console**.

---

## 3. Honest Live-Score API Quota Note
API-Football's free tier (**100 requests/day**) **cannot** sustain 24/7 polling every 3–4 minutes (~**360–480 requests/day** even with Cloudflare edge caching).
- For **zero-cost mode**: leave `API_FOOTBALL_KEY` unset (serves `data/matches.json` snapshot cleanly) or poll only during key match windows.
- For **true continuous live scores**:
  - **Highlightly**: **\$9.49/mo** (7,500 req/day, includes scores + highlights)
  - **API-Football Pro**: **\$19/mo** (7,500 req/day, prepaid with hard cap & zero overage fees)

---

## 4. Verified 2026 Cost Breakdown

| Service | Cost | Limits / Notes |
| --- | --- | --- |
| **Cloudflare Pages + Functions** | **\$0 / mo** | Free static hosting, SSL, `_headers`, `/api/geo`, `/api/live` edge cache |
| **GitHub Actions** | **\$0 / mo** | Free tier for daily `update-stats.yml` job |
| **OneSignal Web Push (optional)** | **\$0 / mo** | Free tier up to **10,000 web push subscribers per send**, 10,000 emails/mo (mobile push free up to 1,000 MAU as of Sep 2026) |
| **Cloudflare D1 / Supabase (optional)** | **\$0 / mo** | Free tier for shared voting & email storage (`db/schema.sql`) |
| **Custom Domain** | Optional (~\$10–18/yr) | Free `*.pages.dev` works indefinitely |
| **Live Scores API (24/7 peak leagues)** | Optional (\$9.49–\$19/mo) | Highlightly \$9.49/mo or API-Football Pro \$19/mo (hard-capped, no surprise charges) |
| **Mobile App Stores (later via Capacitor)** | Optional | Google Play one-time \$25 / Apple Developer \$99/yr |

---

## 5. Converting to Android / iOS Later (Capacitor)
```powershell
npm init -y
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "Legends Clash" "app.koraclash.mobile" --web-dir=.
npx cap add android
npx cap open android
```
Keep `manifest.json`, `sw.js`, and `assets/icon*.svg` as-is — the exact same repo powers Web, PWA, Android, and iOS.

---

## 6. Quick 3-Step Live Data Activation (`API_FOOTBALL_KEY`)

1. **Get your API key** from [api-football.com](https://www.api-football.com/) (never commit it into Git!).
2. **GitHub Actions (daily `data/stats.json` auto-refresh):**
   - Go to **Repo Settings → Secrets and variables → Actions → New repository secret**.
   - Add Name: `API_FOOTBALL_KEY`, Value: your key. The workflow `.github/workflows/update-stats.yml` runs daily at `04:00 UTC`.
3. **Cloudflare Pages (`/api/live` Today's Matches proxy with 3.5-min Edge Cache):**
   - Go to **Cloudflare Dashboard → Workers & Pages → koraclash → Settings → Environment variables**.
   - Add `API_FOOTBALL_KEY` (encrypted secret) for Production, then redeploy.

> **Quota Note:** Free tier gives **100 requests/day** (great for testing & daily GitHub Actions). For continuous 24/7 live scores (every 3.5 min ≈ 410 req/day), upgrade to **API-Football Pro (\$19/mo, 7,500 req/day prepaid cap)** or **Highlightly (\$9.49/mo)**.

---

## 7. Optional $0 "Sign in with Google" (GIS) Setup (3 Steps)

1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials) and create an **OAuth 2.0 Client ID** (Application type: **Web application** — completely free).
2. Under **Authorized JavaScript origins**, add your live domain (e.g., `https://koraclash.pages.dev`).
3. Paste the Client ID into `SITE_CONFIG.googleClientId` in `index.html` and redeploy. (When empty, visitors cleanly use the manual Email + optional Nickname form.)

## v10 Security Notes
- `ads@legendsclash.com` is a placeholder contact address — replace it once your custom domain is registered.
- When binding Cloudflare D1 (`env.DB`), set random 32-byte secrets for `KORA_SALT`, `TRIVIA_SALT`, and `VOTE_SALT` (endpoints fail closed without them).
- `POST /api/kora` enforces a server-side auth gate (`401`) whenever `env.DB` is bound and `REQUIRE_AUTH_FOR_KORA !== "false"`. Verify Google ID tokens via Google JWKS before enabling production point writes.

## Dual-Provider Live API Setup (Direct or RapidAPI)
- Add **either** `API_FOOTBALL_KEY` (direct `api-sports.io`) **or** `RAPIDAPI_KEY` (RapidAPI `api-football-v1.p.rapidapi.com`) as a secret in **Cloudflare Pages** (for `/api/live`) and **GitHub Actions** (for daily `data/stats.json` refreshes).
- If both are set, direct `api-sports.io` is used by default unless you set `API_FOOTBALL_PROVIDER=rapidapi`.

## Admin Panel (`/admin`) & `data/config.json` (v11)
- Open `/admin` (`admin.html`) to edit **menus/section visibility**, **brand & Vision texts**, **contact/social links**, and **ad placements** (`top_ticker`, `mid_banner`, `footer_banner`, `clubs_banner`).
- **No GitHub tokens in the browser:** export `config.json` with **Download config.json** (or **Copy JSON**), replace `data/config.json` in your repo, and push normally. Use **Preview Locally** to test changes in your own browser before publishing.
- **Secure `/admin*` for free with Cloudflare Zero Trust Access:** Cloudflare Dashboard → **Zero Trust** → **Access** → **Applications** → **Add an application (Self-hosted)** → domain `legendsclash.com/admin*` → allow only your email (with 2FA/OTP). Free up to 50 users.
