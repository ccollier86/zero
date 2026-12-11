/** Host-only, bounded adoption evidence. This file is loaded only for opted-in
 * Calendar checks. The returned counters contain no tenant or private IDs. */
import type { Database } from 'bun:sqlite';
import { calendarUsesManagedRealm, type ResolvedCalendarConfig } from '../calendar/config';
import { CALENDAR_OBSERVATION_JOB, CALENDAR_REMINDER_JOB, calendarReminderPolicyForRecord } from '../calendar/integration-catalog';
import { inspectCalendarIntegrationWakeSchema } from '../calendar/integration-wake-catalog';
import { hasJournal, journal } from '../calendar/managed-adoption';
import { CALENDAR_OWNER_READY_INDEX, inspectCalendarOwnerSchema } from '../calendar/owner-schema';
import { CALENDAR_SERIES_HORIZON_JOB } from '../calendar/series-horizon-jobs';
import { calendarHash } from '../calendar/validation';
import type { ResolvedJobsConfig } from '../jobs/config';
import { inspectJobsOwnerSchema } from '../jobs/owner-schema';
import type { JobWorkflowPin } from '../jobs/model';
import { CALENDAR_DOCTOR_OWNER_LIMIT as limit, inspectDoctorCalendarOwner, inspectDoctorJobsOwner, readDoctorOwners } from './platform-doctor-calendar-owners';

export function calendarJobCatalogCollision(jobs: ResolvedJobsConfig): boolean {
  const required = [CALENDAR_OBSERVATION_JOB, CALENDAR_SERIES_HORIZON_JOB, CALENDAR_REMINDER_JOB];
  return jobs.catalog.list().some(item => required.some(job => item.name === job.name && job !== item));
}

/** Existing registered code definition at the exact historical pin. Never
 * resolve a tenant shadow, compile code, invoke register(), or pin a graph. */
function torrentPin(system: Database, pin: JobWorkflowPin) {
  return !!system.query(`SELECT 1 FROM workflow_definitions d
    JOIN workflow_definition_versions v ON v.definition_id=d.definition_id
    WHERE d.definition_id=? AND d.name=? AND d.source='code' AND d.scope_type='application' AND d.scope_id=''
    AND d.status='active' AND d.active_version_id=v.version_id AND v.version_id=? AND v.version_number=?
    AND v.source='code' AND v.fingerprint=? AND v.status='published'`)
    .get(pin.definitionId, pin.name, pin.versionId, pin.version, pin.fingerprint);
}

export function inspectCalendarPlan(system: Database, calendar: ResolvedCalendarConfig, jobs: ResolvedJobsConfig | false) {
  const managed = calendarUsesManagedRealm(calendar), rules = calendar.reminders ? calendar.reminders.rules : [];
  const ownerSchema = inspectCalendarOwnerSchema(system);
  const index = system.query<{ sql: string }, []>(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name='calendar_owners_established' COLLATE NOCASE").get();
  const catalog = ownerSchema !== 'ready' ? ownerSchema : !index ? 'missing' :
    index.sql?.replace(/\s+/g, ' ').trim() === CALENDAR_OWNER_READY_INDEX ? 'ready' : 'invalid';
  const wake = inspectCalendarIntegrationWakeSchema(system), jobsCatalog = inspectJobsOwnerSchema(system);
  const rows = ownerSchema === 'ready' ? readDoctorOwners(system, '_calendar_owners') : [];
  const owners = rows.slice(0, limit);
  const downstream = jobs && jobsCatalog === 'ready' ? readDoctorOwners(system, '_jobs_owners') : [];
  const plan = {
    catalog, wake, jobsCatalog, managed, current: 0, prepare: 0, downgrade: 0, unproved: 0, unfinished: 0,
    interrupted: 0, applied: 0, invalidJournal: false, preparing: !!calendar.prepareExisting,
    truncated: rows.length > limit || downstream.length > limit, pressure: rows.length >= calendar.maxDatabaseFiles ||
      !!jobs && downstream.length >= jobs.maxDatabaseFiles,
    rules: 0, active: 0, retired: 0, latestEpoch: 0, missing: 0, changed: 0, removed: 0, controls: false,
    effects: false, dispatch: false, review: false, jobsUnproved: 0, working: false, registrations: 0,
    registrationUnknown: 0, pins: 0, torrentUnknown: 0,
  };
  type Policies = ReturnType<typeof inspectDoctorCalendarOwner>['policies'];
  let installed = false;
  try { installed = hasJournal(system); }
  catch { plan.invalidJournal = true; return plan; }
  const byScope = new Map<string, Policies>();
  for (const owner of owners) {
    if (owner.established !== 1) { plan.unfinished++; continue; }
    try {
      const adoption = installed ? journal(system, owner) : null;
      const { actual, view, policies } = inspectDoctorCalendarOwner(calendar.rootDirectory, owner, managed, adoption);
      if (adoption?.status === 'prepared') plan.interrupted++;
      else {
        plan[actual]++;
        if (adoption?.status === 'applied') plan.applied++;
      }
      byScope.set(owner.scope_id, policies);
      plan.pressure ||= !view.retained.policies.remaining || !view.retained.intents.remaining;
      plan.controls ||= view.rules.some(r => !!r.pendingControl || r.state === 'activating');
      plan.dispatch ||= Object.values(view.dispatch).some(Boolean);
      plan.effects ||= view.effects.admittedButUnsettled;
      plan.review ||= view.dispatch.blocked || view.dispatch.unknown || !!view.effects.reminders?.reviewRequired;
      plan.missing += rules.filter(rule => !policies.some(p => p.ruleId === rule.id && p.state === 'active')).length;
      for (const selection of policies) {
        const { policy, state } = selection;
        plan.rules++;
        plan.latestEpoch = Math.max(plan.latestEpoch, selection.epoch);
        if (state === 'active') plan.active++;
        if (state === 'retired') plan.retired++;
        const configured = rules.find(r => r.id === policy.ruleId);
        if (!configured && state !== 'retired') plan.removed++;
        if (configured) {
          const recipientPolicyHash = calendarHash(['calendar-participants-v1', calendar.participants]);
          if (policy.adapter !== 'native-reminder-v1' || policy.source.workflow.name !== CALENDAR_REMINDER_JOB.workflow.name ||
              policy.source.workflow.version !== 1 || calendarHash(policy) !== calendarHash(
                calendarReminderPolicyForRecord(owner, { ...configured, recipientPolicyHash }, policy.source.workflow))) plan.changed++;
        }
        try {
          if (torrentPin(system, policy.source.workflow)) plan.pins++;
          else plan.torrentUnknown++;
        } catch { plan.torrentUnknown++; }
      }
    } catch { plan.unproved++; }
  }
  if (jobs) for (const record of downstream.slice(0, limit)) {
    const policies = byScope.get(record.scope_id) ?? [];
    try {
      for (const result of inspectDoctorJobsOwner(jobs.rootDirectory, record, policies)) {
        if (result.matched) plan.registrations++;
        plan.working ||= result.working;
        plan.pressure ||= result.pressure;
      }
    } catch { plan.jobsUnproved++; }
  }
  plan.registrationUnknown = plan.rules - plan.registrations;
  return plan;
}
