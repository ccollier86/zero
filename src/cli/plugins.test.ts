/** Exercise installed-style CLI routing with no application config, secret access or file writes. */
import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { providerSetup } from './plugins';

test('plugins list and setup expose only opted-in server configuration and exact callbacks', async () => {
  const list = providerSetup(['--list']);
  for (const name of ['Google', 'GitHub', 'Cloudflare R2', 'Amazon S3']) expect(list).toContain(name);
  const cli = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'run.ts'),
    'plugins', 'setup', 'google', 'github', '--origin', 'https://my.example.test/'], {
    stdout: 'pipe', stderr: 'pipe', env: { GOOGLE_CLIENT_SECRET: 'synthetic-not-for-output' },
  });
  const output = await new Response(cli.stdout).text();
  expect(await cli.exited).toBe(0);
  expect(output).not.toContain('synthetic-not-for-output');
  expect(output).toContain('auth: { social: { google: true, github: true } }');
  for (const id of ['google', 'github']) expect(output).toContain('https://my.example.test/auth/social/' + id + '/callback');
  expect(output).not.toContain('AWS_');
  expect(providerSetup(['setup', 'google'])).not.toContain('GITHUB_');
});

test('storage setup names private buckets and leaves public delivery and moves off', () => {
  const storage = providerSetup(['setup', 'r2', 's3']);
  expect(storage).toContain("r2_private: cloudBucketFromEnv('r2'");
  expect(storage).toContain("s3_files: 's3_private'");
  expect(storage).toContain('AWS_REGION');
  expect(storage).toContain('R2_ACCOUNT_ID');
  expect(storage).not.toContain('migrate: true');
  expect(storage).not.toContain('publishTo');
  expect(storage).not.toContain('auth:');
});

test('setup rejects unknown providers and ambiguous or unsafe callback origins', () => {
  for (const args of [[], ['constructor'], ['unknown'], ['google', '--origin'], ['google', '--origin', 'http://example.org'],
    ['google', '--origin', 'https://id:password@example.test'], ['github', '--origin', 'https://example.test/login']]) {
    expect(() => providerSetup(['setup', ...args])).toThrow();
  }
});
