import { expect, test } from 'bun:test';
import { applicationServiceDataScope } from '../auth/service-data-scope';
import { relationshipNoticeRecipients, type MessagingRelationshipNotice } from './relationship-policy';
import type { RequestAuthorizationAccess } from '../auth/authorization-access';
import type { MessagingAuthority, MessagingDependencies } from './service';
import { captureNativeAvatarAudience } from './native-avatar';

test('read-only native audience is bounded by managed eligibility, server scope and both active rows', async () => {
  const actor = { userId: 'user1', sessionKind: 'native', scope: ['profile', 'messaging:read'] };
  const authority: MessagingAuthority = { scope: applicationServiceDataScope(),
    access: { requireUser: () => actor, requireAuthorizationScope() {} } as unknown as RequestAuthorizationAccess,
    assertCurrentAuthoritySync() {} };
  let group = true;
  const record = { kind: 'group', managedGroupId: 'members', canMention: true, revision: 1,
    participants: [{ id: 'user1', kind: 'user' }, { id: 'peer', kind: 'user' }] };
  const config = { nativePeerAvatars: true };
  const deps = { config, runtime: { read: async () => ({ ...record }) },
    directory: { assertRecipient() {}, groupRecipient: () => group } } as unknown as MessagingDependencies;
  const check = (peer = 'peer') => captureNativeAvatarAudience(deps, authority, 'room', peer, new AbortController().signal);
  const initial = check();
  await initial.verify();
  group = false;
  expect(() => initial.current()).toThrow();
  group = true;
  record.revision++;
  await expect(initial.verify()).rejects.toThrow();
  await expect(check('absent').verify()).rejects.toThrow();
  expect(() => check(actor.userId)).toThrow();
  record.canMention = false;
  await expect(check().verify()).rejects.toThrow();
  record.canMention = true;
  record.kind = 'support';
  await expect(check().verify()).rejects.toThrow();
  record.kind = 'direct';
  const loss = check();
  actor.scope = ['messaging:read'];
  await expect(loss.verify()).rejects.toThrow();
  actor.scope = ['profile'];
  expect(() => check()).toThrow();
  actor.scope.push('messaging:read');
  config.nativePeerAvatars = false;
  expect(() => check()).toThrow();
});

test('peer-only relationship epoch changes and revoked staff peers withdraw a live audience', async () => {
  const actor = { userId: 'viewer', sessionKind: 'native', scope: ['profile', 'messaging:read', 'messaging:support'] };
  const authority: MessagingAuthority = { scope: applicationServiceDataScope(),
    access: { requireUser: () => actor, requireAuthorizationScope() {}, authorize() {} } as unknown as RequestAuthorizationAccess,
    assertCurrentAuthoritySync() {} };
  let peerEpoch = 'initial', staff = true;
  const graph = () => ({ direct: [], groups: [{ id: 'house', name: 'Group',
    members: [{ id: 'viewer', epoch: 'viewer-epoch' }, { id: 'peer', epoch: peerEpoch }] }] });
  const record = { kind: 'group', managedGroupId: 'house', canMention: true, revision: 1,
    epochs: { viewer: 'viewer-epoch', peer: 'initial' }, participants: [{ id: 'viewer', kind: 'user' }, { id: 'peer', kind: 'user' }] };
  const deps = { config: { nativePeerAvatars: true, relationships: graph }, relationships: graph,
    runtime: { read: async () => record }, directory: { assertRecipient() {},
      relationshipRecipients: (_: unknown, notice: MessagingRelationshipNotice) => relationshipNoticeRecipients(graph(), notice),
      notificationRecipient: () => staff } };
  const capture = () => captureNativeAvatarAudience(deps as unknown as MessagingDependencies, authority,
    'group_house', 'peer', new AbortController().signal);
  const managed = capture();
  await managed.verify();
  peerEpoch = 'new-admission';
  expect(() => managed.current()).toThrow();
  await expect(capture().verify()).rejects.toThrow();
  peerEpoch = 'initial';
  const portal = { ...deps, config: { portal: true, support: { staff: 'admin' }, nativePeerAvatars: true },
    relationships: undefined, runtime: { read: async () => ({ ...record, kind: 'direct', managedGroupId: null }) } };
  const staffRead = captureNativeAvatarAudience(portal as unknown as MessagingDependencies, authority,
    'direct', 'peer', new AbortController().signal);
  await staffRead.verify();
  staff = false;
  expect(() => staffRead.current()).toThrow();
});
