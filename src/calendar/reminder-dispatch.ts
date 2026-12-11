/** Sealed Jobs/Torrent execution → Calendar cutoff → SYSTEM receipt → Calendar.
 * No SQL lease spans these awaits and no recovered admission can republish. */
import type { StepContext } from '../workflows/types';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarNativeReminderAcceptedFact, CalendarNativeReminderEffectView } from './integration-native-reminder-effect';
import type { CalendarEmailDispatch } from './reminder-email';
import type { createCalendarNativeReminderNoticeDestination } from './integration-native-reminder-notice';
import { verifyCalendarExecution, type CalendarIntegrationObservationDependencies } from './integration-observation';
import type { CalendarIntegrationOwner } from './integration-runtime';
import { calendarHash } from './validation';

export type CalendarReminderDestination = ReturnType<typeof createCalendarNativeReminderNoticeDestination> & {
  readonly email?: CalendarEmailDispatch;
};
export interface CalendarReminderResult {
  readonly intentId: string;
  readonly state: CalendarNativeReminderAcceptedFact['acceptance'] | 'outcome-unknown' | 'suppressed';
}
type Admitted = Exclude<CalendarNativeReminderEffectView, { state: 'awaiting-execution' }>;
type Evidence = { signal: AbortSignal; assertCurrent(): void };

async function readEffect(owner: CalendarIntegrationOwner, id: string, evidence: Evidence) {
  evidence.assertCurrent();
  const result = await owner.read<CalendarNativeReminderEffectView | null>('calendar.reminder.effect', { id }, evidence);
  evidence.assertCurrent();
  if (!result || result.intent.intentId !== id || result.intent.ownerId !== owner.owner.owner_id
    || result.intent.scopeId !== owner.owner.scope_id) throw new CalendarError('CALENDAR_STATE_INVALID');
  return result;
}

async function reconcile(owner: CalendarIntegrationOwner, destination: CalendarReminderDestination,
  view: Admitted, evidence: Evidence): Promise<CalendarReminderResult> {
  const { intent, admission } = view, { intentId, candidateUserIds } = intent;
  evidence.assertCurrent();
  if (view.state === 'accepted') return { intentId, state: view.receipt.acceptance };
  // Never call accept from this path, including on a missing or deleted notice.
  let receipt: CalendarNativeReminderAcceptedFact | null;
  if (intent.rule.channel === 'email') {
    receipt = await owner.read('calendar.reminder.emailReceipt', { id: intentId }, evidence);
  } else {
    const found = await destination.reconcile({ intentId, candidateUserIds }, evidence);
    if (found && found.intentId !== intentId) throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    receipt = found ? { effectId: found.effectId, acceptance: found.acceptance, notificationId: found.notificationId } as CalendarNativeReminderAcceptedFact : null;
  }
  evidence.assertCurrent();
  if (!receipt) return { intentId, state: 'outcome-unknown' };
  const binding = calendarHash([intent, admission.execution, receipt]);
  const state = await owner.command<CalendarReminderResult['state']>('calendar.reminder.settle', {
    id: intentId, nonce: admission.nonce, instanceId: admission.execution.instanceId, binding, receipt,
  }, { ...evidence, idempotencyKey: 'calendar-reminder-settle:' + binding });
  evidence.assertCurrent();
  if (state !== receipt.acceptance) throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
  return { intentId, state };
}

export async function dispatchCalendarReminder(deps: CalendarIntegrationObservationDependencies & {
  destination: CalendarReminderDestination; assertAdmissionCurrent(): void;
}, context: StepContext): Promise<CalendarReminderResult> {
  const { owner, destination } = deps;
  const proof = await verifyCalendarExecution(deps, context, 'native-reminder-v1');
  const { signal, guard, input: { intentId } } = proof;
  const evidence = { signal, assertCurrent: guard };
  const before = await readEffect(owner, intentId, evidence);
  if (before.state !== 'awaiting-execution') return reconcile(owner, destination, before, evidence);
  const { dueAtMs, expiresAtMs, candidateUserIds } = before.intent;
  const fresh = () => {
    guard(); deps.assertAdmissionCurrent();
    const now = calendarNow();
    if (now < dueAtMs || now > expiresAtMs) throw new CalendarError('CALENDAR_POLICY_STALE');
  };
  if (proof.intent.eligibility !== 'current' || calendarNow() > expiresAtMs) return { intentId, state: 'suppressed' };
  if (before.intent.rule.channel === 'email' && !destination.email) throw new CalendarError('CALENDAR_NOT_READY');
  // This attempt alone owns the unpredictable physical nonce. Never use a
  // reusable transport idempotency key as permission to start a provider call.
  const nonce = 'notice_' + crypto.randomUUID(), job = proof.evidence;
  const execution = { instanceId: context.instanceId, scheduleId: proof.scheduleId, occurrenceId: job.occurrenceId,
    sourceGeneration: job.policyGeneration, policyHash: job.policyHash, workflowHash: calendarHash(job.workflow) };
  fresh();
  const result = await owner.command<{ admitted: boolean }>('calendar.reminder.admit', { id: intentId, nonce, execution },
    { idempotencyKey: 'calendar-reminder-admit:' + nonce, signal, assertCurrent: fresh });
  const after = await readEffect(owner, intentId, evidence);
  if (after.state === 'awaiting-execution') throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
  if (result.admitted && after.state === 'outcome-unknown' && after.admission.nonce === nonce
    && calendarHash(after.admission.execution) === calendarHash(execution) && calendarHash(after.intent) === calendarHash(before.intent)) {
    if (after.intent.rule.channel === 'email') {
      await destination.email!(owner, after, { signal, assertCurrent: fresh });
    } else {
      fresh();
      // SYSTEM checks the user's live Guardian eligibility *inside* its commit.
      // A failure after cutoff, even before a reply, remains unknown to Calendar.
      await destination.accept({ intentId, candidateUserIds }, { signal, assertCurrent: fresh });
    }
  }
  return reconcile(owner, destination, after, evidence);
}

/** A bounded source wake, also available in evidence-only mode. Repeated misses
 * stop at a visible review state; neither a miss nor review invents rejection. */
export async function reconcileCalendarReminders(owner: CalendarIntegrationOwner, destination: CalendarReminderDestination, signal: AbortSignal) {
  const evidence = { signal, assertCurrent() { signal.throwIfAborted(); owner.assertCurrent(); } };
  const pending = await owner.read<{ id: string; attempts: number }[]>('calendar.reminder.pending', {}, evidence);
  if (!Array.isArray(pending) || pending.length > 16) throw new CalendarError('CALENDAR_STATE_INVALID');
  for (const { id, attempts } of pending) {
    const view = await readEffect(owner, id, evidence);
    if (view.state === 'awaiting-execution') throw new CalendarError('CALENDAR_STATE_INVALID');
    const result = await reconcile(owner, destination, view, evidence);
    if (result.state === 'outcome-unknown') {
      await owner.command('calendar.reminder.defer', { id, attempts }, {
        ...evidence, idempotencyKey: 'calendar-reminder-defer:' + calendarHash([id, attempts]),
      });
    }
  }
}
