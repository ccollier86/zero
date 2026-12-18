/** Offline verification of scoped grants, provider wire formats and withdrawal receipts. */

import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import {
  issueCloudFrontCookies, issueCloudFrontUrl, issueWorkerUrl, publicDeliveryUrl, purgeCloudUrl,
  validateCloudDeliveryConfig, verifyWorkerTicket, type CloudDeliveryConfig,
} from './cloud-delivery';

const origin = 'https://delivery.example.test';
const publicConfig = { type: 'public', baseUrl: origin + '/assets/' } as const;
const worker = { type: 'worker', baseUrl: origin + '/edge', secret: 'synthetic-only-'.repeat(3) } as const;
const file = 'release/v2/file.png';

describe('delivery settings', () => {
  test('captures a canonical immutable origin and exact relative release path', () => {
    const profile = validateCloudDeliveryConfig(publicConfig);
    expect(Object.isFrozen(profile)).toBe(true);
    expect(publicDeliveryUrl(profile, file)).toBe(origin + '/assets/' + file);
    expect(() => publicDeliveryUrl(worker, file)).toThrow();
    expect(() => issueWorkerUrl(publicConfig, file, 'x', Date.now() + 1000)).toThrow();
    expect(() => issueCloudFrontUrl(publicConfig, file, Date.now() + 1000)).toThrow();
    for (const path of ['', '/x', 'x/', 'x//y', '../dir', 'x/./test', 'x/%2e', 'a/*', 'x?file=other',
      'a#fragment', 'x;y', 'x\\y', 'x\n', 'z'.repeat(1025)]) {
      expect(() => publicDeliveryUrl(profile, path)).toThrow();
    }
  });

  test('rejects ambiguous origins, mixed options, unsafe credentials and oversized lifetimes', () => {
    for (const baseUrl of ['http://media.test', origin + '?', origin + '/#', origin + '/..', origin + '//',
      'https://host@delivery.test', 'https://a.example.test:443', 'https://x.r2.dev', 'https://s3.amazonaws.com',
      'https://a.r2.cloudflarestorage.com', origin + '/%20', origin + '/path*', origin + '/\\other']) {
      expect(() => validateCloudDeliveryConfig({ ...publicConfig, baseUrl })).toThrow();
    }
    for (const value of [null, [], { ...worker, ttlSeconds: 121 }, { ...worker, ttlSeconds: 1.5 },
      { ...worker, secret: 'x' }, { ...worker, secret: worker.secret + '\n' }, { ...worker, keyPairId: 'x' },
      { ...publicConfig, ttlSeconds: 2 }, { ...publicConfig, purge: { type: 'cloudfront' } },
      { type: 'cloudfront', baseUrl: origin, keyPairId: 'X', privateKey: 'bad' }]) {
      expect(() => validateCloudDeliveryConfig(value)).toThrow();
    }
  });
});

/** Decode CloudFront's alphabet independently of the production signer. */
function unbase64(value: string) {
  return Buffer.from(value.replaceAll('-', '+').replaceAll('~', '/').replaceAll('_', '='), 'base64');
}

/** Check the signature and complete claims, including actual expiry rather than a rounded-up lifetime. */
function assertSigned(
  fields: Record<string, string>, key: KeyObject, resource: string, expiresAt: number,
) {
  const policy = unbase64(fields.Policy);
  expect(fields['Hash-Algorithm']).toBe('SHA256');
  expect(fields['Key-Pair-Id']).toBe('K12345');
  expect(verify('sha256', policy, key, unbase64(fields.Signature))).toBe(true);
  expect(JSON.parse(policy.toString())).toEqual({
    Statement: [{ Resource: resource, Condition: { DateLessThan: { 'AWS:EpochTime': expiresAt / 1000 } } }],
  });
}

describe('CloudFront custom policy', () => {
  for (const algorithm of ['rsa', 'ec']) {
    test(algorithm + ' signs one exact URL and host-only asset cookies with bounded expiry', () => {
      const pair = algorithm === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 })
        : generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const config = validateCloudDeliveryConfig({
        type: 'cloudfront', baseUrl: origin + '/downloads', keyPairId: 'K12345', ttlSeconds: 30,
        privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      });
      const expiresAt = Date.now() + 10_000;
      const grant = issueCloudFrontUrl(config, file, expiresAt);
      expect(grant.expiresAt).toBe(Math.floor(expiresAt / 1000) * 1000);
      const resource = origin + '/downloads/' + file;
      const url = new URL(grant.url);
      expect(url.origin + url.pathname).toBe(resource);
      assertSigned(Object.fromEntries(url.searchParams), pair.publicKey, resource, grant.expiresAt);
      const batch = issueCloudFrontCookies(config, 'asset/v3', Date.now() + 60_000);
      expect(batch.expiresAt).toBeLessThanOrEqual(Date.now() + 30_000);
      expect(batch.cookies).toHaveLength(4);
      const fields: Record<string, string> = {};
      for (const header of batch.cookies) {
        expect(header.endsWith('; Path=/downloads/asset/v3/; Secure; HttpOnly; SameSite=Lax')).toBe(true);
        expect(header).not.toContain('Domain=');
        const [key, value] = header.split(';')[0].replace(/^CloudFront-/, '').split('=');
        fields[key] = value;
      }
      assertSigned(fields, pair.publicKey, origin + '/downloads/asset/v3/*', batch.expiresAt);
      for (const prefix of ['drive', '', 'tenant/../', 'tenant/*']) {
        expect(() => issueCloudFrontCookies(config, prefix, expiresAt)).toThrow();
      }
      expect(() => issueCloudFrontUrl(config, 'x', Date.now() - 1)).toThrow();
      expect(() => issueCloudFrontUrl(config, 'x', NaN)).toThrow();
    });
  }

  test('rejects unsupported key sizes', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    expect(() => validateCloudDeliveryConfig({
      type: 'cloudfront', baseUrl: origin, keyPairId: 'X',
      privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    })).toThrow();
  });
});

test('Worker envelope binds the path, exact audience, proof, TTL and secret', () => {
  const proof = 'synthetic-private-proof 🧪';
  const issued = issueWorkerUrl(worker, file, proof, Date.now() + 300_000);
  expect(issued.url).not.toContain('synthetic');
  expect(issued.expiresAt).toBeLessThanOrEqual(Date.now() + 120_000);
  expect(verifyWorkerTicket(worker, issued.url)).toEqual({ path: file, proof, expiresAt: issued.expiresAt });
  const other = { ...worker, baseUrl: 'https://other.test/edge' };
  expect(verifyWorkerTicket(other, issued.url.replace(origin, 'https://other.test'))).toBeNull();
  expect(verifyWorkerTicket({ ...worker, secret: worker.secret + '2' }, issued.url)).toBeNull();
  expect(verifyWorkerTicket({ ...worker, ttlSeconds: 10 }, issued.url)).toBeNull();
  for (const tampered of [issued.url.slice(0, -4), issued.url + '&ticket=2', issued.url.replace('v2', 'v3'),
    issued.url.replace('v2', '../v2'), issued.url + '=', issued.url.replace('ticket=', 'token=')]) {
    expect(verifyWorkerTicket(worker, tampered)).toBeNull();
  }
  expect(() => issueWorkerUrl(worker, file, proof, Date.now() - 1)).toThrow();
});

test('public Cloudflare purge targets one canonical URL, fails closed on ambiguous receipts', async () => {
  const config: CloudDeliveryConfig = {
    ...publicConfig, purge: { type: 'cloudflare', zoneId: 'b'.repeat(32), apiToken: 'synthetic-purge' },
  };
  const requests: Request[] = [];
  const ok = await purgeCloudUrl(config, file, 'op1', async req => {
    requests.push(req);
    return Response.json({ success: true, result: { id: 'ack' }, errors: [] });
  });
  expect(ok).toBe(true);
  expect(requests).toHaveLength(1);
  expect(requests[0].url).toBe('https://api.cloudflare.com/client/v4/zones/' + 'b'.repeat(32) + '/purge_cache');
  expect(requests[0].method).toBe('POST');
  expect(requests[0].redirect).toBe('error');
  expect(requests[0].headers.get('authorization')).toBe('Bearer synthetic-purge');
  expect(await requests[0].json()).toEqual({ files: [origin + '/assets/' + file] });
  for (const response of [new Response('x'.repeat(16385)), Response.json({ success: false }),
    Response.json({ success: true }), new Response(null, { status: 503 })]) {
    expect(await purgeCloudUrl(config, file, 'op1', async () => response)).toBe(false);
  }
  let contacted = false;
  const block = async () => { contacted = true; throw new Error(); };
  expect(await purgeCloudUrl(publicConfig, file, 'op1', block)).toBe(false);
  expect(await purgeCloudUrl(config, '*', 'op1', block)).toBe(false);
  expect(await purgeCloudUrl(worker, file, 'op1', block)).toBe(false);
  expect(contacted).toBe(false);
});

test('CloudFront purge signs a single invalidation, repeats its reference until completion', async () => {
  const config: CloudDeliveryConfig = {
    ...publicConfig, purge: { type: 'cloudfront', distributionId: 'E123', accessKeyId: 'SYNTHETIC',
      secretAccessKey: 'synthetic-aws-secret', sessionToken: 'synthetic-session' },
  };
  const requests: Request[] = [];
  const bodies: string[] = [];
  const send = async (req: Request) => {
    requests.push(req);
    const body = await req.text();
    bodies.push(body);
    const status = requests.length === 1 ? 'InProgress' : 'Completed';
    return new Response('<Invalidation>' + body + '<Status>' + status + '</Status></Invalidation>', { status: 201 });
  };
  expect(await purgeCloudUrl(config, file, 'op123', send)).toBe(false);
  expect(await purgeCloudUrl(config, file, 'op123', send)).toBe(true);
  expect(bodies[0]).toBe(bodies[1]);
  expect(bodies[0]).toContain('<Path>/assets/' + file + '</Path>');
  expect(bodies[0]).not.toContain('op123');
  expect(requests[0].url).toBe('https://cloudfront.amazonaws.com/2020-05-31/distribution/E123/invalidation');
  expect(requests[0].headers.get('authorization')).toContain('/us-east-1/cloudfront/aws4_request');
  expect(requests[0].headers.get('x-amz-security-token')).toBe('synthetic-session');
  expect(requests[0].redirect).toBe('error');
});
