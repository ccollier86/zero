/** Calendar side of a bounded native Jobs slice. A nominal window is not a
 * coverage certificate. No Calendar lease is held between physical turns. */
import { CalendarError } from './error';
import { calendarNow } from './hold-time';
import type { CalendarSeriesHorizonAttemptAuthority, CalendarSeriesHorizonSliceResult } from './series-horizon-jobs';
import { CALENDAR_SERIES_HORIZON_COMMANDS_PER_SLICE, calendarSeriesHorizonPublishedWindow, normalizeCalendarSeriesHorizonJobInput,
  type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { captureCalendarSeriesCompilationSource } from './series-compilation';
import { createCalendarSeriesMaterializationController, settleCalendarSeriesMaterialization } from './series-materialization-controller';
import type { CalendarSeriesForwardPublishedSourceSnapshot, CalendarSeriesPublishedWindow } from './series-native-source';
import type { CalendarSeriesNativeTransport } from './series-native-transport';
import type { CalendarSeriesNativeOwner } from './series-runtime-owner';
import { isCalendarSeriesHorizonCutoffProfile, isCalendarSeriesHorizonProfile } from './series-native-profile';
import { calendarHash, calendarInteger, calendarJson } from './validation';

interface BoundedDependencies {
  readonly owner: CalendarSeriesNativeOwner;
  readonly transport: CalendarSeriesNativeTransport;
  readonly limits: { readonly maxResources: number; readonly maxParticipants: number };
  readonly authority: CalendarSeriesHorizonAttemptAuthority;
  readSource(window: CalendarSeriesPublishedWindow): Promise<CalendarSeriesForwardPublishedSourceSnapshot>;
  now?(): number;
}
const BUDGET = CALENDAR_SERIES_HORIZON_COMMANDS_PER_SLICE;
const REVIEW_CODES = new Set(['CALENDAR_BOOKING_CONFLICT', 'CALENDAR_AVAILABILITY_CONFLICT', 'CALENDAR_AVAILABILITY_COVERAGE_REQUIRED',
  'CALENDAR_TYPE_STALE', 'CALENDAR_VISIT_STALE', 'CALENDAR_CAPACITY', 'CALENDAR_REVISION_CONFLICT']);

export async function runCalendarSeriesHorizonSlice(deps: BoundedDependencies, work: CalendarSeriesHorizonJobInput): Promise<CalendarSeriesHorizonSliceResult> {
  const input = normalizeCalendarSeriesHorizonJobInput(work), { owner, authority } = deps, { window, seriesId } = input;
  if (owner.profile !== 'forward-child-append-v1' && !isCalendarSeriesHorizonProfile(owner.profile)) throw new CalendarError('CALENDAR_NOT_READY');
  if (calendarJson(authority.owner) !== calendarJson(owner.owner)) throw new CalendarError('CALENDAR_FORBIDDEN');
  const current = () => { authority.signal.throwIfAborted(); authority.assertCurrent(); owner.assertCurrent(); authority.signal.throwIfAborted(); };
  const now = () => calendarInteger((deps.now ?? calendarNow)(), 0, 8_640_000_000_000_000);
  const fresh = () => { current(); authority.assertFresh(); current(); };
  const review = (reason: 'stale' | 'expired' | 'blocked', cleanupPending = false) =>
    Object.freeze({ state: 'needs-review' as const, reason, ...(cleanupPending ? { cleanupPending: true as const } : {}) });
  const settle = async (limit: number) => {
    current();
    const outcome = await settleCalendarSeriesMaterialization(owner, { seriesId, runId: window.runId, window, maxCommands: limit,
      horizon: { expiresAtMs: input.expiresAtMs, initialProgressDigest: input.frontier.progressDigest, exceptionRevision: input.frontier.exceptionRevision },
    });
    current();
    return outcome;
  };

  // Recover an earlier accepted terminal turn without touching its engine,
  // now-retired grant or expired scheduling window. Never retire publication.
  const original = await settle(BUDGET);
  if (original.state === 'published' || original.state === 'aborted') {
    if (original.cleanupPending && now() >= input.expiresAtMs) return review('expired', true);
    return { state: original.cleanupPending ? 'pending' : original.state };
  }

  const withdraw = async (reason: 'stale' | 'expired') => {
    // Only the exact original live run can be retired. Terminal/unknown
    // observations do not grant an abort or a replacement schedule.
    if (original.state === 'active' && original.revision !== null) {
      current();
      await owner.retire({ seriesId, runId: window.runId, expectedRevision: original.revision, limit: 128,
        logicalKey: calendarHash(['calendar-series-horizon-review-retire-v1', window.runId, original.revision]) });
      current();
      const retired = await settle(BUDGET - 1);
      if (retired.state !== 'aborted') throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
      return review(reason, retired.cleanupPending);
    }
    return review(reason);
  };
  if (now() >= input.expiresAtMs) return withdraw('expired');
  let snapshot: CalendarSeriesForwardPublishedSourceSnapshot;
  try {
    fresh();
    snapshot = await deps.readSource(calendarSeriesHorizonPublishedWindow(input));
    fresh();
  } catch (error) {
    current();
    if (error instanceof CalendarError && error.code === 'CALENDAR_POLICY_STALE') return withdraw('stale');
    if (error instanceof CalendarError && error.code === 'CALENDAR_NOT_READY' && now() >= input.expiresAtMs) return withdraw('expired');
    throw error;
  }
  const planned = input.frontier, actual = snapshot.frontier, continuation = snapshot.continuation, source = snapshot.snapshot;
  if (source.scopeId !== owner.owner.scope_id || source.ownerId !== owner.owner.owner_id
    || source.realmFingerprint !== owner.owner.realm_fingerprint || source.rootHash !== owner.owner.root_hash
    || source.seriesId !== seriesId || source.preparationId !== window.runId || source.basePublicationId !== window.sourcePublicationId
    || source.preparationExpiresAtMs !== input.expiresAtMs) throw new CalendarError('CALENDAR_STATE_INVALID');
  if (continuation.headId !== planned.headId || continuation.headRevision !== planned.headRevision || continuation.progressDigest !== planned.progressDigest
    || actual.viewId !== planned.viewId || actual.pointerRevision !== planned.pointerRevision || actual.contentRevision !== planned.contentRevision
    || actual.exceptionRevision !== planned.exceptionRevision || source.exceptionRevision !== actual.exceptionRevision
    || actual.nominalUntil !== window.nominalFrom || actual.windowUntilMs !== window.windowFromMs) return withdraw('stale');

  fresh();
  try {
    const compiled = captureCalendarSeriesCompilationSource(source, deps.limits);
    const result = await createCalendarSeriesMaterializationController({ owner, transport: deps.transport, source: compiled, window, continuation })
      .run({ maxCommands: BUDGET });
    current();
    // If the cursor is exhausted, no new begin or empty repair is needed.
    return { state: result.cleanupPending ? 'pending' : result.state };
  } catch (error) {
    current();
    // A refused step may follow earlier accepted steps. Keep the run and
    // evidence for targeted review; an unknown turn is never a known conflict.
    if (error instanceof CalendarError && error.outcome !== 'unknown' && REVIEW_CODES.has(error.code)) return review('blocked');
    throw error;
  }
}

/** Exact Calendar cleanup after the caller verified the immutable 027 stop.
 * Neither this helper nor its result says anything about downstream drain. */
export async function settleStoppedCalendarSeriesHorizon(owner: CalendarSeriesNativeOwner, work: CalendarSeriesHorizonJobInput):
  Promise<'not-started' | 'aborted' | 'cleanup-pending'> {
  if (!isCalendarSeriesHorizonCutoffProfile(owner.profile)) throw new CalendarError('CALENDAR_NOT_READY');
  const { seriesId, window, frontier, expiresAtMs } = normalizeCalendarSeriesHorizonJobInput(work), runId = window.runId;
  const settle = (maxCommands: number) => settleCalendarSeriesMaterialization(owner, { seriesId, runId, window, maxCommands,
    horizon: { expiresAtMs, initialProgressDigest: frontier.progressDigest, exceptionRevision: frontier.exceptionRevision } });
  owner.assertCurrent();
  let observed = await settle(0);
  owner.assertCurrent();
  if (observed.state === 'unknown') return 'not-started'; // The 027 writer cannot admit a late begin.
  let budget = BUDGET;
  if (observed.state === 'active' && observed.revision !== null) {
    await owner.retire({ seriesId, runId, expectedRevision: observed.revision, limit: 128,
      logicalKey: calendarHash(['calendar-series-operator-stop-retire-v1', runId, observed.revision]) });
    owner.assertCurrent(); budget--;
    observed = await settle(budget);
  } else if (observed.state === 'aborted' && observed.cleanupPending) observed = await settle(budget);
  owner.assertCurrent();
  if (observed.state !== 'aborted') throw new CalendarError('CALENDAR_STATE_INVALID');
  return observed.cleanupPending ? 'cleanup-pending' : 'aborted';
}
