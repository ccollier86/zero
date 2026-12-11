/** Only the native, owner-bound Calendar integration transport can select
 * these operations. No request facade or user-supplied receipt is admitted. */
import type { DatabaseReadQueryContext, DatabaseWriteCommandContext } from '../databases/database-realm';
import { CalendarError, calendarCommand, calendarRead } from './error';
import { calendarNow } from './hold-time';
import { assertIntegrationOwner, integrationContext, integrationInputRecord, integrationOwner } from './integration-model';
import { admitCalendarNativeReminderEffectOnWriter, calendarReminderEmailEffectId, readCalendarNativeReminderEffect,
  settleCalendarNativeReminderEffectOnWriter, type CalendarNativeReminderEffectIntent, type CalendarNativeReminderEffectView } from './integration-native-reminder-effect';
import { calendarCurrentAppointmentParticipants } from './participant-bindings';
import { REMINDER_EMAIL, REMINDER_PENDING } from './reminder-migration';
import { calendarHash, calendarInteger, calendarKey } from './validation';

const outcomes = ['accepted', 'rejected', 'unknown', 'ineligible', 'suppressed'] as const;
export type CalendarEmailOutcome = typeof outcomes[number];
export function calendarEmailRequestId(intentId: string, ordinal: number) {
  return calendarHash(['calendar-email-attempt-v1', intentId, ordinal]);
}

function readOwner(context: DatabaseReadQueryContext, input: unknown, fields: readonly string[]) {
  const r = integrationInputRecord(input, fields), { scopeId, expectedOwnerId: ownerId } = integrationOwner(r);
  const assertCurrent = () => {
    if (!context.database.query("SELECT 1 FROM _calendar_owner WHERE id='application' AND scope_id=? AND owner_id=?").get(scopeId, ownerId)) {
      throw new CalendarError('CALENDAR_STATE_INVALID');
    }
  };
  assertCurrent(); return { r, scopeId, ownerId, assertCurrent };
}

export const calendarReminderQueries = Object.freeze({
  'calendar.reminder.emailReceipt': (context: DatabaseReadQueryContext, input: unknown) => calendarRead(() => {
    const owner = readOwner(context, input, ['id']), id = calendarKey(owner.r.id);
    const view = readCalendarNativeReminderEffect(context, owner, id);
    if (!view || view.state === 'awaiting-execution' || view.intent.rule.channel !== 'email') throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    const rows = context.database.query<{ id: string; nonce: string; ordinal: number; outcome: CalendarEmailOutcome }>(
      `SELECT id,nonce,ordinal,outcome FROM ${REMINDER_EMAIL} WHERE intent_id=? AND scope_id=? ORDER BY ordinal LIMIT 101`).all(id, owner.scopeId);
    if (rows.length !== view.intent.candidateUserIds.length) return null;
    for (const [ordinal, row] of rows.entries()) {
      if (row.ordinal !== ordinal || row.id !== calendarEmailRequestId(id, ordinal) || row.nonce !== view.admission.nonce
        || !outcomes.includes(row.outcome)) throw new CalendarError('CALENDAR_STATE_INVALID');
    }
    const has = (code: CalendarEmailOutcome) => rows.some(row => row.outcome === code);
    if (has('unknown')) return null;
    const acceptance = has('accepted') ? has('rejected') || has('suppressed') ? 'email-partial' : 'email-accepted'
      : has('rejected') ? 'email-rejected' : has('suppressed') ? 'email-suppressed' : 'empty-audience';
    return { effectId: calendarReminderEmailEffectId(view.intent), acceptance, notificationId: null };
  }),
  'calendar.reminder.effect': (context: DatabaseReadQueryContext, input: unknown) => calendarRead(() => {
    const owner = readOwner(context, input, ['id']);
    return readCalendarNativeReminderEffect(context, owner, calendarKey(owner.r.id));
  }),
  'calendar.reminder.pending': (context: DatabaseReadQueryContext, input: unknown) => calendarRead(() => {
    const owner = readOwner(context, input, []);
    return context.database.query<{ id: string; attempts: number }>(`SELECT id,attempts FROM ${REMINDER_PENDING}
      WHERE scope_id=? AND next_attempt_ms<=? ORDER BY next_attempt_ms,id LIMIT 16`).all(owner.scopeId, calendarNow());
  }),
});

function writeOwner(context: DatabaseWriteCommandContext, input: unknown, fields: readonly string[]) {
  const r = integrationInputRecord(input, ['id', ...fields]), owner = integrationOwner(r), id = calendarKey(r.id);
  const assertCurrent = () => assertIntegrationOwner(context, owner);
  assertCurrent();
  const stored = integrationContext(context, owner.scopeId, id), view = stored.view();
  if (view.policy.adapter !== 'native-reminder-v1' || view.input.kind !== 'calendar-reminder-v1' || view.input.intentId !== id
    || !view.registration || view.registration.state !== 'active') throw new CalendarError('CALENDAR_FORBIDDEN');
  const assertBound = (intent: CalendarNativeReminderEffectIntent) => {
    if (intent.intentId !== id || intent.sourceEffectId !== stored.intent.source_effect_id || intent.appointmentId !== stored.intent.appointment_id
      || intent.appointmentRevision !== stored.intent.appointment_revision || intent.rule.id !== view.ruleId || intent.rule.epoch !== view.policyEpoch
      || intent.rule.version !== view.policy.ruleVersion || intent.rule.channel !== view.policy.channel || intent.rule.policyHash !== view.registration!.policyHash
      || intent.rule.workflowHash !== calendarHash(view.policy.source.workflow) || intent.dueAtMs !== stored.intent.due_ms
      || intent.expiresAtMs !== stored.intent.expires_ms) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
  };
  return { r, id, stored, view, assertBound, registration: view.registration,
    owner: { scopeId: owner.scopeId, ownerId: owner.expectedOwnerId, assertCurrent } };
}

export const calendarReminderCommands = Object.freeze({
  'calendar.reminder.emailRecord': (context: DatabaseWriteCommandContext, input: unknown) => calendarCommand(() => {
    const { r, id, owner, assertBound } = writeOwner(context, input, ['nonce', 'instanceId', 'first', 'outcomes']);
    const view = context.query('calendar.reminder.effect', { id, scopeId: owner.scopeId, expectedOwnerId: owner.ownerId }) as unknown as CalendarNativeReminderEffectView;
    if (!view || view.state === 'awaiting-execution' || view.intent.rule.channel !== 'email'
      || view.admission.nonce !== r.nonce || view.admission.execution.instanceId !== r.instanceId) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    assertBound(view.intent);
    const first = calendarInteger(r.first, 0, 99);
    if (!Array.isArray(r.outcomes) || !r.outcomes.length || first + r.outcomes.length > view.intent.candidateUserIds.length) {
      throw new CalendarError('CALENDAR_INPUT_INVALID');
    }
    for (const [offset, outcome] of r.outcomes.entries()) {
      if (!outcomes.includes(outcome)) throw new CalendarError('CALENDAR_INPUT_INVALID');
      const ordinal = first + offset, key = calendarEmailRequestId(id, ordinal);
      const row = { id: key, intent_id: id, scope_id: owner.scopeId, ordinal, nonce: view.admission.nonce, outcome };
      const prior = context.db.get(REMINDER_EMAIL, key);
      if (prior && calendarHash(prior) !== calendarHash(row)) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
      if (!prior) context.db.createStrict(REMINDER_EMAIL, row);
    }
    return true;
  }),
  'calendar.reminder.admit': (context: DatabaseWriteCommandContext, input: unknown) => calendarCommand(() => {
    const { r, id, owner, view, stored, registration, assertBound } = writeOwner(context, input, ['nonce', 'execution']);
    const result = admitCalendarNativeReminderEffectOnWriter(context, {
      ...owner, assertExecutionCurrent(intent, execution) {
        assertBound(intent);
        if (stored.current?.state !== 'active' || stored.current.policy_id !== stored.history.id || view.eligibility !== 'current'
          || registration.generation !== execution.sourceGeneration || registration.policyHash !== execution.policyHash
          || stored.dispatch.create_attempted !== 1 || stored.dispatch.state === 'cancelled' || stored.dispatch.state === 'suppressed') {
          throw new CalendarError('CALENDAR_POLICY_STALE');
        }
        const candidates = calendarCurrentAppointmentParticipants(context, owner.scopeId, intent.appointmentId).map(ref => ref.userId).sort();
        if (calendarHash(candidates) !== calendarHash(intent.candidateUserIds)) throw new CalendarError('CALENDAR_POLICY_STALE');
      },
    }, { intentId: id, nonce: r.nonce, execution: r.execution });
    // Never retain the candidate list in a transport command receipt.
    return { admitted: result.transition === 'inserted' };
  }),
  'calendar.reminder.settle': (context: DatabaseWriteCommandContext, input: unknown) => calendarCommand(() => {
    const { r, id, owner, registration, assertBound } = writeOwner(context, input, ['nonce', 'instanceId', 'receipt', 'binding']);
    const result = settleCalendarNativeReminderEffectOnWriter(context, {
      ...owner, assertDestinationEvidence(intent, execution, fact) {
        assertBound(intent);
        // The private host looked up SYSTEM with the exact original frozen
        // candidates. Bind that proof to the admitted actor-local snapshot.
        if (execution.sourceGeneration !== registration.generation || r.binding !== calendarHash([intent, execution, fact])) {
          throw new CalendarError('CALENDAR_INTENT_CONFLICT');
        }
        if (intent.rule.channel === 'email') {
          const retained = context.query('calendar.reminder.emailReceipt', { id, scopeId: owner.scopeId, expectedOwnerId: owner.ownerId });
          if (!retained || calendarHash(retained) !== calendarHash(fact)) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
        }
      },
    }, { intentId: id, nonce: r.nonce, instanceId: r.instanceId, receipt: r.receipt });
    if (result.state !== 'accepted') throw new CalendarError('CALENDAR_STATE_INVALID');
    return result.receipt.acceptance;
  }),
  'calendar.reminder.defer': (context: DatabaseWriteCommandContext, input: unknown) => calendarCommand(() => {
    const { r, id, owner } = writeOwner(context, input, ['attempts']);
    const row = context.db.get(REMINDER_PENDING, id), attempts = calendarInteger(r.attempts, 0, 7);
    if (!row || row.attempts !== attempts) return false;
    const now = calendarNow();
    if (row.scope_id !== owner.scopeId || calendarInteger(row.next_attempt_ms) > now) throw new CalendarError('CALENDAR_POLICY_STALE');
    context.db.update(REMINDER_PENDING, id, { attempts: attempts + 1, next_attempt_ms: attempts === 7 ? null : now + 30_000 * 2 ** attempts });
    return true;
  }),
});
