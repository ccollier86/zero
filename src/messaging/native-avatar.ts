/** Current conversation admission for one native peer photo. No directory-wide grant. */
import { createMessagingActorResolver, sameMessagingAdmission } from './authority';
import type { MessagingAuthority, MessagingDependencies } from './service';
import type { MessagingRoster } from './mention-roster';
import { auditMessagingRead } from './read-audit';
import { messagingFail, messagingHash, messagingId } from './validation';

export function captureNativeAvatarAudience(deps: MessagingDependencies, authority: MessagingAuthority,
  conversationId: string, subjectId: string, signal: AbortSignal) {
  const identity = authority.access.requireUser(), scope = authority.scope;
  const resolve = createMessagingActorResolver(authority, deps.config, deps.relationships), actor = resolve();
  const id = messagingId(conversationId), peer = messagingId(subjectId);
  const unavailable = (): never => messagingFail('MESSAGING_NOT_FOUND', 404);
  if (!deps.config.nativePeerAvatars || actor.portal || identity.sessionKind !== 'native' ||
    !identity.scope?.includes('profile') || !identity.scope.includes('messaging:read') || actor.id === peer) unavailable();
  let admitted: MessagingRoster | undefined;
  const current = () => {
    signal.throwIfAborted();
    if (!sameMessagingAdmission(actor, resolve())) unavailable();
    const auth = authority.access.requireUser();
    if (auth.sessionKind !== 'native' || !auth.scope?.includes('profile')) unavailable();
    if (!admitted) return;
    deps.directory.assertRecipient(scope, peer);
    if (deps.config.portal && !deps.directory.notificationRecipient(scope, peer, true, admitted.kind)) unavailable();
    const group = admitted.managedGroupId;
    if (group) {
      const allowed = deps.relationships ? deps.directory.relationshipRecipients?.(scope, {
        conversationKind: admitted.kind, managedGroupId: group, senderId: actor.id, relationshipEpochs: admitted.epochs,
      })?.has(peer) : deps.directory.groupRecipient?.(scope, peer, group);
      if (!allowed) unavailable();
    }
  };
  const verify = async () => {
    current();
    if (id.startsWith('group_')) await deps.groups?.ensure(scope);
    current();
    const record = await deps.runtime.read<MessagingRoster>(scope, 'messaging.conversation.roster', { id, actor }, current, signal);
    // The raw roster bit is independent of write permission. It excludes archived rooms
    // and BOTH directions of any viewer block, without revealing who blocked whom.
    if (record.canMention !== true || !['direct', 'group'].includes(record.kind) ||
      !record.participants.some(p => p.id === peer && p.kind === 'user') ||
      (admitted && record.revision !== admitted.revision)) unavailable();
    admitted = record;
    current();
  };
  return { current, async verify() {
    if (admitted) return verify();
    await auditMessagingRead(deps.logging, {
      sourceId: 'messaging-request:' + messagingHash([actor.id]).slice(0, 40), origin: 'backend',
      scope: scope.tenantId === null ? { kind: 'application', tenantId: null } : { kind: 'tenant', tenantId: scope.tenantId },
      actor: { kind: 'user', id: actor.id, sessionId: identity.sessionId ?? null, initiatorId: null },
      requestId: null, correlationId: null, policyVersion: deps.logging?.config.policyVersion ?? 'disabled',
    }, 'directory', id, current, verify);
  } };
}
