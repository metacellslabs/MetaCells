# Cloud Artifact Storage

## Scope

This document covers binary artifact storage for `apps/app`: workbook file attachments, generated media artifacts, thumbnails, and any runtime feature that writes through `createBinaryArtifact()` or the direct-upload artifact RPCs.

Text artifacts stay in Postgres-backed document storage. Binary artifacts use the storage adapter in `apps/app/imports/api/artifacts/storage.js`.

## Drivers

- `local-file`: default. Stores binary artifacts under `.data/artifacts/binary`.
- `s3`: Amazon S3.
- `gcs`: Google Cloud Storage.
- `azure-blob`: Azure Blob Storage.

Select the driver with:

```bash
METACELLS_ARTIFACT_STORAGE_DRIVER=s3
METACELLS_ARTIFACT_STORAGE_DRIVER=gcs
METACELLS_ARTIFACT_STORAGE_DRIVER=azure-blob
```

## Capability Matrix

| Capability | `local-file` | `s3` | `gcs` | `azure-blob` |
| --- | --- | --- | --- | --- |
| `createBinaryArtifact()` writes binary data | yes | yes | yes | yes |
| `getArtifactBinary()` reads binary data | yes | yes | yes | yes |
| authenticated `/artifacts/:id` downloads | yes | yes, proxied through app | yes, proxied through app | yes, proxied through app |
| `artifacts.createDirectUpload` | no | yes, signed PUT URL | yes, signed PUT URL | yes, SAS PUT URL |
| `artifacts.completeDirectUpload` object existence check | no | yes, signed HEAD | yes, signed HEAD | yes, SAS HEAD |
| provider credentials exposed to browser | no | no | no | no |
| single-request upload | n/a | yes | yes | yes |
| multipart/resumable upload | n/a | not yet | not yet | not yet |
| CDN/native redirect delivery | n/a | not yet | not yet | not yet |
| Hub marketplace uploads | no | not yet | not yet | not yet |

## What Uses This Today

The adapter is active for `apps/app` binary artifacts:

- workbook file attachments after they are materialized through `createBinaryArtifact()`
- generated image, video, audio, PDF, DOCX, and thumbnail artifacts that use the artifact API
- channel or automation outputs that store binaries through artifact helpers
- direct-upload artifact RPCs when the driver is cloud-backed

The adapter does not yet cover:

- `apps/hub` marketplace uploads; Hub still writes to `apps/hub/uploads` through `UPLOADS_BASE_DIR`
- direct browser uploads from the workbook attachment UI; the RPC contract exists, but the UI still uses the base64 extraction path
- Postgres-backed workbook/state storage
- NATS/JetStream job/event state
- search model cache, app logs, backups, or Terraform-managed infrastructure buckets

## Storage And URL Model

Artifact metadata remains in the `Artifacts` model. Cells and attachment payloads continue storing artifact ids and `/artifacts/:id` URLs, not provider object URLs.

The provider object key is stored as `storageKey`; examples:

```text
artifacts/<artifact-hash>
artifacts/direct-uploads/<upload-id>/<filename>
```

`/artifacts/:id` authenticates through the app and then reads the object from the configured driver. Cloud downloads are currently proxied through the app to preserve the existing auth contract.

## AWS S3 Env

```bash
METACELLS_ARTIFACT_STORAGE_DRIVER=s3
METACELLS_ARTIFACT_S3_BUCKET=metacells-artifacts-prod
METACELLS_ARTIFACT_S3_REGION=eu-central-1
METACELLS_ARTIFACT_S3_PREFIX=artifacts
METACELLS_ARTIFACT_S3_PRESIGN_EXPIRES_SECONDS=900
AWS_ACCESS_KEY_ID=replace-me
AWS_SECRET_ACCESS_KEY=replace-me
# Optional for temporary credentials:
AWS_SESSION_TOKEN=replace-me
```

`METACELLS_ARTIFACT_S3_REGION` can be replaced by `AWS_REGION` or `AWS_DEFAULT_REGION`.

Minimum IAM shape:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::metacells-artifacts-prod/artifacts/*"
    }
  ]
}
```

## Google Cloud Storage Env

```bash
METACELLS_ARTIFACT_STORAGE_DRIVER=gcs
METACELLS_ARTIFACT_GCS_BUCKET=metacells-artifacts-prod
METACELLS_ARTIFACT_GCS_CLIENT_EMAIL=metacells-artifacts@example.iam.gserviceaccount.com
METACELLS_ARTIFACT_GCS_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
METACELLS_ARTIFACT_GCS_PREFIX=artifacts
METACELLS_ARTIFACT_GCS_PRESIGN_EXPIRES_SECONDS=900
```

Grant the service account only the object permissions needed for the configured bucket or prefix. The adapter signs V4 URLs server-side with the service account private key; the private key must never be exposed to the browser.

## Azure Blob Storage Env

```bash
METACELLS_ARTIFACT_STORAGE_DRIVER=azure-blob
METACELLS_ARTIFACT_AZURE_ACCOUNT_NAME=metacellsprod
METACELLS_ARTIFACT_AZURE_ACCOUNT_KEY=replace-me
METACELLS_ARTIFACT_AZURE_CONTAINER=artifacts
METACELLS_ARTIFACT_AZURE_PREFIX=artifacts
METACELLS_ARTIFACT_AZURE_SAS_EXPIRES_SECONDS=900
```

The adapter generates short-lived blob SAS URLs server-side. Keep the storage account key in env or a secret backend. If production needs narrower Azure credentials, replace account-key SAS with a user-delegation SAS flow.

## Direct Upload Contract

The server never exposes cloud credentials to the browser. The browser asks the app for a short-lived signed PUT URL:

```js
const upload = await rpc('artifacts.createDirectUpload', {
  fileName: 'report.pdf',
  mimeType: 'application/pdf',
  size: file.size,
  checksumSha256: '<optional lowercase hex sha256>',
});

await fetch(upload.url, {
  method: upload.method,
  headers: upload.headers,
  body: file,
});

const artifact = await rpc('artifacts.completeDirectUpload', {
  uploadId: upload.uploadId,
  storageKey: upload.storageKey,
  fileName: upload.fileName,
  mimeType: upload.mimeType,
  size: file.size,
  checksumSha256: '<same optional checksum>',
});
```

`completeDirectUpload` verifies that the object exists before creating the artifact metadata row. If the client reports a size and the provider reports a different size, completion fails. The resulting artifact can be downloaded through the existing authenticated `/artifacts/:id` route.

## Current Limits

- Existing attachment UI still sends selected files through `files.extractContent*` as base64. Cloud drivers store the resulting artifact in object storage, but that path is not yet browser-direct.
- Direct upload RPCs are ready for UI integration, but extraction jobs need a follow-up method that completes the upload and queues `files.extract_content` by `binaryArtifactId`.
- `/artifacts/:id` currently proxies cloud objects through the app for auth compatibility. A future optimization can redirect to short-lived signed GET URLs after authorization.
- Single PUT/direct upload is intended for normal attachment sizes. Add multipart/resumable upload before raising large-file limits.
- Existing local artifacts are not automatically migrated when a driver is changed. Plan a copy/backfill or dual-read migration before switching an environment with existing data.

## Verification

Run focused storage tests:

```bash
cd apps/app
node --test tests/artifact-storage.test.mjs
```

Run the full app invariant gate before deploying:

```bash
cd apps/app
npm run check
```
