import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CALENDAR_OWNER_READY_INDEX, CALENDAR_OWNER_SCHEMA } from '../calendar/owner-schema';
import { JOBS_OWNER_SCHEMA } from '../jobs/owner-schema';
import { defineJob } from '../jobs/definition';
import { createPlatformSQLiteService } from '../persistence';
import { allocateSyntheticFixture } from '../test-support/synthetic-fixture';
import { runPlatformDoctor } from './platform-doctor';
import { inspectOfflineDoctorDatabase } from './platform-doctor-offline-database';

const projectRoot = '/synthetic-unused-doctor-calendar';
const options = { env: {}, projectRoot, usageAudit: false } as const;
const calendar = { timezone: 'UTC', clinical: true } as const;
const base = { db: { mode: 'memory' }, tables: {}, calendar, jobs: true, auth: true, migrate: false,
  email: false, workflows: {} } as const;
const codes = (report: ReturnType<typeof runPlatformDoctor>) => report.findings.map(f => f.code).filter(code => code.startsWith('calendar.'));

test('configuration-only Calendar checks never invoke Jobs, workflow callbacks or inspect owners', () => {
  let invoked = false;
  const collision = defineJob({ name: 'zero.calendar.observation', version: '1', origin: 'source', access: 'admin',
    workflow: { name: 'synthetic', version: 1 }, parseInput() { invoked = true; return {}; } });
  const result = runPlatformDoctor({ ...base, jobs: { definitions: [collision] }, workflows: { register() { invoked = true; } } }, { env: {} });
  expect(codes(result)).toContain('calendar.catalog.collision');
  expect(codes(result)).not.toContain('calendar.evidence.unknown');
  expect(invoked).toBe(false);
  expect(codes(runPlatformDoctor({ ...base, calendar: false }, options))).toEqual([]);
  expect(codes(runPlatformDoctor({ ...base, jobs: false }, options))).toEqual(['calendar.config.invalid']);
  expect(codes(runPlatformDoctor({ ...base, workflows: false }, options))).toEqual(['calendar.config.invalid']);
  expect(codes(runPlatformDoctor({ ...base, calendar: { ...calendar, prepareExisting: true } }, options)))
    .toEqual(['calendar.config.invalid']);
});

test('incomplete catalogs, inaccessible files and partial coverage never become empty or safe-disable results', () => {
  const sql = createPlatformSQLiteService({ mode: 'ephemeral', emitTelemetry: false }), db = sql.raw;
  try {
    const run = () => runPlatformDoctor({ ...base, systemDb: { sqlite: sql } }, options);
    const before = db.serialize();
    expect(codes(run())).toContain('calendar.catalog.missing');
    expect(db.serialize()).toEqual(before);
    db.run(CALENDAR_OWNER_SCHEMA);
    db.run(CALENDAR_OWNER_READY_INDEX);
    db.run(JOBS_OWNER_SCHEMA);
    const install = db.query('INSERT INTO _calendar_owners VALUES (?,?,?,?,?,1)');
    for (let i = 0; i < 17; i++) install.run('id' + i, 'private-scope' + i, 'private-owner', 'bad-root', 'bad-fingerprint');
    const populated = db.serialize(), report = run();
    expect(codes(report)).toContain('calendar.owners.partial');
    expect(codes(report)).toContain('calendar.owners.unproved');
    expect(codes(report)).toContain('calendar.retirement.uncertified');
    expect(codes(report)).not.toContain('calendar.owners.none_observed');
    expect(JSON.stringify(report.findings)).not.toContain('private-scope');
    expect(JSON.stringify(report.findings)).not.toContain('private-owner');
    expect(db.serialize()).toEqual(populated);
    db.run('CREATE TABLE _calendar_managed_adoptions(id TEXT PRIMARY KEY)');
    expect(codes(run())).toContain('calendar.adoption.invalid');
  } finally { sql.close(); }
});

test('offline inspection rejects active WAL; query-only inspection never creates files or permits writes', async () => {
  const fixture = await allocateSyntheticFixture(process.platform === 'darwin'
    ? '/Volumes/code-bank/tmp/scratch/zero-platform/calendar-managed-runtime' : join(tmpdir(), 'zero-calendar-managed'), 'doctor-offline');
  try {
    const file = join(fixture.root, 'calendar #1.sqlite'), before = readdirSync(fixture.root);
    expect(() => inspectOfflineDoctorDatabase(file, () => true)).toThrow();
    expect(readdirSync(fixture.root)).toEqual(before);
    const db = new Database(file, { create: true });
    try {
      db.run('PRAGMA journal_mode=WAL');
      db.run('CREATE TABLE private_record(id INTEGER)');
      expect(() => inspectOfflineDoctorDatabase(file, () => true)).toThrow();
      db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { db.close(true); }
    const files = readdirSync(fixture.root);
    inspectOfflineDoctorDatabase(file, db => {
      expect(db.query('PRAGMA query_only').get()).toEqual({ query_only: 1 });
      expect(() => db.run('DROP TABLE private_record')).toThrow();
    });
    expect(readdirSync(fixture.root)).toEqual(files);
  } finally { await fixture.cleanup(); }
});
