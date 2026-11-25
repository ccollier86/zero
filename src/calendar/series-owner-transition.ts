/** Offline owner-transition state machine. The concrete native driver owns the
 * root/liveness fence, readonly file proofs and existing-only actor preparation.
 * This module never turns a journal row or a migration version into authority. */
import type { ReactiveDB } from '../sync/reactive-db';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { calendarSeriesAdoptedEditRealm as adoptedSuccessor } from './series-adopted-edit-realm';
import { calendarSeriesChildrenRealm as predecessor } from './series-children-realm';
import { calendarSeriesChildEditRealm as successor } from './series-child-edit-realm';
import {
  assertCalendarSeriesAdoptedOwnerContinuityCanPublish, assertCalendarSeriesAdoptedOwnerContinuityExclusive, assertCalendarSeriesOwnerContinuityExclusive,
  completeCalendarSeriesAdoptedOwnerContinuity, inspectCalendarSeriesAdoptedOwnerContinuitySchema,
  installCalendarSeriesAdoptedOwnerContinuitySchema, prepareCalendarSeriesAdoptedOwnerContinuity, readCalendarSeriesAdoptedOwnerContinuity,
  completeCalendarSeriesOwnerContinuity, inspectCalendarSeriesOwnerContinuitySchema,
  installCalendarSeriesOwnerContinuitySchema, prepareCalendarSeriesOwnerContinuity, readCalendarSeriesOwnerContinuity,
  type CalendarSeriesAdoptedOwnerContinuityApplied, type CalendarSeriesOwnerContinuityBinding, type CalendarSeriesOwnerContinuityRecord,
} from './series-owner-continuity';
import { calendarHash, calendarJson, calendarScope } from './validation';

export interface CalendarSeriesOwnerTransitionInspection {
  readonly profile: 'predecessor' | 'successor';
  readonly binding: CalendarSeriesOwnerContinuityBinding;
}

/** @internal Neither an API DTO nor a way for an application to mint proof.
 * The test harness implements this seam without any physical qualification. */
export interface CalendarSeriesOwnerTransitionDriver {
  assertOfflineRootCurrent(): void;
  assertFilePinCurrent(pin: CalendarSeriesOwnerContinuityBinding): void;
  inspect(owner: CalendarOwnerRecord, pin?: CalendarSeriesOwnerContinuityBinding): CalendarSeriesOwnerTransitionInspection;
  /** Does not acknowledge until the claim has stopped mutating the file. */
  prepareSuccessor(journal: CalendarSeriesOwnerContinuityRecord): Promise<void>;
  /** A short exclusive SYSTEM turn, never held across a file/actor await. */
  systemTurn<T>(operation: () => T): Promise<T>;
}

export interface CalendarSeriesOwnerTransitionResult {
  readonly status: 'settled' | 'already-applied';
  readonly transition: CalendarSeriesOwnerContinuityRecord;
}

export interface CalendarSeriesAdoptedOwnerTransitionResult extends CalendarSeriesOwnerTransitionResult {
  readonly transition: CalendarSeriesAdoptedOwnerContinuityApplied;
}

function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }
function notReady(): never { throw new CalendarError('CALENDAR_NOT_READY'); }
function conflict(): never { throw new CalendarError('CALENDAR_REVISION_CONFLICT', 'not-committed'); }
function currentOwner(system: Pick<ReactiveDB, 'prepare'>, id: string): CalendarOwnerRecord | null {
  const statement = system.prepare('SELECT id,scope_id,owner_id,root_hash,realm_fingerprint,established FROM main._calendar_owners WHERE id=?');
  try { return statement.get(id) as CalendarOwnerRecord | null; } finally { statement.finalize(); }
}
function sameBinding(a: CalendarSeriesOwnerContinuityBinding, b: CalendarSeriesOwnerContinuityBinding): boolean {
  return a.databaseRef === b.databaseRef && a.realmName === b.realmName && a.instanceId === b.instanceId
    && a.fileIdentity.device === b.fileIdentity.device && a.fileIdentity.inode === b.fileIdentity.inode;
}
function sameOwner(a: CalendarOwnerRecord | null, b: CalendarOwnerRecord): boolean { return a !== null && calendarJson(a) === calendarJson(b); }

/**
 * Exact 022→023 file transition only. It does not attach historical selected
 * views to the successor for edits; those stay readable but unwriteable.
 * Never replay fresh migration from a bare successor or a mismatched file.
 */
export async function advanceCalendarSeriesOwnerTransition(system: ReactiveDB, scopeInput: string, rootHash: string,
  driver: CalendarSeriesOwnerTransitionDriver): Promise<CalendarSeriesOwnerTransitionResult> {
  return advance(system, scopeInput, rootHash, driver, 'single-child-edits-v1');
}

/** Exact 022→024 only. Never promote a bare 023 or 024 file to adopted proof. */
export async function advanceCalendarSeriesAdoptedOwnerTransition(system: ReactiveDB, scopeInput: string, rootHash: string,
  driver: CalendarSeriesOwnerTransitionDriver): Promise<CalendarSeriesAdoptedOwnerTransitionResult> {
  const result = await advance(system, scopeInput, rootHash, driver, 'adopted-child-edits-v1');
  const transition = result.transition;
  if (!('kind' in transition) || transition.status !== 'applied' || transition.appliedMs === null) return invalid();
  return Object.freeze({ status: result.status, transition: transition as CalendarSeriesAdoptedOwnerContinuityApplied });
}

async function advance(system: ReactiveDB, scopeInput: string, rootHash: string, driver: CalendarSeriesOwnerTransitionDriver,
  profile: 'single-child-edits-v1' | 'adopted-child-edits-v1'): Promise<CalendarSeriesOwnerTransitionResult> {
  const adopted = profile === 'adopted-child-edits-v1', target = adopted ? adoptedSuccessor : successor;
  const inspectJournal = adopted ? inspectCalendarSeriesAdoptedOwnerContinuitySchema : inspectCalendarSeriesOwnerContinuitySchema;
  const readJournal = adopted ? readCalendarSeriesAdoptedOwnerContinuity : readCalendarSeriesOwnerContinuity;
  const installJournal = adopted ? installCalendarSeriesAdoptedOwnerContinuitySchema : installCalendarSeriesOwnerContinuitySchema;
  const prepareJournal = adopted ? prepareCalendarSeriesAdoptedOwnerContinuity : prepareCalendarSeriesOwnerContinuity;
  const completeJournal = adopted ? completeCalendarSeriesAdoptedOwnerContinuity : completeCalendarSeriesOwnerContinuity;
  driver.assertOfflineRootCurrent();
  const scope = calendarScope(scopeInput), id = 'calendar:' + calendarHash(scope);
  const row = currentOwner(system, id);
  if (!row) return notReady();
  if (row.id !== id || row.scope_id !== scope || row.root_hash !== rootHash || row.established !== 1
    || !/^[a-f0-9]{64}$/.test(rootHash) || !/^cal_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(row.owner_id)) return invalid();
  if (row.realm_fingerprint !== predecessor.fingerprint && row.realm_fingerprint !== target.fingerprint) return notReady();
  (adopted ? assertCalendarSeriesAdoptedOwnerContinuityExclusive : assertCalendarSeriesOwnerContinuityExclusive)(system, id);
  const journalState = inspectJournal(system);
  if (journalState === 'invalid') return invalid();
  const prior = journalState === 'ready' ? readJournal(system, id) : null;
  if (prior && !sameOwner(row, prior.status === 'applied' ? prior.successor : prior.predecessor)) return conflict();
  if (!prior && row.realm_fingerprint !== predecessor.fingerprint) return notReady();

  const source = driver.inspect(row, prior?.binding);
  driver.assertOfflineRootCurrent();
  if (prior && !sameBinding(source.binding, prior.binding)) return conflict();
  if (prior?.status === 'applied') {
    if (source.profile !== 'successor' || !sameOwner(currentOwner(system, id), prior.successor)) return conflict();
    return Object.freeze({ status: 'already-applied', transition: prior });
  }
  if (!prior && source.profile !== 'predecessor') return notReady();
  if (adopted) assertCalendarSeriesAdoptedOwnerContinuityCanPublish(system);
  const prepared = prior ?? await driver.systemTurn(() => system.transaction(() => {
    driver.assertOfflineRootCurrent();
    driver.assertFilePinCurrent(source.binding);
    if (!sameOwner(currentOwner(system, id), row)) return conflict();
    installJournal(system, true);
    return prepareJournal(system, { owner: row, binding: source.binding });
  }));
  driver.assertOfflineRootCurrent();
  if (prepared.status !== 'prepared' || !sameOwner(currentOwner(system, id), prepared.predecessor)
    || !sameBinding(prepared.binding, source.binding)) return conflict();
  if (source.profile === 'predecessor') await driver.prepareSuccessor(prepared);
  driver.assertOfflineRootCurrent();
  const proven = driver.inspect(prepared.successor, prepared.binding);
  driver.assertOfflineRootCurrent();
  if (proven.profile !== 'successor' || !sameBinding(proven.binding, prepared.binding)) return conflict();
  const result = await driver.systemTurn(() => {
    driver.assertOfflineRootCurrent();
    driver.assertFilePinCurrent(prepared.binding);
    return completeJournal(system, prepared.transitionId, { owner: prepared.successor, binding: proven.binding });
  });
  driver.assertOfflineRootCurrent();
  return Object.freeze({ status: 'settled', transition: result });
}
