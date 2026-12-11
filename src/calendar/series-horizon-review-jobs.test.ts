import { expect, test } from 'bun:test';
import { jobsRealm } from '../jobs/realm';
import { jobSourcePrincipal } from '../jobs/source-model';
import { memorySourceJobsFixture } from '../jobs/test-support/memory-source-fixture';
import {
  CALENDAR_SERIES_HORIZON_MAX_SLICES, calendarSeriesHorizonCreateKey, type CalendarSeriesHorizonJobInput,
} from './series-horizon-job-input';
import {
  CALENDAR_SERIES_HORIZON_JOB, CALENDAR_SERIES_HORIZON_SEMANTICS, calendarSeriesHorizonSourceContract,
  registerCalendarSeriesHorizonWorkflow, scheduleCalendarSeriesHorizon,
} from './series-horizon-jobs';
import { inspectCalendarSeriesHorizonJobs } from './series-horizon-review-jobs';
import { calendarHash } from './validation';

test('stop recovery reads every original Jobs key through missing creates and starts without writing', async () => {
  const memory = await memorySourceJobsFixture({ nativeWriter: true, definition: CALENDAR_SERIES_HORIZON_JOB,
    registerWorkflow(registry) {
      registerCalendarSeriesHorizonWorkflow(registry, async () => { throw new Error('Review must not start a workflow.'); });
    } });
  try {
    const now = memory.now(), windowFromMs = Date.parse('2030-01-02T00:00:00.000Z');
    const input: CalendarSeriesHorizonJobInput = { kind: 'calendar-series-horizon-v1', seriesId: 'synthetic-series',
      createdAtMs: now, dueAtMs: now + 2_000, expiresAtMs: now + 90_000, slice: 0,
      frontier: { headId: 'synthetic-head', headRevision: 1, progressDigest: 'd'.repeat(64), viewId: 'synthetic-view',
        pointerRevision: 1, contentRevision: 1, exceptionRevision: 0 },
      window: { runId: 'synthetic-original-window', sourcePublicationId: 'synthetic-publication', nominalFrom: '2030-01-02',
        nominalUntil: '2030-01-03', windowFromMs, windowUntilMs: windowFromMs + 86_400_000 } };
    const policyVersion = 'synthetic-horizon-review-v1';
    const native = memory.source({ identity: { domain: 'calendar.series-horizon', databaseId: 'calendar:' + calendarHash('application') },
      policyVersion, semanticsVersion: CALENDAR_SERIES_HORIZON_SEMANTICS });
    const registration = await native.api.registration.activate({ expectedRevision: 0, idempotencyKey: 'synthetic-horizon-review', pinInput: input });
    const authority = memory.bridge.system({ principal: jobSourcePrincipal(registration.id), reason: 'Synthetic review qualification', scope: native.scope });
    const pin = memory.bridge.pinRegistered(authority, CALENDAR_SERIES_HORIZON_JOB.workflow.name, input, CALENDAR_SERIES_HORIZON_JOB.workflow.version);
    const source = calendarSeriesHorizonSourceContract({ id: native.identity.databaseId, scope_id: native.identity.scopeId,
      owner_id: native.identity.ownerId, root_hash: native.identity.rootHash, realm_fingerprint: jobsRealm.fingerprint, established: 1 }, policyVersion, pin);

    const lastSlice = CALENDAR_SERIES_HORIZON_MAX_SLICES - 1;
    const last = await scheduleCalendarSeriesHorizon(native.api, registration, { ...input, slice: lastSlice });
    const keys: string[] = [];
    const control = { signal: new AbortController().signal, assertCurrent() {} };
    const deps = { source, scope: native.scope, inspectInstance() { throw new Error('No original starts exist in this fixture.'); },
      jobs: { schedules: { ...native.api.schedules, async reconcileCreate(key: string, options?: { readonly signal?: AbortSignal }) {
        keys.push(key); return native.api.schedules.reconcileCreate(key, options);
      } }, executions: native.api.executions } };
    const retained = { input, registration };
    const allKeys = Array.from({ length: CALENDAR_SERIES_HORIZON_MAX_SLICES }, (_, slice) => calendarSeriesHorizonCreateKey({ ...input, slice }));
    const defaultRead = () => inspectCalendarSeriesHorizonJobs(deps, retained, control);
    const fullRead = () => inspectCalendarSeriesHorizonJobs(deps, retained, control, { walk: 'all-original-keys' });

    const initialWrites = memory.commands.length;
    expect(await defaultRead()).toEqual([{ slice: 0, createAccepted: false }]);
    expect(keys.splice(0)).toEqual(allKeys.slice(0, 1));
    const throughMissingCreate = await fullRead();
    expect(throughMissingCreate).toHaveLength(CALENDAR_SERIES_HORIZON_MAX_SLICES);
    expect(throughMissingCreate[0]).toEqual({ slice: 0, createAccepted: false });
    expect(throughMissingCreate[lastSlice]).toEqual({ slice: lastSlice, createAccepted: true, scheduleId: last.id, scheduleControl: 'active' });
    expect(keys.splice(0)).toEqual(allKeys);
    expect(memory.commands).toHaveLength(initialWrites);

    const first = await scheduleCalendarSeriesHorizon(native.api, registration, input);
    const firstWithoutStart = { slice: 0, createAccepted: true, scheduleId: first.id, scheduleControl: 'active' } as const;
    const afterSeedWrites = memory.commands.length;
    expect(await defaultRead()).toEqual([firstWithoutStart]);
    expect(keys.splice(0)).toEqual(allKeys.slice(0, 1));
    const throughMissingStart = await fullRead();
    expect(throughMissingStart).toEqual([firstWithoutStart, ...throughMissingCreate.slice(1)]);
    expect(keys).toEqual(allKeys);
    expect(memory.commands).toHaveLength(afterSeedWrites);
    expect(memory.calls).toEqual([]);
  } finally { await memory.close(); }
}, 30_000);
