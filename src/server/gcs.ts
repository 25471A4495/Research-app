import crypto from 'crypto';
import fs from 'fs';
import type { Readable } from 'stream';
import { Storage, type Bucket, type File } from '@google-cloud/storage';

export interface GcsConfig {
  projectId: string | undefined;
  bucketName: string | undefined;
  maxUploadFileBytes: number;
  userQuotaBytes: number;
  signedUrlTtlSeconds: number;
  allowLocalFallback: boolean;
  configured: boolean;
}

export interface GcsObjectMetadata {
  bucket: string;
  objectKey: string;
  sizeBytes: number;
  contentType: string;
  sha256?: string;
  md5Hash?: string;
  crc32c?: string;
  etag?: string;
  createdAt?: string;
  updatedAt?: string;
  customMetadata?: Record<string, string>;
}

const DEFAULT_MAX_FILE_MB = 100;
const DEFAULT_QUOTA_GB = 5;
const DEFAULT_SIGNED_URL_TTL = 300;

const PLACEHOLDER_PATTERN =
  /^(my_|your_|<|\{\{)|credentials file name|if required by generated implementation|placeholder|create chesina/i;

export function isPlaceholderEnvValue(val?: string | null): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return !trimmed || PLACEHOLDER_PATTERN.test(trimmed);
}

/**
 * Validates a bucket name against Google Cloud Storage naming rules and
 * rejects placeholder strings (spaces, uppercase, prose instructions, etc.).
 */
export function isValidGcsBucketName(name?: string | null): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (isPlaceholderEnvValue(trimmed)) return false;
  if (trimmed.length < 3 || trimmed.length > 222) return false;
  if (!trimmed.includes('.') && trimmed.length > 63) return false;
  if (trimmed.includes('..') || trimmed.includes('.-') || trimmed.includes('-.')) return false;
  // Must only contain lowercase letters, digits, hyphens, underscores, or dots;
  // must start and end with a lowercase letter or digit.
  if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(trimmed)) return false;
  // Must not be formatted as an IPv4 address.
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(trimmed)) return false;
  // Each dot-separated label must be 1..63 chars.
  if (trimmed.split('.').some((label) => label.length === 0 || label.length > 63)) return false;
  return true;
}

export function resolveValidGcsBucketName(): {
  bucketName: string | undefined;
  invalidReason: string | null;
} {
  const rawBucket = process.env.GCS_BUCKET_NAME?.trim();
  if (!rawBucket) return { bucketName: undefined, invalidReason: null };
  if (isPlaceholderEnvValue(rawBucket)) {
    return {
      bucketName: undefined,
      invalidReason: 'GCS_BUCKET_NAME contains placeholder text instead of a real bucket name.',
    };
  }
  if (!isValidGcsBucketName(rawBucket)) {
    return {
      bucketName: undefined,
      invalidReason:
        'GCS_BUCKET_NAME does not follow Google Cloud Storage naming rules (lowercase letters, numbers, hyphens, underscores, dots; 3–63 chars; no spaces).',
    };
  }
  return { bucketName: rawBucket, invalidReason: null };
}

export function resolveValidGcsKeyFilename(): {
  keyFilename: string | undefined;
  invalidReason: string | null;
} {
  const rawKeyFile = process.env.GCS_KEY_FILENAME?.trim();
  if (rawKeyFile) {
    if (isPlaceholderEnvValue(rawKeyFile)) {
      return {
        keyFilename: undefined,
        invalidReason: 'GCS_KEY_FILENAME contains a placeholder value instead of a real JSON key file path.',
      };
    }
    if (!fs.existsSync(rawKeyFile)) {
      return {
        keyFilename: undefined,
        invalidReason: 'GCS_KEY_FILENAME points to a file that does not exist on the server.',
      };
    }
    return { keyFilename: rawKeyFile, invalidReason: null };
  }

  const rawAdc = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (rawAdc) {
    if (isPlaceholderEnvValue(rawAdc) || !fs.existsSync(rawAdc)) {
      return {
        keyFilename: undefined,
        invalidReason:
          'GOOGLE_APPLICATION_CREDENTIALS contains a placeholder or missing file path; ignoring it.',
      };
    }
    return { keyFilename: rawAdc, invalidReason: null };
  }

  return { keyFilename: undefined, invalidReason: null };
}

let warnedInvalidBucket = false;

export function getGcsConfig(): GcsConfig {
  const rawProjectId = process.env.GCP_PROJECT_ID?.trim();
  const projectId = rawProjectId && !isPlaceholderEnvValue(rawProjectId) ? rawProjectId : undefined;
  const { bucketName, invalidReason: invalidBucketReason } = resolveValidGcsBucketName();
  if (invalidBucketReason && !warnedInvalidBucket) {
    warnedInvalidBucket = true;
    console.warn(`[gcs] ${invalidBucketReason} Ignoring it and falling back to local storage if enabled.`);
  }
  const maxFileMbRaw = Number(process.env.MAX_UPLOAD_FILE_MB ?? DEFAULT_MAX_FILE_MB);
  const quotaGbRaw = Number(process.env.USER_STORAGE_QUOTA_GB ?? DEFAULT_QUOTA_GB);
  const ttlRaw = Number(process.env.GCS_SIGNED_URL_TTL_SECONDS ?? DEFAULT_SIGNED_URL_TTL);

  const maxFileMb = Number.isFinite(maxFileMbRaw) && maxFileMbRaw >= 1 && maxFileMbRaw <= 500
    ? maxFileMbRaw
    : DEFAULT_MAX_FILE_MB;
  const quotaGb = Number.isFinite(quotaGbRaw) && quotaGbRaw >= 1 && quotaGbRaw <= 1000
    ? quotaGbRaw
    : DEFAULT_QUOTA_GB;
  const signedUrlTtlSeconds = Number.isFinite(ttlRaw) && ttlRaw >= 60 && ttlRaw <= 3600
    ? Math.floor(ttlRaw)
    : DEFAULT_SIGNED_URL_TTL;

  const allowLocalFallback =
    (process.env.ALLOW_LOCAL_STORAGE_FALLBACK ?? 'true').toLowerCase() !== 'false';

  return {
    projectId,
    bucketName,
    maxUploadFileBytes: Math.floor(maxFileMb * 1024 * 1024),
    userQuotaBytes: Math.floor(quotaGb * 1024 * 1024 * 1024),
    signedUrlTtlSeconds,
    allowLocalFallback,
    configured: Boolean(bucketName),
  };
}

export function isGcsConfigured(): boolean {
  return getGcsConfig().configured;
}

/**
 * Generates an immutable, user-scoped private GCS object key.
 * Format: users/{userId}/documents/{uuid}.pdf
 * Never exposes original user filenames in the object path to avoid path traversal
 * or metadata leakage inside bucket listings.
 */
export function buildUserObjectKey(userId: number, extension = 'pdf'): string {
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error('Invalid user ID for object key generation.');
  }
  const safeExt = extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'pdf';
  return `users/${userId}/documents/${crypto.randomUUID()}.${safeExt}`;
}

/**
 * Validates that an object key is strictly scoped to a specific user prefix
 * and contains no directory traversal segments.
 */
export function assertUserScopedObjectKey(userId: number, objectKey: string): void {
  const expectedPrefix = `users/${userId}/documents/`;
  if (
    !objectKey ||
    !objectKey.startsWith(expectedPrefix) ||
    objectKey.includes('..') ||
    objectKey.includes('\\')
  ) {
    throw new Error('Access denied: object key does not belong to the authenticated user scope.');
  }
}

let cachedClient: Storage | null = null;
let warnedInvalidKey = false;

export function createGcsStorageClient(): Storage {
  const cfg = getGcsConfig();
  const { keyFilename, invalidReason } = resolveValidGcsKeyFilename();

  if (invalidReason && !warnedInvalidKey) {
    warnedInvalidKey = true;
    console.warn(`[gcs] ${invalidReason} Falling back to default credentials / local storage if enabled.`);
  }

  // Prevent google-auth-library from trying to open a placeholder/missing GOOGLE_APPLICATION_CREDENTIALS path.
  const rawAdc = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
  if (rawAdc && (isPlaceholderEnvValue(rawAdc) || !fs.existsSync(rawAdc))) {
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  }

  return new Storage({
    ...(cfg.projectId ? { projectId: cfg.projectId } : {}),
    ...(keyFilename ? { keyFilename } : {}),
  });
}

function getStorageClient(): Storage {
  if (cachedClient) return cachedClient;
  cachedClient = createGcsStorageClient();
  return cachedClient;
}

function getBucket(bucketOverride?: string | null): Bucket {
  const cfg = getGcsConfig();
  const bucketName = bucketOverride?.trim() || cfg.bucketName;
  if (!bucketName || !isValidGcsBucketName(bucketName)) {
    throw new Error(
      'Invalid or unconfigured Google Cloud Storage bucket name. Set a valid GCS_BUCKET_NAME (lowercase, no spaces, 3–63 chars).'
    );
  }
  return getStorageClient().bucket(bucketName);
}

function getObjectFile(objectKey: string, bucketOverride?: string | null): File {
  return getBucket(bucketOverride).file(objectKey);
}

/**
 * Uploads a validated PDF buffer to a private GCS bucket object.
 * Uses resumable uploads automatically for files >= 5 MB.
 */
export async function uploadPdfToGcs(params: {
  userId: number;
  objectKey?: string;
  buffer: Buffer;
  originalFilename: string;
  sha256: string;
  mimeType?: string;
}): Promise<{ bucket: string; objectKey: string; sizeBytes: number; md5Hash?: string }> {
  const cfg = getGcsConfig();
  if (!cfg.bucketName) {
    throw new Error('GCS_BUCKET_NAME is not configured.');
  }

  const objectKey = params.objectKey ?? buildUserObjectKey(params.userId, 'pdf');
  assertUserScopedObjectKey(params.userId, objectKey);

  const file = getObjectFile(objectKey, cfg.bucketName);
  const safeOriginalName = params.originalFilename.replace(/[\r\n"]/g, '_').slice(0, 240);

  await file.save(params.buffer, {
    contentType: params.mimeType || 'application/pdf',
    resumable: params.buffer.length >= 5 * 1024 * 1024,
    validation: 'crc32c',
    metadata: {
      cacheControl: 'private, max-age=0, no-store',
      contentDisposition: `attachment; filename="${safeOriginalName}"`,
      metadata: {
        userId: String(params.userId),
        sha256: params.sha256,
        originalFilename: safeOriginalName,
        uploadedAt: new Date().toISOString(),
      },
    },
  });

  const [meta] = await file.getMetadata();
  return {
    bucket: cfg.bucketName,
    objectKey,
    sizeBytes: Number(meta.size ?? params.buffer.length),
    md5Hash: meta.md5Hash,
  };
}

/**
 * Creates a true Google Cloud Storage resumable upload session URL
 * for large PDFs (up to 100 MB configurable), keeping server heap usage near zero.
 */
export async function createResumableUploadSession(params: {
  userId: number;
  originalFilename: string;
  contentType?: string;
  origin?: string;
  expectedSha256?: string;
}): Promise<{ bucket: string; objectKey: string; uploadSessionUrl: string; expiresInSeconds: number }> {
  const cfg = getGcsConfig();
  if (!cfg.bucketName) {
    throw new Error('GCS_BUCKET_NAME is not configured.');
  }

  const objectKey = buildUserObjectKey(params.userId, 'pdf');
  assertUserScopedObjectKey(params.userId, objectKey);

  const file = getObjectFile(objectKey, cfg.bucketName);
  const safeOriginalName = params.originalFilename.replace(/[\r\n"]/g, '_').slice(0, 240);

  const [uploadSessionUrl] = await file.createResumableUpload({
    origin: params.origin || process.env.APP_URL || undefined,
    metadata: {
      contentType: params.contentType || 'application/pdf',
      cacheControl: 'private, max-age=0, no-store',
      metadata: {
        userId: String(params.userId),
        originalFilename: safeOriginalName,
        ...(params.expectedSha256 ? { expectedSha256: params.expectedSha256 } : {}),
        initiatedAt: new Date().toISOString(),
      },
    },
  });

  return {
    bucket: cfg.bucketName,
    objectKey,
    uploadSessionUrl,
    expiresInSeconds: 7 * 24 * 60 * 60, // GCS resumable session lifetime
  };
}

export async function fileExistsInGcs(
  objectKey: string,
  bucketOverride?: string | null
): Promise<boolean> {
  if (!isGcsConfigured() && !bucketOverride) return false;
  const [exists] = await getObjectFile(objectKey, bucketOverride).exists();
  return exists;
}

export async function getGcsFileMetadata(
  objectKey: string,
  bucketOverride?: string | null
): Promise<GcsObjectMetadata | null> {
  const cfg = getGcsConfig();
  const bucketName = bucketOverride?.trim() || cfg.bucketName;
  if (!bucketName) return null;

  const file = getObjectFile(objectKey, bucketName);
  const [exists] = await file.exists();
  if (!exists) return null;

  const [meta] = await file.getMetadata();
  const rawCustom = (meta.metadata ?? {}) as Record<string, unknown>;
  const customMetadata: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawCustom)) {
    if (typeof v === 'string') customMetadata[k] = v;
  }

  return {
    bucket: bucketName,
    objectKey,
    sizeBytes: Number(meta.size ?? 0),
    contentType: String(meta.contentType ?? 'application/pdf'),
    sha256: customMetadata.sha256,
    md5Hash: meta.md5Hash,
    crc32c: meta.crc32c,
    etag: meta.etag,
    createdAt: meta.timeCreated,
    updatedAt: meta.updated,
    customMetadata,
  };
}

export async function downloadPdfFromGcs(
  objectKey: string,
  bucketOverride?: string | null
): Promise<Buffer> {
  const [buffer] = await getObjectFile(objectKey, bucketOverride).download();
  return buffer;
}

export function streamPdfFromGcs(
  objectKey: string,
  bucketOverride?: string | null
): Readable {
  return getObjectFile(objectKey, bucketOverride).createReadStream();
}

/**
 * Downloads only the first N bytes from GCS (used to validate %PDF- magic header
 * before trusting a completed resumable upload).
 */
export async function downloadPdfRangeFromGcs(
  objectKey: string,
  start: number,
  end: number,
  bucketOverride?: string | null
): Promise<Buffer> {
  const [buffer] = await getObjectFile(objectKey, bucketOverride).download({ start, end });
  return buffer;
}

export async function deletePdfFromGcs(
  objectKey: string,
  bucketOverride?: string | null
): Promise<{ deleted: boolean }> {
  const file = getObjectFile(objectKey, bucketOverride);
  const [exists] = await file.exists();
  if (!exists) return { deleted: false };
  await file.delete({ ignoreNotFound: true });
  return { deleted: true };
}

/**
 * Generates a short-lived v4 signed download URL (default 5 minutes).
 * MUST ONLY be called after server-side Firebase auth + document ownership checks.
 */
export async function getSignedDownloadUrl(params: {
  objectKey: string;
  originalFilename: string;
  bucketOverride?: string | null;
  inline?: boolean;
  ttlSeconds?: number;
}): Promise<{ url: string; expiresAt: string; ttlSeconds: number }> {
  const cfg = getGcsConfig();
  const ttl = Math.min(3600, Math.max(60, params.ttlSeconds ?? cfg.signedUrlTtlSeconds));
  const expiresMs = Date.now() + ttl * 1000;
  const safeName = params.originalFilename.replace(/[\r\n"]/g, '_').slice(0, 240);

  const [url] = await getObjectFile(params.objectKey, params.bucketOverride).getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: expiresMs,
    responseDisposition: `${params.inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
    responseType: 'application/pdf',
  });

  return {
    url,
    expiresAt: new Date(expiresMs).toISOString(),
    ttlSeconds: ttl,
  };
}

/**
 * Non-secret runtime storage diagnostics suitable for authenticated status APIs.
 */
export async function getPublicGcsHealth() {
  const cfg = getGcsConfig();
  return {
    configured: cfg.configured,
    bucketConfigured: Boolean(cfg.bucketName),
    bucketName: cfg.bucketName ?? null,
    projectId: cfg.projectId ?? null,
    maxUploadFileBytes: cfg.maxUploadFileBytes,
    userQuotaBytes: cfg.userQuotaBytes,
    signedUrlTtlSeconds: cfg.signedUrlTtlSeconds,
    allowLocalFallback: cfg.allowLocalFallback,
  };
}
