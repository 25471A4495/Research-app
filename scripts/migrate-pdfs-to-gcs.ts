/**
 * Non-destructive, retry-safe migration script: local PDFs -> private Google Cloud Storage.
 *
 * Usage:
 *   Dry run (default, makes zero changes):
 *     npx tsx scripts/migrate-pdfs-to-gcs.ts
 *
 *   Execute upload + SHA-256 verification + DB update (keeps local files intact):
 *     npx tsx scripts/migrate-pdfs-to-gcs.ts --execute
 *
 *   Optionally remove verified local copies ONLY after separate backup & verification:
 *     npx tsx scripts/migrate-pdfs-to-gcs.ts --execute --cleanup-verified-local
 */
import 'dotenv/config';
import fs from 'fs';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documents } from '../src/db/schema.ts';
import {
  buildUserObjectKey,
  downloadPdfFromGcs,
  getGcsConfig,
  uploadPdfToGcs,
} from '../src/server/gcs.ts';
import { computeSha256, getLocalFilePathForMigration } from '../src/server/storage.ts';

const EXECUTE = process.argv.includes('--execute');
const CLEANUP_LOCAL = process.argv.includes('--cleanup-verified-local');

async function main() {
  const cfg = getGcsConfig();
  if (!cfg.configured || !cfg.bucketName) {
    console.error(
      'ERROR: GCS_BUCKET_NAME is not configured. Set GCP_PROJECT_ID, GCS_BUCKET_NAME, and ADC/GOOGLE_APPLICATION_CREDENTIALS before running migration.'
    );
    process.exit(1);
  }

  console.log(`Mode: ${EXECUTE ? 'EXECUTE' : 'DRY-RUN (no changes)'}`);
  console.log(`Target private bucket: ${cfg.bucketName}`);
  console.log(`Delete verified local files: ${CLEANUP_LOCAL ? 'YES' : 'NO (preserved)'}\n`);

  const localDocs = await db
    .select()
    .from(documents)
    .where(eq(documents.storageProvider, 'local'));

  if (localDocs.length === 0) {
    console.log('No local-storage documents found to migrate.');
    return;
  }

  console.log(`Found ${localDocs.length} local document(s) pending migration.\n`);

  let migrated = 0;
  let skipped = 0;
  let failed = 0;

  for (const doc of localDocs) {
    const label = `[doc id=${doc.id} user=${doc.userId} "${doc.originalFilename}"]`;
    let localPath: string;
    try {
      localPath = getLocalFilePathForMigration(doc.storedFilename);
    } catch (err) {
      console.error(`${label} SKIP (invalid path):`, err instanceof Error ? err.message : err);
      skipped += 1;
      continue;
    }

    if (!fs.existsSync(localPath)) {
      console.error(`${label} FAIL: local file missing at ${localPath}`);
      failed += 1;
      continue;
    }

    const localBuffer = fs.readFileSync(localPath);
    const localHash = computeSha256(localBuffer);
    if (localHash !== doc.fileHash) {
      console.error(
        `${label} FAIL: local SHA-256 (${localHash}) does not match DB hash (${doc.fileHash}). Refusing to migrate.`
      );
      failed += 1;
      continue;
    }

    const objectKey = doc.storageObjectKey || buildUserObjectKey(doc.userId, 'pdf');

    if (!EXECUTE) {
      console.log(
        `${label} DRY-RUN -> would upload ${localBuffer.length} bytes to gs://${cfg.bucketName}/${objectKey} (SHA-256 verified locally)`
      );
      migrated += 1;
      continue;
    }

    try {
      // 1. Upload to private GCS
      await uploadPdfToGcs({
        userId: doc.userId,
        objectKey,
        buffer: localBuffer,
        originalFilename: doc.originalFilename,
        sha256: localHash,
        mimeType: doc.mimeType || 'application/pdf',
      });

      // 2. Download back & verify SHA-256 hash before touching PostgreSQL
      const remoteBuffer = await downloadPdfFromGcs(objectKey, cfg.bucketName);
      const remoteHash = computeSha256(remoteBuffer);
      if (remoteHash !== localHash || remoteBuffer.length !== localBuffer.length) {
        throw new Error(
          `Remote integrity mismatch (expected sha256=${localHash}, got ${remoteHash})`
        );
      }

      // 3. Update DB reference only after confirmed cloud hash match (preserves ID & ownership)
      await db
        .update(documents)
        .set({
          storageProvider: 'gcs',
          storageBucket: cfg.bucketName,
          storageObjectKey: objectKey,
          storageMigratedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(documents.id, doc.id));

      console.log(`${label} OK -> gs://${cfg.bucketName}/${objectKey} (SHA-256 matched)`);

      if (CLEANUP_LOCAL) {
        fs.unlinkSync(localPath);
        console.log(`${label} cleaned local file ${localPath}`);
      }

      migrated += 1;
    } catch (err) {
      console.error(`${label} FAIL:`, err instanceof Error ? err.message : err);
      failed += 1;
    }
  }

  console.log(`\nSummary: migrated=${migrated}, skipped=${skipped}, failed=${failed}`);
  if (EXECUTE && !CLEANUP_LOCAL && migrated > 0) {
    console.log(
      '\nOriginal local files were preserved. To roll back a document row to local storage, run:\n' +
        "  UPDATE documents SET storage_provider = 'local', storage_migrated_at = NULL WHERE id = <DOC_ID>;"
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Migration aborted:', err);
    process.exit(1);
  });
