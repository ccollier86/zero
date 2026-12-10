/** Private tracked writer for one selected occurrence. Only the native signed
 * admission (or the in-process qualification seam) can invoke the transaction. */
import { serviceDataScopeKey } from '../auth/service-data-scope';
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { appendDatabaseCommandSourceAudit } from '../databases/database-command-source-audit';
import { cloneDatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Row } from '../sync/types';
import type { CalendarRequestAuthority } from './authority';
import type { CalendarParticipantReference } from './contracts';
import type { CalendarOwnerRecord } from './owner-schema';
import type { CalendarSeriesOwnerAttachmentTransition } from './series-owner-attachment';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { CALENDAR_HUMAN_RECEIPT_FAMILIES, readCalendarHumanKeyClaim } from './human-request-key';
import { CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_TABLE } from './series-horizon-attempt-lineage';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_CHILD_EDIT_TABLES as e } from './realm-series-child-edit-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { calendarActor, nextCalendarRevision } from './realm-model';
import { admitFreshCalendarSeriesChildEdit, type CalendarSeriesChildEditAdmission } from './series-child-edit-admission';
import { normalizeCalendarSeriesChildEditRequest, type CalendarSeriesChildEditRequest } from './series-child-edit-intent';
import { CALENDAR_SERIES_CHILD_MANAGE_TARGET_QUERY, readCalendarSeriesChildManageTarget } from './series-child-reader';
import { CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, CALENDAR_SERIES_CHILD_EDIT_RECEIPT, calendarSeriesChildEditHash, calendarSeriesChildEditLimits,
  calendarSeriesChildEditOwner, calendarSeriesChildEditWireTransition, type CalendarSeriesChildEditFrame, type CalendarSeriesChildEditLimits, type CalendarSeriesChildEditWitness } from './series-child-edit-wire';
import { calendarHash as h, calendarInteger, calendarJson as json, calendarKey, calendarRecord } from './validation';

export const CALENDAR_SERIES_CHILD_EDIT_READ = 'calendar.series.child.editPreparation';
export interface CalendarSeriesChildEditDependencies {
  readonly owner: CalendarOwnerRecord;
  readonly limits: CalendarSeriesChildEditLimits;
  assertOwnerCurrent(owner: CalendarOwnerRecord): void;
  assertReplacementPolicyCurrent(policyGeneration: string): void;
  /** Trusted SYSTEM directory for the exact newly added references, not a client callback. */
  assertParticipantsCurrent?(refs: readonly CalendarParticipantReference[]): void;
}
export interface CalendarSeriesChildEditReceipt {
  readonly operation: 'series.child.replaced' | 'series.child.cancelled';
  readonly requestId: string;
  readonly id: string;
  readonly revision: number;
}
export interface CalendarSeriesChildEditCommand {
  run(context: DatabaseWriteCommandContext): CalendarSeriesChildEditReceipt;
  /** Required at the actual transaction commit, under current Guardian authority. */
  assertCommitCurrent(): void;
}
function fail(code: ConstructorParameters<typeof CalendarError>[0] = 'CALENDAR_STATE_INVALID'): never { throw new CalendarError(code); }
function synchronous(check: () => unknown): void {
  const result = invokeSynchronousAuthCallback(check, { component: 'calendar-series', invariant: 'series-child-edit-guard-is-synchronous',
    message: 'Calendar edit guards must not yield.' });
  if (result !== undefined) return fail('CALENDAR_FORBIDDEN');
}
function required(row: Row | null, scopeId: string): Row {
  if (!row || row.scope_id !== scopeId) return fail();
  return row;
}
/** Fixed readonly handler registered only in the unregistered023 profile. Its
 * query sees the exact tracked writer's transaction, never a second handle. */
export function prepareCalendarSeriesChildEditOnWriter(context: DatabaseReadQueryContext, input: unknown) {
  const body = calendarRecord(input, ['actor', 'requestId', 'edit', 'limits']), actor = calendarActor(body.actor);
  const limits = calendarRecord(body.limits, ['maxResources', 'maxParticipants']);
  const request = normalizeCalendarSeriesChildEditRequest(body.edit, () => ({
    scopeId: actor.scopeId, principal: actor.principal, requestId: calendarKey(body.requestId),
  }));
  return admitFreshCalendarSeriesChildEdit(context, actor, request, {
    maxResources: calendarInteger(limits.maxResources, 1, 16), maxParticipants: calendarInteger(limits.maxParticipants, 1, 100),
  });
}
function receipt(request: CalendarSeriesChildEditRequest, revision: number): CalendarSeriesChildEditReceipt {
  return Object.freeze({ operation: request.intent.operation === 'cancel' ? 'series.child.cancelled' : 'series.child.replaced',
    requestId: request.requestId, id: request.intent.appointmentId, revision });
}
type Lookup = (table: string, id: string) => Row | null;
function claimReplay(get: Lookup, request: CalendarSeriesChildEditRequest, userId: string, accepted: Readonly<Row>): CalendarSeriesChildEditReceipt {
  const scope = request.scopeId, changeId = childChangeId(request.receiptId), batchId = childBatchId(changeId);
  const declaration = required(get(e.declarations, batchId), scope), change = required(get(c.changes, changeId), scope);
  const publication = required(get(c.publications, field(declaration.publication_id)), scope);
  const variant = required(get(c.variants, field(declaration.variant_id)), scope), batch = required(get(c.batches, batchId), scope);
  const grant = required(get(c.grants, field(declaration.grant_id)), scope);
  const op = 'editOne.' + request.intent.operation, revision = nextCalendarRevision(request.intent.expectedChildRevision);
  if (accepted.id !== request.receiptId || accepted.operation !== op || accepted.change_id !== changeId
    || declaration.initiating_user_id !== userId || declaration.intent_digest !== request.intentDigest || declaration.receipt_id !== accepted.id
    || declaration.operation !== op || declaration.change_id !== changeId || declaration.appointment_id !== request.intent.appointmentId
    || accepted.series_id !== declaration.series_id || accepted.view_id !== declaration.view_id
    || change.series_id !== declaration.series_id || change.view_id !== declaration.view_id || change.state !== 'published'
    || change.publication_id !== publication.id || change.last_batch_id !== batchId
    || change.acceptance_receipt_id !== accepted.id || change.intent_digest !== request.intentDigest || change.operation !== op
    || change.grant_id !== grant.id || grant.issuance_receipt_id !== accepted.id || grant.batch_id !== batchId
    || grant.series_id !== declaration.series_id || grant.view_id !== declaration.view_id || grant.old_set_digest !== declaration.old_set_digest
    || variant.change_id !== changeId || variant.grant_id !== grant.id || variant.batch_id !== batchId
    || variant.series_id !== declaration.series_id || variant.version_digest !== declaration.version_digest || variant.child_revision !== revision
    || publication.change_id !== changeId || publication.appointment_id !== request.intent.appointmentId || publication.new_variant_id !== variant.id
    || publication.series_id !== declaration.series_id || publication.view_id !== declaration.view_id
    || publication.new_child_revision !== revision || publication.receipt_id !== batchId
    || batch.series_id !== declaration.series_id || batch.view_id !== declaration.view_id || batch.phase !== 'publish'
    || batch.origin_kind !== 'native22' || batch.change_id !== changeId || batch.input_digest !== request.intentDigest) return fail();
  return receipt(request, revision);
}
const childChangeId = (id: string) => h(['calendar.series.child.editOne.change.v1', id]);
const childBatchId = (id: string) => h(['calendar.series.child.editOne.batch.v1', id]);
export const calendarSeriesChildEditReceiptBatchId = (id: string) => childBatchId(childChangeId(id));
const field = (value: unknown) => calendarKey(value);

const RECEIPT_TABLES = new Set<string>(CALENDAR_HUMAN_RECEIPT_FAMILIES.map(family => family.table));
const CUTOFF_RECEIPTS = '_calendar_series_cutoff_requests';
const readReceiptTable = (table: string, cutoff: boolean, redrive: boolean) =>
  RECEIPT_TABLES.has(table) && (table !== CUTOFF_RECEIPTS || cutoff) && (table !== CALENDAR_SERIES_HORIZON_REDRIVE_RECEIPT_TABLE || redrive);
const EDIT_READ_TABLES = new Set([...RECEIPT_TABLES, '_calendar_owner', 'calendar_series', '_calendar_series_generations',
  '_calendar_series_grants', c.views, e.declarations, c.changes, c.publications, c.variants, c.batches, c.grants]);
function editReadLookup(context: DatabaseReadQueryContext): Lookup {
  return (table, id) => {
    if (!EDIT_READ_TABLES.has(table)) return fail();
    return context.database.query<Row>(`SELECT * FROM "${table}" WHERE id=? LIMIT 1`).get(id);
  };
}
function assertPlacement(get: Lookup, owner: CalendarOwnerRecord): void {
  const placement = get('_calendar_owner', 'application');
  if (!placement || placement.scope_id !== owner.scope_id || placement.owner_id !== owner.owner_id) return fail('CALENDAR_NOT_READY');
}
function originalEditOutcome(get: Lookup, request: CalendarSeriesChildEditRequest, userId: string,
  hasTable: (table: string) => boolean, authorizeTarget: () => void): CalendarSeriesChildEditReceipt | null {
  const prior = readCalendarHumanKeyClaim({ hasTable, get }, request.scopeId, request.principal, request.requestId);
  if (!prior) return null;
  authorizeTarget();
  if (prior.family !== 'series-child' || prior.row.digest !== request.intentDigest) return fail('CALENDAR_INTENT_CONFLICT');
  return claimReplay(get, request, userId, prior.row);
}

type Fresh = Exclude<CalendarSeriesChildEditAdmission, { kind: 'no-change' }>;
type CurrentAttachment = (seriesId: string) => Readonly<Row>;
type ResolveAttachment<C> = (context: C, proof: CalendarSeriesOwnerAttachmentTransition, seriesId: string) => Readonly<Row>;
function currentEditSource(get: Lookup, owner: CalendarOwnerRecord, plan: Fresh, attach?: CurrentAttachment) {
  const scope = owner.scope_id, { child } = plan;
  const view = required(get(c.views, child.viewId), scope), series = required(get('calendar_series', child.seriesId), scope);
  if (series.owner_id !== owner.owner_id || view.owner_id !== owner.owner_id || child.ownerId !== owner.owner_id
    || view.root_hash !== owner.root_hash || series.active_preparation_id !== null) return fail('CALENDAR_NOT_READY');
  let attachmentDigest: string | null = null;
  if (view.realm_fingerprint !== owner.realm_fingerprint) {
    if (!attach) return fail('CALENDAR_NOT_READY');
    const proof = attach(child.seriesId);
    if (proof.id !== view.id || proof.scope_id !== scope || proof.series_id !== child.seriesId || proof.owner_id !== owner.owner_id
      || proof.root_hash !== owner.root_hash || proof.source_publication_id !== view.source_publication_id
      || proof.predecessor_realm_fingerprint !== view.realm_fingerprint || proof.successor_realm_fingerprint !== owner.realm_fingerprint
      || proof.pointer_revision !== child.viewPointerRevision || proof.purpose !== 'editOne') return fail('CALENDAR_NOT_READY');
    // Stable through the first insert and later same-view edits. The selected
    // occurrence's version/root witness already binds the changing facts.
    attachmentDigest = h(['calendar.series.child.owner-attachment.v1', proof.id, proof.transition_id,
      proof.database_ref, proof.instance_id, proof.pointer_revision, proof.view_publication_id, proof.adoption_digest]);
  }
  const generation = required(get('_calendar_series_generations', field(view.generation_id)), scope);
  if (plan.kind === 'replace') {
    const grant = required(get('_calendar_series_grants', field(view.legacy_grant_id)), scope);
    if (series.lifecycle !== 'active' || series.current_grant_id !== grant.id || series.grant_epoch !== grant.issued_epoch
      || grant.series_id !== series.id || grant.generation_id !== generation.id || grant.owner_id !== owner.owner_id
      || grant.authority_digest !== view.legacy_authority_digest) return fail('CALENDAR_POLICY_STALE');
  }
  return { view, series, generation, attachmentDigest };
}
type EditSource = ReturnType<typeof currentEditSource>;
function freshEditWitness(owner: CalendarOwnerRecord, plan: Fresh, { view, generation, attachmentDigest }: EditSource): CalendarSeriesChildEditWitness {
  const policyGeneration = plan.kind === 'replace' ? calendarSeriesChildEditHash(generation.policy_generation) : null;
  const addedParticipants = plan.kind === 'replace' ? plan.addedParticipants : [];
  // Do not make unrelated appended children invalidate this occurrence. Bind
  // the actual selected occurrence, immutable source, policy and admitted facts.
  const digest = h(['calendar.series.child.witness.v1', owner, plan.request.intentDigest, plan.oldSelectionDigest, view.source_publication_id,
    generation.id, policyGeneration, h(plan.variant), plan.kind === 'replace' ? h(plan.resources) : plan.lifecyclePolicyRevision, h(addedParticipants),
    ...(attachmentDigest === null ? [] : [attachmentDigest])]);
  return Object.freeze({ digest, policyGeneration, addedParticipants });
}
export type CalendarSeriesChildEditPreflight = { readonly kind: 'accepted'; readonly receipt: CalendarSeriesChildEditReceipt }
  | { readonly kind: 'fresh'; readonly witness: CalendarSeriesChildEditWitness };
function editRequestFromRead(input: unknown, mode: typeof CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT | typeof CALENDAR_SERIES_CHILD_EDIT_RECEIPT, allowAdoption = false) {
  const r = calendarRecord(input, mode === CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT
    ? ['actor', 'owner', 'requestId', 'edit', 'limits', ...(allowAdoption ? ['ownerTransition'] : [])] : ['actor', 'owner', 'requestId', 'edit']);
  const actor = calendarActor(r.actor), owner = calendarSeriesChildEditOwner(r.owner, actor);
  const request = normalizeCalendarSeriesChildEditRequest(r.edit, () => ({ scopeId: actor.scopeId, principal: actor.principal, requestId: calendarKey(r.requestId) }));
  return { r, actor, owner, request };
}
export function readCalendarSeriesChildEditReceipt(context: DatabaseReadQueryContext, input: unknown, cutoff = false, redrive = false): CalendarSeriesChildEditReceipt | null {
  const { actor, owner, request } = editRequestFromRead(input, CALENDAR_SERIES_CHILD_EDIT_RECEIPT);
  const get = editReadLookup(context); assertPlacement(get, owner);
  return originalEditOutcome(get, request, actor.userId, table => readReceiptTable(table, cutoff, redrive), () => {
    readCalendarSeriesChildManageTarget(context, { actor, id: request.intent.appointmentId });
  });
}
export function preflightCalendarSeriesChildEdit(context: DatabaseReadQueryContext, input: unknown,
  inspectAttachment?: ResolveAttachment<DatabaseReadQueryContext>, cutoff = false, redrive = false): CalendarSeriesChildEditPreflight {
  const { r, actor, owner, request } = editRequestFromRead(input, CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, inspectAttachment !== undefined);
  const get = editReadLookup(context); assertPlacement(get, owner);
  const prior = originalEditOutcome(get, request, actor.userId, table => readReceiptTable(table, cutoff, redrive),
    () => { readCalendarSeriesChildManageTarget(context, { actor, id: request.intent.appointmentId }); });
  if (prior) return Object.freeze({ kind: 'accepted', receipt: prior });
  const plan = admitFreshCalendarSeriesChildEdit(context, actor, request, calendarSeriesChildEditLimits(r.limits));
  if (plan.kind === 'no-change') return fail('CALENDAR_INPUT_INVALID');
  const proof = inspectAttachment && Object.hasOwn(r, 'ownerTransition') ? calendarSeriesChildEditWireTransition(r.ownerTransition, actor, owner) : undefined;
  const inspect = proof && inspectAttachment ? (id: string) => inspectAttachment(context, proof, id) : undefined;
  return Object.freeze({ kind: 'fresh', witness: freshEditWitness(owner, plan, currentEditSource(get, owner, plan, inspect)) });
}

/** Only call from the fixed actor handler after verifying the native envelope.
 * The actor reconstructs current database facts, never a Guardian session. */
export function runAdmittedCalendarSeriesChildEdit(context: DatabaseWriteCommandContext, frame: CalendarSeriesChildEditFrame,
  attach?: ResolveAttachment<DatabaseWriteCommandContext>): CalendarSeriesChildEditReceipt {
  const { actor, owner, request, limits, witness } = frame;
  const get = context.db.get;
  return context.db.transaction(() => {
    assertPlacement(get, owner);
    const prior = originalEditOutcome(get, request, actor.userId, context.db.hasTable,
      () => { context.query(CALENDAR_SERIES_CHILD_MANAGE_TARGET_QUERY, cloneDatabaseSerializableValue({ actor, id: request.intent.appointmentId })); });
    if (prior) return prior;
    const plan = context.query(CALENDAR_SERIES_CHILD_EDIT_READ, cloneDatabaseSerializableValue({ actor, requestId: request.requestId,
      edit: request.intent, limits })) as unknown as CalendarSeriesChildEditAdmission;
    if (plan.request.intentDigest !== request.intentDigest || plan.request.receiptId !== request.receiptId || plan.initiatingUserId !== actor.userId) return fail();
    if (plan.kind === 'no-change') return fail('CALENDAR_REVISION_CONFLICT');
    const proof = frame.ownerTransition;
    if (proof && !attach) return fail('CALENDAR_FORBIDDEN');
    const source = currentEditSource(get, owner, plan, proof && attach ? id => attach(context, proof, id) : undefined);
    if (json(freshEditWitness(owner, plan, source)) !== json(witness)) return fail('CALENDAR_REVISION_CONFLICT');
    return writeEdit(context, owner, plan, generation => {
      if (generation !== witness.policyGeneration) return fail('CALENDAR_POLICY_STALE');
    }, source);
  });
}

function writeEdit(context: DatabaseWriteCommandContext, owner: CalendarOwnerRecord, plan: Exclude<CalendarSeriesChildEditAdmission, { kind: 'no-change' }>,
  admitReplacementPolicy: (generation: string) => void, source = currentEditSource(context.db.get, owner, plan)) {
  const { db } = context, { child, request, variant, oldMembers } = plan, scope = request.scopeId;
  const head = required(db.get(c.heads, plan.headId), scope), current = required(db.get(c.current, child.seriesId), scope);
  const { view, series, generation } = source;
  if (head.version_id !== child.versionId || head.selection_revision !== child.selectionRevision || head.child_revision !== child.childRevision
    || head.child_exception_revision !== child.childExceptionRevision || current.current_view_id !== view.id
    || current.pointer_revision !== child.viewPointerRevision || current.content_revision !== child.viewContentRevision
    || current.exception_revision !== child.viewExceptionRevision || view.phase !== 'current'
    || view.source_publication_id !== series.published_publication_id || view.generation_id !== series.published_generation_id
    || view.source_generation !== child.sourceGeneration) return fail('CALENDAR_REVISION_CONFLICT');
  const replacement = plan.kind === 'replace', status = replacement ? 'confirmed' : 'cancelled';
  if (replacement) admitReplacementPolicy(field(generation.policy_generation));
  const operation = 'editOne.' + request.intent.operation, changeId = childChangeId(request.receiptId), batchId = childBatchId(changeId);
  const grantId = h(['calendar.series.child.editOne.grant.v1', changeId]), variantId = h(['calendar.series.child.editOne.variant.v1', changeId]);
  const publicationId = h(['calendar.series.child.editOne.publication.v1', changeId]);
  const revision = nextCalendarRevision(child.childRevision), selectionRevision = nextCalendarRevision(child.selectionRevision);
  const childException = calendarInteger(child.childExceptionRevision, 0, Number.MAX_SAFE_INTEGER - 1) + 1;
  const resourceIds = variant.booking.resourceIds, resourceVector = replacement ? plan.resources : oldMembers.map(({ id, revision }) => ({ id, revision }));
  const idsJson = json(resourceIds), vectorJson = json(resourceVector), resourceDigest = h(resourceIds);
  const interval = variant.booking.interval, bounds = { start_ms: interval.startMs, end_ms: interval.endMs, occupied_from_ms: interval.occupiedStartMs, occupied_until_ms: interval.occupiedEndMs };
  if (idsJson !== json(resourceVector.map(({ id }) => id))) return fail();
  const predecessor = required(db.get(child.nativeVersionId ? n.versions : c.variants, child.versionId), scope);
  const bookingJson = json(variant);
  // Withdrawal preserves the old accepted booking envelope, not a recompiled one.
  if (!replacement && bookingJson !== predecessor.booking_json) return fail();
  const bindingDigest = replacement ? h(['calendar.series.child.editOne.binding.v1', variant, resourceVector]) : String(head.binding_digest);
  const versionDigest = h(['calendar.series.child.editOne.version.v1', variantId, child.versionId, status, revision, childException, bindingDigest, resourceDigest]);
  const now = calendarInteger(calendarNow(), 0, Number.MAX_SAFE_INTEGER - 60_000), expires = now + 60_000;
  if (now < Number(current.updated_ms)) return fail('CALENDAR_NOT_READY');
  // A historical correction has a separate status/audit policy. Do not use a
  // normal replacement to move a started occurrence or backdate new occupancy.
  if (replacement && (child.booking.interval.startMs <= now || interval.startMs <= now)) return fail('CALENDAR_TRANSITION_INVALID');
  const legacyClaims: Row[] = [];
  if (child.nativeVersionId) {
    const runId = field(head.native_run_id), run = required(db.get(n.runState, runId), scope);
    if (run.state !== 'published' || run.phase !== 'current') return fail();
    for (const resource of oldMembers) {
      const id = h(['calendar-series-pending-claim-v1', [runId, child.versionId, resource.id]]), found = db.get(n.claims, id);
      if (!found) continue;
      if (found.scope_id !== scope || found.run_id !== runId || found.version_id !== child.versionId || found.resource_id !== resource.id) return fail();
      legacyClaims.push(found);
    }
  }
  const pointerRevision = calendarInteger(current.pointer_revision, 1), viewRevision = calendarInteger(view.revision, 1);
  const header = { scope_id: scope, series_id: child.seriesId, view_id: child.viewId };
  db.createStrict(e.declarations, { id: batchId, ...header, head_id: head.id, appointment_id: child.appointmentId,
    change_id: changeId, grant_id: grantId, receipt_id: request.receiptId, variant_id: variantId, publication_id: publicationId,
    initiating_user_id: plan.initiatingUserId, operation, reason: replacement ? null : plan.reason,
    lifecycle_policy_revision: replacement ? null : plan.lifecyclePolicyRevision,
    owner_id: owner.owner_id, root_hash: owner.root_hash, realm_fingerprint: owner.realm_fingerprint,
    old_rows_json: json(oldMembers), old_set_digest: plan.oldSelectionDigest, intent_digest: request.intentDigest, binding_digest: bindingDigest,
    version_digest: versionDigest, resource_ids_json: idsJson, resource_vector_json: vectorJson,
    retired_native_claims_json: json(legacyClaims.map(row => field(row.id)).sort()),
    pointer_revision: pointerRevision, content_revision: current.content_revision, exception_revision: current.exception_revision,
    current_revision: current.revision, view_revision: viewRevision, old_version_id: child.versionId, old_child_revision: child.childRevision,
    old_selection_revision: child.selectionRevision, old_exception_revision: child.childExceptionRevision });
  db.createStrict(c.grants, { id: grantId, ...header, kind: 'replace', generation_id: view.generation_id,
    source_publication_id: view.source_publication_id, legacy_grant_id: view.legacy_grant_id, owner_id: owner.owner_id, root_hash: owner.root_hash,
    realm_fingerprint: owner.realm_fingerprint, policy_digest: generation.policy_generation,
    authority_digest: h(['calendar.series.child.editOne.authority.v1', owner, request.receiptId, plan.oldSelectionDigest, resourceVector]),
    adoption_digest: view.adoption_digest, resource_ids_json: idsJson, resource_vector_json: vectorJson, old_set_digest: plan.oldSelectionDigest,
    issuance_receipt_id: request.receiptId, batch_id: batchId, issued_ms: now, expires_ms: expires });
  const change = { id: changeId, ...header, grant_id: grantId, acceptance_receipt_id: request.receiptId, operation,
    appointment_id: child.appointmentId, expected_version_id: child.versionId, expected_child_revision: child.childRevision,
    expected_selection_revision: child.selectionRevision, expected_exception_revision: child.childExceptionRevision, intent_digest: request.intentDigest,
    old_set_digest: plan.oldSelectionDigest, state: 'preparing', revision: 1, cursor_json: '{}', publication_id: null,
    initial_batch_id: batchId, last_batch_id: batchId, created_ms: now, expires_ms: expires };
  db.createStrict(c.changes, change);
  db.createStrict(c.oldMembers, { id: h(['calendar.series.child.editOne.old-member.v1', changeId]), scope_id: scope, change_id: changeId,
    view_id: child.viewId, appointment_id: child.appointmentId, version_id: child.versionId, child_revision: child.childRevision,
    selection_revision: child.selectionRevision, child_exception_revision: child.childExceptionRevision, resource_digest: child.resourceDigest, batch_id: batchId });
  db.createStrict(c.receipts, { id: request.receiptId, ...header, principal: request.principal, request_id: request.requestId,
    digest: request.intentDigest, change_id: changeId, operation, accepted_ms: now });
  db.createStrict(c.variants, { id: variantId, scope_id: scope, series_id: child.seriesId, occurrence_id: child.occurrenceId,
    change_id: changeId, grant_id: grantId, predecessor_version_id: child.versionId, source_generation: child.sourceGeneration,
    child_revision: revision, child_exception_revision: childException, status, created_by: child.createdBy, booking_json: bookingJson,
    authority_resource_ids_json: idsJson, resource_digest: resourceDigest, version_digest: versionDigest, binding_digest: bindingDigest, ...bounds, batch_id: batchId });
  let directoryDelta = 0;
  const transientClaims: string[] = [];
  for (const resource of resourceVector) {
    db.createStrict(c.variantResources, { id: h(['calendar.series.child.editOne.variant-resource.v1', variantId, resource.id]), scope_id: scope,
      variant_id: variantId, resource_id: resource.id, resource_revision: resource.revision, batch_id: batchId });
    // The ordinary selected family already uses this stable directory key.
    const directoryId = h(['calendar-series-child-directory-v1', child.viewId, resource.id]);
    if (!db.get(c.directory, directoryId)) {
      if (!replacement) return fail();
      db.createStrict(c.directory, { id: directoryId, ...header, resource_id: resource.id, batch_id: batchId });
      directoryDelta++;
    }
    db.createStrict(c.resources, { id: h(['calendar-series-child-resource-v1', plan.headId, selectionRevision, resource.id]), ...header,
      head_id: plan.headId, appointment_id: child.appointmentId, selection_revision: selectionRevision, child_revision: revision,
      version_id: variantId, resource_id: resource.id, resource_revision: resource.revision, status, occupies: Number(replacement),
      occupied_from_ms: bounds.occupied_from_ms, occupied_until_ms: bounds.occupied_until_ms, batch_id: batchId });
    if (replacement) {
      const id = h(['calendar.series.child.editOne.pending.v1', variantId, resource.id]);
      db.createStrict(c.claims, { id, scope_id: scope, change_id: changeId, variant_id: variantId, resource_id: resource.id,
        occupied_from_ms: bounds.occupied_from_ms, occupied_until_ms: bounds.occupied_until_ms, expires_ms: expires, batch_id: batchId });
      transientClaims.push(id);
    }
  }
  const published = db.createStrict(c.publications, { id: publicationId, ...header, change_id: changeId, appointment_id: child.appointmentId,
    old_version_id: child.versionId, new_variant_id: variantId, old_child_revision: child.childRevision, new_child_revision: revision,
    old_selection_revision: child.selectionRevision, new_selection_revision: selectionRevision, old_set_digest: plan.oldSelectionDigest,
    binding_digest: bindingDigest, resource_digest: resourceDigest, receipt_id: batchId, published_ms: now });
  if (!db.updateIfCurrent(c.heads, plan.headId, { origin_kind: 'variant22', version_id: variantId, native_version_id: null, native_run_id: null,
    variant_version_id: variantId, child_revision: revision, selection_revision: selectionRevision, child_exception_revision: childException,
    status, authority_resource_ids_json: idsJson, resource_digest: resourceDigest, binding_digest: bindingDigest, ...bounds, last_batch_id: batchId }, head)
    || !db.updateIfCurrent(c.changes, changeId, { state: 'published', revision: 2, publication_id: publicationId, last_batch_id: batchId }, change)) return fail('CALENDAR_REVISION_CONFLICT');
  for (const old of oldMembers) if (!db.delete(c.resources, old.rowId)) return fail();
  for (const id of transientClaims) if (!db.delete(c.claims, id)) return fail();
  for (const old of legacyClaims) if (!db.deleteIfCurrent(n.claims, field(old.id), old)) return fail();
  const childRoot = h(['calendar-series-child-edit-chain-v1', view.child_root, plan.headId, child.versionId, variantId, bindingDigest, revision]);
  const resourceRoot = h(['calendar-series-child-edit-resource-chain-v1', view.resource_root, oldMembers, resourceVector, variantId]);
  const resourceCount = calendarInteger(view.resource_count, oldMembers.length), directoryCount = calendarInteger(view.directory_count);
  if (!db.updateIfCurrent(c.views, child.viewId, { revision: nextCalendarRevision(viewRevision), child_root: childRoot,
    resource_root: resourceRoot, resource_count: resourceCount - oldMembers.length + resourceIds.length, directory_count: directoryCount + directoryDelta,
    receipt_base_json: json({ child_count: view.child_count, resource_count: resourceCount, directory_count: directoryCount }), last_batch_id: batchId }, view)
    || !db.updateIfCurrent(c.current, child.seriesId, { revision: nextCalendarRevision(Number(current.revision)),
      content_revision: calendarInteger(current.content_revision, 0, Number.MAX_SAFE_INTEGER - 1) + 1,
      exception_revision: calendarInteger(current.exception_revision, 0, Number.MAX_SAFE_INTEGER - 1) + 1,
      last_batch_id: batchId, updated_ms: now }, current)) return fail('CALENDAR_REVISION_CONFLICT');
  const result = receipt(request, revision);
  appendDatabaseCommandSourceAudit(context, { id: 'calendar:' + h([result.operation, published.table, published.rowId, published.seq]),
    family: 'workflow', action: 'calendar.' + result.operation, outcome: 'succeeded', occurredAt: published.ts,
    target: { type: 'calendar.appointment', id: result.id }, metadata: { revision, resourceCount: resourceIds.length,
      status, ...(replacement ? { participantCount: variant.participants.length } : { policyRevision: plan.lifecyclePolicyRevision, reasonPresent: plan.reason !== null }) } });
  db.createStrict(c.batches, { id: batchId, ...header, origin_kind: 'native22', run_id: null, origin21_receipt_id: null,
    change_id: changeId, phase: 'publish', logical_key: changeId, before_revision: viewRevision, after_revision: nextCalendarRevision(viewRevision),
    row_count: 12 + 2 * resourceIds.length + directoryDelta + 2 * transientClaims.length + oldMembers.length + legacyClaims.length,
    child_delta: 0, resource_delta: resourceIds.length, directory_delta: directoryDelta, input_digest: request.intentDigest, child_root: childRoot,
    resource_root: resourceRoot, withdrawals_json: json(oldMembers.map(({ rowId }) => ({ kind: 'resource', id: rowId }))), accepted_ms: now });
  return result;
}

export function createCalendarSeriesChildEditCommand(dependencies: CalendarSeriesChildEditDependencies,
  authority: CalendarRequestAuthority, requestId: string, input: unknown): CalendarSeriesChildEditCommand {
  const actor = Object.freeze(calendarActor(authority.actor)), scope = actor.scopeId;
  const owner = Object.freeze({ ...dependencies.owner }), expectedScope = authority.scope, signal = authority.signal;
  if (serviceDataScopeKey(expectedScope) !== scope || owner.scope_id !== scope || !(signal instanceof AbortSignal)
    || owner.id !== 'calendar:' + h(scope) || owner.established !== 1
    || !/^[a-f0-9]{64}$/.test(owner.root_hash) || !/^sha256:[a-f0-9]{64}$/.test(owner.realm_fingerprint)) return fail('CALENDAR_FORBIDDEN');
  const limits = Object.freeze({ maxResources: calendarInteger(dependencies.limits.maxResources, 1, 16),
    maxParticipants: calendarInteger(dependencies.limits.maxParticipants, 1, 100) });
  const request = normalizeCalendarSeriesChildEditRequest(input, () => ({ scopeId: scope, principal: actor.principal, requestId }));
  const requestGuard = authority.guard.bind(authority), ownerGuard = dependencies.assertOwnerCurrent.bind(dependencies);
  const replacementGuard = dependencies.assertReplacementPolicyCurrent.bind(dependencies);
  const participantGuard = dependencies.assertParticipantsCurrent?.bind(dependencies);
  let entered = false, ready = false, added: readonly CalendarParticipantReference[] = [];
  let replacementPolicy: string | undefined;
  const check = () => {
    signal.throwIfAborted();
    synchronous(requestGuard); synchronous(() => ownerGuard(owner));
    if (authority.signal !== signal || authority.scope !== expectedScope || json(authority.actor) !== json(actor)) return fail('CALENDAR_FORBIDDEN');
    signal.throwIfAborted();
  };
  const commitGuard = () => {
    check();
    if (replacementPolicy !== undefined) synchronous(() => replacementGuard(replacementPolicy!));
    if (added.length) {
      if (!participantGuard) return fail('CALENDAR_NOT_READY');
      synchronous(() => participantGuard(added));
    }
    check();
  };
  return Object.freeze({
    run(context: DatabaseWriteCommandContext) {
      if (entered) return fail('CALENDAR_FORBIDDEN'); entered = true;
      return context.db.transaction(() => {
        check();
        assertPlacement(context.db.get, owner);
        if (!context.db.hasTable(e.declarations)) return fail('CALENDAR_NOT_READY');
        // Resolve the original namespace before touching engines or eligibility.
        const prior = originalEditOutcome(context.db.get, request, actor.userId, context.db.hasTable,
          () => { context.query(CALENDAR_SERIES_CHILD_MANAGE_TARGET_QUERY, { actor: cloneDatabaseSerializableValue(actor), id: request.intent.appointmentId }); });
        if (prior) {
          check(); ready = true; return prior;
        }
        const plan = context.query(CALENDAR_SERIES_CHILD_EDIT_READ, cloneDatabaseSerializableValue({ actor, requestId: request.requestId,
          edit: request.intent, limits })) as unknown as CalendarSeriesChildEditAdmission;
        if (plan.request.intentDigest !== request.intentDigest || plan.request.receiptId !== request.receiptId || plan.initiatingUserId !== actor.userId) return fail();
        if (plan.kind === 'no-change') return fail('CALENDAR_INPUT_INVALID');
        if (plan.kind === 'replace') added = plan.addedParticipants;
        commitGuard();
        const result = writeEdit(context, owner, plan, generation => {
          replacementPolicy = generation;
          synchronous(() => replacementGuard(generation));
        });
        commitGuard(); ready = true; return result;
      });
    },
    assertCommitCurrent() { if (!ready) return fail('CALENDAR_FORBIDDEN'); commitGuard(); },
  });
}
