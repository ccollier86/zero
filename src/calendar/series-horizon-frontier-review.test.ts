/** Exact existing 026 read against a signed synthetic MEMORY owner. */
import { expect, test } from 'bun:test';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { runDatabaseRealmCommand } from '../databases/database-realm';
import { jobSourceId } from '../jobs/source-model';
import { Migrator } from '../migrations/migrator';
import { readCalendarRejection } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_TABLES as t } from './realm-series-horizon-enrollment-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesHorizonEnrollmentRealm as realm } from './series-horizon-enrollment-realm';
import { calendarSeriesHorizonEnrollmentRunId, type CalendarSeriesHorizonDueCandidate, type CalendarSeriesHorizonFrontierReview,
  type CalendarSeriesHorizonPage } from './series-horizon-enrollment-store';
import { calendarSeriesHorizonSourceIdentity } from './series-horizon-job-input';
import { CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY } from './series-native-transport';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';
import { calendarHash } from './validation';

function fixture(options: Parameters<typeof seriesMaterializationWriterFixture>[0]) {
  const f = seriesMaterializationWriterFixture(options, { realm, install(database) {
    const migrator = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: realm.migrations,
      migrationTableStages: realm.migrationTableStages });
    try { migrator.run('026'); } finally { migrator.dispose(); }
  } });
  const query = (request: unknown, owner = f.ownerRecord) => {
    try { return f.query(CALENDAR_SERIES_HORIZON_ENROLLMENT_QUERY, { owner, request }); }
    catch (error) { throw readCalendarRejection(error) ?? error; }
  };
  const review = (seriesId = f.snapshot.seriesId, owner?: CalendarOwnerRecord) =>
    query({ kind: 'frontier', seriesId }, owner) as unknown as CalendarSeriesHorizonFrontierReview | null;
  const publish = () => {
    f.begin(); let cursor = f.projection;
    for (let step = 0; step < 16; step++) {
      const next = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT).step;
      cursor = next.cursor;
      if (next.progress.checkpoint.phase === 'complete') { f.prepare(); f.publish(); f.cleanup(); return; }
    }
    throw new Error('Synthetic projection did not complete within 16 steps');
  };
  return { f, query, review, publish };
}

test('026 frontier point read returns closed review data for open, reviewed and enrolled states without writes', () => {
  const { f, query, review, publish } = fixture({ count: 3, windowUntil: '2030-01-02' });
  try {
    expect(review()).toBeNull(); publish();
    const seriesId = f.snapshot.seriesId;
    const head = f.db.query<{ id: string; revision: number }, []>(`SELECT id,revision FROM ${n.continuationHeads}`).get()!;
    const expected = { seriesId, headId: head.id, headRevision: head.revision, nominalThrough: '2030-01-02',
      windowUntilMs: f.beginPayload.windowUntilMs, state: 'open', reviewCode: null, runId: null } as const;
    const before = f.db.serialize(), sequence = f.reactive.currentSeq;
    expect(review()).toEqual(expected);
    expect(review('synthetic-missing-series')).toBeNull();
    expect(() => review(seriesId, { ...f.ownerRecord, owner_id: 'some-other-owner' })).toThrow(expect.objectContaining({ code: 'CALENDAR_FORBIDDEN' }));
    expect(() => review(seriesId, { ...f.ownerRecord, root_hash: calendarHash('foreign-root') })).toThrow(expect.objectContaining({ code: 'CALENDAR_STATE_INVALID' }));
    expect(() => query({ kind: 'frontier', seriesId, includePayload: true })).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
    expect(f.db.serialize()).toEqual(before); expect(f.reactive.currentSeq).toBe(sequence);

    const rollback = new Error('Synthetic review rolled back');
    expect(() => f.db.transaction(() => {
      f.db.run(`UPDATE ${t.due} SET state='review',review_code='ineligible' WHERE id=?`, [seriesId]);
      expect(review()).toEqual({ ...expected, state: 'review', reviewCode: 'ineligible' });
      throw rollback;
    })()).toThrow(rollback);

    const page = query({ kind: 'due', throughMs: f.beginPayload.windowUntilMs, limit: 1 }) as unknown as CalendarSeriesHorizonPage<CalendarSeriesHorizonDueCandidate>;
    const row = page.items[0]!, runId = calendarSeriesHorizonEnrollmentRunId(f.ownerRecord, row), createdAtMs = Date.now();
    const { sourcePublicationId, windowUntilMs, nominalUntil, ...frontier } = row;
    const { seriesId: _seriesId, ...frontierOnly } = frontier;
    const packet = f.transport.sealHorizonControl(f.ownerRecord, CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, cloneDatabaseSerializableValue({
      registration: { state: 'active', id: jobSourceId(calendarSeriesHorizonSourceIdentity(f.ownerRecord)), generation: 1, revision: 1,
        policyHash: calendarHash('synthetic-registered-policy') },
      input: { kind: 'calendar-series-horizon-v1', seriesId, createdAtMs, dueAtMs: createdAtMs, expiresAtMs: createdAtMs + 60_000, slice: 0,
        frontier: frontierOnly, window: { runId, sourcePublicationId, nominalFrom: nominalUntil, nominalUntil: '2030-01-03',
          windowFromMs: windowUntilMs, windowUntilMs: windowUntilMs + 86_400_000 } },
    }));
    runDatabaseRealmCommand(realm, f.reactive, CALENDAR_SERIES_HORIZON_ENROLL_COMMAND, cloneDatabaseSerializableValue(packet.envelope), f.transport.writerPolicy as never);
    expect(review()).toEqual({ ...expected, state: 'enrolled', runId });
  } finally { f.close(); }
}, 30_000);

test('026 exhausted frontier does not expose an extended-year civil sentinel as a date', () => {
  const { f, review, publish } = fixture({ count: 1, start: '9999-12-31T10:00:00.000', windowUntil: '+010000-01-01' });
  try {
    publish();
    expect(review()).toMatchObject({ state: 'exhausted', nominalThrough: null, windowUntilMs: f.beginPayload.windowUntilMs, runId: null, reviewCode: null });
  } finally { f.close(); }
}, 30_000);
