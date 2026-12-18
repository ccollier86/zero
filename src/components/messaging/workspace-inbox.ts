/** Keep adjacent live projections while scrolling. Only opaque cursors survive a window change. */
import type { ConversationRecord, MessagingPage } from '../../messaging/contracts';
import { MessagingLiveError } from '../../messaging/live-error';
import type { MessagingWorkspaceState, WorkspaceSource } from './workspace-state';

interface Batch {
  index: number;
  after?: string;
  value?: MessagingPage<ConversationRecord>;
  failed?: boolean;
  stop?: () => void;
}

type Projection = Pick<MessagingWorkspaceState, 'conversations' | 'conversationPage' | 'conversationsCursor' | 'loadingConversations' | 'listError' | 'showArchived' | 'inboxFilter'>;

export class WorkspaceInbox {
  private batches: Batch[] = [];
  private cursors: Array<string | undefined> = [undefined];
  private archived = false;
  private filter?: MessagingWorkspaceState['inboxFilter'];
  private suspended = false;
  private resumeIndex = 0;
  private resumePair = false;
  constructor(private readonly source: WorkspaceSource, private readonly signal: AbortSignal,
    private readonly current: () => boolean, private readonly publish: (value: Projection) => void,
    private readonly denied: () => void) {}

  close() {
    for (const batch of this.batches.splice(0)) batch.stop?.();
    this.cursors = [undefined];
  }

  /** Discard hidden projections. Keep only opaque navigation cursors for a fresh read on return. */
  setVisible(visible: boolean) {
    if (visible === !this.suspended) return;
    this.suspended = !visible;
    if (visible) {
      this.open(this.resumeIndex);
    } else {
      this.resumeIndex = this.batches[0]?.index ?? 0;
      this.resumePair = this.batches.length === 2;
      this.cursors.length = this.resumeIndex + 1;
      for (const batch of this.batches.splice(0)) batch.stop?.();
      this.update();
    }
  }

  reset(archived: boolean, filter?: MessagingWorkspaceState['inboxFilter']) {
    this.close();
    this.archived = archived;
    this.filter = archived ? undefined : filter;
    this.resumeIndex = 0;
    this.resumePair = false;
    if (this.suspended) this.update();
    else this.open(0);
  }

  /** Single-page navigation is retained for consumers of the headless controller. */
  move(direction: 'older' | 'newer', scroll = false) {
    if (!this.current() || !this.batches.length || this.batches.some(b => !b.value || b.failed)) return;
    const forward = direction === 'older';
    const edge = forward ? this.batches.at(-1)! : this.batches[0]!;
    const index = edge.index + (forward ? 1 : -1);
    if (index < 0) return;
    if (forward) {
      const cursor = edge.value!.nextCursor;
      if (!cursor || this.cursors.includes(cursor)) return;
      this.cursors[index] = cursor;
    } else this.cursors.length = index + (scroll ? 2 : 1);
    // Retain the overlapping batch and its existing live stream, including on Back.
    while (this.batches.length > (scroll ? 1 : 0)) {
      const old = forward ? this.batches.shift()! : this.batches.pop()!;
      old.stop?.();
    }
    this.open(index);
  }

  private open(index: number) {
    const batch: Batch = { index, after: this.cursors[index] };
    if (this.batches.length && index < this.batches[0]!.index) this.batches.unshift(batch);
    else this.batches.push(batch);
    this.update();
    const active = () => this.current() && this.batches.includes(batch);
    const failed = (error: unknown) => {
      if (!active()) return;
      if (error instanceof MessagingLiveError && !error.retryable) {
        this.close();
        this.denied();
        return;
      }
      batch.failed = true;
      this.update();
    };
    try {
      batch.stop = this.source.watchConversations(value => {
        if (!active()) return;
        batch.value = value;
        batch.failed = false;
        // A move, archive or changing byte budget can move the seam. Never concatenate
        // the old suffix with a new cursor, or accept a late callback from the old watch.
        const next = this.batches[1];
        if (batch === this.batches[0] && (this.resumePair || next && next.after !== value.nextCursor)) {
          this.resumePair = false;
          if (next) { this.batches.pop(); next.stop?.(); }
          this.cursors.length = index + 1;
          if (value.nextCursor && !this.cursors.includes(value.nextCursor)) {
            this.cursors.push(value.nextCursor);
            this.open(index + 1);
            return;
          }
        }
        this.update();
      }, { signal: this.signal, query: { after: batch.after, archived: this.archived, limit: 25,
        ...(this.filter && { filter: this.filter }) }, onError: failed });
      if (!active()) batch.stop();
    } catch (error) { failed(error); }
  }

  private update() {
    const rows = new Map<string, ConversationRecord>();
    for (const batch of this.batches) {
      for (const row of batch.value?.items ?? []) if (!rows.has(row.id)) rows.set(row.id, row);
    }
    const cursor = this.batches.at(-1)?.value?.nextCursor;
    const failed = this.batches.some(b => b.failed);
    this.publish({ conversations: [...rows.values()], conversationPage: this.batches[0]?.index ?? this.resumeIndex, inboxFilter: this.filter,
      conversationsCursor: cursor && !this.cursors.includes(cursor) ? cursor : null, showArchived: this.archived,
      loadingConversations: this.suspended || !failed && this.batches.some(b => !b.value),
      listError: failed ? 'Conversation updates are unavailable. Reconnecting…' : null });
  }
}
