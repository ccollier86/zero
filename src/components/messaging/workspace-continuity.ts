/** The floating shell owns one in-memory set of reading positions and local, unsubmitted voice notes. */
import type { DurableMessage, MessagingPage } from '../../messaging/contracts';
import type { WorkspaceSource } from './workspace-state';
import type { VoiceDraft, VoiceSlot } from './use-voice-recording';

export interface ReadingAnchor {
  readonly id: string;
  readonly sequence: number;
  readonly offset: number;
  readonly through: number;
}

type History = MessagingPage<DurableMessage>;
type VoiceEntry = Pick<VoiceSlot, 'id' | 'visibility'> & { draft: VoiceDraft; reserved: number };

/** The same limits apply across staged uploads and retained microphone recordings. */
const WORKSPACE_FILE_LIMIT = 32;
export const WORKSPACE_BYTE_LIMIT = 256 * 1024 * 1024;

/** Apply the same workspace limits to standalone composers and the floating host. */
export function fileCapacity(staged: readonly File[], incoming: readonly File[], voices?: Iterable<VoiceEntry>) {
  const files = [...staged, ...incoming];
  let count = WORKSPACE_FILE_LIMIT - files.length;
  let bytes = WORKSPACE_BYTE_LIMIT - files.reduce((sum, file) => sum + file.size, 0);
  for (const { draft, reserved } of voices ?? []) {
    const file = draft.snapshot().file;
    if (file && files.includes(file)) continue;
    count--;
    bytes -= file?.size ?? reserved;
  }
  return { count, bytes };
}

export class WorkspaceContinuity {
  private readonly anchors = new Map<string, ReadingAnchor>();
  private readonly voices = new Map<string, VoiceEntry>();
  private stages: () => readonly File[] = () => [];
  constructor(private readonly current: () => boolean) {}

  /** Ignore a stale shell even before React finishes disposing it. */
  anchor(id: string): ReadingAnchor | undefined {
    return this.current() ? this.anchors.get(id) : undefined;
  }

  /** Remember only the first visible row, never its text, media or identity metadata. */
  remember(id: string, anchor?: ReadingAnchor) {
    if (!this.current()) return;
    this.anchors.delete(id);
    if (!anchor) return;
    if (this.anchors.size >= 32) this.anchors.delete(this.anchors.keys().next().value!);
    this.anchors.set(id, anchor);
  }

  /** Fetch one bounded range when the reader's old position is outside the fresh head. */
  async restore(id: string, head: History, source: WorkspaceSource, signal: AbortSignal): Promise<History | undefined> {
    const anchor = this.anchor(id), grant = head.history;
    if (!anchor || !grant || signal.aborted || anchor.sequence < grant.from || !head.hasMore
      || head.items.some(message => message.id === anchor.id)) return;
    const range = await source.messages.list(id, { after: anchor.sequence - 1, limit: 50 }, { signal });
    if (signal.aborted || this.anchor(id) !== anchor) return;
    if (!range.history || range.history.revision !== grant.revision || range.history.from !== grant.from ||
      range.history.visibility !== grant.visibility) throw new Error('The conversation history changed during restore.');
    const first = range.items[0];
    if (first?.id !== anchor.id || first.sequence !== anchor.sequence || first.conversationId !== id) return;
    // This is an ascending "after" query. The transcript's first page needs the opposite boundary.
    return { ...range, hasMore: anchor.sequence > grant.from, nextCursor: null };
  }

  /** A pending microphone request, flushing recording or reviewed file is unsaved work. */
  hasVoice(id?: string): boolean {
    if (!this.current()) return false;
    if (!id) return this.voices.size > 0;
    for (const entry of this.voices.values()) if (entry.id === id) return true;
    return false;
  }

  /** A voice draft always belongs to its original conversation and visibility. */
  voice(key: string): VoiceDraft | undefined {
    return this.current() ? this.voices.get(key)?.draft : undefined;
  }

  /** Read the upload ledger in place. A promoted voice file consumes only one slot. */
  bindUploads(read: () => readonly File[]) { this.stages = read; }

  /** Account for an encoder's full allowance until its actual size is known. */
  remaining(incoming: readonly File[] = []) {
    return fileCapacity(this.stages(), incoming, this.voices.values());
  }

  /** A file drop must leave room to attach the clip under review in this same lane. */
  reservedIn(id: string, visibility: VoiceSlot['visibility'], incoming: readonly File[]): number {
    for (const entry of this.voices.values()) {
      if (entry.id !== id || entry.visibility !== visibility) continue;
      const file = entry.draft.snapshot().file;
      if (!file || !incoming.includes(file)) return 1;
    }
    return 0;
  }

  /** Keep memory bounded without evicting an unreviewed draft in another conversation. */
  retain({ id, key, visibility }: VoiceSlot, draft: VoiceDraft, maximum: number): number {
    if (!this.current()) return 0;
    const existing = this.voices.get(key);
    if (existing) return existing.draft === draft ? existing.reserved : 0;
    const { count, bytes } = this.remaining();
    const reserved = Math.min(bytes, maximum);
    if (count < 1 || reserved < 1) return 0;
    this.voices.set(key, { id, visibility, draft, reserved });
    return reserved;
  }

  /** Ignore a final callback from an old draft that no longer owns this slot. */
  release(key: string, draft: VoiceDraft) {
    if (this.voices.get(key)?.draft === draft) this.voices.delete(key);
  }

  /** Immediately retire pending permissions and private bytes when membership is lost. */
  forget(id: string) {
    this.anchors.delete(id);
    this.keepVoices(id, []);
  }

  /** Drop clips from a previous admission or role even if the conversation ID is reused. */
  keepVoices(id: string, allowed: readonly string[]) {
    for (const [key, entry] of this.voices) if (entry.id === id && !allowed.includes(key)) {
      this.voices.delete(key);
      entry.draft.discard();
    }
  }

  /** Scope retirement releases every remaining capture even if its composer is unmounted. */
  clear() {
    this.anchors.clear();
    for (const { draft } of this.voices.values()) draft.discard();
    this.voices.clear();
  }
}
