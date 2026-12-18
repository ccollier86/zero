/** Exercise copied Guardian forms and their browser-safe external dependencies. */
import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addZeroSource } from './copy';
import { buildSourceCopyBrowserFixture } from './test-support/build-source-copy-fixture';

test('zero add components/auth builds social login and hosted native continuation without server sources', async () => {
  const scratch = Bun.env.PROJECT_SCRATCH_DIR ?? tmpdir();
  await mkdir(scratch, { recursive: true });
  const targetDir = await mkdtemp(join(scratch, 'auth-copy-'));
  try {
    const root = resolve(import.meta.dir, '../..');
    const installed = join(root, 'node_modules');
    const modules = join(targetDir, 'node_modules');
    await mkdir(join(modules, '@zero'), { recursive: true });
    await Promise.all((await readdir(installed)).filter(name => name !== '@zero')
      .map(name => symlink(join(installed, name), join(modules, name))));
    await symlink(root, join(modules, '@zero/framework'), 'dir');
    await writeFile(join(targetDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
      target: 'ES2022', jsx: 'react-jsx', moduleResolution: 'Bundler', paths: { '@/*': ['./*'] },
    } }));
    const result = await addZeroSource({ targetDir, items: ['components/auth'] });
    expect(result.filesWritten).toContain('components/auth/social-enrollment.tsx');
    expect(result.filesWritten).toContain('components/auth/use-native-auth-route.ts');
    expect(result.filesWritten.some(name => name.startsWith('auth/') || name.startsWith('frontend/'))).toBe(false);
    await writeFile(join(targetDir, 'entry.ts'), [
      "export * from './components/auth';",
      "export { parseTenantSwitcherHandoff, runTenantSwitch } from './components/auth/tenant-switcher';",
    ].join('\n'));
    await buildSourceCopyBrowserFixture('entry.ts', join(targetDir, 'dist'), targetDir);
    const output = await Bun.file(join(targetDir, 'dist/entry.js')).text();
    expect(output.includes('zero_social')).toBe(true);
    expect(output.includes('normalizeNativeAuthContinuation')).toBe(true);
    expect(output.includes('GOOGLE_CLIENT_SECRET') || output.includes('GITHUB_CLIENT_SECRET')).toBe(false);
  } finally {
    await rm(targetDir, { recursive: true, force: true });
  }
}, 120_000);
