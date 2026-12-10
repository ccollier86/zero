/** Owner-scoped, read-only evidence of the original Calendar horizon handoff.
 * Neither a missing row nor a terminal workflow status certifies settlement. */
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import { serviceDataScopeKey, type ServiceDataScope } from '../auth/service-data-scope';
import { jobOccurrenceId } from '../jobs/model';
import { jobSourceId, type JobSourceContract, type JobSourceRegistration } from '../jobs/source-model';
import type { SourceJobs } from '../jobs/source-service';
import type { WorkflowInstanceRecord, WorkflowStatus } from '../workflows/types';
import { CalendarError } from './error';
import { CALENDAR_SERIES_HORIZON_MAX_SLICES, normalizeCalendarSeriesHorizonJobInput,
  type CalendarSeriesHorizonJobInput } from './series-horizon-job-input';
import { normalizeCalendarSeriesHorizonSourceContract, reconcileCalendarSeriesHorizonScheduleEvidence } from './series-horizon-jobs';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord } from './validation';

export type CalendarSeriesHorizonWorkerOutcome =
  | Readonly<{ state: 'advanced' | 'published' | 'aborted' | 'source-complete' }>
  | Readonly<{ state: 'needs-review'; reason: 'stale' | 'expired' | 'blocked' | 'slice-limit' | 'operator-stop'; cleanupPending?: true }>;

type AcceptedSchedule = Readonly<{ slice: number; createAccepted: true; scheduleId: string; scheduleControl: 'active' | 'paused' | 'cancelled' }>;
type AcceptedStart = Readonly<{ occurrenceId: string; instanceId: string }>;
type NoStart = Readonly<{ occurrenceId?: never; instanceId?: never; workflowStatus?: never; workerOutcome?: never }>;
export type CalendarSeriesHorizonJobSliceEvidence =
  | (Readonly<{ slice: number; createAccepted: false; scheduleId?: never; scheduleControl?: never }> & NoStart)
  | (AcceptedSchedule & NoStart)
  | (AcceptedSchedule & AcceptedStart & Readonly<{ workflowStatus: 'missing-instance' | WorkflowStatus;
    workerOutcome?: CalendarSeriesHorizonWorkerOutcome }>);

export interface CalendarSeriesHorizonReviewJobsDependencies {
  readonly jobs: Pick<SourceJobs, 'schedules' | 'executions'>;
  readonly source: JobSourceContract;
  readonly scope: ServiceDataScope;
  inspectInstance(instanceId: string, scope: ServiceDataScope): WorkflowInstanceRecord | null;
}

type Retained = Readonly<{ input: CalendarSeriesHorizonJobInput; registration: JobSourceRegistration }>;
type Authority = Readonly<{ signal: AbortSignal; assertCurrent(): void }>;
type InspectionOptions = Readonly<{ walk?: 'all-original-keys' }>;
const STATUSES: readonly WorkflowStatus[] = ['pending', 'running', 'completed', 'failed', 'cancelled', 'paused'];
const TERMINAL: readonly WorkflowStatus[] = ['completed', 'failed', 'cancelled'];

function conflict(): never { throw new CalendarError('CALENDAR_INTENT_CONFLICT'); }
function invalid(): never { throw new CalendarError('CALENDAR_STATE_INVALID'); }

function workerOutcome(output: unknown, input: CalendarSeriesHorizonJobInput): CalendarSeriesHorizonWorkerOutcome {
  // This is the output from the exact, sealed one-activity graph, and still
  // does not establish a Calendar mutation. Do not surface any generic data.
  if (typeof output !== 'string' || output.length > 512) return invalid();
  try {
    const row = calendarRecord(JSON.parse(output), ['runId', 'slice', 'state', 'reason', 'cleanupPending']);
    if (row.runId !== input.window.runId || row.slice !== input.slice) return invalid();
    const state = row.state, reason = row.reason, cleanup = row.cleanupPending;
    if (state === 'advanced' || state === 'published' || state === 'aborted' || state === 'source-complete') {
      if (reason !== undefined || cleanup !== undefined || state === 'advanced' && input.slice + 1 >= CALENDAR_SERIES_HORIZON_MAX_SLICES) return invalid();
      return Object.freeze({ state });
    }
    if (state !== 'needs-review' || (cleanup !== undefined && cleanup !== true)
      || (reason !== 'stale' && reason !== 'expired' && reason !== 'blocked' && reason !== 'slice-limit' && reason !== 'operator-stop')
      || reason === 'slice-limit' && (cleanup !== undefined || input.slice + 1 !== CALENDAR_SERIES_HORIZON_MAX_SLICES)) return invalid();
    return Object.freeze({ state, reason, ...(cleanup === true ? { cleanupPending: true as const } : {}) });
  } catch { return invalid(); }
}

/** Bounded sequential reads of the original slice keys. Manager inspection
 * stops at the first missing create/start. Stop recovery can check every
 * original key, because a successor may have landed before the predecessor
 * acknowledged it. Neither walk fences future admission or proves physical
 * settlement. */
export async function inspectCalendarSeriesHorizonJobs(deps: CalendarSeriesHorizonReviewJobsDependencies,
  retained: Retained, authority: Authority, options?: InspectionOptions): Promise<readonly CalendarSeriesHorizonJobSliceEvidence[]> {
  const { signal } = authority;
  const walkAll = options?.walk === 'all-original-keys';
  if (!(signal instanceof AbortSignal)) throw new CalendarError('CALENDAR_FORBIDDEN');
  const current = () => {
    signal.throwIfAborted();
    if (invokeSynchronousAuthCallback(() => authority.assertCurrent(), { component: 'calendar-series', invariant: 'horizon-review-guard-is-synchronous',
      message: 'Calendar horizon review guards must not yield.' }) !== undefined) throw new CalendarError('CALENDAR_FORBIDDEN');
    signal.throwIfAborted();
  };
  current();
  const source = normalizeCalendarSeriesHorizonSourceContract(deps.source), original = normalizeCalendarSeriesHorizonJobInput(retained.input);
  const sourceId = jobSourceId(source.identity), policyHash = calendarHash(source), pin = source.workflow;
  const row = calendarRecord(retained.registration, ['id', 'generation', 'revision', 'state', 'policyHash']);
  if (serviceDataScopeKey(deps.scope) !== source.identity.scopeId || original.slice !== 0
    || row.id !== sourceId || row.state !== 'active' || row.policyHash !== policyHash) return conflict();
  const registration: JobSourceRegistration = Object.freeze({ id: sourceId, state: 'active', policyHash,
    generation: calendarInteger(row.generation, 1), revision: calendarInteger(row.revision, 1) });

  const slices: CalendarSeriesHorizonJobSliceEvidence[] = [], seenInstances = new Set<string>();
  for (let slice = 0; slice < CALENDAR_SERIES_HORIZON_MAX_SLICES; slice++) {
    const input = slice === 0 ? original : Object.freeze({ ...original, slice });
    const scheduled = await reconcileCalendarSeriesHorizonScheduleEvidence(deps.jobs, registration, input, signal, { source, assertCurrent: current });
    current();
    if (!scheduled) {
      slices.push(Object.freeze({ slice, createAccepted: false }));
      if (!walkAll) break;
      continue;
    }
    const scheduleId = scheduled.receipt.id;
    const base = { slice, createAccepted: true as const, scheduleId, scheduleControl: scheduled.scheduleControl };
    const exact = await deps.jobs.executions.get(scheduleId, { generation: 1, scheduledAt: input.dueAtMs });
    current();
    if (!exact) {
      slices.push(Object.freeze(base));
      if (!walkAll) break;
      continue;
    }
    const occurrenceId = jobOccurrenceId(scheduleId, 1, input.dueAtMs), instanceId = calendarKey(exact.instanceId);
    if (exact.scheduleId !== scheduleId || exact.occurrenceId !== occurrenceId || exact.generation !== 1 || exact.scheduledAt !== input.dueAtMs
      || exact.sourceId !== sourceId || exact.policyGeneration !== registration.generation || exact.policyHash !== policyHash
      || exact.inputHash !== calendarHash(input) || calendarJson(exact.workflow) !== calendarJson(pin)
      || !STATUSES.includes(exact.status) || seenInstances.has(instanceId)) return conflict();
    seenInstances.add(instanceId);

    const instance = deps.inspectInstance(instanceId, deps.scope);
    current();
    if (!instance) {
      slices.push(Object.freeze({ ...base, occurrenceId, instanceId, workflowStatus: 'missing-instance' }));
      continue;
    }
    if (instance.instance_id !== instanceId || instance.tenant_id !== deps.scope.tenantId || instance.name !== pin.name
      || instance.definition_id !== pin.definitionId || instance.definition_version_id !== pin.versionId || instance.definition_version !== pin.version
      || instance.graph_fingerprint !== pin.fingerprint || !STATUSES.includes(instance.status)
      || TERMINAL.includes(exact.status) && instance.status !== exact.status
      || typeof instance.input !== 'string' || instance.input.length > 8192) return conflict();
    try {
      if (calendarJson(normalizeCalendarSeriesHorizonJobInput(JSON.parse(instance.input))) !== calendarJson(input)) return conflict();
    } catch { return conflict(); }
    const result = instance.status === 'completed' ? { workerOutcome: workerOutcome(instance.output, input) } : {};
    slices.push(Object.freeze({ ...base, occurrenceId, instanceId, workflowStatus: instance.status, ...result }));
  }
  current();
  return Object.freeze(slices);
}
