/** Bounded JSON response assertions shared by normal requests and SSE. This is display validation, never authorization. */
import type { ConversationRecord, DurableMessage, MessagingPage } from '../../messaging/contracts';
import type { MessagingHistoryMessage, MessagingHistoryPeriod } from '../../messaging/contracts';
import type { MessagingInboxSummary, MessagingCapabilities, MessagingContact, MessagingDirectoryEntry, MessagingReceipt, MessagingAssistant, MessagingSupportInbox } from '../../messaging/contracts';
import { isUserAvatarPresentation } from './auth-user-avatar-parser';
import { MAX_MESSAGING_MENTIONS, mentionLabel, validMentionRange } from '../../messaging/mention-boundaries';
const bad = () => { throw new Error('Invalid messaging response.'); };
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : bad();
const text = (value: unknown, maximum = 200) => { if (typeof value !== 'string' || value.length > maximum) bad(); };
const integer = (value: unknown) => { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) bad(); };
export function assertMessagingMessage(value: unknown): asserts value is DurableMessage {
  const r = record(value); for (const key of ['id', 'conversationId', 'authorId']) text(r[key]);
  text(r.text, 20000); for (const key of ['sequence', 'revision', 'createdAt']) integer(r[key]);
  if (r.editedAt !== null) integer(r.editedAt);
  if ('receiptPeerId' in r) bad();
  if (r.readAt !== undefined) {
    assertMessagingReadTime({ readAt: r.readAt });
    if (r.visibility !== 'conversation' || r.authorKind !== 'user' || r.deleted || r.editedAt !== null
      || r.revision !== 1 || r.readAt !== null && r.readAt < r.createdAt) bad();
  }
  if (!['user', 'external', 'assistant'].includes(r.authorKind) || !['conversation', 'staff'].includes(r.visibility) || typeof r.deleted !== 'boolean' || !Array.isArray(r.attachmentIds) || r.attachmentIds.length > 10 || !Array.isArray(r.reactions) || r.reactions.length > 8) bad();
  r.attachmentIds.forEach((id: unknown) => text(id)); r.reactions.forEach((item: unknown) => { const reaction = record(item); text(reaction.emoji, 32); integer(reaction.count); if (typeof reaction.selected !== 'boolean') bad(); });
  if (r.mentions !== undefined) {
    if (r.deleted || r.editedAt !== null || r.authorKind !== 'user' || r.visibility !== 'conversation' || !Array.isArray(r.mentions)
      || r.mentions.length > MAX_MESSAGING_MENTIONS) bad();
    let end = 0;
    for (const mention of r.mentions) {
      const row = record(mention);
      text(row.userId);
      if (Object.keys(row).length !== 3 || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(row.userId) || row.userId === r.authorId
        || !validMentionRange(r.text, mention, end)) bad();
      end = row.start + row.length;
    }
  }
}
export function assertMessagingConversation(value: unknown): asserts value is ConversationRecord {
  const r = record(value); text(r.id); text(r.title, 200); for (const key of ['revision', 'createdAt', 'updatedAt', 'ownerEpoch', 'unreadCount']) integer(r[key]);
  if (!['direct', 'group', 'support', 'assistant'].includes(r.kind) || !['human', 'assistant', 'triage'].includes(r.owner) || typeof r.archived !== 'boolean' || !Array.isArray(r.participants) || r.participants.length > 100) bad();
  if (r.assistantId !== undefined && r.assistantId !== null) text(r.assistantId, 64);
  if (r.assistantName !== undefined) text(r.assistantName, 120);
  if (r.managedGroupId !== undefined && r.managedGroupId !== null) text(r.managedGroupId, 64);
  if (r.inboxId !== undefined && r.inboxId !== null) text(r.inboxId, 64);
  if (r.inboxTitle !== undefined) text(r.inboxTitle, 120);
  if (r.reviewCount !== undefined) integer(r.reviewCount);
  if (r.assistantActivity !== undefined && r.assistantActivity !== null) { const activity = record(r.assistantActivity); text(activity.runId); if (!['queued', 'thinking', 'responding'].includes(activity.state)) bad(); }
  if (r.ownerId !== null) text(r.ownerId);
  r.participants.forEach((item: unknown) => { const member = record(item); text(member.id); integer(member.joinedAt); if (!['user', 'external', 'assistant'].includes(member.kind) || !['owner', 'member', 'staff', 'customer'].includes(member.role)) bad();
    if (member.name !== undefined || member.avatarUrl !== undefined || member.privateAvatar !== undefined) assertMessagingDirectoryEntry({ id: member.id, name: member.name === undefined ? 'Member' : member.name, avatarUrl: member.avatarUrl ?? null, privateAvatar: member.privateAvatar });
  });
  if (r.lastMessage !== null) { const preview = r.lastMessage as Record<string, unknown>; assertMessagingMessage(preview); if (typeof (preview as DurableMessage & { truncated?: unknown }).truncated !== 'boolean') bad(); }
}
export function assertMessagingPage<T>(value: unknown, item: (value: unknown) => void, maximum: number): asserts value is MessagingPage<T> {
  const r = record(value); if (!Array.isArray(r.items) || r.items.length > maximum || typeof r.hasMore !== 'boolean' || r.nextCursor !== null && typeof r.nextCursor !== 'string' || r.hasMore && !r.nextCursor || !r.hasMore && r.nextCursor !== null) bad();
  if (r.history !== undefined) {
    const history = record(r.history); integer(history.from); integer(history.revision);
    if (history.from < 1 || history.revision < 1 || !['conversation', 'staff'].includes(history.visibility)) bad();
  }
  r.items.forEach(item);
}
/** Closed views must not accidentally accept an active conversation or its live history grant. */
function historyPage<T>(value: unknown, item: (value: unknown) => void): MessagingPage<T> {
  assertMessagingPage<T>(value, item, 50);
  if (Object.keys(value).some(key => !['items', 'hasMore', 'nextCursor'].includes(key))) bad();
  if (value.nextCursor !== null) text(value.nextCursor, 512);
  return value;
}
export function assertMessagingHistoryPeriods(value: unknown): void {
  historyPage<MessagingHistoryPeriod>(value, item => {
    const row = record(item);
    if (Object.keys(row).some(key => !['id', 'title', 'leftAt', 'from', 'through'].includes(key))) bad();
    text(row.id); text(row.title); integer(row.leftAt); integer(row.from); integer(row.through);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(row.id) || row.leftAt > 8640000000000000
      || row.from < 1 || row.through < row.from - 1) bad();
  });
}
export function assertMessagingHistoryMessages(value: unknown): void {
  const page = historyPage<MessagingHistoryMessage>(value, item => {
    const row = record(item);
    if (Object.keys(row).some(key => !['id', 'conversationId', 'sequence', 'revision', 'authorId', 'authorKind',
      'visibility', 'text', 'createdAt', 'editedAt', 'deleted', 'attachmentIds'].includes(key))) bad();
    assertMessagingMessage({ ...row, reactions: [] });
    if (row.visibility !== 'conversation' || row.authorKind !== 'user' || row.sequence < 1 || row.revision < 1
      || row.createdAt > 8640000000000000 || row.deleted && (row.text || row.attachmentIds.length || row.editedAt !== null || row.revision !== 1)) bad();
  });
  if (page.items.some((row, i, rows) => i > 0 && (row.conversationId !== rows[0]!.conversationId || row.sequence >= rows[i - 1]!.sequence))
    || page.hasMore && (!page.items.length || page.nextCursor !== String(page.items.at(-1)!.sequence))) bad();
}
export function assertMessagingCapabilities(value: unknown): asserts value is MessagingCapabilities {
  const r = record(value);
  if (typeof r.enabled !== 'boolean' || !['everyone', 'contacts'].includes(r.directory) || typeof r.canSupport !== 'boolean') bad();
  for (const key of ['assistant', 'notifications', 'support', 'supportAssistant', 'portal', 'supportInboxes', 'historyPeriods', 'readSharing', 'reuseMatchingGroup', 'reuseMatchingDirect', 'sharedItems', 'mentions', 'floatingInbox', 'nativePeerAvatars']) if (r[key] !== undefined && typeof r[key] !== 'boolean') bad();
  if (r.directReadReceipts !== undefined && (!['mutual', 'required'].includes(r.directReadReceipts) || r.portal === true)) bad();
  if (r.historyPeriods === true && (r.portal === true || r.directOnly === true)) bad();
  if ((r.readSharing === true || r.mentions === true || r.reuseMatchingDirect === true || r.sharedItems === true || r.floatingInbox === true || r.nativePeerAvatars === true) && r.portal === true) bad();
  if (r.portal === true && (r.support !== true || r.canSupport !== false) || r.supportInboxes === true && r.support !== true) bad();
  for (const [key, maximum] of [['maxMessageLength', 20000], ['maxParticipants', 100], ['maxUploadBytes', 256 * 1024 * 1024]] as const) { integer(r[key]); if (r[key] < 1 || r[key] > maximum) bad(); }
}
export function assertMessagingDirectoryEntry(value: unknown): asserts value is MessagingDirectoryEntry {
  const r = record(value); text(r.id); text(r.name, 241);
  if (r.avatarUrl !== null) { text(r.avatarUrl, 2000); if (!/^(?:\/(?!\/)|https?:\/\/)/.test(r.avatarUrl)) bad(); }
  if (r.privateAvatar !== undefined && r.privateAvatar !== null && !isUserAvatarPresentation(r.privateAvatar)) bad();
}
/** Never let a summary turn into an unordered directory, transcript or a false unread count. */
export function assertMessagingInboxSummary(value: unknown, requested: readonly string[]): asserts value is MessagingInboxSummary {
  const summary = record(value);
  integer(summary.unreadCount);
  const archived = summary.archivedIds === undefined ? [] : summary.archivedIds;
  if (Object.keys(summary).some(key => !['unreadCount', 'heads', 'archivedIds'].includes(key)) ||
    summary.unreadCount > 100 || !Array.isArray(summary.heads) || !Array.isArray(archived)
    || summary.heads.length + archived.length > Math.min(8, requested.length)) bad();
  const active = new Set<string>();
  let previous = -1, unread = 0;
  for (const item of summary.heads) {
    const head = record(item);
    text(head.id); text(head.label, 241);
    const position = requested.indexOf(head.id);
    if (position <= previous || !head.label.trim() || typeof head.unread !== 'boolean'
      || !['direct', 'group', 'assistant', 'support'].includes(head.kind)
      || Object.keys(head).some(key => !['id', 'kind', 'label', 'unread', 'peer'].includes(key))) bad();
    if (head.peer !== undefined) {
      const peer = record(head.peer);
      assertMessagingDirectoryEntry(peer);
      if (head.kind !== 'direct' || peer.name !== head.label || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(peer.id)
        || Object.keys(peer).some(key => !['id', 'name', 'avatarUrl', 'privateAvatar'].includes(key))) bad();
    }
    if (head.unread) unread++;
    active.add(head.id);
    previous = position;
  }
  if (unread > summary.unreadCount) bad();
  previous = -1;
  for (const id of archived) {
    const position = requested.indexOf(id);
    if (position <= previous || active.has(id)) bad();
    previous = position;
  }
}
export function assertMessagingPerson(value: unknown): void {
  assertMessagingDirectoryEntry(value);
  const person = record(value);
  if (!['user', 'external', 'assistant'].includes(person.kind) || person.mentionable !== undefined && typeof person.mentionable !== 'boolean'
    || person.mentionable && (person.kind !== 'user' || !mentionLabel(person.name))) bad();
}
export function assertMessagingAssistant(value: unknown): asserts value is MessagingAssistant {
  const r = record(value); text(r.id, 64); text(r.name, 120); text(r.description, 500);
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(r.id)) bad();
}
export function assertMessagingSupportInbox(value: unknown): asserts value is MessagingSupportInbox {
  const r = record(value); text(r.id, 64); text(r.title, 120);
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(r.id) || ['canOpen', 'canHandle', 'assistant', 'default'].some(key => typeof r[key] !== 'boolean') || !r.canOpen && !r.canHandle) bad();
}
export function assertMessagingContact(value: unknown): asserts value is MessagingContact {
  const r = record(value); text(r.id); text(r.userId); integer(r.revision); integer(r.updatedAt);
  if (!['incoming', 'outgoing'].includes(r.direction) || !['pending', 'accepted', 'declined', 'blocked'].includes(r.state)) bad();
  if (r.name !== undefined || r.avatarUrl !== undefined || r.privateAvatar !== undefined) assertMessagingDirectoryEntry({ id: r.userId, name: r.name === undefined ? 'Member' : r.name, avatarUrl: r.avatarUrl ?? null, privateAvatar: r.privateAvatar });
}
export function assertMessagingReceipt(value: unknown): asserts value is MessagingReceipt | null {
  if (value === null) return; const r = record(value);
  if (Object.keys(r).some(key => !['requestId', 'operation', 'resourceId', 'acceptedAt'].includes(key))) bad();
  text(r.requestId); text(r.operation, 100); integer(r.acceptedAt); if (r.resourceId !== null) text(r.resourceId);
}
export function assertMessagingReadPosition(value: unknown): void { const r = record(value); integer(r.throughSequence); integer(r.unreadCount); }
/** Reject malformed consent states and unexpected peer preferences. */
export function assertMessagingReadSharing(value: unknown): void {
  const r = record(value);
  if (r.policy !== undefined && (!['mutual', 'required'].includes(r.policy) || r.policy === 'required' && !r.enabled)) bad();
  if (Object.keys(r).length !== (r.policy === undefined ? 3 : 4) || typeof r.enabled !== 'boolean' || typeof r.mutual !== 'boolean' || r.mutual && !r.enabled) bad();
  integer(r.revision);
}
/** Accept only a nullable server instant that is representable by the browser's Date. */
export function assertMessagingReadTime(value: unknown): void {
  const r = record(value);
  if (Object.keys(r).length !== 1) bad();
  if (r.readAt !== null) {
    integer(r.readAt);
    if (!Number.isFinite(new Date(r.readAt).getTime())) bad();
  }
}
export function assertMessagingRemoved(value: unknown): void { if (record(value).removed !== true) bad(); }
export function assertMessagingUnblocked(value: unknown): void { if (record(value).unblocked !== true) bad(); }
export function assertMessagingSupportQueueItem(value: unknown): void {
  const r = record(value); text(r.id); integer(r.ownerEpoch); integer(r.createdAt); if (!['human', 'assistant', 'triage'].includes(r.owner)) bad();
  if (r.inboxId !== undefined && r.inboxId !== null) text(r.inboxId, 64);
}
