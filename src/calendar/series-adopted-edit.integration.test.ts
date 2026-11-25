/** The actual private 022/023/024 SQLite and signed writer contracts in MEMORY.
 * SYSTEM transition provenance and the physical COMMIT callback are simulated;
 * this fixture does not prove native process, file, or offline custody. */
import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { trustedSystemServiceDataScope } from '../auth/service-data-scope';
import { registerDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import { DatabaseError } from '../databases/database-error';
import { createDatabaseRef } from '../databases/database-file';
import { createDatabaseReadQuerySession, withDatabaseReadQuerySession, type DatabaseReadQueryContext } from '../databases/database-read-query-capability';
import type { DatabaseRealm } from '../databases/database-realm';
import { DatabaseRuntime } from '../databases/database-runtime';
import { DatabaseWriterOperationEngine } from '../databases/database-writer-engine';
import { Migrator } from '../migrations/migrator';
import { createPlatformSQLiteService } from '../persistence';
import type { CalendarRequestAuthority } from './authority';
import { CalendarError, readCalendarRejection } from './error';
import { CALENDAR_SERIES_CHILD_EDIT_TABLES as e } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES as a } from './realm-series-owner-attachment-migration';
import { calendarSeriesAdoptedEditRealm as adopted } from './series-adopted-edit-realm';
import { createCalendarSeriesChildEditBroker } from './series-child-edit-broker';
import { calendarSeriesChildEditRealm as inherited } from './series-child-edit-realm';
import { readCalendarSeriesChildTarget } from './series-child-reader';
import { calendarSeriesChildrenRealm as predecessor } from './series-children-realm';
import { readCalendarSelectedSeriesOccupancy } from './series-children-occupancy';
import { createCalendarSeriesNativeTransport } from './series-native-transport';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, calendarSeriesOwnerAttachmentTransitionId,
  type CalendarSeriesOwnerAttachmentTransition } from './series-owner-attachment';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT } from './series-projection-budgets';
import { seriesMaterializationWriterFixture } from './test-support/series-materialization-writer-fixture';

const oldStart = '2030-01-01T10:00:00.000Z', newStart = '2030-01-01T14:00:00.000Z', newEnd = '2030-01-01T15:00:00.000Z';
const newResource = 'synthetic-adopted-resource', auditTable = '_synthetic_adopted_edit_audit';
function migrate(db: Database, realm: DatabaseRealm, version: '022' | '024') {
  const migrator = new Migrator({ database: db, dbPath: ':memory:', createBackups: false, log() {}, migrations: realm.migrations,
    migrationTableStages: realm.migrationTableStages });
  try { return migrator.run(version); } finally { migrator.dispose(); }
}
function publish(f: ReturnType<typeof seriesMaterializationWriterFixture>) {
  f.begin();
  let cursor = f.projection;
  for (let turns = 0; turns < 100; turns++) {
    const { step } = f.stage(cursor, CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT);
    cursor = step.cursor;
    if (step.progress.checkpoint.phase === 'complete') { f.prepare(); f.publish(); f.cleanup(); return; }
  }
  throw new Error('Synthetic 022 source did not publish');
}

test('a signed 024 edit attaches a verified historical view atomically, withdraws a moved child and reconciles current-authorized receipts', async () => {
  const sqlite = createPlatformSQLiteService({ mode: 'ephemeral', emitTelemetry: false });
  let fixture: ReturnType<typeof seriesMaterializationWriterFixture> | undefined;
  let runtime: DatabaseRuntime | undefined, engine: DatabaseWriterOperationEngine | undefined;
  let removeAudit: (() => void) | undefined, signer: ReturnType<typeof createCalendarSeriesNativeTransport> | undefined;
  try {
    const f = fixture = seriesMaterializationWriterFixture({ resources: 2, count: 2 }, { realm: predecessor, database: sqlite.raw,
      install(db) { expect(migrate(db, predecessor, '022')).toEqual(['022']); } });
    publish(f);
    const rows = (table: string) => f.db.query<Record<string, unknown>, []>(`SELECT * FROM ${table} ORDER BY id`).all();
    const id = f.db.query<{ appointment_id: string }, [number]>(`SELECT appointment_id FROM ${c.heads} WHERE start_ms=?`).get(Date.parse(oldStart))!.appointment_id;
    const read = <T>(fn: (context: DatabaseReadQueryContext) => T) => withDatabaseReadQuerySession(createDatabaseReadQuerySession(f.db), fn);
    const selected = () => read(context => readCalendarSeriesChildTarget(context, f.actor, id, 'manage'));
    const occupied = (resourceId: string, startAt: string) => read(context => readCalendarSelectedSeriesOccupancy(context, {
      scopeId: f.actor.scopeId, resourceIds: [resourceId], occupiedStartMs: Date.parse(startAt), occupiedEndMs: Date.parse(startAt) + 3_600_000, nowMs: Date.now(),
    }));
    const original = selected(), pointer = rows(c.current)[0]!;
    const unrelated = () => [rows(c.heads).filter(row => row.appointment_id !== id), rows(c.resources).filter(row => row.appointment_id !== id)];
    const immutable = () => [c.viewPublications, '_calendar_owner', 'calendar_series', '_calendar_series_generations', '_calendar_series_grants',
      '_calendar_series_publications', n.runs, n.runState, n.receipts, n.occurrences, n.versions, n.publications].map(rows);
    const issuer = () => f.db.query(`SELECT id,owner_id,root_hash,realm_fingerprint,legacy_grant_id,legacy_root_hash,legacy_realm_fingerprint,
      legacy_authority_digest,source_publication_id,publication_id,adoption_digest FROM ${c.views}`).get();
    const originalIssuer = issuer(), otherChildren = unrelated(), immutableFacts = immutable();
    expect(originalIssuer).toMatchObject({ realm_fingerprint: predecessor.fingerprint, legacy_realm_fingerprint: predecessor.fingerprint });
    expect(f.command('calendar.resource.create', { id: newResource, requestId: 'adopted-new-resource', label: 'Synthetic room',
      kind: 'room', ownerId: f.actor.userId, timeZone: 'UTC' })).toMatchObject({ ok: true });
    const actor = { ...f.actor, userId: 'synthetic-adopted-delegate', principal: 'synthetic-adopted-principal', manageAll: false };
    for (const resourceId of [...f.resources, newResource]) expect(f.command('calendar.resource.grant', { id: resourceId,
      requestId: `adopted-grant-${resourceId}`, expectedRevision: 1, userId: actor.userId, grants: ['manage'] })).toMatchObject({ ok: true });

    expect(adopted.migrationChecksums.slice(0, 22)).toEqual([...predecessor.migrationChecksums]);
    expect(adopted.migrationChecksums.slice(0, 23)).toEqual([...inherited.migrationChecksums]);
    expect(adopted.migrationChecksums.at(-1)?.version).toBe('024');
    expect(migrate(f.db, adopted, '024')).toEqual(['023', '024']);
    expect(f.db.query('SELECT version,checksum FROM _migrations ORDER BY version').all()).toEqual([...adopted.migrationChecksums]);
    expect(immutable()).toEqual(immutableFacts); expect(issuer()).toEqual(originalIssuer); expect(selected()).toEqual(original);
    runtime = DatabaseRuntime.open({ id: 'synthetic-adopted-edit-native', role: 'service', sqlite, ownsSQLite: false,
      tables: adopted.tables, migrations: adopted.migrations, migrationTableStages: adopted.migrationTableStages });
    const owner = { ...f.ownerRecord, realm_fingerprint: adopted.fingerprint };
    const transport = signer = createCalendarSeriesNativeTransport({ rootHash: owner.root_hash, realmFingerprint: owner.realm_fingerprint,
      policyGeneration: f.snapshot.policyGeneration });
    const writer = engine = new DatabaseWriterOperationEngine({ realm: adopted, runtime, writerPolicy: transport.writerPolicy as never });

    const syntheticBinding = { databaseRef: createDatabaseRef(owner.id), realmName: adopted.name,
      instanceId: '00000000-0000-4000-8000-000000000024', fileIdentity: { device: '1234', inode: '5678' } };
    const proof: CalendarSeriesOwnerAttachmentTransition = { kind: CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION,
      transitionId: calendarSeriesOwnerAttachmentTransitionId(f.ownerRecord, owner, syntheticBinding), predecessor: f.ownerRecord, successor: owner,
      binding: syntheticBinding, status: 'applied', preparedMs: Date.now(), appliedMs: Date.now() };
    let transition: CalendarSeriesOwnerAttachmentTransition | null = null;
    let revokeTransitionAtCommit = false, dispatches = 0, finalChecks = 0;
    const audit: string[] = [];
    runtime.db.exec(`CREATE TABLE ${auditTable}(id TEXT PRIMARY KEY, action TEXT NOT NULL)`);
    removeAudit = registerDatabaseCommandSourceAudit(runtime.db, event => {
      f.db.run(`INSERT INTO ${auditTable} VALUES (?,?)`, [event.id, event.action]);
      audit.push(event.action);
    });
    const signal = new AbortController().signal, scope = trustedSystemServiceDataScope({ scopeKind: 'tenant', tenantId: actor.scopeId.slice(7) });
    const authority: CalendarRequestAuthority = { actor, scope, signal, guard() {}, async confirm() { this.guard(); } };
    const broker = createCalendarSeriesChildEditBroker({ owner, signal, transport, limits: { maxResources: 16, maxParticipants: 100 },
      readOwnerTransition: () => transition,
      assertOwnerCurrent(actual) { expect(actual).toEqual(owner); },
      assertSeriesPolicyCurrent(current, generation) { expect(current).toBe(scope); expect(generation).toBe(f.snapshot.policyGeneration); },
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
            if (revokeTransitionAtCommit) {
              expect(f.db.inTransaction).toBe(true);
              expect(rows(a.attachments)).toEqual([expect.objectContaining({ transition_id: proof.transitionId, id: original.viewId })]);
              expect(rows(e.declarations)).toHaveLength(1);
              expect(rows(c.receipts)).toEqual([expect.objectContaining({ request_id: 'adopted-move' })]);
              expect(selected().childRevision).toBe(2);
              expect(rows(auditTable)).toEqual([expect.objectContaining({ action: 'calendar.series.child.replaced' })]);
              // Live SYSTEM proof disappears after attachment and edit DML,
              // before the real writer transaction can commit either.
              transition = null;
            }
            try { options.finalCommitGuard(); }
            catch (cause) {
              throw new DatabaseError('DATABASE_AUTHORITY_CHANGED', 'Synthetic final authority changed.', { outcome: 'not-committed', cause });
            }
            return undefined;
          });
          return (result.value as { output: { value: unknown } }).output.value;
        } catch (error) {
          if (error instanceof DatabaseError && error.code === 'DATABASE_AUTHORITY_CHANGED' && error.outcome === 'not-committed') {
            throw new CalendarError('CALENDAR_FORBIDDEN', error.outcome);
          }
          if (error instanceof DatabaseError && error.code === 'DATABASE_OUTCOME_UNKNOWN' && error.cause) throw error.cause;
          throw readCalendarRejection(error) ?? error;
        }
      },
    });
    const move = { operation: 'replace', appointmentId: id, expectedChildRevision: 1,
      template: { resourceIds: [newResource], title: 'Synthetic adopted move', participants: [], appointmentType: null, visit: null },
      interval: { kind: 'timed-v1', startAt: newStart, endAt: newEnd, timeZone: 'UTC', bufferBeforeMinutes: 0, bufferAfterMinutes: 0 } } as const;
    const cancel = { operation: 'cancel', appointmentId: id, expectedChildRevision: 2 } as const;
    const initial = () => ({ bytes: f.db.serialize(), seq: runtime!.db.currentSeq });
    const before = initial();

    await expect(broker.editOne(authority, 'adopted-move', move)).rejects.toMatchObject({ code: 'CALENDAR_NOT_READY' });
    expect(dispatches).toBe(0); expect(initial()).toEqual(before);
    transition = proof; revokeTransitionAtCommit = true;
    await expect(broker.editOne(authority, 'adopted-move', move)).rejects.toMatchObject({ code: 'CALENDAR_FORBIDDEN', outcome: 'not-committed' });
    expect(dispatches).toBe(1); expect(finalChecks).toBe(1); expect(audit).toEqual(['calendar.series.child.replaced']);
    expect(initial()).toEqual(before);
    expect(rows(a.attachments)).toEqual([]); expect(rows(e.declarations)).toEqual([]); expect(rows(c.receipts)).toEqual([]); expect(rows(auditTable)).toEqual([]);
    expect(writer.inspectAdmission().receipts.totalKeys).toBe(0);

    revokeTransitionAtCommit = false; transition = proof;
    expect(await broker.reconcile(authority, 'adopted-move', move)).toBeNull();
    const moved = await broker.editOne(authority, 'adopted-move', move);
    expect(moved).toEqual({ operation: 'series.child.replaced', requestId: 'adopted-move', id, revision: 2 });
    expect(selected()).toMatchObject({ appointmentId: id, occurrenceId: original.occurrenceId, nominalKey: original.nominalKey, viewId: original.viewId,
      childRevision: 2, status: 'confirmed', authorityResourceIds: [newResource], booking: { interval: { startAt: newStart, endAt: newEnd } } });
    for (const resource of f.resources) expect(occupied(resource, oldStart).currentConflict).toBe(false);
    expect(occupied(newResource, newStart).currentConflict).toBe(true);
    const attachment = rows(a.attachments);
    expect(attachment).toEqual([expect.objectContaining({ id: original.viewId, purpose: 'editOne', transition_id: proof.transitionId,
      predecessor_realm_fingerprint: predecessor.fingerprint, successor_realm_fingerprint: adopted.fingerprint,
      legacy_authority_digest: f.snapshot.grant.authorityDigest, content_revision: original.viewContentRevision })]);

    const cancelled = await broker.editOne(authority, 'adopted-cancel', cancel);
    expect(cancelled).toEqual({ operation: 'series.child.cancelled', requestId: 'adopted-cancel', id, revision: 3 });
    expect(selected()).toMatchObject({ appointmentId: id, occurrenceId: original.occurrenceId, nominalKey: original.nominalKey, viewId: original.viewId,
      childRevision: 3, status: 'cancelled', authorityResourceIds: [newResource], booking: { interval: { startAt: newStart, endAt: newEnd } } });
    expect(occupied(newResource, newStart).currentConflict).toBe(false);
    expect(rows(a.attachments)).toEqual(attachment);
    expect(rows(c.current)[0]).toMatchObject({ current_view_id: pointer.current_view_id, pointer_revision: pointer.pointer_revision,
      content_revision: Number(pointer.content_revision) + 2, exception_revision: Number(pointer.exception_revision) + 2 });
    expect(immutable()).toEqual(immutableFacts); expect(issuer()).toEqual(originalIssuer); expect(unrelated()).toEqual(otherChildren);
    expect(rows(auditTable).map(row => row.action).sort()).toEqual(['calendar.series.child.cancelled', 'calendar.series.child.replaced']);
    expect(dispatches).toBe(3); expect(finalChecks).toBe(3); expect(writer.inspectAdmission().receipts.totalKeys).toBe(2);

    const accepted = initial();
    expect(await broker.reconcile(authority, 'adopted-move', move)).toEqual(moved);
    expect(await broker.editOne(authority, 'adopted-cancel', cancel)).toEqual(cancelled);
    expect(dispatches).toBe(3); expect(initial()).toEqual(accepted);
    // Current management of the selected (cancelled) child still gates the
    // original receipt. Remove the delegate's grant on its effective resource.
    writer.execute({ type: 'command', name: 'calendar.resource.grant', idempotencyKey: 'adopted-writer-revoke', input: {
      actor: f.actor, requestId: 'adopted-writer-revoke', id: newResource, expectedRevision: 2, userId: actor.userId, grants: [],
    } });
    const revoked = initial();
    await expect(broker.reconcile(authority, 'adopted-move', move)).rejects.toMatchObject({ code: 'CALENDAR_NOT_FOUND' });
    expect(dispatches).toBe(3); expect(initial()).toEqual(revoked);
    expect(f.db.query('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally {
    try { removeAudit?.(); }
    finally {
      try { engine?.close(); }
      finally {
        try { runtime?.close(); }
        finally { try { signer?.close(); } finally { try { fixture?.close(); } finally { sqlite.close(); } } }
      }
    }
  }
}, 60_000);
