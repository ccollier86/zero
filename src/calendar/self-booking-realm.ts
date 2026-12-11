/** Closed native entry. The signed payload contains hashes, not bearer material.
 * Transport keys are attempts; the receipt identity below survives a new seal. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseReadQueryRegistry, DatabaseWriteCommandContext, DatabaseWriteCommandRegistry } from '../databases/database-realm';
import type { Row } from '../sync/types';
import { appendDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import { calendarBookingInvitationOwnerDigest } from './booking-invitation-proof';
import { consumeCalendarBookingInvitationOnWriter, issueCalendarBookingInvitationOnWriter,
  revokeCalendarBookingInvitationOnWriter } from './booking-invitation-store';
import type { CalendarReadContext } from './calendar-read-store';
import { createCalendarSelectedReadContext } from './series-child-read-store';
import { CalendarError, calendarCommand, calendarRead } from './error';
import { calendarNow } from './hold-time';
import { calendarCurrentAppointmentParticipants } from './participant-bindings';
import { CALENDAR_BOOKING_INVITATION_TABLES as t } from './realm-booking-invitation-migration';
import { calendarActor, eq } from './realm-model';
import type { CalendarBookingPolicy } from './self-booking-config';
import type { CalendarBookingOutcome, CalendarBookingRecipient } from './self-booking-contracts';
import { invitationBinding, invitationCurrentId, invitationMatches, recipientKey, type BookingPacket,
  type BookingRequest, type InvitationProof, type InvitationTarget } from './self-booking-model';
import { bookingOffers, bookingSelection, bookingUnavailable, reviewSelection } from './self-booking-offers';
import { commitBooking, reserveReview, settleReviewHold } from './self-booking-reservations';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord, calendarValue } from './validation';

export { CALENDAR_BOOKING_INVITATION_MIGRATION as CALENDAR_BOOKING_MIGRATION, calendarBookingInvitationTables as calendarBookingTables }
  from './realm-booking-invitation-migration';

function denied(): never { throw new CalendarError('CALENDAR_FORBIDDEN'); }
function malformed(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function stale(): never { throw new CalendarError('CALENDAR_POLICY_STALE'); }
function read<T>(value: unknown): T {
  if (typeof value !== 'string') return malformed();
  const data = JSON.parse(value);
  if (calendarJson(data) !== value) return malformed();
  return data;
}
function signature(raw: unknown, body: object) {
  const policy = calendarRecord(raw);
  if (typeof policy.verificationKey !== 'string' || policy.verificationKey.length < 32) return denied();
  return createHmac('sha256', policy.verificationKey).update('calendar.booking.writer.v1\0').update(calendarJson(body)).digest('hex');
}
export function sealCalendarBookingPacket(writerPolicy: unknown, packet: object) {
  const body = { packet: calendarValue(packet), issuedAt: calendarNow(), nonce: randomBytes(16).toString('hex') };
  const mac = signature(writerPolicy, body);
  return { envelope: { ...body, mac }, transportKey: 'calendar-booking:' + mac };
}
function verify(context: DatabaseWriteCommandContext, input: unknown) {
  const envelope = calendarRecord(input, ['packet', 'issuedAt', 'nonce', 'mac']), { mac, ...body } = envelope;
  const now = calendarNow(), issued = calendarInteger(body.issuedAt);
  if (issued > now || issued + 30000 <= now || typeof mac !== 'string' || !/^[a-f0-9]{64}$/.test(mac)
    || !timingSafeEqual(Buffer.from(mac), Buffer.from(signature(context.writerPolicy, body)))) return denied();
  const packet = body.packet as BookingPacket;
  if (calendarRecord(context.writerPolicy).rootHash !== packet.owner.rootHash) return denied();
  return packet;
}
function policyFor(packet: BookingPacket) {
  const policy = packet.input.policy;
  if (!policy || (policy.tenantId ? 'tenant:' + policy.tenantId : 'application') !== packet.owner.scopeId) return denied();
  return policy;
}
function admit(context: CalendarReadContext, { owner, input }: BookingPacket) {
  calendarBookingInvitationOwnerDigest(owner);
  const local = context.db.get('_calendar_owner', 'application');
  if (local?.scope_id !== owner.scopeId || local.owner_id !== owner.ownerId || input.actor && (
    calendarActor(input.actor).scopeId !== owner.scopeId || input.proof)) return denied();
  const state = context.db.get(t.state, 'application');
  if (state?.version !== 31 || typeof state.slot_key !== 'string') return malformed();
  return state.slot_key;
}
function manager({ input }: BookingPacket) {
  if (!input.actor?.manageAll || input.proof) return denied();
  return input.actor;
}
function principal({ owner, input }: BookingPacket) {
  if (!input.actor && !input.proof) return denied();
  return calendarHash(['booking.v1', owner, input.actor ? ['session', input.actor.principal] : ['invitation', input.proof!.tokenDigest]]);
}
function requestKey(packet: BookingPacket, key: string) { return calendarHash([principal(packet), calendarKey(key)]); }
function targetKey(target: InvitationTarget) {
  return target.recipient.kind === 'approved-guest' ? 'approved-guest' : 'invitation';
}
function checkParticipant(context: CalendarReadContext, packet: BookingPacket, target: InvitationTarget) {
  const { recipient, appointment } = target;
  if (!appointment) return;
  const row = context.db.get('calendar_appointments', appointment.id);
  if (!row || row.scope_id !== packet.owner.scopeId || row.revision !== appointment.revision || row.status !== 'confirmed'
    || recipient.kind !== 'guardian-user' || !calendarCurrentAppointmentParticipants(context, packet.owner.scopeId, appointment.id)
      .some(p => p.userId === recipient.userId)) return bookingUnavailable();
}
function invitation(context: CalendarReadContext, packet: BookingPacket, tokenDigest: string, replay: boolean): InvitationProof {
  const policy = policyFor(packet), { owner } = packet, now = calendarNow();
  const [row] = context.db.find(t.ledger, { filters: [eq('token_digest', tokenDigest)], limit: 1 });
  if (!row || row.owner_digest !== calendarBookingInvitationOwnerDigest(owner) || calendarInteger(row.issued_ms) > now
    || calendarInteger(row.expires_ms) <= now || row.state !== 'open' && !(replay && row.state === 'consumed')) return bookingUnavailable();
  const invitationId = calendarKey(row.id);
  const target = read<InvitationTarget>(context.db.get(t.recipients, invitationId)?.data_json);
  if (!policy.identities.includes(targetKey(target)) || !invitationMatches(owner, policy, target, row.binding_digest)
    || context.db.get(t.current, invitationCurrentId(owner, policy, target))?.invitation_id !== invitationId) return bookingUnavailable();
  if (!replay) checkParticipant(context, packet, target);
  return { ...target, invitationId, tokenDigest, expiresMs: calendarInteger(row.expires_ms) };
}
function subject(context: CalendarReadContext, packet: BookingPacket, replay: boolean): InvitationTarget {
  const { actor, proof } = packet.input;
  if (actor) {
    if (!policyFor(packet).identities.includes('member')) return denied();
    return { recipient: { kind: 'guardian-user', userId: actor.userId }, issuerId: actor.userId };
  }
  if (!proof) return denied();
  const current = invitation(context, packet, proof.tokenDigest, replay);
  if (calendarHash(current) !== calendarHash(proof)) return bookingUnavailable();
  return { recipient: current.recipient, issuerId: current.issuerId, ...(current.appointment ? { appointment: current.appointment } : {}) };
}
function searchContext(packet: BookingPacket, slotKey: string) {
  return { owner: packet.owner, policy: policyFor(packet), timeZone: packet.input.timeZone, principal: principal(packet),
    expiresMs: packet.input.proof?.expiresMs, slotKey };
}
function outcome(row: Row, request: BookingRequest): CalendarBookingOutcome {
  const pending = row.status === 'pending-review', expires = calendarInteger(row.expires_ms);
  const status = pending && expires <= calendarNow() ? 'expired' : row.status as CalendarBookingOutcome['status'];
  return { requestId: request.requestId, status, provider: request.choice.provider,
    startAt: request.choice.interval.startAt, endAt: request.choice.interval.endAt,
    capacity: status === 'confirmed' ? 'reserved' : status !== 'pending-review' ? 'released' : request.holdId ? 'reserved' : 'unreserved',
    expiresAt: status === 'pending-review' ? new Date(expires).toISOString() : null };
}
function review(row: Row) {
  const request = read<BookingRequest>(row.data_json);
  return { ...outcome(row, request), recipient: request.recipient, reviewId: calendarKey(row.id), intakeId: calendarKey(row.intake_id) };
}
function inspect(context: CalendarReadContext, packet: BookingPacket) {
  const slotKey = admit(context, packet), action = packet.input.action;
  switch (action.kind) {
    case 'lookup': return invitation(context, packet, action.tokenDigest, true);
    case 'pending': {
      manager(packet);
      const rows = context.db.find(t.requests, { filters: [eq('status', 'pending-review'),
        { type: 'field', field: 'expires_ms', operator: 'gt', value: calendarNow() }], order: [{ field: 'expires_ms', direction: 'asc' }], limit: 50 });
      return rows.map(review);
    }
    case 'review': {
      manager(packet);
      const row = context.db.get(t.requests, action.reviewId);
      return row ? review(row) : bookingUnavailable();
    }
    case 'responses': {
      manager(packet);
      const appointment = context.db.get('calendar_appointments', action.appointmentId);
      if (!appointment || appointment.scope_id !== packet.owner.scopeId) return bookingUnavailable();
      return context.db.find(t.responses, { filters: [eq('appointment_id', action.appointmentId), eq('revision', calendarInteger(appointment.revision))],
        limit: 100 }).map(row => ({ userId: row.user_id, revision: row.revision, answer: row.answer }));
    }
    case 'offers': {
      if (subject(context, packet, false).appointment) return bookingUnavailable();
      return bookingOffers(context, searchContext(packet, slotKey), action.search);
    }
    case 'status': {
      if (subject(context, packet, true).appointment) return bookingUnavailable();
      const row = context.db.get(t.requests, requestKey(packet, action.requestId));
      if (!row || row.intake_id !== policyFor(packet).id || row.principal !== principal(packet)) return null;
      return outcome(row, read<BookingRequest>(row.data_json));
    }
    default: return denied();
  }
}
function issue(context: DatabaseWriteCommandContext, packet: BookingPacket) {
  const actor = manager(packet), policy = policyFor(packet), { owner, input: { action } } = packet;
  if (action.kind !== 'issue' || actor.userId !== action.target.issuerId || !policy.identities.includes(targetKey(action.target))) return denied();
  const target = action.target;
  checkParticipant(context, packet, target);
  const currentId = invitationCurrentId(owner, policy, target), prior = context.db.get(t.current, currentId);
  if (prior) {
    const oldId = calendarKey(prior.invitation_id);
    if (context.db.get(t.ledger, oldId)?.state === 'open') revokeCalendarBookingInvitationOnWriter(context, owner, oldId, 1);
  }
  const result = issueCalendarBookingInvitationOnWriter(context, owner, invitationBinding(owner, policy, target), action.record);
  context.db.createStrict(t.recipients, { id: result.invitationId, data_json: calendarJson(target) });
  if (prior) context.db.update(t.current, currentId, { invitation_id: result.invitationId });
  else context.db.createStrict(t.current, { id: currentId, invitation_id: result.invitationId });
  return { requestId: action.requestId, invitationId: result.invitationId, expiresAt: result.expiresAt };
}
function decide(context: DatabaseWriteCommandContext, packet: BookingPacket, slotKey: string) {
  manager(packet);
  const { owner, input: { action } } = packet;
  if (action.kind !== 'decide') return denied();
  const row = context.db.get(t.requests, action.reviewId);
  if (!row || row.status !== 'pending-review' || calendarInteger(row.expires_ms) <= calendarNow()) return bookingUnavailable();
  const request = read<BookingRequest>(row.data_json), approved = action.decision === 'approve';
  if (calendarHash(request.recipient) !== calendarHash(action.recipient)) return denied();
  if (approved) {
    if (request.policyDigest !== policyFor(packet).policyDigest) return stale();
    reviewSelection(context, searchContext(packet, slotKey), request.choice, request.holdId);
    commitBooking(context, owner.scopeId, calendarKey(row.principal), request);
  } else settleReviewHold(context, owner.scopeId, calendarKey(row.principal), request);
  const status = approved ? 'confirmed' : 'rejected';
  if (calendarNow() >= calendarInteger(row.expires_ms) || !context.db.updateIfCurrent(t.requests, action.reviewId, { status }, row)) return stale();
  return { ...outcome({ ...row, status }, request), requestId: action.requestId };
}
function visit(context: DatabaseWriteCommandContext, packet: BookingPacket, slotKey: string) {
  const { owner, input: { action, proof } } = packet, policy = policyFor(packet), target = subject(context, packet, false);
  const principalId = principal(packet), recipient = recipientKey(owner, target.recipient);
  const fresh = () => {
    if (action.kind === 'rsvp') {
      if (!target.appointment || target.recipient.kind !== 'guardian-user') return bookingUnavailable();
      const { id, revision } = target.appointment;
      const key = calendarHash([owner, id, revision, recipient]);
      if (context.db.get(t.responses, key)) return bookingUnavailable();
      context.db.createStrict(t.responses, { id: key, appointment_id: id, revision, user_id: target.recipient.userId, answer: action.answer });
      return { requestId: action.requestId, answer: action.answer };
    }
    if (target.appointment || action.kind !== 'confirm' || action.consent !== true) return denied();
    const now = calendarNow(), id = requestKey(packet, action.requestId);
    if (context.db.find(t.requests, { select: ['id'], filters: [eq('recipient', recipient),
      { type: 'field', field: 'created_ms', operator: 'gt', value: now - 86400000 }], order: [{ field: 'created_ms', direction: 'asc' }], limit: 8 }).length >= 8)
      throw new CalendarError('CALENDAR_CAPACITY');
    const choice = bookingSelection(context, searchContext(packet, slotKey), action.slot);
    const request: BookingRequest = { ...target, requestId: action.requestId, policyDigest: policy.policyDigest, choice,
      ...(policy.mode === 'review-reserved' ? { holdId: calendarHash(['review.hold', id]) } : {}) };
    const expires = Math.min(now + (policy.reviewSeconds ?? 0) * 1000, choice.interval.startMs - policy.noticeMinutes * 60000);
    const row = { id, principal: principalId, recipient, created_ms: now, expires_ms: expires, intake_id: policy.id,
      status: policy.mode === 'instant' ? 'confirmed' : 'pending-review', data_json: calendarJson(request) };
    if (policy.mode === 'instant') commitBooking(context, owner.scopeId, principalId, request);
    if (request.holdId) reserveReview(context, owner.scopeId, principalId, request, expires);
    context.db.createStrict(t.requests, row);
    if (calendarNow() >= Number(action.slot.split('.')[2])) throw new CalendarError('CALENDAR_HOLD_EXPIRED');
    return outcome(row, request);
  };
  if (!proof) return fresh();
  let accepted: ReturnType<typeof fresh> | undefined;
  consumeCalendarBookingInvitationOnWriter(context, owner, invitationBinding(owner, policy, target), proof.tokenDigest, 1,
    () => { accepted = fresh(); });
  return accepted ?? malformed();
}
function write(context: DatabaseWriteCommandContext, packet: BookingPacket) {
  const slotKey = admit(context, packet), action = packet.input.action;
  if (action.kind !== 'confirm' && action.kind !== 'rsvp' && action.kind !== 'issue' && action.kind !== 'revoke' && action.kind !== 'decide') return denied();
  if (action.kind === 'confirm' || action.kind === 'rsvp') subject(context, packet, true);
  else manager(packet);
  const id = requestKey(packet, action.requestId);
  const intent = calendarHash([packet.input.policy?.id ?? null, action.kind === 'issue' ?
    [action.kind, action.target, action.ttlSeconds] : action]);
  const prior = context.db.get(t.receipts, id);
  if (prior) {
    if (prior.intent !== intent) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    return read(prior.result_json);
  }
  const latest = context.db.find(t.receipts, { select: ['ordinal'], order: [{ field: 'ordinal', direction: 'desc' }], limit: 1 });
  const ordinal = 1 + calendarInteger(latest[0]?.ordinal ?? 0);
  if (ordinal > 100000) throw new CalendarError('CALENDAR_CAPACITY');
  const result = action.kind === 'issue' ? issue(context, packet) : action.kind === 'revoke' ? {
    requestId: action.requestId, invitationId: revokeCalendarBookingInvitationOnWriter(context, packet.owner, action.invitationId, 1).invitationId, state: 'revoked' }
    : action.kind === 'decide' ? decide(context, packet, slotKey) : visit(context, packet, slotKey);
  const change = context.db.createStrict(t.receipts, { id, ordinal, intent, result_json: calendarJson(result) });
  if (!change) return malformed();
  appendDatabaseCommandSourceAudit(context, { id: 'calendar:' + id, family: 'workflow', action: 'calendar.booking.' + action.kind,
    outcome: 'succeeded', occurredAt: change.ts, target: { type: 'calendar.booking', id }, metadata: { sequence: change.seq } });
  return result;
}
export const calendarBookingCommands: DatabaseWriteCommandRegistry = Object.freeze({
  'calendar.selfBooking': (context, input) => calendarCommand(() => write(context, verify(context, input))) as never,
});
export const calendarBookingQueries: DatabaseReadQueryRegistry = Object.freeze({
  'calendar.selfBooking.inspect': (context, input) => calendarRead(() => inspect(createCalendarSelectedReadContext(context), input as BookingPacket)) as never,
});
