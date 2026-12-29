-- =============================================================================
-- Migration 002: RAG v2 Full-Text, Trigram & Partial Vector Retrieval Indexes
-- Target: PostgreSQL >= 15 with pgvector 0.8.7 and pg_trgm 1.6
-- Safety: Strictly additive, idempotent (CREATE INDEX IF NOT EXISTS), zero data loss
-- =============================================================================

-- 1. GIN Full-Text Search index for English academic keyword retrieval
CREATE INDEX IF NOT EXISTS idx_chunks_content_fts
  ON document_chunks
  USING GIN (to_tsvector('english', content));

-- 2. GIN Trigram index for chemical formulas, abbreviations, typos & Romanized terms
CREATE INDEX IF NOT EXISTS idx_chunks_content_trgm
  ON document_chunks
  USING GIN (content gin_trgm_ops);

-- 3. Partial index accelerating user-scoped child-chunk vector lookups
CREATE INDEX IF NOT EXISTS idx_chunks_pgvec_child
  ON document_chunks (user_id, document_id)
  WHERE embedding_vector IS NOT NULL AND chunk_level = 'child';

-- Note on ANN Vector Index for vector(3072):
-- pgvector 0.8.x enforces a 2,000-dimension limit on HNSW and IVFFlat indexes
-- for standard 32-bit float `vector` columns. Exact cosine distance scan over
-- `embedding_vector` is fast and 100% recall-accurate for current corpus scale.
-- Scale-out path (>50k chunks): add a generated/stored `halfvec(3072)` column
-- with `USING hnsw (embedding_halfvec halfvec_cosine_ops)` (supports up to 4,000 dims).
