/** Offline SDK pins, independent Git history, failure cleanup and dispatch. */
import { expect, test } from 'bun:test';
import { mkdtemp, writeFile, mkdir, readdir, rm, symlink, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installSdk, nativeSdk } from './sdk';
import { command } from './stable-release';

test('private SDK setup emits exact, matching SwiftPM, Cargo and Android revisions', async () => {
  const pins = JSON.parse(await nativeSdk(['list', '--json']));
  expect(Object.keys(pins)).toEqual(['swift', 'rust', 'android']);
  for (const name of ['swift', 'rust', 'android']) {
    const { repository, revision } = pins[name];
    expect(repository).toBe(`https://github.com/ccollier86/zero-${name}.git`);
    expect(revision).toMatch(/^[0-9a-f]{40}$/);
    const setup = await nativeSdk(['setup', name]);
    expect(setup).toContain(repository);
    expect(setup).toContain(revision);
    if (name === 'swift') expect(setup).toContain('.product(name: "ZeroSwift", package: "zero-swift")');
    else if (name === 'android') {
      expect(setup).toContain('includeBuild("../zero-android")');
      expect(setup).toContain(`implementation("dev.zero:zero-android:${pins.android.version}")`);
      expect(await nativeSdk(['setup', 'kotlin'])).toEqual(setup);
    } else {
      expect(setup.match(/rev = "/g)).toHaveLength(3);
      expect(setup).not.toContain('features = ["fixture"]');
    }
  }
  for (const args of [['setup'], ['setup', 'constructor'], ['list', '--bad'], ['verify', 'swift'],
    ['install', 'rust', '--force'], ['install', 'swift', 'dest', 'extra'], ['remove', 'swift', '.']]) {
    await expect(nativeSdk(args)).rejects.toThrow('zero sdk list');
  }
  const entry = fileURLToPath(new URL('../cli/run.ts', import.meta.url));
  const run = (...args: string[]) => command(['bun', '--no-env-file', entry, ...args], import.meta.dir);
  expect(await run('--help')).toContain('sdk ');
  expect(JSON.parse(await run('sdk', 'list', '--json'))).toEqual(pins);
  await expect(run('sdk', 'install', 'other', 'oops')).rejects.toThrow('zero sdk list');
});

test('installs a detached pin even after main moves, and keeps unrelated files intact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'zero-sdk-test-'));
  try {
    const repo = join(root, 'local-origin');
    await mkdir(repo);
    const git = (...args: string[]) => command(['git', ...args], repo);
    await git('init', '-b', 'main');
    await git('config', 'user.name', 'Test');
    await git('config', 'user.email', 'test@example.invalid');
    const file = join(repo, 'README.md');
    await writeFile(file, 'reviewed');
    await git('add', 'README.md');
    await git('commit', '-m', 'reviewed');
    const revision = await git('rev-parse', 'HEAD');
    await writeFile(file, 'next');
    await git('commit', '-am', 'next');
    const target = join(root, 'path with spaces');
    const pin = { repository: repo, revision };
    await installSdk(pin, target);
    expect(await command(['git', 'rev-parse', 'HEAD'], target)).toBe(revision);
    expect(await command(['git', 'branch', '--show-current'], target)).toBe('');
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('reviewed');
    await expect(nativeSdk(['verify', 'rust', target])).rejects.toThrow('revision differs');
    await expect(installSdk(pin, target)).rejects.toThrow('already exists');
    const empty = join(root, 'empty');
    await mkdir(empty);
    await expect(installSdk(pin, empty)).rejects.toThrow('already exists');
    const link = join(root, 'existing link');
    await symlink(target, link, 'dir');
    await expect(installSdk(pin, link)).rejects.toThrow('already exists');
    await git('checkout', '-b', 'pending');
    await writeFile(file, 'unmerged');
    await git('commit', '-am', 'topic-only');
    const unmerged = await git('rev-parse', 'HEAD');
    await git('checkout', 'main');
    const before = (await readdir(root)).sort();
    await expect(installSdk({ ...pin, revision: unmerged }, join(root, 'pending-only'))).rejects.toThrow('pinned revision');
    await expect(installSdk({ ...pin, revision: '0'.repeat(40) }, join(root, 'no-pin'))).rejects.toThrow('pinned revision');
    expect((await readdir(root)).sort()).toEqual(before);
    expect(await readFile(file, 'utf8')).toBe('next');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
