/** Real 022/023 SQL and tracked writer in SQLite MEMORY only. The command and
 * the last-moment authority checks are wired by a synthetic test-only broker. */
import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { trustedSystemServiceDataScope } from '../auth/service-data-scope';
import { DatabaseError } from '../databases/database-error';
import { DatabaseRuntime } from '../databases/database-runtime';
import { DatabaseWriterOperationEngine } from '../databases/database-writer-engine';
import { createPlatformSQLiteService } from '../persistence';
import { registerDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession, type DatabaseReadQueryContext } from '../databases/database-read-query-capability';
import { defineDatabaseRealm, runDatabaseRealmCommand, type DatabaseRealm } from '../databases/database-realm';
import { Migrator } from '../migrations/migrator';
import { registerReactiveDBCommitGuard } from '../sync/reactive-db';
import type { CalendarRequestAuthority } from './authority';
import type { CalendarActor } from './contracts';
import { CalendarError, readCalendarRejection, type CalendarErrorCode } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_CHILD_EDIT_TABLES as e } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { queryCalendarSeriesChildren, readCalendarSeriesChild, readCalendarSeriesChildTarget } from './series-child-reader';
import { calendarSeriesChildEditRealm as realm } from './series-child-edit-realm';
import { createCalendarSeriesChildEditCommand } from './series-child-edit-writer';
import { createCalendarSeriesChildEditBroker } from './series-child-edit-broker';
import { CALENDAR_SERIES_CHILD_EDIT_COMMAND, CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, type CalendarSeriesChildEditWitness } from './series-child-edit-wire';
import { normalizeCalendarSeriesChildEditRequest, type CalendarSeriesChildEditIntent } from './series-child-edit-intent';
import { readCalendarSelectedSeriesOccupancy } from './series-children-occupancy';
import { calendarSeriesChildrenRealm } from './series-children-realm';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';

const syntheticCommand = 'calendar.series.child.edit.test', addedResource = 'synthetic-new-resource';
const oldSlot = { startAt: '2030-01-01T10:00:00.000Z', endAt: '2030-01-01T11:00:00.000Z' };
const newSlot = { startAt: '2030-01-01T14:00:00.000Z', endAt: '2030-01-01T15:00:00.000Z' };

function migrate(database: Database, profile: DatabaseRealm, target: '022' | '023') {
  const migrator = new Migrator({ database, dbPath: ':memory:', createBackups: false, log() {}, migrations: profile.migrations,
    migrationTableStages: profile.migrationTableStages });
  try { return migrator.run(target); } finally { migrator.dispose(); }
}
function fixture(options: Parameters<typeof seriesMaterializationWriterFixture>[0] = {}, profile: DatabaseRealm = realm, drainClaims = true, database?: Database) {
  const f = seriesMaterializationWriterFixture(options, { realm: profile, database, install(db) {
    expect(migrate(db, profile, '022')).toEqual(['022']);
    if (profile === realm) expect(migrate(db, profile, '023')).toEqual(['023']);
  } });
  try {
    f.begin();
    let cursor = f.projection;
    for (let turns = 0; turns < 100; turns++) {
      const { step } = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT);
      cursor = step.cursor;
      if (step.progress.checkpoint.phase === 'complete') {
        f.prepare(); f.publish(); if (drainClaims) f.cleanup();
        return f;
      }
    }
    throw new Error('Synthetic selected materialization did not finish');
  } catch (error) { f.close(); throw error; }
}
type Fixture = ReturnType<typeof fixture>;
type BrokerOptions = {
  actor?: CalendarActor;
  owner?: CalendarOwnerRecord;
  guard?: () => void;
  assertOwnerCurrent?: Parameters<typeof createCalendarSeriesChildEditCommand>[0]['assertOwnerCurrent'];
  assertReplacementPolicyCurrent?: (generation: string) => void;
  assertParticipantsCurrent?: Parameters<typeof createCalendarSeriesChildEditCommand>[0]['assertParticipantsCurrent'];
  beforeCommit?: () => void;
};

function execute(f: Fixture, requestId: string, edit: CalendarSeriesChildEditIntent, options: BrokerOptions = {}) {
  const authority: CalendarRequestAuthority = { actor: options.actor ?? f.actor,
    scope: trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: f.actor.scopeId.slice('tenant:'.length) }),
    signal: new AbortController().signal, guard: options.guard ?? (() => {}), async confirm() { this.guard(); } };
  const owner = options.owner ?? f.ownerRecord;
  const command = createCalendarSeriesChildEditCommand({ owner, limits: { maxResources: 16, maxParticipants: 100 },
    assertOwnerCurrent: options.assertOwnerCurrent ?? (current => { expect(current).toEqual(owner); }),
    assertReplacementPolicyCurrent: options.assertReplacementPolicyCurrent ?? (generation => { expect(generation).toBe(f.snapshot.policyGeneration); }),
    ...(options.assertParticipantsCurrent ? { assertParticipantsCurrent: options.assertParticipantsCurrent } : {}) }, authority, requestId, edit);
  // Local closure regression only. Real signed dispatch and the writer engine
  // are exercised separately; this seam is never available from a native actor.
  const broker = defineDatabaseRealm({ name: realm.name, version: realm.version, tables: realm.tables, migrations: realm.migrations,
    migrationTableStages: realm.migrationTableStages, writerAdmission: realm.writerAdmission, queries: realm.queries,
    commands: { ...realm.commands, [syntheticCommand]: context => command.run(context) } });
  const remove = registerReactiveDBCommitGuard(f.reactive, { capture() { return 'synthetic-edit'; }, beforeCommit(captured) {
    expect(captured).toBe('synthetic-edit');
    options.beforeCommit?.(); command.assertCommitCurrent();
    return undefined;
  } });
  try { return runDatabaseRealmCommand(broker, f.reactive, syntheticCommand, null); }
  finally { remove(); }
}
function refused(run: () => unknown, expected: CalendarErrorCode) {
  try { run(); }
  catch (error) {
    const code = error instanceof CalendarError ? error.code : readCalendarRejection(error)?.code;
    if (!code) throw error;
    expect(code).toBe(expected); return;
  }
  throw new Error('Expected a calendar refusal: ' + expected);
}
function snapshot(f: Fixture) { return { bytes: f.db.serialize(), sequence: f.reactive.currentSeq }; }
function read<T>(f: Fixture, action: (context: DatabaseReadQueryContext) => T): T {
  return withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), action);
}
function rows(f: Fixture, table: string) { return f.db.query<Record<string, unknown>, []>(`SELECT * FROM ${table} ORDER BY id`).all(); }
function childId(f: Fixture, startAt = oldSlot.startAt) {
  const row = f.db.query<{ appointment_id: string }, [number]>(`SELECT appointment_id FROM ${c.heads} WHERE start_ms=?`).get(Date.parse(startAt));
  if (!row) throw new Error('Missing selected fixture child');
  return row.appointment_id;
}
function selected(f: Fixture, id: string) { return read(f, context => readCalendarSeriesChildTarget(context, f.actor, id, 'manage')); }
function replace(id: string, resourceIds: readonly string[], slot = newSlot, expectedChildRevision = 1): Extract<CalendarSeriesChildEditIntent, { operation: 'replace' }> {
  return { operation: 'replace', appointmentId: id, expectedChildRevision,
    template: { resourceIds: [...resourceIds], title: 'Synthetic replacement', appointmentType: null, visit: null, participants: [] },
    interval: { kind: 'timed-v1', ...slot, timeZone: 'UTC', bufferBeforeMinutes: 0, bufferAfterMinutes: 0 } };
}
function addResource(f: Fixture) {
  expect(f.command('calendar.resource.create', { id: addedResource, requestId: 'create-edit-resource', label: 'Synthetic room',
    kind: 'room', ownerId: 'synthetic-other-owner', timeZone: 'UTC' })).toMatchObject({ ok: true });
}
function ordinary(f: Fixture, id: string, resourceId: string, slot = newSlot) {
  return f.command('calendar.appointment.create', { id, requestId: id, title: 'Synthetic ordinary booking', resourceIds: [resourceId],
    ...slot, timeZone: 'UTC', bufferBeforeMinutes: 0, bufferAfterMinutes: 0 });
}
function occupancy(f: Fixture, resourceId: string, slot: typeof oldSlot) {
  return read(f, context => readCalendarSelectedSeriesOccupancy(context, { scopeId: f.actor.scopeId, resourceIds: [resourceId],
    occupiedStartMs: Date.parse(slot.startAt), occupiedEndMs: Date.parse(slot.endAt), nowMs: Date.now() }));
}
function assertCounts(f: Fixture) {
  const working = new Set<string>([c.heads, c.resources, c.directory, c.claims]);
  for (const cap of rows(f, c.capacity)) {
    const table = String(cap.id), count = f.db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()!.n;
    if (working.has(table)) {
      expect(cap.working_count).toBe(count);
      expect(Number(cap.current_count) + Number(cap.pending_count) + Number(cap.retiring_count)).toBe(count);
      expect(cap.pending_count).toBe(0);
    } else expect(cap.retained_count).toBe(count);
  }
  expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
}

test('023 moves one nominal occurrence to a new resource and withdraws only its old occupied slots', () => {
  const f = fixture({ resources: 2, count: 3 }, realm, false);
  try {
    addResource(f);
    const id = childId(f), original = selected(f, id), pointer = rows(f, c.current)[0]!;
    const immutable = () => [rows(f, 'calendar_series'), rows(f, '_calendar_series_grants'), rows(f, '_calendar_series_publications'),
      rows(f, n.occurrences), rows(f, n.versions), rows(f, c.viewPublications)];
    const others = () => [rows(f, c.heads).filter(row => row.appointment_id !== id), rows(f, c.resources).filter(row => row.appointment_id !== id)];
    const before = immutable(), unaffected = others(), nativeClaims = rows(f, n.claims);
    expect(nativeClaims.filter(row => row.version_id === original.versionId)).toHaveLength(2);
    expect(occupancy(f, f.resources[0]!, oldSlot).currentConflict).toBe(true);
    expect(occupancy(f, addedResource, newSlot).currentConflict).toBe(false);

    expect(execute(f, 'move-child', replace(id, [addedResource]))).toEqual({ operation: 'series.child.replaced', requestId: 'move-child', id, revision: 2 });
    const current = selected(f, id);
    expect(current).toMatchObject({ appointmentId: original.appointmentId, occurrenceId: original.occurrenceId, nominalKey: original.nominalKey,
      logicalSegmentId: original.logicalSegmentId, sourceGeneration: original.sourceGeneration, createdBy: original.createdBy,
      viewId: original.viewId, childRevision: 2, selectionRevision: 2, childExceptionRevision: 1, status: 'confirmed',
      authorityResourceIds: [addedResource], booking: { interval: newSlot }, nativeVersionId: null, variantVersionId: expect.any(String) });
    expect(rows(f, c.current)[0]).toMatchObject({ current_view_id: pointer.current_view_id, pointer_revision: pointer.pointer_revision,
      content_revision: Number(pointer.content_revision) + 1, exception_revision: Number(pointer.exception_revision) + 1 });
    expect(rows(f, c.directory)).toContainEqual(expect.objectContaining({ view_id: current.viewId, resource_id: addedResource }));
    expect(rows(f, c.changes)).toEqual([expect.objectContaining({ appointment_id: id, operation: 'editOne.replace', state: 'published' })]);
    expect(rows(f, c.publications)).toEqual([expect.objectContaining({ appointment_id: id, old_version_id: original.versionId, new_variant_id: current.versionId })]);
    expect(rows(f, c.receipts)).toEqual([expect.objectContaining({ request_id: 'move-child', operation: 'editOne.replace' })]);
    expect(rows(f, e.declarations)).toEqual([expect.objectContaining({ appointment_id: id, old_version_id: original.versionId, variant_id: current.versionId })]);
    expect(rows(f, c.claims)).toEqual([]);
    expect(rows(f, n.claims)).toEqual(nativeClaims.filter(row => row.version_id !== original.versionId));
    expect(rows(f, c.views)[0]).toMatchObject({ child_count: 3, resource_count: 5, directory_count: 3 });
    expect(rows(f, c.capacity)).toContainEqual(expect.objectContaining({ id: c.resources, working_count: 5, current_count: 5, retiring_count: 0 }));
    expect(immutable()).toEqual(before); expect(others()).toEqual(unaffected);
    expect(read(f, context => queryCalendarSeriesChildren(context, { actor: f.actor, resourceIds: [addedResource], ...newSlot, limit: 10 })))
      .toEqual({ items: [expect.objectContaining({ id, title: 'Synthetic replacement', ...newSlot })], truncated: false });
    for (const resourceId of f.resources) expect(occupancy(f, resourceId, oldSlot)).toEqual({ currentConflict: false, pendingConflict: false, reconciliationNeeded: false });
    expect(occupancy(f, addedResource, newSlot).currentConflict).toBe(true);
    refused(() => ordinary(f, 'ordinary-at-moved-slot', addedResource), 'CALENDAR_BOOKING_CONFLICT');
    expect(ordinary(f, 'ordinary-at-withdrawn-slot', f.resources[0]!, oldSlot)).toMatchObject({ ok: true });
    const nextSlot = { startAt: '2030-01-01T16:00:00.000Z', endAt: '2030-01-01T17:00:00.000Z' };
    expect(execute(f, 'move-child-again', replace(id, [addedResource], nextSlot, 2))).toMatchObject({ id, revision: 3 });
    const lastBooking = selected(f, id).booking;
    expect(execute(f, 'withdraw-moved-child', { operation: 'cancel', appointmentId: id, expectedChildRevision: 3 }))
      .toMatchObject({ id, revision: 4, operation: 'series.child.cancelled' });
    expect(selected(f, id)).toMatchObject({ status: 'cancelled', nominalKey: original.nominalKey, booking: lastBooking });
    expect(occupancy(f, addedResource, newSlot).currentConflict).toBe(false);
    expect(occupancy(f, addedResource, nextSlot).currentConflict).toBe(false);
    const after = snapshot(f);
    expect(execute(f, 'move-child', replace(id, [addedResource]))).toMatchObject({ id, revision: 2, operation: 'series.child.replaced' });
    expect(snapshot(f)).toEqual(after); expect(others()).toEqual(unaffected);
    expect(rows(f, c.capacity)).toContainEqual(expect.objectContaining({ id: c.resources, working_count: 5, current_count: 5, retiring_count: 0 }));
    assertCounts(f);
  } finally { f.close(); }
}, 30_000);

test('023 cancellation needs current management and reason, but not an active booking resource or recurrence engine', () => {
  const f = fixture({ resources: 2, count: 1, typed: true });
  const temporal = Object.getOwnPropertyDescriptor(globalThis, 'Temporal');
  try {
    const id = childId(f), original = selected(f, id);
    f.command('calendar.lifecycle.replace', { expectedRevision: 1, requestId: 'edit-reason-policy', extended: false,
      cancellationReason: 'required', noShowReason: 'optional' });
    // A retired organizational grant does not admit a new booking, but the
    // selected child can still be withdrawn under current management.
    f.db.run("UPDATE calendar_series SET lifecycle='retired',control_revision=control_revision+1,grant_epoch=grant_epoch+1 WHERE id=?", [original.seriesId]);
    const retired = snapshot(f);
    refused(() => execute(f, 'replace-retired-source', replace(id, f.resources)), 'CALENDAR_POLICY_STALE');
    expect(snapshot(f)).toEqual(retired);
    // Synthetic retirement: no Calendar resource-retirement command is needed
    // to prove the withdrawal algorithm does not reopen active-booking policy.
    f.db.run("UPDATE calendar_resources SET active=0,revision=2 WHERE id='r'");
    Object.defineProperty(globalThis, 'Temporal', { configurable: true, get() { throw new Error('Cancellation cannot use the recurrence engine'); } });
    const cancel = { operation: 'cancel' as const, appointmentId: id, expectedChildRevision: 1 };
    const before = snapshot(f);
    refused(() => execute(f, 'cancel-child', cancel), 'CALENDAR_REASON_REQUIRED');
    refused(() => execute(f, 'cancel-child', { ...cancel, reason: 'Synthetic reason' }, { actor: { ...f.actor, userId: 'synthetic-unrelated-user', manageAll: false } }), 'CALENDAR_NOT_FOUND');
    refused(() => execute(f, 'replace-retired-resource', replace(id, f.resources)), 'CALENDAR_FORBIDDEN');
    expect(snapshot(f)).toEqual(before);
    const receipt = execute(f, 'cancel-child', { ...cancel, reason: 'Synthetic reason' }, {
      assertReplacementPolicyCurrent() { throw new Error('Withdrawal must not reopen replacement policy'); },
    });
    expect(receipt).toEqual({ operation: 'series.child.cancelled', requestId: 'cancel-child', id, revision: 2 });
    expect(selected(f, id)).toMatchObject({ appointmentId: id, nominalKey: original.nominalKey, status: 'cancelled', childRevision: 2,
      selectionRevision: 2, childExceptionRevision: 1, booking: original.booking, admittedType: original.admittedType,
      authorityResourceIds: original.authorityResourceIds });
    expect(read(f, context => readCalendarSeriesChild(context, { actor: f.actor, id }))).toMatchObject({ status: 'cancelled', appointmentType: { id: 'consult', revision: 1 } });
    const variantResources = rows(f, c.variantResources);
    expect(variantResources).toHaveLength(f.resources.length);
    expect(variantResources).toEqual(expect.arrayContaining(f.resources.map(resource_id => expect.objectContaining({ resource_id, resource_revision: 1 }))));
    const activeSelection = rows(f, c.resources).filter(row => row.appointment_id === id && row.selection_revision === 2);
    expect(activeSelection).toHaveLength(2);
    for (const row of activeSelection) expect(row).toMatchObject({ occupies: 0, status: 'cancelled', resource_revision: 1 });
    for (const resourceId of f.resources) expect(occupancy(f, resourceId, oldSlot)).toEqual({ currentConflict: false, pendingConflict: false, reconciliationNeeded: false });
    const after = snapshot(f);
    expect(execute(f, 'cancel-child', { ...cancel, reason: 'Synthetic reason' })).toEqual(receipt);
    expect(snapshot(f)).toEqual(after);
    assertCounts(f);
  } finally {
    if (temporal) Object.defineProperty(globalThis, 'Temporal', temporal); else Reflect.deleteProperty(globalThis, 'Temporal');
    f.close();
  }
}, 30_000);

test('023 refuses occupied or past destinations, competing revisions, no-ops and cross-family key reuse without writes', () => {
  const f = fixture({ count: 2 });
  try {
    const id = childId(f), original = selected(f, id);
    expect(ordinary(f, 'ordinary-first', f.resources[0]!)).toMatchObject({ ok: true });
    const before = snapshot(f);
    refused(() => execute(f, 'occupied-ordinary', replace(id, f.resources)), 'CALENDAR_BOOKING_CONFLICT');
    refused(() => execute(f, 'occupied-sibling', replace(id, f.resources, { startAt: '2030-01-02T10:30:00.000Z', endAt: '2030-01-02T11:30:00.000Z' })), 'CALENDAR_BOOKING_CONFLICT');
    refused(() => execute(f, 'past-destination', replace(id, f.resources, { startAt: '2000-01-01T10:00:00.000Z', endAt: '2000-01-01T11:00:00.000Z' })), 'CALENDAR_TRANSITION_INVALID');
    refused(() => execute(f, 'unchanged-child', { ...replace(id, f.resources, oldSlot),
      template: { title: original.title, resourceIds: [...f.resources], appointmentType: null, visit: null, participants: [] } }), 'CALENDAR_INPUT_INVALID');
    refused(() => execute(f, 'resource', replace(id, f.resources)), 'CALENDAR_INTENT_CONFLICT');
    expect(snapshot(f)).toEqual(before);

    const overlapsSelf = replace(id, f.resources, { startAt: '2030-01-01T10:30:00.000Z', endAt: '2030-01-01T11:30:00.000Z' });
    expect(execute(f, 'first-writer', overlapsSelf)).toMatchObject({ id, revision: 2 });
    const after = snapshot(f);
    refused(() => execute(f, 'competing-writer', overlapsSelf), 'CALENDAR_REVISION_CONFLICT');
    refused(() => execute(f, 'first-writer', replace(id, f.resources)), 'CALENDAR_INTENT_CONFLICT');
    expect(snapshot(f)).toEqual(after);
    assertCounts(f);
  } finally { f.close(); }
}, 30_000);

test('023 exact replay precedes fresh eligibility but still reauthorizes the current selected target', () => {
  const f = fixture({ count: 1 });
  try {
    addResource(f);
    const actor = { ...f.actor, userId: 'synthetic-delegate', principal: 'synthetic-delegate-principal', manageAll: false };
    const grant = (id: string, expectedRevision: number, grants: string[]) => f.command('calendar.resource.grant', { id,
      requestId: `grant-edit-${id}-${expectedRevision}`, expectedRevision, userId: actor.userId, grants });
    expect(grant(f.resources[0]!, 1, ['manage'])).toMatchObject({ ok: true });
    expect(grant(addedResource, 1, ['manage'])).toMatchObject({ ok: true });
    const id = childId(f), draft = replace(id, [addedResource]);
    const receipt = execute(f, 'delegate-move', draft, { actor });
    // Stale child CAS, retired resulting resource and no old resource grant:
    // only an exact replay against the current selected resource can succeed.
    expect(grant(f.resources[0]!, 2, [])).toMatchObject({ ok: true });
    f.db.run('UPDATE calendar_resources SET active=0,revision=3 WHERE id=?', [addedResource]);
    const before = snapshot(f);
    expect(execute(f, 'delegate-move', draft, { actor,
      assertReplacementPolicyCurrent() { throw new Error('Exact replay must not reopen replacement policy'); },
    })).toEqual(receipt);
    expect(snapshot(f)).toEqual(before);
    expect(grant(addedResource, 3, [])).toMatchObject({ ok: true });
    const revoked = snapshot(f);
    refused(() => execute(f, 'delegate-move', draft, { actor }), 'CALENDAR_NOT_FOUND');
    expect(snapshot(f)).toEqual(revoked);
    assertCounts(f);
  } finally { f.close(); }
}, 30_000);

test('023 last-moment authority revocation rolls back a fully staged edit and leaves its exact key retryable', () => {
  const f = fixture({ count: 2 });
  try {
    addResource(f);
    const id = childId(f), edit = replace(id, [addedResource]), before = snapshot(f);
    let live = true, late = 0;
    refused(() => execute(f, 'late-revocation', edit, {
      guard() { if (!live) throw new CalendarError('CALENDAR_FORBIDDEN'); },
      beforeCommit() {
        late++;
        expect(f.db.inTransaction).toBe(true);
        expect(rows(f, c.publications)).toHaveLength(1);
        expect(rows(f, c.receipts)).toEqual([expect.objectContaining({ request_id: 'late-revocation' })]);
        expect(selected(f, id).childRevision).toBe(2);
        live = false;
      },
    }), 'CALENDAR_FORBIDDEN');
    expect(late).toBe(1); expect(snapshot(f)).toEqual(before);
    expect(selected(f, id).childRevision).toBe(1);
    expect(occupancy(f, f.resources[0]!, oldSlot).currentConflict).toBe(true);
    expect(occupancy(f, addedResource, newSlot).currentConflict).toBe(false);
    assertCounts(f);
    let policyCurrent = true, policyRefusals = 0;
    refused(() => execute(f, 'late-revocation', edit, { assertReplacementPolicyCurrent(generation) {
      expect(generation).toBe(f.snapshot.policyGeneration);
      if (!policyCurrent) { policyRefusals++; throw new CalendarError('CALENDAR_POLICY_STALE'); }
    }, beforeCommit() { policyCurrent = false; } }), 'CALENDAR_POLICY_STALE');
    expect(policyRefusals).toBe(1); expect(snapshot(f)).toEqual(before);
    expect(execute(f, 'late-revocation', edit)).toMatchObject({ id, revision: 2 });
    assertCounts(f);
  } finally { f.close(); }
}, 30_000);

test('023 late source audit failure rolls back the same transaction without leaking authored facts', () => {
  const f = fixture({ count: 1 });
  let remove: (() => void) | undefined;
  try {
    const id = childId(f), draft = replace(id, f.resources), before = snapshot(f);
    const failure = new Error('Synthetic source audit unavailable');
    let auditCalls = 0, commitCalls = 0;
    remove = registerDatabaseCommandSourceAudit(f.reactive, event => {
      auditCalls++;
      expect(f.db.inTransaction).toBe(true);
      expect(rows(f, c.publications)).toContainEqual(expect.objectContaining({ appointment_id: id, new_child_revision: 2 }));
      expect(rows(f, c.heads)).toContainEqual(expect.objectContaining({ appointment_id: id, child_revision: 2 }));
      expect(rows(f, c.batches)).not.toContainEqual(expect.objectContaining({ origin_kind: 'native22' }));
      expect(event).toMatchObject({ family: 'workflow', action: 'calendar.series.child.replaced', target: { type: 'calendar.appointment', id },
        metadata: { revision: 2, resourceCount: 1, status: 'confirmed', participantCount: 0 } });
      expect(JSON.stringify(event)).not.toContain(draft.template.title);
      expect(JSON.stringify(event)).not.toContain(draft.interval.startAt);
      throw failure;
    });
    expect(() => execute(f, 'audit-refused', draft, { beforeCommit() { commitCalls++; } })).toThrow(failure);
    expect(auditCalls).toBe(1); expect(commitCalls).toBe(0);
    expect(snapshot(f)).toEqual(before);
    assertCounts(f);
  } finally { remove?.(); f.close(); }
}, 30_000);

test('023 newly added participant eligibility is checked at final commit, but exact replay needs no fresh eligibility', () => {
  const f = fixture({ count: 1 });
  try {
    const id = childId(f), draft = replace(id, f.resources), participant = { kind: 'guardian-user' as const, userId: 'synthetic-added-participant' };
    const edit = { ...draft, template: { ...draft.template, participants: [participant] } };
    const before = snapshot(f);
    refused(() => execute(f, 'add-participant', edit), 'CALENDAR_NOT_READY');
    let eligible = true, finalChecks = 0;
    const guard = (refs: readonly unknown[]) => {
      expect(refs).toEqual([participant]);
      if (!eligible) { finalChecks++; throw new CalendarError('CALENDAR_FORBIDDEN'); }
    };
    refused(() => execute(f, 'add-participant', edit, { assertParticipantsCurrent: guard, beforeCommit() { eligible = false; } }), 'CALENDAR_FORBIDDEN');
    expect(finalChecks).toBe(1); expect(snapshot(f)).toEqual(before);
    eligible = true;
    const receipt = execute(f, 'add-participant', edit, { assertParticipantsCurrent: guard });
    expect(selected(f, id).participants).toEqual([participant]);
    const accepted = snapshot(f);
    expect(execute(f, 'add-participant', edit)).toEqual(receipt);
    expect(snapshot(f)).toEqual(accepted);
    assertCounts(f);
  } finally { f.close(); }
}, 30_000);

test('a populated selected 022 view survives the real 023 migration without being adopted for edits', () => {
  const f = fixture({ count: 2 }, calendarSeriesChildrenRealm);
  try {
    expect(realm.migrationChecksums.slice(0, -1)).toEqual([...calendarSeriesChildrenRealm.migrationChecksums]);
    const id = childId(f), original = selected(f, id);
    const facts = () => [rows(f, c.heads), rows(f, c.resources), rows(f, c.views), rows(f, c.current), rows(f, c.viewPublications),
      rows(f, c.capacity), rows(f, 'calendar_series'), rows(f, '_calendar_series_grants'), rows(f, n.versions)];
    const old = facts();
    expect(migrate(f.db, realm, '023')).toEqual(['023']);
    for (const [name, definition] of Object.entries(realm.tables)) if (!Object.hasOwn(calendarSeriesChildrenRealm.tables, name)) f.reactive.defineTable(name, definition);
    expect(facts()).toEqual(old);
    expect(selected(f, id)).toEqual(original);
    const migrated = snapshot(f);
    refused(() => execute(f, 'not-adopted-edit', replace(id, f.resources), { owner: { ...f.ownerRecord, realm_fingerprint: realm.fingerprint } }), 'CALENDAR_NOT_READY');
    expect(snapshot(f)).toEqual(migrated);
    assertCounts(f);
  } finally { f.close(); }
}, 30_000);

test('signed editOne runs through the actual private MEMORY writer, rolls back a late fence refusal, and reconciles missing acknowledgment without a second dispatch', async () => {
  const sqlite = createPlatformSQLiteService({ mode: 'ephemeral', emitTelemetry: false });
  let f: Fixture | undefined, runtime: DatabaseRuntime | undefined, engine: DatabaseWriterOperationEngine | undefined;
  let stopAudit: (() => void) | undefined;
  try {
    const owned = f = fixture({ count: 1 }, realm, true, sqlite.raw);
    runtime = DatabaseRuntime.open({ id: 'synthetic-series-edit-actor', role: 'service', sqlite, ownsSQLite: false,
      tables: realm.tables, migrations: realm.migrations, migrationTableStages: realm.migrationTableStages });
    const writer = engine = new DatabaseWriterOperationEngine({ runtime, realm, writerPolicy: owned.transport.writerPolicy as never });
    const signal = new AbortController().signal, scope = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: owned.actor.scopeId.slice(7) });
    const reference = { kind: 'guardian-user' as const, userId: 'synthetic-native-participant' }, base = replace(childId(owned), owned.resources);
    const intent = { ...base, template: { ...base.template, participants: [reference] } };
    let eligible = true, authorized = true, revokeAtCommit = true, loseAck = true, dispatches = 0, finalChecks = 0;
    const audit: unknown[] = [];
    runtime.db.exec('CREATE TABLE _synthetic_calendar_source_audit(id TEXT PRIMARY KEY,action TEXT NOT NULL)');
    stopAudit = registerDatabaseCommandSourceAudit(runtime.db, event => {
      // Synthetic source outbox, use the same transaction to prove rollback of
      // both audit and business facts. The array only captures attempt evidence.
      runtime!.sqlite.raw.run('INSERT INTO _synthetic_calendar_source_audit VALUES (?,?)', [event.id, event.action]);
      audit.push(event);
    });
    const authority: CalendarRequestAuthority = { actor: owned.actor, scope, signal, guard() {
      if (!authorized) throw new CalendarError('CALENDAR_FORBIDDEN');
    }, async confirm() { this.guard(); } };
    const broker = createCalendarSeriesChildEditBroker({ owner: owned.ownerRecord, signal, transport: owned.transport, limits: { maxResources: 16, maxParticipants: 100 },
      assertOwnerCurrent: owner => { expect(owner).toEqual(owned.ownerRecord); },
      assertSeriesPolicyCurrent: (current, generation) => { expect(current).toBe(scope); expect(generation).toBe(owned.snapshot.policyGeneration); },
      participants: { assertBindable(current, refs) {
        expect(current).toBe(scope); expect(refs).toEqual([reference]);
        if (!eligible) throw new CalendarError('CALENDAR_FORBIDDEN');
      } },
      async query(name, input, options) {
        options.guard();
        try { return writer.execute({ type: 'query', name, input }).value; }
        catch (error) { throw readCalendarRejection(error) ?? error; }
      },
      async command(name, input, options) {
        dispatches++;
        try {
          const result = writer.execute({ type: 'command', name, input, idempotencyKey: options.requestId }, undefined, () => {
            finalChecks++;
            if (revokeAtCommit) eligible = false;
            try { options.finalCommitGuard(); }
            catch {
              // Physical actor refusal uses this classification, not a raw
              // parent callback exception crossing the writer boundary.
              throw new DatabaseError('DATABASE_AUTHORITY_CHANGED', 'Synthetic final authority changed.', { outcome: 'not-committed' });
            }
            return undefined;
          });
          if (!loseAck) return (result.value as { output: { value: unknown } }).output.value;
        } catch (error) {
          if (error instanceof DatabaseError && error.code === 'DATABASE_AUTHORITY_CHANGED' && error.outcome === 'not-committed') {
            throw new CalendarError('CALENDAR_FORBIDDEN', error.outcome);
          }
          if (error instanceof DatabaseError && error.code === 'DATABASE_OUTCOME_UNKNOWN' && error.cause) throw error.cause;
          throw readCalendarRejection(error) ?? error;
        }
        throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
      },
    });
    // No valid signature, no transaction effect or native transport receipt.
    const before = owned.db.serialize();
    expect(() => writer.execute({ type: 'command', name: CALENDAR_SERIES_CHILD_EDIT_COMMAND, input: { actor: owned.actor }, idempotencyKey: 'unsigned-edit' }))
      .toThrow(DatabaseError);
    const limits = { maxResources: 16, maxParticipants: 100 };
    const preflight = writer.execute({ type: 'query', name: CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT,
      input: { actor: owned.actor, owner: owned.ownerRecord, requestId: 'signed-edit', edit: intent, limits } }).value as unknown as
      { kind: 'fresh'; witness: CalendarSeriesChildEditWitness };
    expect(preflight.kind).toBe('fresh');
    const request = normalizeCalendarSeriesChildEditRequest(intent, () => ({ scopeId: owned.actor.scopeId, principal: owned.actor.principal, requestId: 'signed-edit' }));
    const packet = owned.transport.sealChildEdit({ actor: owned.actor, owner: owned.ownerRecord, request, limits, witness: preflight.witness });
    expect(() => owned.transport.assertPacketCurrent(packet)).not.toThrow();
    refused(() => owned.transport.assertPacketCurrent({ ...packet }), 'CALENDAR_FORBIDDEN');
    refused(() => writer.execute({ type: 'command', name: CALENDAR_SERIES_CHILD_EDIT_COMMAND,
      input: { ...packet.envelope, logicalKey: 'tampered-edit' }, idempotencyKey: 'tampered-edit' }), 'CALENDAR_FORBIDDEN');
    const clock = Date.now;
    try {
      Date.now = () => packet.envelope.expiresAtMs;
      refused(() => owned.transport.assertPacketCurrent(packet), 'CALENDAR_FORBIDDEN');
      refused(() => writer.execute({ type: 'command', name: CALENDAR_SERIES_CHILD_EDIT_COMMAND,
        input: packet.envelope, idempotencyKey: packet.transportKey }), 'CALENDAR_FORBIDDEN');
    } finally { Date.now = clock; }
    const stale = owned.transport.sealChildEdit({ actor: owned.actor, owner: owned.ownerRecord, request, limits,
      witness: { ...preflight.witness, digest: 'f'.repeat(64) } });
    refused(() => writer.execute({ type: 'command', name: CALENDAR_SERIES_CHILD_EDIT_COMMAND,
      input: stale.envelope, idempotencyKey: stale.transportKey }), 'CALENDAR_REVISION_CONFLICT');
    expect(owned.db.serialize()).toEqual(before);
    await expect(broker.editOne(authority, 'signed-edit', intent)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    expect(dispatches).toBe(1); expect(finalChecks).toBe(1); expect(audit).toHaveLength(1);
    expect(owned.db.serialize()).toEqual(before);
    expect(await broker.reconcile(authority, 'signed-edit', intent)).toBeNull();
    expect(writer.inspectAdmission().receipts.totalKeys).toBe(0);

    revokeAtCommit = false; eligible = true;
    await expect(broker.editOne(authority, 'signed-edit', intent)).rejects.toMatchObject({ code: 'CALENDAR_OUTCOME_UNKNOWN' });
    expect(dispatches).toBe(2); expect(finalChecks).toBe(2); expect(audit).toHaveLength(2);
    expect(owned.db.query('SELECT action FROM _synthetic_calendar_source_audit').all()).toEqual([{ action: 'calendar.series.child.replaced' }]);
    const accepted = owned.db.serialize(), receipt = { operation: 'series.child.replaced', requestId: 'signed-edit', id: base.appointmentId, revision: 2 } as const;
    eligible = false;
    expect(await broker.reconcile(authority, 'signed-edit', intent)).toEqual(receipt);
    expect(await broker.editOne(authority, 'signed-edit', intent)).toEqual(receipt);
    expect(dispatches).toBe(2); expect(writer.inspectAdmission().receipts.totalKeys).toBe(1);
    await expect(broker.reconcile(authority, 'signed-edit', { ...intent, template: { ...intent.template, title: 'Different intent' } }))
      .rejects.toMatchObject({ code: 'CALENDAR_INTENT_CONFLICT' });
    authorized = false;
    await expect(broker.reconcile(authority, 'signed-edit', intent)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN' });
    expect(owned.db.serialize()).toEqual(accepted);
    // Once access is restored a withdrawal does not bind a new participant or
    // require a new booking policy. It can return an ordinary accepted response.
    authorized = true; loseAck = false;
    const cancel = { operation: 'cancel', appointmentId: base.appointmentId, expectedChildRevision: 2 } as const;
    expect(await broker.editOne(authority, 'signed-withdrawal', cancel)).toEqual({ operation: 'series.child.cancelled',
      requestId: 'signed-withdrawal', id: base.appointmentId, revision: 3 });
    expect(selected(owned, base.appointmentId).status).toBe('cancelled');
    expect(await broker.reconcile(authority, 'signed-edit', intent)).toEqual(receipt);
    expect(dispatches).toBe(3); expect(writer.inspectAdmission().receipts.totalKeys).toBe(2);
  } finally {
    stopAudit?.(); engine?.close(); runtime?.close(); f?.close(); sqlite.close();
  }
}, 45_000);
