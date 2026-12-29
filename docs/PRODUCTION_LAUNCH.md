# NAROKA MIND — Global Production Launch Runbook

> **Tagline:** Beyond Papers. Into Intelligence.
> This runbook documents the verified architecture, external prerequisites, deployment steps, mobile packaging requirements, backup/restore process, and legal review checklist. No cloud account, domain, or signing certificate is assumed to exist.

## 1. Recommended Production Architecture
- **Frontend & Backend:** Single containerized Express + Vite SPA service on **Google Cloud Run** (or separate Firebase Hosting CDN + Cloud Run API if global edge caching is preferred).
- **Database:** **Google Cloud SQL (PostgreSQL)** with automated daily backups, point-in-time recovery (PITR), SSL enforcement, and least-privilege runtime DB user (`DB_POOL_MAX=10`).
- **Private Document Storage:** **Google Cloud Storage (GCS)** private bucket (Uniform Bucket-Level Access, public access prevention enforced, signed URLs with short TTL `300s`, lifecycle rules for temp uploads). Set `ALLOW_LOCAL_STORAGE_FALLBACK=false` in production so ephemeral container disks never hold user PDFs.
- **Authentication:** **Firebase Authentication** (Google Sign-In + authorized production custom domain added in Firebase Console → Authentication → Settings → Authorized domains).
- **AI Gateway:** Server-side **Gemini API** (`GEMINI_API_KEY` stored in Secret Manager, never exposed in `VITE_*`).

## 2. Required Production Environment Variables (Secrets Manager)
- `NODE_ENV=production`
- `PORT=3000`
- `APP_URL=https://YOUR_PRODUCTION_DOMAIN`
- `ALLOWED_ORIGINS=https://YOUR_PRODUCTION_DOMAIN,capacitor://localhost,https://localhost`
- `GEMINI_API_KEY=<secret>`
- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `DB_POOL_MAX=10`
- `GCP_PROJECT_ID=<project-id>`, `GCS_BUCKET_NAME=<private-bucket>`
- `ALLOW_LOCAL_STORAGE_FALLBACK=false`
- Optional scholarly connectors: `CROSSREF_MAILTO`, `OPENALEX_MAILTO`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`, `DOAJ_API_KEY`.

## 3. Cloud Run Deployment Command (Template)
```bash
gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT_ID/naroka/app:TAG .
gcloud run deploy naroka-mind \
  --image REGION-docker.pkg.dev/PROJECT_ID/naroka/app:TAG \
  --region REGION \
  --allow-unauthenticated \
  --port 3000 \
  --memory 1Gi --cpu 1 --min-instances 0 --max-instances 5 \
  --set-env-vars NODE_ENV=production,ALLOW_LOCAL_STORAGE_FALLBACK=false,APP_URL=https://YOUR_PRODUCTION_DOMAIN
```
Attach secrets (`GEMINI_API_KEY`, `SQL_PASSWORD`) via `--set-secrets` and bind Cloud SQL via `--add-cloudsql-instances`.

## 4. Custom Domain, DNS & HTTPS
1. Map your domain to Cloud Run (or Firebase Hosting / Cloud Load Balancer + Cloud CDN).
2. Add the requested DNS `A` / `AAAA` / `CNAME` records at your DNS registrar.
3. Wait for managed TLS certificate provisioning and verify `https://` redirect + HSTS header.
4. Replace `YOUR_PRODUCTION_DOMAIN` in `public/sitemap.xml`.
5. Add the production domain to **Firebase Authorized Domains**.

## 5. Database Migrations, Backup & Restore
- **Never drop or recreate production tables.**
- Run schema migrations (`docs/migrations/001`–`008` as applicable) using privileged admin credentials during maintenance windows after taking an on-demand snapshot.
- Enable **Cloud SQL automated daily backups** + **7-day PITR**.
- Test restoration quarterly by restoring a snapshot to a temporary staging instance and verifying row counts (`users`, `documents`, `document_chunks`, `saved_insights`).

## 6. PWA & Desktop Accessibility
- NAROKA MIND ships with `manifest.webmanifest`, PNG icons (`192`, `512`, maskable `512`, iOS `180` `apple-touch-icon`), safe static-only `sw.js` (never caches `/api/*` or PDFs), `offline.html`, `OfflineIndicator`, and `PWAInstallButton`.
- **Desktop recommendation:** Installable PWA supports **Windows, macOS, and Linux** Chromium/Edge/Safari browsers cleanly — a separate Electron/Tauri binary is **not justified** at launch.
- **Requires internet:** Sign-in, PDF uploads, AI analysis, RAG chat, evidence verification, citations, live scholarly search, and cloud sync.

## 7. Android Packaging (Capacitor)
Requires local **Android Studio**, **Java 17**, **Android SDK**, and a **Google Play Developer account ($25 one-time)** + upload keystore.
```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
VITE_API_BASE_URL=https://YOUR_PRODUCTION_DOMAIN/api npm run build
npx cap add android
npx cap sync android
npx cap open android
```
Generate signed AAB inside Android Studio (`Build → Generate Signed Bundle / APK`). Do not publish until Google Play Data Safety, Privacy Policy URL, and auth redirect/SHA-1/SHA-256 fingerprints are registered in Firebase.

## 8. iOS Packaging (Capacitor)
Requires **macOS**, **Xcode**, **CocoaPods**, and an **Apple Developer Program account ($99/year)**.
```bash
npm install @capacitor/core @capacitor/cli @capacitor/ios
VITE_API_BASE_URL=https://YOUR_PRODUCTION_DOMAIN/api npm run build
npx cap add ios
npx cap sync ios
npx cap open ios
```
Configure Bundle ID `com.narokamind.app`, signing team, icons, launch screen, and test on real iPhone hardware via TestFlight before App Store submission.

## 9. Monitoring, Alerts & Incident Recovery
- **Readiness/Health probe:** `GET /api/health` (returns DB latency, table count, RAG coverage, Gemini circuit breaker state, queue depth, RSS memory).
- **Recommended alerts:** Uptime check failure (2 consecutive checks), HTTP 5xx rate > 2%, Cloud SQL CPU > 80% / disk > 85%, Gemini error burst, billing budget threshold alerts.
- **Incident rollback:** Shift Cloud Run traffic to the previous healthy revision (`gcloud run services update-traffic naroka-mind --to-revisions PREVIOUS=100`).

## 10. Estimated Recurring Monthly Costs (Low-to-Moderate Early Production)
- **Cloud Run** (scale-to-zero, 1 vCPU / 1 GiB): ~$0–$25/mo
- **Cloud SQL PostgreSQL** (small instance + backups): ~$15–$50/mo
- **Cloud Storage** (private PDFs, first 50–100 GB): ~$1–$5/mo
- **Firebase Auth:** $0 (Spark/free tier covers first 50k MAU)
- **Custom Domain & DNS:** ~$1–$2/mo amortized (~$12–$20/yr)
- **Gemini API usage:** Variable, pay-as-you-go (set strict billing budgets & alerts)
- **Apple / Google store accounts (optional mobile launch):** $99/yr (Apple) + $25 one-time (Google Play)

## 11. Legal & Policy Checklist (Before Commercial Launch)
Have qualified legal counsel review and finalize:
- `src/pages/LegalPage.tsx` (`/privacy`, `/terms`, `/data-deletion`, `/ai-disclosure`, `/contact`)
- Registered company/operator name, physical mailing address, monitored support/privacy emails
- GDPR/CCPA/regional data residency & DPA terms with Google Cloud / Gemini
- Copyright & user-uploaded academic PDF fair-use terms
