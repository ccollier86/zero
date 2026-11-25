/** Explicit private offline driver for 022→023. Normal Calendar startup and
 * application requests never call it. The successor actor receives the exact
 * retained file binding from the journal, not a fresh path-derived identity. */
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { DatabaseActorAuthorityContext } from '../databases/database-actor-authority-context';
import type { AuthorityCommitCoordinator } from '../databases/authority-commit-coordinator';
import { assertDatabaseFileAuthorityCommitAdmission } from '../databases/database-authority-commit-guard';
import { readDatabaseBindingIdentity } from '../databases/database-binding-identity';
import { createDatabaseCommitAuthority } from '../databases/database-commit-authority';
import { assertDatabaseCoordinatorExistingFilePreparationOwner, DatabaseCoordinator } from '../databases/database-coordinator';
import { DatabaseError } from '../databases/database-error';
import { canonicalDatabaseRootIdentity, createDatabaseRef, resolveDatabaseFile } from '../databases/database-file';
import { openDatabaseFileIdentityGuard, sameDatabaseFileIdentity, type DatabaseFileIdentityGuard } from '../databases/database-file-identity';
import { assertDatabaseOpenAdmission, type DatabaseOpenAdmission } from '../databases/database-open-admission';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { assertDatabaseRealmMigrationSource } from '../databases/database-realm-migration-tables';
import type { ReactiveDB } from '../sync/reactive-db';
import { withReactiveDBCommitAdmission } from '../sync/reactive-db-commit-admission';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarSeriesChildrenRealm as predecessor } from './series-children-realm';
import { calendarSeriesChildEditRealm as successor } from './series-child-edit-realm';
import { createCalendarSeriesNativeTransport } from './series-native-transport';
import type { CalendarSeriesOwnerContinuityBinding } from './series-owner-continuity';
import { advanceCalendarSeriesOwnerTransition, type CalendarSeriesOwnerTransitionInspection, type CalendarSeriesOwnerTransitionResult } from './series-owner-transition';
import { resolveCalendarSeriesPersistenceConfig } from './series-persistence-config';
import { calendarHash, calendarScope } from './validation';

export interface OfflineCalendarSeriesOwnerTransitionOptions {
  readonly system: ReactiveDB;
  readonly rootDirectory: string;
  readonly projectRoot: string;
  readonly scopeId: string;
  readonly authority: { readonly coordinator: AuthorityCommitCoordinator; readonly actorContext: DatabaseActorAuthorityContext };
  readonly signal?: AbortSignal;
}

function rowAdmission(owner: CalendarOwnerRecord, schema: DatabaseOpenAdmission['schema']): DatabaseOpenAdmission {
  return Object.freeze({ schema, row: Object.freeze({ table: '_calendar_owner', id: 'application',
    equals: Object.freeze({ owner_id: owner.owner_id, scope_id: owner.scope_id }) }) });
}

/** Index/one-row probes only. Prior runs are drained or reconciled under the
 * predecessor; upgrade never aborts them or drops their evidence. */
export function assertCalendarSeriesOwnerTransitionDrained(database: Database): void {
  const one = (sql: string) => {
    const statement = database.prepare(sql);
    try { return statement.get() !== null; } finally { statement.finalize(); }
  };
  if (!one(`SELECT 1 FROM main.${n.state} WHERE id='application' AND version=21`)
    || !one(`SELECT 1 FROM main.${c.state} WHERE id='application' AND version=22`)) throw new CalendarError('CALENDAR_STATE_INVALID');
  const counters = database.query<{ total: number }, []>(
    `SELECT count(*) AS total FROM main.${c.capacity} WHERE id IN ('${c.heads}','${c.resources}','${c.directory}')`).get();
  if (counters?.total !== 3) throw new CalendarError('CALENDAR_STATE_INVALID');
  if (one(`SELECT 1 FROM main.${n.runState} INDEXED BY calendar_series_run_due WHERE state IN ('preparing','blocked','sealed') LIMIT 1`)
    || one("SELECT 1 FROM main._calendar_series_preparations INDEXED BY calendar_series_preparation_due WHERE state IN ('preparing','blocked') LIMIT 1")
    || one(`SELECT 1 FROM main.${n.claims} LIMIT 1`)
    || one(`SELECT 1 FROM main.${c.claims} LIMIT 1`)
    || one(`SELECT 1 FROM main.${c.capacity} WHERE pending_count>0 OR retiring_count>0 LIMIT 1`)) throw new CalendarError('CALENDAR_NOT_READY');
}

function inspect(path: string, file: DatabaseFileIdentityGuard, owner: CalendarOwnerRecord, expected?: CalendarSeriesOwnerContinuityBinding): CalendarSeriesOwnerTransitionInspection {
  const databaseRef = createDatabaseRef(owner.id);
  if (expected && (expected.databaseRef !== databaseRef || expected.realmName !== predecessor.name
    || !sameDatabaseFileIdentity(expected.fileIdentity, file.proof))) throw new CalendarError('CALENDAR_STATE_INVALID');
  file.assertCurrent();
  let database: Database | undefined;
  try {
    database = new Database(path, { readonly: true, strict: true });
    database.run('PRAGMA query_only=ON');
    file.assertCurrent();
    const handle = database;
    const proof = handle.transaction(() => {
      const identity = readDatabaseBindingIdentity(handle, databaseRef, predecessor.name);
      if (expected && identity.instanceId !== expected.instanceId) throw new CalendarError('CALENDAR_STATE_INVALID');
      const attest = (realm: typeof predecessor | typeof successor) => assertDatabaseOpenAdmission({
        database: handle, realm, admission: rowAdmission(owner, 'current'), databaseRef, instanceId: identity.instanceId,
      });
      let profile: CalendarSeriesOwnerTransitionInspection['profile'];
      try { attest(successor); profile = 'successor'; }
      catch (error) {
        // No fallback for failures to open, settle or verify the known file.
        if (!(error instanceof DatabaseError) || error.code !== 'DATABASE_SCHEMA_MISMATCH') throw error;
        if (!expected) attest(predecessor);
        else {
          // A failed 023 attempt may have retained a legitimate 023 failure
          // event while the applied prefix stays 022. Only an already-pinned
          // transition may use the exact successor's prepare registry.
          assertDatabaseOpenAdmission({ database: handle, realm: successor, admission: rowAdmission(owner, 'prepare'), databaseRef, instanceId: identity.instanceId });
          if (assertDatabaseRealmMigrationSource(handle, successor.migrationTableStages!, successor.migrations) !== predecessor.migrations.length) throw error;
        }
        profile = 'predecessor';
      }
      assertCalendarSeriesOwnerTransitionDrained(handle);
      return Object.freeze({ profile, binding: Object.freeze({ ...identity, fileIdentity: file.proof }) });
    }).deferred();
    file.assertCurrent();
    return proof;
  } finally { database?.close(true); }
}

/** The setup caller must stop Calendar and its native integration providers
 * first. Root/liveness excludes predecessor owners or bound actors, while the
 * SYSTEM fence is only held over the short journal turns. No business command
 * or application/Storage migration runs here. */
export async function runOfflineCalendarSeriesOwnerTransition(options: OfflineCalendarSeriesOwnerTransitionOptions): Promise<CalendarSeriesOwnerTransitionResult> {
  if (!(options.authority.actorContext instanceof DatabaseActorAuthorityContext)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  options.authority.actorContext.assertSystemHandle(options.system);
  assertDatabaseFileAuthorityCommitAdmission(options.system, options.authority.coordinator);
  const signal = options.signal, scope = calendarScope(options.scopeId), id = 'calendar:' + calendarHash(scope);
  signal?.throwIfAborted();
  const rootDirectory = canonicalDatabaseRootIdentity(options.rootDirectory), rootHash = calendarHash(rootDirectory);
  const targetPath = resolveDatabaseFile(rootDirectory, id).path;
  const persistence = resolveCalendarSeriesPersistenceConfig(options.projectRoot, undefined, 'single-child-edits-v1');
  if (!persistence.defaultActorEntrypoint || !existsSync(persistence.defaultActorEntrypoint)) throw new CalendarError('CALENDAR_NOT_READY');
  const transport = createCalendarSeriesNativeTransport({ rootHash, realmFingerprint: successor.fingerprint,
    policyGeneration: calendarHash('zero.calendar.series.owner-transition.v1') });
  let admitted: CalendarOwnerRecord | undefined;
  let existing: DatabaseFileIdentityGuard | undefined;
  let coordinator: DatabaseCoordinator | undefined, failed = false;
  let primaryError: unknown;
  try {
    // Keep the exact descriptor through both awaited SYSTEM turns. A missing
    // source is never a reason to provision a root or replacement DB.
    const file = existing = openDatabaseFileIdentityGuard(targetPath, { access: 'read' });
    const owner = coordinator = new DatabaseCoordinator({
      rootDirectory, realm: successor, createExecutor: persistence.createExecutor, readers: false,
      placement: { default: 'file', hot: null }, maxDatabases: 1, sweepIntervalMs: false, sqlite: { synchronous: 'FULL' },
      requireCommitAuthority: true, authorityCommitCoordinator: options.authority.coordinator, actorAuthorityContext: options.authority.actorContext,
      writerPolicy: cloneDatabaseSerializableValue(transport.writerPolicy),
      openAdmission(databaseId) {
        if (databaseId !== id || !admitted) throw new CalendarError('CALENDAR_NOT_READY');
        return rowAdmission(admitted, 'prepare');
      },
    });
    owner.start();
    const assertOfflineRootCurrent = () => {
      signal?.throwIfAborted();
      assertDatabaseFileAuthorityCommitAdmission(options.system, options.authority.coordinator);
      if (calendarHash(canonicalDatabaseRootIdentity(options.rootDirectory)) !== rootHash) throw new CalendarError('CALENDAR_STATE_INVALID');
      assertDatabaseCoordinatorExistingFilePreparationOwner(owner, { rootDirectory, realmFingerprint: successor.fingerprint });
    };
    return await advanceCalendarSeriesOwnerTransition(options.system, scope, rootHash, {
      assertOfflineRootCurrent,
      assertFilePinCurrent(pin) {
        file.assertCurrent();
        if (!sameDatabaseFileIdentity(file.proof, pin.fileIdentity)) throw new CalendarError('CALENDAR_STATE_INVALID');
      },
      inspect: (record, pin) => inspect(targetPath, file, record, pin),
      async prepareSuccessor(journal) {
        assertOfflineRootCurrent();
        admitted = journal.predecessor;
        const permit = createDatabaseCommitAuthority(options.authority.coordinator, id, () => { assertOfflineRootCurrent(); return undefined; });
        const lease = await owner.acquireExisting(id, { commitAuthority: permit, existingFilePin: journal.binding });
        if (!lease) throw new CalendarError('CALENDAR_STATE_INVALID');
        lease.release();
        if (!await owner.evict(id)) throw new CalendarError('CALENDAR_NOT_READY');
        assertOfflineRootCurrent();
      },
      systemTurn: operation => withReactiveDBCommitAdmission(options.system, operation, signal ? { signal } : {}),
    });
  } catch (error) {
    failed = true; primaryError = error; throw error;
  } finally {
    try {
      try { await coordinator?.close(); }
      finally { existing?.release(); }
    }
    catch (cleanup) {
      throw new AggregateError(failed ? [primaryError, cleanup] : [cleanup], 'Calendar owner transition cleanup was not confirmed.');
    } finally { transport.close(); }
  }
}
