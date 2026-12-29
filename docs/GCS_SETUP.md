# Google Cloud Storage Setup — ResearchMind AI

All uploaded research PDFs are stored in a **private** Google Cloud Storage bucket under user-scoped keys (`users/{userId}/documents/{uuid}.pdf`). PostgreSQL stores only metadata, SHA-256 hashes, and ownership references.

## 1. Create a Private Bucket (Public Access Disabled)

```bash
export GCP_PROJECT_ID="your-gcp-project-id"
export GCS_BUCKET_NAME="researchmind-papers-private-${GCP_PROJECT_ID}"
export REGION="asia-southeast1"

gcloud storage buckets create "gs://${GCS_BUCKET_NAME}" \
  --project="${GCP_PROJECT_ID}" \
  --location="${REGION}" \
  --uniform-bucket-level-access \
  --public-access-prevention
```

- Public access prevention is **enforced** (`allUsers` and `allAuthenticatedUsers` cannot read objects).
- Encryption at rest uses Google-managed encryption keys by default (optional Cloud KMS CMEK can be attached with `--default-encryption-key`).
- Never make objects or the bucket public.

## 2. Configure CORS (Required for Direct Resumable Browser Uploads)

Create `cors.json`:

```json
[
  {
    "origin": ["https://your-app-domain.run.app"],
    "method": ["PUT", "OPTIONS", "GET"],
    "responseHeader": ["Content-Type", "Content-Range", "Location", "x-goog-resumable"],
    "maxAgeSeconds": 3600
  }
]
```

Apply it:

```bash
gcloud storage buckets update "gs://${GCS_BUCKET_NAME}" --cors-file=cors.json
```

## 3. Least-Privilege IAM Access

Grant the Cloud Run / backend runtime service account **only** object admin access on this bucket:

```bash
gcloud storage buckets add-iam-policy-binding "gs://${GCS_BUCKET_NAME}" \
  --member="serviceAccount:YOUR_RUNTIME_SA@${GCP_PROJECT_ID}.iam.gserviceaccount.com" \
  --role="roles/storage.objectAdmin"
```

- In Cloud Run / GCP environments, leave `GOOGLE_APPLICATION_CREDENTIALS` empty so **Application Default Credentials (ADC)** are used automatically.
- To generate v4 signed URLs using ADC on Cloud Run, grant `roles/iam.serviceAccountTokenCreator` to the runtime service account on itself.
- Never commit JSON service-account keys to source control and never expose credentials to the browser.

## 4. Environment Variables

Set these via runtime secrets (never in frontend `VITE_*` variables):

```env
GCP_PROJECT_ID="your-gcp-project-id"
GCS_BUCKET_NAME="researchmind-papers-private-..."
GOOGLE_APPLICATION_CREDENTIALS=""
MAX_UPLOAD_FILE_MB="100"
USER_STORAGE_QUOTA_GB="5"
GCS_SIGNED_URL_TTL_SECONDS="300"
ALLOW_LOCAL_STORAGE_FALLBACK="false"
```

## 5. Non-Destructive Existing PDF Migration

```bash
# 1. Dry run (zero changes)
npx tsx scripts/migrate-pdfs-to-gcs.ts

# 2. Execute copy + remote SHA-256 verification + DB update (keeps local files intact)
npx tsx scripts/migrate-pdfs-to-gcs.ts --execute

# 3. Verify downloads and analyses in the UI, then optionally remove verified local copies
npx tsx scripts/migrate-pdfs-to-gcs.ts --execute --cleanup-verified-local
```

## 6. Rollback Procedure

Because local files are preserved unless `--cleanup-verified-local` is explicitly passed, reverting any migrated document takes a single reversible SQL update:

```sql
UPDATE documents
SET storage_provider = 'local',
    storage_migrated_at = NULL,
    updated_at = NOW()
WHERE id = <DOC_ID>;
```
