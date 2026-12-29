-- =============================================================================
-- NAROKA MIND — Stage 4: Deep Learning & Machine Learning Intelligence Engine
-- Migration: 004_ml_intelligence_engine.sql
--
-- SAFETY: Fully additive and idempotent. Safe to run repeatedly.
-- NOTE: Requires PostgreSQL table-owner / SQL_ADMIN privilege to apply DDL.
-- Runtime fallback: NAROKA MIND persists validated ML Intelligence profiles
-- inside existing PostgreSQL tables (saved_insights with category =
-- 'ml_intelligence_profile' and paper_comparisons with title prefix 'MLCOMP::')
-- so every Stage 4 workflow persists immediately without blocking on owner DDL.
-- =============================================================================

CREATE TABLE IF NOT EXISTS ml_intelligence_profiles (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  schema_version text NOT NULL DEFAULT '1.0',
  architectures jsonb NOT NULL DEFAULT '[]'::jsonb,
  algorithms jsonb NOT NULL DEFAULT '[]'::jsonb,
  datasets jsonb NOT NULL DEFAULT '[]'::jsonb,
  hyperparameters jsonb NOT NULL DEFAULT '[]'::jsonb,
  experiments jsonb NOT NULL DEFAULT '{}'::jsonb,
  metrics jsonb NOT NULL DEFAULT '[]'::jsonb,
  reproducibility jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_citations jsonb NOT NULL DEFAULT '[]'::jsonb,
  model_used text NOT NULL DEFAULT 'gemini-helium',
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (user_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_ml_profiles_user_doc
  ON ml_intelligence_profiles (user_id, document_id);

CREATE TABLE IF NOT EXISTS ml_model_comparisons (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  document_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  comparison_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  fairness_status text NOT NULL DEFAULT 'caution', -- fair | partial | incompatible
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ml_comparisons_user
  ON ml_model_comparisons (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ml_reproducibility_assessments (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id integer NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  classification text NOT NULL DEFAULT 'not_reported', -- sufficiently_documented | partially_documented | insufficiently_documented | not_reported
  criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ml_repro_user_doc
  ON ml_reproducibility_assessments (user_id, document_id);
