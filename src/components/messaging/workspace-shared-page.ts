/** One authorized live range independent of the transcript, search and read cursor. */
import type { DurableMessage, MessageHistoryQuery, MessagingPage } from '../../messaging/contracts';
import { MessagingLiveError } from '../../messaging/live-error';
import type { NativeMessagingAttachmentDisplay } from '../../messaging/presentation';
import type { MessagingWorkspaceController } from './messaging-workspace-controller';
import type { MessagingWorkspaceState } from './workspace-state';
import { sharedReferences, type SharedReference } from './workspace-shared-references';

type Cursor = { from: number; before: number } | { from: number; after: number };
export type SharedRequest = { shared: NonNullable<MessageHistoryQuery['shared']>; cursor?: Cursor };
export interface SharedFile {
  file: NativeMessagingAttachmentDisplay;
  createdAt: number;
  read: (signal: AbortSignal) => Promise<Blob>;
}
export interface SharedPage {
  files: SharedFile[];
  references: SharedReference[];
  older?: Cursor;
  newer?: Cursor;
  current: () => boolean;
}

/** A new membership, role or conversation revision retires every cursor and preview. */
export function sharedScope(controller: MessagingWorkspaceController, state: MessagingWorkspaceState) {
  const conversation = state.conversation;
  if (!controller.current() || state.status !== 'ready' || state.loading || !conversation || state.selectedId !== conversation.id
    || state.capabilities?.sharedItems !== true || state.capabilities.portal) return;
  const member = conversation.participants.find(p => p.id === controller.userId && p.kind === 'user');
  if (!member) return;
  return JSON.stringify([controller.userId, conversation.id, conversation.revision, member.role, member.joinedAt]);
}

/** Load metadata only. Bind each on-demand byte read to this live page and the controller selection. */
async function sharedFiles(controller: MessagingWorkspaceController, rows: readonly DurableMessage[], page: AbortSignal, current: () => boolean) {
  const jobs = rows.flatMap(message => message.attachmentIds.map(id => ({ message, id })));
  const results: SharedFile[] = [];
  let index = 0;
  function check() {
    page.throwIfAborted();
    if (!current()) throw new DOMException('Shared items changed.', 'AbortError');
  }
  async function worker() {
    while (index < jobs.length) {
      check();
      const slot = index++, { message, id } = jobs[slot]!;
      const info = await controller.source.attachments.get(message.conversationId, id, { signal: page });
      check();
      if (info.id !== id || info.messageId !== message.id || info.conversationId !== message.conversationId
        || info.visibility !== 'conversation' || info.state !== 'ready') throw new Error('Attachment unavailable.');
      /** A deletion can reach the transcript before this page. Files outside the transcript rely on this watch. */
      function checkFile() {
        check();
        const local = controller.getSnapshot().messages.find(row => row.id === message.id);
        if (local && (local.deleted || local.visibility !== 'conversation' || !local.attachmentIds.includes(id))) {
          throw new DOMException('Attachment changed.', 'AbortError');
        }
      }
      results[slot] = {
        file: { id, conversationId: message.conversationId, name: info.fileName, mimeType: info.mimeType, sizeBytes: info.sizeBytes },
        createdAt: message.createdAt,
        async read(signal) {
          const active = AbortSignal.any([page, signal]);
          checkFile();
          const blob = await controller.attachment(id, active);
          active.throwIfAborted();
          checkFile();
          return blob;
        },
      };
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
  return results;
}

/** Retire private bytes before projecting a replacement. Never scan for the next matching media subtype. */
export function watchSharedPage(controller: MessagingWorkspaceController, scope: string, request: SharedRequest,
  receive: (page: SharedPage | null | undefined) => void) {
  const state = controller.getSnapshot(), conversation = state.conversation;
  if (!conversation || sharedScope(controller, state) !== scope) { receive(null); return () => {}; }
  const { id, revision } = conversation;
  const staff = conversation.kind === 'support' && conversation.participants.some(p => p.id === controller.userId && p.role === 'staff');
  const { shared, cursor } = request, forward = cursor && 'after' in cursor;
  const query: MessageHistoryQuery & { limit: number } = { shared, limit: shared === 'attachments' ? 8 : 12,
    ...(forward ? { after: cursor.after } : cursor ? { before: cursor.before } : {}) };
  const watch = new AbortController();
  let stop: (() => void) | undefined, projection: AbortController | undefined;
  let from = cursor?.from, previous: string | undefined;
  const admitted = () => !watch.signal.aborted && scope === sharedScope(controller, controller.getSnapshot());
  function close() {
    watch.abort();
    projection?.abort();
    stop?.();
    stop = undefined;
  }
  function fail() {
    if (watch.signal.aborted) return;
    close();
    receive(null);
  }
  function project({ items, history, hasMore }: MessagingPage<DurableMessage>) {
    if (watch.signal.aborted) return;
    if (!admitted() || !history || history.revision !== revision || history.visibility !== (staff ? 'staff' : 'conversation')
      || !Number.isSafeInteger(history.from) || history.from < 1 || from !== undefined && history.from !== from
      || items.length > query.limit || items.some((row, i) => row.deleted || row.visibility !== 'conversation'
        || row.conversationId !== id || !Number.isSafeInteger(row.sequence) || row.sequence < history.from
        || row.attachmentIds.length > 10 || shared === 'attachments' && !row.attachmentIds.length
        || query.before !== undefined && row.sequence >= query.before || query.after !== undefined && row.sequence <= query.after
        || i > 0 && (forward ? row.sequence <= items[i - 1]!.sequence : row.sequence >= items[i - 1]!.sequence))) return fail();
    from = history.from;
    const rows = forward ? [...items].reverse() : items;
    // Repeated snapshots and reaction changes must not restart playback or metadata requests.
    const key = JSON.stringify([hasMore, rows.map(row => [row.id, row.sequence, shared === 'attachments' ? row.attachmentIds : row.revision])]);
    if (key === previous) return;
    previous = key;
    projection?.abort();
    projection = new AbortController();
    const { signal } = projection;
    const current = () => !signal.aborted && admitted();
    const navigation = {
      current,
      older: rows.length && (forward || hasMore) ? { from, before: rows.at(-1)!.sequence } : undefined,
      newer: rows.length && (forward ? hasMore : cursor) ? { from, after: rows[0]!.sequence } : undefined,
    };
    if (shared !== 'attachments') {
      receive({ ...navigation, files: [], references: rows.flatMap(row => sharedReferences(row, shared)) });
      return;
    }
    receive(undefined);
    void sharedFiles(controller, rows, signal, current).then(files => {
      if (current()) receive({ ...navigation, files, references: [] });
    }).catch(() => { if (!signal.aborted) fail(); });
  }
  try {
    stop = controller.source.watchMessages(id, project, { query, signal: watch.signal, onError: error => {
      // Normal stream renewal has no error. A temporary break retires private
      // bytes immediately, then the SDK supplies a new authorized snapshot.
      if (error instanceof MessagingLiveError && error.retryable && admitted()) {
        projection?.abort();
        previous = undefined;
        receive(undefined);
      } else fail();
    } });
    if (watch.signal.aborted) close();
  } catch { fail(); }
  return close;
}
