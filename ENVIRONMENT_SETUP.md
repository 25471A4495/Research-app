# NAROKA MIND — Environment Setup

> **Security Rule:** Never commit `.env` files, API keys, service account private keys, or database passwords. Only server-side code may read private secrets. Variables exposed to Vite client bundles must start with `VITE_`.

## 1. Prerequisites
- Node.js `>= 20` (repo uses `@types/node ^22.14.0`)
- PostgreSQL (Google Cloud SQL recommended) with `vector` (`pgvector`) and `pg_trgm` extensions enabled
- Firebase project (Authentication enabled) and optional `firebase-applet-config.json`
- Gemini API key (server-side secret)

## 2. Environment Variables (Placeholders Only)

| Variable | Required | Default / Notes |
| --- | --- | --- |
| `PORT` | Optional | `3000` |
| `NODE_ENV` | Optional | `development` (`production` serves `dist/`) |
| `APP_URL` | Recommended | Explicit origin allowed by strict API CORS |
| `GEMINI_API_KEY` | Yes (AI features) | Server-side secret only |
| `SQL_HOST` | Yes | PostgreSQL / Cloud SQL host |
| `SQL_PORT` | Optional | Defaults to `pg` standard (`5432`) |
| `SQL_USER` | Yes | Database user |
| `SQL_PASSWORD` | Yes | Database password |
| `SQL_DB_NAME` | Yes | Target database name |
| `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` | Optional | Admin/migration tasks only |
| `DB_POOL_MAX` | Optional | `10` (clamped `2..50`) |
| `FIREBASE_PROJECT_ID` | Optional | Overrides project ID from `firebase-applet-config.json` |
| `FIREBASE_CLIENT_EMAIL` | Optional | Only when using explicit Admin SDK credentials |
| `FIREBASE_PRIVATE_KEY` | Optional | Only when using explicit Admin SDK credentials |
| `GCP_PROJECT_ID` | Optional | Required for GCS outside ADC defaults |
| `GCS_BUCKET_NAME` | Recommended (Prod) | Private bucket for PDF uploads; if unset, local disk fallback is used |
| `GOOGLE_APPLICATION_CREDENTIALS` | Optional | Leave empty when using Cloud Run / GCE ADC |
| `GCS_KEY_FILENAME` | Optional | Alternative service account JSON path |
| `MAX_UPLOAD_FILE_MB` | Optional | `100` |
| `USER_STORAGE_QUOTA_GB` | Optional | `5` |
| `GCS_SIGNED_URL_TTL_SECONDS` | Optional | `300` |
| `ALLOW_LOCAL_STORAGE_FALLBACK` | Optional | `true` in dev; set to `false` in production |
| `CROSSREF_MAILTO` | Optional | Polite-pool email for Crossref |
| `OPENALEX_MAILTO` / `OPENALEX_API_KEY` | Optional | Priority pool for OpenAlex |
| `SEMANTIC_SCHOLAR_API_KEY` | Optional | Higher rate limits for Semantic Scholar |
| `NCBI_API_KEY` / `NCBI_EMAIL` | Optional | Higher rate limits for PubMed/NCBI |
| `DOAJ_API_KEY` | Optional | Optional DOAJ API access |
| `GEMINI_EMBEDDING_MODEL` | Optional | `gemini-embedding-2` |
| `RAG_CHUNK_SIZE` | Optional | `1100` |
| `RAG_CHUNK_OVERLAP` | Optional | `180` |
| `RAG_TOP_K` | Optional | `8` |
| `RAG_RRF_K` | Optional | `60` |

## 3. Current Environment Readiness (Presence Flags Only — No Values)
Verified during Stage 1 audit:
- `SQL_HOST`: **Configured**
- `GEMINI_API_KEY`: **Configured**
- `GCS_BUCKET_NAME`: **Not configured** (active uploads use local disk fallback `storage/uploads`)
- `FIREBASE_PROJECT_ID`: **Not set in env** (resolves from `firebase-applet-config.json`)
- External connector keys (`CROSSREF_MAILTO`, `OPENALEX_MAILTO`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`): **Not configured** (public throttled pools apply)

## 4. Standard Commands
```bash
npm install        # Install dependencies
npm run dev        # Start Express + Vite dev server on port 3000
npm run lint       # TypeScript typecheck (tsc --noEmit)
npm run build      # Build frontend bundle into dist/
npm start          # Start Express server serving built app
```

## 5. Safe Troubleshooting
- **Database `503` / `504` responses:** Check `GET /api/health` (`database.ok`, `latencyMs`, `pool`). Verify `SQL_HOST`/`SQL_USER`/`SQL_DB_NAME` reachability.
- **Persistent `401 Unauthorized`:** Confirm client is signed in with Firebase Auth and sending `Authorization: Bearer <token>`, and `firebase-applet-config.json` / `FIREBASE_PROJECT_ID` matches the client project.
- **CORS `403` on cross-origin browser calls:** Set `APP_URL` to the exact trusted frontend origin (`https://...`).
- **Uploads failing in production:** Ensure `GCS_BUCKET_NAME` is configured before setting `ALLOW_LOCAL_STORAGE_FALLBACK=false`.
