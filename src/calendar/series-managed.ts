/** A human accepts a versioned series. Publication uses the retained service
 * grant, never a stored user session. */
import { normalizeCalendarAllDayInterval } from './all-day-time';
import type { CalendarRequestAuthority } from './authority';
import type { ResolvedCalendarConfig } from './config';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { captureCalendarSeriesCompilationSource, type CalendarSeriesCompilationSnapshot } from './series-compilation';
import { runCalendarSeriesMaterializationTask, settleCalendarSeriesMaterialization } from './series-materialization-controller';
import type { CalendarSeriesNativeTransport } from './series-native-transport';
import type { CalendarSeriesPlanStatus } from './series-read-model';
import type { CalendarSeriesNativeOwner } from './series-runtime-owner';
import { compileCalendarInitialSeriesRequest, inspectCalendarInitialSeriesRequest, prepareCalendarInitialSeriesRequest } from './series-source-writer';
import { calendarHash } from './validation';

export interface SeriesPreparation {
  readonly owner: CalendarOwnerRecord;
  readonly authority: CalendarRequestAuthority;
  readonly config: ResolvedCalendarConfig;
  readonly transport: CalendarSeriesNativeTransport;
  readonly native: CalendarSeriesNativeOwner;
  read<T>(query: 'calendar.series.plan' | 'calendar.series.preparation', input: object): Promise<T>;
}
export async function publishInitialCalendarSeries(deps: SeriesPreparation, input: unknown, key: string, review?: unknown): Promise<CalendarSeriesPlanStatus> {
  const { owner, authority, config, native, transport } = deps;
  const policy = config.recurrence;
  if (!policy) throw new CalendarError('CALENDAR_NOT_READY');
  const request = prepareCalendarInitialSeriesRequest(authority, key, input, config, review);
  const facts = inspectCalendarInitialSeriesRequest(request);
  if (facts.authoring.template.participants.length && !config.participants) throw new CalendarError('CALENDAR_FORBIDDEN');
  const receipt = () => deps.read<CalendarSeriesPlanStatus | null>('calendar.series.plan', { requestId: key });
  const prior = await receipt();
  const { localStart, timeZone } = facts.authoring.recurrence;
  const nominalFrom = localStart.slice(0, 10);
  const date = new Date(nominalFrom + 'T00:00:00.000Z');
  date.setUTCDate(date.getUTCDate() + policy.windowDays);
  const nominalUntil = date.toISOString().slice(0, 10);
  const civil = !prior || prior.state === 'preparing' ? normalizeCalendarAllDayInterval({
    kind: 'all-day-local-v1', startDate: nominalFrom, endDate: nominalUntil, timeZone,
  }) : null;
  const accepted = await native.acceptInitial(authority, request, prior ? undefined : compileCalendarInitialSeriesRequest(request), policy.ttlMs);
  const runId = calendarHash(['calendar.cutover.v1', accepted.preparationId]);
  const work = { seriesId: accepted.seriesId, runId, maxCommands: 64 };
  async function releaseUnpublished() {
    // A losing writer cannot withdraw a concurrent publication. Always
    // re-read the exact durable run before acquiring the retirement CAS.
    const run = await settleCalendarSeriesMaterialization(native, work);
    if (run.state === 'active' && run.revision !== null) {
      await native.retire({ seriesId: accepted.seriesId, runId, expectedRevision: run.revision,
        logicalKey: calendarHash(['calendar.cutover.retire.v1', runId, run.revision]) });
      await settleCalendarSeriesMaterialization(native, work);
    }
  }
  if (prior && prior.state !== 'preparing') {
    if (prior.state === 'expired' || prior.state === 'aborted') await releaseUnpublished();
    return prior.state === 'expired' ? (await receipt() ?? prior) : prior;
  }
  if (!civil) throw new CalendarError('CALENDAR_STATE_INVALID');
  const sourcePublicationId = calendarHash(['calendar.publication.v1', accepted.preparationId]);
  try {
    await runCalendarSeriesMaterializationTask({ owner: native, transport, seriesId: accepted.seriesId,
      window: { runId, sourcePublicationId, windowFromMs: civil.startMs, windowUntilMs: civil.endMs, nominalFrom, nominalUntil },
      async load() {
        const snapshot = await deps.read<CalendarSeriesCompilationSnapshot>('calendar.series.preparation', {
          owner, seriesId: accepted.seriesId, policyGeneration: transport.writerPolicy.policyGeneration,
        });
        if (snapshot.preparationId !== accepted.preparationId || snapshot.seriesId !== accepted.seriesId
          || snapshot.scopeId !== owner.scope_id || snapshot.ownerId !== owner.owner_id) throw new CalendarError('CALENDAR_STATE_INVALID');
        return { source: captureCalendarSeriesCompilationSource(snapshot, {
          maxResources: config.maxResources, maxParticipants: config.maxParticipants,
        }) };
      },
    }, { maxCommands: 64 });
    const result = await receipt();
    if (!result) throw new CalendarError('CALENDAR_STATE_INVALID');
    return result;
  } catch (cause) {
    // A definitive scheduling rejection is not a transport failure. Release
    // staged claims under the original signed service identity, not a new key.
    if (cause instanceof CalendarError && cause.outcome === 'not-committed' &&
      ['CALENDAR_BOOKING_CONFLICT', 'CALENDAR_VISIT_CONFLICT', 'CALENDAR_TYPE_CONFLICT',
        'CALENDAR_AVAILABILITY_CONFLICT', 'CALENDAR_AVAILABILITY_COVERAGE_REQUIRED'].includes(cause.code)) {
      try { await releaseUnpublished(); } catch { /* reconcile below, including a lost cleanup response */ }
    }
    // The intent is durable. Never claim rollback or allocate another key.
    try {
      const result = await receipt();
      if (result && result.state !== 'preparing') return result;
    } catch { /* unknown below */ }
    throw new CalendarError('CALENDAR_OUTCOME_UNKNOWN');
  }
}
