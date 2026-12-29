-- =============================================================================
-- NAROKA MIND — Migration 009: Add missing documents.primary_discipline column
--
-- Confirmed mismatch on cloud_sql_production_database (2026-12-28):
--   - telemetry_events error: stage=documents err=Error code=42703 status=500
--   - /api/health: dashboardSchemaOk=false, missingDashboardColumnCount=1
--   - Expected (src/db/schema.ts & cloud_sql_development_database):
--       text NOT NULL DEFAULT 'interdisciplinary'
--   - Actual (cloud_sql_production_database): column absent
--
-- SAFETY:
--   - Strictly additive, idempotent, zero downtime, zero data loss.
--   - Preserves all existing rows; existing rows receive 'interdisciplinary'.
--   - Must be executed by table owner role (ai_studio_admin).
-- =============================================================================

ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS primary_discipline text NOT NULL DEFAULT 'interdisciplinary';
