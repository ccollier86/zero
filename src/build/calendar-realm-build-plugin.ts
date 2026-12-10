/** A bundled parent must retain the exact migration identity of its dedicated source calendar actor. */
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface CalendarMigrationSource { readonly up: string; readonly down: string | null }
const REALM_EXPORTS = Object.freeze({
  'realm.ts': 'calendarRealm',
  'series-materialization-realm.ts': 'calendarSeriesMaterializationRealm',
  'series-children-realm.ts': 'calendarSeriesChildrenRealm',
  'series-child-edit-realm.ts': 'calendarSeriesChildEditRealm',
  'series-adopted-edit-realm.ts': 'calendarSeriesAdoptedEditRealm',
  'series-forward-append-realm.ts': 'calendarSeriesForwardAppendRealm',
  'series-horizon-enrollment-realm.ts': 'calendarSeriesHorizonEnrollmentRealm',
  'series-horizon-cutoff-realm.ts': 'calendarSeriesHorizonCutoffRealm',
  'series-horizon-recovery-realm.ts': 'calendarSeriesHorizonRecoveryRealm',
  'series-horizon-settlement-realm.ts': 'calendarSeriesHorizonSettlementRealm',
  'series-horizon-redrive-realm.ts': 'calendarSeriesHorizonRedriveRealm',
} as const);
type CalendarRealmFile = keyof typeof REALM_EXPORTS;
type RealmTarget = Readonly<{ file: CalendarRealmFile; path: string }>;
type RealmSource = RealmTarget & Readonly<{ source: string }>;
type MigrationSources = Readonly<Record<string, CalendarMigrationSource>>;
const realmFiles = Object.keys(REALM_EXPORTS) as CalendarRealmFile[];

function anchorFor(file: CalendarRealmFile): string {
  if (!Object.hasOwn(REALM_EXPORTS, file)) throw new Error('Calendar realm build source target is invalid.');
  return `export const ${REALM_EXPORTS[file]} = defineDatabaseRealm({`;
}
function assertAnchor(source: string, anchor: string): void {
  if (source.split(anchor).length !== 2) throw new Error('Calendar realm build anchor is invalid.');
}

export async function createCalendarRealmBuildPlugin(): Promise<Bun.BunPlugin> {
  // Fixed package sources only: this list is not read from app config or an
  // actor module supplied by a caller. A normal app need not import all of them.
  return createPlugin(realmFiles.map(file => ({ file, path: fileURLToPath(new URL(`../calendar/${file}`, import.meta.url)) })));
}

/** @internal The source seam is build-owned, never a runtime/application configuration option. */
export async function createCalendarRealmBuildPluginForSource(sourcePath: string): Promise<Bun.BunPlugin> {
  const path = resolve(sourcePath);
  if (!/[/\\]calendar[/\\]realm\.ts$/.test(path)) throw new Error('Calendar realm build source path is invalid.');
  return createPlugin([{ file: 'realm.ts', path }]);
}

async function createPlugin(targets: readonly RealmTarget[]): Promise<Bun.BunPlugin> {
  if (/\/\$bunfs\//.test(import.meta.url)) throw new Error('Calendar realm snapshots require the source Bun build CLI.');
  const sources = await Promise.all(targets.map(async ({ file, path }) => {
    const absolute = resolve(path), source = await Bun.file(absolute).text();
    assertAnchor(source, anchorFor(file));
    return { file, path: absolute, source };
  }));
  // A fresh isolated source import is the cache boundary. Repeated builds must
  // not stamp a changed migration with an earlier cached module's source hash.
  const snapshots = await readFreshCalendarMigrationSources(sources);
  const assertUnchanged = async ({ path, source }: RealmSource) => {
    if (await Bun.file(path).text() !== source) throw new Error('Calendar realm source changed during build.');
  };
  await Promise.all(sources.map(assertUnchanged));
  const transformed = new Map(sources.map((entry, i) => [entry.path, { ...entry,
    contents: canonicalCalendarRealmSource(entry.source, snapshots[i]!, entry.file),
  }]));
  return { name: 'zero-canonical-calendar-migrations', setup(build) {
    build.onLoad({ filter: /[/\\]calendar[/\\](?:realm|series-materialization-realm|series-children-realm|series-child-edit-realm|series-adopted-edit-realm|series-forward-append-realm|series-horizon-enrollment-realm|series-horizon-cutoff-realm|series-horizon-recovery-realm|series-horizon-settlement-realm|series-horizon-redrive-realm)\.ts$/ }, async args => {
      const entry = transformed.get(resolve(args.path));
      if (!entry) return undefined;
      await assertUnchanged(entry);
      return { contents: entry.contents, loader: 'ts', resolveDir: dirname(entry.path) };
    });
  } };
}

/** Pure transform seam; it does not build, open a file or start a helper process. */
export function canonicalCalendarRealmSource(source: string, definitions: MigrationSources, file: CalendarRealmFile = 'realm.ts'): string {
  const anchor = anchorFor(file);
  assertAnchor(source, anchor);
  return source.replace(anchor, `export const ${REALM_EXPORTS[file]} = __zeroDefineCanonicalCalendarRealm({`) + `
function __zeroDefineCanonicalCalendarRealm(definition) {
  const sources = ${JSON.stringify(definitions)};
  if (definition.migrations.length !== Object.keys(sources).length) throw new Error('Calendar migration registry changed during build.');
  const pin = (handler, text) => {
    const prior = Object.getOwnPropertyDescriptor(handler, 'toString');
    if (prior !== undefined) {
      // Derived realms retain their predecessor's handler references. Reuse
      // a verified immutable pin without attempting to redefine its value.
      if (prior.configurable || prior.writable !== false || typeof prior.value !== 'function' || prior.value.call(handler) !== text) {
        throw new Error('Calendar migration source pin conflicts during build.');
      }
      return;
    }
    Object.defineProperty(handler, 'toString', { value: () => text, configurable: false, writable: false });
  };
  const versions = new Set();
  for (const migration of definition.migrations) {
    const source = Object.hasOwn(sources, migration.version) ? sources[migration.version] : undefined;
    if (!source || versions.has(migration.version) || (migration.down !== undefined) !== (source.down !== null)) throw new Error('Calendar migration registry changed during build.');
    versions.add(migration.version);
    pin(migration.up, source.up);
    if (migration.down) pin(migration.down, source.down);
  }
  return defineDatabaseRealm(definition);
}
`;
}

async function readFreshCalendarMigrationSources(sources: readonly RealmSource[]): Promise<readonly MigrationSources[]> {
  const files = sources.map(({ file, path, source }) => ({ path, url: pathToFileURL(path).href, realm: REALM_EXPORTS[file],
    sha256: createHash('sha256').update(source).digest('hex') }));
  const program = `
import { createHash } from 'node:crypto';
const files = ${JSON.stringify(files)};
const check = () => Promise.all(files.map(async ({path, sha256}) => {
  if (createHash('sha256').update(await Bun.file(path).text()).digest('hex') !== sha256) throw new Error('Calendar realm snapshot source changed.');
}));
await check();
const migrations = new Map(), realms = [];
for (const {url, realm, sha256} of files) {
  const definition = (await import(url))[realm];
  const versions = definition.migrations.map(migration => {
    const {version} = migration, up = migration.up.toString(), down = migration.down?.toString() ?? null;
    const prior = migrations.get(version);
    if (prior && (prior.up !== up || prior.down !== down)) throw new Error('Calendar realm snapshot has conflicting migration versions.');
    if (!prior) migrations.set(version, {version, up, down});
    return version;
  });
  realms.push({realm, sha256, versions});
}
await check();
process.stdout.write(JSON.stringify({ realms, migrations: [...migrations.values()] }));
`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '--no-install', '--eval', program], {
    cwd: dirname(files[0]!.path), env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  const stdout = child.stdout.getReader(), stderr = child.stderr.getReader();
  const capture = async (reader: ReadableStreamDefaultReader<Uint8Array>, maximum: number): Promise<string> => {
    let bytes = 0, output = ''; const decoder = new TextDecoder();
    try {
      while (true) {
        const next = await reader.read(); if (next.done) return output + decoder.decode();
        bytes += next.value.byteLength;
        if (bytes > maximum) throw new Error('Calendar realm snapshot output exceeded its bound.');
        output += decoder.decode(next.value, { stream: true });
      }
    } finally { reader.releaseLock(); }
  };
  const output = capture(stdout, 1_048_576), errors = capture(stderr, 4_096);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [code, text] = await Promise.race([
      Promise.all([child.exited, output, errors]),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Calendar realm snapshot timed out.')), 30_000); }),
    ]);
    if (code !== 0) throw new Error('Calendar realm snapshot child failed.');
    const snapshot = JSON.parse(text) as { realms?: unknown; migrations?: unknown };
    if (!Array.isArray(snapshot.realms) || snapshot.realms.length !== files.length || !Array.isArray(snapshot.migrations)
      || snapshot.migrations.length < 1 || snapshot.migrations.length > 256) throw new Error('Calendar realm snapshot is invalid.');
    const definitions: Record<string, CalendarMigrationSource> = Object.create(null);
    for (const entry of snapshot.migrations) {
      if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join(',') !== 'down,up,version'
        || typeof entry.version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(entry.version)
        || Object.hasOwn(definitions, entry.version) || typeof entry.up !== 'string' || entry.up.length < 1 || entry.up.length > 262_144
        || entry.down !== null && (typeof entry.down !== 'string' || entry.down.length < 1 || entry.down.length > 262_144)) throw new Error('Calendar realm snapshot migration is invalid.');
      definitions[entry.version] = { up: entry.up, down: entry.down };
    }
    let prefix: readonly string[] = [];
    const snapshots = snapshot.realms.map((entry, i): MigrationSources => {
      const { realm, sha256 } = files[i]!;
      if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join(',') !== 'realm,sha256,versions' || entry.realm !== realm
        || entry.sha256 !== sha256 || !Array.isArray(entry.versions) || entry.versions.length <= prefix.length || entry.versions.length > 256
        || prefix.some((version, j) => version !== entry.versions[j])) throw new Error('Calendar realm snapshot registry is invalid.');
      const selected: Record<string, CalendarMigrationSource> = Object.create(null);
      for (const version of entry.versions) {
        if (typeof version !== 'string' || !Object.hasOwn(definitions, version) || Object.hasOwn(selected, version)) {
          throw new Error('Calendar realm snapshot registry is invalid.');
        }
        selected[version] = definitions[version]!;
      }
      prefix = entry.versions;
      return selected;
    });
    if (prefix.length !== Object.keys(definitions).length) throw new Error('Calendar realm snapshot registry is invalid.');
    return snapshots;
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill('SIGKILL');
    let retirementTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([child.exited, Promise.allSettled([stdout.cancel(), stderr.cancel(), output, errors])]),
        new Promise<never>((_, reject) => { retirementTimer = setTimeout(() => reject(new Error('Calendar realm snapshot child retirement was not confirmed.')), 5_000); }),
      ]);
    } finally { clearTimeout(retirementTimer); }
  }
}
