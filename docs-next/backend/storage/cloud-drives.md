---
id: zero.storage.cloud-drives
type: how-to
audience: [developer, operator, agent]
owner: storage
status: draft
visibility: internal
system: storage
feature: cloud-drives
maturity: experimental
applies_to: ["2.19.0"]
modes: [single, multi, application, organization, shared-cas]
reviewed_against:
  package: "@zero/framework"
  version: "2.19.0"
  commit: "c4aae225180f6736821dd0885bbcc84595f30e56"
  snapshot: dirty
  date: "2026-12-18"
  evidence_level: source-observed
---

# Choose local disk, Cloudflare R2 or Amazon S3 by drive

[Storage](./index.md) · [Studio setup](./studio-installation.md) · [CDN delivery](./cloud-delivery.md) · [Upgrade](../../guides/upgrade.md#zero-2190-cloud-storage)

Keep the existing Storage SDK, Guardian permissions and file paths. Give a
managed application or organization drive a server-side bucket alias. Files
on that drive use the bucket. Unselected local drives stay on disk. Installation
alone moves nothing and requires no cloud credentials.

## One private drive

In the app's server-only `zero.config.ts`, merge this into the existing
storage settings. Keep the app's authentication, Studio policies and limits.

```ts
import { cloudBucketFromEnv, type AppStorageConfig } from '@zero/framework/storage';

const storage = {
  studio: { enabled: true },
  cloud: {
    buckets: { assets: cloudBucketFromEnv('r2', 'my-app-private-assets') },
    drives: { artwork: 'assets' },
  },
} satisfies AppStorageConfig;
```

Pass `storage` to the app configuration. Supply `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` as secrets. For Amazon S3,
change the helper to `cloudBucketFromEnv('s3', 'my-app-private-assets')`
and supply `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and,
when applicable, `AWS_SESSION_TOKEN` and `AWS_EXPECTED_BUCKET_OWNER`.

Run `zero doctor` and restart. In [Storage Studio](./studio-installation.md),
provision an organization drive with key `artwork` using the normal authorized
account. The key is the stable Studio key, independent of the display name.
Placement does not create a drive or grant access. The inspector shows its
backend and delivery mode. Upload, download a range and delete a synthetic
file before accepting real writes. For a populated drive follow the move
procedure below first.

## Mix providers

```ts
const cloud = {
  buckets: {
    art: cloudBucketFromEnv('r2', 'my-app-artwork'),
    archive: cloudBucketFromEnv('s3', 'my-app-archive', 'ARCHIVE'),
  },
  drives: { artwork: 'art', thumbnails: 'art', recordings: 'archive', documents: 'local' },
} satisfies NonNullable<AppStorageConfig['cloud']>;
```

A custom environment prefix uses the same suffixes, e.g. `ARCHIVE_REGION`.
Supply settings in each environment that evaluates the config, including
Doctor, build and runtime. Use scoped synthetic settings when testing locally.
Rotate credentials by restarting with fresh settings. The helper reads
explicit variables once, with no background credential discovery or renewal.
The standalone plugin takes `cloud: resolveStorageCloud(cloud)` alongside
its normal Studio settings and local adapter.

In multi-tenant mode bind **every** selected key to an exact organization
ID. Use a single rule or a list for that key. Replace the example IDs with
the trusted IDs from the server.

```ts
const drives = {
  artwork: [
    { tenantId: 'org_one', bucket: 'art' },
    { tenantId: 'org_two', bucket: 'archive' },
  ],
} satisfies NonNullable<AppStorageConfig['cloud']>['drives'];
```

Another tenant with that key retains its existing placement. Personal,
legacy unmanaged and internal artifact stores keep their existing adapters.
A database, a directory of app-owned files or a bucket full of arbitrary
objects cannot be imported by setting a drive key. Keep the local
`storageDir` and system database durable. Fabric database placement is
independent of file placement.

## Tune multipart uploads

This option is available in the incremental I/O source branch. Verify that
your installed package exposes `storage.cloud.multipart` before enabling it.
With no change to configuration, uploads still send one part at a time.
An upgrade requires no data migration for this setting.

If [S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html)
or [R2](https://developers.cloudflare.com/r2/objects/multipart-objects/) spends
much of the upload waiting for part replies, try the following in the existing
server-side configuration. Here `cloud` is the configuration from the example
above.

```ts
const tunedCloud = {
  ...cloud,
  multipart: { concurrency: 2, maxInFlightBytes: 64 * 1024 * 1024 },
} satisfies NonNullable<AppStorageConfig['cloud']>;
```

- Set `storage.cloud` to `tunedCloud`. Concurrency accepts integers from 1
  through 4 per upload. The optional byte limit defaults to 64 MiB. The
  supported range is 64–512 MiB, so a single maximum-size part always fits.
- One Storage instance budgets up to eight multipart PUTs across all
  registered buckets together. Each upload waits for at most one new part
  reservation at a time. First-in, first-out admission keeps a large waiting
  part from being overtaken by smaller parts.
- The budget covers multipart body buffers during assembly and PUT. Allow
  additional memory for caller data, streams, HTTP buffers, response
  verification and single-part requests. Each runtime has its own budget.
  Retain [per-drive quotas](./studio-quotas.md) and the existing access policy.
- Zero keeps part numbers in source order, waits for every successful part
  and rechecks publication policy before conditional completion. A failed
  part cancels sibling work. The upload handle stays journaled for cleanup
  if the provider is unavailable. Outcome reconciliation and full verification
  still apply.
- Measure latency, throughput, CPU and peak memory for a single drive and
  several competing drives. Local or CPU-limited transfers may see no benefit.
  Remove `multipart` and restart to restore sequential behavior. Remove the
  option before rolling back to an older package that rejects unknown settings.

## Choose delivery separately

| Goal | Drive rule |
| --- | --- |
| Existing Zero downloads, presigned and range routes | `artwork: 'art'` |
| Private Cloudflare CDN with fresh Guardian checks | R2 with `delivery.type: 'worker'` and a Worker deployment |
| Private Amazon CloudFront with short-lived signed URLs | S3 with `delivery.type: 'cloudfront'` and restricted CloudFront |
| Approved public images on either CDN | `delivery.type: 'public'` plus `publishTo` naming a separate release bucket |

Follow [CDN setup and SDK examples](./cloud-delivery.md). A drive placement
does not provision infrastructure or redirect existing download URLs. Use
`client.storageStudio.resolveDelivery` or the Studio file actions to get
a specific version's link. Public release requires admin rights, the file's
own public flag, server approval and an explicit publish action. Only PNG,
JPEG and WebP with matching file signatures are eligible. Review actual
contents and rights before publication.

## Move existing files safely

For managed, file-backed SYSTEM databases with `migrate: false`, apply migration
055 before enabling cloud drives. Zero checks the complete storage schema
at startup, including when the configuration has been removed from a database
with existing cloud placements. Missing or incompatible objects stop startup.
Restore a consistent backup or complete the normal migration before restarting.
Existing 2.19.0 installations with the full schema need no drive changes.

1. Upgrade the server and apply SYSTEM migration **055** before changing
   placement. Stop other writers during configuration changes. Use one
   authoritative Storage process for the move. Never run different placement
   configurations or an older server against the same active store.
2. Back up the system database and every source of file bytes together.
   Test restoration. Get the exact drive ID and owner from Studio. For a
   preflight, run the read-only query below on a consistent backup. Budget
   the logical byte total for writes and verification reads, plus source
   reads, transfers, storage, outstanding public copies and retries. Check
   the largest file against provider and Zero limits. This is a live
   per-file move with no planned write pause after restart.
3. Keep both source and destination buckets registered. For local to R2
   set `artwork: { bucket: 'art', migrate: true }`. For R2 to S3 change
   the alias to `'archive'`. To return to disk set `bucket: 'local'` with
   the same explicit flag. Retain `tenantId` in multi mode. Withdraw any
   public releases and wait for cleanup before removing their delivery
   configuration. Wait for issued private grants to expire.
4. Restart. Existing files require explicit consent for a new move. New
   uploads use the destination immediately. Reads follow each file's
   committed reference. A background task copies one version at a time,
   checks length and SHA-256, then switches its reference in a transaction.
   Concurrent replacements and deletes win. Old references can retire
   immediately after commit. There is no built-in recovery hold.
5. Wait until Studio shows the destination without a move in progress.
   Compare the file manifest, checksums, representative reads, ranges and
   newly written files. Check `storage.cloud?.status(driveId)` on the
   **privileged StorageService** for `inProgress`, `writing` and `retiring`.
   Keep source credentials until cleanup drains. Remove `migrate` after
   acceptance. Remove a local rule only after the return to disk is complete.
6. On failure, restore provider access and restart with the same target.
   The persisted cursor and verified references resume safely. A missing
   backend never becomes a local fallback for a remote write. Finish the
   move before choosing another target. For rollback, explicitly move
   the **current** files back. In a disaster restore a consistent, tested
   backup and reconcile later writes before serving traffic.

```sql
SELECT COUNT(*) AS files, COALESCE(SUM(size_bytes), 0) AS logical_bytes,
       COALESCE(MAX(size_bytes), 0) AS largest_file
FROM storage_objects WHERE drive_id = :drive AND type = 'file';

SELECT COUNT(*) AS unique_files, COALESCE(SUM(bytes), 0) AS unique_bytes
FROM (SELECT checksum, MAX(size_bytes) AS bytes FROM storage_objects
      WHERE drive_id = :drive AND type = 'file' GROUP BY checksum);
```

## Provider setup and recovery

- Create dedicated private buckets per deployment. Block public access on
  originals, enforce TLS and give Zero only the required read, write, delete
  and multipart permissions. Use separate credentials for published copies.
  Bucket roles are retained across configuration changes. Never repurpose a
  release bucket as a private origin or let other tools rewrite Zero keys.
- Configure [R2 S3 credentials](https://developers.cloudflare.com/r2/api/tokens/)
  or [S3 permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html).
  Standard R2 accounts use the account endpoint. Supply the correct region
  for S3. Versioned S3 also needs `s3:GetObjectVersion` and
  `s3:DeleteObjectVersion`. A missing-key HEAD can require `s3:ListBucket`
  on the dedicated bucket to distinguish absence from a denied request.
  Allow the configured KMS permissions when applicable. Keep retention
  controls in force and investigate stalled cleanup.
- Zero uses unique keys, [conditional writes on R2](https://developers.cloudflare.com/r2/api/s3/api/)
  and [S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html),
  then reads back the exact bytes. A remote write can cost a full additional
  read. Same-drive copies can share a remote version. Independent uploads
  do not assume provider deduplication. No network operation runs inside a
  database write transaction.
- Supply exact `contentLength` for server-side stream uploads. Zero infers
  lengths for byte arrays and blobs. Cloud transfers use up to eight writes
  per runtime, 8–64 MiB parts, at most 10,000 parts and a 30-minute write
  deadline. Each provider GET has a five-minute deadline. Test realistic
  sizes, network speeds and application limits before enabling a drive.
- Deletion follows the final reference and active readers. Interrupted writes
  leave durable cleanup work. Unknown outcomes get a 24-hour late-write
  reconciliation window. Configure bucket lifecycle rules to abort abandoned
  multipart uploads. Monitor unexpected keys, provider errors and retained
  versions. Use the Studio inspector and server status before rotating or
  retiring credentials. Never repair a move by editing private tables.

The release tests use local HTTP fixtures, real Guardian sessions and
synthetic files. Qualify bucket policies, OAC, edge routing, cache behavior,
purge completion and restoration with the specific provider deployment
before production adoption.
