/** Pure source transformation only; real bundle/compiled/installed actor qualification is deliberately separate. */
import { expect, test } from 'bun:test';
import { canonicalCalendarRealmSource } from './calendar-realm-build-plugin';
import { hashMigration } from '../migrations/schema-snapshot';

type ProfileFile = NonNullable<Parameters<typeof canonicalCalendarRealmSource>[2]>;
type Migration = Parameters<typeof hashMigration>[0];
type Definition = Readonly<{ migrations: readonly Migration[] }>;

function transformedProfile(file: ProfileFile, name: string, migrations: string, snapshots: Parameters<typeof canonicalCalendarRealmSource>[1], prior?: Definition): Definition {
  const source = `export const ${name} = defineDatabaseRealm({ migrations: ${migrations} });`;
  const output = canonicalCalendarRealmSource(source, snapshots, file).replace(`export const ${name}`, `const ${name}`);
  // Like defineDatabaseRealm, copy the migration entries but keep the exact
  // up/down function references shared with the predecessor realm.
  const define = (value: Definition) => Object.freeze({ migrations: Object.freeze(value.migrations.map(migration => Object.freeze({ ...migration }))) });
  return new Function('defineDatabaseRealm', 'prior', output + `\nreturn ${name};`)(define, prior) as Definition;
}

function transformed(migrations: string, snapshots: Parameters<typeof canonicalCalendarRealmSource>[1]) {
  const source = `function defineDatabaseRealm(value) { return value; }
export const calendarRealm = defineDatabaseRealm({ migrations: ${migrations} });`;
  const output = canonicalCalendarRealmSource(source, snapshots).replace('export const calendarRealm', 'const calendarRealm');
  return new Function(output + '\nreturn calendarRealm;')() as { migrations: { up: () => string; down?: () => string }[] };
}

test('calendar bundle transform pins exact source migration identity without changing executable migration behavior', () => {
  const originalUp = 'up(database) { database.run("source-up"); }', originalDown = 'down(database) { database.run("source-down"); }';
  const realm = transformed('[{version:"001",up(){return "bundled-up"},down(){return "bundled-down"}}]', { '001': { up: originalUp, down: originalDown } });
  expect(realm.migrations[0]!.up.toString()).toBe(originalUp);
  expect(realm.migrations[0]!.down!.toString()).toBe(originalDown);
  expect(realm.migrations[0]!.up()).toBe('bundled-up');
  expect(realm.migrations[0]!.down!()).toBe('bundled-down');
  expect(Object.getOwnPropertyDescriptor(realm.migrations[0]!.up, 'toString')).toMatchObject({ configurable: false, writable: false });
});

test('canonical calendar source admission rejects changed registries, down migrations and anchors', () => {
  const snapshot = { '001': { up: 'up() {}', down: null } };
  expect(() => transformed('[]', snapshot)).toThrow('registry changed');
  expect(() => transformed('[{version:"002",up(){}}]', snapshot)).toThrow('registry changed');
  expect(() => transformed('[{version:"001",up(){},down(){}}]', snapshot)).toThrow('registry changed');
  expect(() => transformed('[{version:"001",up(){}},{version:"001",up(){}}]', { ...snapshot, '002': snapshot['001'] })).toThrow('registry changed');
  expect(() => canonicalCalendarRealmSource('export const unrelated = {};', snapshot)).toThrow('anchor');
  expect(() => canonicalCalendarRealmSource('export const calendarRealm = defineDatabaseRealm({});export const calendarRealm = defineDatabaseRealm({});', snapshot)).toThrow('anchor');
});

test('separate pure calendar transforms do not reuse earlier migration snapshots', () => {
  const migrations = '[{version:"001",up(){}}]';
  expect(transformed(migrations, { '001': { up: 'up() { first(); }', down: null } }).migrations[0]!.up.toString()).toContain('first');
  expect(transformed(migrations, { '001': { up: 'up() { second(); }', down: null } }).migrations[0]!.up.toString()).toContain('second');
});

test('additive migrations preserve independent identities for legacy methods and named scheduling helpers', () => {
  const source = `function defineDatabaseRealm(value) { return value; }
function bundledSchedulingHelper() { return 'scheduling-executed'; }
export const calendarRealm = defineDatabaseRealm({ migrations: [
  {version:'001',up(){return 'legacy-executed'}},
  {version:'002',up:bundledSchedulingHelper}
] });`;
  const snapshots = { '001': { up: 'up(database) { legacySource(database); }', down: null },
    '002': { up: 'function migrateCalendarScheduling(database) { schedulingSource(database); }', down: null } };
  const output = canonicalCalendarRealmSource(source, snapshots).replace('export const calendarRealm', 'const calendarRealm');
  const realm = new Function(output + '\nreturn calendarRealm;')() as { migrations: { up(): string }[] };
  expect(realm.migrations.map(migration => migration.up.toString())).toEqual([snapshots['001'].up, snapshots['002'].up]);
  expect(realm.migrations.map(migration => migration.up())).toEqual(['legacy-executed', 'scheduling-executed']);
  expect(Object.getOwnPropertyDescriptor(realm.migrations[1]!.up, 'toString')).toMatchObject({ configurable: false, writable: false });
});

test('fixed private 021 through 030 transforms preserve inherited pins and source migration checksums', () => {
  const sourceMigrations = [
    { version: '019', description: 'ordinary', up() { throw new Error('source-only up 019'); }, down() { throw new Error('source-only down 019'); } },
    { version: '020', description: 'series', up() { throw new Error('source-only up 020'); } },
    { version: '021', description: 'materialization', up() { throw new Error('source-only up 021'); } },
    { version: '022', description: 'selected', up() { throw new Error('source-only up 022'); } },
    { version: '023', description: 'edit', up() { throw new Error('source-only up 023'); } },
    { version: '024', description: 'adopted edit', up() { throw new Error('source-only up 024'); } },
    { version: '025', description: 'forward append', up() { throw new Error('source-only up 025'); } },
    { version: '026', description: 'horizon enrollment', up() { throw new Error('source-only up 026'); } },
    { version: '027', description: 'horizon cutoff', up() { throw new Error('source-only up 027'); } },
    { version: '028', description: 'horizon recovery', up() { throw new Error('source-only up 028'); } },
    { version: '029', description: 'horizon settlement', up() { throw new Error('source-only up 029'); } },
    { version: '030', description: 'horizon redrive', up() { throw new Error('source-only up 030'); } },
    { version: '031', description: 'booking', up() { throw new Error('source-only up 031'); } },
    { version: '032', description: 'reminders', up() { throw new Error('source-only up 032'); } },
    { version: '033', description: 'managed scheduling', up() { throw new Error('source-only up 033'); } },
  ] satisfies Migration[];
  const sources = (count: number) => Object.fromEntries(sourceMigrations.slice(0, count).map(migration => [migration.version, {
    up: migration.up.toString(), down: migration.down?.toString() ?? null,
  }]));
  const expectChecksums = (definition: Definition, count: number) => {
    expect(definition.migrations.map(hashMigration)).toEqual(sourceMigrations.slice(0, count).map(hashMigration));
  };
  const ordinary = transformedProfile('realm.ts', 'calendarRealm', `[{ version: '019', description: 'ordinary', up() {}, down() {} }]`, sources(1));
  const native = transformedProfile('series-materialization-realm.ts', 'calendarSeriesMaterializationRealm', `[
    ...prior.migrations, { version: '020', description: 'series', up() {} }, { version: '021', description: 'materialization', up() {} }
  ]`, sources(3), ordinary);
  const selected = transformedProfile('series-children-realm.ts', 'calendarSeriesChildrenRealm', `[
    ...prior.migrations, { version: '022', description: 'selected', up() {} }
  ]`, sources(4), native);
  const edit = transformedProfile('series-child-edit-realm.ts', 'calendarSeriesChildEditRealm', `[
    ...prior.migrations, { version: '023', description: 'edit', up() { return 'bundled edit ran' } }
  ]`, sources(5), selected);
  const adopted = transformedProfile('series-adopted-edit-realm.ts', 'calendarSeriesAdoptedEditRealm', `[
    ...prior.migrations, { version: '024', description: 'adopted edit', up() { return 'bundled adoption ran' } }
  ]`, sources(6), edit);
  const forward = transformedProfile('series-forward-append-realm.ts', 'calendarSeriesForwardAppendRealm', `[
    ...prior.migrations, { version: '025', description: 'forward append', up() { return 'bundled append ran' } }
  ]`, sources(7), adopted);
  const horizon = transformedProfile('series-horizon-enrollment-realm.ts', 'calendarSeriesHorizonEnrollmentRealm', `[
    ...prior.migrations, { version: '026', description: 'horizon enrollment', up() { return 'bundled enrollment ran' } }
  ]`, sources(8), forward);
  const cutoff = transformedProfile('series-horizon-cutoff-realm.ts', 'calendarSeriesHorizonCutoffRealm', `[
    ...prior.migrations, { version: '027', description: 'horizon cutoff', up() { return 'bundled cutoff ran' } }
  ]`, sources(9), horizon);
  const recovery = transformedProfile('series-horizon-recovery-realm.ts', 'calendarSeriesHorizonRecoveryRealm', `[
    ...prior.migrations, { version: '028', description: 'horizon recovery', up() { return 'bundled recovery ran' } }
  ]`, sources(10), cutoff);
  const settlement = transformedProfile('series-horizon-settlement-realm.ts', 'calendarSeriesHorizonSettlementRealm', `[
    ...prior.migrations, { version: '029', description: 'horizon settlement', up() { return 'bundled settlement ran' } }
  ]`, sources(11), recovery);
  const redrive = transformedProfile('series-horizon-redrive-realm.ts', 'calendarSeriesHorizonRedriveRealm', `[
    ...prior.migrations, { version: '030', description: 'horizon redrive', up() { return 'bundled redrive ran' } }
  ]`, sources(12), settlement);
  expectChecksums(ordinary, 1); expectChecksums(native, 3); expectChecksums(selected, 4); expectChecksums(edit, 5);
  expectChecksums(adopted, 6); expectChecksums(forward, 7);
  expectChecksums(horizon, 8); expectChecksums(cutoff, 9); expectChecksums(recovery, 10); expectChecksums(settlement, 11);
  expectChecksums(redrive, 12);
  const managed = transformedProfile('managed-realm.ts', 'managedCalendarRealm', `[
    ...prior.migrations, { version: '031', description: 'booking', up() {} },
    { version: '032', description: 'reminders', up() {} },
    { version: '033', description: 'managed scheduling', up() { return 'bundled managed ran' } }
  ]`, sources(15), redrive);
  expectChecksums(managed, 15);
  expect(Reflect.apply(managed.migrations[14]!.up, undefined, [])).toBe('bundled managed ran');
  expect(edit.migrations[0]!.up).toBe(ordinary.migrations[0]!.up);
  expect(edit.migrations[0]!.down).toBe(ordinary.migrations[0]!.down);
  expect(edit.migrations[2]!.up).toBe(native.migrations[2]!.up);
  expect(edit.migrations[3]!.up).toBe(selected.migrations[3]!.up);
  expect(Reflect.apply(edit.migrations[4]!.up, undefined, [])).toBe('bundled edit ran');
  expect(adopted.migrations[4]!.up).toBe(edit.migrations[4]!.up);
  expect(Reflect.apply(adopted.migrations[5]!.up, undefined, [])).toBe('bundled adoption ran');
  expect(forward.migrations[5]!.up).toBe(adopted.migrations[5]!.up);
  expect(Reflect.apply(forward.migrations[6]!.up, undefined, [])).toBe('bundled append ran');
  expect(cutoff.migrations[7]!.up).toBe(horizon.migrations[7]!.up);
  expect(Reflect.apply(cutoff.migrations[8]!.up, undefined, [])).toBe('bundled cutoff ran');
  expect(recovery.migrations[8]!.up).toBe(cutoff.migrations[8]!.up);
  expect(Reflect.apply(recovery.migrations[9]!.up, undefined, [])).toBe('bundled recovery ran');
  expect(settlement.migrations[9]!.up).toBe(recovery.migrations[9]!.up);
  expect(Reflect.apply(settlement.migrations[10]!.up, undefined, [])).toBe('bundled settlement ran');
  expect(redrive.migrations[10]!.up).toBe(settlement.migrations[10]!.up);
  expect(Reflect.apply(redrive.migrations[11]!.up, undefined, [])).toBe('bundled redrive ran');
});

test('private transforms refuse a conflicting inherited pin or an unrecognized source target', () => {
  const trusted = { '019': { up: 'up() { original(); }', down: 'down() { original(); }' } };
  const ordinary = transformedProfile('realm.ts', 'calendarRealm', `[{ version: '019', up() {}, down() {} }]`, trusted);
  const native = '[...prior.migrations]';
  const realm = { file: 'series-materialization-realm.ts', name: 'calendarSeriesMaterializationRealm' } as const;
  expect(() => transformedProfile(realm.file, realm.name, native, { '019': { ...trusted['019'], up: 'up() { conflict(); }' } }, ordinary)).toThrow('source pin conflicts');
  expect(() => transformedProfile(realm.file, realm.name, native, { '019': { ...trusted['019'], down: 'down() { conflict(); }' } }, ordinary)).toThrow('source pin conflicts');
  expect(ordinary.migrations[0]!.up.toString()).toBe(trusted['019'].up);
  expect(ordinary.migrations[0]!.down!.toString()).toBe(trusted['019'].down);
  expect(() => canonicalCalendarRealmSource('export const calendarRealm = defineDatabaseRealm({});', trusted, 'series-children-realm.ts')).toThrow('anchor');
  expect(() => canonicalCalendarRealmSource('export const calendarRealm = defineDatabaseRealm({});', trusted, 'series-child-edit-actor-entry.ts' as ProfileFile)).toThrow('target');
});
