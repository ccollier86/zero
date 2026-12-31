/** Local receipt writes must progress even when every provider slot is busy.
 * Give each dirty scope one bounded prefix per turn. Coalesce wakeups by scope
 * and delay failed scopes without delaying publishing or healthy scopes. */
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import { withoutLoggingAttribution } from '../logging/logging-attribution';
import { drainMessagingNoticeReads } from './notification-read-execution';

export class MessagingNoticeReadWorker {
  private readonly pending = new Map<string, ServiceDataScope>();
  private readonly retries = new Map<string, ServiceDataScope>();
  private timer?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private active: Promise<void> | null = null;
  private closed = false;

  constructor(private readonly deps: Parameters<typeof drainMessagingNoticeReads>[0] & { dispatchFailed(): void }, private readonly check: () => void) {}

  wake(scope: ServiceDataScope): void {
    if (this.closed) return;
    const key = serviceDataScopeKey(scope);
    if (!this.retries.has(key)) this.pending.set(key, scope);
    this.arm();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer); clearTimeout(this.retry);
    this.pending.clear(); this.retries.clear();
    await this.active;
  }

  private arm(): void {
    if (this.closed || this.active || this.timer || !this.pending.size) return;
    this.timer = withoutLoggingAttribution(() => setTimeout(() => {
      this.timer = undefined;
      const [key, scope] = this.pending.entries().next().value!;
      this.pending.delete(key);
      this.active = drainMessagingNoticeReads(this.deps, scope, this.check).then(more => {
        if (more) this.wake(scope);
      }, () => {
        if (this.closed) return;
        this.pending.delete(key);
        this.retries.set(key, scope);
        if (!this.retry) {
          this.retry = setTimeout(() => {
            this.retry = undefined;
            for (const [id, value] of this.retries) this.pending.set(id, value);
            this.retries.clear();
            this.arm();
          }, 1000);
          this.retry.unref?.();
        }
        try { this.deps.dispatchFailed(); } catch { /* Diagnostics cannot change a durable effect. */ }
      }).finally(() => { this.active = null; this.arm(); });
    }, 0));
    this.timer.unref?.();
  }
}
