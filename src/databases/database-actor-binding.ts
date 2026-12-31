/**
 * database-actor-binding.ts
 *
 * Owns actor-local SQLite binding acquisition, physical/logical identity
 * verification, hot durability, and ordered release. Dispatch and IPC remain
 * in database-actor-runtime.ts.
 */

import { constants } from 'bun:sqlite';
import { createPlatformSQLiteService } from '../persistence';
import { createExistingPlatformSQLiteService } from '../persistence/platform-sqlite';
import { DatabaseError } from './database-error';
import { databaseWriterAdmissionFingerprint } from './database-writer-admission';
import { LoggingActorSource } from '../logging/logging-actor-source';
import { DatabaseActorAutomationSession } from './database-actor-automation-session';
import { DatabaseActorAuthorityCommitGuard } from './database-actor-authority-commit-guard';
import {
  acquireDatabaseActorLiveness,
  type DatabaseActorLivenessGuard,
} from './database-actor-liveness';
import {
  prepareDatabaseBindingIdentity,
  readDatabaseBindingIdentity,
  type DatabaseBindingIdentity,
} from './database-binding-identity';
import type {
  DatabaseActorBindPayload,
  DatabaseActorPlacementConfig,
} from './database-actor-protocol';
import { writerOpenFailed } from './database-actor-error-boundary';
import type { DatabaseRef } from './database-file';
import {
  openDatabaseFileIdentityGuard,
  type DatabaseFileIdentityGuard,
  type DatabaseFileIdentityProof,
} from './database-file-identity';
import {
  createDatabaseRealmOperationCatalog,
  type DatabaseRealm,
} from './database-realm';
import { DatabaseReaderRuntime } from './database-reader-runtime';
import { DatabaseRuntime } from './database-runtime';
import { assertDatabaseOpenAdmission, databaseOpenAdmissionFingerprint, databaseOpenAdmissionRequiresExistingFile,
  inspectDatabaseBindingIdentityWithAdmission } from './database-open-admission';
import { DatabaseTenantSyncSnapshotSessionStore } from './database-tenant-sync-snapshot-session';
import { DatabaseWriterOperationEngine } from './database-writer-engine';
import { identityAnchorReactiveTableSchemas } from '../auth/identity-projection-reactive-schema';
import { defineIdentityAnchorSQLiteTables } from '../auth/identity-projection-schema';
import { hasGuardianPresenceRealm } from '../presence/presence-realm';
import { PRESENCE_PROJECTION_SCHEMAS, registerPresenceProjectionTables } from '../presence/presence-schema';
import { presenceProjectionSchemaReady } from '../presence/presence-projection-schema';
import {
  inspectGuardianReferenceSchema,
  type GuardianReferenceSchemaReader,
} from '../schema/guardian-references';

export interface DatabaseActorWriterBinding {
  readonly writerPolicyFingerprint?: string;
  readonly role: 'writer';
  readonly databaseRef: DatabaseRef;
  readonly placement: DatabaseActorPlacementConfig;
  readonly runtime: DatabaseRuntime;
  readonly engine: DatabaseWriterOperationEngine;
  readonly automationSession: DatabaseActorAutomationSession | null;
  readonly loggingSource: LoggingActorSource | null;
  readonly authorityCommitGuard: DatabaseActorAuthorityCommitGuard | null;
  readonly snapshotSessions: DatabaseTenantSyncSnapshotSessionStore;
  readonly openedFileIdentity: DatabaseFileIdentityProof;
  readonly bindingIdentity: DatabaseBindingIdentity;
  readonly openAdmissionFingerprint?: string;
  readonly livenessGuard: DatabaseActorLivenessGuard;
  fileGuard: DatabaseFileIdentityGuard | null;
}

export interface DatabaseActorReaderBinding {
  readonly writerPolicyFingerprint?: string;
  readonly role: 'reader';
  readonly databaseRef: DatabaseRef;
  readonly placement: DatabaseActorPlacementConfig;
  readonly runtime: DatabaseReaderRuntime;
  readonly openedFileIdentity: DatabaseFileIdentityProof;
  readonly bindingIdentity: DatabaseBindingIdentity;
  readonly openAdmissionFingerprint?: string;
  readonly livenessGuard: DatabaseActorLivenessGuard;
  fileGuard: DatabaseFileIdentityGuard;
}

export interface DatabaseActorHotSnapshotCallbacks {
  readonly onStart: () => void;
  readonly onFinish: () => void;
  readonly onDirty: () => void;
  readonly onClean: () => void;
  readonly onFailure: () => void;
}

export type DatabaseActorBinding =
  | DatabaseActorWriterBinding
  | DatabaseActorReaderBinding;

/** Open and verify the sole writer binding for an actor generation. */
export function openWriterBinding(
  payload: DatabaseActorBindPayload,
  realm: DatabaseRealm,
  callbacks: DatabaseActorHotSnapshotCallbacks,
  requireWriterCommitFence = false,
): DatabaseActorWriterBinding {
  if (requireWriterCommitFence && payload.authorityCommitFence === undefined) throw new DatabaseError(
    'DATABASE_AUTHORITY_CHANGED', 'Database writer actor requires a commit authority fence.', { retryable: false, outcome: 'not-started' });
  if (realm.migrationTableStages && payload.openAdmission === undefined) throw new DatabaseError('DATABASE_CONFIG_INVALID',
    'Migration table stages require native readonly source admission.', { outcome: 'not-started' });
  const { ringBufferDepth, ...sqliteOptions } = payload.sqlite;
  let sqlite: ReturnType<typeof createPlatformSQLiteService> | null = null;
  let runtime: DatabaseRuntime | null = null;
  let engine: DatabaseWriterOperationEngine | null = null;
  let automationSession: DatabaseActorAutomationSession | null = null;
  let loggingSource: LoggingActorSource | null = null;
  let authorityCommitGuard: DatabaseActorAuthorityCommitGuard | null = null;
  let snapshotSessions: DatabaseTenantSyncSnapshotSessionStore | null = null;
  let livenessGuard: DatabaseActorLivenessGuard | null = null;
  let fileGuard: DatabaseFileIdentityGuard | null = null;
  let openedFileIdentity: DatabaseFileIdentityProof | null = null;
  try {
    // Prove the parent-prepared SYSTEM revision and fence before touching the
    // target's liveness, writable SQLite initialization, or migrations.
    if (requireWriterCommitFence) authorityCommitGuard = DatabaseActorAuthorityCommitGuard.prepare(payload.authorityCommitFence!);
    livenessGuard = acquireDatabaseActorLiveness(payload.actorLiveness);
    fileGuard = openDatabaseFileIdentityGuard(payload.filePath, {
      access: 'readwrite',
      expected: payload.fileIdentity,
    });
    openedFileIdentity = fileGuard.proof;
    if (payload.openAdmission) {
      // The service opener may recover WAL/change journal policy or load a hot
      // image. Prove the existing source through a readonly handle BEFORE it.
      inspectDatabaseBindingIdentityWithAdmission({ filePath: payload.filePath, fileIdentity: payload.fileIdentity,
        databaseRef: payload.databaseRef, realm, admission: payload.openAdmission, instanceId: payload.instanceId,
        ...(payload.sqlite.busyTimeout === undefined ? {} : { busyTimeoutMs: payload.sqlite.busyTimeout }) });
      fileGuard.assertCurrent();
    }
    const sqliteConfig = {
      mode: payload.placement.mode,
      path: payload.filePath,
      ...(payload.placement.mode === 'hot'
        ? {
            snapshotPath: payload.filePath,
            snapshotEnabled: true,
            hotMaxBytes: payload.placement.maxBytes,
            ...(payload.placement.durability === 'periodic'
              ? { snapshotIntervalMs: payload.placement.snapshotIntervalMs }
              : {}),
          }
        : {}),
      emitTelemetry: false,
      ...sqliteOptions,
    } satisfies Parameters<typeof createPlatformSQLiteService>[0];
    sqlite = payload.placement.mode === 'file' && databaseOpenAdmissionRequiresExistingFile(payload.openAdmission)
      ? createExistingPlatformSQLiteService(sqliteConfig, database => {
          fileGuard!.assertCurrent();
          assertBoundOpenAdmission(database, payload, realm);
          fileGuard!.assertCurrent();
        })
      : createPlatformSQLiteService(sqliteConfig, payload.placement.mode === 'hot'
      && payload.placement.durability === 'periodic'
      ? {
          onPeriodicSnapshotStart: callbacks.onStart,
          onPeriodicSnapshotFinish: callbacks.onFinish,
          onPeriodicDurabilityDirty: callbacks.onDirty,
          onPeriodicDurabilityClean: callbacks.onClean,
          onPeriodicSnapshotFailure: callbacks.onFailure,
          periodicSnapshotTimeoutMs: payload.placement.snapshotTimeoutMs,
        }
      : {});
    // Bun SQLite accepts only a pathname. Retain the no-follow descriptor and
    // compare again immediately after open to close ordinary swap/rename races.
    fileGuard.assertCurrent();
    let bindingIdentity = readDatabaseBindingIdentity(
      sqlite.raw,
      payload.databaseRef,
      realm.name,
    );
    if (bindingIdentity.instanceId !== payload.instanceId) {
      throw new DatabaseError(
        'DATABASE_SCHEMA_MISMATCH',
        'Database writer binding identity does not match.',
        { retryable: false, outcome: 'not-started' },
      );
    }
    if (payload.openAdmission) assertBoundOpenAdmission(sqlite.raw, payload, realm);
    if (payload.placement.mode === 'file' && payload.openAdmission !== undefined) {
      // The next cold generation must read the committed file *before* a
      // writer may recover/open it. Some SQLite VFSs refuse a readonly WAL
      // open without the companions; preserve them after clean shutdown.
      // SQLite still checkpoints normally. Never open immutable or ignore WAL.
      sqlite.raw.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 1);
    }
    if (realm.guardianAnchorRequirements.length > 0) {
      // Framework FK anchors must exist before realm tables are prepared and
      // before any reader generation can observe this database schema.
      defineIdentityAnchorSQLiteTables(sqlite.raw);
    }
    runtime = DatabaseRuntime.open({
      id: payload.databaseRef,
      role: 'named',
      sqlite,
      ownsSQLite: true,
      ...(ringBufferDepth === undefined
        ? {}
        : { reactive: { ringBufferDepth } }),
      migrations: realm.migrations,
      ...(realm.migrationTableStages === undefined ? {} : { migrationTableStages: realm.migrationTableStages }),
      migrate: payload.openAdmission?.schema !== 'current',
      tables: {
        ...identityAnchorReactiveTableSchemas(realm.guardianAnchorRequirements),
        ...realm.tables,
      },
      migrationLog: () => undefined,
    });
    assertActorGuardianReferenceStorage(runtime.sqlite.raw, realm);
    if (hasGuardianPresenceRealm(realm)) {
      if (!presenceProjectionSchemaReady(runtime.db)) throw new DatabaseError('DATABASE_SCHEMA_MISMATCH', 'Guardian presence projection schema is incompatible.');
      registerPresenceProjectionTables(runtime.db);
    }
    bindingIdentity = readDatabaseBindingIdentity(
      runtime.sqlite.raw,
      payload.databaseRef,
      realm.name,
    );
    if (bindingIdentity.instanceId !== payload.instanceId) {
      throw new DatabaseError(
        'DATABASE_SCHEMA_MISMATCH',
        'Database writer binding identity changed during startup.',
        { retryable: false, outcome: 'not-started' },
      );
    }
    if (payload.placement.mode === 'hot') {
      // Migration durability atomically replaces the snapshot path. Verify the
      // newly published image against the immutable logical binding before the
      // admitted source descriptor is released.
      fileGuard = replaceHotFileGuard(
        fileGuard,
        payload,
        realm,
        bindingIdentity,
      );
    } else {
      fileGuard.assertCurrent();
    }
    loggingSource = payload.logging ? new LoggingActorSource(runtime.db, payload.logging) : null;
    engine = new DatabaseWriterOperationEngine({
      runtime, realm, writerPolicy: payload.writerPolicy, reusePinnedHandle: true,
    });
    snapshotSessions = new DatabaseTenantSyncSnapshotSessionStore({
      runtime,
      catalog: createDatabaseRealmOperationCatalog(realm),
    });
    if (payload.placement.mode === 'file'
      || payload.placement.durability === 'periodic') {
      runtime.start();
    }
    automationSession = realm.automations
      ? new DatabaseActorAutomationSession({
          db: runtime.db,
          registry: realm.automations,
          realmName: realm.name,
          realmFingerprint: realm.fingerprint,
          storageMode: payload.placement.mode,
          readOnlyTables: [...Object.keys(
            identityAnchorReactiveTableSchemas(realm.guardianAnchorRequirements),
          ), ...Object.keys(PRESENCE_PROJECTION_SCHEMAS), '_guardian_presence_projection_binding', 'guardian_presence_current'],
        })
      : null;
    // Runtime startup may perform framework-owned maintenance transactions.
    // Install the request revision guard only after startup is complete so no
    // maintenance write can inherit or require ambient request authority.
    if (authorityCommitGuard) authorityCommitGuard.attach(runtime.db);
    else if (payload.authorityCommitFence) authorityCommitGuard = DatabaseActorAuthorityCommitGuard.open(runtime.db, payload.authorityCommitFence);
    return {
      role: 'writer',
      databaseRef: payload.databaseRef,
      placement: payload.placement,
      runtime,
      engine,
      automationSession,
      loggingSource,
      authorityCommitGuard,
      snapshotSessions,
      openedFileIdentity: openedFileIdentity,
      bindingIdentity,
      ...(payload.openAdmission ? { openAdmissionFingerprint: databaseOpenAdmissionFingerprint(payload.openAdmission) } : {}),
      ...(databaseWriterAdmissionFingerprint(realm, payload.writerPolicy) === undefined ? {} : { writerPolicyFingerprint: databaseWriterAdmissionFingerprint(realm, payload.writerPolicy)! }),
      livenessGuard,
      fileGuard,
    };
  } catch (error) {
    const cleanupFailures: unknown[] = [];
    if (loggingSource) attemptClose(() => loggingSource!.close(), cleanupFailures);
    // Remove request authority before framework-owned snapshot cleanup opens
    // its own maintenance transaction. No request revision may leak into or
    // be required by binding teardown.
    if (authorityCommitGuard) {
      attemptClose(() => authorityCommitGuard!.close(), cleanupFailures);
    }
    if (snapshotSessions) {
      attemptClose(() => snapshotSessions!.close(), cleanupFailures);
    }
    if (automationSession) {
      attemptClose(() => automationSession!.close(), cleanupFailures);
    }
    if (engine) attemptClose(() => engine!.close(), cleanupFailures);
    if (runtime) {
      attemptClose(() => runtime!.close(), cleanupFailures);
    } else if (sqlite) {
      // DatabaseRuntime.open owns startup cleanup. Retrying its discard-only
      // boundary is safe after a partial abort; normal close could publish a
      // rejected hot image or checkpoint partially initialized work.
      attemptClose(() => sqlite!.abort(), cleanupFailures);
    }
    if (cleanupFailures.length === 0 && fileGuard) {
      attemptClose(() => fileGuard!.release(), cleanupFailures);
    }
    if (cleanupFailures.length === 0 && livenessGuard) {
      attemptClose(() => livenessGuard!.release(), cleanupFailures);
    }
    if (cleanupFailures.length > 0 || error instanceof AggregateError) {
      throw new DatabaseError(
        'DATABASE_EXECUTOR_FAILED',
        'Database writer actor startup cleanup failed.',
        { retryable: false, outcome: 'unknown' },
      );
    }
    if (error instanceof DatabaseError) throw error;
    throw writerOpenFailed(error);
  }
}

/** Reject an existing actor image whose Guardian metadata and SQLite FKs diverge. */
function assertActorGuardianReferenceStorage(
  database: GuardianReferenceSchemaReader,
  realm: DatabaseRealm,
): void {
  for (const [table, schema] of Object.entries(realm.tables)) {
    const issue = inspectGuardianReferenceSchema(schema, {
      database,
      tableName: table,
    })[0];
    if (!issue) continue;
    throw new DatabaseError(
      'DATABASE_SCHEMA_MISMATCH',
      'Database actor Guardian reference schema does not match its configured realm.',
      {
        retryable: false,
        outcome: 'not-started',
        details: {
          component: 'guardian-identity-projection',
          reason: 'reference-storage-invalid',
          table,
          field: issue.field,
          issue: issue.code,
        },
      },
    );
  }
}

/** Recheck the actual bound handle before any runtime/anchor initialization.
 * This is connection-local query-only configuration, not a schema repair or a
 * cached request authorization. Native commands remain separately fenced.
 */
function assertBoundOpenAdmission(database: import('bun:sqlite').Database, payload: DatabaseActorBindPayload, realm: DatabaseRealm): void {
  const statement = database.prepare('PRAGMA query_only');
  let queryOnly: { query_only: number } | null;
  try { queryOnly = statement.get() as { query_only: number } | null; }
  finally { statement.finalize(); }
  if (!queryOnly || ![0, 1].includes(queryOnly.query_only)) throw new DatabaseError('DATABASE_SCHEMA_MISMATCH', 'Database query policy is unavailable.', { outcome: 'not-started' });
  database.run('PRAGMA query_only=ON');
  try { assertDatabaseOpenAdmission({ database, realm, admission: payload.openAdmission!,
    databaseRef: payload.databaseRef, instanceId: payload.instanceId }); }
  finally { database.run(queryOnly.query_only === 1 ? 'PRAGMA query_only=ON' : 'PRAGMA query_only=OFF'); }
}

/** Open and verify a read-only file/WAL binding. */
export function openReaderBinding(
  payload: DatabaseActorBindPayload,
  realm: DatabaseRealm,
): DatabaseActorReaderBinding {
  let livenessGuard: DatabaseActorLivenessGuard | null = null;
  let fileGuard: DatabaseFileIdentityGuard | null = null;
  let runtime: DatabaseReaderRuntime | null = null;
  try {
    livenessGuard = acquireDatabaseActorLiveness(payload.actorLiveness);
    fileGuard = openDatabaseFileIdentityGuard(payload.filePath, {
      access: 'read',
      expected: payload.fileIdentity,
    });
    if (payload.openAdmission) {
      inspectDatabaseBindingIdentityWithAdmission({ filePath: payload.filePath, fileIdentity: payload.fileIdentity,
        databaseRef: payload.databaseRef, realm, admission: payload.openAdmission, instanceId: payload.instanceId,
        ...(payload.sqlite.busyTimeout === undefined ? {} : { busyTimeoutMs: payload.sqlite.busyTimeout }) });
      fileGuard.assertCurrent();
    }
    runtime = DatabaseReaderRuntime.open({
      filePath: payload.filePath,
      realm,
      databaseRef: payload.databaseRef,
      instanceId: payload.instanceId,
      ...(payload.sqlite.busyTimeout === undefined
        ? {}
        : { busyTimeoutMs: payload.sqlite.busyTimeout }),
    });
    fileGuard.assertCurrent();
    return {
      role: 'reader',
      databaseRef: payload.databaseRef,
      placement: payload.placement,
      runtime,
      openedFileIdentity: fileGuard.proof,
      bindingIdentity: runtime.bindingIdentity,
      ...(payload.openAdmission ? { openAdmissionFingerprint: databaseOpenAdmissionFingerprint(payload.openAdmission) } : {}),
      ...(databaseWriterAdmissionFingerprint(realm, payload.writerPolicy) === undefined ? {} : { writerPolicyFingerprint: databaseWriterAdmissionFingerprint(realm, payload.writerPolicy)! }),
      livenessGuard,
      fileGuard,
    };
  } catch (error) {
    const cleanupFailures: unknown[] = [];
    if (runtime) attemptClose(() => runtime!.close(), cleanupFailures);
    if (cleanupFailures.length === 0 && fileGuard) {
      attemptClose(() => fileGuard!.release(), cleanupFailures);
    }
    if (cleanupFailures.length === 0 && livenessGuard) {
      attemptClose(() => livenessGuard!.release(), cleanupFailures);
    }
    if (cleanupFailures.length > 0) {
      throw new DatabaseError(
        'DATABASE_EXECUTOR_FAILED',
        'Database reader actor startup cleanup failed.',
        { retryable: false, outcome: 'unknown' },
      );
    }
    throw error;
  }
}

/** Establish the first durable image before publishing a hot binding. */
export function establishInitialHotDurability(
  binding: DatabaseActorBinding,
  payload: DatabaseActorBindPayload,
  realm: DatabaseRealm,
): void {
  if (binding.role !== 'writer' || binding.placement.mode !== 'hot') return;
  const result = binding.runtime.sqlite.snapshot?.snapshotSyncDetailed();
  if (result?.status !== 'written') {
    throw new DatabaseError(
      'DATABASE_OPEN_FAILED',
      'Hot database actor could not establish its initial durability boundary.',
      { retryable: true, outcome: 'not-started' },
    );
  }
  binding.fileGuard = replaceHotFileGuard(
    binding.fileGuard,
    payload,
    realm,
    binding.bindingIdentity,
  );
}

/** Release the verified final readiness-image proof immediately before publish. */
export function releaseHotOpenedFileGuard(binding: DatabaseActorBinding): void {
  if (binding.role !== 'writer'
    || binding.placement.mode !== 'hot'
    || !binding.fileGuard) return;
  binding.fileGuard.assertCurrent();
  binding.fileGuard.release();
  binding.fileGuard = null;
}

/** Signal file maintenance or enforce hot durability for one fresh write. */
export function establishHotWriteDurability(
  binding: DatabaseActorBinding,
  replayed: boolean,
): void {
  if (replayed || binding.role !== 'writer') return;
  if (binding.placement.mode === 'file') {
    // SQLite has already committed. A scheduling hint can never change the
    // outcome or retire a healthy writer, even with a custom checkpoint hook.
    try { binding.runtime.sqlite.checkpoint?.noteWrite?.(); } catch { /* best effort */ }
    return;
  }
  try {
    if (binding.placement.durability === 'on-write') {
      const result = binding.runtime.sqlite.snapshot?.snapshotSyncDetailed();
      if (result?.status !== 'written') throw result?.status === 'failed'
        ? result.error
        : new Error('Hot database snapshot did not establish durability.');
    } else {
      if (hotImageBytes(binding.runtime) > binding.placement.maxBytes) {
        throw new RangeError('Hot database exceeds its configured memory bound.');
      }
      if (binding.placement.durability === 'periodic') {
        const snapshot = binding.runtime.sqlite.snapshot;
        if (!snapshot) {
          throw new Error('Periodic hot database is missing its snapshot boundary.');
        }
        const requiresFence = snapshot.requiresPeriodicWriteFence();
        snapshot.recordPeriodicCommit(!requiresFence);
        if (requiresFence) {
          const result = snapshot.snapshotSyncDetailed();
          if (result.status !== 'written') throw result.status === 'failed'
            ? result.error
            : new Error('Periodic hot snapshot did not establish durability.');
        }
      }
    }
  } catch (error) {
    throw new DatabaseError(
      'DATABASE_OUTCOME_UNKNOWN',
      'Hot database commit could not establish its configured durability boundary.',
      {
        cause: error,
        retryable: false,
        outcome: 'unknown',
      },
    );
  }
}

/** Compare exact actor placement proofs. */
export function sameActorPlacement(
  left: DatabaseActorPlacementConfig,
  right: DatabaseActorPlacementConfig,
): boolean {
  return left.mode === right.mode
    && (left.mode === 'file'
      || (right.mode === 'hot'
        && left.durability === right.durability
        && left.maxBytes === right.maxBytes
        && left.snapshotIntervalMs === right.snapshotIntervalMs
        && left.snapshotTimeoutMs === right.snapshotTimeoutMs));
}

/** Close database ownership in strict order and release restart fencing last. */
export function closeActorBinding(binding: DatabaseActorBinding): void {
  const failures: unknown[] = [];
  if (binding.role === 'writer') {
    // Teardown transactions are framework reconciliation, not request data
    // commits. Detach the per-request authority guard first so cleanup cannot
    // inherit stale or absent ambient request state.
    if (binding.authorityCommitGuard) {
      attemptClose(() => binding.authorityCommitGuard!.close(), failures);
    }
    if (binding.loggingSource) attemptClose(() => binding.loggingSource!.close(), failures);
    attemptClose(() => binding.snapshotSessions.close(), failures);
    if (binding.automationSession) {
      attemptClose(() => binding.automationSession!.close(), failures);
    }
    attemptClose(() => binding.engine.close(), failures);
    attemptClose(() => binding.runtime.close(), failures);
  } else {
    attemptClose(() => binding.runtime.close(), failures);
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Database actor binding cleanup failed.');
  }
  if (binding.fileGuard) {
    binding.fileGuard.release();
    if (binding.role === 'writer') binding.fileGuard = null;
  }
  // A replacement coordinator remains fenced until every handle and retained
  // physical proof is settled.
  binding.livenessGuard.release();
}

/** Read the durable sequence published by either binding role. */
export function actorBindingSequence(binding: DatabaseActorBinding): number {
  return binding.role === 'writer'
    ? binding.runtime.db.currentSeq
    : binding.runtime.currentSeq;
}

function openPublishedHotBindingGuard(
  payload: DatabaseActorBindPayload,
  realm: DatabaseRealm,
  expected: DatabaseBindingIdentity,
): DatabaseFileIdentityGuard {
  const guard = openDatabaseFileIdentityGuard(payload.filePath, {
    access: payload.openAdmission ? 'read' : 'readwrite',
  });
  try {
    const published = payload.openAdmission ? inspectDatabaseBindingIdentityWithAdmission({
      filePath: payload.filePath,
      fileIdentity: guard.proof,
      databaseRef: payload.databaseRef,
      realm,
      admission: payload.openAdmission,
      instanceId: payload.instanceId,
      ...(payload.sqlite.busyTimeout === undefined ? {} : { busyTimeoutMs: payload.sqlite.busyTimeout }),
    }) : prepareDatabaseBindingIdentity({
      filePath: payload.filePath,
      fileIdentity: guard.proof,
      databaseRef: payload.databaseRef,
      realmName: realm.name,
      initialize: false,
    });
    guard.assertCurrent();
    if (published.instanceId !== expected.instanceId
      || published.instanceId !== payload.instanceId) {
      throw new DatabaseError(
        'DATABASE_SCHEMA_MISMATCH',
        'Published hot database binding identity does not match.',
        { retryable: false, outcome: 'not-started' },
      );
    }
    return guard;
  } catch (error) {
    guard.release();
    throw error;
  }
}

/**
 * Replace one retained hot-image proof without ever leaving startup unguarded.
 * The old descriptor remains open until the newly published inode and logical
 * binding have both been verified.
 */
function replaceHotFileGuard(
  previous: DatabaseFileIdentityGuard | null,
  payload: DatabaseActorBindPayload,
  realm: DatabaseRealm,
  expected: DatabaseBindingIdentity,
): DatabaseFileIdentityGuard {
  const next = openPublishedHotBindingGuard(payload, realm, expected);
  if (!previous) return next;
  try {
    previous.release();
    return next;
  } catch (error) {
    try {
      next.release();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Database hot-image proof replacement failed.',
      );
    }
    throw error;
  }
}

function hotImageBytes(runtime: DatabaseRuntime): number {
  const pageCount = runtime.sqlite.raw.query('PRAGMA page_count').get() as {
    page_count?: unknown;
  } | null;
  const pageSize = runtime.sqlite.raw.query('PRAGMA page_size').get() as {
    page_size?: unknown;
  } | null;
  if (!Number.isSafeInteger(pageCount?.page_count)
    || !Number.isSafeInteger(pageSize?.page_size)) {
    throw new Error('Hot database did not report a bounded image size.');
  }
  const bytes = (pageCount!.page_count as number) * (pageSize!.page_size as number);
  return Number.isSafeInteger(bytes) ? bytes : Number.MAX_SAFE_INTEGER;
}

function attemptClose(close: () => void, failures: unknown[]): void {
  try {
    close();
  } catch (error) {
    failures.push(error);
  }
}
