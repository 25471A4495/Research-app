-- =============================================================================
-- NAROKA MIND — Stage 3: Evidence Verification & Scientific Intelligence Engine
-- Migration: 003_evidence_intelligence_engine.sql
--
-- SAFETY: Fully additive and idempotent. Safe to run repeatedly.
-- NOTE: Requires PostgreSQL table-owner / SQL_ADMIN privilege to apply DDL.
-- Runtime fallback: NAROKA MIND persists all Stage 3 fields immediately inside
-- existing JSONB columns / tables (evidence_verification_runs,
-- evidence_verification_claims, paper_comparisons, research_gaps) so no feature
-- is blocked waiting for owner-role DDL execution.
-- =============================================================================

-- 1. Additive columns on existing verification tables
ALTER TABLE IF EXISTS evidence_verification_runs
  ADD COLUMN IF NOT EXISTS conflicting_evidence_count integer NOT NULL DEFAULT 0;

ALTER TABLE IF EXISTS evidence_verification_claims
  ADD COLUMN IF NOT EXISTS epistemic_type text NOT NULL DEFAULT 'demonstrated_finding',
  ADD COLUMN IF NOT EXISTS quality_assessment jsonb;

CREATE INDEX IF NOT EXISTS idx_ev_claims_epistemic
  ON evidence_verification_claims (user_id, epistemic_type);

-- 2. Normalized cross-paper evidence synthesis runs
CREATE TABLE IF NOT EXISTS evidence_synthesis_runs (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  document_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  domain text NOT NULL DEFAULT 'interdisciplinary',
  synthesis_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_distribution jsonb NOT NULL DEFAULT '{}'::jsonb,
  contradiction_count integer NOT NULL DEFAULT 0,
  gap_count integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ev_synthesis_user
  ON evidence_synthesis_runs (user_id, created_at DESC);

-- 3. Normalized claim-to-evidence links (supporting / contradicting / qualifying)
CREATE TABLE IF NOT EXISTS claim_evidence_links (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claim_row_id integer NOT NULL REFERENCES evidence_verification_claims(id) ON DELETE CASCADE,
  document_id integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_id integer REFERENCES document_chunks(id) ON DELETE SET NULL,
  page_number integer NOT NULL,
  paper_section text NOT NULL DEFAULT 'Document Body',
  stance text NOT NULL DEFAULT 'supporting', -- supporting | contradicting | qualifying | context
  quote text NOT NULL,
  quote_verified boolean NOT NULL DEFAULT false,
  retrieval_score_bps integer NOT NULL DEFAULT 0,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_claim_ev_links_claim
  ON claim_evidence_links (claim_row_id);
CREATE INDEX IF NOT EXISTS idx_claim_ev_links_user_doc
  ON claim_evidence_links (user_id, document_id);

-- 4. Normalized intra-paper and cross-paper contradiction links
CREATE TABLE IF NOT EXISTS contradiction_links (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  synthesis_run_id integer REFERENCES evidence_synthesis_runs(id) ON DELETE CASCADE,
  verification_run_id integer REFERENCES evidence_verification_runs(id) ON DELETE CASCADE,
  document_id_a integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_a integer,
  section_a text NOT NULL DEFAULT 'Document Body',
  statement_a text NOT NULL,
  document_id_b integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_b integer,
  section_b text NOT NULL DEFAULT 'Document Body',
  statement_b text NOT NULL,
  classification text NOT NULL DEFAULT 'context_difference', -- true_contradiction | context_difference
  disagreement_axis text NOT NULL DEFAULT 'outcome', -- outcome | conclusion | dataset | methodology | population | metric | condition
  severity text NOT NULL DEFAULT 'medium', -- high | medium | low
  explanation text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_contradiction_links_user
  ON contradiction_links (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contradiction_links_docs
  ON contradiction_links (document_id_a, document_id_b);
