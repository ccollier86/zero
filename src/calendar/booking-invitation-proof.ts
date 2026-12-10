/** Private F6 proof kernel. No public route, directory lookup, staff authority, or reservation. */
import { timingSafeEqual } from 'node:crypto';
import { createOpaqueToken } from '../tokens/token-utils';
import { CalendarError } from './error';
import { calendarHash, calendarInteger, calendarKey, calendarRecord, calendarScope } from './validation';

const PURPOSE = 'calendar.booking.invitation';
const VERSION = 1;
const MAX_INSTANT = 8_640_000_000_000_000;
const MAX_REVISION = Number.MAX_SAFE_INTEGER;
const TOKEN_PREFIX = 'zcbi1_';
const ID_PREFIX = 'cbi1_';
// 32 bytes in canonical, unpadded base64url. The last symbol has two zero pad bits.
const OPAQUE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const HEX = /^[a-f0-9]{64}$/;
export const CALENDAR_BOOKING_INVITATION_MAX_TTL_MS = 7 * 86_400_000;

export interface CalendarBookingInvitationOwner {
  readonly scopeId: string;
  readonly ownerId: string;
  readonly rootHash: string;
}
/** Derived by trusted code from the exact current owner, booking policy, and
 * verified recipient. None of these fields may be supplied by the link bearer.
 * recipientBinding is a scope-bound opaque digest from identity verification,
 * never a raw principal, an email address, or an unkeyed hash of an address. */
export interface CalendarBookingInvitationBinding extends CalendarBookingInvitationOwner {
  readonly intakeId: string;
  readonly policyRevision: number;
  readonly policyDigest: string;
  readonly resourceSetDigest: string;
  readonly appointmentType: Readonly<{ id: string; revision: number }>;
  readonly recipientBinding: string;
}
/** Persist only this private record. Its lookup key is tokenDigest, not an
 * embedded tenant/recipient/resource ID. Rotations keep one stable logical ID. */
export interface CalendarBookingInvitationRecord {
  readonly version: typeof VERSION;
  readonly purpose: typeof PURPOSE;
  readonly id: string;
  readonly tokenDigest: string;
  readonly ownerDigest: string;
  readonly bindingDigest: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly revision: number;
  readonly state: 'open' | 'consumed' | 'revoked';
  readonly changedAtMs: number;
}
export interface CalendarBookingInvitationIssue {
  readonly record: CalendarBookingInvitationRecord;
  /** Call once, only after the record's creation/replacement is known durable.
   * Keep delivery confined to the eventual authorized channel; never log a token. */
  takeDeliveryToken(): string | null;
}
export interface CalendarBookingInvitationPresentation {
  readonly kind: 'booking-invitation-v1';
  readonly expiresAt: string;
}
/** Apply this as one compare-and-set against expected, in the same owner
 * transaction as any resulting booking or hold. Preparing it reserves nothing. */
export interface CalendarBookingInvitationTransition {
  readonly expected: CalendarBookingInvitationRecord;
  readonly replacement: CalendarBookingInvitationRecord;
}
export interface CalendarBookingInvitationRotation {
  readonly expected: CalendarBookingInvitationRecord;
  readonly issue: CalendarBookingInvitationIssue;
}

function invalid(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }
function exact(input: unknown, keys: readonly string[]): Record<string, unknown> {
  const record = calendarRecord(input, keys);
  if (Object.keys(record).length !== keys.length) return invalid();
  return record;
}
function instant(input: unknown): number { return calendarInteger(input, 0, MAX_INSTANT); }
function digest(input: unknown): string {
  if (typeof input !== 'string' || input.length !== 64 || !HEX.test(input)) return invalid();
  return input;
}
function opaque(input: unknown, prefix: string): input is string {
  return typeof input === 'string' && input.length === prefix.length + 43 && input.startsWith(prefix) && OPAQUE.test(input.slice(prefix.length));
}
function sameDigest(left: string, right: string): boolean {
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
function ownerDigest(scopeId: unknown, ownerId: unknown, rootHash: unknown): string {
  return calendarHash([PURPOSE, VERSION, 'owner', calendarScope(scopeId), calendarKey(ownerId), digest(rootHash)]);
}
export function calendarBookingInvitationOwnerDigest(input: CalendarBookingInvitationOwner): string {
  const o = exact(input, ['scopeId', 'ownerId', 'rootHash']);
  return ownerDigest(o.scopeId, o.ownerId, o.rootHash);
}
export function calendarBookingInvitationBindingDigests(input: CalendarBookingInvitationBinding) {
  const b = exact(input, ['scopeId', 'ownerId', 'rootHash', 'intakeId', 'policyRevision', 'policyDigest', 'resourceSetDigest', 'appointmentType', 'recipientBinding']);
  const type = exact(b.appointmentType, ['id', 'revision']), owner = ownerDigest(b.scopeId, b.ownerId, b.rootHash);
  const binding = calendarHash([PURPOSE, VERSION, 'binding', owner,
    calendarKey(b.intakeId), calendarInteger(b.policyRevision, 1), digest(b.policyDigest), digest(b.resourceSetDigest),
    calendarKey(type.id), calendarInteger(type.revision, 1), digest(b.recipientBinding)]);
  return { owner, binding };
}
/** Hash a strictly formed token for a bounded exact lookup. A digest is not a bearer token. */
export function calendarBookingInvitationTokenDigest(token: unknown): string | null {
  return opaque(token, TOKEN_PREFIX) ? calendarHash([PURPOSE, VERSION, 'bearer', token]) : null;
}
function checkLifetime(issuedAtMs: number, expiresAtMs: number): void {
  calendarInteger(expiresAtMs - issuedAtMs, 1, CALENDAR_BOOKING_INVITATION_MAX_TTL_MS);
}
export function readCalendarBookingInvitationRecord(input: unknown): CalendarBookingInvitationRecord | null {
  try {
    const r = exact(input, ['version', 'purpose', 'id', 'tokenDigest', 'ownerDigest', 'bindingDigest', 'issuedAtMs', 'expiresAtMs', 'revision', 'state', 'changedAtMs']);
    if (r.version !== VERSION || r.purpose !== PURPOSE || !opaque(r.id, ID_PREFIX)
      || r.state !== 'open' && r.state !== 'consumed' && r.state !== 'revoked') return null;
    const issuedAtMs = instant(r.issuedAtMs), expiresAtMs = instant(r.expiresAtMs), changedAtMs = instant(r.changedAtMs),
      revision = calendarInteger(r.revision, 1);
    checkLifetime(issuedAtMs, expiresAtMs);
    if (changedAtMs < issuedAtMs || (r.state === 'open' ? changedAtMs !== issuedAtMs : revision === 1)
      || r.state === 'consumed' && changedAtMs >= expiresAtMs) return null;
    return Object.freeze({ version: VERSION, purpose: PURPOSE, id: r.id, tokenDigest: digest(r.tokenDigest), ownerDigest: digest(r.ownerDigest),
      bindingDigest: digest(r.bindingDigest), issuedAtMs, expiresAtMs, changedAtMs, revision, state: r.state });
  } catch (error) {
    if (error instanceof CalendarError && error.code === 'CALENDAR_INPUT_INVALID') return null;
    throw error;
  }
}
function issue(id: string, owner: string, binding: string, revision: number, issuedAtMs: number, expiresAtMs: number): CalendarBookingInvitationIssue {
  checkLifetime(issuedAtMs, expiresAtMs);
  let token: string | null = TOKEN_PREFIX + createOpaqueToken();
  const record: CalendarBookingInvitationRecord = Object.freeze({ version: VERSION, purpose: PURPOSE, id,
    tokenDigest: calendarBookingInvitationTokenDigest(token)!, ownerDigest: owner, bindingDigest: binding,
    issuedAtMs, expiresAtMs, revision, state: 'open', changedAtMs: issuedAtMs });
  // The token is not an own data property, a serializable result, or a lookup key.
  return Object.freeze({ record, takeDeliveryToken() { const delivered = token; token = null; return delivered; } });
}

/** Call only after separate staff invite authority and recipient policy admission. */
export function issueCalendarBookingInvitation(binding: CalendarBookingInvitationBinding, nowMs: number, expiresAtMs: number): CalendarBookingInvitationIssue {
  const proof = calendarBookingInvitationBindingDigests(binding);
  return issue(ID_PREFIX + createOpaqueToken(), proof.owner, proof.binding, 1, instant(nowMs), instant(expiresAtMs));
}
function currentProof(retained: unknown, sought: string | null, binding: CalendarBookingInvitationBinding, now: number): CalendarBookingInvitationRecord | null {
  if (sought === null) return null;
  const row = readCalendarBookingInvitationRecord(retained);
  if (!row || row.state !== 'open' || row.issuedAtMs > now || now >= row.expiresAtMs || !sameDigest(row.tokenDigest, sought)) return null;
  const proof = calendarBookingInvitationBindingDigests(binding);
  return sameDigest(row.ownerDigest, proof.owner) && sameDigest(row.bindingDigest, proof.binding) ? row : null;
}
/** A deliberately uninformative miss for missing, wrong, expired, revoked,
 * superseded, consumed and corrupt proof records. No private scope, busy,
 * target, participant, digest, or internal ID appears in accepted views. */
export function inspectCalendarBookingInvitation(retained: unknown, token: unknown, binding: CalendarBookingInvitationBinding,
  nowMs: number): CalendarBookingInvitationPresentation | null {
  const row = currentProof(retained, calendarBookingInvitationTokenDigest(token), binding, instant(nowMs));
  return row ? Object.freeze({ kind: 'booking-invitation-v1', expiresAt: new Date(row.expiresAtMs).toISOString() }) : null;
}
function transition(row: CalendarBookingInvitationRecord, state: 'consumed' | 'revoked', now: number): CalendarBookingInvitationTransition {
  const replacement = Object.freeze({ ...row, revision: row.revision + 1, state, changedAtMs: now });
  return Object.freeze({ expected: row, replacement });
}
/** This proof is intentionally single-use. A CAS miss is not acceptance or
 * permission to try another record; reconcile the original booking receipt. */
export function prepareCalendarBookingInvitationConsumption(retained: unknown, token: unknown, binding: CalendarBookingInvitationBinding,
  expectedRevision: number, nowMs: number): CalendarBookingInvitationTransition | null {
  const submittedTokenDigest = calendarBookingInvitationTokenDigest(token);
  return submittedTokenDigest === null ? null : prepareCalendarBookingInvitationAuthenticatedDigestConsumption(retained, submittedTokenDigest, binding,
    expectedRevision, nowMs);
}
/** Private signed-writer boundary only. The parent must hash an actual bearer
 * token from the current request, never accept a precomputed digest from it. */
export function prepareCalendarBookingInvitationAuthenticatedDigestConsumption(retained: unknown, submittedTokenDigest: string,
  binding: CalendarBookingInvitationBinding, expectedRevision: number, nowMs: number): CalendarBookingInvitationTransition | null {
  const now = instant(nowMs), expected = calendarInteger(expectedRevision, 1, MAX_REVISION - 1);
  const row = currentProof(retained, digest(submittedTokenDigest), binding, now);
  return row?.revision === expected ? transition(row, 'consumed', now) : null;
}
function currentControl(retained: unknown, invitationId: unknown, expectedRevision: number, now: number): CalendarBookingInvitationRecord | null {
  if (!opaque(invitationId, ID_PREFIX)) return invalid();
  const expected = calendarInteger(expectedRevision, 1, MAX_REVISION - 1), row = readCalendarBookingInvitationRecord(retained);
  return row?.id === invitationId && row.revision === expected && row.state === 'open' && row.issuedAtMs <= now ? row : null;
}
/** Separate staff authority must precede revocation. Retiring a link remains
 * possible after expiry or loss of the old recipient/policy, without resolving
 * either of them. The exact private owner and invitation still must match. */
export function prepareCalendarBookingInvitationRevocation(retained: unknown, owner: CalendarBookingInvitationOwner,
  invitationId: string, expectedRevision: number, nowMs: number): CalendarBookingInvitationTransition | null {
  const now = instant(nowMs), row = currentControl(retained, invitationId, expectedRevision, now);
  if (!row) return null;
  return sameDigest(row.ownerDigest, calendarBookingInvitationOwnerDigest(owner)) ? transition(row, 'revoked', now) : null;
}
/** Rotate one open invitation, retaining its exact binding (including recipient
 * and policy). Old tokens cease to resolve when the CAS commits. A different
 * binding requires a separately authorized issuance, never a token refresh. */
export function prepareCalendarBookingInvitationRotation(retained: unknown, binding: CalendarBookingInvitationBinding,
  invitationId: string, expectedRevision: number, nowMs: number, expiresAtMs: number): CalendarBookingInvitationRotation | null {
  const now = instant(nowMs), expires = instant(expiresAtMs);
  checkLifetime(now, expires);
  const row = currentControl(retained, invitationId, expectedRevision, now);
  if (!row) return null;
  const proof = calendarBookingInvitationBindingDigests(binding);
  return sameDigest(row.ownerDigest, proof.owner) && sameDigest(row.bindingDigest, proof.binding)
    ? Object.freeze({ expected: row, issue: issue(row.id, row.ownerDigest, row.bindingDigest, row.revision + 1, now, expires) }) : null;
}
