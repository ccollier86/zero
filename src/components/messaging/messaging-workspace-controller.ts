/** One scoped view owner over the existing native messaging facade. No polling database or second authentication client. */
import type { ConversationRecord, DurableMessage, MessagingMention, MessagingPerson } from '../../messaging/contracts';
import { MessagingLiveError, messagingLiveHttpFailure } from '../../messaging/live-error';
import { WorkspaceInbox } from './workspace-inbox';
import { MessagingWorkspaceSends } from './workspace-send';
import { MessagingWorkspaceTranscript } from './workspace-transcript';
import { MessagingWorkspaceUploads } from './workspace-uploads';
import { MessagingWorkspaceCommands } from './workspace-command';
import type { MessagingMutationOptions, MessagingReceipt } from '../../messaging/contracts';
import { extensionConversation, sameAudience, type MessagingPlainTextSubmit, type PlainTextAttempt } from './workspace-extensions';
import { WorkspaceContinuity } from './workspace-continuity';
import { initialMessagingWorkspaceState, messagingErrorStatus, type MessagingWorkspaceState, type MessagingWorkspaceControllerOptions, type WorkspaceSource } from './workspace-state';

/** A transient GET can defer. Keep a concurrent refusal observable even if another read loses the network first. */
async function refreshRead<T>(read: () => Promise<T>): Promise<T | null> {
  try { return await read(); }
  catch (error) {
    const status = messagingErrorStatus(error);
    if (status !== undefined ? messagingLiveHttpFailure(status).retryable
      : error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError') return null;
    throw error;
  }
}

/** Bridge brief outages before the first authorized snapshot. Never retry a command or retain a partial grant. */
async function initialRead<T>(signal: AbortSignal, current: () => boolean, read: () => Promise<T | null>): Promise<T | null> {
  for (const delay of [0, 500, 1500, 3000]) {
    if (!current()) break;
    if (delay) await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        if (typeof window !== 'undefined') window.removeEventListener('online', done);
        resolve();
      };
      const timer = setTimeout(done, delay);
      signal.addEventListener('abort', done, { once: true });
      if (typeof window !== 'undefined') window.addEventListener('online', done, { once: true });
    });
    if (!current()) break;
    const value = await read();
    if (value !== null) return value;
  }
  return null;
}

export class MessagingWorkspaceController {
  private state = initialMessagingWorkspaceState(); private readonly listeners = new Set<() => void>();
  private readonly abort = new AbortController(); private selectedAbort: AbortController | null = null;
  private stopHead: (() => void) | undefined; private stopPeople: (() => void) | undefined;
  private peopleGeneration = 0;
  private readonly deniedSelections = new Set<string>();
  private transcript: MessagingWorkspaceTranscript | null = null; private selection = 0; private started = false; private following = true;
  private readonly inbox: WorkspaceInbox;
  private readonly sends: MessagingWorkspaceSends; private readonly uploads: MessagingWorkspaceUploads;
  private readonly commands: MessagingWorkspaceCommands;
  private reading: { through: number; task: Promise<void> } | null = null; private readonly readPositions = new Map<string, number>();
  private refreshing: { epoch: number; task: Promise<void>; again: boolean } | null = null;
  private deferredRefresh: number | null = null;
  readonly continuity?: WorkspaceContinuity;
  private readonly maximum: number;
  constructor(readonly source: WorkspaceSource, readonly userId: string, private readonly options: MessagingWorkspaceControllerOptions = {}) {
    if (options.continuity) this.continuity = new WorkspaceContinuity(this.current);
    this.inbox = new WorkspaceInbox(source, this.abort.signal, this.current, value => {
      const items = value.conversations.filter(row => !this.deniedSelections.has(row.id));
      const wasVisible = this.state.conversations.some(row => row.id === this.state.selectedId);
      this.set({ ...value, conversations: items });
      if (!value.loadingConversations && !value.listError) this.receiveList(items, wasVisible);
    }, () => {
      this.denySelection();
      this.set({ conversations: [], conversationsCursor: null, loadingConversations: false, status: 'error' });
    });
    this.maximum = options.maxMessages ?? 500;
    if (!Number.isSafeInteger(this.maximum) || this.maximum < 50 || this.maximum > 1000) throw new Error('Messaging maxMessages must be an integer between 50 and 1000.');
    this.uploads = new MessagingWorkspaceUploads(source, this.current, this.abort.signal, () => this.draftChanged(), this.continuity);
    this.commands = new MessagingWorkspaceCommands(source, this.current, this.abort.signal, () => this.set({ command: this.commands.snapshot() }));
    this.sends = new MessagingWorkspaceSends(source, this.current, this.abort.signal, () => this.draftChanged(), (id, message) => {
      this.uploads.accepted(id, message.attachmentIds);
      if (this.state.selectedId === id) this.transcript?.accepted(message);
    });
  }
  readonly current = (): boolean => !this.abort.signal.aborted && (this.options.isCurrent?.() ?? true);
  readonly getSnapshot = (): MessagingWorkspaceState => this.current() ? this.state : initialEmpty;
  hasUnfinished(): boolean { return this.current() && (!!this.continuity?.hasVoice() || this.sends.hasUnfinished() || this.uploads.hasUnfinished() || !!this.commands.snapshot() && this.commands.snapshot()?.phase !== 'rejected'); }
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  async start(): Promise<void> {
    if (this.started || !this.current()) return; this.started = true;
    try {
      const capabilities = await initialRead(this.abort.signal, this.current, () => refreshRead(() => this.source.capabilities()));
      if (!this.current()) return;
      if (!capabilities) throw new Error('No messaging capabilities');
      if (!capabilities.enabled) { this.set({ status: 'disabled' }); return; }
      this.set({ status: 'ready', capabilities });
      this.latestConversations();
    } catch (error) { if (this.current()) this.set({ status: (messagingErrorStatus(error) === 404 || this.continuity && [401, 403].includes(messagingErrorStatus(error) ?? 0)) ? 'disabled' : 'error', error: 'Messaging could not be loaded. Please retry.' }); }
  }
  async moreConversations(): Promise<void> { this.inbox.move('older'); }
  previousConversations(): void { this.inbox.move('newer'); }
  scrollConversations(direction: 'newer' | 'older'): void { this.inbox.move(direction, true); }
  latestConversations(archived = this.state.showArchived): void { if (this.current()) this.inbox.reset(archived); }
  /** A minimized workspace has no reason to keep the directory or message previews live. */
  showInbox(visible: boolean) {
    if (this.current() && this.state.status !== 'error') this.inbox.setVisible(visible);
  }
  filterInbox(filter?: MessagingWorkspaceState['inboxFilter']) {
    if (this.current() && this.state.capabilities?.floatingInbox && !this.state.showArchived) this.inbox.reset(false, filter);
  }
  async select(id: string | null): Promise<void> {
    if (!this.current() || id === this.state.selectedId && !this.selectedAbort?.signal.aborted) return;
    const epoch = ++this.selection; ++this.peopleGeneration; this.selectedAbort?.abort(); this.stopHead?.(); this.stopPeople?.(); this.transcript?.close(); this.transcript = null; this.reading = null;
    const abort = this.selectedAbort = new AbortController(), signal = AbortSignal.any([this.abort.signal, abort.signal]);
    const current = () => this.current() && epoch === this.selection && !signal.aborted;
    this.following = true;
    this.set({ selectedId: id, conversation: null, people: {}, messages: [], loading: !!id, loadingOlder: false, hasOlder: false, hasNewer: false,
      error: null, uploadError: null, readError: null, visibility: 'conversation', draft: initialEmpty.draft, uploads: [], live: 'connecting' });
    if (!id) return;
    try {
      const initial = await initialRead(signal, current, async () => {
        const [conversation, people, page] = await Promise.all([
          refreshRead(() => this.source.conversations.get(id, { signal })),
          refreshRead(() => this.source.conversations.people(id, { signal })),
          refreshRead(() => this.source.messages.list(id, { limit: 50 }, { signal })),
        ]);
        return conversation && people && page ? { conversation, people, page } : null;
      });
      if (!current()) return;
      if (!initial) {
        abort.abort();
        this.set({ loading: false, live: 'unavailable', error: 'Could not open this conversation. Please try again.' });
        return;
      }
      const { conversation, people, page } = initial;
      const anchor = this.continuity && await refreshRead(() => this.continuity!.restore(id, page, this.source, signal));
      if (!current()) return;
      this.deniedSelections.delete(id);
      this.set({ conversation, draft: this.sends.draft(id), uploads: this.uploads.snapshot(id) }); this.receivePeople(people.items);
      const onError = (error: unknown) => { if (!current()) return; if (error instanceof MessagingLiveError && !error.retryable) this.denySelection(); else { this.transcript?.clearReads(); this.set({ live: 'unavailable' }); } };
      this.stopPeople = this.source.watchPeople?.(id, page => {
        if (!current()) return; ++this.peopleGeneration;
        // An authoritative full snapshot replaces old optional photo fields,
        // even when conversation and membership revisions are unchanged.
        this.receivePeople(page.items);
      }, { signal, onError });
      if (!current()) { this.stopPeople?.(); return; }
      this.transcript = new MessagingWorkspaceTranscript(this.source, id, current, { signal, onError }, () => this.state.messages,
        (messages, hasOlder, hasNewer) => { if (current()) this.set({ messages, ...(hasOlder === undefined ? {} : { hasOlder }), ...(hasNewer === undefined ? {} : { hasNewer }) }); }, () => this.following, this.maximum,
        conversation.kind === 'direct' && this.state.capabilities?.directReadReceipts === 'required');
      if (anchor) { this.following = false; this.transcript.receive(anchor); }
      this.transcript.receive(page);
      this.stopHead = this.source.watchMessages(id, value => { if (!current()) return;
        this.transcript?.receive(value, true);
        // A consent or membership change can reach the head before the inbox, including an off-page selection.
        if (this.deferredRefresh === epoch || value.history && value.history.revision > (this.state.conversation?.revision ?? 0)) void this.refreshSelected(epoch);
      }, { signal, query: { limit: 50 }, onError, onConnection: live => {
        if (!current()) return;
        if (live !== 'connected') this.transcript?.clearReads();
        this.set({ live });
      } });
      if (current()) this.set({ loading: false });
    } catch { if (current()) this.denySelection(); }
  }
  async older(): Promise<void> {
    const id = this.state.selectedId, first = this.state.messages[0], epoch = this.selection;
    if (!id || !first || !this.current() || this.state.loadingOlder || !this.state.hasOlder) return;
    this.following = false;
    this.set({ loadingOlder: true });
    try { const page = await this.source.messages.list(id, { before: first.sequence, limit: Math.min(50, Math.floor(this.maximum / 2)) }, { signal: this.selectedAbort?.signal });
      if (this.current() && epoch === this.selection && this.transcript) {
        this.transcript.backfill(page);
      }
    } catch { if (this.current() && epoch === this.selection) this.set({ error: 'Earlier messages could not be loaded.' }); }
    finally { if (epoch === this.selection) this.set({ loadingOlder: false }); }
  }
  setFollowing(value: boolean, id = this.state.selectedId): void { if (this.current() && id === this.state.selectedId) this.following = value; }
  observeVisible(sequence: number, id = this.state.selectedId): void { if (this.current() && id === this.state.selectedId) this.transcript?.observe(sequence); }
  latest(expectedId = this.state.selectedId): void { if (!this.current() || expectedId !== this.state.selectedId) return; this.following = true; this.transcript?.reset(); }
  edit(text: string, id = this.state.selectedId, visibility = this.state.visibility, mentions?: readonly MessagingMention[]): void {
    if (!id || id !== this.state.selectedId || visibility !== this.state.visibility || !this.state.conversation) return;
    try { this.sends.edit(id, text, this.state.capabilities?.maxMessageLength ?? 20000, this.state.visibility, mentions); }
    catch { this.set({ error: 'This draft could not be updated. Check the character limit, or finish one of the 32 retained drafts first.' }); }
  }
  /** Edit only a currently empty, active chat composer. Programmatic edits never publish typing. */
  prefill(text: string, expectedId = this.state.selectedId): boolean {
    if (!this.current() || !expectedId || expectedId !== this.state.selectedId || this.selectedAbort?.signal.aborted
      || !extensionConversation(this.state, this.userId) || this.state.draft.phase !== 'editing'
      || this.state.draft.text || this.state.uploads.length || this.continuity?.hasVoice(expectedId)
      || typeof text !== 'string' || !text.trim() || text.length > (this.state.capabilities?.maxMessageLength ?? 20000)) return false;
    this.edit(text, expectedId, 'conversation');
    return this.current() && this.state.selectedId === expectedId && this.state.draft.text === text;
  }

  /** An old message action cannot edit even a reopened conversation with the same ID. */
  messagePrefill(message: DurableMessage): (text: string) => boolean {
    const signal = this.selectedAbort?.signal, prior = this.state.conversation;
    return text => !!signal && !signal.aborted && !!prior && this.current() && !message.deleted && message.visibility === 'conversation'
      && sameAudience(prior, this.state.conversation ?? undefined) && this.state.messages.some(row =>
        row.id === message.id && row.revision === message.revision && !row.deleted && row.visibility === 'conversation')
      && this.prefill(text, message.conversationId);
  }

  setVisibility(visibility: 'conversation' | 'staff', expectedId = this.state.selectedId): void {
    if (!this.current() || expectedId !== this.state.selectedId || !this.state.conversation || !this.canEdit() || this.state.uploads.length
      || visibility === 'staff' && this.state.conversation.participants.find(row => row.id === this.userId)?.role !== 'staff') return;
    this.set({ visibility, uploadError: null }); this.draftChanged();
  }
  send(retry = false, visibility: 'conversation' | 'staff' = 'conversation', expectedId = this.state.selectedId,
    onPlainTextSubmit?: MessagingPlainTextSubmit): Promise<void> {
    const id = this.state.selectedId, conversation = this.state.conversation;
    if (!id || id !== expectedId || visibility !== this.state.visibility || !conversation || !this.current() || this.state.uploads.some(row => row.state !== 'ready')) return Promise.resolve();
    let attempt: PlainTextAttempt | undefined;
    if (onPlainTextSubmit && !retry && visibility === 'conversation' && !this.state.uploads.length && !this.state.draft.mentions?.length
      && (conversation.kind === 'direct' || conversation.kind === 'group')) {
      const signal = this.selectedAbort?.signal;
      if (!signal || signal.aborted || !extensionConversation(this.state, this.userId)) return Promise.resolve();
      attempt = { submit: onPlainTextSubmit, signal, conversation, userId: this.userId, current: () =>
        !signal.aborted && this.current() && sameAudience(conversation, extensionConversation(this.state, this.userId)) };
    }
    return this.sends.send(id, this.state.uploads.flatMap(row => row.attachmentId ? [row.attachmentId] : []), retry,
      { visibility, expectedOwnerEpoch: conversation.ownerEpoch }, attempt);
  }
  reconcileSend(expectedId = this.state.selectedId): Promise<void> { return this.state.selectedId && expectedId === this.state.selectedId ? this.sends.reconcile(this.state.selectedId, this.state.visibility) : Promise.resolve(); }
  addFiles(files: readonly File[], visibility: 'conversation' | 'staff' = 'conversation', expectedId = this.state.selectedId): void {
    if (!this.canEdit() || this.state.draft.requiresAppDecision || !this.state.selectedId || expectedId !== this.state.selectedId || visibility !== this.state.visibility) return;
    this.set({ uploadError: null });
    try { this.uploads.add(this.state.selectedId, files, this.state.capabilities!.maxUploadBytes, visibility); }
    catch { this.set({ uploadError: 'Choose up to ten supported files within the upload limit. Retained draft files are also bounded to 256 MiB.' }); }
  }
  retryFile(id: string): Promise<void> { return this.canEdit() && this.state.uploads.some(row => row.id === id) ? this.uploads.retry(id) : Promise.resolve(); }
  removeFile(id: string): Promise<void> { return this.canEdit() && this.state.uploads.some(row => row.id === id) ? this.uploads.remove(id).catch(() => { this.set({ error: 'The file was removed from this draft; server cleanup is not yet confirmed.' }); }) : Promise.resolve(); }
  /** A caller may cancel playback without detaching the selection's access-loss fence. */
  async attachment(id: string, signal?: AbortSignal): Promise<Blob> {
    const conversation = this.state.selectedId, epoch = this.selection; if (!conversation || !this.current()) throw new DOMException('Messaging selection changed.', 'AbortError');
    const selection = this.selectedAbort?.signal;
    const active = signal && selection ? AbortSignal.any([signal, selection]) : signal ?? selection;
    active?.throwIfAborted();
    const file = await this.source.attachments.download(conversation, id, { signal: active });
    active?.throwIfAborted();
    if (!this.current() || epoch !== this.selection) throw new DOMException('Messaging selection changed.', 'AbortError'); return file;
  }
  markPresented(sequence: number, expectedId = this.state.selectedId): Promise<void> {
    const id = this.state.selectedId, signal = this.selectedAbort?.signal;
    if (!id || id !== expectedId || !this.current() || !signal || signal.aborted
      || !this.state.messages.some(row => row.sequence === sequence) || sequence <= (this.readPositions.get(id) ?? 0)) return Promise.resolve();
    // A later visible-end dwell may complete while the prior request is in
    // flight. Coalesce only those presented ordinals, never the latest head.
    if (this.reading) {
      this.reading.through = Math.max(this.reading.through, sequence);
      return this.reading.task;
    }
    const owner = this.reading = { through: sequence, task: Promise.resolve() };
    const current = () => this.current() && !signal.aborted && this.reading === owner;
    owner.task = (async () => {
      try {
        while (current()) {
          const through = owner.through;
          const result = await this.source.conversations.markRead(id, through, { requestId: crypto.randomUUID(), signal });
          if (!current()) return;
          if (!this.readPositions.has(id) && this.readPositions.size >= 256) this.readPositions.delete(this.readPositions.keys().next().value!);
          this.readPositions.set(id, result.throughSequence);
          this.set({ readError: null,
            conversations: this.state.conversations.map(row => row.id === id ? { ...row, unreadCount: result.unreadCount } : row),
            conversation: this.state.conversation ? { ...this.state.conversation, unreadCount: result.unreadCount } : null });
          if (owner.through <= Math.max(through, result.throughSequence)) return;
        }
      } catch {
        if (current()) this.set({ readError: 'Read position was not confirmed. New-message counts have not been cleared locally.' });
      } finally { if (this.reading === owner) this.reading = null; }
    })();
    return owner.task;
  }
  async retry(): Promise<void> {
    if (!this.current() || this.state.status === 'loading' && this.started) return;
    const id = this.state.selectedId, clearing = this.select(null), epoch = this.selection; await clearing;
    if (this.state.status !== 'ready') { this.started = false; this.set({ status: 'loading', error: null }); await this.start(); }
    if (id && this.current() && epoch === this.selection && this.state.status === 'ready') await this.select(id);
  }
  create(input: Parameters<WorkspaceSource['conversations']['create']>[0]): Promise<void> {
    const intent = structuredClone(input);
    const audience = intent.reuseMatchingGroup || intent.reuseMatchingDirect ? new Set([this.userId, ...intent.userIds]) : undefined;
    return this.conversationCommand('Start conversation', 'conversation.create',
      options => this.source.conversations.create(intent, options), undefined, audience, intent.reuseMatchingDirect);
  }
  openAssistant(id: string): Promise<void> { return this.conversationCommand('Open assistant', 'assistant.open', options => this.source.assistants.open(id, {}, options)); }
  openSupport(mode?: 'assistant' | 'human', inboxId?: string): Promise<void> {
    const input = { ...(mode ? { mode } : {}), ...(inboxId ? { inboxId } : {}) };
    return this.conversationCommand('Contact support', 'support.open', options => this.source.support.open(input, options));
  }
  claimSupport(id: string, expectedEpoch: number): Promise<void> {
    return this.conversationCommand('Take support ownership', 'support.claim', options => this.source.support.claim(id, expectedEpoch, options), id);
  }
  requestHuman(): Promise<void> {
    const conversation = this.state.conversation;
    if (!conversation || !this.current() || conversation.kind !== 'support') return Promise.resolve();
    return this.conversationCommand('Request human support', 'support.request-human', options => this.source.support.requestHuman(conversation.id, conversation.ownerEpoch, options), conversation.id);
  }
  manage(action: 'rename' | 'archive' | 'add' | 'remove' | 'transfer' | 'takeover' | 'hand-back', value?: string): Promise<void> {
    const conversation = this.state.conversation; if (!conversation || !this.current()) return Promise.resolve();
    const id = conversation.id, revision = conversation.revision, epoch = conversation.ownerEpoch, selection = this.selection;
    if (action === 'remove') return this.commands.execute('Remove participant', options => this.source.conversations.removeParticipant(id, revision, value!, options),
      async receipt => { if (receipt.operation !== 'remove' || receipt.resourceId !== id) throw new Error(); return { removed: true }; }, () => {
        if (value === this.userId) this.continuity?.forget(id);
        this.latestConversations(); if (value === this.userId && this.selection === selection) void this.select(null); else void this.refreshSelected(selection);
      });
    const run = (options: MessagingMutationOptions) => action === 'rename' ? this.source.conversations.rename(id, revision, value ?? '', options)
      : action === 'archive' ? this.source.conversations.archive(id, revision, !conversation.archived, options)
      : action === 'add' ? this.source.conversations.addParticipant(id, revision, value!, options)
      : action === 'transfer' ? this.source.conversations.transferOwnership(id, revision, value!, options)
      : action === 'takeover' ? this.source.conversations.takeover(id, epoch, options)
      : this.source.conversations.handBack(id, epoch, value === 'assistant' ? 'assistant' : 'triage', options);
    return this.conversationCommand('Update conversation', action === 'takeover' || action === 'hand-back' ? 'ownership' : action, run, id);
  }
  changeMessage(message: DurableMessage, action: 'edit' | 'remove' | 'reaction', value: string, selected = false): Promise<void> {
    if (!this.current() || this.state.selectedId !== message.conversationId || !this.state.conversation) return Promise.resolve();
    const epoch = this.selection, conversationId = message.conversationId;
    const run = (options: MessagingMutationOptions) => action === 'edit' ? this.source.messages.edit(conversationId, message.id, message.revision, value, options)
      : action === 'remove' ? this.source.messages.remove(conversationId, message.id, message.revision, options) : this.source.messages.react(conversationId, message.id, value, selected, options);
    return this.commands.execute(action === 'reaction' ? 'Update reaction' : action === 'edit' ? 'Edit message' : 'Remove message', run, async receipt => {
      if (receipt.operation !== action || receipt.resourceId !== message.id) throw new Error();
      return this.source.messages.get(conversationId, message.id, { signal: this.abort.signal });
    }, value => { if (epoch === this.selection && value.id === message.id && value.conversationId === conversationId) this.transcript?.accepted(value); });
  }
  requestContact(id: string): Promise<void> { return this.commands.execute('Request contact', options => this.source.contacts.request(id, options),
      async receipt => { if (receipt.operation !== 'contact') throw new Error(); return null; }, () => {}); }
  respondContact(id: string, revision: number, accept: boolean): Promise<void> { return this.commands.execute('Respond to contact request', options => this.source.contacts.respond(id, revision, accept, options),
    async receipt => { if (receipt.operation !== 'contact') throw new Error(); return null; }, () => {}); }
  checkCommand(): Promise<void> { return this.commands.check(); }
  retryCommand(): Promise<void> { return this.commands.retry(); }
  resolveReview(jobId: string, action: 'retry' | 'dismiss'): Promise<void> {
    const conversation = this.state.conversation; if (!conversation || !this.current()) return Promise.resolve();
    const id = conversation.id, epoch = conversation.ownerEpoch, selection = this.selection;
    return this.commands.execute(action === 'retry' ? 'Retry reviewed work' : 'Dismiss reviewed work', options => action === 'retry'
      ? this.source.review.retry(id, jobId, epoch, true, options) : this.source.review.dismiss(id, jobId, epoch, options), async receipt => {
        if (receipt.operation !== 'review.' + action) throw new Error();
        const detail = await this.source.review.get(id, jobId, { signal: this.abort.signal });
        if (!detail.resolution || detail.resolution.id !== receipt.resourceId || detail.resolution.action !== action) throw new Error();
        return detail.resolution;
      }, () => { if (selection === this.selection) void this.refreshSelected(selection); });
  }
  dispose(): void { this.abort.abort(); this.selectedAbort?.abort(); this.inbox.close(); this.stopHead?.(); this.stopPeople?.(); this.transcript?.close(); this.continuity?.clear(); this.uploads.clear(); this.sends.clear(); this.commands.clear(); this.listeners.clear(); this.state = initialEmpty; }
  private canEdit(): boolean { return this.current() && !!this.state.conversation && !['sending', 'unknown'].includes(this.state.draft.phase); }
  private receivePeople(rows: readonly MessagingPerson[]): void {
    const people: Record<string, MessagingPerson> = Object.fromEntries(rows.map(row => [row.id, row])), id = this.state.selectedId;
    for (const member of this.state.conversation?.participants ?? []) if (!people[member.id]) people[member.id] = {
      id: member.id, kind: member.kind, name: member.name ?? 'Member', avatarUrl: null, privateAvatar: null,
    };
    const project = (conversation: ConversationRecord) => conversation.id !== id ? conversation : { ...conversation,
      participants: conversation.participants.map(member => ({ ...member,
        // A missing row cannot revive its old inline private photo. Explicit
        // undefined also retires an earlier descriptor from a legacy source.
        privateAvatar: people[member.id] ? people[member.id]!.privateAvatar : null })) };
    this.set({ people, conversation: this.state.conversation ? project(this.state.conversation) : null,
      conversations: this.state.conversations.map(project) });
  }
  /** A late send, upload or app decision must not repopulate a denied or still unverified selection. */
  private draftChanged(): void {
    const { selectedId, visibility, conversation } = this.state;
    if (selectedId && selectedId === conversation?.id && !this.selectedAbort?.signal.aborted) {
      this.set({ draft: this.sends.draft(selectedId, visibility), uploads: this.uploads.snapshot(selectedId, visibility) });
    }
  }
  private denySelection(): void {
    ++this.peopleGeneration; this.selectedAbort?.abort(); this.stopHead?.(); this.stopPeople?.(); this.transcript?.close();
    const id = this.state.selectedId;
    if (id) { this.continuity?.forget(id); if (this.deniedSelections.size >= 256) this.deniedSelections.delete(this.deniedSelections.values().next().value!); this.deniedSelections.add(id); }
    this.set({ conversation: null, people: {}, messages: [], conversations: this.state.conversations.filter(row => row.id !== id), loading: false, live: 'unavailable', error: 'This conversation is unavailable. Recheck your access before retrying.', draft: initialEmpty.draft, uploads: [] });
  }
  private receiveList(items: readonly ConversationRecord[], wasVisible: boolean): void {
    const selected = items.find(row => row.id === this.state.selectedId); if (selected) {
      const before = this.state.conversation;
      if (before && !this.selectedAbort?.signal.aborted && selected.revision >= before.revision) this.set({ conversation: selected });
      if (before && (before.participants.length !== selected.participants.length || before.participants.some((row, index) => row.id !== selected.participants[index]?.id || row.role !== selected.participants[index]?.role))) void this.refreshSelected(this.selection);
    }
    else if (wasVisible && this.state.conversation) void this.refreshSelected(this.selection);
  }
  private refreshSelected(epoch: number): Promise<void> {
    const id = this.state.selectedId, signal = this.selectedAbort?.signal;
    if (!id || !signal || signal.aborted || !this.current() || epoch !== this.selection) return Promise.resolve();
    if (this.refreshing?.epoch === epoch) { this.refreshing.again = true; return this.refreshing.task; }
    this.deferredRefresh = null;
    const owner = { epoch, again: false, task: Promise.resolve() };
    const current = () => this.current() && epoch === this.selection && !signal.aborted;
    owner.task = Promise.resolve().then(async () => {
      try {
        if (!current()) return;
        const peopleGeneration = this.peopleGeneration;
        const [conversation, people] = await Promise.all([
          refreshRead(() => this.source.conversations.get(id, { signal })),
          refreshRead(() => this.source.conversations.people(id, { signal })),
        ]);
        if (!current()) return;
        // The next authorized head snapshot (including normal stream renewal) rechecks both reads without a new polling loop.
        if (conversation === null || people === null) { this.deferredRefresh = epoch; return; }
        if (conversation.revision >= (this.state.conversation?.revision ?? 0)) this.set({ conversation });
        if (peopleGeneration === this.peopleGeneration) this.receivePeople(people.items);
      } catch { if (current()) this.denySelection(); }
      finally { if (this.refreshing === owner) this.refreshing = null; if (owner.again && current()) void this.refreshSelected(epoch); }
    }); this.refreshing = owner; return owner.task;
  }
  private conversationCommand(label: string, operation: string, run: (options: MessagingMutationOptions) => Promise<ConversationRecord>, expectedId?: string, audience?: ReadonlySet<string>, direct = false): Promise<void> {
    const epoch = this.selection;
    return this.commands.execute(label, run, async (receipt: MessagingReceipt) => {
      if (receipt.operation !== operation || !receipt.resourceId || expectedId && receipt.resourceId !== expectedId) throw new Error();
      // An accepted receipt alone cannot re-admit a peer after a block or relationship change.
      if (direct) {
        const reopened = await run({ requestId: receipt.requestId, signal: this.abort.signal });
        if (reopened.id !== receipt.resourceId) throw new Error();
        return reopened;
      }
      return this.source.conversations.get(receipt.resourceId, { signal: this.abort.signal });
    }, (value: ConversationRecord) => {
      if (!value || expectedId && value.id !== expectedId) throw new Error(); this.latestConversations(expectedId ? this.state.showArchived : false);
      if (epoch !== this.selection) return;
      // A valid receipt can precede a roster change. Never redirect a private draft to a different audience.
      if (audience && (value.kind !== (direct ? 'direct' : 'group') || value.archived || value.managedGroupId || value.participants.length !== audience.size
        || value.participants.some(person => person.kind !== 'user' || !audience.has(person.id))
        || new Set(value.participants.map(person => person.id)).size !== audience.size)) {
        this.set({ error: direct ? 'This conversation is no longer available.' : 'The group changed. Review its current members before opening it from Messages.' });
        return;
      }
      if (this.state.selectedId === value.id) { this.set({ conversation: value }); void this.refreshSelected(epoch); }
      else void this.select(value.id);
    });
  }
  private set(patch: Partial<MessagingWorkspaceState>): void { if (!this.current()) return; this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
}
const initialEmpty = Object.freeze(initialMessagingWorkspaceState());
