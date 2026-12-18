/** Prove server-only drive placement across doctor, the frontend build and a live managed app. */
import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, readdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { cloudBucketFromEnv, type AppStorageConfig, type StorageStudioDrive } from '@zero/framework/storage';
import { generatedBuildConfigSource } from '../../build/build-config-adapter';
import { runPlatformDoctor } from '../../doctor/platform-doctor';
import { packageScratch } from '../../test-support/package-storage';
import { allocateSyntheticFixture } from '../../test-support/synthetic-fixture';
import { prepareAppBuild } from './app-build';
import { createApp } from './app-factory';
import { resolveConfig, type AppConfig } from './types';

const env = {
  R2_ACCESS_KEY_ID: 'synthetic-r2-access-id',
  R2_SECRET_ACCESS_KEY: 'synthetic-r2-secret-value',
  R2_ACCOUNT_ID: 'fedcba9876543210'.repeat(2),
  AWS_ACCESS_KEY_ID: 'synthetic-s3-access-id',
  AWS_SECRET_ACCESS_KEY: 'synthetic-s3-secret-value',
  AWS_SESSION_TOKEN: 'synthetic-s3-session-value',
  AWS_REGION: 'us-east-1',
};
const workerSecret = 'synthetic-worker-authorization-secret';
const r2Name = 'synthetic-private-originals';
const s3Name = 'synthetic-private-reports';
const edge = 'https://edge.example.test';
const distribution = 'https://distribution.example.test';

function managedConfig(root: string, storage: AppStorageConfig): AppConfig {
  return {
    projectRoot: root, db: { mode: 'memory' }, systemDb: { mode: 'memory' }, tables: {},
    auth: { bootstrap: 'public', registration: { mode: 'public' }, accountEmails: { passwordReset: false } },
    email: false, ai: false, kv: false, workflows: false, vector: false, pdf: false, stateSync: false,
    storage, storageDir: join(root, 'storage'),
    appDir: join(root, 'app'), outDir: join(root, 'build'), generatedDir: join(root, 'generated'),
    serverRoutesDir: false, serverMiddlewareDir: false, serverEndpointsDir: false,
    serverResourcesDir: false, serverPluginsDir: false, resourceRoutes: false,
    routeAuth: 'explicit', publicPaths: ['/'], observability: { console: false },
  };
}

test('only configured cloud placements require Guardian and the correct tenancy before startup', () => {
  const config = managedConfig(packageScratch, {
    studio: { enabled: true }, cloud: { buckets: {}, drives: { images: 'local' } },
  });
  const multi: AppConfig = { ...config, auth: { tenancy: 'multi' } };
  const scoped: AppStorageConfig = {
    studio: { enabled: true },
    cloud: { buckets: {}, drives: { images: [
      { bucket: 'local', tenantId: 'synthetic-one' },
      { bucket: 'local', tenantId: 'synthetic-two' },
    ] } },
  };
  expect(() => resolveConfig({ ...config, auth: false }, {})).toThrow('Guardian authentication');
  expect(() => resolveConfig({ ...config, storage: scoped }, {})).toThrow('Omit tenantId');
  expect(() => resolveConfig(multi, {})).toThrow('requires tenantId');
  const report = runPlatformDoctor(multi, { usageAudit: false, env: {} });
  expect(report.findings.some(item => item.code === 'config.invalid' && item.message.includes('tenantId'))).toBe(true);
  expect(resolveConfig({ ...multi, storage: scoped }, {}).storage.cloud?.rules).toHaveLength(2);
  expect(resolveConfig({ ...config, auth: false, storage: {} }, {}).storage.cloud).toBeUndefined();
});

test('doctor warns when public releases are blocked without preventing withdrawal', () => {
  const cloud = {
    buckets: {
      source: cloudBucketFromEnv('r2', r2Name, 'R2', env),
      target: cloudBucketFromEnv('r2', 'synthetic-public-images', 'R2', env),
    },
    drives: { images: {
      bucket: 'source', publishTo: 'target', delivery: { type: 'public', baseUrl: edge },
    } },
  } as const;
  const check = (allowPublicObjects: boolean) => runPlatformDoctor(managedConfig(packageScratch, {
    studio: { enabled: true, publicAccess: { allowPublicObjects } }, cloud,
  }), { usageAudit: false, env: {} });
  const blocked = check(false);
  expect(blocked.ok).toBe(true);
  expect(blocked.findings.some(item =>
    item.code === 'storage.cloud.public_access_disabled' && item.severity === 'warning')).toBe(true);
  expect(check(true).findings.some(item => item.code === 'storage.cloud.public_access_disabled')).toBe(false);
  expect(JSON.stringify(blocked).includes(env.R2_SECRET_ACCESS_KEY)).toBe(false);
});

test('managed cloud storage keeps credentials out of doctor, browser assets, SSR and Studio replies', async () => {
  const fixture = await allocateSyntheticFixture(packageScratch, 'managed-cloud-storage');
  const root = fixture.root;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    const framework = resolve(import.meta.dir, '../../..');
    await mkdir(join(root, 'app'));
    await mkdir(join(root, 'node_modules/@zero'), { recursive: true });
    await symlink(framework, join(root, 'node_modules/@zero/framework'));
    for (const dependency of ['react', 'react-dom']) {
      await symlink(join(framework, 'node_modules', dependency), join(root, 'node_modules', dependency));
    }
    await Bun.write(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { paths: { '@app/*': ['./app/*'] } },
    }));
    await Bun.write(join(root, 'app/page.tsx'),
      "'use client'; export default function Page() { return <main>Managed storage fixture</main>; }");

    const privateKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const privateValues = [
      ...Object.values(env).filter(value => value !== env.AWS_REGION),
      workerSecret, r2Name, s3Name, privateKey.split('\n')[1],
    ];
    const assertSanitized = (output: string) => {
      // Avoid dumping the payload or credentials into a failing test report.
      expect(privateValues.some(value => output.includes(value))).toBe(false);
    };
    const endpoint = 'http://127.0.0.1:1';
    const cloud = {
      buckets: {
        media: { ...cloudBucketFromEnv('r2', r2Name, 'R2', env), endpoint },
        reports: { ...cloudBucketFromEnv('s3', s3Name, 'AWS', env), endpoint },
      },
      drives: {
        images: { bucket: 'media', delivery: { type: 'worker', baseUrl: edge, secret: workerSecret } },
        reports: { bucket: 'reports', delivery: {
          type: 'cloudfront', baseUrl: distribution, keyPairId: 'SYNTHETICKEY', privateKey,
        } },
      },
    } as const;
    const config = managedConfig(root, { studio: { enabled: true }, cloud });
    const doctor = runPlatformDoctor(config, { usageAudit: false, env: {} });
    assertSanitized(JSON.stringify(doctor));
    expect(doctor.findings.filter(item => item.severity === 'error').map(item => item.code)).toEqual([]);
    const invalid = runPlatformDoctor(managedConfig(root, { cloud }), { usageAudit: false, env: {} });
    assertSanitized(JSON.stringify(invalid));
    expect(invalid.findings.some(item => item.code === 'config.invalid' && item.message.includes('storage.studio.enabled'))).toBe(true);
    const invalidCredentials = runPlatformDoctor(managedConfig(root, {
      studio: { enabled: true },
      cloud: { ...cloud, buckets: { ...cloud.buckets, media: {
        ...cloud.buckets.media, secretAccessKey: env.R2_SECRET_ACCESS_KEY + ' invalid',
      } } },
    }), { usageAudit: false, env: {} });
    assertSanitized(JSON.stringify(invalidCredentials));
    expect(invalidCredentials.findings.some(item => item.code === 'config.invalid')).toBe(true);

    const prepared = await prepareAppBuild(config, { mode: 'production' });
    expect(prepared.config.storage.cloud?.rules.length).toBe(2);
    expect(prepared.frontend.clientEntry).toBeDefined();
    assertSanitized(generatedBuildConfigSource(prepared, []));
    assertSanitized(await Bun.file(prepared.privateManifestPath).text());
    for (const asset of await readdir(prepared.config.outDir, { recursive: true, withFileTypes: true })) {
      if (asset.isFile()) assertSanitized(await Bun.file(join(asset.parentPath, asset.name)).text());
    }

    app = await createApp({ ...config, frontendBuild: prepared.manifest });
    app.listen({ hostname: '127.0.0.1', port: 0 });
    const origin = 'http://127.0.0.1:' + app.server!.port;
    const page = await fetch(origin + '/');
    expect(page.status).toBe(200);
    const html = await page.text();
    assertSanitized(html);
    const injected = html.match(/window\.__PLATFORM_CONFIG__=(.*?)<\/script>/s)?.[1];
    expect(injected).toBeDefined();
    expect(Object.hasOwn(JSON.parse(injected!), 'storage')).toBe(false);

    const registration = await fetch(origin + '/auth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'storage-fixture', email: 'storage@example.test', password: 'Synthetic-only-123!' }),
    });
    expect(registration.status).toBe(200);
    const { accessToken } = await registration.json() as { accessToken: string };
    for (const [key, expected] of [
      ['images', { backend: 'r2', delivery: 'worker', origin: edge }],
      ['reports', { backend: 's3', delivery: 'cloudfront', origin: distribution }],
      ['notes', { backend: 'local', delivery: 'zero' }],
    ] as const) {
      const response = await fetch(origin + '/storage/studio/drives', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + accessToken },
        body: JSON.stringify({ operationId: crypto.randomUUID(), owner: 'organization', key, name: key, creatorAccess: 'admin' }),
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      assertSanitized(text);
      const drive = JSON.parse(text).value as StorageStudioDrive;
      expect(drive.placement).toMatchObject(expected);
    }
  } finally {
    await app?.stop(true);
    await fixture.cleanup();
  }
}, 60_000);
