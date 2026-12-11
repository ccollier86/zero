/** Domain writes after a signed decision. Invitation attribution never creates
 * a staff actor, recipient account, resource grant, or generic book right. */
import type { DatabaseWriteCommandContext } from '../databases/database-realm';
import { bindCalendarHoldType } from './appointment-type-bindings';
import type { CalendarCommandReceipt } from './contracts';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { holdReservationId } from './holds-model';
import { assertCalendarLiveHoldQuota, calendarReviewHoldPrincipal } from './holds';
import { recordCalendarIntegrationMutation } from './integration-model';
import { bindCalendarHoldParticipants } from './participant-bindings';
import { persistAuthorizedCalendarAppointment } from './realm-commands';
import { calendarBudget } from './realm-model';
import { appendCalendarSemanticAudit } from './semantic-audit';
import type { BookingRequest } from './self-booking-model';
import { calendarHash, calendarJson } from './validation';

type Writer = DatabaseWriteCommandContext;
function attribution(request: BookingRequest) {
  const user = request.recipient.kind === 'guardian-user' ? request.recipient : undefined;
  // A guest has no Guardian record. The issuer is the accountable sponsor.
  return { createdBy: user?.userId ?? request.issuerId, participants: user ? [user] : undefined };
}
/** Separate receipt namespace; only the accepted self-booking handler can reach
 * this fresh body. The ordinary integration source still sees its native seal. */
function source(context: Writer, scopeId: string, principal: string, request: BookingRequest, operation: CalendarCommandReceipt['operation'], id: string, revision: number) {
  calendarBudget(context, 'receipts');
  const kind = operation === 'appointment.created' ? 'appointment' : 'hold';
  const key = calendarHash(['booking.source.v1', request.requestId, id, operation]);
  const receipt = { requestId: key, operation, id, revision, changed: true };
  const source = calendarHash([scopeId, principal, key]);
  context.db.createStrict(kind === 'appointment' ? '_calendar_receipts' : '_calendar_hold_receipts', {
    id: source, scope_id: scopeId, principal, request_id: key, digest: calendarHash([operation, request]),
    result_json: calendarJson(receipt), target_kind: kind, target_id: id, required_right: 'book' });
  context.db.createStrict(kind === 'appointment' ? '_calendar_effect_intents' : '_calendar_hold_effect_intents', {
    id: source, scope_id: scopeId, receipt_id: source, operation, target_kind: kind, target_id: id, revision });
  if (kind === 'appointment') recordCalendarIntegrationMutation(context, { scopeId, userId: attribution(request).createdBy }, receipt, source);
}
export function reserveReview(context: Writer, scopeId: string, principal: string, request: BookingRequest, expires: number) {
  const { holdId: id, choice } = request, { createdBy, participants } = attribution(request), now = calendarNow();
  if (!id || expires <= now) throw new CalendarError('CALENDAR_HOLD_EXPIRED');
  const holdPrincipal = calendarReviewHoldPrincipal(principal);
  assertCalendarLiveHoldQuota(context, scopeId, holdPrincipal, now);
  calendarBudget(context, 'holds');
  const i = choice.interval;
  const change = context.db.createStrict('calendar_holds', { id, scope_id: scopeId, principal: holdPrincipal, created_by: createdBy, created_ms: now,
    revision: 1, start_at: i.startAt, end_at: i.endAt, start_ms: i.startMs, end_ms: i.endMs, time_zone: i.timeZone,
    buffer_before: i.bufferBeforeMinutes, buffer_after: i.bufferAfterMinutes, occupied_start_ms: i.occupiedStartMs, occupied_end_ms: i.occupiedEndMs,
    status: 'held', expires_ms: expires, appointment_id: null });
  bindCalendarHoldType(context, scopeId, id, choice.appointmentType);
  if (participants) bindCalendarHoldParticipants(context, scopeId, id, participants);
  choice.resourceIds.forEach((resourceId, index) => context.db.createStrict('_calendar_hold_reservations', {
    id: holdReservationId(scopeId, id, resourceId), scope_id: scopeId, hold_id: id, resource_id: resourceId,
    resource_revision: choice.revisions[index]!, occupied_start_ms: i.occupiedStartMs, occupied_end_ms: i.occupiedEndMs, expires_ms: expires, active: 1 }));
  appendCalendarSemanticAudit(context, 'hold.acquired', change, { revision: 1, resourceCount: choice.resourceIds.length, status: 'held' });
  source(context, scopeId, principal, request, 'hold.acquired', id, 1);
}
export function settleReviewHold(context: Writer, scopeId: string, principal: string, request: BookingRequest, appointmentId?: string) {
  const { holdId: id, choice } = request;
  if (!id) return;
  const hold = context.db.get('calendar_holds', id);
  if (!hold || hold.principal !== calendarReviewHoldPrincipal(principal) || hold.scope_id !== scopeId || hold.status !== 'held' || hold.revision !== 1
    || typeof hold.expires_ms !== 'number' || hold.expires_ms <= calendarNow()) throw new CalendarError('CALENDAR_HOLD_STALE');
  const status = appointmentId ? 'confirmed' : 'released';
  const change = context.db.update('calendar_holds', id, { status, appointment_id: appointmentId ?? null, revision: 2 });
  for (const resourceId of choice.resourceIds) {
    const reservation = holdReservationId(scopeId, id, resourceId);
    if (context.db.get('_calendar_hold_reservations', reservation)?.active !== 1) throw new CalendarError('CALENDAR_HOLD_STALE');
    context.db.update('_calendar_hold_reservations', reservation, { active: 0 });
  }
  appendCalendarSemanticAudit(context, appointmentId ? 'hold.confirmed' : 'hold.released', change, { revision: 2, resourceCount: choice.resourceIds.length, status });
  if (!appointmentId) source(context, scopeId, principal, request, 'hold.released', id, 2);
}
export function commitBooking(context: Writer, scopeId: string, principal: string, request: BookingRequest) {
  const { createdBy, participants } = attribution(request), { choice } = request;
  const id = calendarHash(['self-booking.appointment.v1', scopeId, principal, request.requestId]);
  if (context.db.get('calendar_appointments', id)) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
  persistAuthorizedCalendarAppointment(context, scopeId, createdBy, id, choice.appointmentType.label, choice.resourceIds, choice.interval,
    { now: calendarNow(), appointmentType: choice.appointmentType, ...(participants ? { participants } : {}), exceptHoldId: request.holdId });
  settleReviewHold(context, scopeId, principal, request, id);
  source(context, scopeId, principal, request, 'appointment.created', id, 1);
}
