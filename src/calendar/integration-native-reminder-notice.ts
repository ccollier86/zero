/** Private F7 destination only. The source must already own the exact admitted
 * reminder and its immutable candidate set. This does not admit or enqueue it. */
import { types as utilTypes } from 'node:util';
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import type { NotificationService } from '../notifications/notification-service';
import { inspectNotificationOnce, type NotificationEffectReceipt } from '../notifications/notification-effects';
import type { ReactiveDB } from '../sync/reactive-db';
import { withReactiveDBCommitAdmission } from '../sync/reactive-db-commit-admission';
import { CalendarError } from './error';
import { calendarHash, calendarKey, calendarRecord, calendarScope } from './validation';

const DOMAIN = 'zero.calendar.reminder.notice.v1';
export const CALENDAR_NATIVE_REMINDER_NOTICE_MAX_CANDIDATES = 100;
const NOTICE = Object.freeze({ title: 'Appointment reminder', type: 'info', priority: 'normal' } as const);

export interface CalendarNativeReminderNoticeIntent {
  /** The immutable source effect ID, not an attempt, Jobs key or request key. */
  readonly intentId: string;
  readonly candidateUserIds: readonly string[];
}
interface Dependencies {
  readonly system: ReactiveDB;
  /** The existing managed native notification service on this exact SYSTEM database. */
  readonly notifications: Pick<NotificationService, 'notifyUsersOnce'>;
  readonly scope: ServiceDataScope;
  /** Original stable Calendar owner; a replacement must not re-key old intents. */
  readonly ownerId: string;
  assertCurrent(): void;
  /** Read-only SYSTEM membership/consent check. No asynchronous work or foreign SQL lease. */
  isRecipientCurrent(candidateUserId: string, intentId: string): boolean;
}
interface Operation {
  readonly signal: AbortSignal;
  /** Synchronous read-only assertion for this captured source effect admission. */
  assertCurrent(intent: CalendarNativeReminderNoticeIntent): void;
}
type Accepted = Readonly<{ state: 'accepted'; intentId: string; effectId: string; replayed: boolean }>;
export type CalendarNativeReminderNoticeReceipt = Accepted & (
  | Readonly<{ acceptance: 'native-notice'; notificationId: string; retained: boolean; delivery: 'not-proven' }>
  | Readonly<{ acceptance: 'empty-audience'; notificationId: null; retained: false; delivery: 'not-applicable' }>);
function confirmedNotice(intentId: string, effectId: string, receipt: NotificationEffectReceipt): CalendarNativeReminderNoticeReceipt {
  const accepted = { state: 'accepted' as const, intentId, effectId, replayed: receipt.duplicate };
  if (receipt.notificationId === null) {
    if (receipt.retained) throw new CalendarError('CALENDAR_STATE_INVALID');
    return Object.freeze({ ...accepted, acceptance: 'empty-audience', notificationId: null, retained: false, delivery: 'not-applicable' });
  }
  return Object.freeze({ ...accepted, acceptance: 'native-notice', notificationId: receipt.notificationId,
    retained: receipt.retained, delivery: 'not-proven' });
}

/** Deterministic destination address from an already established source identity. */
export function calendarNativeReminderNoticeEffectId(scopeId: string, ownerId: string, intentId: string): string {
  return `${DOMAIN}:${calendarHash([calendarScope(scopeId), calendarKey(ownerId), requireIntentId(intentId)])}`;
}

/** Fixed native composition only. Receipt replay uses the original candidate
 * set; a later eligibility change never rewrites the audience or recreates a
 * deleted notice. Accept can publish on a miss; reconcile is strictly read
 * only and can be used under a separate retained-evidence authority. */
export function createCalendarNativeReminderNoticeDestination(deps: Dependencies) {
  const { system, notifications, ownerId: suppliedOwner } = deps;
  const ownerId = calendarKey(suppliedOwner), scope = Object.freeze({ ...deps.scope });
  const scopeId = calendarScope(serviceDataScopeKey(scope));
  if (scope.scopeKind === 'application' ? scope.scopeId !== 'application' || scope.tenantId !== null
    : scope.scopeKind !== 'tenant' || typeof scope.tenantId !== 'string' || scope.scopeId !== scope.tenantId) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  const assertOwner = checkedCallback(deps.assertCurrent).bind(deps), eligible = checkedCallback(deps.isRecipientCurrent).bind(deps);
  const notify = checkedCallback(notifications?.notifyUsersOnce).bind(notifications);
  const request = (input: CalendarNativeReminderNoticeIntent, operation: Operation) => {
    // Snapshot plain bounded data before any await. No caller-selected content,
    // destination scope, time, effect key or delivery callback belongs here.
    const captured = captureIntent(input), { intentId } = captured;
    const options = calendarRecord(operation, ['signal', 'assertCurrent']), { signal } = options;
    if (!(signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_INPUT_INVALID');
    const assertSource = checkedCallback(options.assertCurrent as Operation['assertCurrent']);
    const guard = () => {
      signal.throwIfAborted();
      if (synchronous(assertOwner) !== undefined || synchronous(() => assertSource(captured)) !== undefined) throw new CalendarError('CALENDAR_CONFIG_INVALID');
      signal.throwIfAborted();
    };
    guard();
    const raw = system.getRawDatabase();
    if (raw.inTransaction) throw new CalendarError('CALENDAR_NOT_READY');
    return { captured, raw, signal, guard, effectId: calendarNativeReminderNoticeEffectId(scopeId, ownerId, intentId) };
  };
  return Object.freeze({
    async accept(input: CalendarNativeReminderNoticeIntent, operation: Operation): Promise<CalendarNativeReminderNoticeReceipt> {
      const { captured: { intentId, candidateUserIds }, effectId, raw, signal, guard } = request(input, operation);
      const receipt = await withReactiveDBCommitAdmission(system, () => {
        guard();
        if (raw.inTransaction) throw new CalendarError('CALENDAR_NOT_READY');
        const commitGuard = () => {
          // A service wired to some other DB cannot use this SYSTEM authority.
          // This callback is invoked inside the real native receipt transaction.
          if (!raw.inTransaction) throw new CalendarError('CALENDAR_CONFIG_INVALID');
          guard();
        };
        return notify(effectId, candidateUserIds, NOTICE, undefined, scope, commitGuard, userId => {
          commitGuard();
          const allowed = synchronous(() => eligible(userId, intentId));
          if (typeof allowed !== 'boolean') throw new CalendarError('CALENDAR_CONFIG_INVALID');
          commitGuard();
          return allowed;
        });
      }, { signal });
      // The returned native receipt is already factual. Caller cancellation is
      // not evidence the notification transaction rolled back or a resend is safe.
      return confirmedNotice(intentId, effectId, receipt);
    },
    async reconcile(input: CalendarNativeReminderNoticeIntent, operation: Operation): Promise<CalendarNativeReminderNoticeReceipt | null> {
      const { captured: { intentId, candidateUserIds }, effectId, guard } = request(input, operation);
      const receipt = inspectNotificationOnce(system, effectId, candidateUserIds, NOTICE, undefined, scope, guard);
      return receipt ? confirmedNotice(intentId, effectId, receipt) : null;
    },
  });
}

function checkedCallback<T extends (...args: never[]) => unknown>(value: T): T {
  if (typeof value !== 'function' || utilTypes.isProxy(value)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  return value;
}
function synchronous<T>(callback: () => T): T {
  return invokeSynchronousAuthCallback(callback, { component: 'calendar', invariant: 'reminder-notice-admission-is-synchronous',
    message: 'Calendar native reminder admission must not yield.' });
}
function requireIntentId(input: unknown): string {
  if (typeof input !== 'string' || !/^[a-f0-9]{64}$/.test(input)) throw new CalendarError('CALENDAR_INPUT_INVALID');
  return input;
}
function captureIntent(input: unknown): CalendarNativeReminderNoticeIntent {
  const row = calendarRecord(input, ['intentId', 'candidateUserIds']), intentId = requireIntentId(row.intentId), list = row.candidateUserIds;
  if (!Array.isArray(list) || utilTypes.isProxy(list) || Object.getPrototypeOf(list) !== Array.prototype
    || list.length > CALENDAR_NATIVE_REMINDER_NOTICE_MAX_CANDIDATES || Reflect.ownKeys(list).length !== list.length + 1) throw new CalendarError('CALENDAR_INPUT_INVALID');
  const ids = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(list, String(i));
    if (!descriptor?.enumerable || !('value' in descriptor)) throw new CalendarError('CALENDAR_INPUT_INVALID');
    const id = calendarKey(descriptor.value, 200);
    if (ids.has(id)) throw new CalendarError('CALENDAR_INPUT_INVALID');
    ids.add(id);
  }
  return Object.freeze({ intentId, candidateUserIds: Object.freeze([...ids].sort()) });
}
