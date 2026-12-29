# NAROKA MIND — Implementation Status (Stage 1 Baseline)

> **Status Legend:** `IMPLEMENTED` · `PARTIALLY IMPLEMENTED` · `BROKEN` · `MISSING` · `UNVERIFIED`

## 1. Component Inventory Matrix

| Component | Status | Evidence / Notes |
| --- | --- | --- |
| React 19 + Vite SPA & Brand Redesign | `IMPLEMENTED` | `vite build` & `tsc --noEmit` pass; burnt-orange/charcoal token system active |
| Express + TypeScript Backend (`server.ts`) | `IMPLEMENTED` | Live on port `3000`; graceful shutdown, JSON 404/error handlers, `x-powered-by` disabled |
| API Security Middleware (`src/server/middleware/security.ts`) | `IMPLEMENTED` | Live-verified security headers, strict non-wildcard CORS (`403` on untrusted origin), global `180/min` rate limiter |
| PostgreSQL / Cloud SQL Connectivity | `IMPLEMENTED` | Live `/api/health` `200 OK`; `33` base tables; `pg_trgm 1.6`, `plpgsql 1.0`, `vector 0.8.7` |
| Persistence & Error Mapping (`mapDbError`) | `IMPLEMENTED` | Verified live CRUD/re-read/dup-hash(`409`)/isolation (`0/7` leaked)/cascade cleanup; `mapDbError` wired across core CRUD routes |
| Frontend API Retry & Error Preservation (`src/services/api.ts`) | `IMPLEMENTED` | Bounded `GET` backoff retries (`502`/`503`/`504`/network); preserves `status` & `retryable`; mutations never auto-retried |
| Firebase Auth + Server Token Guard | `IMPLEMENTED` | Live unauth `401` verified on `/api/me`, `/api/documents`, `/api/rag/status`, `/api/verification/1`, `/api/conversations`, `/api/collections` |
| Versioned SQL Migrations (`drizzle/`) | `MISSING` | No committed `drizzle/` migration history directory yet; schema changes currently unversioned |
| Durable Object Storage (GCS) | `PARTIALLY IMPLEMENTED` | Adapter complete (`src/server/gcs.ts`), but `GCS_BUCKET_NAME` is unset in runtime so uploads fall back to local disk |
| Core Research CRUD, Cache Invalidation & DB-First Delete | `IMPLEMENTED` | `PATCH /documents/:id` rejects empty body & invalidates caches; `DELETE /documents/:id` deletes DB row before storage cleanup; `DELETE /collections/:id` invalidates user caches |
| PDF Extraction & OCR Pipeline (`src/server/pdf.ts`) | `IMPLEMENTED` | Integrated with `unpdf` and page-level storage; OCR-heavy PDFs flagged in verification caution |
| Hybrid RAG (`src/server/rag/`) | `PARTIALLY IMPLEMENTED` | Code & tables (`pgvector` + FTS + trigram) exist; end-to-end live recall/latency benchmark deferred to Stage 2 |
| Evidence Verification Engine (`src/server/verification/`) | `PARTIALLY IMPLEMENTED` | Tables & routes wired; full live verification quality audit on diverse papers deferred beyond Stage 1 |
| UnderstandX Multilingual Engine | `IMPLEMENTED` | Routes, preferences, sessions, messages, assessments wired; `understandx_preferences` DB persistence verified |
| Multi-Agent Article Generator | `IMPLEMENTED` | 7 tables, workflow routes, cancellation, and human-review endpoint wired; end-to-end live run not executed in Stage 1 |
| Scholarly Connectors (`src/server/connectors/`) | `PARTIALLY IMPLEMENTED` | Public endpoints work; polite-pool / API keys unset (`CROSSREF_MAILTO`, `OPENALEX_MAILTO`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`) |
| Studio Tools (`web-search`, `audio-lab`, `doc-analyzer`, `smart-search`) | `UNVERIFIED` | Routes wired behind auth; not exercised with real media/LLM calls in Stage 1 |
| Performance Telemetry, Jobs & Circuit Breaker | `IMPLEMENTED` | Live `/api/health` exposes `gemini_primary` circuit breaker & job queue; startup recovery runs |
| Automated CI Test Suite (Unit / Integration / E2E) | `MISSING` | Stage 1 ran a live verification script (cleaned up after passing), but no permanent automated test suite exists yet |

## 2. Stage 1 Executed Changes
1. Added `/src/server/middleware/security.ts` (security headers, strict non-wildcard CORS, global sliding-window `/api/*` rate limiter).
2. Hardened `/server.ts` (`app.disable('x-powered-by')` + security/CORS/rate-limit middleware mounting).
3. Hardened `/src/server/routes.ts` (`mapDbError` structured `{ error, retryable }` responses, empty `PATCH` rejection, cache invalidation on `PATCH /documents/:id` and `DELETE /collections/:id`, DB-first `DELETE /documents/:id` ordering).
4. Hardened `/src/services/api.ts` (bounded exponential-backoff retries for transient idempotent `GET` requests, error `status`/`retryable` metadata preservation).
5. Authored Stage 1 engineering docs: `/ARCHITECTURE.md`, `/DATABASE_SCHEMA.md`, `/API_DOCUMENTATION.md`, `/ENVIRONMENT_SETUP.md`, `/IMPLEMENTATION_STATUS.md`.

## 3. Remaining Blockers Before Production Scale
1. **Configure GCS private bucket (`GCS_BUCKET_NAME`)** and set `ALLOW_LOCAL_STORAGE_FALLBACK=false` in production so uploaded PDFs are durable across container restarts.
2. **Add versioned Drizzle migrations (`drizzle/`)** before introducing additive Stage 2 schema changes.
3. **Add automated CI test suite** (auth-protected route tests, CRUD persistence, cross-user isolation) so regressions are caught automatically.
4. **Optional connector credentials** (`CROSSREF_MAILTO`, `OPENALEX_MAILTO`, `SEMANTIC_SCHOLAR_API_KEY`, `NCBI_API_KEY`) for higher external scholarly throughput.

## 4. Stage 2 Readiness Assessment
**Ready for Stage 2** (advanced RAG evaluation, retrieval tuning, and verification workflows) on the verified foundation of healthy PostgreSQL (`33` tables, `pgvector` + `pg_trgm`), working Firebase Auth guards, hardened CORS/headers/rate limits, reliable error mapping, and clean build/typecheck. Resolve GCS durability and migration versioning before any production launch or destructive schema evolution.
