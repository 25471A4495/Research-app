import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthRequest } from '../../../middleware/auth.ts';
import { classifyApiError } from '../../integration/contracts.ts';
import {
  buildExecutionPlan,
  cancelOrchestratorTask,
  createOrchestratorTask,
  decideTaskApproval,
  deleteOrchestratorTask,
  getOrchestratorQueueStats,
  getUserTask,
  listUserTasks,
  retryOrchestratorTask,
} from './centralOrchestrator.ts';
import { AGENT_CATALOG, AGENT_TASK_STATUSES, CreateOrchestratorTaskSchema } from './protocol.ts';
import { RESEARCH_AGENT_TOOLS, runDynamicResearchAgent } from './dynamicAgent.ts';

export const agentOrchestratorRouter = Router();
agentOrchestratorRouter.use(requireAuth);

const rateBuckets = new Map<number, number[]>();
function checkAgentRateLimit(userId: number, res: Response): boolean {
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxReqs = 30;
  const recent = (rateBuckets.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxReqs) {
    res.status(429).json({
      error: 'Too many agent orchestration requests. Please wait a moment before submitting another.',
      code: 'RATE_LIMITED',
      category: 'rate_limit',
      retryable: true,
    });
    return false;
  }
  recent.push(now);
  rateBuckets.set(userId, recent);
  return true;
}

const TaskIdParamSchema = z.string().regex(/^agt_[a-f0-9]{14}$/, 'Invalid task identifier.');

function sendError(res: Response, err: unknown, statusHint?: number) {
  const classified = classifyApiError(err, statusHint);
  res.status(classified.status).json({
    error: classified.error,
    code: classified.code,
    category: classified.category,
    retryable: classified.retryable,
    requestId: classified.requestId,
  });
}

// GET /api/agent-orchestrator/agents — catalog of all 9 specialized agents & live queue snapshot
agentOrchestratorRouter.get('/agents', (_req, res) => {
  res.json({
    agents: AGENT_CATALOG,
    queue: getOrchestratorQueueStats(),
  });
});

// GET /api/agent-orchestrator/tools — dynamic Gemini function-calling tool schemas
agentOrchestratorRouter.get('/tools', (_req, res) => {
  res.json({
    tools: RESEARCH_AGENT_TOOLS.map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
  });
});

const DynamicAgentRunSchema = z.object({
  prompt: z.string().trim().min(3, 'Enter a research prompt of at least 3 characters.').max(2000),
  documentIds: z.array(z.number().int().positive()).max(12).optional(),
});

// POST /api/agent-orchestrator/run — run autonomous Gemini function-calling Research Agent
agentOrchestratorRouter.post('/run', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkAgentRateLimit(userId, res)) return;

  const parsed = DynamicAgentRunSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid dynamic agent request payload.' });
    return;
  }

  try {
    const result = await runDynamicResearchAgent({
      userId,
      prompt: parsed.data.prompt,
      documentIds: parsed.data.documentIds,
    });
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/agent-orchestrator/plan — preview execution plan & approval gates (zero cost)
agentOrchestratorRouter.post('/plan', (req: AuthRequest, res) => {
  const parsed = CreateOrchestratorTaskSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid plan request payload.' });
    return;
  }
  try {
    res.json({ plan: buildExecutionPlan(parsed.data) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// POST /api/agent-orchestrator/tasks — create and queue orchestrated workflow
agentOrchestratorRouter.post('/tasks', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkAgentRateLimit(userId, res)) return;

  const parsed = CreateOrchestratorTaskSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid task request payload.' });
    return;
  }

  try {
    const result = await createOrchestratorTask({ userId, input: parsed.data });
    res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/agent-orchestrator/tasks — list authenticated user's tasks & status summary
agentOrchestratorRouter.get('/tasks', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const statusFilter = typeof req.query.status === 'string' && (AGENT_TASK_STATUSES as readonly string[]).includes(req.query.status)
    ? req.query.status
    : null;

  try {
    const all = await listUserTasks(userId, 50);
    const counts = {
      total: all.length,
      active: all.filter((t) => t.status === 'queued' || t.status === 'planning' || t.status === 'running').length,
      awaitingApproval: all.filter((t) => t.status === 'awaiting_approval').length,
      completed: all.filter((t) => t.status === 'completed').length,
      failed: all.filter((t) => t.status === 'failed').length,
      cancelled: all.filter((t) => t.status === 'cancelled').length,
    };
    const tasks = statusFilter ? all.filter((t) => t.status === statusFilter) : all;
    res.json({ tasks, counts, queue: getOrchestratorQueueStats() });
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/agent-orchestrator/tasks/:taskId — full trace, step responses, citations, audit log
agentOrchestratorRouter.get('/tasks/:taskId', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const idCheck = TaskIdParamSchema.safeParse(req.params.taskId);
  if (!idCheck.success) {
    res.status(400).json({ error: 'Invalid task identifier.' });
    return;
  }
  try {
    const task = await getUserTask(userId, idCheck.data);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ task });
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/agent-orchestrator/tasks/:taskId/cancel
agentOrchestratorRouter.post('/tasks/:taskId/cancel', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const idCheck = TaskIdParamSchema.safeParse(req.params.taskId);
  if (!idCheck.success) {
    res.status(400).json({ error: 'Invalid task identifier.' });
    return;
  }
  try {
    const task = await cancelOrchestratorTask(userId, idCheck.data);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ task });
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/agent-orchestrator/tasks/:taskId/retry
agentOrchestratorRouter.post('/tasks/:taskId/retry', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkAgentRateLimit(userId, res)) return;

  const idCheck = TaskIdParamSchema.safeParse(req.params.taskId);
  if (!idCheck.success) {
    res.status(400).json({ error: 'Invalid task identifier.' });
    return;
  }
  try {
    const task = await retryOrchestratorTask(userId, idCheck.data);
    if (!task) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ task });
  } catch (err) {
    sendError(res, err, 400);
  }
});

// POST /api/agent-orchestrator/tasks/:taskId/approve
agentOrchestratorRouter.post('/tasks/:taskId/approve', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const idCheck = TaskIdParamSchema.safeParse(req.params.taskId);
  if (!idCheck.success) {
    res.status(400).json({ error: 'Invalid task identifier.' });
    return;
  }
  const bodyCheck = z
    .object({
      decision: z.enum(['approved', 'rejected']),
      note: z.string().trim().max(300).optional(),
    })
    .safeParse(req.body ?? {});
  if (!bodyCheck.success) {
    res.status(400).json({ error: 'Decision must be "approved" or "rejected".' });
    return;
  }
  try {
    const task = await decideTaskApproval(userId, idCheck.data, bodyCheck.data.decision, bodyCheck.data.note);
    if (!task) {
      res.status(404).json({ error: 'Pending approval gate not found for this task.' });
      return;
    }
    res.json({ task });
  } catch (err) {
    sendError(res, err);
  }
});

// DELETE /api/agent-orchestrator/tasks/:taskId
agentOrchestratorRouter.delete('/tasks/:taskId', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const idCheck = TaskIdParamSchema.safeParse(req.params.taskId);
  if (!idCheck.success) {
    res.status(400).json({ error: 'Invalid task identifier.' });
    return;
  }
  try {
    const deleted = await deleteOrchestratorTask(userId, idCheck.data);
    if (!deleted) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});
