/**
 * storage-config.ts
 *
 * Normalizes SQLite persistence config and legacy aliases. This file owns
 * config resolution only; it does not open databases or create directories.
 */

import type { ResolvedSQLiteStorageConfig, SQLiteStorageConfig, SQLiteStorageMode } from './storage-types';
import { MAX_RUNTIME_TIMER_INTERVAL_MS } from '../runtime/timer-limits';

const DEFAULT_DB_PATH = './data/app.db';
const DEFAULT_SNAPSHOT_PATH = './data/app.snapshot.db';

/** Resolve user SQLite config into explicit platform storage settings. */
export function resolveSQLiteStorageConfig(input: SQLiteStorageConfig = {}): ResolvedSQLiteStorageConfig {
  const mode = resolveMode(input);
  const path = resolvePath(input, mode);
  const workingSet = input.walWorkingSetBytes;
  if (workingSet !== undefined && (mode !== 'file' || input.synchronous !== 'FULL'
    || (input.mmapSize !== undefined && input.mmapSize !== 0)
    || !Number.isSafeInteger(workingSet) || workingSet <= 0 || workingSet > 1024 ** 3)) {
    throw new Error('walWorkingSetBytes requires file mode, FULL, no mmap and a positive byte limit up to 1 GiB.');
  }
  if (input.adaptiveCheckpoint !== undefined && typeof input.adaptiveCheckpoint !== 'boolean') {
    throw new TypeError('adaptiveCheckpoint must be boolean.');
  }
  if ((workingSet !== undefined || input.adaptiveCheckpoint)
    && input.walAutocheckpoint !== undefined && input.walAutocheckpoint > 2_147_483_647) {
    throw new Error('walAutocheckpoint must fit a signed SQLite integer.');
  }
  const snapshotPath = mode === 'hot'
    ? input.snapshotPath ?? (path === DEFAULT_DB_PATH ? DEFAULT_SNAPSHOT_PATH : path)
    : null;

  return {
    mode,
    path: mode === 'ephemeral' ? null : path,
    snapshotPath,
    snapshotEnabled: mode === 'hot' ? input.snapshotEnabled ?? true : false,
    snapshotIntervalMs: normalizeTimerInterval(
      input.snapshotIntervalMs ?? 30_000,
      'snapshotIntervalMs',
    ),
    hotMaxBytes: mode === 'hot' && input.hotMaxBytes !== undefined
      ? normalizePositiveInteger(input.hotMaxBytes, 'hotMaxBytes')
      : null,
    emitTelemetry: input.emitTelemetry ?? true,
    ...(input.adaptiveCheckpoint === true && mode === 'file' ? { adaptiveCheckpoint: true } : {}),
    ...(workingSet === undefined ? {} : { walWorkingSetBytes: workingSet }),
    cacheSize: workingSet === undefined ? input.cacheSize ?? -262_144 : -Math.ceil(workingSet / 1024),
    mmapSize: workingSet === undefined ? input.mmapSize ?? 1_073_741_824 : 0,
    walAutocheckpoint: normalizePositiveInteger(input.walAutocheckpoint ?? 1000, 'walAutocheckpoint'),
    pageSize: normalizePositiveInteger(input.pageSize ?? 4096, 'pageSize'),
    synchronous: input.synchronous ?? 'NORMAL',
    tempStore: input.tempStore ?? 'MEMORY',
    busyTimeout: normalizePositiveInteger(input.busyTimeout ?? 5000, 'busyTimeout'),
    statementCacheSize: normalizePositiveInteger(input.statementCacheSize ?? 1000, 'statementCacheSize'),
    bufferPool: input.bufferPool === false
      ? false
      : {
          maxPoolSize: normalizePoolSize(input.bufferPool?.maxPoolSize ?? 100),
          preallocate: input.bufferPool?.preallocate ?? true,
        },
  };
}

/** Validate before opening SQLite so rejected buffer policy owns no handle. */
function normalizePoolSize(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('SQLite bufferPool maxPoolSize must be a non-negative safe integer.');
  }
  return value;
}

function resolveMode(input: SQLiteStorageConfig): SQLiteStorageMode {
  const rawMode = input.mode;
  if (!rawMode) return 'hot';
  if (rawMode === 'memory' || rawMode === ':memory:') return 'ephemeral';
  if (rawMode === 'hot') return 'hot';
  if (rawMode === 'file') return 'file';
  if (rawMode === 'ephemeral') return 'ephemeral';
  return 'file';
}

function resolvePath(input: SQLiteStorageConfig, mode: SQLiteStorageMode): string {
  if (mode === 'ephemeral') return ':memory:';
  if (input.path) return input.path;
  if (input.mode && !['hot', 'file', 'ephemeral', 'memory', ':memory:'].includes(input.mode)) {
    return input.mode;
  }
  return DEFAULT_DB_PATH;
}

function normalizePositiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`SQLite ${label} must be a positive integer.`);
  }
  return value;
}

function normalizeTimerInterval(value: number, label: string): number {
  const normalized = normalizePositiveInteger(value, label);
  if (normalized > MAX_RUNTIME_TIMER_INTERVAL_MS) {
    throw new Error(
      `SQLite ${label} must not exceed ${MAX_RUNTIME_TIMER_INTERVAL_MS}.`,
    );
  }
  return normalized;
}
