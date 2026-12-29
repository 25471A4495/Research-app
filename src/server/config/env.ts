import fs from 'node:fs';
import path from 'node:path';
import { isPlaceholderEnvValue, isValidGcsBucketName } from '../gcs.ts';

export interface EnvCheckItem {
  name: string;
  required: boolean;
  configured: boolean;
  group: 'core' | 'database' | 'firebase' | 'gemini' | 'storage' | 'research_apis';
  note: string;
}

export interface RuntimeConfigSnapshot {
  environment: 'development' | 'production' | 'test';
  port: number;
  appUrl: string | null;
  geminiConfigured: boolean;
  databaseConfigured: boolean;
  firebaseProjectId: string | null;
  gcsConfigured: boolean;
  checks: EnvCheckItem[];
  missingRequired: string[];
  missingOptional: string[];
}

function isSet(key: string): boolean {
  const val = process.env[key];
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  return !isPlaceholderEnvValue(trimmed);
}

function readFirebaseProjectId(): string | null {
  if (isSet('FIREBASE_PROJECT_ID')) {
    return process.env.FIREBASE_PROJECT_ID!.trim();
  }
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      return parsed.projectId?.trim() || null;
    }
  } catch {
    // ignore read error; reported as missing below
  }
  return null;
}

export function getRuntimeConfigSnapshot(): RuntimeConfigSnapshot {
  const nodeEnv = process.env.NODE_ENV;
  const environment: RuntimeConfigSnapshot['environment'] =
    nodeEnv === 'production' ? 'production' : nodeEnv === 'test' ? 'test' : 'development';
  const portRaw = Number(process.env.PORT ?? 3000);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? Math.floor(portRaw) : 3000;
  const firebaseProjectId = readFirebaseProjectId();

  const checks: EnvCheckItem[] = [
    {
      name: 'GEMINI_API_KEY',
      required: true,
      configured: isSet('GEMINI_API_KEY'),
      group: 'gemini',
      note: 'Server-side Gemini AI key for analysis, RAG chat, UnderstandX, and Article Generator.',
    },
    {
      name: 'SQL_HOST',
      required: true,
      configured: isSet('SQL_HOST'),
      group: 'database',
      note: 'Cloud SQL PostgreSQL host.',
    },
    {
      name: 'SQL_USER',
      required: true,
      configured: isSet('SQL_USER'),
      group: 'database',
      note: 'Cloud SQL PostgreSQL runtime user.',
    },
    {
      name: 'SQL_PASSWORD',
      required: true,
      configured: isSet('SQL_PASSWORD'),
      group: 'database',
      note: 'Cloud SQL PostgreSQL runtime password.',
    },
    {
      name: 'SQL_DB_NAME',
      required: true,
      configured: isSet('SQL_DB_NAME'),
      group: 'database',
      note: 'Cloud SQL PostgreSQL database name.',
    },
    {
      name: 'FIREBASE_PROJECT_ID',
      required: false,
      configured: Boolean(firebaseProjectId),
      group: 'firebase',
      note: firebaseProjectId
        ? `Resolved from ${isSet('FIREBASE_PROJECT_ID') ? 'env' : 'firebase-applet-config.json'}.`
        : 'Set FIREBASE_PROJECT_ID or provide firebase-applet-config.json.',
    },
    {
      name: 'GCS_BUCKET_NAME',
      required: false,
      configured: isValidGcsBucketName(process.env.GCS_BUCKET_NAME),
      group: 'storage',
      note: 'Private Google Cloud Storage bucket for PDF persistence (falls back to local disk when allowed).',
    },
    {
      name: 'GCP_PROJECT_ID',
      required: false,
      configured: isSet('GCP_PROJECT_ID'),
      group: 'storage',
      note: 'GCP project owning the private GCS bucket.',
    },
    {
      name: 'CROSSREF_MAILTO',
      required: false,
      configured: isSet('CROSSREF_MAILTO'),
      group: 'research_apis',
      note: 'Enables Crossref polite-pool priority and faster latency.',
    },
    {
      name: 'OPENALEX_MAILTO',
      required: false,
      configured: isSet('OPENALEX_MAILTO') || isSet('OPENALEX_API_KEY'),
      group: 'research_apis',
      note: 'Enables OpenAlex polite pool or API key quota.',
    },
    {
      name: 'SEMANTIC_SCHOLAR_API_KEY',
      required: false,
      configured: isSet('SEMANTIC_SCHOLAR_API_KEY'),
      group: 'research_apis',
      note: 'Recommended for reliable Semantic Scholar Graph API throughput.',
    },
    {
      name: 'NCBI_API_KEY',
      required: false,
      configured: isSet('NCBI_API_KEY'),
      group: 'research_apis',
      note: 'Raises PubMed E-utilities rate limit from 3 req/s to 10 req/s.',
    },
    {
      name: 'DOAJ_API_KEY',
      required: false,
      configured: isSet('DOAJ_API_KEY'),
      group: 'research_apis',
      note: 'Optional key for higher DOAJ API quotas.',
    },
  ];

  const missingRequired = checks.filter((c) => c.required && !c.configured).map((c) => c.name);
  const missingOptional = checks.filter((c) => !c.required && !c.configured).map((c) => c.name);

  return {
    environment,
    port,
    appUrl: isSet('APP_URL') ? process.env.APP_URL!.trim() : null,
    geminiConfigured: isSet('GEMINI_API_KEY'),
    databaseConfigured:
      isSet('SQL_HOST') && isSet('SQL_USER') && isSet('SQL_PASSWORD') && isSet('SQL_DB_NAME'),
    firebaseProjectId,
    gcsConfigured: isValidGcsBucketName(process.env.GCS_BUCKET_NAME),
    checks,
    missingRequired,
    missingOptional,
  };
}

/**
 * Logs a safe, non-secret startup configuration summary. Never prints secret values.
 */
export function logStartupConfigSummary(): RuntimeConfigSnapshot {
  const snap = getRuntimeConfigSnapshot();
  if (snap.missingRequired.length > 0) {
    console.warn(
      `[config] Missing required environment variables: ${snap.missingRequired.join(', ')}`
    );
  } else {
    console.log(
      `[config] Core configuration verified (env=${snap.environment}, db=set, gemini=set, firebase=${snap.firebaseProjectId ?? 'missing'}, gcs=${snap.gcsConfigured ? 'configured' : 'local_fallback'}).`
    );
  }
  if (!snap.gcsConfigured) {
    console.info(
      '[config] GCS_BUCKET_NAME is not configured — PDF uploads will use local storage fallback if ALLOW_LOCAL_STORAGE_FALLBACK != "false".'
    );
  }
  return snap;
}
