/** Exact private editOne carrier facts, not a public request or a session. */
import type { CalendarActor, CalendarParticipantReference } from './contracts';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import type { CalendarSeriesOwnerAttachmentTransition } from './series-owner-attachment';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import { calendarParticipantReferences } from './participants-validation';
import { calendarActor } from './realm-model';
import { normalizeCalendarSeriesChildEditRequest, type CalendarSeriesChildEditRequest } from './series-child-edit-intent';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord, calendarScope } from './validation';

export const CALENDAR_SERIES_CHILD_EDIT_COMMAND = 'calendar.series.child.editOne';
export const CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT = 'calendar.series.child.editPreflight';
export const CALENDAR_SERIES_CHILD_EDIT_RECEIPT = 'calendar.series.child.editReceipt';

export type CalendarSeriesChildEditLimits = Readonly<{ maxResources: number; maxParticipants: number }>;
export interface CalendarSeriesChildEditWitness {
  readonly digest: string;
  /** Null for withdrawal: it neither creates a booking nor renews a grant. */
  readonly policyGeneration: string | null;
  readonly addedParticipants: readonly CalendarParticipantReference[];
}
export interface CalendarSeriesChildEditFrame {
  readonly actor: CalendarActor;
  readonly owner: CalendarOwnerRecord;
  readonly request: CalendarSeriesChildEditRequest;
  readonly limits: CalendarSeriesChildEditLimits;
  readonly witness: CalendarSeriesChildEditWitness;
  readonly ownerTransition?: CalendarSeriesOwnerAttachmentTransition;
}
export function calendarSeriesChildEditHash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new CalendarError('CALENDAR_FORBIDDEN');
  return value;
}
export function calendarSeriesChildEditOwner(value: unknown, actor: CalendarActor): CalendarOwnerRecord {
  const row = calendarRecord(value, ['id', 'scope_id', 'owner_id', 'root_hash', 'realm_fingerprint', 'established']);
  const scope = calendarScope(row.scope_id), root = calendarSeriesChildEditHash(row.root_hash);
  if (scope !== actor.scopeId || row.id !== 'calendar:' + calendarHash(scope) || row.established !== 1
    || typeof row.realm_fingerprint !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(row.realm_fingerprint)) throw new CalendarError('CALENDAR_FORBIDDEN');
  return Object.freeze({ id: row.id, scope_id: scope, owner_id: calendarKey(row.owner_id), root_hash: root,
    realm_fingerprint: row.realm_fingerprint, established: 1 });
}
export function calendarSeriesChildEditLimits(value: unknown): CalendarSeriesChildEditLimits {
  const limits = calendarRecord(value, ['maxResources', 'maxParticipants']);
  return Object.freeze({ maxResources: calendarInteger(limits.maxResources, 1, 16), maxParticipants: calendarInteger(limits.maxParticipants, 1, 100) });
}
export function calendarSeriesChildEditWireWitness(value: unknown): CalendarSeriesChildEditWitness {
  const witness = calendarRecord(value, ['digest', 'policyGeneration', 'addedParticipants']);
  const addedParticipants = Object.freeze(calendarParticipantReferences(witness.addedParticipants).map(ref => Object.freeze(ref)));
  return Object.freeze({ digest: calendarSeriesChildEditHash(witness.digest), addedParticipants,
    policyGeneration: witness.policyGeneration === null ? null : calendarSeriesChildEditHash(witness.policyGeneration) });
}
/** Wire-level identity check. The fixed successor separately verifies the
 * exact migration family, transition ID, binding and selected-view lineage. */
export function calendarSeriesChildEditWireTransition(value: unknown, actor: CalendarActor, owner: CalendarOwnerRecord): CalendarSeriesOwnerAttachmentTransition {
  const detached = cloneDatabaseSerializableValue(value);
  const t = calendarRecord(detached, ['kind', 'transitionId', 'predecessor', 'successor', 'binding', 'status', 'preparedMs', 'appliedMs']);
  if (t.kind !== 'calendar.series.owner-continuity.022-to-024.v1' || t.status !== 'applied'
    || calendarJson(calendarSeriesChildEditOwner(t.successor, actor)) !== calendarJson(owner)) throw new CalendarError('CALENDAR_FORBIDDEN');
  const predecessor = calendarSeriesChildEditOwner(t.predecessor, actor);
  if (predecessor.id !== owner.id || predecessor.owner_id !== owner.owner_id || predecessor.root_hash !== owner.root_hash
    || predecessor.realm_fingerprint === owner.realm_fingerprint) throw new CalendarError('CALENDAR_FORBIDDEN');
  calendarSeriesChildEditHash(t.transitionId);
  calendarInteger(t.preparedMs); calendarInteger(t.appliedMs);
  const b = calendarRecord(t.binding, ['databaseRef', 'realmName', 'instanceId', 'fileIdentity']);
  calendarSeriesChildEditHash(b.databaseRef); calendarKey(b.realmName); calendarKey(b.instanceId);
  const physical = calendarRecord(b.fileIdentity, ['device', 'inode']);
  if ([physical.device, physical.inode].some(v => typeof v !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(v))) throw new CalendarError('CALENDAR_FORBIDDEN');
  return detached as unknown as CalendarSeriesOwnerAttachmentTransition;
}
export function decodeCalendarSeriesChildEditFrame(value: unknown): CalendarSeriesChildEditFrame {
  const input = calendarRecord(value, ['actor', 'owner', 'request', 'limits', 'witness', 'ownerTransition']);
  const actor = Object.freeze(calendarActor(input.actor)), owner = calendarSeriesChildEditOwner(input.owner, actor);
  const raw = calendarRecord(input.request, ['scopeId', 'principal', 'requestId', 'receiptId', 'intentDigest', 'intent']);
  const request = normalizeCalendarSeriesChildEditRequest(raw.intent, () => ({ scopeId: actor.scopeId, principal: actor.principal, requestId: calendarKey(raw.requestId) }));
  if (raw.scopeId !== request.scopeId || raw.principal !== request.principal || raw.receiptId !== request.receiptId
    || raw.intentDigest !== request.intentDigest || calendarJson(raw.intent) !== calendarJson(request.intent)) throw new CalendarError('CALENDAR_FORBIDDEN');
  const limits = calendarSeriesChildEditLimits(input.limits), witness = calendarSeriesChildEditWireWitness(input.witness);
  if (request.intent.operation === 'cancel' ? witness.policyGeneration !== null || witness.addedParticipants.length !== 0
    : witness.policyGeneration === null || witness.addedParticipants.length > limits.maxParticipants) throw new CalendarError('CALENDAR_FORBIDDEN');
  return Object.freeze({ actor, owner, request, limits, witness, ...(Object.hasOwn(input, 'ownerTransition')
    ? { ownerTransition: calendarSeriesChildEditWireTransition(input.ownerTransition, actor, owner) } : {}) });
}
