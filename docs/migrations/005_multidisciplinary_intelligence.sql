-- Stage 5: Universal Multidisciplinary Scientific Intelligence Engine
-- Idempotent migration ready for execution by table-owner / SQL_ADMIN role.
-- Runtime currently persists safely in existing `documents` discipline columns,
-- `saved_insights`, and `paper_comparisons` tables so zero downtime occurs before DDL.

CREATE TABLE IF NOT EXISTS domain_classifications (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  primary_domain TEXT NOT NULL,
  secondary_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  subdisciplines JSONB NOT NULL DEFAULT '[]'::jsonb,
  multi_label_scores JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence REAL NOT NULL DEFAULT 0.0,
  uncertainty_note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'ai_classified', -- ai_classified | user_corrected | heuristic
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_domain_class_user_domain
  ON domain_classifications(user_id, primary_domain);

CREATE TABLE IF NOT EXISTS domain_classification_history (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  previous_primary_domain TEXT,
  new_primary_domain TEXT NOT NULL,
  previous_secondary_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  new_secondary_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  changed_by TEXT NOT NULL DEFAULT 'ai', -- ai | user
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_domain_class_hist_doc
  ON domain_classification_history(user_id, document_id, created_at DESC);

CREATE TABLE IF NOT EXISTS domain_analysis_templates (
  id SERIAL PRIMARY KEY,
  family_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  extraction_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  relevant_terminology JSONB NOT NULL DEFAULT '[]'::jsonb,
  expected_methodologies JSONB NOT NULL DEFAULT '[]'::jsonb,
  evaluation_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
  domain_limitations JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_requirements JSONB NOT NULL DEFAULT '[]'::jsonb,
  safety_notice TEXT NOT NULL DEFAULT '',
  updated_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS domain_analyses (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  domain_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  evidence_type TEXT NOT NULL DEFAULT 'not_specified',
  structured_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  parsed_artifacts JSONB NOT NULL DEFAULT '{}'::jsonb,
  safety_notice TEXT NOT NULL DEFAULT '',
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  rag_engine_used TEXT NOT NULL DEFAULT 'rag_v2_hybrid_rrf',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, document_id)
);

CREATE INDEX IF NOT EXISTS idx_domain_analyses_user
  ON domain_analyses(user_id, domain_id);

CREATE TABLE IF NOT EXISTS cross_domain_syntheses (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  document_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  domains_involved JSONB NOT NULL DEFAULT '[]'::jsonb,
  synthesis_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cross_domain_user
  ON cross_domain_syntheses(user_id, created_at DESC);
