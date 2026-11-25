/** Native-only selected-view attachment prerequisite. No actor/command is
 * registered here. Callers must hold verified and current SYSTEM transition,
 * fixed successor realm, file identity and final-commit fence capabilities.
 * The resulting fact is not permission to bypass canonical editOne admission. */
import { types as utilTypes } from 'node:util';
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { createDatabaseRef } from '../databases/database-file';
import { validateDatabaseFileIdentityProof } from '../databases/database-file-identity';
import type { DatabaseReadQueryContext, DatabaseRealm, DatabaseWriteCommandContext } from '../databases/database-realm';
import { hashMigration, hashSchemaSnapshot, snapshotDeclaredTables } from '../migrations/schema-snapshot';
import type { Row, TableSchema } from '../sync/types';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { CALENDAR_SERIES_CHILD_TABLES as t } from './realm-series-children-migration';
import { CALENDAR_SERIES_MATERIALIZATION_TABLES as n } from './realm-series-materialization-migration';
import { CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION, CALENDAR_SERIES_OWNER_ATTACHMENT_TABLES as a, calendarSeriesOwnerAttachmentTables } from './realm-series-owner-attachment-migration';
import { calendarSeriesChildEditRealm } from './series-child-edit-realm';
import { calendarSeriesChildrenRealm } from './series-children-realm';
import type { CalendarSeriesOwnerContinuityBinding, CalendarSeriesOwnerContinuityRecord } from './series-owner-continuity';
import { calendarHash, calendarInteger, calendarKey, calendarRecord, calendarScope, calendarValue } from './validation';

export const CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION = 'calendar.series.owner-continuity.022-to-024.v1' as const;
export type CalendarSeriesOwnerAttachmentTransition = CalendarSeriesOwnerContinuityRecord & {
  readonly kind: typeof CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION;
};

declare const ownerAuthority: unique symbol;
export interface CalendarSeriesOwnerAttachmentAuthority {
  readonly [ownerAuthority]: true;
  /** For a future real native final edge; never a request-derived callback. */
  assertCurrent(): void;
}

export interface CalendarSeriesOwnerAttachmentAuthorityOptions {
  /** Actor-imported current fixed 024 realm, never a caller-selected profile. */
  readonly successorRealm: DatabaseRealm;
  /** Actual applied 022→024 SYSTEM transition read by the native broker. */
  readonly transition: CalendarSeriesOwnerAttachmentTransition;
  /** Re-check SYSTEM row/transition and exact current physical binding. No
   * waiting, I/O polling or app-supplied closures in this authority boundary. */
  assertTransitionCurrent(transition: CalendarSeriesOwnerAttachmentTransition): undefined;
}

interface BoundAuthority {
  readonly transition: CalendarSeriesOwnerAttachmentTransition;
  assertCurrent(): void;
}
const authorities = new WeakMap<object, BoundAuthority>();
const validatedSuccessorRealms = new WeakSet<DatabaseRealm>();
const HEX = /^[a-f0-9]{64}$/u;
const FINGERPRINT = /^sha256:[a-f0-9]{64}$/u;
const INSTANCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SOURCE_GENERATIONS = '_calendar_series_generations';
const SOURCE_PUBLICATIONS = '_calendar_series_publications';
const SOURCE_GRANTS = '_calendar_series_grants';

function fail(code: 'CALENDAR_CONFIG_INVALID' | 'CALENDAR_FORBIDDEN' | 'CALENDAR_NOT_READY' | 'CALENDAR_STATE_INVALID' = 'CALENDAR_STATE_INVALID'): never {
  throw new CalendarError(code);
}
const ownerTuple = (owner: CalendarOwnerRecord) => [owner.id, owner.scope_id, owner.owner_id, owner.root_hash, owner.realm_fingerprint, owner.established];
export function calendarSeriesOwnerAttachmentTransitionId(predecessor: CalendarOwnerRecord, successor: CalendarOwnerRecord, binding: CalendarSeriesOwnerContinuityBinding): string {
  return calendarHash([CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, ownerTuple(predecessor), ownerTuple(successor),
    [binding.databaseRef, binding.instanceId, binding.realmName, binding.fileIdentity.device, binding.fileIdentity.inode]]);
}

function owner(value: unknown, fingerprint: string): CalendarOwnerRecord {
  const row = calendarRecord(value, ['id','scope_id','owner_id','root_hash','realm_fingerprint','established']);
  const scope = calendarScope(row.scope_id), id = 'calendar:' + calendarHash(scope);
  if (row.id !== id || row.established !== 1 || row.realm_fingerprint !== fingerprint || typeof row.root_hash !== 'string' || !HEX.test(row.root_hash)) return fail();
  return Object.freeze({ id, scope_id: scope, owner_id: calendarKey(row.owner_id), root_hash: row.root_hash, realm_fingerprint: fingerprint, established: 1 });
}

function transition(value: unknown, successorRealm: DatabaseRealm): CalendarSeriesOwnerAttachmentTransition {
  const t = calendarRecord(calendarValue(value), ['kind','transitionId','predecessor','successor','binding','status','preparedMs','appliedMs']);
  if (t.kind !== CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION || t.status !== 'applied') return fail('CALENDAR_NOT_READY');
  const predecessor = owner(t.predecessor, calendarSeriesChildrenRealm.fingerprint), successor = owner(t.successor, successorRealm.fingerprint);
  if (predecessor.id !== successor.id || predecessor.scope_id !== successor.scope_id || predecessor.owner_id !== successor.owner_id
    || predecessor.root_hash !== successor.root_hash) return fail();
  const b = calendarRecord(t.binding, ['databaseRef','realmName','instanceId','fileIdentity']);
  if (b.databaseRef !== createDatabaseRef(predecessor.id) || b.realmName !== successorRealm.name || typeof b.instanceId !== 'string' || !INSTANCE.test(b.instanceId)) return fail();
  const binding = Object.freeze({ databaseRef: createDatabaseRef(predecessor.id), instanceId: b.instanceId, realmName: successorRealm.name,
    fileIdentity: validateDatabaseFileIdentityProof(b.fileIdentity) });
  const transitionId = calendarSeriesOwnerAttachmentTransitionId(predecessor, successor, binding);
  if (transitionId !== t.transitionId) return fail();
  return Object.freeze({ kind: CALENDAR_SERIES_OWNER_ATTACHMENT_TRANSITION, transitionId, predecessor, successor, binding,
    status: 'applied', preparedMs: calendarInteger(t.preparedMs), appliedMs: calendarInteger(t.appliedMs) });
}

function frozenRealmData(value: unknown, seen: WeakSet<object>): boolean {
  // Handler functions are code references, not mutable descriptor data; the
  // frozen containing registry retains the exact reference.
  if (typeof value !== 'object' || value === null || seen.has(value)) return true;
  if (utilTypes.isProxy(value) || !Object.isFrozen(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype && prototype !== Array.prototype) return false;
  seen.add(value);
  return Reflect.ownKeys(value).every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return !!descriptor && Object.hasOwn(descriptor, 'value') && frozenRealmData(descriptor.value, seen);
  });
}

function assertSuccessorRealm(realm: DatabaseRealm): void {
  if (validatedSuccessorRealms.has(realm)) return;
  const old = calendarSeriesChildEditRealm.migrationChecksums, newest = realm.migrationChecksums.at(-1);
  if (realm.name !== calendarSeriesChildrenRealm.name || realm.version !== '24' || !FINGERPRINT.test(realm.fingerprint)
    || realm.migrationChecksums.length !== old.length + 1 || newest?.version !== '024' || newest.checksum !== hashMigration(CALENDAR_SERIES_OWNER_ATTACHMENT_MIGRATION)
    || old.some((m,i) => realm.migrationChecksums[i]?.version !== m.version || realm.migrationChecksums[i]?.checksum !== m.checksum)
    || realm.schemaChecksum !== hashSchemaSnapshot(snapshotDeclaredTables(calendarSeriesOwnerAttachmentTables() as Record<string, TableSchema>))) return fail('CALENDAR_CONFIG_INVALID');
  // Framework-defined profiles are fixed and deeply detached. Do not make a
  // mutable descriptor, accessor, or Proxy valid forever after one call.
  if (frozenRealmData(realm, new WeakSet())) validatedSuccessorRealms.add(realm);
}

/** A version label or caller-object fingerprint is insufficient. Verify the
 * exact descriptor on first use, and current native evidence on every use. */
export function createCalendarSeriesOwnerAttachmentAuthority(options: CalendarSeriesOwnerAttachmentAuthorityOptions): CalendarSeriesOwnerAttachmentAuthority {
  const realm = options.successorRealm;
  assertSuccessorRealm(realm);
  const attested = transition(options.transition, realm), guard = options.assertTransitionCurrent;
  if (typeof guard !== 'function') return fail('CALENDAR_CONFIG_INVALID');
  const assertCurrent = () => {
    const value = invokeSynchronousAuthCallback(() => guard.call(options, attested), {
      component: 'calendar-series', invariant: 'series-owner-attachment-guard-is-synchronous', message: 'Calendar owner transition guards must not yield.',
    });
    if (value !== undefined) return fail('CALENDAR_CONFIG_INVALID');
  };
  const authority = Object.freeze({ assertCurrent }) as CalendarSeriesOwnerAttachmentAuthority;
  assertCurrent(); authorities.set(authority, Object.freeze({ transition: attested, assertCurrent }));
  return authority;
}

type Reader = Pick<DatabaseWriteCommandContext['db'], 'get' | 'hasTable'>;
function readOnly(context: DatabaseReadQueryContext): Reader {
  return {
    hasTable: table => context.database.query("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table) !== null,
    // All names originate in the fixed point-reader below, never request data.
    get: (table, id) => context.database.query<Row>(`SELECT * FROM main.${table} WHERE id=? LIMIT 1`).get(id),
  };
}
function requireAuthority(authority: CalendarSeriesOwnerAttachmentAuthority): BoundAuthority {
  const bound = authorities.get(authority); if (!bound) return fail('CALENDAR_FORBIDDEN');
  bound.assertCurrent(); return bound;
}
function load(reader: Reader, table: string, id: string, scope: string): Row {
  const row = reader.get(table, id);
  if (!row || row.scope_id !== scope) return fail('CALENDAR_NOT_READY');
  return row;
}
function field(value: unknown): string { return calendarKey(value); }
function selected(reader: Reader, proof: CalendarSeriesOwnerAttachmentTransition, seriesId: string) {
  if (!reader.hasTable(a.attachments)) return fail('CALENDAR_NOT_READY');
  const { scope_id: scope, owner_id: sameOwner, root_hash: root, realm_fingerprint: issuer } = proof.predecessor;
  const privateOwner = load(reader, '_calendar_owner', 'application', scope), pointer = load(reader, t.current, seriesId, scope);
  const source = load(reader, 'calendar_series', seriesId, scope);
  if (privateOwner.owner_id !== sameOwner || pointer.owner_id !== sameOwner || pointer.series_id !== seriesId || source.owner_id !== sameOwner) return fail('CALENDAR_FORBIDDEN');
  if (typeof pointer.current_view_id !== 'string' || source.active_preparation_id !== null) return fail('CALENDAR_NOT_READY');
  const view = load(reader, t.views, pointer.current_view_id, scope);
  if (view.phase !== 'current' || view.kind !== 'promotion' || view.series_id !== seriesId || view.owner_id !== sameOwner || view.source_id !== source.source_id
    || view.root_hash !== root || view.legacy_root_hash !== root || view.realm_fingerprint !== issuer || view.legacy_realm_fingerprint !== issuer
    || view.generation_id !== source.published_generation_id || view.source_publication_id !== source.published_publication_id) return fail('CALENDAR_NOT_READY');
  const publication = load(reader, t.viewPublications, field(view.publication_id), scope);
  if (publication.view_id !== view.id || publication.series_id !== seriesId || publication.kind !== 'promotion'
    || publication.source_publication_id !== view.source_publication_id || publication.adoption_digest !== view.adoption_digest) return fail();
  const generation = load(reader, SOURCE_GENERATIONS, field(view.generation_id), scope), sourcePublication = load(reader, SOURCE_PUBLICATIONS, field(view.source_publication_id), scope);
  const grant = load(reader, SOURCE_GRANTS, field(view.legacy_grant_id), scope);
  if (generation.series_id !== seriesId || generation.generation !== view.source_generation || sourcePublication.series_id !== seriesId
    || sourcePublication.owner_id !== sameOwner || sourcePublication.source_id !== source.source_id || sourcePublication.generation_id !== generation.id
    || sourcePublication.source_generation !== generation.generation || sourcePublication.grant_id !== grant.id || sourcePublication.grant_epoch !== grant.issued_epoch
    || grant.series_id !== seriesId || grant.owner_id !== sameOwner || grant.source_id !== source.source_id || grant.generation_id !== generation.id
    || grant.source_generation !== generation.generation || grant.authority_digest !== view.legacy_authority_digest
    || grant.authority_digest !== calendarHash(['calendar.series.authority.v1', proof.predecessor, generation.policy_generation])) return fail();
  const identity: Row = { id: view.id, scope_id: scope, series_id: seriesId, owner_id: sameOwner, source_id: source.source_id, root_hash: root,
    predecessor_realm_fingerprint: issuer, successor_realm_fingerprint: proof.successor.realm_fingerprint,
    transition_id: proof.transitionId, database_ref: proof.binding.databaseRef, instance_id: proof.binding.instanceId, purpose: 'editOne',
    generation_id: generation.id, source_generation: generation.generation, source_publication_id: sourcePublication.id, view_publication_id: publication.id,
    legacy_grant_id: grant.id, legacy_grant_epoch: grant.issued_epoch, legacy_authority_digest: grant.authority_digest, legacy_resource_digest: grant.resource_digest,
    policy_digest: generation.policy_generation, adoption_digest: publication.adoption_digest, pointer_revision: pointer.pointer_revision,
    child_root: publication.child_root, resource_root: publication.resource_root };
  return { identity, pointer, view, publication };
}

function verify(reader: Reader, proof: CalendarSeriesOwnerAttachmentTransition, seriesId: string): Readonly<Row> {
  const { identity, pointer, view, publication } = selected(reader, proof, seriesId);
  const stored = load(reader, a.attachments, field(identity.id), proof.successor.scope_id);
  if (Object.entries(identity).some(([key, value]) => stored[key] !== value) || calendarInteger(stored.content_revision, 1) > calendarInteger(pointer.content_revision, 1)
    || calendarInteger(stored.view_revision, 1) > calendarInteger(view.revision, 1) || calendarInteger(stored.attached_ms) < calendarInteger(publication.published_ms)) return fail();
  return Object.freeze({ ...stored });
}

/** Authority check and tracked issuance in one writer transaction. Existing
 * exact evidence reconciles without a new attach, even after later same-view
 * content changes; changing the selected pointer never reuses this evidence. */
export function attachCalendarSeriesSelectedOwner(context: DatabaseWriteCommandContext, authority: CalendarSeriesOwnerAttachmentAuthority,
  seriesId: string): Readonly<Row> {
  const bound = requireAuthority(authority), id = calendarKey(seriesId);
  return context.db.transaction(db => {
    const { identity, pointer, view, publication } = selected(db, bound.transition, id);
    if (db.get(a.attachments, field(identity.id))) {
      const retained = verify(db, bound.transition, id); bound.assertCurrent(); return retained;
    }
    const has = (table: string, field?: string, values?: readonly string[]) => (values ?? [undefined]).some(value => db.find(table, { select: ['id'], limit: 1,
      ...(field && value !== undefined ? { filters: [{ type: 'field', field, operator: 'eq', value }] } : {}) }).length !== 0);
    if (pointer.exception_revision !== 0 || pointer.last_batch_id !== publication.receipt_id || view.child_root !== publication.child_root || view.resource_root !== publication.resource_root
      || view.child_count !== publication.child_count || view.resource_count !== publication.resource_count
      || has(n.runState, 'state', ['preparing','blocked','sealed']) || has(n.claims) || has(n.cellBuilders) || has(t.claims)
      || has(t.views, 'phase', ['pending','ready']) || has(t.changes, 'state', ['preparing','blocked'])
      || ([[t.capacity,t.heads], [t.capacity,t.resources], [t.capacity,t.directory], [n.capacity,n.selectors], [n.capacity,n.workingMembers]] as const)
        .some(([table, key]) => { const row = db.get(table, key); return !row || row.pending_count !== 0 || row.retiring_count !== 0; })) return fail('CALENDAR_NOT_READY');
    const row = Object.freeze({ ...identity, content_revision: pointer.content_revision, view_revision: view.revision,
      attached_ms: calendarInteger(Date.now(), calendarInteger(publication.published_ms)) });
    bound.assertCurrent(); db.createStrict(a.attachments, row); bound.assertCurrent(); return row;
  });
}

/** Internal writer/read proof only. The caller still needs canonical human,
 * policy and final native commit admission for an actual booking edit. */
export function assertCalendarSeriesSelectedOwnerAttachment(context: DatabaseWriteCommandContext | DatabaseReadQueryContext,
  authority: CalendarSeriesOwnerAttachmentAuthority, seriesId: string): Readonly<Row> {
  const bound = requireAuthority(authority);
  const reader = 'db' in context ? context.db : readOnly(context);
  const retained = verify(reader, bound.transition, calendarKey(seriesId)); bound.assertCurrent(); return retained;
}

/** Trusted preflight for a possible first edit. A snapshot is not an attached
 * fact or permission to commit; the tracked writer still rechecks drain and
 * creates the actual attachment in the same transaction as the edit. */
export function inspectCalendarSeriesOwnerAttachmentTarget(context: DatabaseReadQueryContext,
  authority: CalendarSeriesOwnerAttachmentAuthority, seriesId: string): Readonly<Row> {
  const bound = requireAuthority(authority), reader = readOnly(context), id = calendarKey(seriesId);
  const { identity, pointer, view } = selected(reader, bound.transition, id);
  const target = reader.get(a.attachments, field(identity.id)) ? verify(reader, bound.transition, id)
    : Object.freeze({ ...identity, content_revision: calendarInteger(pointer.content_revision, 1), view_revision: calendarInteger(view.revision, 1) });
  bound.assertCurrent(); return target;
}
