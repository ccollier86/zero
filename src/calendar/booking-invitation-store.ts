/** Unregistered private 031 writer primitives. No authority or booking policy is inferred from a token. */
import { types as utilTypes } from 'node:util';
import type { DatabaseWriteCommandContext } from '../databases/database-realm';
import type { Row } from '../sync/types';
import { calendarBookingInvitationBindingDigests, calendarBookingInvitationOwnerDigest,
  prepareCalendarBookingInvitationAuthenticatedDigestConsumption, prepareCalendarBookingInvitationRevocation, readCalendarBookingInvitationRecord,
  type CalendarBookingInvitationBinding, type CalendarBookingInvitationOwner, type CalendarBookingInvitationRecord } from './booking-invitation-proof';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { CALENDAR_BOOKING_INVITATION_LIFETIME_LIMIT, CALENDAR_BOOKING_INVITATION_TABLES as t } from './realm-booking-invitation-migration';
import { CALENDAR_SERIES_HORIZON_REDRIVE_TABLES as prior } from './realm-series-horizon-redrive-migration';
import { calendarInteger, calendarKey, calendarRecord } from './validation';

export interface CalendarBookingInvitationIssueReceipt {
  readonly invitationId: string;
  readonly revision: 1;
  readonly expiresAt: string;
}
export interface CalendarBookingInvitationRevocationReceipt {
  readonly invitationId: string;
  readonly revision: number;
  readonly state: 'revoked';
}
type BookingCommit = (context: DatabaseWriteCommandContext) => void;
const MAX_TIME = 8_640_000_000_000_000;
function unavailable(): never { throw new CalendarError('CALENDAR_NOT_FOUND'); }
function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function conflict(): never { throw new CalendarError('CALENDAR_INTENT_CONFLICT'); }
function at(): number { return calendarInteger(calendarNow(), 0, MAX_TIME); }
function trustedOwner(context: DatabaseWriteCommandContext, owner: CalendarBookingInvitationOwner): string {
  const db = context.db;
  if (!db.hasTable(t.state) || !db.hasTable(t.ledger) || !db.hasTable(prior.state)
    || db.get(t.state, 'application')?.version !== 31 || db.get(prior.state, 'application')?.version !== 30) {
    throw new CalendarError('CALENDAR_NOT_READY');
  }
  const digest = calendarBookingInvitationOwnerDigest(owner), local = db.get('_calendar_owner', 'application');
  if (local?.scope_id !== owner.scopeId || local.owner_id !== owner.ownerId
    || context.writerPolicy === undefined || calendarRecord(context.writerPolicy).rootHash !== owner.rootHash) {
    throw new CalendarError('CALENDAR_FORBIDDEN');
  }
  return digest;
}
function fromStorage(row: Row): CalendarBookingInvitationRecord {
  const proof = readCalendarBookingInvitationRecord({ version: 1, purpose: 'calendar.booking.invitation', id: row.id, tokenDigest: row.token_digest,
    ownerDigest: row.owner_digest, bindingDigest: row.binding_digest, issuedAtMs: row.issued_ms, expiresAtMs: row.expires_ms,
    revision: row.revision, state: row.state, changedAtMs: row.changed_ms });
  return proof ?? invalid();
}
function exactBinding(ownerDigest: string, approvedBinding: CalendarBookingInvitationBinding): string {
  const expected = calendarBookingInvitationBindingDigests(approvedBinding);
  if (expected.owner !== ownerDigest) throw new CalendarError('CALENDAR_FORBIDDEN');
  return expected.binding;
}
function issuanceReceipt(proof: CalendarBookingInvitationRecord): CalendarBookingInvitationIssueReceipt {
  return Object.freeze({ invitationId: proof.id, revision: 1, expiresAt: new Date(proof.expiresAtMs).toISOString() });
}

/** Staff authority, current eligibility, and an authenticated detached owner
 * must come from a future private wrapper. The parent mints and supplies only
 * the portable proof record; it reveals its token after a known commit. */
export function issueCalendarBookingInvitationOnWriter(context: DatabaseWriteCommandContext, owner: CalendarBookingInvitationOwner,
  approvedBinding: CalendarBookingInvitationBinding, mintedRecord: unknown): CalendarBookingInvitationIssueReceipt {
  return context.db.transaction(db => {
    const ownerDigest = trustedOwner(context, owner), binding = exactBinding(ownerDigest, approvedBinding);
    const proof = readCalendarBookingInvitationRecord(mintedRecord);
    if (!proof || proof.state !== 'open' || proof.revision !== 1) throw new CalendarError('CALENDAR_INPUT_INVALID');
    if (proof.ownerDigest !== ownerDigest || proof.bindingDigest !== binding) return conflict();
    const existing = db.get(t.ledger, proof.id);
    if (existing) {
      const original = fromStorage(existing);
      if (original.ownerDigest !== proof.ownerDigest || original.bindingDigest !== proof.bindingDigest || original.tokenDigest !== proof.tokenDigest
        || original.issuedAtMs !== proof.issuedAtMs || original.expiresAtMs !== proof.expiresAtMs) return conflict();
      return issuanceReceipt(original); // Retained original acceptance, never a fresh token or reopening.
    }
    const now = at();
    if (proof.issuedAtMs > now || proof.expiresAtMs <= now) return unavailable();
    const latest = db.find(t.ledger, { select: ['ordinal'], order: [{ field: 'ordinal', direction: 'desc' }], limit: 1 });
    const used = latest.length === 0 ? 0 : calendarInteger(latest[0]?.ordinal, 1, CALENDAR_BOOKING_INVITATION_LIFETIME_LIMIT);
    if (used >= CALENDAR_BOOKING_INVITATION_LIFETIME_LIMIT) throw new CalendarError('CALENDAR_CAPACITY');
    if (db.find(t.ledger, { select: ['id'], filters: [{ type: 'field', field: 'token_digest', operator: 'eq', value: proof.tokenDigest }], limit: 1 }).length) {
      return conflict();
    }
    db.createStrict(t.ledger, { id: proof.id, ordinal: used + 1, token_digest: proof.tokenDigest, owner_digest: proof.ownerDigest,
      binding_digest: proof.bindingDigest, issued_ms: proof.issuedAtMs, expires_ms: proof.expiresAtMs, revision: 1, state: 'open', changed_ms: proof.issuedAtMs });
    return issuanceReceipt(proof);
  });
}

/** Staff's separate revoke right is checked by the future registered wrapper.
 * No expired recipient or old booking-policy lookup is needed to close a link. */
export function revokeCalendarBookingInvitationOnWriter(context: DatabaseWriteCommandContext, owner: CalendarBookingInvitationOwner,
  invitationId: string, expectedRevision: number): CalendarBookingInvitationRevocationReceipt {
  return context.db.transaction(db => {
    const ownerDigest = trustedOwner(context, owner), id = calendarKey(invitationId, 48), expected = calendarInteger(expectedRevision, 1, 1);
    const row = db.get(t.ledger, id);
    if (!row || row.owner_digest !== ownerDigest) return unavailable();
    const proof = fromStorage(row);
    const receipt = Object.freeze({ invitationId: id, revision: expected + 1, state: 'revoked' as const });
    if (proof.state === 'revoked' && proof.revision === expected + 1) return receipt;
    const change = prepareCalendarBookingInvitationRevocation(proof, owner, id, expected, at());
    if (!change) return unavailable();
    if (!db.updateIfCurrent(t.ledger, id, { state: change.replacement.state, revision: change.replacement.revision,
      changed_ms: change.replacement.changedAtMs }, row)) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    return receipt;
  });
}

/** Called only by a registered writer with a verified parent envelope binding
 * the digest of a freshly submitted bearer (not a caller-supplied digest) to
 * the current trusted recipient/selection. Do not expose it as a route or pass
 * the raw bearer to the database actor. The invitation is not a CalendarActor.
 *
 * Use inside the fresh callback of the canonical booking receipt path, after
 * exact receipt reconciliation. The callback must use this writer's actual
 * booking/hold admission and throw on every denial; it is not IPC payload or an
 * out-of-transaction service. Both writes roll back on any callback/commit failure. */
export function consumeCalendarBookingInvitationOnWriter(context: DatabaseWriteCommandContext, owner: CalendarBookingInvitationOwner,
  approvedBinding: CalendarBookingInvitationBinding, submittedTokenDigest: string, expectedRevision: number, commit: BookingCommit): void {
  if (typeof commit !== 'function' || utilTypes.isProxy(commit) || utilTypes.isAsyncFunction(commit)) return invalid();
  context.db.transaction(db => {
    const ownerDigest = trustedOwner(context, owner);
    exactBinding(ownerDigest, approvedBinding);
    const expected = calendarInteger(expectedRevision, 1, 1), started = at();
    if (typeof submittedTokenDigest !== 'string' || submittedTokenDigest.length !== 64 || !/^[a-f0-9]{64}$/.test(submittedTokenDigest)) {
      return unavailable();
    }
    const matches = db.find(t.ledger, { filters: [
      { type: 'field', field: 'token_digest', operator: 'eq', value: submittedTokenDigest },
      { type: 'field', field: 'owner_digest', operator: 'eq', value: ownerDigest },
    ], limit: 1 });
    const row = matches[0];
    if (!row) return unavailable();
    const proof = fromStorage(row), change = prepareCalendarBookingInvitationAuthenticatedDigestConsumption(proof,
      submittedTokenDigest, approvedBinding, expected, started);
    if (!change) return unavailable();
    // Consume before the synchronous booking body so no reentrant invocation can
    // use it, while the enclosing writer still owns rollback of both sides.
    if (!db.updateIfCurrent(t.ledger, proof.id, { state: change.replacement.state, revision: change.replacement.revision,
      changed_ms: change.replacement.changedAtMs }, row)) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
    const output: unknown = commit(context);
    if (output !== undefined) {
      if (utilTypes.isPromise(output)) { try { Promise.prototype.then.call(output, undefined, () => {}); } catch {} }
      return invalid(); // No yielding or returned failure envelope may commit consumption.
    }
    const finished = at();
    if (finished < started || finished >= proof.expiresAtMs) return unavailable();
  });
}
