/**
 * Opt-in physical regression: bun --no-env-file --no-install src/calendar/test-support/managed-deployment/qualify.ts
 * Linux installed check: append --consumer /work/consumer for an independently verified install.
 * The owner verifies the exact archive and provisions dependencies beforehand. This runner never installs or publishes.
 */
import { Database } from 'bun:sqlite';
import { strict as assert } from 'node:assert';
import { copyFile, mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { allocateSyntheticFixture } from '../../../test-support/synthetic-fixture';

async function tail(input: ReadableStream<Uint8Array>) {
  const reader = input.getReader(), decoder = new TextDecoder();
  let result = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return result + decoder.decode();
      result = (result + decoder.decode(chunk.value, { stream: true })).slice(-4096);
    }
  } finally { reader.releaseLock(); }
}

async function qualify(consumer?: string) {
  const source = resolve(import.meta.dir, '../../../..');
  const installed = consumer ? await realpath(dirname(Bun.resolveSync('@zero/framework/package.json', consumer))) : source;
  if (consumer) {
    assert.equal(installed, await realpath(join(consumer, 'node_modules/@zero/framework')));
    assert(relative(consumer, installed).startsWith('node_modules/'), 'Package must be installed inside the selected consumer.');
  }
  const actor = join(installed, 'src/calendar/managed-actor-entry.ts');
  assert.equal(await realpath(actor), actor);
  // A test-side import only. The app has no private imports or actor override.
  const { managedCalendarRealm: realm } = await import(pathToFileURL(join(dirname(actor), 'managed-realm.ts')).href);
  assert.match(realm.fingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.equal(realm.writerAdmission.id, 'zero.calendar.managed.v1');
  const parent = process.platform === 'darwin' ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-managed-compiler'
    : consumer ?? join(tmpdir(), 'zero-calendar-compiler');
  const fixture = await allocateSyntheticFixture(parent, 'calendar-compiler');
  const { root } = fixture;
  try {
    const marker = await Bun.file(join(root, '.storage-synthetic-fixture.json')).json();
    for (const directory of ['state', 'app', 'tmp']) await mkdir(join(root, directory));
    // Link only this marked consumer's dependency, never change the tested package.
    await mkdir(join(root, 'node_modules/@zero'), { recursive: true });
    await symlink(installed, join(root, 'node_modules/@zero/framework'), 'dir');
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'calendar-compiler-fixture', private: true, type: 'module' }));
    for (const peer of ['react', 'react-dom']) {
      const dependency = await realpath(join(consumer ?? source, 'node_modules', peer));
      if (consumer) assert(relative(consumer, dependency).startsWith('node_modules/'), 'Installed peer escaped consumer.');
      await symlink(dependency, join(root, 'node_modules', peer), 'dir');
    }
    for (const entry of ['@zero/framework/server', '@zero/framework/calendar/server']) {
      assert(relative(installed, await realpath(Bun.resolveSync(entry, root))).startsWith('src/'));
    }
    await copyFile(join(import.meta.dir, 'fixture.ts'), join(root, 'fixture.ts'));
    const config = join(root, 'zero.config.ts');
    await writeFile(config, "import { managedCalendarConfig } from './fixture'; export default managedCalendarConfig();\n");
    await writeFile(join(root, 'app/server.ts'), "import config from '../zero.config'; import { exerciseManagedCalendar } from '../fixture'; await exerciseManagedCalendar(config);\n");

    const env = { PATH: process.env.PATH ?? '', TMPDIR: join(root, 'tmp'), SQLITE_TMPDIR: join(root, 'tmp'),
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', NODE_ENV: 'production', CALENDAR_COMPILER_RUN: marker.run_id };
    async function execute(stage: string, ...args: string[]) {
      const child = Bun.spawn([process.execPath, '--no-env-file', '--no-install', ...args],
        { cwd: root, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
      const timer = setTimeout(() => { child.kill('SIGTERM'); }, 180_000);
      try {
        const [code, stdout, stderr] = await Promise.all([child.exited, tail(child.stdout), tail(child.stderr)]);
        if (code !== 0) throw new Error(stage + ' exited ' + code + ': ' + (stderr || stdout).slice(-2500));
      } finally {
        clearTimeout(timer);
        if (child.exitCode === null) { child.kill('SIGTERM'); await child.exited; }
      }
    }

    let owner: unknown;
    for (const mode of ['source', 'bundle', 'reopen'] as const) {
      if (mode === 'bundle') await execute('official build', join(installed, 'src/cli/run.ts'), 'build', '--config', config);
      await execute(mode, mode === 'bundle' ? 'dist/server.js' : 'app/server.ts', mode);
      assert.equal(await Bun.file(join(root, mode + '.closed')).text(), marker.run_id);
      // After orderly server and actor retirement only; never open a live application database.
      const file = join(root, 'state/system.sqlite');
      assert(await Bun.file(file).exists(), 'Missing synthetic SYSTEM ledger.');
      // WAL may need to recreate its temporary SHM sidecar even on a pure SELECT.
      const database = new Database(file, { readwrite: true, create: false });
      try {
        database.exec('PRAGMA query_only = ON');
        const rows = database.query('SELECT owner_id, realm_fingerprint, established FROM main._calendar_owners').all() as {
          owner_id: string; realm_fingerprint: string; established: number;
        }[];
        assert.equal(rows.length, 1); assert.equal(rows[0]!.established, 1);
        assert.equal(rows[0]!.realm_fingerprint, realm.fingerprint);
        if (mode === 'source') owner = rows[0];
        else assert.deepEqual(rows[0], owner);
      } finally { database.close(); }
      console.log('Verified managed Calendar ' + mode + ' · ' + realm.fingerprint);
    }
    return { bun: Bun.version, platform: process.platform, arch: process.arch, installedConsumer: !!consumer, version: realm.version,
      actorFingerprint: realm.fingerprint, officialBuild: true, retainedState: true, sourceReopen: true };
  } finally { await fixture.cleanup(); }
}

const args = process.argv.slice(2);
assert(args.length === 0 || args.length === 2 && args[0] === '--consumer' && args[1], 'Expected optional --consumer path.');
console.log(JSON.stringify(await qualify(args[1] ? await realpath(args[1]) : undefined)));
