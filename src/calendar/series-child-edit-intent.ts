/** Private authored editOne facts, never authority or an admitted booking. */
import { normalizeCalendarAppointmentTimeIntent, type CalendarExplicitTimedIntervalInput } from './appointment-time-input';
import { calendarAppointmentTypeReference } from './appointment-type-bindings';
import type { CalendarBookingCandidate } from './booking-admission';
import { CalendarError } from './error';
import { calendarHumanRequestId } from './human-request-key';
import { calendarLifecycleReason } from './lifecycle-model';
import { CALENDAR_PARTICIPANT_LIMIT, calendarParticipantReferences } from './participants-validation';
import type { CalendarSeriesAuthoringLimits, CalendarTimedSeriesTemplate } from './series-authoring';
import { normalizeCalendarTimedInterval } from './time';
import { calendarHash, calendarInteger, calendarKey, calendarRecord, calendarScope, calendarText, calendarValue } from './validation';
import { calendarVisitInput } from './visit-bindings';

export interface CalendarSeriesChildEditContext {
  readonly scopeId: string;
  readonly principal: string;
  readonly requestId: string;
}

type ReplacementTemplate = Omit<CalendarTimedSeriesTemplate, 'bufferBeforeMinutes' | 'bufferAfterMinutes'>;
interface EditTarget {
  readonly appointmentId: string;
  /** Logical child revision only. Other selected-head/CAS facts come from storage. */
  readonly expectedChildRevision: number;
}
export interface CalendarSeriesChildReplaceIntent extends EditTarget {
  readonly operation: 'replace';
  readonly template: ReplacementTemplate;
  readonly interval: CalendarExplicitTimedIntervalInput;
}
export interface CalendarSeriesChildCancelIntent extends EditTarget {
  readonly operation: 'cancel';
  readonly reason?: string;
}
export type CalendarSeriesChildEditIntent = CalendarSeriesChildReplaceIntent | CalendarSeriesChildCancelIntent;
export interface CalendarSeriesChildEditRequest extends CalendarSeriesChildEditContext {
  readonly receiptId: string;
  readonly intentDigest: string;
  readonly intent: CalendarSeriesChildEditIntent;
}

export interface CalendarSeriesChildReplacementCandidate {
  readonly booking: CalendarBookingCandidate;
  readonly title: ReplacementTemplate['title'];
  readonly participants: ReplacementTemplate['participants'];
}

// Fixed v1 input/physical bounds, not the mutable fresh admission policy.
const MAX_RESOURCES = 16;
const TARGET_FIELDS = ['operation', 'appointmentId', 'expectedChildRevision'] as const;
const TEMPLATE_FIELDS = ['resourceIds', 'title', 'appointmentType', 'visit', 'participants'] as const;
const CONTEXT_FIELDS = ['scopeId', 'principal', 'requestId'] as const;
function invalid(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }

/** Freeze only newly constructed data whose input has already been detached. */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Bounded, complete, replayable authored intent. No Intl zone resolution,
 * recurrence engine, eligibility, resource/participant policy or catalog reads.
 */
export function normalizeCalendarSeriesChildEditIntent(input: unknown): CalendarSeriesChildEditIntent {
  const r = calendarRecord(calendarValue(input));
  const target = { appointmentId: calendarKey(r.appointmentId), expectedChildRevision: calendarInteger(r.expectedChildRevision, 1) };
  if (r.operation === 'cancel') {
    calendarRecord(r, [...TARGET_FIELDS, 'reason']);
    const reason = calendarLifecycleReason(r.reason);
    return Object.freeze({ operation: r.operation, ...target, ...(reason === null ? {} : { reason }) });
  }
  if (r.operation !== 'replace') return invalid();
  calendarRecord(r, [...TARGET_FIELDS, 'template', 'interval']);
  const t = calendarRecord(r.template, TEMPLATE_FIELDS);
  if (TEMPLATE_FIELDS.some(field => !Object.hasOwn(t, field)) || !Array.isArray(t.resourceIds)
    || t.resourceIds.length === 0 || t.resourceIds.length > MAX_RESOURCES) return invalid();
  const resourceIds = t.resourceIds.map(id => calendarKey(id)).sort();
  if (new Set(resourceIds).size !== resourceIds.length) return invalid();
  const appointmentType = t.appointmentType === null ? null : calendarAppointmentTypeReference(t.appointmentType);
  const visit = t.visit === null ? null : calendarVisitInput(t.visit);
  if (appointmentType === undefined || visit === undefined) return invalid();
  const participants = calendarParticipantReferences(t.participants);
  const interval = normalizeCalendarAppointmentTimeIntent(r.interval);
  if (interval.kind !== 'timed-v1') return invalid();
  return freeze({ operation: r.operation, ...target, interval,
    template: { resourceIds, title: calendarText(t.title, 512), appointmentType, visit, participants } });
}

/** Use a package-owned reader of the live, admitted request context. The
 * untrusted body supplies neither a human namespace nor any authority facts.
 * This prepares an original-key lookup, not current-target authorization.
 */
export function normalizeCalendarSeriesChildEditRequest(input: unknown,
  readContext: () => CalendarSeriesChildEditContext): CalendarSeriesChildEditRequest {
  const intent = normalizeCalendarSeriesChildEditIntent(input);
  const r = calendarRecord(readContext(), CONTEXT_FIELDS);
  const scopeId = calendarScope(r.scopeId), principal = calendarText(r.principal, 256), requestId = calendarKey(r.requestId);
  return Object.freeze({ scopeId, principal, requestId, receiptId: calendarHumanRequestId(scopeId, principal, requestId),
    intentDigest: calendarHash([`series.child.editOne.${intent.operation}.v1`, intent]), intent });
}

/** Fresh replace only, after original-key reconciliation and target admission.
 * Derives the booking interval from authored facts; callers cannot supply
 * normalized UTC milliseconds, occupied bounds, or accepted binding snapshots.
 * Current authority, policy, participant and overlap checks remain separate.
 */
export function normalizeCalendarSeriesChildReplacementCandidate(intent: CalendarSeriesChildReplaceIntent,
  limits: CalendarSeriesAuthoringLimits): CalendarSeriesChildReplacementCandidate {
  const normalized = normalizeCalendarSeriesChildEditIntent(intent);
  if (normalized.operation !== 'replace') return invalid();
  const { template, interval: { kind: _kind, ...authoredInterval } } = normalized;
  let maxResources: number, maxParticipants: number;
  try {
    const r = calendarRecord(limits, ['maxResources', 'maxParticipants']);
    maxResources = calendarInteger(r.maxResources, 1, MAX_RESOURCES);
    maxParticipants = calendarInteger(r.maxParticipants, 1, CALENDAR_PARTICIPANT_LIMIT);
  } catch { throw new CalendarError('CALENDAR_CONFIG_INVALID'); }
  if (template.resourceIds.length > maxResources || template.participants.length > maxParticipants) return invalid();
  const booking = Object.freeze({ resourceIds: template.resourceIds, interval: normalizeCalendarTimedInterval(authoredInterval),
    ...(template.appointmentType === null ? {} : { appointmentType: template.appointmentType }), ...(template.visit === null ? {} : { visit: template.visit }) });
  return Object.freeze({ booking, title: template.title, participants: template.participants });
}
