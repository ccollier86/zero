/** Private parent-side edit broker. Actor claims are derived from a live
 * admitted request, never copied from the authored payload. */
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { cloneDatabaseSerializableValue, type DatabaseSerializableValue } from '../databases/database-operations';
import type { CalendarRequestAuthority } from './authority';
import type { CalendarParticipantDirectory } from './participants-directory';
import type { CalendarOwnerRecord } from './owner-schema';
import type { CalendarSeriesOwnerAttachmentTransition } from './series-owner-attachment';
import { CalendarError } from './error';
import { calendarActor, nextCalendarRevision } from './realm-model';
import { normalizeCalendarSeriesChildEditRequest, type CalendarSeriesChildEditRequest } from './series-child-edit-intent';
import { CALENDAR_SERIES_CHILD_EDIT_COMMAND, CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, CALENDAR_SERIES_CHILD_EDIT_RECEIPT, calendarSeriesChildEditOwner,
  calendarSeriesChildEditLimits, calendarSeriesChildEditWireTransition, calendarSeriesChildEditWireWitness, type CalendarSeriesChildEditLimits } from './series-child-edit-wire';
import type { CalendarSeriesChildEditReceipt } from './series-child-edit-writer';
import type { CalendarSeriesNativeTransport } from './series-native-transport';
import { calendarJson, calendarKey, calendarRecord } from './validation';

interface ReadOptions { readonly signal: AbortSignal; readonly guard: () => void }
interface CommandOptions extends ReadOptions {
  readonly requestId: string;
  /** Mandatory. Runtime must capture this alongside real DatabaseCommitAuthority. */
  readonly finalCommitGuard: () => void;
}
export interface CalendarSeriesChildEditBrokerDependencies {
  readonly owner: CalendarOwnerRecord;
  readonly signal: AbortSignal;
  readonly transport: CalendarSeriesNativeTransport;
  readonly limits: CalendarSeriesChildEditLimits;
  readonly participants?: Pick<CalendarParticipantDirectory, 'assertBindable'>;
  /** Private live SYSTEM reader. Never populated by request intent. */
  readOwnerTransition?(expected?: CalendarSeriesOwnerAttachmentTransition): CalendarSeriesOwnerAttachmentTransition | null;
  assertOwnerCurrent(owner: CalendarOwnerRecord): void;
  assertSeriesPolicyCurrent(scope: ServiceDataScope, generation: string): void;
  query(name: typeof CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT | typeof CALENDAR_SERIES_CHILD_EDIT_RECEIPT,
    input: DatabaseSerializableValue, options: ReadOptions): Promise<unknown>;
  command(name: typeof CALENDAR_SERIES_CHILD_EDIT_COMMAND, input: DatabaseSerializableValue, options: CommandOptions): Promise<unknown>;
}
export interface CalendarSeriesChildEditBroker {
  editOne(authority: CalendarRequestAuthority, requestId: string, input: unknown): Promise<CalendarSeriesChildEditReceipt>;
  reconcile(authority: CalendarRequestAuthority, requestId: string, input: unknown): Promise<CalendarSeriesChildEditReceipt | null>;
}
function check(run: () => unknown) {
  const result = invokeSynchronousAuthCallback(run, { component: 'calendar-series', invariant: 'series-child-edit-parent-guard-is-synchronous',
    message: 'Calendar edit guards must not yield.' });
  if (result !== undefined) throw new CalendarError('CALENDAR_FORBIDDEN');
}
function acceptedReceipt(value: unknown, request: CalendarSeriesChildEditRequest): CalendarSeriesChildEditReceipt {
  try {
    const r = calendarRecord(value, ['operation', 'requestId', 'id', 'revision']);
    const operation = request.intent.operation === 'cancel' ? 'series.child.cancelled' : 'series.child.replaced';
    const revision = nextCalendarRevision(request.intent.expectedChildRevision);
    if (r.operation === operation && r.requestId === request.requestId && r.id === request.intent.appointmentId && r.revision === revision) {
      return Object.freeze({ operation, requestId: request.requestId, id: request.intent.appointmentId, revision });
    }
  } catch { /* Never present a malformed native result as accepted. */ }
  throw new CalendarError('CALENDAR_STATE_INVALID');
}

export function createCalendarSeriesChildEditBroker(deps: CalendarSeriesChildEditBrokerDependencies): CalendarSeriesChildEditBroker {
  const limits = calendarSeriesChildEditLimits(deps.limits), owner = Object.freeze({ ...deps.owner }), transport = deps.transport, directory = deps.participants;
  const participantMethod = directory?.assertBindable, bindTargets = participantMethod?.bind(directory);
  const checkOwner = deps.assertOwnerCurrent.bind(deps), checkPolicy = deps.assertSeriesPolicyCurrent.bind(deps);
  const readOwnerTransition = deps.readOwnerTransition?.bind(deps);
  const query = deps.query.bind(deps), command = deps.command.bind(deps);
  function capture(authority: CalendarRequestAuthority, requestId: string, input: unknown) {
    const scope = authority.scope, originalSignal = authority.signal, actor = Object.freeze(calendarActor(authority.actor));
    const actorJson = calendarJson(actor), requestGuard = authority.guard.bind(authority), confirm = authority.confirm.bind(authority);
    if (!(originalSignal instanceof AbortSignal) || serviceDataScopeKey(scope) !== actor.scopeId) throw new CalendarError('CALENDAR_FORBIDDEN');
    const selected = calendarSeriesChildEditOwner(owner, actor);
    if (transport.writerPolicy.rootHash !== selected.root_hash || transport.writerPolicy.realmFingerprint !== selected.realm_fingerprint) throw new CalendarError('CALENDAR_NOT_READY');
    const signal = AbortSignal.any([deps.signal, originalSignal]);
    const guard = () => {
      signal.throwIfAborted();
      check(requestGuard); check(() => checkOwner(selected));
      if (authority.scope !== scope || authority.signal !== originalSignal || serviceDataScopeKey(scope) !== actor.scopeId
        || calendarJson(authority.actor) !== actorJson) throw new CalendarError('CALENDAR_FORBIDDEN');
      signal.throwIfAborted();
    };
    guard();
    const request = normalizeCalendarSeriesChildEditRequest(input, () => ({ scopeId: actor.scopeId, principal: actor.principal, requestId: calendarKey(requestId) }));
    const read = { actor, owner: selected, requestId: request.requestId, edit: request.intent };
    return { actor, selected, scope, request, read, signal, guard, confirm: async () => { guard(); await confirm(); guard(); } };
  }
  return Object.freeze({
    async reconcile(authority: CalendarRequestAuthority, requestId: string, input: unknown): Promise<CalendarSeriesChildEditReceipt | null> {
      const c = capture(authority, requestId, input);
      const prior = await query(CALENDAR_SERIES_CHILD_EDIT_RECEIPT, cloneDatabaseSerializableValue(c.read), c);
      await c.confirm();
      // Null is not proof that another in-flight writer will not commit later.
      return prior === null ? null : acceptedReceipt(prior, c.request);
    },
    async editOne(authority: CalendarRequestAuthority, requestId: string, input: unknown): Promise<CalendarSeriesChildEditReceipt> {
      const c = capture(authority, requestId, input);
      const proof = readOwnerTransition?.();
      const ownerTransition = proof ? calendarSeriesChildEditWireTransition(proof, c.actor, c.selected) : undefined;
      const transitionArgs = ownerTransition === undefined ? {} : { ownerTransition };
      const preflight = calendarRecord(await query(CALENDAR_SERIES_CHILD_EDIT_PREFLIGHT, cloneDatabaseSerializableValue({ ...c.read, limits, ...transitionArgs }), c),
        ['kind', 'receipt', 'witness']);
      await c.confirm();
      if (preflight.kind === 'accepted' && !Object.hasOwn(preflight, 'witness')) return acceptedReceipt(preflight.receipt, c.request);
      if (preflight.kind !== 'fresh' || Object.hasOwn(preflight, 'receipt')) throw new CalendarError('CALENDAR_STATE_INVALID');
      const witness = calendarSeriesChildEditWireWitness(preflight.witness);
      const assertFresh = () => {
        c.guard();
        if (readOwnerTransition) {
          const live = readOwnerTransition(ownerTransition);
          if (ownerTransition ? calendarJson(live) !== calendarJson(ownerTransition) : live !== null) {
            throw new CalendarError('CALENDAR_NOT_READY');
          }
        }
        if (witness.policyGeneration !== null) check(() => checkPolicy(c.scope, witness.policyGeneration!));
        if (witness.addedParticipants.length) {
          if (!bindTargets) throw new CalendarError('CALENDAR_NOT_READY');
          if (deps.participants !== directory || directory?.assertBindable !== participantMethod) throw new CalendarError('CALENDAR_POLICY_STALE');
          check(() => bindTargets(c.scope, witness.addedParticipants));
        }
        c.guard();
      };
      assertFresh();
      const packet = transport.sealChildEdit({ actor: c.actor, owner: c.selected, request: c.request, limits, witness, ...transitionArgs });
      const finalCommitGuard = () => { transport.assertPacketCurrent(packet); assertFresh(); transport.assertPacketCurrent(packet); };
      finalCommitGuard();
      const result = await command(CALENDAR_SERIES_CHILD_EDIT_COMMAND, cloneDatabaseSerializableValue(packet.envelope),
        { signal: c.signal, guard: c.guard, finalCommitGuard, requestId: packet.transportKey });
      try { await c.confirm(); return acceptedReceipt(result, c.request); }
      catch { throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN'); }
    },
  });
}
