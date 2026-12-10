/** One bounded owner turn, invoked by the existing coordinator's wake. No
 * polling or Calendar lease across Jobs; exact retained descriptors on retry. */
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { JobsError } from '../jobs/error';
import type { SourceJobs } from '../jobs/source-service';
import type { JobSourceScheduleReceipt } from '../jobs/source-model';
import { normalizeCalendarAllDayInterval } from './all-day-time';
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import { normalizeCalendarSeriesHorizonJobInput, type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { reconcileCalendarSeriesHorizonSchedule, scheduleCalendarSeriesHorizon } from './series-horizon-jobs';
import type { CalendarSeriesForwardPublishedSourceSnapshot, CalendarSeriesPublishedWindow } from './series-native-source';
import { CALENDAR_SERIES_HORIZON_ENROLLMENT_LIMIT, calendarSeriesHorizonEnrollmentRunId, normalizeCalendarSeriesHorizonRegistration,
  type CalendarSeriesHorizonDueCandidate, type CalendarSeriesHorizonDueItem, type CalendarSeriesHorizonEnrollment, type CalendarSeriesHorizonEnrollmentOptions,
  type CalendarSeriesHorizonEnrollmentStore, type CalendarSeriesHorizonPage, type CalendarSeriesHorizonReviewCode } from './series-horizon-enrollment-store';
import { calendarInteger, calendarRecord } from './validation';

const DAY = 86_400_000, LAST_DATE = '9999-12-31';
const MAX_TIME = 8_640_000_000_000_000;
export interface CalendarSeriesHorizonPlanningPolicy {
  readonly leadMs: number;
  readonly windowDays: number;
  readonly ttlMs: number;
  readonly retryMs: number;
}
export interface CalendarSeriesHorizonEnrollmentDependencies {
  readonly store: CalendarSeriesHorizonEnrollmentStore;
  readonly jobs: Pick<SourceJobs, 'registration' | 'schedules'>;
  readonly policy: CalendarSeriesHorizonPlanningPolicy;
  readForward(window: CalendarSeriesPublishedWindow, opts: CalendarSeriesHorizonEnrollmentOptions): Promise<CalendarSeriesForwardPublishedSourceSnapshot>;
  now?(): number;
}
export interface CalendarSeriesHorizonEnrollmentTurn {
  readonly enrolled: number; readonly scheduled: number; readonly retried: number; readonly reviewed: number;
  readonly more: boolean; readonly nextWakeAt: number | null;
}

export function normalizeCalendarSeriesHorizonPlanningPolicy(value: unknown): CalendarSeriesHorizonPlanningPolicy {
  const r = calendarRecord(value, ['leadMs', 'windowDays', 'ttlMs', 'retryMs']);
  return Object.freeze({ leadMs: calendarInteger(r.leadMs, 1000, 31 * DAY), windowDays: calendarInteger(r.windowDays, 1, 31),
    ttlMs: calendarInteger(r.ttlMs, 1000, DAY), retryMs: calendarInteger(r.retryMs, 1, 60_000) });
}
export function verifyCalendarSeriesHorizonPlanningSource(owner: CalendarSeriesHorizonEnrollmentStore['owner'], original: CalendarSeriesPublishedWindow,
  candidate: CalendarSeriesHorizonDueCandidate, observed: CalendarSeriesForwardPublishedSourceSnapshot): void {
  const s = observed.snapshot, f = observed.frontier, h = observed.continuation;
  if (s.scopeId !== owner.scope_id || s.ownerId !== owner.owner_id || s.rootHash !== owner.root_hash || s.realmFingerprint !== owner.realm_fingerprint
    || s.seriesId !== original.seriesId || s.basePublicationId !== original.sourcePublicationId || s.preparationId !== original.runId
    || s.preparationExpiresAtMs !== original.expiresAtMs) throw new CalendarError('CALENDAR_FORBIDDEN');
  if (h.headId !== candidate.headId || h.headRevision !== candidate.headRevision || h.progressDigest !== candidate.progressDigest
    || f.viewId !== candidate.viewId || f.pointerRevision !== candidate.pointerRevision || f.contentRevision !== candidate.contentRevision
    || f.exceptionRevision !== candidate.exceptionRevision || s.exceptionRevision !== f.exceptionRevision
    || f.nominalUntil !== candidate.nominalUntil || f.windowUntilMs !== candidate.windowUntilMs) throw new CalendarError('CALENDAR_REVISION_CONFLICT');
}
export function planCalendarSeriesHorizon(candidate: CalendarSeriesHorizonDueCandidate, original: CalendarSeriesPublishedWindow, days: number,
  observed: CalendarSeriesForwardPublishedSourceSnapshot): CalendarSeriesHorizonJobInput {
  const from = candidate.nominalUntil, begin = Date.parse(from + 'T00:00:00.000Z');
  if (!Number.isFinite(begin) || from >= LAST_DATE) throw new CalendarError('CALENDAR_TIME_RULES_UNAVAILABLE');
  const until = new Date(Math.min(Date.parse(LAST_DATE + 'T00:00:00.000Z'), begin + days * DAY)).toISOString().slice(0, 10);
  // We only auto-enroll from an exact first instant of the retained local-day
  // boundary. Do not reinterpret a manually chosen UTC position as a civil
  // boundary, derive UTC by multiplying duration, or issue coverage evidence.
  const civil = normalizeCalendarAllDayInterval({ kind: 'all-day-local-v1', startDate: from, endDate: until,
    timeZone: observed.snapshot.authoring.recurrence.timeZone });
  if (civil.startMs !== candidate.windowUntilMs) throw new CalendarError('CALENDAR_TIME_RULES_UNAVAILABLE');
  return normalizeCalendarSeriesHorizonJobInput({ kind: 'calendar-series-horizon-v1', seriesId: original.seriesId, slice: 0,
    createdAtMs: original.createdAtMs, dueAtMs: original.createdAtMs, expiresAtMs: original.expiresAtMs,
    window: { runId: original.runId, sourcePublicationId: original.sourcePublicationId, nominalFrom: from, nominalUntil: until,
      windowFromMs: civil.startMs, windowUntilMs: civil.endMs },
    frontier: { headId: candidate.headId, headRevision: candidate.headRevision, progressDigest: candidate.progressDigest,
      viewId: candidate.viewId, pointerRevision: candidate.pointerRevision, contentRevision: candidate.contentRevision, exceptionRevision: candidate.exceptionRevision },
  });
}
const verifySource = verifyCalendarSeriesHorizonPlanningSource, plan = planCalendarSeriesHorizon;

export async function runCalendarSeriesHorizonEnrollmentTurn(deps: CalendarSeriesHorizonEnrollmentDependencies,
  options: { readonly limit?: number; readonly signal?: AbortSignal } = {}): Promise<CalendarSeriesHorizonEnrollmentTurn> {
  const { store, jobs } = deps, owner = store.owner, policy = normalizeCalendarSeriesHorizonPlanningPolicy(deps.policy),
    limit = calendarInteger(options.limit ?? CALENDAR_SERIES_HORIZON_ENROLLMENT_LIMIT, 1, CALENDAR_SERIES_HORIZON_ENROLLMENT_LIMIT);
  const signal = options.signal ? AbortSignal.any([store.signal, options.signal]) : store.signal;
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (invokeSynchronousAuthCallback(store.assertCurrent.bind(store), { component: 'calendar-series', invariant: 'enrollment-guard-is-synchronous',
      message: 'Calendar horizon enrollment guards must not yield.' }) !== undefined) throw new CalendarError('CALENDAR_FORBIDDEN');
    signal.throwIfAborted();
  };
  const opts = Object.freeze({ signal, assertCurrent }), now = () => calendarInteger((deps.now ?? calendarNow)(), 0, MAX_TIME);
  const result = { enrolled: 0, scheduled: 0, retried: 0, reviewed: 0, more: false, nextWakeAt: null as number | null };
  const settle = async (row: CalendarSeriesHorizonEnrollment, outcome: Record<string, unknown>) => {
    assertCurrent();
    try {
      await store.settleDispatch<CalendarSeriesHorizonEnrollment>({ intentId: row.input.window.runId, expectedRevision: row.revision, ...outcome }, opts);
    } catch (error) {
      assertCurrent();
      if (!(error instanceof CalendarError) || error.code !== 'CALENDAR_REVISION_CONFLICT') throw error;
      const current = await store.read<CalendarSeriesHorizonEnrollment | null>({ kind: 'intent', runId: row.input.window.runId }, opts);
      assertCurrent();
      if (!current?.cutoff) throw error;
      // The accepted stop owns the dispatch disposition now. Jobs evidence
      // is still discoverable by the original deterministic key.
      return false;
    }
    assertCurrent();
    return true;
  };
  const dispatch = async (row: CalendarSeriesHorizonEnrollment) => {
    if (row.state !== 'pending' || row.nextAtMs === null) return;
    let receipt: JobSourceScheduleReceipt | null;
    assertCurrent();
    if (now() >= row.input.expiresAtMs) {
      // No fresh create after cutoff. A committed original schedule may still
      // exist after a lost reply or process death between the two databases.
      try { receipt = await reconcileCalendarSeriesHorizonSchedule(jobs, row.registration, row.input, signal); }
      catch (error) {
        assertCurrent();
        if (!(error instanceof CalendarError) || error.code !== 'CALENDAR_INTENT_CONFLICT') throw error;
        if (await settle(row, { outcome: 'review', reviewCode: 'jobs-admission' })) result.reviewed++; return;
      }
      assertCurrent();
      if (!receipt) { if (await settle(row, { outcome: 'review', reviewCode: 'expired' })) result.reviewed++; return; }
    } else {
      try { receipt = await scheduleCalendarSeriesHorizon(jobs, row.registration, row.input, signal); }
      catch (error) {
        assertCurrent();
        if (error instanceof CalendarError && error.code === 'CALENDAR_POLICY_STALE') {
          const current = await store.read<CalendarSeriesHorizonEnrollment | null>({ kind: 'intent', runId: row.input.window.runId }, opts);
          assertCurrent();
          if (current?.cutoff) return;
        }
        if (error instanceof JobsError && (error.outcome === 'unknown' || ['JOBS_CAPACITY', 'JOBS_NOT_READY'].includes(error.code))) {
          const nextAtMs = Math.min(Math.max(now() + policy.retryMs, row.nextAtMs + 1), row.input.expiresAtMs);
          if (nextAtMs <= row.nextAtMs) throw error;
          if (await settle(row, { outcome: 'retry', nextAtMs })) result.retried++; return;
        }
        if (error instanceof JobsError && ['JOBS_AUTHORITY_RETIRED', 'JOBS_DEFINITION_UNAVAILABLE', 'JOBS_FORBIDDEN', 'JOBS_INPUT_INVALID', 'JOBS_INTENT_CONFLICT'].includes(error.code)
          || error instanceof CalendarError && error.code === 'CALENDAR_INTENT_CONFLICT') {
          const reviewCode = error instanceof JobsError && error.code === 'JOBS_AUTHORITY_RETIRED' ? 'stale-policy' : 'jobs-admission';
          if (await settle(row, { outcome: 'review', reviewCode })) result.reviewed++; return;
        }
        throw error;
      }
    }
    // A failure here is a Calendar acknowledgment failure, not a failed
    // Jobs create. A later turn reuses the original create key and descriptor.
    assertCurrent();
    if (await settle(row, { outcome: 'scheduled', scheduleId: receipt.id })) result.scheduled++;
  };
  const review = async (candidate: CalendarSeriesHorizonDueItem, reviewCode: CalendarSeriesHorizonReviewCode) => {
    assertCurrent();
    try { await store.enroll<null>({ kind: 'review-due', candidate, reviewCode }, opts); }
    catch (error) {
      assertCurrent();
      if (error instanceof CalendarError && error.code === 'CALENDAR_REVISION_CONFLICT') return;
      throw error;
    }
    assertCurrent(); result.reviewed++;
  };

  assertCurrent();
  const turn = now();
  const pending = await store.read<CalendarSeriesHorizonPage<CalendarSeriesHorizonEnrollment>>({ kind: 'pending', throughMs: turn, limit }, opts);
  assertCurrent();
  for (const row of pending.items) await dispatch(row);
  const candidates = await store.read<CalendarSeriesHorizonPage<CalendarSeriesHorizonDueItem>>({ kind: 'due',
    throughMs: Math.min(MAX_TIME, turn + policy.leadMs), limit }, opts);
  assertCurrent();
  let bound: ReturnType<typeof normalizeCalendarSeriesHorizonRegistration> | undefined;
  for (const candidate of candidates.items) {
    if ('reviewOnly' in candidate) { await review(candidate, 'ineligible'); continue; }
    const createdAtMs = now();
    if (candidate.windowUntilMs <= createdAtMs) { await review(candidate, 'expired'); continue; }
    const window = { runId: calendarSeriesHorizonEnrollmentRunId(owner, candidate), seriesId: candidate.seriesId,
      sourcePublicationId: candidate.sourcePublicationId, createdAtMs, expiresAtMs: createdAtMs + policy.ttlMs };
    let input: CalendarSeriesHorizonJobInput;
    let enrolled: CalendarSeriesHorizonEnrollment;
    try {
      const observed = await deps.readForward(window, opts);
      assertCurrent();
      verifySource(owner, window, candidate, observed);
      input = plan(candidate, window, policy.windowDays, observed);
    } catch (error) {
      assertCurrent();
      if (!(error instanceof CalendarError)) throw error;
      if (error.code === 'CALENDAR_FORBIDDEN') throw error; // Exact-owner mismatch is never ordinary review.
      if (error.code === 'CALENDAR_REVISION_CONFLICT') continue; // Follow the newer indexed frontier at the next turn.
      if (error.code === 'CALENDAR_TIME_RULES_UNAVAILABLE' || error.code === 'CALENDAR_INPUT_INVALID') { await review(candidate, 'time-rules-unavailable'); continue; }
      if (error.code === 'CALENDAR_POLICY_STALE' || error.code === 'CALENDAR_NOT_FOUND') { await review(candidate, 'ineligible'); continue; }
      throw error;
    }
    try {
      assertCurrent();
      if (!bound) {
        const registration = await jobs.registration.get(); assertCurrent();
        // Hydration/activation is a separate lifecycle, not authority copied
        // from an absent registration. Leave current due work retryable.
        if (registration?.state !== 'active') throw new CalendarError('CALENDAR_NOT_READY');
        bound = normalizeCalendarSeriesHorizonRegistration(registration, owner);
      }
      enrolled = await store.enroll<CalendarSeriesHorizonEnrollment>({ input, registration: bound }, opts);
    } catch (error) {
      assertCurrent();
      if (!(error instanceof CalendarError) || error.code !== 'CALENDAR_REVISION_CONFLICT' && error.code !== 'CALENDAR_INTENT_CONFLICT') throw error;
      continue;
    }
    assertCurrent();
    result.enrolled++;
    await dispatch(enrolled);
  }
  result.more = pending.more || candidates.more;
  assertCurrent();
  result.nextWakeAt = await store.read<number | null>({ kind: 'next', leadMs: policy.leadMs }, opts);
  assertCurrent();
  return Object.freeze(result);
}
