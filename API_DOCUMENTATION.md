# NAROKA MIND — API Documentation

> **Base URL:** `/api` (served on port `3000`)  
> **Authentication:** `Authorization: Bearer <Firebase ID Token>` required on all protected endpoints (`401 Unauthorized` when missing or invalid).  
> **Rate Limit:** Global sliding window of `180 req/min` per IP on `/api/*` (`/api/health` exempt). Response headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` on `429`.  
> **CORS Policy:** Strict same-origin + optional `APP_URL` allowlist. No wildcard `*`. Untrusted cross-origin preflights return `403`.  
> **Error Format:** `{ "error": string, "retryable"?: boolean }`

## 1. Health Endpoint (Public)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Returns service status (`200` healthy / `503` degraded), DB latency, live table count, pool metrics, circuit breaker snapshot, and job queue state. |

## 2. Core Workspace Router (`/api` — `src/server/routes.ts`)
- **Account & Profile:** `GET /me`, `PUT /profile`, `GET /export`, `DELETE /account-data`, `GET /dashboard`
- **Collections:** `GET /collections`, `POST /collections`, `DELETE /collections/:id`
- **Storage & Uploads:** `GET /storage/usage`, `POST /documents/resumable/init`, `POST /documents/resumable/complete`, `POST /documents/upload`
- **Documents:** `GET /documents`, `GET /documents/:id`, `GET /documents/:id/pages`, `GET /documents/:id/storage`, `GET /documents/:id/download`, `PATCH /documents/:id` (rejects empty body, invalidates document caches), `POST /documents/:id/reprocess`, `DELETE /documents/:id` (DB-first delete + logged storage cleanup), `POST /documents/:id/simplify`, `POST /documents/:id/explain-section`, `PATCH /documents/:id/review`
- **Conversations & Chat:** `GET /conversations`, `POST /conversations`, `GET /conversations/:id`, `POST /conversations/:id/messages`, `POST /conversations/:id/messages/stream` (SSE), `DELETE /conversations/:id`
- **Comparisons:** `GET /comparisons`, `POST /comparisons`, `PATCH /comparisons/:id/review`, `DELETE /comparisons/:id`
- **Research Gaps:** `GET /gaps`, `POST /gaps/discover`, `PATCH /gaps/:id/status`, `DELETE /gaps/:id`
- **Insights:** `GET /insights`, `POST /insights`, `DELETE /insights/:id`
- **Knowledge & Evolution:** `GET /knowledge-graph`, `GET /evolution`, `POST /evolution/projections`
- **Learning:** `GET /learning/:documentId`, `PUT /learning/:documentId`, `POST /learning/:documentId/quiz`, `POST /learning/:documentId/quiz-attempt`

## 3. RAG Router (`/api/rag` — `src/server/rag/routes.ts`)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/rag/status` | RAG configuration, embedding availability, and user indexing summary |
| `POST` | `/api/rag/retrieve` | Hybrid retrieval (`pgvector` + FTS + trigram + RRF) |
| `POST` | `/api/rag/ask` | Evidence-grounded RAG question answering |
| `GET` | `/api/rag/documents/:id/sections` | Indexed sections for a user-owned document |
| `POST` | `/api/rag/documents/:id/reindex` | Re-chunk and re-index a document |
| `POST` | `/api/rag/eval/run` | Execute RAG retrieval/grounding evaluation |

## 4. Evidence Verification Router (`/api/verification` — `src/server/verification/routes.ts`)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/verification/domains` | List supported multidisciplinary verification domains |
| `GET` | `/api/verification/:documentId` | Fetch latest verification run & claims for a document |
| `GET` | `/api/verification/:documentId/history` | List historical verification runs for a document |
| `POST` | `/api/verification/:documentId/run` | Extract claims, retrieve evidence, verify quotes, and persist run |

## 5. UnderstandX Router (`/api/understandx` — `src/server/understandx/routes.ts`)
- **Meta & Validation:** `GET /languages`, `POST /validate`
- **Preferences:** `GET /preferences`, `PUT /preferences`, `POST /preferences/reset`
- **Teaching:** `POST /explain`, `POST /explain/stream` (SSE), `POST /follow-up`, `POST /re-explain`, `POST /translate`
- **Assessments:** `POST /generate-quiz`, `POST /evaluate-answer`
- **History:** `GET /history`, `GET /sessions/:id`, `PATCH /messages/:id/save`, `DELETE /sessions/:id`, `DELETE /history`

## 6. Article Generator Router (`/api/articles` — `src/server/articleGenerator/routes.ts`)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/articles/workflows` | List user workflows |
| `GET` | `/api/articles/importable-sources` | List user documents importable as workflow evidence |
| `POST` | `/api/articles/workflows` | Start multi-agent article workflow |
| `GET` | `/api/articles/workflows/:id` | Fetch workflow, evidence, drafts, claims, reviews, logs |
| `POST` | `/api/articles/workflows/:id/cancel` | Cancel running workflow |
| `POST` | `/api/articles/workflows/:id/human-review` | Submit human approval/rejection decision |
| `DELETE` | `/api/articles/workflows/:id` | Delete workflow and cascaded artifacts |

## 7. Scholarly Connectors Router (`/api/integrations` — `src/server/connectors/routes.ts`)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/integrations/connectors` | List available scholarly connectors |
| `GET` | `/api/integrations/health` | Check connector reachability & configuration |
| `GET` | `/api/integrations/search` | Search external scholarly databases |
| `GET` | `/api/integrations/doi` | Resolve metadata by DOI |
| `POST` | `/api/integrations/save-insight` | Save external scholarly finding to `saved_insights` |

## 8. Studio Tools Router (`/api/studio` — `src/server/studio/routes.ts`)
| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/studio/web-search` | Grounded web search query |
| `POST` | `/api/studio/transcribe-audio` | Multipart audio upload (`audio`) transcription |
| `POST` | `/api/studio/analyze-file` | Multipart file upload (`file`) analysis |
| `POST` | `/api/studio/semantic-match` | Multipart media upload (`media`) semantic matching |

## 9. Performance & Evaluation Router (`/api/perf` — `src/server/perf/routes.ts`)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/perf/metrics` | Latency, cache, and telemetry metrics summary |
| `GET` | `/api/perf/jobs` | List background jobs for the authenticated user |
| `POST` | `/api/perf/jobs` | Enqueue supported background job |
| `POST` | `/api/perf/jobs/:jobUid/cancel` | Cancel a queued/running job |
| `GET` | `/api/perf/eval/runs` | List stored evaluation runs |
| `POST` | `/api/perf/eval/run` | Trigger evaluation run |

## 10. Common HTTP Status Codes
- `200` / `201` / `204` — Success
- `400` — Validation failure, empty PATCH body, or invalid foreign-key reference
- `401` — Missing or invalid Firebase ID token
- `403` — Disallowed CORS preflight or forbidden resource
- `404` — Missing resource or unknown `/api/*` route
- `409` — Unique constraint conflict (e.g., duplicate document hash) or retryable serialization conflict
- `413` — Request payload exceeds `4mb` JSON limit or upload limit
- `429` — Rate limit exceeded (includes `Retry-After`)
- `503` / `504` — Transient database unavailability or query timeout (`retryable: true`)
