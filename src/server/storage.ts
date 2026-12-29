import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Readable } from 'stream';
import {
  buildUserObjectKey,
  deletePdfFromGcs,
  downloadPdfFromGcs,
  fileExistsInGcs,
  getGcsConfig,
  getGcsFileMetadata,
  isGcsConfigured,
  streamPdfFromGcs,
  uploadPdfToGcs,
} from './gcs.ts';

const STORAGE_ROOT = path.resolve(process.cwd(), 'storage', 'uploads');

function ensureStorageRoot(): void {
  if (!fs.existsSync(STORAGE_ROOT)) {
    fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  }
}

export function isValidPdfBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length < 5) return false;
  const header = buffer.subarray(0, 5).toString('ascii');
  return header === '%PDF-';
}

export function computeSha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function resolveConfinedPath(storedFilename: string): string {
  if (
    !storedFilename ||
    storedFilename.includes('/') ||
    storedFilename.includes('\\') ||
    storedFilename.includes('..')
  ) {
    throw new Error('Invalid file identifier.');
  }
  const resolved = path.resolve(STORAGE_ROOT, storedFilename);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Access outside storage root denied.');
  }
  return resolved;
}

export interface DocumentStorageRef {
  userId: number;
  storedFilename: string;
  storageProvider?: string | null;
  storageBucket?: string | null;
  storageObjectKey?: string | null;
  originalFilename?: string | null;
  mimeType?: string | null;
}

export interface SavedDocumentResult {
  storedFilename: string;
  storageProvider: 'gcs' | 'local';
  storageBucket: string | null;
  storageObjectKey: string | null;
  mimeType: string;
}

/**
 * Saves an uploaded PDF buffer to private Google Cloud Storage when configured.
 * Falls back to confined local disk ONLY if ALLOW_LOCAL_STORAGE_FALLBACK !== 'false'.
 */
export async function saveUploadedPdf(params: {
  userId: number;
  buffer: Buffer;
  originalFilename: string;
  sha256: string;
  mimeType?: string;
}): Promise<SavedDocumentResult> {
  const cfg = getGcsConfig();
  const mimeType = params.mimeType || 'application/pdf';

  if (cfg.configured) {
    try {
      const objectKey = buildUserObjectKey(params.userId, 'pdf');
      const saved = await uploadPdfToGcs({
        userId: params.userId,
        objectKey,
        buffer: params.buffer,
        originalFilename: params.originalFilename,
        sha256: params.sha256,
        mimeType,
      });
      return {
        storedFilename: path.basename(saved.objectKey),
        storageProvider: 'gcs',
        storageBucket: saved.bucket,
        storageObjectKey: saved.objectKey,
        mimeType,
      };
    } catch (gcsErr) {
      const code = (gcsErr as { code?: number })?.code;
      const msg = gcsErr instanceof Error ? gcsErr.message : String(gcsErr);
      const isRecoverableStorageConfigError =
        code === 403 ||
        code === 404 ||
        (code === 400 && msg.toLowerCase().includes('bucket name')) ||
        msg.includes('ENOENT') ||
        msg.includes('Could not load the default credentials') ||
        msg.includes('invalid_grant') ||
        msg.includes('PEM routines') ||
        msg.toLowerCase().includes('invalid bucket name') ||
        msg.toLowerCase().includes('invalid or unconfigured google cloud storage bucket name') ||
        msg.toLowerCase().includes('bucket does not exist') ||
        msg.toLowerCase().includes('permission');

      if (cfg.allowLocalFallback && isRecoverableStorageConfigError) {
        console.warn(
          `[storage] GCS upload unavailable (${msg}); saving to confined local storage fallback.`
        );
      } else {
        throw gcsErr;
      }
    }
  }

  if (!cfg.allowLocalFallback) {
    throw new Error(
      'Google Cloud Storage is required for uploads in this environment, but GCS_BUCKET_NAME or valid credentials are not configured.'
    );
  }

  const localName = savePdfBuffer(params.userId, params.buffer);
  return {
    storedFilename: localName,
    storageProvider: 'local',
    storageBucket: null,
    storageObjectKey: null,
    mimeType,
  };
}

/** Legacy confined local disk writer (kept for explicit fallback & dev compatibility). */
export function savePdfBuffer(userId: number, buffer: Buffer): string {
  ensureStorageRoot();
  const safeName = `u${userId}_${crypto.randomUUID()}.pdf`;
  const target = resolveConfinedPath(safeName);
  fs.writeFileSync(target, buffer);
  return safeName;
}

/** Reads PDF bytes from local disk (legacy helper). */
export function readPdfBuffer(storedFilename: string): Buffer | null {
  try {
    const target = resolveConfinedPath(storedFilename);
    if (!fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  } catch (error) {
    console.error('Failed to read stored PDF from local disk:', error);
    return null;
  }
}

/** Unified reader supporting both GCS-backed and legacy local PDFs. */
export async function readDocumentBuffer(doc: DocumentStorageRef): Promise<Buffer | null> {
  if (doc.storageProvider === 'gcs' && doc.storageObjectKey) {
    try {
      return await downloadPdfFromGcs(doc.storageObjectKey, doc.storageBucket);
    } catch (error) {
      console.error(`Failed to read GCS PDF (${doc.storageObjectKey}):`, error);
      return null;
    }
  }
  return readPdfBuffer(doc.storedFilename);
}

/** Unified readable stream for efficient server-side authorized downloads. */
export function openDocumentStream(doc: DocumentStorageRef): Readable | null {
  if (doc.storageProvider === 'gcs' && doc.storageObjectKey) {
    return streamPdfFromGcs(doc.storageObjectKey, doc.storageBucket);
  }
  try {
    const target = resolveConfinedPath(doc.storedFilename);
    if (!fs.existsSync(target)) return null;
    return fs.createReadStream(target);
  } catch {
    return null;
  }
}

/** Unified existence & metadata verification. */
export async function verifyDocumentStorage(doc: DocumentStorageRef) {
  if (doc.storageProvider === 'gcs' && doc.storageObjectKey) {
    const exists = await fileExistsInGcs(doc.storageObjectKey, doc.storageBucket);
    const metadata = exists
      ? await getGcsFileMetadata(doc.storageObjectKey, doc.storageBucket)
      : null;
    return {
      provider: 'gcs' as const,
      exists,
      bucket: doc.storageBucket ?? getGcsConfig().bucketName ?? null,
      objectKey: doc.storageObjectKey,
      sizeBytes: metadata?.sizeBytes ?? null,
      contentType: metadata?.contentType ?? 'application/pdf',
      sha256: metadata?.sha256 ?? null,
      md5Hash: metadata?.md5Hash ?? null,
      updatedAt: metadata?.updatedAt ?? null,
    };
  }

  try {
    const target = resolveConfinedPath(doc.storedFilename);
    const exists = fs.existsSync(target);
    const stats = exists ? fs.statSync(target) : null;
    return {
      provider: 'local' as const,
      exists,
      bucket: null,
      objectKey: null,
      sizeBytes: stats?.size ?? null,
      contentType: doc.mimeType ?? 'application/pdf',
      sha256: null,
      md5Hash: null,
      updatedAt: stats?.mtime.toISOString() ?? null,
    };
  } catch {
    return {
      provider: 'local' as const,
      exists: false,
      bucket: null,
      objectKey: null,
      sizeBytes: null,
      contentType: doc.mimeType ?? 'application/pdf',
      sha256: null,
      md5Hash: null,
      updatedAt: null,
    };
  }
}

/** Safe local file delete. */
export function deletePdfFile(storedFilename: string): void {
  try {
    const target = resolveConfinedPath(storedFilename);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  } catch (error) {
    console.error('Failed to safely delete local PDF:', error);
  }
}

/** Unified safe delete handling both GCS objects and local fallback files. */
export async function deleteDocumentStorage(doc: DocumentStorageRef): Promise<void> {
  if (doc.storageProvider === 'gcs' && doc.storageObjectKey && isGcsConfigured()) {
    try {
      await deletePdfFromGcs(doc.storageObjectKey, doc.storageBucket);
    } catch (error) {
      console.error(`Failed to delete GCS object (${doc.storageObjectKey}):`, error);
    }
    return;
  }
  if (doc.storageProvider !== 'gcs') {
    deletePdfFile(doc.storedFilename);
  }
}

export function getLocalFilePathForMigration(storedFilename: string): string {
  return resolveConfinedPath(storedFilename);
}
