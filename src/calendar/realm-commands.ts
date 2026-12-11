/** Short synchronous tracked commands. SQLite owns all-resource conflict decisions and rollback. */
import { clearCalendarArrival } from './clinical';
import type { DatabaseWriteCommandContext } from '../databases/database-realm';
import type { CalendarActor, CalendarAppointmentTypeSnapshot, CalendarCommandReceipt, CalendarGrant, CalendarParticipantReference, CalendarVisitInput } from './contracts';
import { CalendarError, calendarCommand } from './error';
import { appointmentResources, calendarActor, calendarAppointment, calendarBudget, calendarIntent, calendarResource, calendarRevision,
  grantId, nextCalendarRevision, requireCalendarRight, reservationId } from './realm-model';
import { normalizeCalendarTimedInterval, normalizeCalendarTimeZone, type CalendarTimedInterval } from './time';
import { calendarInteger, calendarKey, calendarRecord, calendarScope, calendarText, calendarValue } from './validation';
import { calendarSelection } from './realm-model';
import { appendCalendarSemanticAudit } from './semantic-audit';
import { admitCalendarBookingCandidate } from './booking-admission';
import { assertCalendarLifecycleReason, bindCalendarAppointmentLifecycle, calendarLifecycleReason, currentCalendarAppointmentLifecycle,
  currentCalendarLifecyclePolicy, effectiveCalendarAppointmentStatus, isCalendarLifecycleTerminal } from './lifecycle-model';
import { bindCalendarAppointmentType, calendarAppointmentTypeAtRevision, calendarAppointmentTypeReference,
  assertCalendarTypePolicy, calendarCurrentAppointmentType, normalizeCalendarTypedBooking, normalizeCalendarTypedIntentInterval, sameCalendarAppointmentType } from './appointment-type-bindings';
import { assertCalendarVisitPolicy, bindCalendarAppointmentVisit, calendarAppointmentVisitAtRevision,
  calendarCurrentAppointmentVisit, calendarVisitInput, sameCalendarVisit } from './visit-bindings';
import { bindCalendarAppointmentParticipants, calendarParticipantReferences, requireCalendarParticipantManager } from './participant-bindings';
import { replaceCalendarAppointmentResourceCurrent } from './appointment-resource-bindings';
import { initializeCalendarResourceLocationPolicy } from './location-policies';
import { normalizeCalendarAppointmentTimeIntent } from './appointment-time-input';
import { bindCalendarAppointmentTime, calendarCurrentAppointmentTime, calendarAppointmentTimeFields,
  requireCalendarAppointmentTimeStorage, resolveCalendarAppointmentTimeIntent, type CalendarAppointmentTimeFact } from './appointment-time-bindings';
import { CALENDAR_APPOINTMENT_CREATE_FIELDS, normalizeCalendarAppointmentCreate, prepareNormalizedCalendarAppointmentCreate, type CalendarPreparedAppointment } from './appointment-preparation';
import { normalizeCalendarAppointmentOverride } from './override-model';
import { admitCalendarAppointmentOverride, finishCalendarAppointmentOverride, assertCalendarOverrideReviewAuthority } from './overrides';
import type { CalendarAppointmentOverlapAllowance } from './occupancy';

function owner(context: DatabaseWriteCommandContext, scopeId: string): void {
  if (context.db.get('_calendar_owner', 'application')?.scope_id !== scopeId) throw new CalendarError('CALENDAR_STATE_INVALID');
}
function receipt(requestId: string, operation: CalendarCommandReceipt['operation'], id: string, revision: number, changed = true): CalendarCommandReceipt {
  return { requestId, operation, id, revision, changed };
}
function intervalFields(interval: CalendarTimedInterval) {
  return { start_at: interval.startAt, end_at: interval.endAt, start_ms: interval.startMs, end_ms: interval.endMs, time_zone: interval.timeZone,
    buffer_before: interval.bufferBeforeMinutes, buffer_after: interval.bufferAfterMinutes, occupied_start_ms: interval.occupiedStartMs, occupied_end_ms: interval.occupiedEndMs };
}
export function bindCalendarOwner(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['ownerId', 'scopeId']), ownerId = calendarKey(r.ownerId), scopeId = calendarScope(r.scopeId);
    const prior = context.db.get('_calendar_owner', 'application');
    if (prior && (prior.owner_id !== ownerId || prior.scope_id !== scopeId)) throw new CalendarError('CALENDAR_STATE_INVALID');
    if (!prior) context.db.createStrict('_calendar_owner', { id: 'application', owner_id: ownerId, scope_id: scopeId });
    return { bound: true };
  });
}
export function createCalendarResource(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['actor', 'requestId', 'id', 'label', 'kind', 'ownerId', 'timeZone']), actor = calendarActor(r.actor);
    owner(context, actor.scopeId);
    const id = calendarKey(r.id), label = calendarText(r.label, 256), timeZone = normalizeCalendarTimeZone(r.timeZone);
    const ownerId = r.ownerId === null ? null : calendarKey(r.ownerId);
    if (!['person', 'room', 'equipment'].includes(r.kind as string)) throw new CalendarError('CALENDAR_INPUT_INVALID');
    if (!actor.manageAll && !(actor.createOwn && r.kind === 'person' && ownerId === actor.userId)) throw new CalendarError('CALENDAR_FORBIDDEN');
    return calendarIntent(context, actor, r.requestId, ['resource.create', id, label, r.kind, ownerId, timeZone], 'resource', 'manage', requestId => {
      if (context.db.get('calendar_resources', id)) {
        requireCalendarRight(context, actor, calendarResource(context, actor, id), 'manage');
        throw new CalendarError('CALENDAR_INTENT_CONFLICT');
      }
      calendarBudget(context, 'resources');
      const change = context.db.createStrict('calendar_resources', { id, scope_id: actor.scopeId, label, kind: String(r.kind), owner_id: ownerId, time_zone: timeZone, revision: 1, active: 1 });
      initializeCalendarResourceLocationPolicy(context, actor.scopeId, id);
      appendCalendarSemanticAudit(context, 'resource.created', change, { revision: 1 });
      return receipt(requestId, 'resource.created', id, 1);
    });
  });
}
export function changeCalendarGrant(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['actor', 'requestId', 'id', 'expectedRevision', 'userId', 'grants']), actor = calendarActor(r.actor);
    owner(context, actor.scopeId);
    const row = calendarResource(context, actor, r.id); requireCalendarRight(context, actor, row, 'manage');
    const userId = calendarKey(r.userId), expectedRevision = calendarInteger(r.expectedRevision, 1), values = calendarValue(r.grants);
    if (!Array.isArray(values) || values.length > 4 || values.some(value => !['busy', 'details', 'book', 'manage'].includes(value as string)) || new Set(values).size !== values.length) throw new CalendarError('CALENDAR_INPUT_INVALID');
    const grants = (values as CalendarGrant[]).slice().sort();
    return calendarIntent(context, actor, r.requestId, ['resource.grant', row.id, expectedRevision, userId, grants], 'resource', 'manage', requestId => {
      calendarRevision(row, expectedRevision);
      const id = grantId(actor.scopeId, row.id, userId), prior = context.db.get('_calendar_grants', id);
      const next = { busy: grants.includes('busy') ? 1 : 0, details: grants.includes('details') ? 1 : 0, book: grants.includes('book') ? 1 : 0, manage: grants.includes('manage') ? 1 : 0 };
      if (Object.entries(next).every(([key, value]) => (prior?.[key] ?? 0) === value)) return receipt(requestId, 'resource.grant-changed', row.id, row.revision, false);
      if (prior) context.db.update('_calendar_grants', id, next);
      else context.db.createStrict('_calendar_grants', { id, scope_id: actor.scopeId, resource_id: row.id, user_id: userId, ...next });
      const revision = nextCalendarRevision(row.revision), change = context.db.update('calendar_resources', row.id, { revision });
      appendCalendarSemanticAudit(context, 'resource.grant-changed', change, { revision });
      return receipt(requestId, 'resource.grant-changed', row.id, revision);
    });
  });
}
export function createCalendarAppointment(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['actor', 'requestId', 'id', 'override', ...CALENDAR_APPOINTMENT_CREATE_FIELDS]), actor = calendarActor(r.actor);
    const value = normalizeCalendarAppointmentCreate(context, actor, r.id,
      Object.fromEntries(CALENDAR_APPOINTMENT_CREATE_FIELDS.filter(field => Object.hasOwn(r, field)).map(field => [field, r[field]])));
    const override = Object.hasOwn(r, 'override') ? normalizeCalendarAppointmentOverride(r.override) : undefined;
    return calendarIntent(context, actor, r.requestId, override ? ['appointment.create.override.v1', value.intent, override] : value.intent, 'appointment', 'book', requestId => {
      if (override) assertCalendarOverrideReviewAuthority(context, actor, value.resourceIds);
      const p = prepareNormalizedCalendarAppointmentCreate(context, actor, value);
      const allowance = override ? admitCalendarAppointmentOverride(context, actor, requestId, p, override) : undefined;
      commitCalendarAppointment(context, actor, p.id, p.title, p.resourceIds, p.interval, { appointmentType: p.appointmentType,
        visit: p.visit, participants: p.participants, ...(value.source ? { timeFact: p.fact } : {}),
        ...(allowance ? { overrideAllowance: allowance, overrideRequestId: requestId } : {}) });
      return receipt(requestId, 'appointment.created', p.id, 1);
    });
  });
}
/** Internal canonical writer shared with hold confirmation, always inside the caller's realm transaction. */
export function commitCalendarAppointment(context: DatabaseWriteCommandContext, actor: CalendarActor, id: string, title: string,
  resourceIds: readonly string[], interval: CalendarTimedInterval, options?: { readonly now?: number; readonly exceptHoldId?: string; readonly appointmentType?: CalendarAppointmentTypeSnapshot; readonly visit?: CalendarVisitInput; readonly participants?: readonly CalendarParticipantReference[]; readonly timeFact?: CalendarAppointmentTimeFact;
    readonly overrideAllowance?: CalendarAppointmentOverlapAllowance; readonly overrideRequestId?: string }): void {
  if (options?.participants !== undefined) requireCalendarParticipantManager(actor);
  if (options?.timeFact) requireCalendarAppointmentTimeStorage(context);
  if (options?.timeFact?.kind === 'all-day-local-v1' && (options.appointmentType || options.exceptHoldId !== undefined)) throw new CalendarError('CALENDAR_TYPE_CONFLICT');
  if (context.db.get('calendar_appointments', id)) {
    calendarAppointment(context, actor, id, 'book');
    throw new CalendarError('CALENDAR_INTENT_CONFLICT');
  }
  for (const resourceId of resourceIds) {
    const resource = calendarResource(context, actor, resourceId); requireCalendarRight(context, actor, resource, 'book');
    if (!resource.active) throw new CalendarError('CALENDAR_FORBIDDEN');
  }
  persistAuthorizedCalendarAppointment(context, actor.scopeId, actor.userId, id, title, resourceIds, interval, options, actor);
}
/** Private writer only, after either full object rights or the signed one-slot
 * booking policy decision. No grant or override is inferred from attribution. */
export function persistAuthorizedCalendarAppointment(context: DatabaseWriteCommandContext, scopeId: string, createdBy: string, id: string,
  title: string, resourceIds: readonly string[], interval: CalendarTimedInterval, options?: Parameters<typeof commitCalendarAppointment>[6],
  overrideActor?: CalendarActor): void {
  const { visit } = admitCalendarBookingCandidate(context, scopeId,
    { resourceIds, interval, appointmentType: options?.appointmentType, visit: options?.visit },
    { type: true, visit: true, availabilityResourceIds: resourceIds,
      occupancy: { except: options?.exceptHoldId === undefined ? undefined : { kind: 'hold', id: options.exceptHoldId }, now: options?.now } }, options?.overrideAllowance);
  calendarBudget(context, 'appointments');
  const change = context.db.createStrict('calendar_appointments', { id, scope_id: scopeId, title,
    ...(options?.timeFact ? calendarAppointmentTimeFields(options.timeFact) : intervalFields(interval)), status: 'confirmed', revision: 1, created_by: createdBy });
  if (options?.appointmentType) bindCalendarAppointmentType(context, scopeId, id, 1, options.appointmentType);
  if (visit) bindCalendarAppointmentVisit(context, scopeId, id, 1, visit);
  if (options?.participants !== undefined) bindCalendarAppointmentParticipants(context, scopeId, id, 1, options.participants);
  for (const resourceId of resourceIds) context.db.createStrict('_calendar_reservations', { id: reservationId(scopeId, id, resourceId), scope_id: scopeId,
    appointment_id: id, resource_id: resourceId, occupied_start_ms: interval.occupiedStartMs, occupied_end_ms: interval.occupiedEndMs, active: 1 });
  replaceCalendarAppointmentResourceCurrent(context, scopeId, id, 1, resourceIds);
  if (options?.timeFact) bindCalendarAppointmentTime(context, scopeId, id, 1, options.timeFact);
  if (options?.overrideAllowance) {
    if (!overrideActor || !options.overrideRequestId || options.exceptHoldId !== undefined) throw new CalendarError('CALENDAR_STATE_INVALID');
    finishCalendarAppointmentOverride(context, overrideActor, options.overrideRequestId, id, 1);
  }
  appendCalendarSemanticAudit(context, 'appointment.created', change, { revision: 1, resourceCount: resourceIds.length, status: 'confirmed', ...(visit ? { visitMode: visit.mode } : {}),
    ...(options?.participants !== undefined ? { participantCount: options.participants.length } : {}),
    ...(options?.overrideAllowance ? { overrideCategory: 'appointment-overlap' as const, overridePolicy: 'appointment-overlap-v1' as const, reasonPresent: true } : {}) });
}
export function rescheduleCalendarAppointment(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['actor', 'requestId', 'id', 'expectedRevision', 'startAt', 'endAt', 'timeZone', 'bufferBeforeMinutes', 'bufferAfterMinutes', 'appointmentType', 'visit']), actor = calendarActor(r.actor);
    owner(context, actor.scopeId);
    const { row, resourceIds } = calendarAppointment(context, actor, r.id, 'manage'), expectedRevision = calendarInteger(r.expectedRevision, 1);
    const priorType = calendarAppointmentTypeAtRevision(context, actor.scopeId, row.id, expectedRevision);
    const typeRef = r.appointmentType === undefined ? priorType : r.appointmentType === null ? undefined : calendarAppointmentTypeReference(r.appointmentType);
    const priorVisit = calendarAppointmentVisitAtRevision(context, actor.scopeId, row.id, expectedRevision);
    const visitRef = r.visit === undefined ? priorVisit : r.visit === null ? undefined : calendarVisitInput(r.visit);
    // Rescheduling preserves the explicit-occupancy API, including both required buffers.
    calendarInteger(r.bufferBeforeMinutes, 0, 1_440); calendarInteger(r.bufferAfterMinutes, 0, 1_440);
    const interval = normalizeCalendarTimedInterval({ startAt: r.startAt, endAt: r.endAt, timeZone: r.timeZone,
      bufferBeforeMinutes: r.bufferBeforeMinutes, bufferAfterMinutes: r.bufferAfterMinutes });
    const intent: unknown[] = priorVisit || r.visit !== undefined
      ? ['appointment.reschedule.visit.v1', row.id, expectedRevision, normalizeCalendarTypedIntentInterval(r),
        r.appointmentType === undefined ? 'preserve' : r.appointmentType === null ? null : typeRef,
        r.visit === undefined ? 'preserve' : r.visit === null ? null : calendarVisitInput(r.visit)]
      : priorType || r.appointmentType !== undefined
      ? ['appointment.reschedule.typed.v1', row.id, expectedRevision, normalizeCalendarTypedIntentInterval(r), r.appointmentType === undefined ? 'preserve' : r.appointmentType === null ? null : typeRef]
      : ['appointment.reschedule', row.id, expectedRevision, interval];
    return calendarIntent(context, actor, r.requestId, intent, 'appointment', 'manage', requestId => {
      calendarRevision(row, expectedRevision);
      if (isCalendarLifecycleTerminal(effectiveCalendarAppointmentStatus(context, row))) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
      if (calendarCurrentAppointmentTime(context, row).kind !== 'timed-v1') throw new CalendarError('CALENDAR_INPUT_INVALID');
      const currentType = calendarCurrentAppointmentType(context, actor.scopeId, row.id);
      const typeChanged = !sameCalendarAppointmentType(currentType, typeRef);
      const currentVisit = calendarCurrentAppointmentVisit(context, actor.scopeId, row.id), visitChanged = !sameCalendarVisit(currentVisit, visitRef);
      if (!typeChanged && !visitChanged && Object.entries(intervalFields(interval)).every(([key, value]) => row[key] === value)) return receipt(requestId, 'appointment.rescheduled', row.id, row.revision, false);
      for (const id of resourceIds) if (!calendarResource(context, actor, id).active) throw new CalendarError('CALENDAR_FORBIDDEN');
      // A zone-only display correction does not invalidate grandfathered UTC occupancy.
      const occupancyChanged = row.start_ms !== interval.startMs || row.end_ms !== interval.endMs || row.buffer_before !== interval.bufferBeforeMinutes
        || row.buffer_after !== interval.bufferAfterMinutes;
      admitCalendarBookingCandidate(context, actor.scopeId, { resourceIds, interval, appointmentType: typeRef, visit: visitRef },
        { type: occupancyChanged || typeChanged, visit: occupancyChanged || visitChanged,
          availabilityResourceIds: occupancyChanged ? resourceIds : [], occupancy: { except: { kind: 'appointment', id: row.id } } });
      const revision = nextCalendarRevision(row.revision), change = context.db.update('calendar_appointments', row.id, { ...intervalFields(interval), revision });
      if (typeChanged) bindCalendarAppointmentType(context, actor.scopeId, row.id, revision, typeRef);
      if (visitChanged) bindCalendarAppointmentVisit(context, actor.scopeId, row.id, revision, visitRef);
      if (visitChanged || interval.startMs !== row.start_ms) clearCalendarArrival(context, row.id);
      for (const id of resourceIds) context.db.update('_calendar_reservations', reservationId(actor.scopeId, row.id, id), { occupied_start_ms: interval.occupiedStartMs, occupied_end_ms: interval.occupiedEndMs });
      if (row.time_kind !== undefined) bindCalendarAppointmentTime(context, actor.scopeId, row.id, revision, { kind: 'timed-v1', interval });
      appendCalendarSemanticAudit(context, 'appointment.rescheduled', change, { revision, resourceCount: resourceIds.length, status: effectiveCalendarAppointmentStatus(context, row),
        ...(currentVisit || visitRef ? { visitChanged, ...(visitRef ? { visitMode: visitRef.mode } : {}) } : {}) });
      return receipt(requestId, 'appointment.rescheduled', row.id, revision);
    });
  });
}
export function cancelCalendarAppointment(context: DatabaseWriteCommandContext, input: unknown) {
  return calendarCommand(() => {
    const r = calendarRecord(input, ['actor', 'requestId', 'id', 'expectedRevision', 'confirmed', 'reason']), actor = calendarActor(r.actor);
    owner(context, actor.scopeId);
    const { row } = calendarAppointment(context, actor, r.id, 'manage'), expectedRevision = calendarInteger(r.expectedRevision, 1);
    // Declining the dialog is not a command and cannot consume its logical identity or create false evidence.
    if (r.confirmed !== true) throw new CalendarError('CALENDAR_INPUT_INVALID');
    const reason = calendarLifecycleReason(r.reason);
    const intent = r.reason === undefined ? ['appointment.cancel', row.id, expectedRevision] : ['appointment.cancel.reason.v1', row.id, expectedRevision, reason];
    return calendarIntent(context, actor, r.requestId, intent, 'appointment', 'manage', requestId => {
      calendarRevision(row, expectedRevision);
      if (row.status === 'cancelled') return receipt(requestId, 'appointment.cancelled', row.id, row.revision, false);
      if (isCalendarLifecycleTerminal(effectiveCalendarAppointmentStatus(context, row))) throw new CalendarError('CALENDAR_TRANSITION_INVALID');
      const policy = currentCalendarLifecyclePolicy(context, actor.scopeId); assertCalendarLifecycleReason(policy, 'cancelled', reason);
      const revision = nextCalendarRevision(row.revision), change = context.db.update('calendar_appointments', row.id, { status: 'cancelled', revision });
      const extendedFact = reason !== null || policy.revision > 1 || !!currentCalendarAppointmentLifecycle(context, actor.scopeId, row.id);
      if (extendedFact) bindCalendarAppointmentLifecycle(context, actor.scopeId, row.id, revision, 'cancelled', policy.revision, reason);
      for (const id of appointmentResources(context, actor, row.id)) context.db.update('_calendar_reservations', reservationId(actor.scopeId, row.id, id), { active: 0 });
      appendCalendarSemanticAudit(context, 'appointment.cancelled', change, { revision, status: 'cancelled', ...(extendedFact ? { policyRevision: policy.revision, reasonPresent: reason !== null } : {}) });
      return receipt(requestId, 'appointment.cancelled', row.id, revision);
    });
  });
}
