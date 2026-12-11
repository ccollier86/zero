/** Managed opt-in lifecycle. Torrent recovers first; jobs stop before Torrent, the shared scheduler and database providers. */
import type { Elysia } from 'elysia';
import type { ZeroAppRuntime } from '../../runtime/zero-app-runtime';
import { ZERO_DATABASE_COMMIT_AUTHORITY, ZERO_DATABASE_MANAGER, ZERO_JOBS_SERVICE, ZERO_LOGGING_RUNTIME, ZERO_OBSERVABILITY_RUNTIME, ZERO_SYSTEM_DB, ZERO_WORKFLOW_SERVICE } from '../../runtime/service-keys';
import type { SchedulerService } from '../../scheduler/scheduler-service';
import type { ResolvedConfig } from './types';
import { JobsRuntime } from '../../jobs/runtime';
import { JobsService } from '../../jobs/service';
import { createJobsHttp } from '../../jobs/http';
import { workflowDeferredStarts } from '../../workflows/workflow-deferred-start-bridge';
import type { WorkflowService } from '../../workflows/workflow-service';
import { emitPlatformCodeTo } from '../../observability/sink';
import { OBS_CODES } from '../../observability/codes';
import { installJobsLogging } from '../../jobs/logging';

export interface ManagedJobsBinding {
  bind(workflow: WorkflowService): void;
  retire(workflow: WorkflowService): Promise<void>;
}

export async function mountManagedJobs(app: Elysia, runtime: ZeroAppRuntime, config: ResolvedConfig, scheduler: SchedulerService): Promise<ManagedJobsBinding | null> {
  const jobs = config.jobs;
  if (!jobs) return null;
  const manager = runtime.require(ZERO_DATABASE_MANAGER), logging = runtime.get(ZERO_LOGGING_RUNTIME), authority = runtime.require(ZERO_DATABASE_COMMIT_AUTHORITY);
  const persistence = await JobsRuntime.open({ config: config.jobs, system: runtime.require(ZERO_SYSTEM_DB),
    installAllowed: config.migrate || manager.systemRuntime.sqlite.mode === 'ephemeral', authority,
    ...(logging ? { source: coordinator => installJobsLogging(logging, coordinator, authority.coordinator) } : {}),
  });
  runtime.addCleanup(() => persistence.close());
  let active: { workflow: WorkflowService; service: JobsService } | null = null;
  let retiring: Promise<void> | null = null;
  let closed = false;
  const binding: ManagedJobsBinding = {
    bind(workflow) {
      if (active || closed || retiring) throw new Error('Jobs service is not ready for binding');
      const service = new JobsService({ config: jobs, runtime: persistence, sharedRuntime: true, bridge: workflowDeferredStarts(workflow),
        onFailure(stage, code) { emitPlatformCodeTo(runtime.require(ZERO_OBSERVABILITY_RUNTIME), OBS_CODES.JOBS_PROCESSING_FAILED, { metadata: { stage, failureCode: code } }); } });
      active = { workflow, service };
      runtime.set(ZERO_JOBS_SERVICE, service);
      service.start(scheduler);
    },
    async retire(workflow) {
      if (active?.workflow !== workflow) return;
      const { service } = active;
      active = null;
      runtime.clear(ZERO_JOBS_SERVICE, service);
      retiring = service.close();
      await retiring;
      retiring = null;
    },
  };
  runtime.addCleanup(async () => {
    closed = true;
    if (active) await binding.retire(active.workflow);
    await retiring;
  });
  app.use(await createJobsHttp(runtime));
  binding.bind(runtime.require(ZERO_WORKFLOW_SERVICE));
  return binding;
}
