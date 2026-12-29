# NAROKA MIND — Database Schema Inventory

> **Engine:** PostgreSQL (Cloud SQL) via Drizzle ORM (`src/db/schema.ts`)  
> **Verified Live Table Count:** `33` base tables in schema `public`  
> **Verified Live Extensions:** `pg_trgm 1.6`, `plpgsql 1.0`, `vector 0.8.7` (`pgvector`)  
> **Connection Pool:** `src/db/index.ts` (`DB_POOL_MAX` default `10`, `connectionTimeoutMillis: 15000`, `idleTimeoutMillis: 30000`, `statement_timeout: 30000`, `query_timeout: 30000`)

## 1. Error Mapping Contract (`mapDbError`)
Database errors are translated without leaking SQL internals:
- `23505` (unique violation) → `409 Conflict` (`retryable: false`)
- `23503` (foreign-key violation) → `400 Bad Request` (`retryable: false`)
- `22P02`, `23502`, `22001` (invalid input / not-null / length) → `400 Bad Request` (`retryable: false`)
- `40001`, `40P01` (serialization conflict / deadlock) → `409 Conflict` (`retryable: true`)
- `42501` (DB permission) → `503 Service Unavailable` (`retryable: false`)
- `57014` (statement timeout) → `504 Gateway Timeout` (`retryable: true`)
- `57P01–57P03`, `53300`, `08000/08003/08006`, network errors (`ECONNREFUSED`, `ETIMEDOUT`, `ENOTFOUND`, `ECONNRESET`) → `503 Service Unavailable` (`retryable: true`)

## 2. Complete Table Catalog (33 Tables)

### A. Core Accounts & Research Workspace (15 Tables)
| Table | Ownership / Key FKs | Notable Constraints & Indexes |
| --- | --- | --- |
| `users` | Root identity | `uid` UNIQUE (Firebase UID) |
| `user_profiles` | `user_id → users.id` (CASCADE) | `user_id` UNIQUE |
| `research_collections` | `user_id → users.id` (CASCADE) | `idx_collections_user` |
| `documents` | `user_id → users.id` (CASCADE), `collection_id → research_collections.id` (SET NULL) | `uq_documents_user_hash` on `(user_id, file_hash)`, `idx_documents_status`, `idx_documents_user_status_upd`, `idx_documents_user_discipline` |
| `document_pages` | `document_id → documents.id` (CASCADE) | `idx_pages_doc (document_id, page_number)` |
| `document_sections` | `document_id → documents.id` (CASCADE), `user_id → users.id` (CASCADE) | `idx_doc_sections_doc`, `idx_doc_sections_user_doc`, `idx_doc_sections_user_type` |
| `document_chunks` | `document_id → documents.id` (CASCADE), `user_id → users.id` (CASCADE), `section_id → document_sections.id` (SET NULL) | `embedding_vector` (`vector(3072)`), `idx_chunks_user_doc`, `idx_chunks_user_doc_sec`, `idx_chunks_doc_hash`, `idx_chunks_parent`, `idx_chunks_user_level` |
| `analysis_results` | `document_id → documents.id` (CASCADE), `user_id → users.id` (CASCADE) | `document_id` UNIQUE, `idx_analysis_user` |
| `conversations` | `user_id → users.id` (CASCADE) | `idx_conversations_user` |
| `messages` | `conversation_id → conversations.id` (CASCADE) | `idx_messages_conv`, `idx_messages_conv_created` |
| `paper_comparisons` | `user_id → users.id` (CASCADE) | `idx_comparisons_user` |
| `research_gaps` | `user_id → users.id` (CASCADE) | `idx_gaps_user` |
| `saved_insights` | `user_id → users.id` (CASCADE), `document_id → documents.id` (SET NULL) | `idx_insights_user` |
| `learning_progress` | `user_id → users.id` (CASCADE), `document_id → documents.id` (CASCADE) | `uq_learning_user_doc (user_id, document_id)` |
| `activity_logs` | `user_id → users.id` (CASCADE), `document_id → documents.id` (SET NULL) | `idx_activity_user`, `idx_activity_user_created` |

### B. UnderstandX Multilingual Teaching Engine (4 Tables)
| Table | Ownership / Key FKs | Notable Constraints & Indexes |
| --- | --- | --- |
| `understandx_preferences` | `user_id → users.id` (CASCADE) | `user_id` UNIQUE |
| `understandx_sessions` | `user_id → users.id` (CASCADE), `document_id → documents.id` (SET NULL) | `idx_ux_sessions_user`, `idx_ux_sessions_user_upd` |
| `understandx_messages` | `session_id → understandx_sessions.id` (CASCADE), `user_id → users.id` (CASCADE) | `idx_ux_messages_session`, `idx_ux_messages_user`, `idx_ux_messages_sess_created`, `idx_ux_messages_user_saved` |
| `understandx_assessments` | `user_id → users.id` (CASCADE), `session_id` (SET NULL), `message_id` (SET NULL) | `idx_ux_assessments_user` |

### C. Telemetry, Background Jobs & Evaluation (3 Tables)
| Table | Ownership / Key FKs | Notable Constraints & Indexes |
| --- | --- | --- |
| `telemetry_events` | `user_id → users.id` (SET NULL) | `idx_telemetry_created`, `idx_telemetry_cat_created`, `idx_telemetry_user` |
| `background_jobs` | `user_id → users.id` (CASCADE), `document_id → documents.id` (SET NULL) | `job_uid` UNIQUE, `idx_jobs_user_status`, `idx_jobs_created` |
| `eval_runs` | `user_id → users.id` (SET NULL) | `idx_eval_runs_created` |

### D. Evidence-Backed Article Generator (7 Tables)
| Table | Ownership / Key FKs | Notable Constraints & Indexes |
| --- | --- | --- |
| `article_workflows` | `user_id → users.id` (CASCADE) | `idx_article_wf_user`, `idx_article_wf_user_created`, `idx_article_wf_status`, `idx_article_wf_idempotency` |
| `article_evidence` | `workflow_id → article_workflows.id` (CASCADE), `user_id → users.id` (CASCADE) | `idx_article_ev_workflow`, `idx_article_ev_user`, `idx_article_ev_wf_eid` |
| `article_drafts` | `workflow_id → article_workflows.id` (CASCADE), `user_id → users.id` (CASCADE) | `idx_article_drafts_wf`, `idx_article_drafts_user` |
| `article_claims` | `draft_id → article_drafts.id` (CASCADE), `workflow_id` (CASCADE), `user_id` (CASCADE) | `idx_article_claims_draft`, `idx_article_claims_wf`, `idx_article_claims_user` |
| `article_critic_reviews` | `workflow_id` (CASCADE), `draft_id` (CASCADE), `user_id` (CASCADE) | `idx_article_reviews_wf`, `idx_article_reviews_user` |
| `article_revisions` | `workflow_id` (CASCADE), `user_id` (CASCADE), `from_draft_id` (CASCADE), `to_draft_id` (CASCADE), `review_id` (SET NULL) | `idx_article_revisions_wf`, `idx_article_revisions_user` |
| `article_execution_logs` | `workflow_id` (CASCADE), `user_id` (CASCADE) | `idx_article_logs_wf`, `idx_article_logs_user`, `idx_article_logs_agent` |

### E. Evidence Verification Engine (2 Tables)
| Table | Ownership / Key FKs | Notable Constraints & Indexes |
| --- | --- | --- |
| `evidence_verification_runs` | `document_id → documents.id` (CASCADE), `user_id → users.id` (CASCADE), `analysis_id → analysis_results.id` (SET NULL) | `idx_ev_runs_user_doc`, `idx_ev_runs_doc` |
| `evidence_verification_claims` | `run_id → evidence_verification_runs.id` (CASCADE), `document_id` (CASCADE), `user_id` (CASCADE) | `uq_ev_claims_run_claim (run_id, claim_id)`, `idx_ev_claims_run`, `idx_ev_claims_user_doc`, `idx_ev_claims_status` |

### F. RAG Evidence & Configuration (2 Tables)
| Table | Ownership / Key FKs | Notable Constraints & Indexes |
| --- | --- | --- |
| `rag_evidence_refs` | `user_id → users.id` (CASCADE), `document_id → documents.id` (CASCADE), `conversation_id`/`message_id` (CASCADE), `chunk_id` (SET NULL) | `idx_rag_ev_message`, `idx_rag_ev_conv`, `idx_rag_ev_user_doc` |
| `rag_configs` | Configuration registry | `version` UNIQUE, `idx_rag_configs_active` |

## 3. Migrations Status
- **No `drizzle/` migration history directory is currently tracked in the repository.** Schema changes are currently managed directly via Drizzle schema definitions / push tooling.
- **Stage 1 Action:** No schema modifications or destructive migrations were performed; existing user records remain untouched.
- **Recommendation for Stage 2+:** Establish versioned SQL migration files (`drizzle-kit generate`) and backup verification before any additive column/index changes.
