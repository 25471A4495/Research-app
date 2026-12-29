-- Stage 10 Reference Migration: Dedicated Multi-Agent Orchestrator Tables
-- Note: Runtime SQL_USER currently lacks DDL table-creation rights (42501).
-- Until SQL_ADMIN applies this migration, Stage 10 persists all orchestrator
-- tasks, step traces, approval gates, and audit logs inside existing
-- saved_insights (category = 'agent_task') and activity_logs with full
-- per-user isolation and zero schema blocking.

CREATE TABLE IF NOT EXISTS agent_orchestrator_tasks (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_hash TEXT NOT NULL,
  prompt TEXT NOT NULL,
  detected_intent TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  progress_percent INTEGER NOT NULL DEFAULT 0,
  current_stage TEXT NOT NULL DEFAULT 'queued',
  language TEXT NOT NULL DEFAULT 'en',
  script_mode TEXT NOT NULL DEFAULT 'native',
  domain TEXT NOT NULL DEFAULT 'interdisciplinary',
  tokens_used_est INTEGER NOT NULL DEFAULT 0,
  budget_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  steps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  conflicts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  approval_gate_json JSONB,
  final_synthesis_json JSONB,
  audit_log_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_user_status
  ON agent_orchestrator_tasks (user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_user_hash
  ON agent_orchestrator_tasks (user_id, request_hash);
