/** Physical-file admission and mutable entry construction for the coordinator. */

import { prepareDatabaseBindingIdentity } from './database-binding-identity';
import type { DatabaseCoordinatorEntry } from './database-coordinator-entry';
import { resolveCoordinatorEntryPlacement } from './database-coordinator-placement';
import { DatabaseError } from './database-error';
import {
  createDatabaseRef,
  prepareExistingDatabaseFile,
  prepareDatabaseFileWithCreationAdmission,
  resolveDatabaseFile,
  type DatabaseId,
  type DatabaseRef,
} from './database-file';
import type { DatabaseObservability } from './database-observability';
import {
  assertDatabaseExistingFilePinAdmission,
  inspectDatabaseBindingIdentityWithAdmission,
  normalizeDatabaseExistingFilePin,
  resolveDatabaseOpenAdmission,
  type DatabaseExistingFilePin,
  type DatabaseOpenAdmissionResolver,
} from './database-open-admission';
import type { DatabasePlacementPolicy } from './database-placement';
import type { DatabaseRealm } from './database-realm';
import { DatabaseWriterLane } from './database-writer-lane';

interface DatabaseCoordinatorEntryFactoryOptions {
  readonly rootDirectory: () => string;
  readonly realmName: string;
  readonly realm: DatabaseRealm;
  readonly openAdmission?: DatabaseOpenAdmissionResolver;
  readonly placementPolicy: DatabasePlacementPolicy;
  readonly maxDatabaseFiles: number;
  readonly maxQueuedPerDatabase: number;
  readonly maxQueuedTotal: number;
  readonly now: () => number;
  readonly observability: DatabaseObservability | null;
  readonly assertOwnedRootCurrent: () => void;
  readonly queuedOperations: () => number;
  readonly incrementQueuedOperations: () => void;
  readonly decrementQueuedOperations: () => void;
  readonly openEntry: (entry: DatabaseCoordinatorEntry) => Promise<void>;
  readonly emit: (event: Parameters<DatabaseObservability['emit']>[0]) => void;
}

export class DatabaseCoordinatorEntryFactory {
  readonly #options: DatabaseCoordinatorEntryFactoryOptions;
  #managedDatabaseFiles = 0;

  constructor(options: DatabaseCoordinatorEntryFactoryOptions) {
    this.#options = options;
  }

  get managedDatabaseFiles(): number {
    return this.#managedDatabaseFiles;
  }

  setManagedDatabaseFiles(count: number): void {
    this.#managedDatabaseFiles = count;
  }

  create(id: DatabaseId, slot: number): DatabaseCoordinatorEntry {
    return this.#create(id, slot, true)!;
  }

  /** Build an entry only when its managed main file already exists. */
  createExisting(id: DatabaseId, slot: number, pin?: DatabaseExistingFilePin): DatabaseCoordinatorEntry | null {
    return this.#create(id, slot, false, pin);
  }

  /**
   * Securely probe the managed main-file boundary without reserving an actor
   * slot. A later createExisting() call must still revalidate the file after
   * admission because another process can change filesystem state meanwhile.
   */
  existingFileIsPresent(id: DatabaseId): boolean {
    try {
      this.#options.assertOwnedRootCurrent();
      const prepared = prepareExistingDatabaseFile(
        this.#options.rootDirectory(),
        id,
      );
      this.#options.assertOwnedRootCurrent();
      return prepared !== null;
    } catch (error) {
      if (error instanceof DatabaseError) throw error;
      throw new DatabaseError(
        'DATABASE_OPEN_FAILED',
        'Database file could not be inspected.',
      );
    }
  }

  #create(
    id: DatabaseId,
    slot: number,
    createIfMissing: boolean,
    inputPin?: DatabaseExistingFilePin,
  ): DatabaseCoordinatorEntry | null {
    const databaseRef = createDatabaseRef(id);
    // Resolve before allocating any main file. A current/required-row target
    // must never become a newly provisioned replacement through acquire().
    const openAdmission = resolveDatabaseOpenAdmission(this.#options.openAdmission, id, this.#options.realm);
    const allowCreation = createIfMissing && (openAdmission === undefined
      || openAdmission.schema === 'prepare'
        && (openAdmission.row === undefined || openAdmission.row.allowMissing === true));
    const placement = resolveCoordinatorEntryPlacement(
      this.#options.placementPolicy,
      databaseRef,
    );
    const existingFilePin = inputPin === undefined ? undefined : normalizeDatabaseExistingFilePin(inputPin, databaseRef, this.#options.realm.name);
    let prepared;
    try {
      this.#options.assertOwnedRootCurrent();
      if (existingFilePin) {
        // Do not run the ordinary existing-file preparation path: it can
        // harden files/root permissions. Start with the expected inode and a
        // query-only instance/realm/row proof on the already-owned root.
        assertDatabaseExistingFilePinAdmission(openAdmission, placement.mode);
        const location = resolveDatabaseFile(this.#options.rootDirectory(), id);
        const bindingIdentity = inspectDatabaseBindingIdentityWithAdmission({
          filePath: location.path, fileIdentity: existingFilePin.fileIdentity, databaseRef,
          realm: this.#options.realm, admission: openAdmission, instanceId: existingFilePin.instanceId,
        });
        prepared = Object.freeze({ ...location, identity: existingFilePin.fileIdentity, bindingIdentity });
      } else {
        prepared = allowCreation
          ? prepareDatabaseFileWithCreationAdmission(
              this.#options.rootDirectory(),
              id,
              () => this.#assertFileAdmission(databaseRef, placement.mode),
              () => { this.#managedDatabaseFiles += 1; },
            )
          : prepareExistingDatabaseFile(this.#options.rootDirectory(), id);
        if (!prepared) {
          if (!createIfMissing) return null;
          throw new DatabaseError('DATABASE_NOT_READY', 'Database admission requires an existing target.', {
            retryable: false, outcome: 'not-started', details: { component: 'open-admission', reason: 'missing' },
          });
        }
        this.#options.assertOwnedRootCurrent();
        const bindingIdentity = openAdmission && !prepared.created
          ? inspectDatabaseBindingIdentityWithAdmission({
            filePath: prepared.path,
            fileIdentity: prepared.identity,
            databaseRef,
            realm: this.#options.realm,
            admission: openAdmission,
          })
          : prepareDatabaseBindingIdentity({
            filePath: prepared.path,
            fileIdentity: prepared.identity,
            databaseRef,
            realmName: this.#options.realmName,
            initialize: prepared.created,
          });
        prepared = Object.freeze({ ...prepared, bindingIdentity });
      }
      this.#options.assertOwnedRootCurrent();
    } catch (error) {
      if (error instanceof DatabaseError) throw error;
      throw new DatabaseError(
        'DATABASE_OPEN_FAILED',
        'Database file could not be prepared.',
      );
    }

    const entry = {
      id,
      databaseRef,
      filePath: prepared.path,
      fileIdentity: prepared.identity,
      bindingIdentity: prepared.bindingIdentity,
      ...(openAdmission === undefined ? {} : { openAdmission }),
      ...(existingFilePin === undefined ? {} : { existingFilePin }),
      placement,
      slot,
      lane: null as unknown as DatabaseWriterLane,
      readerLane: null as unknown as DatabaseWriterLane,
      state: 'opening' as const,
      writer: null,
      reader: null,
      opening: Promise.resolve(),
      recovery: null,
      settlement: null,
      closeTask: null,
      failure: null,
      closeFailure: null,
      restartRetryCount: 0,
      restartAbortController: null,
      leases: 0,
      activeOperations: 0,
      recoveryWaiters: 0,
      lastUsedAt: this.#options.now(),
      syncIdentity: null,
      tenantSyncBindingSlots: 0,
      syncBindings: new Set(),
    } satisfies DatabaseCoordinatorEntry;
    const laneOptions = {
      databaseRef,
      placement: placement.mode,
      maxQueued: this.#options.maxQueuedPerDatabase,
      now: this.#options.now,
      onQueued: () => {
        if (this.#options.queuedOperations()
          >= this.#options.maxQueuedTotal || (entry.lane?.queuedDepth ?? 0) + (entry.readerLane?.queuedDepth ?? 0) >= this.#options.maxQueuedPerDatabase) return false;
        this.#options.incrementQueuedOperations();
        return true;
      },
      onDequeued: this.#options.decrementQueuedOperations,
      observability: this.#options.observability,
    };
    entry.lane = new DatabaseWriterLane(laneOptions);
    entry.readerLane = new DatabaseWriterLane({ ...laneOptions, role: 'reader' });
    entry.opening = this.#options.openEntry(entry);
    // Concurrent acquirers may all cancel before observing shared startup.
    void entry.opening.catch(() => undefined);
    return entry;
  }

  #assertFileAdmission(
    databaseRef: DatabaseRef,
    placement: DatabaseCoordinatorEntry['placement']['mode'],
  ): void {
    if (this.#managedDatabaseFiles < this.#options.maxDatabaseFiles) return;
    this.#options.emit({
      type: 'capacity-exhausted',
      databaseRef,
      placement,
      capacityType: 'files',
      capacityLimit: this.#options.maxDatabaseFiles,
    });
    throw new DatabaseError(
      'DATABASE_CAPACITY_EXHAUSTED',
      'Database file capacity is exhausted.',
      {
        retryable: false,
        outcome: 'not-started',
        details: {
          capacityType: 'files',
          capacityLimit: this.#options.maxDatabaseFiles,
        },
      },
    );
  }
}
