/** Scheduling policy for optional SQLite PASSIVE work. Durability belongs to SQLite. */
import type { Database } from 'bun:sqlite';
import { dirname } from 'node:path';
import type { CheckpointResult } from './checkpoint-manager';
import { StoragePressure, type StorageLoad } from './storage-pressure';

export interface WalFeedback {
  readonly pendingPages: number;
  readonly pressure: StorageLoad;
  readonly spaceLimited: boolean;
  readonly ageMs: number;
  readonly threshold: number;
  readonly maxAgeMs: number;
}

/** Busy disks get larger batches. Never keep deferring a backlog to wait for idle. */
export function shouldCheckpoint(state: WalFeedback): boolean {
  if (state.pendingPages <= 0) return false;
  if (state.spaceLimited || state.ageMs >= state.maxAgeMs) return true;
  const fraction = state.pressure === 'normal' ? 0.25 : state.pressure === 'busy' ? 0.5 : 0.75;
  return state.pendingPages >= Math.ceil(state.threshold * fraction);
}

/**
 * One unreferenced wakeup per active handle. Use the already admitted writer
 * only. A separate process opening the pathname could race replacement.
 * Native SQLite autocheckpoint remains a backstop even when timers are delayed.
 */
export class WalMaintenance {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private dirtySince: number | null = null;
  private retryMs = 0;
  private readonly pressure: StoragePressure;
  private canInspect: boolean | undefined;
  private lastPending = 0;
  private lastLoad: StorageLoad = 'normal';
  private attempts = 0;

  constructor(
    private readonly db: Database,
    directoryFile: string,
    private readonly threshold: number,
    private readonly maxAgeMs: number,
    private readonly run: () => CheckpointResult,
  ) {
    this.pressure = new StoragePressure(dirname(directoryFile));
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    try {
      const row = this.db.query('SELECT sqlite_version() AS version').get() as { version: string };
      // Earlier SQLite silently treats an unknown checkpoint mode as PASSIVE.
      this.canInspect = Bun.semver.satisfies(row.version, '>=3.51.0');
    } catch {
      this.canInspect = false;
    }
    if (this.canInspect) this.noteWrite();
    else this.schedule(this.maxAgeMs);
  }

  stop(): void {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dirtySince = null;
    this.retryMs = 0;
  }

  /** Coalesce commit hints. No SQL or filesystem operations in commit callbacks. */
  noteWrite(): void {
    if (!this.active || !this.canInspect || this.dirtySince !== null) return;
    this.dirtySince = performance.now();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.schedule(Math.min(1_000, this.maxAgeMs));
  }

  diagnostics() {
    return { pendingPages: this.lastPending, pressure: this.lastLoad, attempts: this.attempts };
  }

  private schedule(delay: number): void {
    if (!this.active || this.timer) return;
    // Spread simultaneous actor startup and maintenance across the volume.
    const jitter = this.canInspect && delay >= 500 ? Math.random() * Math.min(500, delay / 5) : 0;
    const pending = setTimeout(() => {
      // A stale callback must not touch a closed or restarted connection.
      const run = () => {
        if (this.timer !== pending) return;
        this.timer = null;
        this.tick();
      };
      if (this.dirtySince === null) run();
      else void this.pressure.forMaintenance().then(run, run);
    }, Math.max(1, Math.floor(delay - jitter)));
    this.timer = pending;
    pending.unref?.();
  }

  private tick(): void {
    if (!this.active) return;
    try {
      if (this.db.inTransaction) {
        this.schedule(Math.min(this.maxAgeMs, 1_000));
        return;
      }
      if (this.canInspect) {
        const counters = this.db.query('PRAGMA wal_checkpoint(NOOP)').get() as CheckpointResult;
        if (counters.busy || counters.log < 0) return this.backoff();
        this.lastPending = Math.max(0, counters.log - counters.checkpointed);
        if (this.lastPending === 0) return this.settled();
        this.lastLoad = this.pressure.current();
        const ageMs = this.dirtySince === null ? this.maxAgeMs : performance.now() - this.dirtySince;
        if (!shouldCheckpoint({
          pendingPages: this.lastPending, pressure: this.lastLoad, spaceLimited: this.pressure.spaceLimited,
          ageMs, threshold: this.threshold, maxAgeMs: this.maxAgeMs,
        })) {
          this.schedule(Math.min(this.maxAgeMs - ageMs, this.lastLoad === 'normal' ? 4_000 : 8_000));
          return;
        }
      }
      const started = performance.now();
      this.attempts++;
      const result = this.run();
      this.pressure.observe(performance.now() - started);
      this.lastPending = Math.max(0, result.log - result.checkpointed);
      if (result.busy || result.log < 0 || this.lastPending > 0) return this.backoff();
      this.settled();
    } catch {
      // Never turn optional maintenance into a failed acknowledged commit.
      this.pressure.observe(0, true);
      this.backoff();
    }
  }

  private backoff(): void {
    if (!this.canInspect) return this.schedule(this.maxAgeMs);
    this.retryMs = Math.min(this.maxAgeMs, this.retryMs ? this.retryMs * 2 : 2_000);
    this.schedule(this.retryMs);
  }

  private settled(): void {
    this.dirtySince = null;
    this.retryMs = 0;
    // Raw SQL, startup, and maintenance writes can bypass the commit hints.
    this.schedule(this.maxAgeMs);
  }
}
