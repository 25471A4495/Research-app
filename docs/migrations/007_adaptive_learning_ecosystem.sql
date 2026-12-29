-- NAROKA MIND — Stage 7: Adaptive Learning & Concept Simplification Ecosystem
-- Idempotent migration awaiting SQL_ADMIN execution (runtime persists cleanly in saved_insights until applied).

CREATE TABLE IF NOT EXISTS learner_profiles (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  knowledge_level TEXT NOT NULL DEFAULT 'beginner' CHECK (knowledge_level IN ('beginner', 'intermediate', 'advanced')),
  academic_domain TEXT NOT NULL DEFAULT 'interdisciplinary',
  preferred_language TEXT NOT NULL DEFAULT 'en',
  script_mode TEXT NOT NULL DEFAULT 'native' CHECK (script_mode IN ('native', 'transliteration', 'mixed')),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS adaptive_learning_sessions (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  topic TEXT NOT NULL DEFAULT '',
  knowledge_level TEXT NOT NULL DEFAULT 'beginner' CHECK (knowledge_level IN ('beginner', 'intermediate', 'advanced')),
  discipline_id TEXT NOT NULL DEFAULT 'interdisciplinary',
  document_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  language TEXT NOT NULL DEFAULT 'en',
  script_mode TEXT NOT NULL DEFAULT 'native',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_adaptive_sessions_user ON adaptive_learning_sessions(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS adaptive_learning_messages (
  id UUID PRIMARY KEY,
  session_id UUID NOT NULL REFERENCES adaptive_learning_sessions(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  intent TEXT NOT NULL DEFAULT 'explain',
  content TEXT NOT NULL,
  knowledge_level TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_concepts JSONB NOT NULL DEFAULT '[]'::jsonb,
  terminology JSONB NOT NULL DEFAULT '[]'::jsonb,
  practical_example TEXT NOT NULL DEFAULT '',
  follow_up_prompts JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_adaptive_messages_session ON adaptive_learning_messages(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS concept_simplifications (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  concept TEXT NOT NULL,
  knowledge_level TEXT NOT NULL CHECK (knowledge_level IN ('beginner', 'intermediate', 'advanced')),
  discipline_id TEXT NOT NULL DEFAULT 'interdisciplinary',
  language TEXT NOT NULL DEFAULT 'en',
  script_mode TEXT NOT NULL DEFAULT 'native',
  document_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload JSONB NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_concept_simplifications_user ON concept_simplifications(user_id, created_at DESC);
