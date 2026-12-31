/**
 * Optional maintenance pacing. Samples are advisory and never decide whether
 * a write is durable. No path registry, background timer or active disk probe.
 */
import { statfs } from 'node:fs/promises';

export type StorageLoad = 'normal' | 'busy' | 'critical';

interface PressureSample {
  readonly stallPercent?: number;
  readonly availableBytes?: number;
  readonly totalBytes?: number;
}

type Sample = (directory: string) => Promise<PressureSample>;
const SAMPLE_MS = 5_000;
const MAX_AGE_MS = 3 * SAMPLE_MS;
const MIB = 1024 * 1024;

let psi: Promise<number | undefined> | undefined;
let sampledAt = -Infinity;

/** Linux PSI some.avg10 is the share of wall time with at least one task stalled. */
export function parseIoStall(text: string): number | undefined {
  const match = /^some\s+avg10=(\d+(?:\.\d+)?)\s/m.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  return value <= 100 ? value : undefined;
}

function readStalls(): Promise<number | undefined> | undefined {
  if (process.platform !== 'linux') return undefined;
  const now = performance.now();
  if (!psi || now - sampledAt >= SAMPLE_MS) {
    sampledAt = now;
    psi = Bun.file('/proc/pressure/io').text().then(parseIoStall, () => undefined);
  }
  return psi;
}

async function sampleVolume(directory: string): Promise<PressureSample> {
  // Bun.file().stat() describes a file. Volume capacity requires statfs.
  const [volume, stallPercent] = await Promise.all([
    statfs(directory).catch(() => undefined), readStalls(),
  ]);
  return {
    stallPercent,
    availableBytes: volume && volume.bavail * volume.bsize,
    totalBytes: volume && volume.blocks * volume.bsize,
  };
}

/** Lightweight per-owner feedback, with process-wide coalesced Linux PSI reads. */
export class StoragePressure {
  private measuring: Promise<void> | undefined;
  private nextSample = -Infinity;
  private lastSample = -Infinity;
  private stall = 0;
  private lowSpace = false;
  private latency = 0;
  private lastObservation = -Infinity;
  private baseline = 0;
  private failedAt = -Infinity;
  private level: StorageLoad = 'normal';

  constructor(
    private readonly directory = '.',
    private readonly sample: Sample = sampleVolume,
    private readonly now = () => performance.now(),
  ) {}

  /** Feed local sync latency only. Network duration is unrelated to disk congestion. */
  observe(durationMs: number, failed = false): void {
    const at = this.now();
    if (failed) this.failedAt = at;
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    const fresh = at - this.lastObservation < MAX_AGE_MS;
    this.latency = fresh ? this.latency * 0.75 + durationMs * 0.25 : durationMs;
    // Slow baseline follows the device. Bound it so a persistently saturated
    // disk cannot train the controller to ignore long stalls.
    const bounded = Math.min(20, durationMs);
    this.baseline = fresh ? this.baseline * 0.98 + bounded * 0.02 : bounded;
    this.lastObservation = at;
  }

  /** A backlog may need draining sooner on a nearly full volume. */
  get spaceLimited(): boolean {
    return this.lowSpace && this.now() - this.lastSample < MAX_AGE_MS;
  }

  /** For optional work outside any transaction. Share one bounded wait even
   * when the OS call takes much longer than the maintenance interval. */
  async forMaintenance(): Promise<StorageLoad> {
    this.current();
    await this.measuring;
    return this.current();
  }

  /** Return immediately using observations already in hand. Failures expire. */
  current(): StorageLoad {
    const now = this.now();
    if (now >= this.nextSample && !this.measuring) {
      this.nextSample = now + SAMPLE_MS;
      const refresh = this.refresh();
      this.measuring = new Promise<void>(resolve => {
        const deadline = setTimeout(resolve, 50);
        void refresh.then(() => {
          clearTimeout(deadline);
          this.measuring = undefined;
          resolve();
        });
      });
    }
    const stall = now - this.lastSample < MAX_AGE_MS ? this.stall : 0;
    const latency = now - this.lastObservation < MAX_AGE_MS ? this.latency : 0;
    const busy = Math.max(12, this.baseline * 3);
    // Hysteresis prevents oscillation near a threshold.
    const recover = this.level === 'normal' ? 1 : 0.7;
    if (this.spaceLimited || now - this.failedAt < MAX_AGE_MS ||
        stall >= 25 || latency >= Math.max(75, busy * 3)) {
      this.level = 'critical';
    } else if (stall >= 5 * recover || latency >= busy * recover) {
      this.level = 'busy';
    } else {
      this.level = 'normal';
    }
    return this.level;
  }

  private async refresh(): Promise<void> {
    try {
      const { stallPercent, availableBytes, totalBytes } = await this.sample(this.directory);
      this.stall = stallPercent ?? 0;
      this.lowSpace = totalBytes !== undefined && totalBytes > 0 &&
        availableBytes !== undefined && availableBytes < Math.min(256 * MIB, totalBytes * 0.05);
      this.lastSample = this.now();
    } catch {
      // No OS signal on this host. Local measurements remain useful.
    }
  }
}
