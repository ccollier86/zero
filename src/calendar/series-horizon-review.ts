/** Targeted evidence join, not recovery authority or an atomic cross-file snapshot. */
import { CalendarError } from './error';
import type { CalendarSeriesHorizonEnrollment, CalendarSeriesHorizonEnrollmentOptions, CalendarSeriesHorizonEnrollmentStore,
  CalendarSeriesHorizonFrontierReview } from './series-horizon-enrollment-store';
import { normalizeCalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import type { CalendarSeriesHorizonJobSliceEvidence } from './series-horizon-review-jobs';
import type { CalendarSeriesHorizonReview } from './series-horizon-review-service';
import { settleCalendarSeriesMaterialization } from './series-materialization-controller';
import type { CalendarSeriesNativeOwner } from './series-runtime-owner';
import { calendarJson, calendarKey } from './validation';

interface ReviewOptions extends CalendarSeriesHorizonEnrollmentOptions { confirmCurrent(): Promise<void> }
interface Dependencies {
  readonly store: Pick<CalendarSeriesHorizonEnrollmentStore, 'read' | 'assertCurrent'>;
  readonly openNativeEvidence: () => CalendarSeriesNativeOwner;
  inspectJobs(retained: CalendarSeriesHorizonEnrollment): Promise<readonly CalendarSeriesHorizonJobSliceEvidence[]>;
}

export async function inspectCalendarSeriesHorizon(deps: Dependencies, selection: { readonly seriesId: string; readonly runId?: string },
  options: ReviewOptions): Promise<CalendarSeriesHorizonReview | null> {
  const seriesId = calendarKey(selection.seriesId), exact = selection.runId === undefined ? undefined : calendarKey(selection.runId);
  const check = () => { options.signal.throwIfAborted(); options.assertCurrent(); deps.store.assertCurrent(); options.signal.throwIfAborted(); };
  const confirm = async () => { check(); await options.confirmCurrent(); check(); };
  const read = { signal: options.signal, assertCurrent: check };
  const readFrontier = () => deps.store.read<CalendarSeriesHorizonFrontierReview | null>({ kind: 'frontier', seriesId }, read);
  const readIntent = (runId: string) => deps.store.read<CalendarSeriesHorizonEnrollment | null>({ kind: 'intent', runId }, read);
  await confirm();
  const frontier = await readFrontier(); await confirm();
  if (frontier && frontier.seriesId !== seriesId) throw new CalendarError('CALENDAR_STATE_INVALID');
  const runId = exact ?? frontier?.runId;
  const emptyJobs: readonly CalendarSeriesHorizonJobSliceEvidence[] = Object.freeze([]);
  const base = { seriesId, selection: exact === undefined ? 'current-frontier' as const : 'exact-run' as const,
    frontier, snapshot: 'separate-calendar-jobs-torrent-observations' as const };
  if (!runId) return frontier ? Object.freeze({ ...base, enrollment: null, materialization: null, jobs: emptyJobs }) : null;
  const intent = await readIntent(runId); await confirm();
  // A caller knowing a foreign or different series ID learns nothing about
  // that run. A current due pointer, however, MUST retain its exact intent.
  if (!intent || intent.input.seriesId !== seriesId) {
    if (exact !== undefined) return null;
    throw new CalendarError('CALENDAR_STATE_INVALID');
  }
  const input = normalizeCalendarSeriesHorizonJobInput(intent.input);
  if (input.window.runId !== runId || input.slice !== 0 || frontier?.runId === runId
    && (frontier.headId !== input.frontier.headId || frontier.headRevision !== input.frontier.headRevision)) {
    throw new CalendarError('CALENDAR_STATE_INVALID');
  }
  const jobs = await deps.inspectJobs(intent); await confirm();
  const native = deps.openNativeEvidence();
  let observed;
  try {
    observed = await settleCalendarSeriesMaterialization(native, { seriesId, runId, window: input.window, maxCommands: 0,
      horizon: { expiresAtMs: input.expiresAtMs, initialProgressDigest: input.frontier.progressDigest,
        exceptionRevision: input.frontier.exceptionRevision } });
  } finally { native.close(); }
  await confirm();
  // No native lease crosses a Jobs/Guardian wait. Check both local pointers
  // again so a racing source publication or settled admission is not returned
  // as if it were still current. Working rows may still advance independently.
  const selected = await readIntent(runId); await confirm();
  const latest = await readFrontier(); await confirm();
  if (calendarJson(selected) !== calendarJson(intent) || calendarJson(latest) !== calendarJson(frontier)) {
    throw new CalendarError('CALENDAR_REVISION_CONFLICT');
  }
  if (intent.scheduleId !== null && (jobs[0]?.createAccepted !== true || jobs[0].scheduleId !== intent.scheduleId)) {
    throw new CalendarError('CALENDAR_STATE_INVALID');
  }
  return Object.freeze({ ...base, jobs,
    enrollment: Object.freeze({ runId, state: intent.state, revision: intent.revision, dueAtMs: input.dueAtMs,
      expiresAtMs: input.expiresAtMs, nextAtMs: intent.nextAtMs, reviewCode: intent.reviewCode, ...(intent.cutoff ? { cutoff: intent.cutoff } : {}) }),
    materialization: Object.freeze({ state: observed.state === 'unknown' ? 'not-observed' as const : observed.state,
      revision: observed.revision, cleanupPending: observed.state === 'unknown' ? null : observed.cleanupPending }),
  });
}
