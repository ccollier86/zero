/** Reads and mutations use the parent Calendar client's generation and abort boundary. */
import type { CalendarOperations, CalendarOperationsInspection, CalendarOperationsOptions, CalendarOperationsReceipt,
  CalendarOperationsRule, CalendarOperationsSelection } from '../../calendar/operations-contracts';
import { calendarMutationFailure } from './calendar-mutation';

interface Transport {
  call(path: string, method?: string, body?: unknown, signal?: AbortSignal, dispatched?: () => void): Promise<unknown>;
  read<T>(path: string, parse: (value: unknown) => T, method?: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  record(value: unknown, fields: readonly string[]): Record<string, unknown>;
  requestKey(value: unknown): string;
  integer(value: unknown, min?: number, max?: number): number;
  values(value: unknown, max: number): unknown[];
  readSignal(value: unknown): AbortSignal | undefined;
}
function invalid(): never { throw new TypeError('Invalid Calendar operation.'); }
function flag(value: unknown) { return typeof value === 'boolean' ? value : invalid(); }
function digest(value: unknown) { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : invalid(); }
function choice<const T extends readonly string[]>(value: unknown, allowed: T): T[number] {
  return typeof value === 'string' && allowed.includes(value) ? value : invalid();
}
function same(a: CalendarOperationsSelection, b: CalendarOperationsSelection) {
  return a.id === b.id && a.epoch === b.epoch && a.policyDigest === b.policyDigest;
}
export function createCalendarOperationsClient({ call, read, record, requestKey, integer, values, readSignal }: Transport): CalendarOperations {
  function ruleKey(value: unknown) { const key = requestKey(value); return key.length <= 64 ? key : invalid(); }
  function time(value: unknown) { return integer(value, 0, 8_640_000_000_000_000); }
  function selection(value: unknown) {
    const r = record(value, ['id', 'epoch', 'policyDigest']);
    return Object.freeze({ id: digest(r.id), epoch: integer(r.epoch, 1), policyDigest: digest(r.policyDigest) });
  }
  function budget(value: unknown) {
    const r = record(value, ['used', 'limit', 'remaining']), used = integer(r.used), limit = integer(r.limit), remaining = integer(r.remaining);
    if (remaining !== Math.max(0, limit - used)) return invalid();
    return Object.freeze({ used, limit, remaining });
  }
  function rule(value: unknown): CalendarOperationsRule {
    const r = record(value, ['ruleId', 'selection', 'state', 'configured', 'pendingControl', 'downstream', 'capacity']);
    const control = r.pendingControl === null ? null : record(r.pendingControl, ['action', 'epoch', 'lastFailure', 'nextAttemptMs']);
    const jobs = r.downstream === null ? null : record(r.downstream, ['state', 'generation', 'revision', 'matchesPolicy']);
    const limits = r.capacity === null ? null : record(r.capacity, ['activeSchedules', 'retainedSchedules', 'retainedOccurrences']);
    return Object.freeze({
      ruleId: ruleKey(r.ruleId), configured: flag(r.configured), state: choice(r.state, ['activating', 'active', 'retired']), selection: selection(r.selection),
      pendingControl: control && Object.freeze({ action: choice(control.action, ['activate', 'retire']), epoch: integer(control.epoch, 1),
        nextAttemptMs: time(control.nextAttemptMs), lastFailure: control.lastFailure === null ? null : choice(control.lastFailure,
          ['JOBS_CAPACITY', 'JOBS_OUTCOME_UNKNOWN', 'JOBS_NOT_READY', 'JOBS_REVISION_CONFLICT',
            'JOBS_DEFINITION_UNAVAILABLE', 'JOBS_AUTHORITY_RETIRED', 'CALENDAR_NOT_READY', 'INTEGRATION_RETRY']) }),
      downstream: jobs && Object.freeze({ state: choice(jobs.state, ['active', 'retired']), generation: integer(jobs.generation, 1),
        revision: integer(jobs.revision, 1), matchesPolicy: flag(jobs.matchesPolicy) }),
      capacity: limits && Object.freeze({ activeSchedules: budget(limits.activeSchedules),
        retainedSchedules: budget(limits.retainedSchedules), retainedOccurrences: budget(limits.retainedOccurrences) }),
    });
  }
  function inspection(value: unknown): CalendarOperationsInspection | null {
    const inspection = record(value, ['inspection']).inspection;
    if (inspection === null) return null;
    const r = record(inspection, ['inspectedAtMs', 'retained', 'dispatch', 'effects', 'rules', 'evidenceOwnerRequired', 'snapshot']);
    const rules = values(r.rules, 8).map(rule), retained = record(r.retained, ['policies', 'intents']);
    const d = record(r.dispatch, ['pending', 'unknown', 'blocked', 'accepted', 'claimed']);
    const e = record(r.effects, ['admittedButUnsettled', 'reminders']);
    const n = e.reminders === undefined ? null : record(e.reminders, ['nativeNotice', 'emptyAudience', 'unknown', 'reviewRequired', 'email']);
    const mail = n?.email === undefined ? null : record(n.email, ['accepted', 'rejected', 'partial', 'suppressed', 'unknown']);
    if (mail && (mail.unknown && !n?.unknown || mail.partial && (!mail.accepted || !mail.rejected && !mail.suppressed))) return invalid();
    if (r.snapshot !== 'separate-source-and-jobs-observations' || r.evidenceOwnerRequired !== true
      || new Set(rules.map(item => item.ruleId)).size !== rules.length || n && (n.reviewRequired && !n.unknown || n.unknown && !e.admittedButUnsettled)) return invalid();
    return Object.freeze({ inspectedAtMs: time(r.inspectedAtMs), rules: Object.freeze(rules), evidenceOwnerRequired: true, snapshot: r.snapshot,
      retained: Object.freeze({ policies: budget(retained.policies), intents: budget(retained.intents) }),
      dispatch: Object.freeze({ pending: flag(d.pending), unknown: flag(d.unknown), blocked: flag(d.blocked), accepted: flag(d.accepted), claimed: flag(d.claimed) }),
      effects: Object.freeze({ admittedButUnsettled: flag(e.admittedButUnsettled),
        ...(n ? { reminders: Object.freeze({ nativeNotice: flag(n.nativeNotice), emptyAudience: flag(n.emptyAudience),
          ...(mail ? { email: Object.freeze({ accepted: flag(mail.accepted), rejected: flag(mail.rejected), partial: flag(mail.partial),
            suppressed: flag(mail.suppressed), unknown: flag(mail.unknown) }) } : {}),
          unknown: flag(n.unknown), reviewRequired: flag(n.reviewRequired) }) } : {}) }) });
  }
  function receipt(value: unknown, requestId: string): CalendarOperationsReceipt {
    const r = record(value, ['requestId', 'action', 'ruleId', 'expected', 'policy', 'localState', 'changed', 'acceptedAtMs']);
    const expected = selection(r.expected), policy = selection(r.policy), changed = flag(r.changed);
    const action = choice(r.action, ['retire', 'reactivate']), localState = action === 'retire' ? 'retired' : 'activating';
    if (r.requestId !== requestId || r.localState !== localState || (action === 'retire' ? !same(expected, policy)
      : !changed || policy.epoch !== expected.epoch + 1 || policy.id === expected.id)) return invalid();
    return Object.freeze({ requestId, action, ruleId: ruleKey(r.ruleId), expected, policy, localState, changed, acceptedAtMs: time(r.acceptedAtMs) });
  }
  async function submit(action: CalendarOperationsReceipt['action'], ruleId: string, options: CalendarOperationsOptions) {
    const id = ruleKey(ruleId), input = record(options, ['expected', 'idempotencyKey', 'signal']);
    const expected = selection(input.expected), idempotencyKey = requestKey(input.idempotencyKey), signal = readSignal({ signal: input.signal });
    let dispatched = false;
    try {
      const result = receipt(await call('/operations/rules/' + encodeURIComponent(id) + '/' + action,
        'POST', { expected, idempotencyKey }, signal, () => { dispatched = true; }), idempotencyKey);
      if (result.action !== action || result.ruleId !== id || !same(result.expected, expected)) return invalid();
      return result;
    } catch (error) { if (!dispatched) throw error; throw calendarMutationFailure(error, idempotencyKey); }
  }
  return Object.freeze<CalendarOperations>({
    inspect: options => read('/operations', inspection, 'GET', undefined, readSignal(options)),
    requests: Object.freeze<CalendarOperations['requests']>({ get(key, options) {
      const id = requestKey(key);
      return read('/operations/requests/' + encodeURIComponent(id), value => {
        const item = record(value, ['receipt']).receipt;
        return item === null ? null : receipt(item, id);
      }, 'GET', undefined, readSignal(options));
    } }),
    retire: (id, options) => submit('retire', id, options),
    reactivate: (id, options) => submit('reactivate', id, options),
  });
}
