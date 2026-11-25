/** Private native source projection. No session reconstruction, compiler work,
 * grant issuance, writes, coverage or public query is supplied by this module. */
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { hashMigration } from '../migrations/schema-snapshot';
import type { Row } from '../sync/types';
import type { CalendarOwnerRecord } from './owner-schema';
import type { CalendarSeriesCompilationSnapshot } from './series-compilation';
import { CALENDAR_SERIES_CHILD_TABLES as selected } from './realm-series-children-migration';
import { CALENDAR_SERIES_FORWARD_APPEND_MIGRATION, CALENDAR_SERIES_FORWARD_APPEND_TABLES as forwardAppend } from './realm-series-forward-append-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as materialization } from './realm-series-materialization-migration';
import { normalizeCalendarTimedRecurrence } from './recurrence-engine';
import { normalizeCalendarTimedSeriesAuthoring } from './series-authoring';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord, calendarScope, calendarValue } from './validation';

export interface CalendarSeriesNativeSourceDependencies {
  readonly owner: CalendarOwnerRecord;
  readonly policyGeneration: string;
  readonly signal: AbortSignal;
  /** Actual managed physical owner/root/realm/lifetime admission, never request JSON. */
  assertOwnerCurrent(owner: CalendarOwnerRecord): void;
  /** Current configured fixed series service authority, not the initiating user. */
  assertSeriesAuthorityCurrent(policyGeneration: string): void;
}
/** A native horizon inherits its ORIGINAL durable job/window identity and
 * deadline. It must never extend an expired preparation by using Date.now()+TTL
 * on a retry, nor manufacture another human acceptance or authored generation. */
export interface CalendarSeriesPublishedWindow {
  readonly runId: string;
  readonly seriesId: string;
  readonly sourcePublicationId: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}
export interface CalendarSeriesPublishedSourceDependencies extends CalendarSeriesNativeSourceDependencies {
  /** Managed Jobs/source-journal admission, not a browser supplied descriptor. */
  assertWindowCurrent(window: CalendarSeriesPublishedWindow): void;
}
export interface CalendarSeriesPublishedContinuation {
  readonly headId: string;
  readonly headRevision: number;
  readonly runId: string;
  readonly progressId: string;
  readonly progressDigest: string;
  /** Detached retained checkpoint, not caller asserted COUNT qualification. */
  readonly checkpoint: unknown;
}
export interface CalendarSeriesPublishedSourceSnapshot {
  readonly snapshot: CalendarSeriesCompilationSnapshot;
  readonly continuation: CalendarSeriesPublishedContinuation;
}
/** Detached endpoints of the exact selected native continuation. These are
 * compiler/position facts, not coverage certificates or permission to append. */
export interface CalendarSeriesForwardPublishedFrontier {
  readonly nominalUntil: string;
  readonly windowUntilMs: number;
  readonly viewId: string;
  readonly viewPublicationId: string;
  readonly pointerRevision: number;
  readonly contentRevision: number;
  readonly exceptionRevision: number;
  readonly viewRevision: number;
}
export interface CalendarSeriesForwardPublishedSourceSnapshot extends CalendarSeriesPublishedSourceSnapshot {
  readonly frontier: CalendarSeriesForwardPublishedFrontier;
}
function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function notReady(): never { throw new CalendarError('CALENDAR_NOT_READY'); }
function stored<T>(read: () => T): T {
  try { return read(); } catch { return invalid(); }
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) return invalid();
  return value;
}
function key(value: unknown): string { return stored(() => calendarKey(value)); }
function integer(value: unknown, minimum = 1): number { return stored(() => calendarInteger(value, minimum)); }
function synchronous(check: () => unknown): void {
  const value = invokeSynchronousAuthCallback(check, { component: 'calendar-series', invariant: 'native-series-source-guard-is-synchronous',
    message: 'Calendar series source guards must not yield.' });
  if (value !== undefined) throw new CalendarError('CALENDAR_FORBIDDEN');
}
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}

/** Trusted composition only. Reading persisted facts cannot authenticate an
 * owner supplied by an HTTP caller. The managed owner must supply these fixed
 * callbacks and the later writer must repeat them under DatabaseCommitAuthority.
 * The returned read performs no Temporal work; capture/compile its detached
 * snapshot only AFTER the native query session and all leases have ended. */
export function createCalendarSeriesNativeSourceReader(dependencies: CalendarSeriesNativeSourceDependencies):
  (context: DatabaseReadQueryContext, seriesId: string) => CalendarSeriesCompilationSnapshot {
  const reader = createSourceReader(dependencies);
  return (context, seriesId) => reader(context, seriesId).snapshot;
}

/** Private continuation projection for an already published authored source.
 * Its native run deadline is independent from the expired initial human prep.
 * No engine is invoked while the native read capability is held. */
export function createCalendarSeriesPublishedSourceReader(dependencies: CalendarSeriesPublishedSourceDependencies,
  retainedWindow: CalendarSeriesPublishedWindow): (context: DatabaseReadQueryContext) => CalendarSeriesPublishedSourceSnapshot {
  const reader = createPublishedSourceReader(dependencies, retainedWindow, false);
  return context => {
    const result = reader(context);
    if (!result.continuation) return invalid();
    return Object.freeze({ snapshot: result.snapshot, continuation: result.continuation });
  };
}

/** Same-realm native 025 only. The current selected view and live source grant
 * must already belong to this exact owner/root/realm; neither a child-edit
 * grant nor a 022 adoption receipt can qualify an automated horizon. */
export function createCalendarSeriesForwardPublishedSourceReader(dependencies: CalendarSeriesPublishedSourceDependencies,
  retainedWindow: CalendarSeriesPublishedWindow): (context: DatabaseReadQueryContext) => CalendarSeriesForwardPublishedSourceSnapshot {
  const reader = createPublishedSourceReader(dependencies, retainedWindow, true);
  return context => {
    const result = reader(context);
    if (!result.continuation || !result.frontier) return invalid();
    return Object.freeze({ snapshot: result.snapshot, continuation: result.continuation, frontier: result.frontier });
  };
}

function createPublishedSourceReader(dependencies: CalendarSeriesPublishedSourceDependencies,
  retainedWindow: CalendarSeriesPublishedWindow, forward: boolean) {
  const r = calendarRecord(calendarValue(retainedWindow), ['runId', 'seriesId', 'sourcePublicationId', 'createdAtMs', 'expiresAtMs']);
  const createdAtMs = integer(r.createdAtMs, 0), expiresAtMs = integer(r.expiresAtMs, 0);
  if (expiresAtMs <= createdAtMs || expiresAtMs - createdAtMs > 86_400_000) return invalid();
  const window: CalendarSeriesPublishedWindow = Object.freeze({ runId: key(r.runId), seriesId: key(r.seriesId),
    sourcePublicationId: key(r.sourcePublicationId), createdAtMs, expiresAtMs });
  const checkWindow = dependencies.assertWindowCurrent.bind(dependencies);
  const reader = createSourceReader(dependencies, window, () => synchronous(() => checkWindow(window)), forward);
  return (context: DatabaseReadQueryContext) => reader(context, window.seriesId);
}

function forwardFrontier(context: DatabaseReadQueryContext, owner: CalendarOwnerRecord, source: Row, publication: Row,
  preparation: Row, generation: Row, grant: Row, authoring: ReturnType<typeof normalizeCalendarTimedSeriesAuthoring>,
  { head, run, state, progress, native }: { head: Row; run: Row; state: Row; progress: Row; native: Row },
  continuation: CalendarSeriesPublishedContinuation): CalendarSeriesForwardPublishedFrontier {
  const db = context.database, scope = owner.scope_id, seriesId = key(source.id), generationId = key(generation.id), publicationId = key(publication.id),
    grantId = key(grant.id), logicalSegmentId = hash(head.logical_segment_id);
  const checkpoint = stored(() => calendarRecord(continuation.checkpoint)), binding = stored(() => calendarRecord(checkpoint.binding,
    ['scopeId', 'seriesId', 'segmentId', 'sourceGeneration']));
  const recurrenceDigest = calendarHash(authoring.recurrence);
  const position = stored(() => normalizeCalendarTimedRecurrence({ ...authoring.recurrence, range: checkpoint.range }).range);
  const retainedBinding = stored(() => calendarRecord(calendarValue(JSON.parse(String(run.source_binding_json)))));
  const retainedGrant = stored(() => calendarRecord(retainedBinding.grant, ['grantId', 'grantEpoch', 'authorityDigest', 'resourceDigest']));
  const retainedEpoch = integer(retainedBinding.exceptionRevision, 0);
  const cutover = run.kind === 'cutover';
  if (head.id !== calendarHash(['calendar-series-continuation-head-v1', scope, seriesId, generationId, logicalSegmentId, publicationId])
    || state.phase !== 'current' || state.projection_complete !== 1 || native.kind !== run.kind
    || (cutover ? retainedEpoch !== 0 || run.source_preparation_id !== preparation.id || run.base_source_publication_id !== publication.base_publication_id
      : run.kind !== 'horizon' || run.source_preparation_id !== null || run.base_source_publication_id !== publicationId)
    || native.base_source_publication_id !== run.base_source_publication_id
    || retainedBinding.scopeId !== scope || retainedBinding.seriesId !== seriesId || retainedBinding.ownerId !== owner.owner_id
    || retainedBinding.sourceId !== source.source_id || retainedBinding.rootHash !== owner.root_hash || retainedBinding.realmFingerprint !== owner.realm_fingerprint
    || retainedBinding.generationId !== generationId || retainedBinding.sourceGeneration !== generation.generation || retainedBinding.segmentId !== logicalSegmentId
    || retainedBinding.controlRevision !== source.control_revision || retainedBinding.preparationId !== (cutover ? preparation.id : run.id)
    || retainedBinding.basePublicationId !== run.base_source_publication_id || retainedBinding.planManifestDigest !== preparation.manifest_digest
    || retainedBinding.engineGeneration !== generation.engine_generation || retainedBinding.policyGeneration !== generation.policy_generation
    || retainedBinding.authoringDigest !== generation.authoring_digest || retainedBinding.recurrenceDigest !== recurrenceDigest
    || retainedGrant.grantId !== grantId || retainedGrant.grantEpoch !== grant.issued_epoch || retainedGrant.authorityDigest !== grant.authority_digest
    || retainedGrant.resourceDigest !== grant.resource_digest
    || checkpoint.kind !== 'calendar-recurrence-cursor-v1' || binding.scopeId !== scope || binding.seriesId !== seriesId
    || binding.segmentId !== logicalSegmentId || binding.sourceGeneration !== generation.generation || checkpoint.sourceDigest !== recurrenceDigest
    || hash(checkpoint.originalDigest) !== retainedBinding.originalDigest || stored(() => calendarHash(checkpoint.engine)) !== generation.engine_generation
    || checkpoint.status !== (progress.completion === 'nominal-range-complete' ? 'range-complete' : 'source-complete')
    || calendarHash({ domain: 'calendar-recurrence-checkpoint-v1', checkpoint }) !== continuation.progressDigest
    || position.from !== run.nominal_from || position.until !== run.nominal_until) return invalid();

  const windowFromMs = stored(() => calendarInteger(run.window_from_ms, -8640000000000000, 8640000000000000));
  const windowUntilMs = stored(() => calendarInteger(run.window_until_ms, windowFromMs + 1, 8640000000000000));
  // The actual selected pointer and continuation must still agree in one SQL
  // snapshot. The independent immutable view seal is not a substitute for
  // current owner/view lineage; edited roots need not equal the initial seal.
  const row = db.query<Row>(`SELECT p.pointer_revision,p.content_revision,p.exception_revision,
      v.id AS view_id,v.revision AS view_revision,v.publication_id AS view_publication_id
    FROM main.calendar_series s
    JOIN main.${selected.state} m ON m.id='application' AND m.version=22 AND m.ranges_ready=1
    JOIN main.${selected.current} p ON p.id=s.id AND p.series_id=s.id AND p.scope_id=s.scope_id AND p.owner_id=s.owner_id
    JOIN main.${selected.views} v ON v.id=p.current_view_id AND v.scope_id=s.scope_id AND v.series_id=s.id AND v.owner_id=s.owner_id
      AND v.source_id=s.source_id AND v.phase='current' AND v.source_publication_id=s.published_publication_id
      AND v.kind='promotion' AND v.base_view_id IS NULL AND v.base_content_revision=0
      AND v.generation_id=s.published_generation_id AND v.source_generation=? AND v.legacy_grant_id=s.current_grant_id AND v.legacy_authority_digest=?
      AND v.root_hash=? AND v.legacy_root_hash=v.root_hash AND v.realm_fingerprint=? AND v.legacy_realm_fingerprint=v.realm_fingerprint
    JOIN main.${selected.viewPublications} vp ON vp.id=v.publication_id AND vp.view_id=v.id AND vp.scope_id=v.scope_id AND vp.series_id=v.series_id
      AND vp.source_publication_id=v.source_publication_id AND vp.kind=v.kind AND vp.adoption_digest=v.adoption_digest
      AND vp.base_view_id IS v.base_view_id AND vp.base_content_revision=v.base_content_revision
    JOIN main.${materialization.continuationHeads} h ON h.id=? AND h.revision=? AND h.run_id=? AND h.progress_id=?
      AND h.scope_id=s.scope_id AND h.series_id=s.id AND h.generation_id=s.published_generation_id AND h.source_publication_id=s.published_publication_id
      AND h.grant_id=s.current_grant_id AND h.grant_epoch=s.grant_epoch
    JOIN main.${materialization.seals} z ON z.id=? AND z.scope_id=h.scope_id AND z.run_id=h.run_id AND z.progress_digest=? AND z.plan_digest=?
    JOIN main.${materialization.receipts} r ON r.id=z.receipt_id AND r.scope_id=z.scope_id AND r.run_id=z.run_id AND r.phase='publish' AND r.after_digest=z.progress_digest
    WHERE s.id=? AND s.scope_id=? AND s.owner_id=? AND s.source_id=? AND s.lifecycle='active' AND s.active_preparation_id IS NULL
      AND s.control_revision=? AND s.published_publication_id=? AND s.published_generation_id=? AND s.current_grant_id=? AND s.grant_epoch=? LIMIT 1`)
    .get(integer(generation.generation), hash(grant.authority_digest), owner.root_hash, owner.realm_fingerprint,
      continuation.headId, continuation.headRevision, continuation.runId, continuation.progressId, key(native.seal_id), continuation.progressDigest,
      hash(preparation.manifest_digest), seriesId, scope, owner.owner_id, key(source.source_id), integer(source.control_revision), publicationId,
      generationId, grantId, integer(grant.issued_epoch));
  if (!row) return notReady();
  const pointerRevision = integer(row.pointer_revision), contentRevision = integer(row.content_revision), exceptionRevision = integer(row.exception_revision, 0);
  const viewId = key(row.view_id), viewPublicationId = key(row.view_publication_id);
  if (pointerRevision > contentRevision || exceptionRevision >= contentRevision || exceptionRevision < retainedEpoch) return invalid();
  // A previously published positive-epoch run is itself qualified by the
  // immutable 025 witness; an inherited zero-epoch run has none by design.
  if (retainedEpoch > 0 && !db.query<Row>(`SELECT 1 FROM main.${forwardAppend.witnesses}
    WHERE id=? AND scope_id=? AND series_id=? AND view_id=? AND view_publication_id=? AND owner_id=? AND source_id=?
      AND generation_id=? AND logical_segment_id=? AND source_publication_id=? AND grant_id=? AND grant_epoch=? AND authority_digest=?
      AND root_hash=? AND realm_fingerprint=? AND exception_revision=? AND pointer_revision=? AND nominal_from=? AND nominal_until=?
      AND window_from_ms=? AND window_until_ms=? LIMIT 1`).get(continuation.runId, scope, seriesId, viewId, viewPublicationId, owner.owner_id,
      key(source.source_id), generationId, logicalSegmentId, publicationId, grantId, integer(grant.issued_epoch), hash(grant.authority_digest),
      owner.root_hash, owner.realm_fingerprint, retainedEpoch, pointerRevision, position.from, position.until, windowFromMs, windowUntilMs)) return invalid();
  return Object.freeze({ nominalUntil: position.until, windowUntilMs, viewId, viewPublicationId,
    pointerRevision, contentRevision, exceptionRevision, viewRevision: integer(row.view_revision) });
}

function createSourceReader(dependencies: CalendarSeriesNativeSourceDependencies, publishedWindow?: CalendarSeriesPublishedWindow,
  checkWindow?: () => void, forward = false): (context: DatabaseReadQueryContext, seriesId: string) => {
    readonly snapshot: CalendarSeriesCompilationSnapshot; readonly continuation: CalendarSeriesPublishedContinuation | null;
    readonly frontier: CalendarSeriesForwardPublishedFrontier | null;
  } {
  const r = calendarRecord(calendarValue(dependencies.owner), ['id', 'scope_id', 'owner_id', 'root_hash', 'realm_fingerprint', 'established']);
  const scopeId = stored(() => calendarScope(r.scope_id)), ownerId = key(r.owner_id), policyGeneration = hash(dependencies.policyGeneration);
  if (r.established !== 1 || r.id !== 'calendar:' + calendarHash(scopeId) || typeof r.realm_fingerprint !== 'string'
    || !/^sha256:[a-f0-9]{64}$/.test(r.realm_fingerprint)) return invalid();
  const owner = Object.freeze({ id: String(r.id), scope_id: scopeId, owner_id: ownerId, root_hash: hash(r.root_hash), realm_fingerprint: r.realm_fingerprint, established: 1 });
  const checkOwner = dependencies.assertOwnerCurrent.bind(dependencies), checkPolicy = dependencies.assertSeriesAuthorityCurrent.bind(dependencies), signal = dependencies.signal;
  if (!(signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  const guard = () => {
    signal.throwIfAborted(); synchronous(() => checkOwner(owner)); synchronous(() => checkPolicy(policyGeneration)); signal.throwIfAborted();
    if (publishedWindow) {
      checkWindow!();
      const now = calendarNow();
      if (now < publishedWindow.createdAtMs || now >= publishedWindow.expiresAtMs) throw new CalendarError('CALENDAR_NOT_READY');
    }
  };
  return (context, requestedId) => {
    guard(); const seriesId = calendarKey(requestedId), db = context.database, now = calendarNow();
    let continuation: CalendarSeriesPublishedContinuation | null = null;
    let forwardRows: { head: Row; run: Row; state: Row; progress: Row; native: Row } | null = null;
    if (forward) {
      // Require real main-schema tables. A missing historical profile marker
      // should fail with a Calendar error, not a raw SQLite lookup failure.
      const tables = db.query<Row>(`SELECT name FROM main.sqlite_schema WHERE type='table' AND name IN (?,?,?)`)
        .all(forwardAppend.state, forwardAppend.witnesses, '_migrations');
      if (tables.length !== 3 || !db.query<Row>(`SELECT 1 FROM main.${forwardAppend.state} s JOIN main._migrations m ON m.version='025'
        WHERE s.id='application' AND s.version=25 AND m.checksum=? LIMIT 1`).get(hashMigration(CALENDAR_SERIES_FORWARD_APPEND_MIGRATION))) return notReady();
    }
    const physical = db.query<Row>("SELECT * FROM _calendar_owner WHERE id='application'").get();
    const marker = db.query<Row>("SELECT version FROM _calendar_series_state WHERE id='application'").get();
    if (physical?.scope_id !== scopeId || physical.owner_id !== ownerId || marker?.version !== 20) return invalid();
    const source = db.query<Row>('SELECT * FROM calendar_series WHERE scope_id=? AND id=? LIMIT 1').get(scopeId, seriesId);
    if (!source) throw new CalendarError('CALENDAR_NOT_FOUND');
    if (source.owner_id !== ownerId || source.lifecycle !== 'active') throw new CalendarError('CALENDAR_NOT_READY');
    const sourceId = key(source.source_id), controlRevision = integer(source.control_revision), grantEpoch = integer(source.grant_epoch);
    if (sourceId !== 'series-source:' + calendarHash([scopeId, ownerId, seriesId])) return invalid();
    const publication = publishedWindow ? db.query<Row>('SELECT * FROM _calendar_series_publications WHERE scope_id=? AND id=? LIMIT 1')
      .get(scopeId, publishedWindow.sourcePublicationId) : null;
    if (publishedWindow ? source.active_preparation_id !== null || !publication || source.published_publication_id !== publication.id
      || source.published_generation_id !== publication.generation_id || publication.series_id !== seriesId || publication.owner_id !== ownerId
      || publication.source_id !== sourceId : source.active_preparation_id === null) throw new CalendarError('CALENDAR_NOT_READY');
    const originalPreparationId = key(publishedWindow ? publication!.preparation_id : source.active_preparation_id);
    const preparation = db.query<Row>('SELECT * FROM _calendar_series_preparations WHERE scope_id=? AND id=? LIMIT 1').get(scopeId, originalPreparationId);
    if (!preparation || preparation.series_id !== seriesId || (publishedWindow ? preparation.state !== 'published'
      || preparation.publication_id !== publication!.id : !['preparing', 'blocked'].includes(String(preparation.state)))) throw new CalendarError('CALENDAR_NOT_READY');
    const basePublicationId = publishedWindow ? key(publication!.id) : source.published_publication_id === null ? null : key(source.published_publication_id);
    const authoredBase = publishedWindow ? publication!.base_publication_id : basePublicationId;
    if (preparation.base_publication_id !== authoredBase || preparation.grant_id !== source.current_grant_id || preparation.grant_epoch !== grantEpoch) return invalid();
    const createdAt = integer(preparation.created_ms, 0), originalExpiry = integer(preparation.expires_ms, 0);
    if (originalExpiry <= createdAt) return invalid();
    const expiresAt = publishedWindow?.expiresAtMs ?? originalExpiry, preparationId = publishedWindow?.runId ?? originalPreparationId;
    if (now >= expiresAt) throw new CalendarError('CALENDAR_NOT_READY');
    const generationId = key(preparation.generation_id);
    const generation = db.query<Row>('SELECT * FROM _calendar_series_generations WHERE scope_id=? AND id=? LIMIT 1').get(scopeId, generationId);
    const grant = db.query<Row>('SELECT * FROM _calendar_series_grants WHERE scope_id=? AND id=? LIMIT 1').get(scopeId, key(source.current_grant_id));
    const receipt = db.query<Row>('SELECT * FROM _calendar_series_receipts WHERE scope_id=? AND id=? LIMIT 1').get(scopeId, hash(preparation.acceptance_receipt_id));
    if (!generation || !grant || !receipt || generation.series_id !== seriesId || grant.series_id !== seriesId || receipt.series_id !== seriesId
      || generation.kind !== 'timed-series-v1' || generation.base_publication_id !== authoredBase
      || generation.acceptance_receipt_id !== receipt.id || receipt.generation_id !== generationId || receipt.control_revision !== controlRevision
      || source.initial_acceptance_receipt_id !== receipt.id
      || receipt.preparation_id !== originalPreparationId || receipt.operation !== 'series.plan.accepted' || receipt.base_publication_id !== authoredBase
      || receipt.id !== calendarHash([scopeId, receipt.principal, receipt.request_id])
      || grant.owner_id !== ownerId || grant.source_id !== sourceId || grant.generation_id !== generationId || grant.source_generation !== generation.generation
      || grant.issuance_receipt_id !== receipt.id || grant.issued_epoch !== grantEpoch) return invalid();
    if (generation.policy_generation !== policyGeneration) throw new CalendarError('CALENDAR_POLICY_STALE');
    if (controlRevision !== 1 || generation.generation !== 1 || generation.predecessor_id !== null || authoredBase !== null
      || !publishedWindow && source.published_generation_id !== null) throw new CalendarError('CALENDAR_NOT_READY');
    const acceptedAt = integer(receipt.accepted_ms, 0);
    if (acceptedAt < createdAt || acceptedAt >= originalExpiry || acceptedAt > now || integer(grant.issued_ms, 0) < createdAt || integer(grant.issued_ms, 0) > acceptedAt
      || grant.authority_digest !== calendarHash(['calendar.series.authority.v1', owner, policyGeneration])) return invalid();
    if (publishedWindow && (publication!.generation_id !== generationId || publication!.source_generation !== generation.generation
      || publication!.grant_id !== grant.id || publication!.grant_epoch !== grantEpoch || publication!.manifest_digest !== preparation.manifest_digest
      || publication!.operation !== 'series.publication.applied' || integer(publication!.published_ms, 0) < acceptedAt)) return invalid();
    // Both source families have one un-split timed segment. The forward-only
    // path separately reads the live selected exception epoch; neither mode
    // expands or interprets selected exceptions as authored RRULE inputs.
    const segments = db.query<Row>('SELECT * FROM _calendar_series_segments WHERE scope_id=? AND series_id=? AND generation_id=? ORDER BY segment_key LIMIT 2')
      .all(scopeId, seriesId, generationId);
    const segment = segments[0];
    if (segments.length !== 1 || !segment || segment.segment_key !== 'original' || segment.predecessor_segment_id !== null || segment.nominal_cut !== null) {
      throw new CalendarError('CALENDAR_NOT_READY');
    }
    if (publishedWindow) {
      // A published authored marker alone cannot prove that its reservations
      // were materialized. Follow the indexed current continuation head, never
      // sort/scan all historical runs looking for the latest apparent success.
      const marker = db.query<Row>(`SELECT version FROM ${materialization.state} WHERE id='application'`).get();
      const logicalSegmentId = calendarHash(['calendar.series.segment.v1', scopeId, seriesId, segment.segment_key]);
      const head = db.query<Row>(`SELECT * FROM ${materialization.continuationHeads} WHERE scope_id=? AND series_id=? AND source_publication_id=? AND logical_segment_id=? LIMIT 1`)
        .get(scopeId, seriesId, key(publication!.id), logicalSegmentId);
      if (marker?.version !== 21 || !head || head.generation_id !== generationId || head.grant_id !== grant.id
        || head.grant_epoch !== grantEpoch || head.engine_generation !== generation.engine_generation) throw new CalendarError('CALENDAR_NOT_READY');
      const run = db.query<Row>(`SELECT * FROM ${materialization.runs} WHERE scope_id=? AND id=? LIMIT 1`).get(scopeId, key(head.run_id));
      const state = db.query<Row>(`SELECT * FROM ${materialization.runState} WHERE scope_id=? AND id=? LIMIT 1`).get(scopeId, key(head.run_id));
      const progress = db.query<Row>(`SELECT * FROM ${materialization.progress} WHERE scope_id=? AND id=? LIMIT 1`).get(scopeId, key(head.progress_id));
      const native = state?.publication_id === null || state?.publication_id === undefined ? null
        : db.query<Row>(`SELECT * FROM ${materialization.publications} WHERE scope_id=? AND id=? LIMIT 1`).get(scopeId, key(state.publication_id));
      if (!run || !state || !progress || !native || state.state !== 'published' || state.progress_id !== progress.id || progress.run_id !== run.id
        || native.run_id !== run.id || native.source_publication_id !== publication!.id || run.series_id !== seriesId || run.owner_id !== ownerId
        || run.generation_id !== generationId || run.grant_id !== grant.id || run.grant_epoch !== grantEpoch || run.source_publication_id !== publication!.id
        || run.source_id !== sourceId || run.root_hash !== owner.root_hash || run.realm_fingerprint !== owner.realm_fingerprint
        || run.engine_generation !== generation.engine_generation || run.policy_generation !== policyGeneration || run.plan_digest !== preparation.manifest_digest
        || run.resource_digest !== grant.resource_digest || !['nominal-range-complete', 'nominal-source-complete'].includes(String(progress.completion))) return invalid();
      const checkpoint = stored(() => calendarValue(JSON.parse(String(progress.checkpoint_json))));
      if (calendarJson(checkpoint) !== progress.checkpoint_json) return invalid();
      continuation = freeze({ headId: key(head.id), headRevision: integer(head.revision), runId: key(run.id), progressId: key(progress.id),
        progressDigest: hash(progress.after_digest), checkpoint });
      if (forward) forwardRows = { head, run, state, progress, native };
    }
    const authoring = stored(() => normalizeCalendarTimedSeriesAuthoring(JSON.parse(String(generation.authoring_json)), { maxResources: 16, maxParticipants: 100 }));
    const authoringDigest = calendarHash(authoring);
    if (calendarJson(authoring) !== generation.authoring_json || authoringDigest !== hash(generation.authoring_digest)
      || segment.source_digest !== authoringDigest || segment.local_from !== authoring.recurrence.localStart.slice(0, 10) || segment.local_until !== null
      || segment.start_json !== calendarJson({ localStart: authoring.recurrence.localStart, timeZone: authoring.recurrence.timeZone,
        fold: authoring.recurrence.fold, durationMilliseconds: authoring.recurrence.durationMilliseconds })
      || segment.rule_json !== calendarJson(authoring.recurrence.rule) || segment.template_json !== calendarJson(authoring.template)
      || grant.resource_ids_json !== calendarJson(authoring.template.resourceIds) || grant.resource_digest !== calendarHash(authoring.template.resourceIds)) return invalid();
    const operations = stored(() => JSON.parse(String(grant.operations_json))) as unknown;
    if (!Array.isArray(operations) || calendarJson(operations) !== calendarJson(['series.coverage.commit', 'series.coverage.prepare', 'series.coverage.reconcile'])) return invalid();
    const resourceRevisions = authoring.template.resourceIds.map(id => {
      const resource = db.query<Row>('SELECT id,revision,active FROM calendar_resources WHERE scope_id=? AND id=? LIMIT 1').get(scopeId, id);
      if (!resource || resource.active !== 1) throw new CalendarError('CALENDAR_NOT_READY');
      return { id, revision: integer(resource.revision) };
    });
    let frontier: CalendarSeriesForwardPublishedFrontier | null = null;
    if (forward) {
      if (!publication || !forwardRows || !continuation) return invalid();
      frontier = forwardFrontier(context, owner, source, publication, preparation, generation, grant, authoring, forwardRows, continuation);
    }
    const result: CalendarSeriesCompilationSnapshot = freeze({ kind: 'calendar-series-source-snapshot-v1', scopeId, ownerId, rootHash: owner.root_hash,
      realmFingerprint: owner.realm_fingerprint, sourceId, seriesId,
      segmentId: calendarHash(['calendar.series.segment.v1', scopeId, seriesId, segment.segment_key]), segmentRecordId: key(segment.id),
      generationId, sourceGeneration: integer(generation.generation), controlRevision, exceptionRevision: frontier?.exceptionRevision ?? 0,
      preparationId, basePublicationId, planManifestDigest: hash(preparation.manifest_digest), preparationExpiresAtMs: expiresAt,
      intentDigest: hash(receipt.digest), authoringDigest, engineGeneration: hash(generation.engine_generation), policyGeneration, authoring,
      grant: { grantId: key(grant.id), grantEpoch, authorityDigest: hash(grant.authority_digest), resourceDigest: hash(grant.resource_digest) }, resourceRevisions });
    guard();
    if (calendarNow() >= expiresAt) throw new CalendarError('CALENDAR_NOT_READY');
    return Object.freeze({ snapshot: result, continuation, frontier });
  };
}
