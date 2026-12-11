/** Private F6 proof tests, process memory only. No application, provider, or database is opened. */
import { expect, test } from 'bun:test';
import { CALENDAR_BOOKING_INVITATION_MAX_TTL_MS as maxTtl, calendarBookingInvitationTokenDigest,
  inspectCalendarBookingInvitation, issueCalendarBookingInvitation, prepareCalendarBookingInvitationConsumption,
  prepareCalendarBookingInvitationRevocation, prepareCalendarBookingInvitationRotation, type CalendarBookingInvitationBinding } from './booking-invitation-proof';
import { calendarHash } from './validation';

const now = Date.parse('2030-12-10T15:00:00.000Z');
const expiry = now + 60_000;
const owner = { scopeId: 'tenant:synthetic-clinic', ownerId: 'synthetic-owner', rootHash: calendarHash('fixture-root') };
const binding: CalendarBookingInvitationBinding = { ...owner, intakeId: 'private-intake', policyRevision: 4, policyDigest: calendarHash('policy'),
  resourceSetDigest: calendarHash('private-provider-set'), appointmentType: { id: 'private-appointment-type', revision: 3 },
  recipientBinding: calendarHash('opaque-synthetic-verified-recipient') };

test('an opaque invitation reveals only purpose and expiry; storage and issue serialization never retain its bearer secret', () => {
  const issued = issueCalendarBookingInvitation(binding, now, expiry), second = issueCalendarBookingInvitation(binding, now, expiry);
  const token = issued.takeDeliveryToken()!, otherToken = second.takeDeliveryToken()!;
  expect(token).toMatch(/^zcbi1_[A-Za-z0-9_-]{43}$/);
  expect(otherToken).not.toBe(token);
  expect(issued.record.id).not.toBe(second.record.id);
  expect(issued.takeDeliveryToken()).toBeNull();
  expect(calendarBookingInvitationTokenDigest(token)).toBe(issued.record.tokenDigest);
  expect(issued.record.bindingDigest).toBe(second.record.bindingDigest);
  expect(Object.isFrozen(issued.record)).toBe(true);
  const volume = JSON.stringify(issued);
  for (const sensitive of [token, binding.scopeId, binding.ownerId, binding.rootHash, binding.intakeId,
    binding.appointmentType.id, binding.recipientBinding, binding.resourceSetDigest]) expect(volume).not.toContain(sensitive);
  expect(inspectCalendarBookingInvitation(issued.record, token, binding, now)).toEqual({
    kind: 'booking-invitation-v1', expiresAt: '2030-12-10T15:01:00.000Z',
  });
  // Persistence is not coupled to a process-local token cache.
  expect(inspectCalendarBookingInvitation(JSON.parse(JSON.stringify(issued.record)), token, binding, expiry - 1)).toEqual(
    inspectCalendarBookingInvitation(issued.record, token, binding, now));
  expect(inspectCalendarBookingInvitation(issued.record, otherToken, binding, now)).toBeNull();
});

test('cross-scope, owner, root, recipient, target, and policy replays all fail without exposing the reason', () => {
  const { record, takeDeliveryToken } = issueCalendarBookingInvitation(binding, now, expiry), token = takeDeliveryToken()!;
  const changed = [
    { scopeId: 'application' }, { scopeId: 'tenant:second' }, { ownerId: 'second-owner' }, { rootHash: calendarHash('restored-other-root') },
    { intakeId: 'another-intake' }, { policyRevision: binding.policyRevision + 1 }, { policyDigest: calendarHash('changed-policy-bytes') },
    { resourceSetDigest: calendarHash('widened-provider-set') }, { recipientBinding: calendarHash('other-verified-recipient') },
    { appointmentType: { ...binding.appointmentType, id: 'second-type' } }, { appointmentType: { ...binding.appointmentType, revision: 4 } },
  ];
  for (const change of changed) {
    const wrong = { ...binding, ...change };
    expect(inspectCalendarBookingInvitation(record, token, wrong, now)).toBeNull();
    expect(prepareCalendarBookingInvitationConsumption(record, token, wrong, 1, now)).toBeNull();
    expect(prepareCalendarBookingInvitationRotation(record, wrong, record.id, 1, now, expiry)).toBeNull();
  }
  for (const wrong of [{ ...owner, scopeId: 'application' }, { ...owner, ownerId: 'second-owner' }, { ...owner, rootHash: calendarHash('second-root') }]) {
    expect(prepareCalendarBookingInvitationRevocation(record, wrong, record.id, 1, now)).toBeNull();
  }
  const otherId = issueCalendarBookingInvitation(binding, now, expiry).record.id;
  expect(prepareCalendarBookingInvitationRevocation(record, owner, otherId, 1, now)).toBeNull();
  expect(prepareCalendarBookingInvitationRotation(record, binding, otherId, 1, now, expiry)).toBeNull();
  expect(inspectCalendarBookingInvitation(null, token, binding, now)).toBeNull();
  expect(inspectCalendarBookingInvitation({ ...record, purpose: 'calendar.participant.rsvp' }, token, binding, now)).toBeNull();
  expect(inspectCalendarBookingInvitation({ ...record, version: 2 }, token, binding, now)).toBeNull();
  expect(inspectCalendarBookingInvitation({ ...record, recipientAddress: 'unsupported-address' }, token, binding, now)).toBeNull();
  expect(inspectCalendarBookingInvitation({ ...record, tokenDigest: 'not-a-digest' }, token, binding, now)).toBeNull();
  expect(() => issueCalendarBookingInvitation({ ...binding, recipientEmail: 'unsupported-address' } as CalendarBookingInvitationBinding, now, expiry))
    .toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
  expect(() => issueCalendarBookingInvitation({ ...binding, recipientBinding: 'not-an-opaque-binding' }, now, expiry))
    .toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
});

test('expiry is exclusive; malformed, alias-encoded, cross-purpose, and not-yet-live tokens cannot be used', () => {
  const { record, takeDeliveryToken } = issueCalendarBookingInvitation(binding, now, expiry), token = takeDeliveryToken()!;
  const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alias = token.slice(0, -1) + base64[base64.indexOf(token.at(-1)!) + 1]!;
  expect(Buffer.from(alias.slice(6), 'base64url').equals(Buffer.from(token.slice(6), 'base64url'))).toBe(true);
  for (const bad of [record.tokenDigest, token + '=', token + '\n', ' ' + token, token.slice(1), 'zinv_' + token.slice(6), alias, {}, null]) {
    expect(calendarBookingInvitationTokenDigest(bad)).toBeNull();
    expect(inspectCalendarBookingInvitation(record, bad, binding, now)).toBeNull();
  }
  expect(inspectCalendarBookingInvitation(record, token, binding, now - 1)).toBeNull();
  expect(inspectCalendarBookingInvitation(record, token, binding, expiry)).toBeNull();
  expect(prepareCalendarBookingInvitationConsumption(record, token, binding, 1, now - 1)).toBeNull();
  expect(prepareCalendarBookingInvitationConsumption(record, token, binding, 1, expiry)).toBeNull();
  expect(() => issueCalendarBookingInvitation(binding, now, now)).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
  expect(() => issueCalendarBookingInvitation(binding, now, now + maxTtl + 1)).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
  expect(issueCalendarBookingInvitation(binding, now, now + maxTtl).record.expiresAtMs).toBe(now + maxTtl);
});

test('consumption, revocation, and rotation are exact CAS transitions; old tokens and stale revisions do not reopen them', () => {
  const { record, takeDeliveryToken } = issueCalendarBookingInvitation(binding, now, expiry), token = takeDeliveryToken()!;
  const rotation = prepareCalendarBookingInvitationRotation(record, binding, record.id, 1, now + 1, expiry)!;
  const replacement = rotation.issue.record, replacementToken = rotation.issue.takeDeliveryToken()!;
  expect(rotation.expected).toEqual(record);
  expect(replacement).toMatchObject({ id: record.id, revision: 2, state: 'open', issuedAtMs: now + 1, bindingDigest: record.bindingDigest });
  expect(calendarBookingInvitationTokenDigest(replacementToken)).toBe(replacement.tokenDigest);
  expect(inspectCalendarBookingInvitation(replacement, token, binding, now + 1)).toBeNull();
  expect(prepareCalendarBookingInvitationConsumption(replacement, replacementToken, binding, 1, now + 1)).toBeNull();
  expect(prepareCalendarBookingInvitationRevocation(replacement, owner, record.id, 1, now + 1)).toBeNull();
  expect(prepareCalendarBookingInvitationRotation(replacement, binding, record.id, 1, now + 1, expiry)).toBeNull();
  const consume = prepareCalendarBookingInvitationConsumption(replacement, replacementToken, binding, 2, now + 1)!;
  expect(consume.expected).toEqual(replacement);
  expect(consume.replacement).toMatchObject({ state: 'consumed', revision: 3, changedAtMs: now + 1, id: record.id });
  expect(inspectCalendarBookingInvitation(consume.replacement, replacementToken, binding, now + 2)).toBeNull();
  expect(prepareCalendarBookingInvitationConsumption(consume.replacement, replacementToken, binding, 3, now + 2)).toBeNull();
  expect(prepareCalendarBookingInvitationRotation(consume.replacement, binding, record.id, 3, now + 2, expiry)).toBeNull();
  expect(prepareCalendarBookingInvitationRevocation(consume.replacement, owner, record.id, 3, now + 2)).toBeNull();
  // The owner can retire an expired proof without reconstructing old recipient or intake policy.
  const revoked = prepareCalendarBookingInvitationRevocation(record, owner, record.id, 1, expiry + 1)!;
  expect(revoked).toMatchObject({ expected: record, replacement: { state: 'revoked', revision: 2, changedAtMs: expiry + 1 } });
  expect(inspectCalendarBookingInvitation(revoked.replacement, token, binding, expiry - 1)).toBeNull();
  expect(prepareCalendarBookingInvitationRotation(revoked.replacement, binding, record.id, 2, expiry + 1, expiry + 2)).toBeNull();
  expect(prepareCalendarBookingInvitationRevocation(record, owner, record.id, 1, now - 1)).toBeNull();
  expect(prepareCalendarBookingInvitationRotation(record, binding, record.id, 1, now - 1, expiry)).toBeNull();
});
