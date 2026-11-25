/** Private025 witness helpers. Call inside the signed actor's tracked turn;
 * these point checks are not native signature/SYSTEM/participant admission.
 * A nominal frontier never certifies gap-free UTC booking coverage. */
import type { DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Row } from '../sync/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_CHILD_TABLES as c } from './realm-series-children-migration';
import { CALENDAR_SERIES_FORWARD_APPEND_TABLES as f } from './realm-series-forward-append-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import type { CalendarSeriesCompilationBinding } from './series-compilation';
import { calendarHash as h, calendarInteger, calendarJson, calendarKey, calendarRecord } from './validation';

type Source = CalendarSeriesCompilationBinding;
type Reader = Pick<DatabaseWriteCommandContext['db'], 'get' | 'hasTable'>;
function fail(code: 'CALENDAR_NOT_READY' | 'CALENDAR_FORBIDDEN' | 'CALENDAR_STATE_INVALID' | 'CALENDAR_REVISION_CONFLICT' = 'CALENDAR_STATE_INVALID'): never {
  throw new CalendarError(code);
}
function load(db: Reader, table: string, id: unknown, scope: string): Row {
  if (typeof id !== 'string') return fail('CALENDAR_NOT_READY');
  const row = db.get(table, calendarKey(id));
  if (!row || row.scope_id !== scope) return fail('CALENDAR_NOT_READY');
  return row;
}
function count(value: unknown, min = 1): number { return calendarInteger(value, min); }
function nominal(date: unknown, exclusive = false): string {
  if (exclusive && date === '+010000-01-01') return date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) return fail();
  const instant = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== date) return fail();
  return date;
}
const instant = (value: unknown) => calendarInteger(value, -8640000000000000, 8640000000000000);
const selectedBatchId = (nativeReceiptId: unknown) => h(['calendar-series-child-native-batch-v1', calendarKey(nativeReceiptId)]);
const frontierId = (source: Source, publicationId: unknown) => h(['calendar-series-continuation-head-v1', source.scopeId, source.seriesId, source.generationId, source.segmentId, calendarKey(publicationId)]);

function pinned(context: DatabaseWriteCommandContext, source: Source, supplied: Row) {
  const db = context.db, scope = source.scopeId, exception = count(source.exceptionRevision);
  if (!db.hasTable(f.state) || db.get(f.state, 'application')?.version !== 25) return fail('CALENDAR_NOT_READY');
  // The fixed signed actor already verified the envelope; also require its
  // actual writer policy's realm/root, not just two matching historical rows.
  const actorPolicy = calendarRecord(context.writerPolicy);
  if (actorPolicy.rootHash !== source.rootHash || actorPolicy.realmFingerprint !== source.realmFingerprint
    || actorPolicy.policyGeneration !== source.policyGeneration) return fail('CALENDAR_FORBIDDEN');
  const run = load(db, n.runs, supplied.id, scope), runState = load(db, n.runState, run.id, scope);
  if (Object.keys(run).some(column => run[column] !== supplied[column]) || run.kind !== 'horizon' || run.owner_id !== source.ownerId || run.source_id !== source.sourceId
    || run.scope_id !== scope || run.series_id !== source.seriesId || run.generation_id !== source.generationId || run.root_hash !== source.rootHash || run.realm_fingerprint !== source.realmFingerprint
    || run.engine_generation !== source.engineGeneration || run.policy_generation !== source.policyGeneration || run.plan_digest !== source.planManifestDigest
    || run.grant_id !== source.grant.grantId || run.grant_epoch !== source.grant.grantEpoch || run.resource_digest !== source.grant.resourceDigest
    || run.resource_vector_json !== calendarJson(source.resourceRevisions) || run.source_binding_json !== calendarJson(source)
    || run.source_preparation_id !== null || run.source_publication_id !== run.base_source_publication_id) return fail('CALENDAR_FORBIDDEN');
  if (!['preparing','blocked'].includes(String(runState.state)) || runState.phase !== 'pending') return fail('CALENDAR_NOT_READY');
  const owner = load(db, '_calendar_owner', 'application', scope), series = load(db, 'calendar_series', source.seriesId, scope);
  const generation = load(db, '_calendar_series_generations', source.generationId, scope), grant = load(db, '_calendar_series_grants', source.grant.grantId, scope);
  const sourcePublication = load(db, '_calendar_series_publications', run.source_publication_id, scope);
  if (owner.owner_id !== source.ownerId || series.owner_id !== source.ownerId || series.source_id !== source.sourceId
    || series.lifecycle !== 'active' || series.active_preparation_id !== null || series.control_revision !== source.controlRevision
    || series.current_grant_id !== grant.id || series.grant_epoch !== source.grant.grantEpoch || series.published_generation_id !== generation.id || series.published_publication_id !== sourcePublication.id
    || generation.series_id !== series.id || generation.generation !== source.sourceGeneration || generation.authoring_digest !== source.authoringDigest
    || generation.engine_generation !== source.engineGeneration || generation.policy_generation !== source.policyGeneration
    || grant.series_id !== series.id || grant.generation_id !== generation.id || grant.owner_id !== source.ownerId || grant.source_id !== source.sourceId
    || grant.source_generation !== source.sourceGeneration || grant.issued_epoch !== source.grant.grantEpoch || grant.authority_digest !== source.grant.authorityDigest
    || grant.resource_digest !== source.grant.resourceDigest || grant.resource_ids_json !== calendarJson(source.selections.resourceIds)
    || sourcePublication.series_id !== series.id || sourcePublication.owner_id !== source.ownerId || sourcePublication.source_id !== source.sourceId
    || sourcePublication.generation_id !== generation.id || sourcePublication.source_generation !== source.sourceGeneration || sourcePublication.manifest_digest !== run.plan_digest
    || sourcePublication.grant_id !== grant.id || sourcePublication.grant_epoch !== grant.issued_epoch) return fail('CALENDAR_FORBIDDEN');
  const pointer = load(db, c.current, series.id, scope), view = load(db, c.views, pointer.current_view_id, scope);
  const publication = load(db, c.viewPublications, view.publication_id, scope);
  if (pointer.owner_id !== source.ownerId || pointer.series_id !== series.id || pointer.exception_revision !== exception) return fail('CALENDAR_REVISION_CONFLICT');
  // Older, attached issuers do not have forward-window authority. This is not
  // the editOne attachment path, even if the live owner has the same owner ID.
  if (view.phase !== 'current' || view.owner_id !== source.ownerId || view.series_id !== series.id || view.source_id !== source.sourceId
    || view.generation_id !== generation.id || view.source_generation !== source.sourceGeneration || view.source_publication_id !== sourcePublication.id
    || view.legacy_grant_id !== grant.id || view.legacy_authority_digest !== grant.authority_digest
    || view.root_hash !== source.rootHash || view.legacy_root_hash !== source.rootHash || view.realm_fingerprint !== source.realmFingerprint || view.legacy_realm_fingerprint !== source.realmFingerprint
    || publication.view_id !== view.id || publication.series_id !== series.id || publication.source_publication_id !== sourcePublication.id || publication.adoption_digest !== view.adoption_digest) return fail('CALENDAR_FORBIDDEN');

  const continuationId = frontierId(source, sourcePublication.id);
  const continuation = load(db, n.continuationHeads, continuationId, scope), prior = load(db, n.runs, continuation.run_id, scope);
  const priorState = load(db, n.runState, prior.id, scope), priorPublication = load(db, n.publications, priorState.publication_id, scope);
  const progress = load(db, n.progress, continuation.progress_id, scope);
  if (continuation.series_id !== series.id || continuation.generation_id !== generation.id || continuation.logical_segment_id !== source.segmentId
    || continuation.source_publication_id !== sourcePublication.id || continuation.grant_id !== grant.id || continuation.grant_epoch !== source.grant.grantEpoch
    || continuation.engine_generation !== source.engineGeneration || priorState.state !== 'published' || priorState.phase !== 'current' || priorState.progress_id !== progress.id
    || priorPublication.run_id !== prior.id || priorPublication.source_publication_id !== sourcePublication.id || progress.run_id !== prior.id
    || progress.completion !== 'nominal-range-complete' || progress.after_digest !== run.initial_progress_digest || prior.id === run.id
    || prior.series_id !== series.id || prior.owner_id !== source.ownerId || prior.source_id !== source.sourceId || prior.generation_id !== generation.id
    || prior.grant_id !== grant.id || prior.grant_epoch !== source.grant.grantEpoch || prior.source_publication_id !== sourcePublication.id
    || prior.root_hash !== source.rootHash || prior.realm_fingerprint !== source.realmFingerprint || prior.engine_generation !== source.engineGeneration || prior.policy_generation !== source.policyGeneration) return fail('CALENDAR_REVISION_CONFLICT');
  const checkpoint = calendarRecord(JSON.parse(String(progress.checkpoint_json))), range = calendarRecord(checkpoint.range, ['from','until']);
  const from = nominal(run.nominal_from), until = nominal(run.nominal_until, true), windowFrom = instant(run.window_from_ms), windowUntil = instant(run.window_until_ms);
  if (checkpoint.status !== 'range-complete' || range.from !== prior.nominal_from || range.until !== prior.nominal_until || range.until !== from
    || checkpoint.sourceDigest !== source.recurrenceDigest || checkpoint.originalDigest !== source.originalDigest
    || h(checkpoint.engine) !== source.engineGeneration || h({ domain: 'calendar-recurrence-checkpoint-v1', checkpoint }) !== progress.after_digest
    || until !== '+010000-01-01' && until <= from || windowFrom !== instant(prior.window_until_ms) || windowUntil <= windowFrom) return fail('CALENDAR_REVISION_CONFLICT');
  const base: Row = { id: run.id, begin_receipt_id: run.initial_receipt_id, scope_id: scope, series_id: series.id, view_id: view.id, view_publication_id: publication.id,
    owner_id: source.ownerId, source_id: source.sourceId, generation_id: generation.id, logical_segment_id: source.segmentId, source_publication_id: sourcePublication.id,
    grant_id: grant.id, grant_epoch: source.grant.grantEpoch, authority_digest: grant.authority_digest, root_hash: source.rootHash, realm_fingerprint: source.realmFingerprint,
    adoption_digest: view.adoption_digest, exception_revision: exception, pointer_revision: count(pointer.pointer_revision), content_revision: count(pointer.content_revision),
    current_revision: count(pointer.revision), current_batch_id: pointer.last_batch_id, continuation_id: continuation.id, continuation_revision: count(continuation.revision),
    prior_run_id: prior.id, prior_progress_id: progress.id, prior_progress_digest: progress.after_digest,
    nominal_from: from, nominal_until: until, window_from_ms: windowFrom, window_until_ms: windowUntil };
  const viewBatch = load(db, c.batches, view.last_batch_id, scope);
  if (viewBatch.series_id !== series.id || viewBatch.view_id !== view.id || viewBatch.after_revision !== view.revision
    || viewBatch.child_root !== view.child_root || viewBatch.resource_root !== view.resource_root) return fail();
  return { base, view, viewBatch, run, runState };
}

function assertNoCompetingRun(db: Reader, viewBatch: Row, scope: string): void {
  if (viewBatch.run_id === null) return;
  const competing = load(db, n.runState, viewBatch.run_id, scope);
  if (['preparing','blocked','sealed'].includes(String(competing.state))) return fail('CALENDAR_REVISION_CONFLICT');
}

/** Before inserting the run, disclose a stale pinned frontier as the normal
 * domain conflict, rather than falling through to an inherited SQL failure. */
export function preflightCalendarSeriesForwardAppend(context: DatabaseWriteCommandContext, source: Source, uninsertedRun: Row): void {
  // The run has not been inserted yet. Do just the bounded stale-frontier
  // checks needed before the frozen run INSERT guard; record() captures and
  // verifies every remaining binding and the selected predecessor batch.
  const db = context.db, scope = source.scopeId, exception = count(source.exceptionRevision);
  if (!db.hasTable(f.state) || db.get(f.state, 'application')?.version !== 25) return fail('CALENDAR_NOT_READY');
  const pointer = load(db, c.current, source.seriesId, scope);
  if (pointer.exception_revision !== exception || pointer.owner_id !== source.ownerId) return fail('CALENDAR_REVISION_CONFLICT');
  if (uninsertedRun.kind !== 'horizon' || uninsertedRun.source_publication_id !== uninsertedRun.base_source_publication_id) return fail('CALENDAR_FORBIDDEN');
  const continuation = load(db, n.continuationHeads, frontierId(source, uninsertedRun.source_publication_id), scope);
  const progress = load(db, n.progress, continuation.progress_id, scope), prior = load(db, n.runs, continuation.run_id, scope);
  if (progress.completion !== 'nominal-range-complete' || progress.run_id !== prior.id || progress.after_digest !== uninsertedRun.initial_progress_digest
    || prior.nominal_until !== nominal(uninsertedRun.nominal_from) || instant(prior.window_until_ms) !== instant(uninsertedRun.window_from_ms)) return fail('CALENDAR_REVISION_CONFLICT');
}

/** Exactly one tracked witness after run/run-state insertion, before selected
 * begin derivation and native receipt. Any exception aborts the enclosing turn. */
export function recordCalendarSeriesForwardAppend(context: DatabaseWriteCommandContext, source: Source, run: Row): void {
  const { base, view, viewBatch, runState } = pinned(context, source, run), db = context.db;
  if (runState.state !== 'preparing' || runState.revision !== 1 || runState.progress_id !== null || runState.last_receipt_id !== base.begin_receipt_id
    || db.get(n.receipts, calendarKey(base.begin_receipt_id)) || db.get(f.witnesses, calendarKey(run.id))) return fail('CALENDAR_REVISION_CONFLICT');
  assertNoCompetingRun(db, viewBatch, source.scopeId);
  db.createStrict(f.witnesses, { ...base, view_revision: count(view.revision), view_batch_id: view.last_batch_id,
    child_root: view.child_root, resource_root: view.resource_root });
}

/** Stage/seal/publish pre-mutation recheck. The view is mutable during this
 * run, so compare its root with its exact own prior batch, not with the older
 * root as though none of the same-run staging had happened. */
export function assertCalendarSeriesForwardAppendCurrent(context: DatabaseWriteCommandContext, source: Source, run: Row): void {
  const { base, view, viewBatch, runState } = pinned(context, source, run);
  const witness = load(context.db, f.witnesses, run.id, source.scopeId), receipt = load(context.db, n.receipts, runState.last_receipt_id, source.scopeId);
  if (Object.entries(base).some(([key, value]) => witness[key] !== value) || receipt.run_id !== run.id || receipt.phase !== 'batch' || receipt.revision !== runState.revision
    || viewBatch.run_id !== run.id || viewBatch.origin_kind !== 'native21' || !['begin','stage','seal'].includes(String(viewBatch.phase))
    || viewBatch.id !== selectedBatchId(receipt.id) || viewBatch.origin21_receipt_id !== receipt.id || viewBatch.input_digest !== receipt.candidate_digest
    || count(view.revision) <= count(witness.view_revision) || (receipt.id === witness.begin_receipt_id
      ? viewBatch.phase !== 'begin' || viewBatch.before_revision !== witness.view_revision || viewBatch.child_root !== witness.child_root || viewBatch.resource_root !== witness.resource_root
      : viewBatch.phase === 'begin' || count(viewBatch.before_revision) <= count(witness.view_revision))) return fail('CALENDAR_REVISION_CONFLICT');
}
