# NAROKA MIND — Disaster Recovery & Operations Runbook

## 1. Database Backups (PostgreSQL / Cloud SQL)
- **Automated Provider Snapshots (Recommended Production Baseline):** Enable daily automated backups + Point-in-Time Recovery (PITR) on Cloud SQL with minimum 7-day retention.
- **On-Demand Logical Backup:**
  ```bash
  pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" -f "naroka-$(date +%Y%m%d-%H%M).dump"
  sha256sum "naroka-$(date +%Y%m%d-%H%M).dump" > "naroka-$(date +%Y%m%d-%H%M).dump.sha256"
  ```
- **Automated Restore-Integrity Check (Non-Destructive):**
  ```bash
  npx tsx scripts/backup_verify.ts
  ```
  Exports all 16 critical tables into a temporary directory, records SHA-256 checksums, reads back and verifies exact row counts + hashes, then cleans up temporary files.

## 2. Database Restore Procedure
1. Verify checksum: `sha256sum -c naroka-YYYYMMDD-HHMM.dump.sha256`.
2. Restore into a **staging database first** (never overwrite production blind):
   ```bash
   pg_restore --clean --if-exists --no-owner --no-acl -d "$STAGING_DATABASE_URL" naroka-YYYYMMDD-HHMM.dump
   ```
3. Verify baseline row counts (`users`, `documents`, `document_pages`, `document_chunks`, `saved_insights`) and run `GET /api/health`.
4. Cut over traffic only after read/write smoke tests pass.

## 3. File Storage Backups
- When `GCS_BUCKET_NAME` is configured, enable **Object Versioning** and **Soft Delete (7+ days)** on the private GCS bucket (`storage/uploads` local fallback is confined via `path.resolve` + trailing separator check).
- Never store public ACLs on user-uploaded PDFs.

## 4. Migration Workflow & Rollback (`docs/migrations/002`–`007`)
- Current runtime role (`SQL_USER`) lacks table-owner DDL rights (`42501`). Run staged idempotent migrations (`002`–`007`) as `SQL_ADMIN` inside a maintenance window after taking a `pg_dump` snapshot:
  1. `002_rag_retrieval_indexes.sql`
  2. `003_evidence_intelligence_engine.sql`
  3. `004_ml_intelligence_engine.sql`
  4. `005_multidisciplinary_intelligence.sql`
  5. `006_research_workspace_studio.sql`
  6. `007_adaptive_learning_ecosystem.sql`
- All migrations use `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` and make zero destructive drops. Rollback consists of restoring the pre-migration snapshot or dropping only newly added empty tables if unpopulated.

## 5. Incident Recovery Checklist
- **Health degradation:** Check `GET /api/health` (`database.ok`, `ragHealth.embeddingCoveragePct`, `circuitBreaker.state`, `memoryRssMb`, `queue`).
- **AI provider outage / rate limit:** Built-in `geminiCircuitBreaker` and retry/backoff degrade gracefully without corrupting persisted records.
- **Data integrity audit:** Verify zero orphaned chunks/pages and non-negative page numbers via SQL health checks.
