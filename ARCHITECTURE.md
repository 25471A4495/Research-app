# NAROKA MIND — System Architecture

> **Tagline:** *Beyond Papers. Into Intelligence.*  
> **Document Scope:** Stage 1 Foundation Baseline (verified against the live repository)

## 1. Architectural Pattern
NAROKA MIND is built as a **TypeScript modular monolith** served on a single Express + Vite runtime (port `3000`):

- **Frontend:** React 19, TypeScript, Vite 8, React Router v7, TanStack Query v5, Tailwind CSS v4, Recharts, Three.js, Sonner toasts.
- **Backend:** Express 4 running via `tsx server.ts`, mounting modular domain routers under `/api/*` and serving Vite middleware in development (or `dist/` static SPA in production).
- **Database:** PostgreSQL / Google Cloud SQL via `pg` connection pool and Drizzle ORM (`src/db/schema.ts`, `src/db/index.ts`), with `pgvector` (`0.8.7`) and `pg_trgm` (`1.6`) extensions active.
- **Authentication:** Firebase Authentication on the client (`src/context/AuthContext.tsx`) with server-side ID token verification (`src/middleware/auth.ts`, `src/lib/firebase-admin.ts`).
- **AI Engine:** Server-side `@google/genai` integration (`src/server/gemini.ts`) protected by a primary circuit breaker (`gemini_primary`), bounded concurrency queue, and request timeouts.
- **File Storage:** Google Cloud Storage private bucket adapter (`src/server/gcs.ts`) with controlled local-disk fallback (`storage/uploads`) when `GCS_BUCKET_NAME` is unset and `ALLOW_LOCAL_STORAGE_FALLBACK !== "false"`.

## 2. Request & Persistence Lifecycle

```text
React Page / Hook
  └─▶ src/services/api.ts (Axios client)
        ├─ Attaches Firebase ID token (Authorization: Bearer <token>)
        ├─ Retries idempotent GET requests (max 2x: 400ms, 1000ms) on 502/503/504/network loss
        ├─ Never auto-retries mutating requests (POST/PUT/PATCH/DELETE)
        └─ Surfaces structured ApiClientError { message, status, retryable }
              │
              ▼
Express Middleware Pipeline (server.ts)
  1. app.set('trust proxy', 1) & app.disable('x-powered-by')
  2. securityHeadersMiddleware (nosniff, Referrer-Policy, Permissions-Policy, COOP same-origin-allow-popups, conditional HSTS)
  3. strictApiCorsMiddleware (same-origin + optional APP_URL only; no wildcard *)
  4. globalApiRateLimiter (180 req/min per IP on /api/*; /api/health exempt)
  5. express.json({ limit: '4mb' })
  6. attachRequestContext (request ID & latency telemetry)
              │
              ▼
Domain Routers (/api/health, /api/perf, /api/understandx, /api/articles,
                /api/integrations, /api/studio, /api/verification, /api/rag, /api)
  ├─ requireAuth middleware verifies Firebase ID token & resolves internal users.id
  ├─ Zod schema validation on request bodies/params
  ├─ User-scoped Drizzle ORM queries (WHERE user_id = req.user.id)
  ├─ DB-first mutation ordering + cache invalidation (invalidateDocumentCaches / invalidateUserCaches)
  └─ mapDbError() translates PostgreSQL/connection failures to safe { error, retryable } HTTP responses
              │
              ▼
PostgreSQL (Cloud SQL) — 33 relational & vector tables
```

## 3. Frontend Module Map (`src/App.tsx`)
All authenticated routes use route-level code splitting (`React.lazy` + `Suspense`) wrapped in `ErrorBoundary` and `AppLayout`:

| Route | Component | Purpose |
| --- | --- | --- |
| `/` | `DashboardPage` | Workspace overview & recent activity |
| `/upload` | `UploadPage` | PDF ingestion & storage tracking |
| `/analysis` | `AnalysisPage` | Structured extraction, simplification, & evidence verification |
| `/chat` | `ChatPage` | RAG-grounded research Q&A with SSE streaming |
| `/understandx` | `UnderstandXPage` | Multilingual concept teaching & quizzes |
| `/compare` | `ComparePage` | Multi-paper comparison matrix |
| `/gaps` | `GapsPage` | Research gap discovery & verification status |
| `/article-generator` | `ArticleGeneratorPage` | Evidence-backed multi-agent drafting workflow |
| `/integrations` | `IntegrationsPage` | Scholarly connector search & DOI resolution |
| `/web-search` | `WebSearchPage` | Grounded web search studio tool |
| `/audio-lab` | `AudioTranscriptionPage` | Audio transcription studio tool |
| `/doc-analyzer` | `DocAnalyzerPage` | Ad-hoc file analyzer studio tool |
| `/smart-search` | `SmartSearchPage` | Media/semantic matching studio tool |
| `/3d-lab` | `ThreeDLabPage` | Interactive 3D visualization lab |
| `/graph` | `GraphPage` | Knowledge graph view |
| `/evolution` | `EvolutionPage` | Topic/literature evolution tracking |
| `/library` | `LibraryPage` | Collections, saved insights, & citation exports |
| `/learning` | `LearningPage` | Guided study notes & quiz attempts |
| `/performance` | `PerformancePage` | Telemetry, jobs, & evaluation runs |
| `/settings` | `SettingsPage` | Profile, theme, data export, & account reset |
| `/help` | `HelpPage` | Help & documentation |

## 4. Backend Domain Modules (`src/server/`)
- `routes.ts` — Core workspace CRUD, document ingestion/reprocess/delete, conversations (sync + SSE streaming), comparisons, gaps, insights, knowledge graph, evolution, learning progress, export.
- `rag/` — Section-aware hybrid retrieval (pgvector + PostgreSQL FTS + `pg_trgm`), RRF ranking, reindexing, evaluation.
- `verification/` — Scientific claim extraction, grounded evidence retrieval, quote overlap verification, contradiction detection.
- `understandx/` — Multilingual teaching engine, language/script preferences, sessions, saved explanations, quizzes.
- `articleGenerator/` — Multi-agent workflow (Researcher → EvidenceValidator → Writer → Critic → optional HumanReview).
- `connectors/` — Scholarly metadata search and DOI lookup adapters.
- `studio/` — Web search, audio transcription, file analysis, and semantic media matching.
- `perf/` — Request telemetry buffering, circuit breaker, background job recovery & queue, evaluation runner.
- `middleware/security.ts` — Security headers, strict non-wildcard CORS, global sliding-window rate limiter.
- `config/env.ts` — Non-secret startup configuration verification.

## 5. Graceful Shutdown & Operational Resilience
- Handles `SIGTERM` and `SIGINT` by closing HTTP intake, flushing buffered telemetry (`flushTelemetryBuffer()`), and cleanly closing the PostgreSQL pool (`closeDatabase()`), with a 10-second forced-exit guard.
- `recoverInterruptedJobs()` runs non-blocking at server startup to recover stuck background jobs.
- `server.ts` returns structured JSON for unknown `/api/*` paths (`404`) and malformed JSON/oversized payloads (`400`/`413`) instead of SPA HTML.
