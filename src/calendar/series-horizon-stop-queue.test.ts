/** Signed private 028 commands on owned SQLite MEMORY only. */
import { expect, test } from 'bun:test';
import { registerDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { runDatabaseRealmCommand, type DatabaseRealm } from '../databases/database-realm';
import { jobSourceId } from '../jobs/source-model';
import { Migrator } from '../migrations/migrator';
import { readCalendarRejection } from './error';
import { CALENDAR_SERIES_HORIZON_CUTOFF_TABLES as cutoff } from './realm-series-horizon-cutoff-migration';
import { CALENDAR_SERIES_HORIZON_RECOVERY_DUE_INDEX as due, CALENDAR_SERIES_HORIZON_RECOVERY_TABLES as t } from './realm-series-horizon-recovery-migration';
import { calendarSeriesHorizonCutoffRealm as old } from './series-horizon-cutoff-realm';
import { CALENDAR_SERIES_HORIZON_STOP_COMMAND, type CalendarSeriesHorizonStopReceipt } from './series-horizon-cutoff';
import { calendarSeriesHorizonEnrollmentRunId, type CalendarSeriesHorizonDueCandidate, type CalendarSeriesHorizonPage } from './series-horizon-enrollment-store';
import { calendarSeriesHorizonSourceIdentity } from './series-horizon-job-input';
import { calendarSeriesHorizonRecoveryRealm as realm } from './series-horizon-recovery-realm';
import {
  CALENDAR_SERIES_HORIZON_STOP_RECOVERY_ATTEMPT_LIMIT as limit,
  type CalendarSeriesHorizonStopQueueItem, type CalendarSeriesHorizonStopQueuePage,
} from './series-horizon-stop-queue';
import { CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY,
  CALENDAR_SERIES_HORIZON_STOP_RECOVERY_COMMAND as settleCommand, CALENDAR_SERIES_HORIZON_STOP_RECOVERY_QUERY as queryName } from './series-native-transport';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';
import { calendarHash } from './validation';

function fixture(selected: DatabaseRealm = realm) {
  return seriesMaterializationWriterFixture({ count: 3, windowUntil: '2030-01-02' }, { realm: selected, install(database) {
    const migrator = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: selected.migrations,
      migrationTableStages: selected.migrationTableStages });
    try { migrator.run(selected.version.padStart(3, '0')); } finally { migrator.dispose(); }
  } });
}

function prepareStop(f: ReturnType<typeof fixture>) {
  f.begin(); let cursor = f.projection, complete = false;
  for (let step = 0; step < 16; step++) {
    const next = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step; cursor = next.cursor;
    if (next.progress.checkpoint.phase === 'complete') { f.prepare(); f.publish(); f.cleanup(); complete = true; break; }
  }
  if (!complete) throw new Error('Synthetic recurring publication did not complete');
  const owner = f.ownerRecord;
  const page = f.query(CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, { owner, request: {
    kind: 'due', throughMs: f.beginPayload.windowUntilMs, limit: 1,
  } }) as unknown as CalendarSeriesHorizonPage<CalendarSeriesHorizonDueCandidate>;
  const { seriesId, sourcePublicationId, nominalUntil, windowUntilMs, ...frontier } = page.items[0]!;
  const runId = calendarSeriesHorizonEnrollmentRunId(owner, { seriesId, ...frontier }), now = Date.now();
  const body = { input: { kind: 'calendar-series-horizon-v1', seriesId, createdAtMs: now, dueAtMs: now, expiresAtMs: now + 60_000, slice: 0,
    frontier, window: { runId, sourcePublicationId, nominalFrom: nominalUntil, nominalUntil: '2030-01-03', windowFromMs: windowUntilMs,
      windowUntilMs: windowUntilMs + 86_400_000 } },
  registration: { id: jobSourceId(calendarSeriesHorizonSourceIdentity(owner)), generation: 1, revision: 1, state: 'active', policyHash: calendarHash('synthetic-policy') } };
  const command = (name: string, input: unknown) => {
    try {
      const result = runDatabaseRealmCommand(f.realm, f.reactive, name, cloneDatabaseSerializableValue(input), f.transport.writerPolicy as never);
      return (result as unknown as { value: unknown }).value;
    }
    catch (error) { throw readCalendarRejection(error) ?? error; }
  };
  const signed = (name: typeof settleCommand | typeof CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, payload: unknown) =>
    command(name, f.transport.sealHorizonControl(owner, name, cloneDatabaseSerializableValue(payload)).envelope);
  signed(CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, body);
  const request = { actor: f.actor, expectedOwnerId: owner.owner_id, requestId: 'synthetic-stop', seriesId, runId,
    expectedEnrollmentRevision: 1, expectedRunRevision: null };
  const stop = () => command(CALENDAR_SERIES_HORIZON_STOP_COMMAND, request) as CalendarSeriesHorizonStopReceipt;
  const query = (request: unknown, selectedOwner = owner) => {
    try { return f.query(queryName, { owner: selectedOwner, request }); }
    catch (error) { throw readCalendarRejection(error) ?? error; }
  };
  return { runId, seriesId, owner, stop, query, signed, command };
}

test('028 projects the original stop in the same transaction and only advances bounded exact recovery progress', () => {
  const f = fixture();
  try {
    const subject = prepareStop(f), { runId, seriesId, owner, stop, query, signed, command } = subject;
    const fetch = () => query({ kind: 'item', runId }) as unknown as CalendarSeriesHorizonStopQueueItem | null;
    expect(fetch()).toBeNull();
    expect(query({ kind: 'next' })).toBeNull();
    let refuseAudit = true;
    const auditFailure = new Error('synthetic audit refusal');
    const unbind = registerDatabaseCommandSourceAudit(f.reactive, () => { if (refuseAudit) throw auditFailure; });
    try {
      expect(() => stop()).toThrow(auditFailure);
      for (const table of [t.queue, cutoff.stops, cutoff.requests]) expect(f.db.query(`SELECT * FROM ${table}`).all()).toEqual([]);
      refuseAudit = false;
      const receipt = stop(), { receiptId, acceptedAtMs } = receipt;
      const pending = { seriesId, runId, receiptId, state: 'pending', revision: 1, attempts: 0, nextAtMs: acceptedAtMs,
        calendar: 'unobserved', jobs: 'unobserved', reviewReason: null, physicalSettlement: 'unverified', retry: 'not-approved' } as const;
      expect(fetch()).toEqual(pending);
      expect(stop()).toEqual(receipt);
      expect(fetch()).toEqual(pending);
      expect(query({ kind: 'next' })).toBe(acceptedAtMs);
      const page = (throughMs: number) => query({ kind: 'due', throughMs, limit: 1 }) as unknown as CalendarSeriesHorizonStopQueuePage;
      expect(page(acceptedAtMs - 1)).toEqual({ items: [], more: false });
      expect(page(acceptedAtMs)).toEqual({ items: [pending], more: false });
      expect(() => page(-1)).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
      expect(() => query({ kind: 'due', throughMs: acceptedAtMs, limit: 17 })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
      expect(() => query({ kind: 'item', runId }, { ...owner, owner_id: 'synthetic-other-owner' }))
        .toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
      const plan = f.db.query(`EXPLAIN QUERY PLAN SELECT * FROM ${t.queue} INDEXED BY ${due}
        WHERE scope_id=? AND state='pending' AND next_at_ms<=? ORDER BY next_at_ms,id LIMIT ?`).all(owner.scope_id, acceptedAtMs, 2);
      expect(JSON.stringify(plan)).toContain(due);
      expect(JSON.stringify(plan)).not.toContain('TEMP B-TREE');

      const first = { runId, receiptId, expectedRevision: 1, calendar: 'not-started', jobs: 'unobserved', nextAtMs: acceptedAtMs + 1 };
      expect(() => command(settleCommand, first)).toThrow(); // The writer requires a native signed envelope.
      expect(() => signed(settleCommand, { ...first, receiptId: 'f'.repeat(64) })).toThrow(expect.objectContaining({ code: 'CALENDAR_INTENT_CONFLICT' }));
      expect(() => signed(settleCommand, { ...first, nextAtMs: null })).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
      expect(() => signed(settleCommand, { ...first, calendar: 'aborted' })).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
      expect(() => signed(settleCommand, { ...first, physicalSettlement: 'verified' })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
      const deferred = { ...pending, revision: 2, attempts: 1, calendar: 'not-started', nextAtMs: acceptedAtMs + 1 } as const;
      expect(signed(settleCommand, first)).toEqual(deferred);
      expect(signed(settleCommand, first)).toEqual(deferred);
      expect(() => signed(settleCommand, { ...first, nextAtMs: acceptedAtMs + 2 })).toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
      expect(query({ kind: 'next' })).toBe(acceptedAtMs + 1);
      const second = { ...first, expectedRevision: 2, calendar: 'unobserved', jobs: 'observed', nextAtMs: null };
      const review = { ...deferred, revision: 3, attempts: 2, jobs: 'observed', state: 'review', nextAtMs: null, reviewReason: 'physical-unverified' } as const;
      expect(signed(settleCommand, second)).toEqual(review);
      expect(signed(settleCommand, second)).toEqual(review);
      expect(fetch()).toEqual(review);
      expect(query({ kind: 'next' })).toBeNull();
      expect(page(acceptedAtMs + 2)).toEqual({ items: [], more: false });
      expect(() => signed(settleCommand, { ...second, expectedRevision: 3, nextAtMs: acceptedAtMs + 2 }))
        .toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
      expect(() => f.db.run(`DELETE FROM ${t.queue} WHERE id=?`, [runId])).toThrow('recovery is retained');
      expect(() => f.db.run(`UPDATE ${t.queue} SET receipt_id=? WHERE id=?`, ['e'.repeat(64), runId])).toThrow('recovery CAS is inconsistent');
      expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { unbind(); }
  } finally { f.close(); }
}, 30_000);

test('028 preserves incomplete evidence in bounded attention without asserting Jobs or physical settlement', () => {
  const f = fixture();
  try {
    const { runId, stop, query, signed } = prepareStop(f);
    const { receiptId, acceptedAtMs } = stop();
    const settle = (options: { expectedRevision: number; nextAtMs: number | null; reviewReason?: string }) => signed(settleCommand, {
      runId, receiptId, jobs: 'unobserved', calendar: 'not-started', ...options,
    });
    expect(() => settle({ expectedRevision: 1, nextAtMs: null, reviewReason: 'attempt-limit' }))
      .toThrow(expect.objectContaining({ code: 'CALENDAR_REVISION_CONFLICT' }));
    for (let revision = 1; revision < limit; revision++) {
      expect(settle({ expectedRevision: revision, nextAtMs: acceptedAtMs + revision })).toMatchObject({
        state: 'pending', revision: revision + 1, attempts: revision, calendar: 'not-started', jobs: 'unobserved', reviewReason: null,
      });
    }
    const attention = { expectedRevision: limit, nextAtMs: null, reviewReason: 'attempt-limit' } as const;
    expect(settle(attention)).toMatchObject({ state: 'review', attempts: limit, revision: limit + 1,
      calendar: 'not-started', jobs: 'unobserved', reviewReason: 'attempt-limit', physicalSettlement: 'unverified', retry: 'not-approved' });
    expect(settle(attention)).toEqual(query({ kind: 'item', runId }));
    expect(query({ kind: 'next' })).toBeNull();
  } finally { f.close(); }
}, 30_000);

test('028 refuses a populated 027 issuer without altering retained series or stop history', () => {
  expect(realm.migrationChecksums.slice(0, -1)).toEqual([...old.migrationChecksums]);
  const f = fixture(old);
  try {
    prepareStop(f).stop();
    const history = () => ({ schemas: f.db.query('SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY name').all(),
      ledger: f.db.query('SELECT version,checksum FROM _migrations ORDER BY version').all(), sequence: f.reactive.currentSeq,
      rows: ['calendar_series', cutoff.requests, cutoff.stops].map(name => f.db.query(`SELECT * FROM ${name}`).all()) });
    const before = history(), migrator = new Migrator({ database: f.db, dbPath: ':memory:', createBackups: false, log() {}, migrations: realm.migrations,
      migrationTableStages: realm.migrationTableStages });
    try { expect(() => migrator.run('028')).toThrow(); }
    finally { migrator.dispose(); }
    expect(history()).toEqual(before);
  } finally { f.close(); }
}, 30_000);
