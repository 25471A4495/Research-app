-- =============================================================================
-- NAROKA MIND — Migration 010: Research Paper Studio Tables
-- Strictly additive, idempotent, zero downtime, preserves all existing records.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.research_papers (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  domain text NOT NULL DEFAULT 'interdisciplinary',
  topic text NOT NULL DEFAULT '',
  objectives jsonb NOT NULL DEFAULT '[]'::jsonb,
  keywords jsonb NOT NULL DEFAULT '[]'::jsonb,
  paper_type text NOT NULL DEFAULT 'research_article',
  status text NOT NULL DEFAULT 'draft',
  citation_style text NOT NULL DEFAULT 'ieee',
  word_count integer NOT NULL DEFAULT 0,
  active_version integer NOT NULL DEFAULT 1,
  last_saved_at timestamp NOT NULL DEFAULT now(),
  save_kind text NOT NULL DEFAULT 'manual',
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rps_papers_user ON public.research_papers(user_id);
CREATE INDEX IF NOT EXISTS idx_rps_papers_user_upd ON public.research_papers(user_id, updated_at);

CREATE TABLE IF NOT EXISTS public.research_paper_sections (
  id serial PRIMARY KEY,
  paper_id integer NOT NULL REFERENCES public.research_papers(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  section_key text NOT NULL,
  heading text NOT NULL,
  content_html text NOT NULL DEFAULT '',
  content_text text NOT NULL DEFAULT '',
  section_order integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'empty',
  word_count integer NOT NULL DEFAULT 0,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rps_sections_paper_key ON public.research_paper_sections(paper_id, section_key);
CREATE INDEX IF NOT EXISTS idx_rps_sections_paper ON public.research_paper_sections(paper_id, section_order);
CREATE INDEX IF NOT EXISTS idx_rps_sections_user ON public.research_paper_sections(user_id);

CREATE TABLE IF NOT EXISTS public.research_paper_references (
  id serial PRIMARY KEY,
  paper_id integer NOT NULL REFERENCES public.research_papers(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  document_id integer REFERENCES public.documents(id) ON DELETE SET NULL,
  entry_type text NOT NULL DEFAULT 'article',
  title text NOT NULL,
  authors jsonb NOT NULL DEFAULT '[]'::jsonb,
  year integer,
  journal text NOT NULL DEFAULT '',
  volume text NOT NULL DEFAULT '',
  issue text NOT NULL DEFAULT '',
  pages text NOT NULL DEFAULT '',
  publisher text NOT NULL DEFAULT '',
  doi text NOT NULL DEFAULT '',
  url text NOT NULL DEFAULT '',
  abstract text NOT NULL DEFAULT '',
  cited_page_ref text NOT NULL DEFAULT '',
  citation_order integer NOT NULL DEFAULT 1,
  metadata_verified boolean NOT NULL DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rps_refs_paper ON public.research_paper_references(paper_id, citation_order);
CREATE INDEX IF NOT EXISTS idx_rps_refs_user ON public.research_paper_references(user_id);
CREATE INDEX IF NOT EXISTS idx_rps_refs_doc ON public.research_paper_references(document_id);

CREATE TABLE IF NOT EXISTS public.research_paper_citations (
  id serial PRIMARY KEY,
  paper_id integer NOT NULL REFERENCES public.research_papers(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reference_id integer NOT NULL REFERENCES public.research_paper_references(id) ON DELETE CASCADE,
  section_key text NOT NULL,
  document_id integer REFERENCES public.documents(id) ON DELETE SET NULL,
  page_number integer,
  excerpt text NOT NULL DEFAULT '',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rps_cites_paper ON public.research_paper_citations(paper_id);
CREATE INDEX IF NOT EXISTS idx_rps_cites_ref ON public.research_paper_citations(reference_id);
CREATE INDEX IF NOT EXISTS idx_rps_cites_user ON public.research_paper_citations(user_id);

CREATE TABLE IF NOT EXISTS public.research_paper_versions (
  id serial PRIMARY KEY,
  paper_id integer NOT NULL REFERENCES public.research_papers(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  version_number integer NOT NULL,
  title text NOT NULL,
  note text NOT NULL DEFAULT '',
  word_count integer NOT NULL DEFAULT 0,
  snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rps_versions_paper_num ON public.research_paper_versions(paper_id, version_number);
CREATE INDEX IF NOT EXISTS idx_rps_versions_paper ON public.research_paper_versions(paper_id, created_at);
CREATE INDEX IF NOT EXISTS idx_rps_versions_user ON public.research_paper_versions(user_id);
