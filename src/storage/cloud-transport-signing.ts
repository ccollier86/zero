/**
 * A private S3-compatible REST signer for exact versions, conditional writes
 * and multipart receipts. No process-wide credential or endpoint fallback.
 */
import { createHash } from 'node:crypto';
import { AwsV4Signer } from 'aws4fetch';
import { StorageDomainError } from './storage-domain-error';

interface BucketCredentials {
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** Numeric loopback origin only, for synthetic provider tests. */
  readonly endpoint?: string;
}

export type CloudBucketConfig = BucketCredentials & (
  | { readonly type: 'r2'; readonly accountId: string }
  | { readonly type: 's3'; readonly region: string; readonly sessionToken?: string; readonly expectedBucketOwner?: string }
);

/** Reject credentials that could change canonical headers or request scope. */
function token(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && /^[!-~]+$/u.test(value);
}

/** Validate trusted server settings synchronously without opening connections. */
export function validateCloudBucket(config: CloudBucketConfig): void {
  const invalid = () => new StorageDomainError('STORAGE_INPUT_INVALID', 'Invalid cloud bucket configuration.');
  if (!config || !token(config.bucket, 63) || !/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/u.test(config.bucket)
    || /\.\.|\.-|-\.|^\d+\.\d+\.\d+\.\d+$/u.test(config.bucket)
    || !token(config.accessKeyId, 128) || !/^[\w.-]+$/u.test(config.accessKeyId)
    || !token(config.secretAccessKey, 512)) throw invalid();
  if (config.endpoint !== undefined) {
    const port = typeof config.endpoint === 'string'
      && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u.exec(config.endpoint)?.[1];
    if (!port || Number(port) > 65535) throw invalid();
  }
  if (config.type === 's3') {
    if (!token(config.region, 40) || !/^[a-z]{2}(-[a-z]+){1,3}-\d+$/u.test(config.region)
      || (config.sessionToken !== undefined && !token(config.sessionToken, 8192))
      || (config.expectedBucketOwner !== undefined && (typeof config.expectedBucketOwner !== 'string'
        || !/^\d{12}$/u.test(config.expectedBucketOwner)))) throw invalid();
  } else if (config.type !== 'r2' || !token(config.accountId, 32) || !/^[a-f0-9]{32}$/u.test(config.accountId)
    || config.bucket.includes('.')) throw invalid();
}

/** Build only provider-owned origins. Dotted buckets need path-style HTTPS. */
function bucketUrl(config: CloudBucketConfig): string {
  if (config.endpoint) return config.endpoint + '/' + config.bucket;
  if (config.type === 'r2') {
    return 'https://' + config.accountId + '.r2.cloudflarestorage.com/' + config.bucket;
  }
  const suffix = config.region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
  const host = 's3.' + config.region + '.' + suffix;
  return config.bucket.includes('.') ? 'https://' + host + '/' + config.bucket
    : 'https://' + config.bucket + '.' + host;
}

/** SigV4 encodes space as %20 and preserves only unreserved characters. */
function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/gu, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

/** Physical keys are opaque, server-generated paths. Reject normalization. */
function objectUrl(config: CloudBucketConfig, key: string, query: Record<string, string>): URL {
  if (!key || key.length > 1024 || Buffer.byteLength(key) > 1024
    || key.split('/').some(segment => !segment || segment === '.' || segment === '..')
    || /[\x00-\x1f\x7f\\]/u.test(key)) {
    throw new StorageDomainError('STORAGE_INPUT_INVALID', 'Invalid cloud object key.');
  }
  const url = new URL(bucketUrl(config) + '/' + key.split('/').map(encode).join('/'));
  url.search = Object.entries(query).map(([k, v]) => encode(k) + '=' + encode(v)).sort().join('&');
  return url;
}

export interface CloudRequest {
  method: 'PUT' | 'GET' | 'DELETE' | 'HEAD' | 'POST';
  key: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer> | string;
}

/**
 * Sign only server-selected operations, hashing each part's exact wire bytes.
 * Use the signer alone. Provider retries must stay with Storage's journal.
 */
export function signCloudRequest(config: CloudBucketConfig, request: CloudRequest) {
  const headers: Record<string, string> = {
    ...request.headers,
    'x-amz-content-sha256': createHash('sha256').update(request.body ?? '').digest('hex'),
  };
  if (config.type === 's3' && config.expectedBucketOwner) {
    headers['x-amz-expected-bucket-owner'] = config.expectedBucketOwner;
  }
  return new AwsV4Signer({
    service: 's3', region: config.type === 's3' ? config.region : 'auto',
    accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey,
    sessionToken: config.type === 's3' ? config.sessionToken : undefined,
    method: request.method, url: objectUrl(config, request.key, request.query ?? {}).href,
    headers, allHeaders: true,
  }).sign();
}
