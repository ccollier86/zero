/** Server-only bucket registrations and exact drive placements. */
import { resolveCloudMultipart, type CloudMultipartConfig } from './cloud-multipart';
import { assertKnownKeys, assertPlainObject } from './storage-config-validation';
import { validateCloudDeliveryConfig, type CloudDeliveryConfig } from './cloud-delivery-config';
import { validateCloudBucket, type CloudBucketConfig } from './cloud-transport-signing';

export interface CloudDriveConfig {
  /** Registered bucket name or 'local' to move files back. */
  readonly bucket: string;
  /** Required for an organization drive in multi mode. */
  readonly tenantId?: string;
  /** Explicit permission to move existing file bytes on startup. */
  readonly migrate?: boolean;
  readonly delivery?: CloudDeliveryConfig;
  /** Separate destination for explicitly approved public images. */
  readonly publishTo?: string;
}

export interface StorageCloudConfig {
  /** Opt in to bounded concurrent multipart PUTs. Omit for sequential uploads. */
  readonly multipart?: CloudMultipartConfig;
  readonly buckets: Readonly<Record<string, CloudBucketConfig>>;
  readonly drives: Readonly<Record<string, string | CloudDriveConfig | readonly CloudDriveConfig[]>>;
}

/** Look up standard server environment variables. No ambient client or network calls. */
export function cloudBucketFromEnv(
  type: 'r2' | 's3',
  bucket: string,
  prefix = type === 'r2' ? 'R2' : 'AWS',
  env: Record<string, string | undefined> = Bun.env,
): CloudBucketConfig {
  const accessKeyId = env[prefix + '_ACCESS_KEY_ID'] ?? '';
  const secretAccessKey = env[prefix + '_SECRET_ACCESS_KEY'] ?? '';
  const config: CloudBucketConfig =
    type === 'r2'
      ? { type, bucket, accessKeyId, secretAccessKey, accountId: env[prefix + '_ACCOUNT_ID'] ?? '' }
      : {
          type,
          bucket,
          accessKeyId,
          secretAccessKey,
          region: env[prefix + '_REGION'] ?? '',
          sessionToken: env[prefix + '_SESSION_TOKEN'],
          expectedBucketOwner: env[prefix + '_EXPECTED_BUCKET_OWNER'],
        };
  validateCloudBucket(config);
  return Object.freeze(config);
}

/** Stable destination independent of credential rotation and aliases. */
export function cloudIdentity(bucket: CloudBucketConfig): string {
  return new Bun.CryptoHasher('sha256')
    .update(
      JSON.stringify([
        bucket.type,
        bucket.bucket,
        bucket.endpoint,
        bucket.type === 's3' ? bucket.region : bucket.accountId,
      ]),
    )
    .digest('hex');
}

export type CloudRule = CloudDriveConfig & { readonly driveKey: string };
export interface CloudRegistry {
  readonly multipart?: CloudMultipartConfig;
  readonly buckets: Readonly<Record<string, CloudBucketConfig>>;
  readonly rules: readonly CloudRule[];
}

const name = /^[a-z][a-z0-9_-]{0,99}$/;

/** Reject ambiguous or unsafe pairings at startup, without logging secret values. */
export function resolveStorageCloud(config: StorageCloudConfig): CloudRegistry {
  assertKnownKeys(
    assertPlainObject(config, 'storage.cloud'),
    new Set(['buckets', 'drives', 'multipart']),
    'storage.cloud',
  );
  const buckets: Record<string, CloudBucketConfig> = Object.create(null);
  const privateIds = new Set<string>();
  const publicIds = new Set<string>();
  const identities = new Set<string>();
  const invalid = (): never => {
    throw new Error('[storage] Invalid cloud placement. Check the drive, bucket and delivery policy.');
  };
  for (const [key, value] of Object.entries(assertPlainObject(config.buckets, 'storage.cloud.buckets'))) {
    if (!name.test(key) || key === 'local') invalid();
    assertKnownKeys(
      assertPlainObject(value, 'storage bucket'),
      new Set([
        'type',
        'bucket',
        'accessKeyId',
        'secretAccessKey',
        'endpoint',
        ...(value.type === 's3' ? ['region', 'sessionToken', 'expectedBucketOwner'] : ['accountId']),
      ]),
      'storage bucket',
    );
    validateCloudBucket(value);
    const id = JSON.stringify([value.type, value.type === 'r2' ? value.accountId : '', value.bucket]);
    if (identities.has(id)) invalid();
    identities.add(id);
    buckets[key] = Object.freeze({ ...value });
  }
  const rules: CloudRule[] = [];
  const origins = new Map<string, string>();
  for (const [driveKey, input] of Object.entries(assertPlainObject(config.drives, 'storage.cloud.drives'))) {
    if (!name.test(driveKey)) invalid();
    const scopes = new Set<string | undefined>();
    const entries: readonly CloudDriveConfig[] =
      typeof input === 'string'
        ? [{ bucket: input }]
        : Array.isArray(input)
          ? input
          : [input as CloudDriveConfig];
    if (!entries.length) invalid();
    for (const entry of entries) {
      assertKnownKeys(
        assertPlainObject(entry, 'cloud drive'),
        new Set(['bucket', 'tenantId', 'delivery', 'migrate', 'publishTo']),
        'cloud drive',
      );
      const { bucket, tenantId, migrate, publishTo } = entry;
      if (
        typeof bucket !== 'string' ||
        (bucket !== 'local' && !buckets[bucket]) ||
        (migrate !== undefined && typeof migrate !== 'boolean') ||
        (tenantId !== undefined &&
          (typeof tenantId !== 'string' ||
            !tenantId.trim() ||
            tenantId.trim() !== tenantId ||
            tenantId.length > 256)) ||
        scopes.has(tenantId)
      )
        invalid();
      scopes.add(tenantId);
      privateIds.add(bucket);
      const delivery = entry.delivery === undefined ? undefined : validateCloudDeliveryConfig(entry.delivery);
      if (delivery?.type === 'public') {
        if (
          !publishTo ||
          typeof publishTo !== 'string' ||
          !buckets[publishTo] ||
          !buckets[bucket] ||
          buckets[publishTo].type !== buckets[bucket].type
        )
          return invalid();
        publicIds.add(publishTo);
        if (delivery.purge && (delivery.purge.type === 'cloudfront') !== (buckets[bucket].type === 's3'))
          invalid();
      } else if (
        publishTo !== undefined ||
        (delivery?.type === 'worker' && buckets[bucket]?.type !== 'r2') ||
        (delivery?.type === 'cloudfront' && buckets[bucket]?.type !== 's3')
      )
        invalid();
      if (delivery) {
        const host = new URL(delivery.baseUrl).origin;
        const identity = JSON.stringify([
          delivery.type,
          publishTo ?? bucket,
          delivery.type === 'public' ? delivery.purge : undefined,
        ]);
        if (origins.has(host) && origins.get(host) !== identity) invalid();
        origins.set(host, identity);
      }
      rules.push(Object.freeze({ driveKey, bucket, tenantId, migrate, delivery, publishTo }));
    }
  }
  for (const id of privateIds) if (publicIds.has(id)) invalid();
  return Object.freeze({
    buckets: Object.freeze(buckets), rules: Object.freeze(rules),
    ...(config.multipart !== undefined && { multipart: resolveCloudMultipart(config.multipart) }),
  });
}
