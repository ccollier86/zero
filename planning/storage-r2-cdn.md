# Zero Storage with Cloudflare R2 or Amazon S3

**Implementation update for 2.19.0.** Follow the [drive setup](../docs-next/backend/storage/cloud-drives.md)
and [delivery guide](../docs-next/backend/storage/cloud-delivery.md) for the actual API.
The design below records the original proposal. The implementation uses
`storage.cloud`, verified per-file moves and explicit reverse migration.
Whole-drive cutover with a retained source snapshot, a cost estimator,
automatic infrastructure provisioning and live regional qualification remain
outside this implementation. No consumer deployment is included.

Design proposal · 18 December 2026 · Zero 2.18.0 at `c4aae225180f` · [Working plans](./index.md)

**Proposed outcome.** One app can keep documents local, store artwork on Cloudflare R2 and put selected media on Amazon S3. The same Zero Storage API manages every drive. Choose Cloudflare CDN or Amazon CloudFront where global delivery helps. Keep Guardian responsible for permissions.

SQLite, Guardian, ReactiveDB, Fabric databases, workflow journals, access rules and app records keep their current homes. This document proposes future work. No AWS or Cloudflare resource, app, release, production access policy or customer data has changed.

## Which path should we use?

A private R2 or S3 origin reduces the app's disk footprint. When Zero relays every response, the app still pays the bandwidth and latency cost of that hop. CDN delivery is a separate choice.

| Use case | Storage | Delivery | What changes for the app |
| --- | --- | --- | --- |
| Unselected drive | Current local store | Existing Zero endpoint | Nothing |
| Selected private drive | Private R2 or S3 | Zero authorizes and streams full or ranged reads | Deployment and drive configuration only |
| Approved evergreen public image | Private R2 plus a separate public release copy | Cloudflare CDN on a custom domain | Request the approved version's URL from Zero. The app does not carry the image body. |
| Protected global delivery, later opt-in | Private R2 | A Worker consults Zero before every cache or bucket read | Request a scoped delivery ticket. Zero handles access decisions while Cloudflare carries the bytes. |
| Approved public release on AWS | Private S3 release bucket | Public CloudFront distribution with Origin Access Control (OAC) | Publish one immutable URL. Direct anonymous S3 access stays blocked. |
| Time-limited private delivery on AWS | Private S3 delivery area | Restricted CloudFront distribution with signed URLs or cookies | Zero authorizes issuance and renewal. Previously issued grants may remain usable until expiry. |
| Existing app-owned bucket or directory | Remains app-owned | Existing app policy and routes | Explicit adapter or migration required before Zero can manage it |

Prove ordinary private Zero reads against each backend. Use the same synthetic image for the two CDN pilots. Stupify remains the R2 example. Qualify AWS separately in a fixture. Global availability does not mean every location will cache every file.

## Why this needs framework work

Checked against the 2.18.0 source and selected archive. Current references include [configuration](../docs-next/backend/storage/configuration.md), [adapters](../docs-next/backend/storage/adapters.md), [blob lifecycle](../docs-next/backend/storage/blob-lifecycle.md) and [public access](../docs-next/backend/storage/public-access.md).

- `src/frontend/server/app-platform-services.ts` passes one local directory to `createStoragePlugin`. The standalone adapter is service-wide. It gets a checksum without the drive context. There is no managed per-drive R2 or S3 setting.
- `src/storage/storage-service.ts` defines logical `storage_drives` and `storage_objects`. Private `_storage_blobs` and `_storage_blob_leases` use checksum identity. Local drives can share physical bytes. Two files with identical bytes may need different storage locations.
- `storage-adapter-isolation.ts` requires `removeBlobSync`. `storage-blob-lifecycle.ts` checks references and deletes local bytes under a non-yielding fence. A remote DELETE is asynchronous. Faking success, scheduling a later delete by checksum or waiting on a remote provider under SQLite's write lock would break the contract.
- Storage Studio already records a scoped drive key, ID, revision, generation and provider fields. The only admitted Studio isolation mode is `shared-cas`. The [lifecycle provider](../docs-next/backend/storage/studio-providers.md) handles provisioning and restoration work. It cannot route file bytes on its own.
- Current public flags govern anonymous reads through Zero. An object marked private cannot override a public drive. Neither a public flag nor a checksum grants permission to export a permanent CDN copy.

## Stupify as the first use case

Read-only source review in `/projects/stupified/server` at `0dc1a22`. Its local `zero-release.json` and framework archive identify **Zero 2.14.1** at `c5a04827c513`. Its `zero.config.ts` supplies a local `storageDir`. Verify the deployed version separately before adoption.

| App-owned path | Proposed treatment |
| --- | --- |
| `docs/artwork-delivery.md`, `cloudflare/artwork-worker.ts`, `lib/public-assets.ts`, `scripts/publish-artwork-assets.py`, `tests/artwork-cdn.test.ts` | Stupify already has R2-backed artwork. Preserve the existing Worker, hostnames, source validation and refresh rules. Its reviewed static guide and brand images have content-addressed URLs. Mirror one approved image only after the synthetic pilot. |
| `docs/home-catalog-packages.md` and `docs/music-artwork.md` | Keep signed cohort selection and rights, market and time checks in their current services. Neither belongs in the public image bucket. |
| `server/modules/support/attachments.ts` | A possible private pilot later. Stage bytes asynchronously outside the message transaction, verify the receipt, then bind the object to the message idempotently. Reauthorize the thread, sender and operator at access. Preserve quotas, expiration, sandbox headers, HEAD and ranges. Reconcile abandoned writes. |
| Saves, backups, signed installers, watch history, recordings and live video | Outside the pilot. Keep each source's publication, entitlement, retention, signing, playback and recovery contracts. |

**First trial.** Build the path in an isolated Zero test app with a synthetic guide image. For a later authorized Stupify trial, use a new hostname and compare one already-cleared public image against the original response, hash and manifest. Leave existing URLs, manifest selection and fallback untouched during comparison. A new Zero version needs a separate upgrade rehearsal under Stupify's server release guidance. Nothing in this plan authorizes a consumer change.

## Developer experience

### Proposed managed configuration

Illustrative future contract only. This will not run on 2.18.0. The example places two drives in one single-tenant app. An unlisted documents drive stays local.

```ts
storage: {
  studio: {
    enabled: true,
    publicAccess: { allowPublicObjects: true }
  },
  backends: {
    artwork: { type: 'r2', connectionRef: 'artwork-private' },
    media: { type: 's3', connectionRef: 'media-private' }
  },
  deliveryProfiles: {
    downloads: {
      type: 'cloudfront',
      distributionRef: 'media-restricted',
      access: 'signed-url',
      maxTtlSeconds: 120
    }
  },
  placements: [{
    owner: 'application',
    driveKey: 'guide-images',
    backend: 'artwork',
    delivery: 'zero',
    publicationRef: 'approved-images'
  }, {
    owner: 'application',
    driveKey: 'media',
    backend: 'media',
    delivery: 'downloads'
  }]
}
```

Each server-only connection fixes the provider, region or jurisdiction, bucket identity, exclusive deployment namespace and credential source. The publication reference separately selects a release destination, hostname, approved MIME types, size ceiling, cache policy and purge capability. Omit publication and the public ceiling for private-only apps. Never derive endpoints, customer identity, buckets or object keys from a request.

Storage and delivery use separate interfaces. The storage adapter streams, verifies and retires physical generations. The delivery adapter resolves approved representations, issues grants and tracks withdrawal. Neither decides who can access a file. Initially support Zero reads on all three backends, Cloudflare delivery for R2 and CloudFront for S3. Reject unsupported pairs, unknown profiles, origin mismatches and a public profile used as private delivery. Never send one provider's credentials to another. A failed AWS profile cannot reroute to R2 or interrupt unrelated drives.

1. **Resolve once at provisioning.** Use `storage-studio-ownership.ts` and `storage-studio-provisioner.ts`. In single mode the organization choice maps to application ownership. In multi mode require an exact tenant, owner and stable machine key from verified scope and server policy. Do not match every customer with the same display name. Reject overlapping rules, personal-drive matches in the first release and owner overrides from clients.
2. **Pin the result.** Save the binding on the reserved drive ID, with a policy fingerprint in the operation receipt. Replays must return the same drive. Keep bucket identity independent of credential rotation. Removing credentials from a remote drive must surface a repair state and deny dependent operations. Never silently move it to a local directory. Unselected, existing and unconfigured drives remain local.
3. **Keep the native API.** Continue using [Studio provisioning and SDK](../docs-next/backend/storage/client-integration.md), existing upload components, scoped Storage operations and authorized download routes. Preserve logical paths, file IDs, list/search, metadata, quotas, ACLs and grants. No browser cloud SDK or second login. An ordinary upload targets the same drive ID it does today.
4. **Offer a delivery URL when requested.** Propose a scoped `resolveDelivery` operation that returns a discriminated Zero route, already-published URL or time-limited grant with expiry and renewal rules. The grant can be a Worker ticket, CloudFront signed URL or a restricted cookie exchange. Check the exact version and current access. Preserve the original download response. Never silently redirect an authenticated request or send its bearer token or cookies to another host.

Use Zero's native Storage Studio inspector for location, delivery, health, last verification, pending cleanup and recovery. Label the actual access model as **Checked on each request**, **Valid until expiry** or **Public release**. Show the maximum remaining grant lifetime before an operator disables access. Add **Publish**, **Copy published URL**, **Withdraw** and a clear public-access warning for eligible files. Show migration counts and require a current revision before applying changes. Use existing components, tokens, tooltips, focus management and phone layouts. Older servers hide unsupported actions. Never expose internal keys, credentials, bucket paths or raw provider errors.

## Implementation

### 1. Separate logical identity from physical placement

Keep the managed [system database](../docs-next/backend/storage/composition.md) and tracked metadata writes. Add private records through the next available system migration with fresh-install parity. Preserve applied 034, 035 and 045. Keep the existing local content-addressed path and internal private artifacts untouched. Introduce explicit remote placement admission instead of weakening the local adapter safety check.

| Private record | Invariant |
| --- | --- |
| Drive binding | One active binding per admitted drive. Record scope, immutable backend identity, drive generation, revision, delivery ceilings and migration state. |
| File version and placement | Key by drive, object and monotonic content version. Point to a physical generation. SHA-256 remains the content identity. A checksum alone cannot select a remote object. |
| Remote physical object | Unique opaque key per generation. Store size, verified SHA-256, provider validator, state, references and read leases. Limit deduplication to a single binding and drive. |
| Write receipt | Operation ID, normalized intent hash, captured revisions, reservation, unique attempt key, multipart state, expiry and outcome. Keep provider handles private. |
| Delivery and retirement queue | Exact source version, target generation, unique publication ID, expected state, job lease, retry budget, checkpoint and result. Tombstones survive restarts. |

Index lookups and due work. Avoid bucket-wide lists and retained-history scans on startup and reads. Keep the journal private. Only admitted logical metadata reaches Sync.

### 2. Upload, commit and recover

The current HTTP handler accepts a parsed multipart `t.File()` before calling `file.stream()`. Measure the proxy and parser as well as the adapter. Cap incoming body size and simultaneous uploads before parsing. Retain those limits until a tested streaming ingress proves bounded memory for larger bodies.

1. Keep the current upload route and [upload grants](../docs-next/backend/storage/upload-grants.md). Resolve Guardian, tenant, path, object permission and drive state. Reserve declared bytes, object count and concurrency. Record intent before remote I/O. Check actual bytes and detected MIME against all ceilings.
2. Stream with backpressure, cancellation, bounded buffers and a full SHA-256 digest into a unique private generation. Qualify the pinned [Bun S3 client](https://bun.com/docs/runtime/s3) separately against [R2's S3 feature matrix](https://developers.cloudflare.com/r2/api/s3/api/) and [Amazon S3 multipart operations](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html). Pin R2's endpoint and `auto` region. Use the actual AWS bucket region and regional S3 endpoint for Amazon. Require deadlines and per-drive and global concurrency bounds. Avoid full-file local staging.
3. Size parts from declared length using the selected provider's limits for [R2](https://developers.cloudflare.com/r2/objects/upload-objects/) or [Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html). Persist upload IDs and completed parts. Resume only when the source can be replayed or a verified part protocol exists. A lost browser stream requires a new attempt. Abort abandoned multipart work and set a compatible incomplete-upload lifecycle policy on the dedicated bucket.
4. Verify size and integrity. A multipart ETag or composite checksum cannot replace Zero's original SHA-256. Initially perform a streamed readback and hash comparison before reference creation. Measure the cost before optimizing with an equivalent integrity proof.
5. In a short tracked transaction recheck live authority, policy, owner, drive generation, binding, object version and reservation. Commit logical metadata, the physical reference and receipt together. For identical contents only attach to an active generation after a conditional ref increment. Retire redundant uploads and settle reservations once.
6. A successful upload means both private bytes and metadata committed. Edge publication has a separate result. Reauthorize receipt lookups and reject operation ID reuse with changed intent. If a remote result is unknown, one HEAD 404 cannot prove a timed-out PUT will never land. Fence its never-reused key, reconcile any late arrival and clean it through the journal. See [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/).

Defer browser-direct uploads. If added, issue short-lived PUT grants for unique staging keys only. Verify size, MIME, integrity, quota and authority again during Zero finalization. Promote a verified immutable copy so a reusable upload URL cannot overwrite accepted bytes. Keep Zero grants separate from [R2 presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/).

### 3. Reads, mutations and deletion

- **Read.** Through `storage.plugin.ts` and `storage-service.ts`, capture the admitted path, object ID, content version, physical generation, tenant and drive state. Recheck after remote I/O before returning bytes, metadata or validators. Cancel stale streams. Hold a bounded, renewable read lease and release it on completion, timeout or abort. Already delivered bytes cannot be recalled.
- **Ranges.** Preserve `storage-http-range.ts` on the existing endpoint. Honor one explicit or open-ended interval. Reject suffix, multiple, malformed, reversed and out-of-bounds requests with 416. Translate inclusive end into offset and length or exclusive end correctly. Assert true bounded I/O, 200, 206, 304, 416, length, ETag, content type and safe disposition. Keep the existing signed full-download route's semantics.
- **Copy and move.** Keep synchronous metadata operations within one binding. Moving changes the logical path. Copying can share a live physical generation under the same drive and policy. Invalidate obsolete delivery descriptors. A future cross-placement transfer requires a separately journaled copy and conditional retirement.
- **Overwrite.** Atomically switch the pointer to a new immutable version. Preserve the old generation for admitted leases and recovery. Suppress stale publication jobs. Folders have no byte record.
- **Delete.** Cover `storage-object-mutations.ts`, `storage-object-tree-mutations.ts` and `storage-drive-purge-store.ts`. Decrement references on the exact physical generation. At zero references atomically mark it retiring and enqueue deletion. Block new references and leases. Honor existing read leases and wake cleanup on last release or expiry. Recheck the fence before deleting. Identical content uploaded again gets a different key. A delayed DELETE therefore cannot remove the replacement.
- **Reconcile.** Perform network calls outside database locks. Fence retries by job and binding generation. Make a crash after physical deletion safe to replay. Verify cleanup before reporting completion. Never recursively delete a bucket or inferred prefix. Track pending physical bytes separately from logical quota and stop accepting remote writes if the cleanup backlog exceeds safe bounds.

Extend Studio's bounded maintenance and durable job machinery where possible. Require due-time wakeups, restart recovery, bounded retries and visible terminal repair states. Reuse [source-owned Jobs](../docs-next/backend/scheduler/source-owned-jobs.md) for cross-service scheduling if needed. No timers per file or user credentials in workers.

### 4. Cloudflare CDN for public releases

Keep the private origin and staging objects inaccessible to anonymous requests. Use a separate public release bucket behind a [custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/). Disable the development hostname. Scope publishing credentials and isolate cache purge authority. Configure TLS, strict response headers and appropriate [CORS](https://developers.cloudflare.com/r2/buckets/cors/).

1. Require a deployment allowlist, current Studio authority, approved public visibility and explicit approval of this exact version. Begin with verified PNG, JPEG or WebP only. Exclude active content, personal metadata and restricted material. Never make the whole source drive public for caching.
2. Recheck approval before copying. Use an immutable release key containing an independent public asset ID and version or digest. Never expose the private key, tenant, logical path or directory listing. A public copy can be read as soon as it lands. Only material already cleared for permanent public distribution can enter that bucket.
3. Verify public bytes and headers before committing the URL into a manifest or delivery descriptor. Recheck version and approval at commit. Reconcile on conflict. Use a fresh URL on change. Cache only successful reviewed responses. Avoid negative caching, personalized requests, tokens, denials and transforms that alter integrity-checked bytes.
4. Configure explicit cache eligibility and optional Smart Tiered Cache. Use a long immutable TTL only for permanent releases. On withdrawal, drive suspension or loss of visibility, remove the app reference, fence queued exports, delete the copy and [purge the actual cache keys](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-single-file/). Show **Withdrawal pending** until verified. Existing downloads and browser caches can survive. Never use this mode where access must be immediately revocable.
5. [Cloudflare cache limits](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/) currently list 512 MB per file on Free, Pro and Business and 5 GB by default on Enterprise. A range request does not make a large file cacheable. Verify plan, upload proxy limits and delivery rights before considering video. Prefer immutable segments when a future approved media pipeline already provides them.

### 5. Cloudflare Worker for private delivery

Use a private R2 binding behind a separate Cloudflare Worker hostname. R2 presigned URLs work on the S3 hostname and cannot be reused on a custom CDN domain.

- Issue a dedicated, short-lived ticket scoped to audience, method, user session, tenant, exact version and expiry. Keep it out of logs, referrers and analytics. Never send a general Guardian bearer token to the CDN. A copied bearer ticket can be reused for legitimate range retries or by another holder during its lifetime. Keep nontransferable downloads on the authenticated Zero route unless independent holder verification is available.
- On every GET, HEAD, conditional and range request the Worker authenticates to a narrow Zero authorization endpoint. Check session, current ACL, drive generation, object version and app-specific entitlements before consulting cache or R2. Recheck after a delayed origin fetch before releasing bytes. Return only the permitted representation. Deny on outage, including warm hits. Bypass automatic caching in front of this authorization step.
- Key internal cache entries by trusted app, scope, binding, immutable representation and version. User-specific responses, manifests, access decisions and tickets are never shared. Assemble identity-specific headers after authorization and use private, no-store responses to the caller.
- Validate ranges before [Worker R2 reads](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/). The [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) is local to a serving location and cannot insert 206 responses. Cache eligible full 200 representations with length or read the exact interval from R2. Test [range behavior](https://developers.cloudflare.com/cache/reference/range-requests/) independently. Do not promise tiered caching for Worker cache writes.

## Amazon S3 and CloudFront

Use the same Zero upload, read, quota, grant and retirement operations defined above. A drive may use S3 without CloudFront. Adding a distribution is a separate decision per delivery policy.

### Private S3 placement

1. Register an expected AWS account, region, general-purpose bucket and exclusive prefix. Enable [S3 Block Public Access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html) and bucket-owner-enforced ownership. Prefer temporary workload credentials and [least-privilege IAM roles](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html). Separate the app writer, verified release publisher, cleanup worker and distribution invalidator. Scope object and multipart operations to the permitted destination. Keep private keys and credentials outside Studio and synchronized tables.
2. Preflight against the actual region and expected owner. Check encryption, retention, lifecycle rules and credential refresh. In a disposable prefix test create, HEAD, range, multipart completion, abort, readback and deletion. Never let a bucket expiry rule silently remove live data. Journal multipart IDs and reconcile ambiguous completion before retrying.
3. Pin immutable object keys and persist S3 version IDs when versioning is enabled. Use exact versions for readback and cleanup. A [simple delete in a versioned bucket](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeletingObjectVersions.html) adds a delete marker and can leave billable bytes behind. Track every owned version, including retries. Respect [Object Lock and legal holds](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html). Report retention-blocked bytes separately and retry only when permitted. Never bypass retention to make cleanup appear complete.

### Origin access and viewer access

CloudFront [Origin Access Control](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html) protects requests from CloudFront to a regular S3 REST origin. Configure always-signed requests, HTTPS and a read-only bucket policy for the CloudFront service principal with the exact distribution ARN in `AWS:SourceArn`. Limit `s3:GetObject` to the delivery prefix. If using SSE-KMS, authorize decryption in the key policy for that distribution. Exclude staging, original uploads and metadata. S3 website endpoints do not support OAC.

| Delivery policy | How it works | When to choose it |
| --- | --- | --- |
| Zero only | No distribution access to source objects. Authorize the current caller and stream through Zero. | Immediate revocation on the next request, personal data or strict range semantics |
| Public CloudFront | Apply the same explicit approval and verification rules as the R2 pilot. Publish a separate immutable copy to a private release bucket served by a public distribution. | Reviewed assets that can remain public after download |
| Restricted CloudFront | Use a separate distribution and private delivery prefix. Only verified immutable representations can enter that prefix. Require signed viewer grants on every behavior, including the default. | Downloads where the owner accepts bounded bearer access |

Use separate public and restricted distributions. Validate [behavior ordering](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesCacheBehavior.html) because the first matching path wins. Test the default distribution hostname as well as every alias. Allow HTTPS reads only. No anonymous S3 path, unsigned fallback, distribution-wide access to the source bucket or writable CDN behavior.

### Restricted delivery and revocation

- Recheck Guardian, tenant, object version and application entitlements before issuance and renewal. Sign with a server-held private key and a [trusted key group](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-trusted-signers.html). Overlap old and new public keys through deployment and grant expiry during rotation. Keep raw signed URLs and cookies out of logs and referrers.
- Prefer a [signed URL for one object](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-urls.html). Use [signed cookies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-cookies.html) only for an approved set such as a versioned segmented video. Restrict the signed policy to that asset's exact path subtree. Establish cookies through a protected exchange on the delivery hostname with Secure, HttpOnly and narrow cookie scope. Never grant an entire tenant or drive. Clients without suitable cookie support use individual URLs.
- A copied grant can work until expiry. Cap grants at the shortest of the profile ceiling, remaining session and entitlement lifetime. The example's 120 seconds is a proposed ceiling. CloudFront checks expiry at request start. A transfer can finish after expiry. A later range or resume needs a valid grant. Renew after fresh approval only. Logout, ACL changes and cache invalidation do not cancel one issued signature. Never select signed delivery when live revocation is required.
- Bind the [cache key](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/understanding-the-cache-key.html) to an opaque immutable path unique to app, tenant, drive, object version and representation. Never rely on host aliases for tenant isolation. Keep authorization, cookie exchange, personalized manifests and responses containing credentials outside shared caching. Use [CachingDisabled](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html) and zero minimum TTL for these routes.

### Large files and withdrawal

Test CloudFront [range GETs](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RangeGETs.html) independently. Invalid ranges can return a full body. A cache-enabled whole-object fetch exceeding 50 GB can fail. Choose verified smaller ranges, immutable segments or a cache-disabled path for oversized content. Keep existing Zero endpoints strict. Test seeks and expiry between segments.

On withdrawal stop issuing grants and remove manifest references first. Fence outstanding publishers, deny access to or remove the delivery copy and [invalidate the affected paths](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Invalidation.html). Journal the request, wait for completion and verify origin and warm-edge behavior. Prevent rollback from re-exposing withdrawn versions. Track grant expiry, edge eviction and physical deletion separately. Never claim that a downloaded file can be recalled.

## Moving an existing managed drive

Only after new-drive qualification. A dry run must report scope, file count, logical and unique bytes, duplicate storage, transfer cost, unsupported content, active grants and expected write pause. Start with a verified recovery copy. Neither cloud storage nor an edge cache replaces backup. For R2 to S3 or S3 to R2, copy verified bytes to a new namespace with independent credentials. Never reuse source keys, signatures or provider-specific validators as destination proof.

1. Confirm source and destination ownership. Assign a migration ID and generation. Keep normal reads and writes on the source. Copy a consistent snapshot in bounded batches, verify lengths and SHA-256, and persist per-version receipts. Journal concurrent writes, moves and deletes starting at the snapshot boundary.
2. Replay the journal to a bounded lag. Fence new writes on just this drive, drain or invalidate pending writes, catch up and compare complete manifests. A deleted file cannot return during backfill. On failure resume the source and reconcile staged copies.
3. Switch the binding atomically and bump affected capabilities. Keep the prior copy under a read-only recovery hold. Verify representative downloads, ranges, grants and new writes. Preserve local references from other drives. Switch any CDN route only after verification. Drain outstanding grants, keep the original binding available for rollback and never direct old signed URLs at a new object.
4. If rollback is needed after a new write, fence the drive, reverse-copy destination changes, verify again and switch to the current local version. Never repoint at stale bytes or restore an old database over new writes. Retire only superseded references after the rollback window and restoration checks.

## Delivery order and acceptance

| Gate | Evidence required |
| --- | --- |
| A · Preserve local operation | Upgrade a populated 2.18.0 app in file-backed and hot modes. Run adapter, grants, private artifacts, Studio quota, idempotency, lifecycle, permissions and HTTP regressions. No remote settings means no credentials, network calls or API change. Prevent mixed writers once remote data exists. |
| B · One remote drive | Single and multi tenancy, duplicate drive keys across tenants, identical local and remote bytes, Unicode paths, exact quota, revoked grants, cancellation, overwrite conflict, partial multipart failure and credential rotation. No unrelated drive can move or lose data. |
| C · Recovery | Interrupt each transition between receipt and side effect. Race delete against copy, re-upload, active read, drive recreation and purge. A late PUT cannot publish a file. A late delete cannot remove a replacement. Verify memory limits, lock duration and cleanup. |
| D · Public CDN | Compare a synthetic image's hash and headers. Test cold and warm reads in at least two regions, replacement, purge failure, negative caching and recovery. Prove private and unpublished objects are inaccessible. Record cache hits and app bandwidth. |
| E · Protected edge | Two tenants, revoked member, expired ticket, wrong object, invalid range, clock skew, stale conditional request and authority outage. On denial, no body, 304 or metadata even with cached bytes. |
| AWS · S3 and CloudFront | Test OAC with anonymous direct S3 reads denied, restricted distribution aliases, wrong key or path, overlapping behaviors, signed cookie scope, grant expiry between ranges, IAM refresh, KMS denial, retention and exact version deletion. Confirm public behavior cannot serve a restricted file. |
| Mixed deployment | Exercise identical paths and bytes on local, R2 and S3 drives in two tenants. Disable each provider separately. Verify independent reads and cleanup, unchanged SDK results, provider-specific quotas and no fallback writes. |
| F · Existing files and app adoption | Rehearse migration with concurrent changes and rollback after a new write. Qualify a packaged consumer, browser SDK, Studio and Zero Doctor. Record archive version, commit, hash and restoration procedure. Require independent app approval and rehearsal before Stupify adoption. |

Use synthetic files, local S3-compatible fixtures and injected faults. A mock cannot prove provider-specific behavior. Run A through C separately on each backend. Qualify each intended CDN path in a separately authorized disposable environment before production claims. Compare cold and warm p50/p95 time to first byte, hit ratio, app bandwidth, provider requests, authorization latency, errors, cleanup age and queue lag on the same file and client.

Budget stored GB-months including versions and public copies, Class A writes and lists, Class B reads and verification, Worker requests and CPU, cache features, source transfer, recovery storage and retrieval charges. [R2 pricing](https://developers.cloudflare.com/r2/pricing/) lists free direct egress. Other services and operations can still incur cost. Size the trial from observed traffic and [current limits](https://developers.cloudflare.com/r2/platform/limits/). Use bucket-scoped [credentials](https://developers.cloudflare.com/r2/api/tokens/) and demonstrate rotation without broad account permissions.

For AWS compare [S3 pricing](https://aws.amazon.com/s3/pricing/) and [CloudFront pricing](https://aws.amazon.com/cloudfront/pricing/) using the same object sizes, regions, view counts, cache hit ratios and retention. Include stored versions, requests, retrieval, incomplete uploads, KMS, viewer delivery, invalidations, logs and migration traffic as applicable to the selected plans. Record cost per delivered GB and per 1,000 successful reads. Do not assume either provider is cheaper.

**Recommended sequence.** Build the shared contract first. Qualify private R2 and S3 independently, then the two public CDN pilots. Require the AWS and mixed-deployment checks before advertising combined support. Test each restricted delivery mode against its declared revocation policy. Require F before moving existing data. At implementation time update the configuration, Storage Studio, deployment, upgrade and operator guides with tested examples and failure recovery.
