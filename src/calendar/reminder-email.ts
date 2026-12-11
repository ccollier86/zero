/** Private native Email adapter. One envelope per candidate: participants
 * never see each other's mailboxes, even with a custom transport. */
import { canonicalizeEmail, isValidEmail } from '../auth/auth-email-identity';
import { EmailError } from '../email/email-error';
import { EMAIL_PROVIDER_REQUEST_REJECTED } from '../email/email-failure-policy';
import type { EmailRuntime } from '../email/types';
import type { ReactiveDB } from '../sync/reactive-db';
import { WorkPool } from '../workers/work-pool';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarIntegrationIntentView } from './integration-model';
import type { CalendarNativeReminderEffectView } from './integration-native-reminder-effect';
import type { CalendarIntegrationOwner } from './integration-runtime';
import { calendarEmailRequestId, type CalendarEmailOutcome } from './reminder-store';
import { calendarHash } from './validation';

type Admitted = Extract<CalendarNativeReminderEffectView, { state: 'outcome-unknown' }>;
type Guard = { signal: AbortSignal; assertCurrent(): void };
export type CalendarEmailDispatch = (owner: CalendarIntegrationOwner, view: Admitted, guard: Guard) => Promise<void>;

/** Never query or retain contacts for scheduling. The managed directory
 * repeats the live Guardian, tenant membership and app eligibility proof. */
function address(system: ReactiveDB, userId: string) {
  if (system.getRawDatabase().inTransaction) throw new CalendarError('CALENDAR_NOT_READY');
  // A login gate timestamp may be prefilled at registration. Neither it nor
  // administrative attestation is proof of possession of the current mailbox.
  const query = system.prepare(`SELECT u.email FROM users u JOIN _auth_user_contacts c ON c.user_id=u.user_id
    WHERE u.user_id=? AND typeof(u.email_generation)='integer' AND u.email_generation>0
      AND c.email_proof_generation=u.email_generation AND typeof(c.email_proved_at)='integer'
      AND c.email_proved_at>0 AND c.email_proved_at<=? LIMIT 1`);
  try {
    const row = query.get(userId, calendarNow()) as { email: unknown } | null;
    return row && isValidEmail(row.email) ? canonicalizeEmail(row.email) : null;
  } finally { query.finalize(); }
}

async function send(email: EmailRuntime, to: string, idempotencyKey: string, signal: AbortSignal): Promise<CalendarEmailOutcome> {
  try {
    const result = await email.service.send({ to, idempotencyKey, signal, subject: 'Appointment reminder',
      text: 'You have an upcoming appointment. Sign in to view the details.' });
    const { accepted, rejected = [] } = result;
    if (result.provider !== email.provider.name || !Array.isArray(accepted) || !Array.isArray(rejected)) return 'unknown';
    if (!rejected.length && accepted.length === 1 && canonicalizeEmail(accepted[0]) === to) return 'accepted';
    if (!accepted.length && rejected.length === 1 && canonicalizeEmail(rejected[0]) === to) return 'rejected';
    return 'unknown';
  } catch (error) {
    // An audit failure, broken connection, timeout or provider-specific
    // exception cannot prove SMTP rejection. Never copy its text into evidence.
    return error instanceof EmailError && error.code === EMAIL_PROVIDER_REQUEST_REJECTED ? 'rejected' : 'unknown';
  }
}

export function createCalendarReminderEmail(input: {
  system: ReactiveDB; email: EmailRuntime;
  assertCurrent(): void;
  eligible(owner: CalendarIntegrationOwner, userId: string): boolean;
}) {
  const pool = new WorkPool({ concurrency: 8, maxConcurrentPerKey: 2, maxQueued: 32, queueTimeoutMs: 2_000, executionTimeoutMs: 8_000 });
  const dispatch: CalendarEmailDispatch = async (owner, view, guard) => {
    const { intent, admission } = view, { intentId: id, candidateUserIds: users } = intent;
    if (intent.rule.channel !== 'email' || intent.ownerId !== owner.owner.owner_id || intent.scopeId !== owner.owner.scope_id) {
      throw new CalendarError('CALENDAR_INTENT_CONFLICT');
    }
    const deadline = AbortSignal.timeout(18_000), signal = AbortSignal.any([guard.signal, deadline]);
    const record = (first: number, outcomes: CalendarEmailOutcome[]) => {
      // Evidence is independent of fresh eligibility. Preserve a real late
      // acknowledgement after expiry or cancellation using the original nonce.
      const packet = { id, nonce: admission.nonce, instanceId: admission.execution.instanceId, first, outcomes };
      return owner.command('calendar.reminder.emailRecord', packet,
        { signal: owner.signal, idempotencyKey: 'calendar-email-record:' + calendarHash(packet) });
    };
    const attempt = async (userId: string, ordinal: number) => {
      let started = false;
      try {
        await pool.run(async worker => {
          started = true;
          const fresh = () => { worker.throwIfAborted(); guard.assertCurrent(); input.assertCurrent(); };
          let outcome: CalendarEmailOutcome, handedOff = false;
          try {
            fresh();
            const current = await owner.read<CalendarIntegrationIntentView | null>('calendar.integration.intent', { id },
              { signal: worker, assertCurrent: fresh });
            fresh();
            if (!current || current.id !== id || current.appointmentId !== intent.appointmentId
              || current.appointmentRevision !== intent.appointmentRevision || current.policyEpoch !== intent.rule.epoch
              || current.policy.channel !== 'email' || calendarHash(current.policy.source) !== intent.rule.policyHash
              || current.eligibility !== 'current' || current.state === 'cancelled' || current.state === 'suppressed') {
              outcome = 'suppressed';
            } else {
              const to = input.eligible(owner, userId) === true ? address(input.system, userId) : null;
              fresh();
              if (!to) outcome = 'ineligible';
              else {
                handedOff = true;
                outcome = await send(input.email, to, calendarEmailRequestId(id, ordinal), worker);
              }
            }
          } catch {
            outcome = handedOff ? 'unknown' : 'suppressed';
          }
          await record(ordinal, [outcome]);
        }, { key: owner.owner.id, signal });
      } catch {
        // The pool cancels queued work definitively. A started callback keeps
        // its physical slot and owns the only write of its own outcome.
        if (!started) await record(ordinal, ['suppressed']);
      }
    };
    for (let first = 0; first < users.length; first += 2) {
      if (signal.aborted || calendarNow() > intent.expiresAtMs) {
        await record(first, users.slice(first).map(() => 'suppressed'));
        break;
      }
      await Promise.all(users.slice(first, first + 2).map((user, i) => attempt(user, first + i)));
    }
  };
  return { dispatch, async close() { try { await pool.close(); } finally { await pool.drainPhysical(); } } };
}
