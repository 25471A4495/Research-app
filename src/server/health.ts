import { pingDatabase } from '../db/index.ts';
import { getRuntimeConfigSnapshot } from './config/env.ts';
import {
  createGcsStorageClient,
  getGcsConfig,
  resolveValidGcsBucketName,
  resolveValidGcsKeyFilename,
} from './gcs.ts';
import { getGeminiClient } from './gemini.ts';
import { sanitizeExternalError } from './connectors/httpClient.ts';
import { ALL_CONNECTOR_LIST } from './connectors/registry.ts';
import type { ServiceHealthReport } from './connectors/types.ts';

interface CachedHealthSnapshot {
  timestamp: number;
  reports: ServiceHealthReport[];
}

let cachedFullReport: CachedHealthSnapshot | null = null;
let cachedGeminiCheck: { timestamp: number; report: ServiceHealthReport } | null = null;

const FULL_CACHE_TTL_MS = 45_000;
const GEMINI_CACHE_TTL_MS = 5 * 60_000;

async function checkBackendApi(): Promise<ServiceHealthReport> {
  const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  return {
    id: 'backend_api',
    name: 'Backend API (Express)',
    category: 'core',
    configuration: 'Configured',
    status: 'Healthy',
    latencyMs: 0,
    checkedAt: new Date().toISOString(),
    details: `Uptime ${Math.round(process.uptime())}s · RSS ${memMb} MB`,
  };
}

async function checkPostgreSql(): Promise<ServiceHealthReport> {
  const cfg = getRuntimeConfigSnapshot();
  if (!cfg.databaseConfigured) {
    return {
      id: 'postgresql',
      name: 'PostgreSQL / Cloud SQL',
      category: 'database',
      configuration: 'Not Configured',
      status: 'Not Configured',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
      details: 'Missing SQL_HOST, SQL_USER, SQL_PASSWORD, or SQL_DB_NAME.',
    };
  }
  const ping = await pingDatabase();
  return {
    id: 'postgresql',
    name: 'PostgreSQL / Cloud SQL',
    category: 'database',
    configuration: 'Configured',
    status: ping.ok ? 'Healthy' : 'Unavailable',
    latencyMs: ping.latencyMs,
    checkedAt: new Date().toISOString(),
    details: ping.ok
      ? `Connected to ${ping.database} · ${ping.tableCount} tables · pool ${ping.pool.idle}/${ping.pool.total} idle`
      : 'Unable to execute health query against PostgreSQL.',
    ...(ping.ok ? {} : { error: sanitizeExternalError(ping.error) }),
  };
}

/**
 * Verifies real Firebase ID-token readiness by confirming projectId resolution
 * AND actually reaching Google's public securetoken X.509 JWKS endpoint used by
 * Firebase Admin `verifyIdToken()`.
 */
async function checkFirebaseAuth(): Promise<ServiceHealthReport> {
  const cfg = getRuntimeConfigSnapshot();
  if (!cfg.firebaseProjectId) {
    return {
      id: 'firebase',
      name: 'Firebase Authentication',
      category: 'auth',
      configuration: 'Not Configured',
      status: 'Not Configured',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
      details: 'Missing FIREBASE_PROJECT_ID and firebase-applet-config.json.',
    };
  }

  const start = Date.now();
  try {
    const res = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: AbortSignal.timeout(6000) }
    );
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return {
        id: 'firebase',
        name: 'Firebase Authentication',
        category: 'auth',
        configuration: 'Configured',
        status: 'Degraded',
        latencyMs,
        checkedAt: new Date().toISOString(),
        details: `Project ${cfg.firebaseProjectId} configured, but public JWKS returned HTTP ${res.status}.`,
        error: `HTTP ${res.status}`,
      };
    }
    const keys = (await res.json()) as Record<string, string>;
    const keyCount = Object.keys(keys).length;
    return {
      id: 'firebase',
      name: 'Firebase Authentication',
      category: 'auth',
      configuration: 'Configured',
      status: keyCount > 0 ? 'Healthy' : 'Degraded',
      latencyMs,
      checkedAt: new Date().toISOString(),
      details: `Project ${cfg.firebaseProjectId} · verifyIdToken() JWKS reachable (${keyCount} active certs).`,
    };
  } catch (err) {
    return {
      id: 'firebase',
      name: 'Firebase Authentication',
      category: 'auth',
      configuration: 'Configured',
      status: 'Unavailable',
      latencyMs: Date.now() - start,
      checkedAt: new Date().toISOString(),
      details: `Unable to reach Google JWKS certificate endpoint for ${cfg.firebaseProjectId}.`,
      error: sanitizeExternalError(err),
    };
  }
}

async function checkGeminiApi(forceRefresh = false): Promise<ServiceHealthReport> {
  const cfg = getRuntimeConfigSnapshot();
  if (!cfg.geminiConfigured) {
    return {
      id: 'gemini',
      name: 'Gemini AI API',
      category: 'ai',
      configuration: 'Not Configured',
      status: 'Not Configured',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
      details: 'GEMINI_API_KEY is missing. Set it in Settings > Secrets.',
    };
  }

  if (
    !forceRefresh &&
    cachedGeminiCheck &&
    Date.now() - cachedGeminiCheck.timestamp < GEMINI_CACHE_TTL_MS
  ) {
    return cachedGeminiCheck.report;
  }

  const start = Date.now();
  try {
    const ai = getGeminiClient();
    const res = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input: 'Reply with OK.',
      generation_config: { thinking_level: 'minimal' },
      store: false,
    });
    const latencyMs = Date.now() - start;
    const text = (res.output_text ?? '').trim();
    const report: ServiceHealthReport = {
      id: 'gemini',
      name: 'Gemini AI API',
      category: 'ai',
      configuration: 'Configured',
      status: text ? 'Healthy' : 'Degraded',
      latencyMs,
      checkedAt: new Date().toISOString(),
      details: text
        ? 'Live probe succeeded via gemini-3.5-flash-lite (Interactions API).'
        : 'Connected, but received empty response text.',
    };
    cachedGeminiCheck = { timestamp: Date.now(), report };
    return report;
  } catch (err) {
    const msg = sanitizeExternalError(err);
    const isRateLimit = msg.includes('429') || msg.toLowerCase().includes('resource_exhausted');
    const report: ServiceHealthReport = {
      id: 'gemini',
      name: 'Gemini AI API',
      category: 'ai',
      configuration: 'Configured',
      status: isRateLimit ? 'Degraded' : 'Unavailable',
      latencyMs: Date.now() - start,
      checkedAt: new Date().toISOString(),
      details: isRateLimit
        ? 'API key is configured, but quota or rate limit was hit.'
        : 'Live Gemini API probe failed.',
      error: msg,
    };
    cachedGeminiCheck = { timestamp: Date.now(), report };
    return report;
  }
}

async function checkCloudStorage(): Promise<ServiceHealthReport> {
  const gcs = getGcsConfig();
  if (!gcs.configured || !gcs.bucketName) {
    const { invalidReason: invalidBucketReason } = resolveValidGcsBucketName();
    return {
      id: 'cloud_storage',
      name: 'Google Cloud Storage',
      category: 'storage',
      configuration: 'Not Configured',
      status: 'Not Configured',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
      details: invalidBucketReason
        ? `${invalidBucketReason} ${gcs.allowLocalFallback ? 'Using local disk storage fallback.' : 'Local fallback is disabled — uploads will be rejected.'}`
        : gcs.allowLocalFallback
          ? 'GCS_BUCKET_NAME not set. Using local disk storage fallback.'
          : 'GCS_BUCKET_NAME not set and local fallback is disabled — uploads will be rejected.',
    };
  }

  const start = Date.now();
  try {
    const { invalidReason } = resolveValidGcsKeyFilename();
    const storage = createGcsStorageClient();
    const [exists] = await storage.bucket(gcs.bucketName).exists();
    const latencyMs = Date.now() - start;
    if (!exists) {
      return {
        id: 'cloud_storage',
        name: 'Google Cloud Storage',
        category: 'storage',
        configuration: 'Configured',
        status: 'Unavailable',
        latencyMs,
        checkedAt: new Date().toISOString(),
        details: invalidReason
          ? `Bucket "${gcs.bucketName}" unreachable. ${invalidReason}`
          : `Bucket "${gcs.bucketName}" does not exist or is inaccessible.`,
        error: 'Bucket not found or access denied.',
      };
    }
    return {
      id: 'cloud_storage',
      name: 'Google Cloud Storage',
      category: 'storage',
      configuration: 'Configured',
      status: 'Healthy',
      latencyMs,
      checkedAt: new Date().toISOString(),
      details: `Private bucket "${gcs.bucketName}" verified reachable.`,
    };
  } catch (err) {
    return {
      id: 'cloud_storage',
      name: 'Google Cloud Storage',
      category: 'storage',
      configuration: 'Configured',
      status: 'Unavailable',
      latencyMs: Date.now() - start,
      checkedAt: new Date().toISOString(),
      details: `Could not verify bucket "${gcs.bucketName}" connectivity/permissions.`,
      error: sanitizeExternalError(err),
    };
  }
}

export async function runFullHealthChecks(options?: {
  forceRefresh?: boolean;
  includeGeminiLivePing?: boolean;
}): Promise<{
  overallStatus: 'Healthy' | 'Degraded' | 'Unavailable';
  checkedAt: string;
  cached: boolean;
  summary: { healthy: number; degraded: number; unavailable: number; notConfigured: number; total: number };
  services: ServiceHealthReport[];
  envConfig: ReturnType<typeof getRuntimeConfigSnapshot>;
}> {
  const force = Boolean(options?.forceRefresh);
  if (
    !force &&
    cachedFullReport &&
    Date.now() - cachedFullReport.timestamp < FULL_CACHE_TTL_MS
  ) {
    const reports = cachedFullReport.reports;
    const summary = {
      healthy: reports.filter((r) => r.status === 'Healthy').length,
      degraded: reports.filter((r) => r.status === 'Degraded').length,
      unavailable: reports.filter((r) => r.status === 'Unavailable').length,
      notConfigured: reports.filter((r) => r.status === 'Not Configured').length,
      total: reports.length,
    };
    return {
      overallStatus:
        summary.unavailable > 0 ? 'Unavailable' : summary.degraded > 0 || summary.notConfigured > 0 ? 'Degraded' : 'Healthy',
      checkedAt: new Date(cachedFullReport.timestamp).toISOString(),
      cached: true,
      summary,
      services: reports,
      envConfig: getRuntimeConfigSnapshot(),
    };
  }

  const results = await Promise.all([
    checkBackendApi(),
    checkPostgreSql(),
    checkFirebaseAuth(),
    options?.includeGeminiLivePing === false && cachedGeminiCheck
      ? Promise.resolve(cachedGeminiCheck.report)
      : checkGeminiApi(force),
    checkCloudStorage(),
    ...ALL_CONNECTOR_LIST.map((c) => c.checkHealth()),
  ]);

  cachedFullReport = { timestamp: Date.now(), reports: results };

  const summary = {
    healthy: results.filter((r) => r.status === 'Healthy').length,
    degraded: results.filter((r) => r.status === 'Degraded').length,
    unavailable: results.filter((r) => r.status === 'Unavailable').length,
    notConfigured: results.filter((r) => r.status === 'Not Configured').length,
    total: results.length,
  };

  // Core outage drives Unavailable; optional API degradation drives Degraded
  const coreDown = results
    .filter((r) => r.category === 'core' || r.category === 'database' || r.category === 'auth' || r.category === 'ai')
    .some((r) => r.status === 'Unavailable');

  const overallStatus: 'Healthy' | 'Degraded' | 'Unavailable' = coreDown
    ? 'Unavailable'
    : summary.degraded > 0 || summary.unavailable > 0 || summary.notConfigured > 0
      ? 'Degraded'
      : 'Healthy';

  return {
    overallStatus,
    checkedAt: new Date().toISOString(),
    cached: false,
    summary,
    services: results,
    envConfig: getRuntimeConfigSnapshot(),
  };
}
