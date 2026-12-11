/** A single scoped Calendar invalidation stream leaves HTTP/1 connections for the reads and writes it drives.
 * Scope commits carry no query payload. Every dependent query uses its own current-authority read and parser.
 * Participant watches additionally depend on the SYSTEM directory and must keep their own streams. */
import type { CalendarWatchOptions, CalendarWatchUpdate } from '../../calendar/contracts';
import { CalendarReadError } from './calendar-mutation';

interface Subscription {
  refresh(update?: CalendarWatchUpdate, discovery?: unknown): void;
  fail(error: unknown): void;
}

export class CalendarLiveScope {
  private readonly observers = new Set<Subscription>();
  private source?: () => void;
  private connected = false;
  constructor(private readonly boundary: AbortSignal, private readonly connect: (
    publish: (snapshot: unknown, update?: CalendarWatchUpdate) => void, fail: (error: unknown) => void,
  ) => () => void) {}

  get active() { return this.observers.size > 0; }
  watch<T>(read: (signal: AbortSignal) => Promise<T>, listener: (page: T, update?: CalendarWatchUpdate) => void,
    options: CalendarWatchOptions, discovery?: (snapshot: unknown) => T): () => void {
    const owner = new AbortController();
    const signal = AbortSignal.any([this.boundary, owner.signal, ...(options.signal ? [options.signal] : [])]);
    if (signal.aborted) return () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false, pending = false, invalidated = false, reconnected = false;
    const stop = () => {
      if (!this.observers.delete(observer)) return;
      signal.removeEventListener('abort', stop);
      clearTimeout(timer);
      owner.abort();
      if (!this.active) {
        const release = this.source;
        this.connected = false; this.source = undefined;
        release?.();
      }
    };
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      stop();
      try { options.onError?.(error instanceof CalendarReadError ? error : new CalendarReadError(null, null, true)); }
      catch { /* Subscriber failures cannot affect unrelated authorized reads. */ }
    };
    const run = async () => {
      running = true;
      try {
        while (pending && !signal.aborted) {
          pending = false;
          const page = await read(AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
          // A newer commit or reconnect during this read wins. Never publish the now-stale result.
          if (pending || signal.aborted) continue;
          const update = Object.freeze({ invalidated, ...(reconnected ? { reconnected: true } : {}) });
          invalidated = false; reconnected = false;
          listener(page, update);
        }
      } catch (error) { fail(error); }
      finally {
        running = false;
        // Revalidate time-dependent views and authority even when there is no Calendar commit.
        if (!signal.aborted && !discovery) timer = setTimeout(() => observer.refresh(), 5_000);
      }
    };
    const observer: Subscription = {
      fail,
      refresh(update, snapshot) {
        if (signal.aborted) return;
        clearTimeout(timer);
        if (!running && discovery && snapshot !== undefined) {
          try { listener(discovery(snapshot), update); } catch (error) { fail(error); }
          return;
        }
        pending = true;
        invalidated ||= update?.invalidated === true;
        reconnected ||= update?.reconnected === true;
        if (!running) void run();
      },
    };
    this.observers.add(observer);
    signal.addEventListener('abort', stop, { once: true });
    if (!this.source) {
      const source = this.connect((value, update) => {
        this.connected = true;
        for (const item of [...this.observers]) item.refresh(update, value);
      }, error => { for (const item of [...this.observers]) item.fail(error); });
      if (this.active) this.source = source;
      else source();
    } else if (this.connected) observer.refresh();
    return stop;
  }
}
