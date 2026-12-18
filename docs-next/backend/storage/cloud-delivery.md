---
id: zero.storage.cloud-delivery
type: how-to
audience: [developer, operator, agent]
owner: storage
status: draft
visibility: internal
system: storage
feature: cloud-delivery
maturity: experimental
applies_to: ["2.19.0, synthetic qualification"]
modes: [single, multi, application, organization, shared-cas]
reviewed_against:
  package: "@zero/framework"
  version: "2.19.0"
  commit: "c4aae225180f6736821dd0885bbcc84595f30e56"
  snapshot: dirty
  date: "2026-12-18"
  evidence_level: source-observed
---

# Deliver selected Storage files through a CDN

[Storage](./index.md) · [Drive configuration](./cloud-drives.md) · [Studio setup](./studio-installation.md) · [Public visibility](./public-access.md)

**Qualification boundary.** Local tests exercise the native HTTP routes with
two organizations, Guardian sessions, local S3 and R2 fixtures and a simulated
Worker. They cover signed grants, session logout, access loss mid-read, publication,
withdrawal and synthetic purge responses. They do not prove a live Cloudflare
or AWS deployment. Verify the installed package exports,
configure a disposable environment and run the checks below before rollout.

## Choose who can receive the bytes

| Requirement | Drive setting | Access after an administrator removes a reader |
| --- | --- | --- |
| Current Guardian admission and ordinary download semantics | Omit `delivery` | Zero checks access on the next request. |
| Private R2 downloads through a Cloudflare Worker | `worker` | The Worker asks Zero again on every read, even on cache hits. |
| Private S3 downloads through restricted CloudFront | `cloudfront` | Existing signed URLs can work until expiry. |
| Permanent public images through either CDN | `public` plus `publishTo` | Anyone with a published URL can read it. Cached and downloaded copies may survive withdrawal. |

Choosing a cloud bucket does not enable a CDN. Existing Zero upload, listing,
permission and [download](./downloads.md) APIs still work. Use the normal
authenticated endpoint when a bearer URL could disclose sensitive data. A
recipient can forward a Worker or CloudFront URL. Neither can recall bytes
already delivered.

## Configure the server

This example uses four application-wide drives in a single-tenant app.
[Provision](./studio-provisioning.md) them with `owner: 'organization'`.
Personal drives do not match these rules.
Keep only the chosen rules and their associated bucket entries. Each bucket
name below stands for a dedicated bucket under the operator's control. The
destination of a public release must be separate from every private source.
Keep public and restricted delivery on distinct HTTPS hosts.

```ts
import { cloudBucketFromEnv, type AppStorageConfig } from '@zero/framework/storage';

/** Read server secrets at startup without disclosing values on failure. */
function required(name: string): string {
  const value = Bun.env[name];
  if (!value) throw new Error('Missing server setting ' + name);
  return value;
}

export const storage: AppStorageConfig = {
  studio: { enabled: true, publicAccess: { allowPublicObjects: true } },
  cloud: {
    buckets: {
      artwork: cloudBucketFromEnv('r2', 'sample-artwork', 'ART'),
      images: cloudBucketFromEnv('r2', 'sample-published-images', 'IMAGES'),
      downloads: cloudBucketFromEnv('r2', 'sample-downloads', 'DOWNLOADS'),
      reports: cloudBucketFromEnv('s3', 'sample-restricted-reports', 'REPORTS'),
      originals: cloudBucketFromEnv('s3', 'sample-logo-originals', 'ORIGINALS'),
      releases: cloudBucketFromEnv('s3', 'sample-released-logos', 'RELEASES'),
    },
    drives: {
      artwork: {
        bucket: 'artwork', publishTo: 'images',
        delivery: {
          type: 'public', baseUrl: 'https://images.example.net',
          purge: { type: 'cloudflare', zoneId: required('IMAGE_ZONE_ID'),
            apiToken: required('IMAGE_PURGE_TOKEN') },
        },
      },
      downloads: {
        bucket: 'downloads',
        delivery: { type: 'worker', baseUrl: 'https://edge.example.net',
          secret: required('ZERO_EDGE_SECRET'), ttlSeconds: 60 },
      },
      reports: {
        bucket: 'reports',
        delivery: { type: 'cloudfront', baseUrl: 'https://restricted.example.net',
          keyPairId: required('REPORTS_KEY_PAIR_ID'),
          privateKey: required('REPORTS_SIGNING_PEM'), ttlSeconds: 60 },
      },
      logos: {
        bucket: 'originals', publishTo: 'releases',
        delivery: {
          type: 'public', baseUrl: 'https://logos.example.net',
          purge: { type: 'cloudfront', distributionId: required('LOGO_DISTRIBUTION_ID'),
            accessKeyId: required('PURGE_ACCESS_KEY_ID'),
            secretAccessKey: required('PURGE_SECRET_ACCESS_KEY'),
            sessionToken: Bun.env.PURGE_SESSION_TOKEN },
        },
      },
    },
  },
};
```

- Pass this server-only `storage` setting to the managed app. A private-only
  deployment can omit `studio.publicAccess`. Keep existing app limits and
  grants. A rule selects a Studio drive by its stable provisioned key. It
  does not create the drive. Multi-tenant rules must also specify the exact
  trusted `tenantId`. Use distinct rules for distinct tenants.
- Each environment prefix uses `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY`.
  R2 also uses `_ACCOUNT_ID`. S3 uses `_REGION` and accepts
  `_EXPECTED_BUCKET_OWNER` and `_SESSION_TOKEN`. Use least-privilege
  credentials. Rotate captured secrets and restart the appropriate runtimes
  before credentials expire. Keep private keys, signed URLs, purge requests
  and tickets out of frontend bundles, telemetry, access logs and referrers.
- Use the CDN root URL without credentials, query or fragment. An optional
  path prefix requires matching edge routing to the same immutable key.
  Avoid redirects and transformations. Test cache keys with the actual
  origin mapping. For untrusted files use a separate registrable domain
  without application cookies, enforce attachment and `nosniff` headers and
  restrict cross-origin access. Never allow CDN paths to expose listings,
  control metadata or uploads.

## Use the Studio API

Get the current object ID, path and SHA-256 from admitted object metadata.
The typed SDK checks a resolved URL against the drive's placement origin.

```ts
import type { Client } from '@zero/framework';
import type { StorageDeliveryRequest } from '@zero/framework/storage';

/** Resolve only the selected revision. Call from the download action. */
export async function getDelivery(
  client: Client, driveId: string,
  file: Pick<StorageDeliveryRequest, 'path' | 'objectId' | 'checksum'>,
) {
  return client.storageStudio.resolveDelivery(driveId, file);
}
```

The underlying endpoint accepts `POST /storage/drives/:driveId/delivery` with
JSON `{ action, path, objectId, checksum, operationId? }`. The client SDK
handles authenticated transport and scope changes.

| Action | SDK on `client.storageStudio` | Result |
| --- | --- | --- |
| `inspect` | `inspectDelivery(driveId, file)` | Current kind, optional release state and action flags. No URL issued. |
| `resolve` | `resolveDelivery(driveId, file)` | Use the returned URL when available. A `zero` result uses the existing authenticated download. |
| `publish` | `publishDelivery(driveId, file, { operationId })` | Administrator explicitly approves one eligible public revision. Inspect the result, then resolve the published version. |
| `withdraw` | `withdrawDelivery(driveId, file, { operationId })` | Administrator requests removal. Distinguish withdrawing from unpublished. |

Generate a fresh operation ID for each intentional mutation. Keep the same
ID and exact revision for an uncertain retry within 24 hours. Inspect the current state before retrying later. Refresh the selection after
conflict or access changes. Never synthesize a CDN path from a checksum or
silently fall back to another origin on a failed authorization.

Resolving a protected URL requires an authenticated session bearer. The
profile lifetime defaults to 120 seconds and accepts integer values from 2
through 120. A shorter session or Studio capability limit takes priority.
Treat the returned `expiresAt` as an
absolute Unix timestamp in **milliseconds**. Request a fresh resolution for
an expired link. Set `referrerPolicy="no-referrer"` on browser links.

## Publish public images

1. Verify rights and actual content, including embedded metadata. Approve
   only permanently distributable PNG, JPEG or WebP. A public object or
   drive flag permits anonymous Zero reads. CDN publication still requires
   the file's own public flag and explicit approval of the selected revision. A public copy can be read as
   soon as it reaches its destination.
2. For R2, attach a [custom domain](https://developers.cloudflare.com/r2/buckets/public-buckets/)
   to the public release bucket only. Disable `r2.dev`. Enable caching of
   successful image responses and optionally
   [Smart Tiered Cache](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/).
   For S3, attach a separate public CloudFront distribution with the origin
   controls below and allow access only to `published/*`.
3. Resolve the versioned URL after publishing. Cache by immutable path.
   Avoid negative caching. Disable any automatic recompression or image
   transformation that would change the approved bytes.
4. Withdraw before removing the configuration or its credentials. Optional
   [Cloudflare purge](https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-single-file/)
   needs zone-scoped cache purge authority. It targets one exact URL.
   [CloudFront invalidation](https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_CreateInvalidation.html)
   requires `cloudfront:CreateInvalidation` for that distribution. Retries
   reuse the provider reference until the response confirms completion.
   Without purge credentials, arrange manual eviction or allow for the full
   cache lifetime. Verify origin deletion, each alias and every cache-key
   variant independently. A provider receipt does not prove that copies in
   browsers or intermediaries have disappeared.

## Run private R2 delivery through a Worker

Create an isolated Worker project that depends on the same Zero package.
Use this module entry and bundle the installed Worker export.

```ts
export { default } from '@zero/framework/storage/worker';
```

- Bind `R2` to the matching private bucket. Disable public bucket hostnames.
  Set `ZERO_ORIGIN` to the exact HTTPS origin of the app without a path or
  trailing slash. Store `ZERO_EDGE_SECRET` as a Worker secret and supply
  the identical value as `delivery.secret` in Zero. Use a cryptographically
  random value with at least 32 random bytes, encoded as unpadded base64url.
- Route the configured hostname only through this Worker. Disable automatic
  response caching before authorization. Protect the server's
  `POST /storage/edge/authorize` endpoint with TLS and network controls.
  The Worker sends `X-Zero-Edge-Secret` and JSON `{ url, method }` directly
  to Zero. Never forward browser cookies or a Guardian bearer to the Worker.
  The checks must reach the **same Zero runtime that issued the ticket**.
  Provide explicit sticky routing for this server-to-server hop. Browser
  affinity cookies alone cannot route it. Use ordinary Zero downloads when
  this guarantee is unavailable.
- GET, HEAD, conditional and range requests require a current authorization
  decision. The Worker rechecks after an origin or cache lookup before
  delivering data. Denial produces 403. An unavailable authority or invalid
  origin response produces 503. A valid single explicit or open-ended byte
  interval receives 206. Unsupported suffix, multiple or unsatisfiable
  ranges receive 416 before R2 reads. See the
  [R2 range contract](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).
- Optional string binding `CACHE_SMALL_OBJECTS="true"` caches complete
  nonempty objects up to 8 MiB for five minutes in the serving location.
  It never caches a 206, user credential, access decision or denial. The
  [Worker Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)
  does not provide tiered caching for these writes. The browser response
  remains private and non-cacheable.

## Set up CloudFront for S3

Use separate public and restricted distributions. Each origin is a private
regional S3 REST bucket with public access blocked, bucket-owner-enforced
ownership and [Origin Access Control](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)
set to always sign. Restrict the CloudFront service principal to
`s3:GetObject` on just that distribution's delivery prefix and the exact
`AWS:SourceArn`. Grant scoped KMS decryption when using SSE-KMS. No S3
website endpoints. Verify that anonymous S3 reads fail.

For private downloads use a dedicated bucket and allow only `objects/*`.
Require viewer signatures for **all** cache behaviors including the default.
Restrict viewer methods to HTTPS reads. Add the public key to a
[trusted key group](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-trusted-signers.html).
Configure its public key ID and corresponding RSA 2048 or ECDSA P-256 private
key in PEM format on Zero. Rotate with an overlap covering deployment and
outstanding grants. Zero signs SHA-256 custom policies for exact immutable
object paths with the [CloudFront custom policy format](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-creating-signed-url-custom-policy.html).
Keep unique paths in the cache key. Do not key isolation on
aliases alone. Disable caching on authorization and cookie-exchange routes.

[CloudFront checks expiry at request start](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-signed-urls.html).
A transfer can finish after expiry. Resuming or starting another range may
need a fresh URL. Neither logout nor invalidation revokes a single issued
signature. Invalid ranges can yield a full response and cache-enabled
whole-object fetches over 50 GB can fail. See
[CloudFront range behavior](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RangeGETs.html).

The Studio resolver issues signed URLs only. The separate server helper
`issueCloudFrontCookies(profile, assetPrefix, expiresAtMs)` supports an
app-owned, already authorized set such as `asset-id/version-id`. Never pass
a drive or tenant prefix. Verify entitlement to every child, limit expiry
to the session and asset lifetime, and serve each of the four returned
`cookies` as a separate `Set-Cookie` header from a protected exchange on the
delivery host. These are path-scoped, host-only, Secure, HttpOnly, SameSite=Lax
session cookies. Cross-site subresources may not send them. Use individual
URLs if the client cannot support that exchange. The helper does not create
a playlist, endpoint or permission. See
[signed-cookie policies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-setting-signed-cookie-custom-policy.html).

## Verify before rollout

Compare the checksum, headers and status of one synthetic asset through
Zero and each selected path. Exercise cold and warm reads in two regions.
Try an unsigned request on every restricted hostname, wrong tenant, changed
revision, expired link, range resume, revoked reader and unavailable
authority. Confirm that the Worker denies even a warm hit. Test public
withdrawal with an interrupted purge and verify the retry. Measure app
bandwidth, time to first byte, provider reads, Worker calls and invalidation
costs. Keep the prior configuration available until cleanup has completed.
