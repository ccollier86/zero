/** Private read-side admission for a single selected occurrence. This is not
 * edit acceptance, authority delegation or a publication. A future writer must
 * rerun the fixed reads in its transaction under current Guardian/SYSTEM and
 * physical-owner fences; this detached snapshot never confers those rights. */
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import type { Row } from '../sync/types';
import type { CalendarActor, CalendarAppointmentTypeSnapshot, CalendarParticipantReference, CalendarVisitSnapshot } from './contracts';
import { admitCalendarBookingCandidate, type CalendarBookingCandidate } from './booking-admission';
import { createCalendarReadContext } from './calendar-read-store';
import { CalendarError } from './error';
import { assertCalendarLifecycleReason, readCalendarLifecyclePolicyValue } from './lifecycle-model';
import { requireCalendarParticipantManager } from './participant-bindings';
import { readCalendarResourceForRight } from './realm-queries';
import { calendarHumanRequestId } from './human-request-key';
import { CALENDAR_SERIES_CHILD_TABLES as t } from './realm-series-children-migration';
import { calendarInteger, calendarHash, calendarJson, calendarKey } from './validation';
import { calendarNow } from './hold-time';
import { readCalendarSeriesChildTarget, type CalendarSelectedSeriesChild } from './series-child-reader';
import { readCalendarSelectedSeriesOccupancy } from './series-children-occupancy';
import type { CalendarSeriesOccupancyInput } from './series-occupancy';
import { normalizeCalendarSeriesChildReplacementCandidate, type CalendarSeriesChildEditRequest } from './series-child-edit-intent';

interface ResourcePin { readonly id: string; readonly revision: number }
interface OldMember extends ResourcePin { readonly rowId: string }
interface SelectedBase {
  readonly child: CalendarSelectedSeriesChild;
  readonly headId: string;
  readonly oldMembers: readonly OldMember[];
  readonly oldSelectionDigest: string;
}
interface Variant {
  readonly booking: CalendarBookingCandidate;
  readonly title: string;
  readonly participants: readonly CalendarParticipantReference[];
  readonly admittedType: CalendarAppointmentTypeSnapshot | null;
  readonly admittedVisit: CalendarVisitSnapshot | null;
}
export type CalendarSeriesChildEditAdmission = Readonly<SelectedBase & {
  readonly request: CalendarSeriesChildEditRequest;
  readonly initiatingUserId: string;
} & (
  | { readonly kind: 'no-change' }
  | { readonly kind: 'replace'; readonly variant: Variant; readonly resources: readonly ResourcePin[];
      readonly addedParticipants: readonly CalendarParticipantReference[] }
  | { readonly kind: 'cancel'; readonly variant: Variant; readonly lifecyclePolicyRevision: number;
      readonly reason: string | null }
)>;

function state(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function detached<T>(value: T): T { return cloneDatabaseSerializableValue(value) as T; }

function currentBase(context: DatabaseReadQueryContext, actor: CalendarActor, appointmentId: string): SelectedBase {
  // Existing selected reader authorizes EVERY old resource (including inactive
  // ones) before resolving private facts, stale revisions or terminal state.
  const child = readCalendarSeriesChildTarget(context, actor, appointmentId, 'manage');
  const head = context.database.query<Row>(`SELECT id,binding_digest FROM ${t.heads} WHERE scope_id=? AND view_id=?
    AND appointment_id=? AND version_id=? AND selection_revision=? LIMIT 1`).get(actor.scopeId, child.viewId, appointmentId, child.versionId, child.selectionRevision);
  if (!head || typeof head.binding_digest !== 'string' || !/^[a-f0-9]{64}$/.test(head.binding_digest)) return state();
  const headId = calendarKey(head.id);
  // Read exactly one bounded selected-membership set, not history or day cells.
  // Use original captured resource revisions, even for a withdrawal after the
  // live resource was reconfigured. They are historical facts, not new grants.
  const rows = context.database.query<Row>(`SELECT id,head_id,resource_id,resource_revision FROM ${t.resources}
    WHERE scope_id=? AND view_id=? AND appointment_id=? AND selection_revision=? AND version_id=?
    ORDER BY resource_id LIMIT 17`).all(actor.scopeId, child.viewId, appointmentId, child.selectionRevision, child.versionId);
  if (rows.length !== child.authorityResourceIds.length || rows.some((row, i) => row.head_id !== headId || row.resource_id !== child.authorityResourceIds[i])) return state();
  const oldMembers = rows.map(row => ({ id: calendarKey(row.resource_id), rowId: calendarKey(row.id), revision: calendarInteger(row.resource_revision, 1) }));
  // Content revision may also advance for unrelated appends. Do not make an
  // unchanged child stale just because another occurrence was materialized.
  const oldSelectionDigest = calendarHash(['calendar.series.child.selection.v1', actor.scopeId, child.ownerId, child.seriesId,
    appointmentId, child.occurrenceId, child.logicalSegmentId, child.nominalKey, child.viewId, child.viewPointerRevision, headId,
    child.versionId, child.versionDigest, child.childRevision, child.selectionRevision, child.childExceptionRevision,
    child.status, child.resourceDigest, head.binding_digest, oldMembers]);
  return { child, headId, oldMembers, oldSelectionDigest };
}

/** Internal planning call, only AFTER the shared original-key lookup has ruled
 * out an existing receipt. Reconciliation never calls this fresh path. The
 * actor must come from the trusted current request, not an HTTP payload. */
export function admitFreshCalendarSeriesChildEdit(context: DatabaseReadQueryContext, actor: CalendarActor,
  request: CalendarSeriesChildEditRequest, limits: { readonly maxResources: number; readonly maxParticipants: number }): CalendarSeriesChildEditAdmission {
  if (!actor.userId || actor.scopeId !== request.scopeId || actor.principal !== request.principal
    || request.receiptId !== calendarHumanRequestId(actor.scopeId, actor.principal, request.requestId)) throw new CalendarError('CALENDAR_FORBIDDEN');
  const { intent } = request, base = currentBase(context, actor, intent.appointmentId), { child } = base;
  const plan = { ...base, request, initiatingUserId: calendarKey(actor.userId) };
  if (child.childRevision !== intent.expectedChildRevision) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
  if (child.status !== 'confirmed') throw new CalendarError('CALENDAR_TRANSITION_INVALID');
  const prior: Variant = { booking: child.booking, title: child.title, participants: child.participants,
    admittedType: child.admittedType, admittedVisit: child.admittedVisit };
  if (intent.operation === 'cancel') {
    // Withdrawal does not reopen time rules, source, catalogs, eligibility,
    // conflicts or active-resource policy. Only current management and the
    // cancellation reason policy matter before the final writer fences.
    const policy = readCalendarLifecyclePolicyValue(context, actor.scopeId), reason = intent.reason ?? null;
    assertCalendarLifecycleReason(policy, 'cancelled', reason);
    return detached({ ...plan, kind: 'cancel', variant: prior, lifecyclePolicyRevision: policy.revision, reason });
  }

  // Complete resulting rights BEFORE time validation, catalog admission or
  // detailed conflict checks. Always resolve the target through current auth.
  const resources = intent.template.resourceIds.map(id => readCalendarResourceForRight(context, actor, id, 'book'));
  const candidate = normalizeCalendarSeriesChildReplacementCandidate(intent, limits);
  const participantsChanged = calendarJson(candidate.participants) !== calendarJson(prior.participants);
  if (participantsChanged) requireCalendarParticipantManager(actor);
  if (!participantsChanged && candidate.title === prior.title && calendarJson(candidate.booking) === calendarJson(prior.booking)) {
    return detached({ ...plan, kind: 'no-change' });
  }
  if (resources.some(resource => resource.active !== 1)) throw new CalendarError('CALENDAR_FORBIDDEN');
  const ordinary = createCalendarReadContext(context), now = calendarNow();
  const selected = Object.freeze({ db: ordinary.db, seriesOccupancy: (input: CalendarSeriesOccupancyInput) => {
    // This exclusion is from the exact authorized selected head, never the
    // caller or an entire series. Other versions, holds and blocks still count.
    return readCalendarSelectedSeriesOccupancy(context, { ...input, excludeVersionIds: [child.versionId] });
  } });
  const admitted = admitCalendarBookingCandidate(selected, actor.scopeId, candidate.booking,
    { type: true, visit: true, availabilityResourceIds: candidate.booking.resourceIds, occupancy: { now } });
  const previousParticipants = new Set(prior.participants.map(ref => ref.userId));
  const addedParticipants = candidate.participants.filter(ref => !previousParticipants.has(ref.userId));
  return detached({ ...plan, kind: 'replace', variant: { ...candidate, admittedType: admitted.appointmentType ?? null, admittedVisit: admitted.visit ?? null },
    resources: resources.map(row => ({ id: row.id, revision: calendarInteger(row.revision, 1) })), addedParticipants });
}

/** Final selected-membership CAS helper for a future canonical transaction.
 * Reauthorization is intentional: a stale captured digest is never authority. */
export function assertCalendarSeriesChildEditSelection(context: DatabaseReadQueryContext, actor: CalendarActor,
  admitted: CalendarSeriesChildEditAdmission): void {
  if (actor.scopeId !== admitted.request.scopeId || actor.principal !== admitted.request.principal
    || actor.userId !== admitted.initiatingUserId) throw new CalendarError('CALENDAR_FORBIDDEN');
  if (currentBase(context, actor, admitted.child.appointmentId).oldSelectionDigest !== admitted.oldSelectionDigest) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
}
