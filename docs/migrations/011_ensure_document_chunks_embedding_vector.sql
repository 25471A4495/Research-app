-- =============================================================================
-- NAROKA MIND — Migration 011: Ensure document_chunks.embedding_vector & RAG v2 columns
--
-- Confirmed production failure (SQLSTATE 42703):
--   ERROR: column "embedding_vector" of relation "document_chunks" does not exist
--   Affected uploads:
--     - JPharmBioallSci4184-3589714_095817.pdf
--     - INDIANAGRICULTUREPRESENTFUTURE-DrSanjayManocha___Shodhsamita.pdf
--
-- Expected (src/db/schema.ts & cloud_sql_development_database):
--   - Extension: vector (pgvector >= 0.8.x recommended; vector(3072))
--   - Column: public.document_chunks.embedding_vector vector(3072) NULL
--   - Embedding model: gemini-embedding-2 (3072 dimensions)
--
-- SAFETY:
--   - Strictly additive, forward-only, idempotent, zero downtime, zero data loss.
--   - Does NOT drop tables, truncate rows, delete documents, or overwrite vectors.
--   - Preserves all primary keys, foreign keys, collections, and ownership data.
--   - Backfills embedding_vector ONLY where embedding_vector IS NULL and the
--     existing JSONB embedding is a valid 3072-element array.
--   - Must be executed by the table owner / DB admin role (e.g. ai_studio_admin)
--     with permission to run CREATE EXTENSION vector and ALTER TABLE.
-- =============================================================================

-- 1. Ensure pgvector extension is installed (requires database owner / superuser privilege)
CREATE EXTENSION IF NOT EXISTS vector;

-- 2. Ensure RAG v2 columns exist on public.document_chunks (idempotent, matches src/db/schema.ts)
ALTER TABLE public.document_chunks
  ADD COLUMN IF NOT EXISTS section_id integer,
  ADD COLUMN IF NOT EXISTS section_name text NOT NULL DEFAULT 'Document Body',
  ADD COLUMN IF NOT EXISTS canonical_section text NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS parent_chunk_id integer,
  ADD COLUMN IF NOT EXISTS chunk_level text NOT NULL DEFAULT 'child',
  ADD COLUMN IF NOT EXISTS chunk_type text NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS page_end integer,
  ADD COLUMN IF NOT EXISTS content_hash text,
  ADD COLUMN IF NOT EXISTS token_estimate integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS embedding_model text,
  ADD COLUMN IF NOT EXISTS embedding_dims integer,
  ADD COLUMN IF NOT EXISTS embedding_vector vector(3072),
  ADD COLUMN IF NOT EXISTS embedding_updated_at timestamp without time zone;

-- 3. Ensure FK constraint on section_id exists if document_sections table is present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'document_sections'
  ) AND NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.document_chunks'::regclass
      AND conname = 'document_chunks_section_id_document_sections_id_fk'
  ) THEN
    ALTER TABLE public.document_chunks
      ADD CONSTRAINT document_chunks_section_id_document_sections_id_fk
      FOREIGN KEY (section_id) REFERENCES public.document_sections(id) ON DELETE SET NULL;
  END IF;
END $$;

-- 4. Non-destructive backfill: copy valid 3072-dim JSONB embeddings into embedding_vector
--    ONLY where embedding_vector IS NULL. Never overwrites existing vectors.
UPDATE public.document_chunks
SET embedding_vector = (
  SELECT ('[' || string_agg(elem, ',') || ']')::vector(3072)
  FROM jsonb_array_elements_text(embedding) AS elem
)
WHERE embedding_vector IS NULL
  AND embedding IS NOT NULL
  AND jsonb_typeof(embedding) = 'array'
  AND jsonb_array_length(embedding) = 3072;

-- 5. Safe idempotent partial index accelerating user-scoped child-chunk vector lookups
--    (Matches docs/migrations/002_rag_retrieval_indexes.sql; exact scan used for vector(3072)
--     because pgvector 0.8.x caps float32 HNSW/IVFFlat at 2,000 dimensions.)
CREATE INDEX IF NOT EXISTS idx_chunks_pgvec_child
  ON public.document_chunks (user_id, document_id)
  WHERE embedding_vector IS NOT NULL AND chunk_level = 'child';

CREATE INDEX IF NOT EXISTS idx_chunks_user_doc_sec
  ON public.document_chunks (user_id, document_id, canonical_section);

CREATE INDEX IF NOT EXISTS idx_chunks_parent
  ON public.document_chunks (document_id, parent_chunk_id);

CREATE INDEX IF NOT EXISTS idx_chunks_user_level
  ON public.document_chunks (user_id, chunk_level);
