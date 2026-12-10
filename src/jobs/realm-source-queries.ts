/** Trusted-broker-only source evidence. None of these private records are HTTP/client projections. */
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { JobsError } from './error';
import { digest, jobAdmissionId, jobOccurrenceId, type JobAdmission, type JobAdmissionRow, type JobOccurrenceRow, type JobScheduleRow, type JobSeal } from './model';
import { decodeJobAdmission, JOB_LIMITS, normalizeJobSeal } from './realm-model';
import { jobSourceId, jobSourceScheduleId, normalizeJobSourceIdentity, normalizeJobSourceOrigin,
  type JobRetainedCapacity, type JobSourceCapacityRows, type JobSourceIdentity, type JobSourceScheduleReceipt } from './source-model';
import { assertSourceAdmission, assertSourceRow, assertSourceSchedule, decodeSourceIntent, decodeSourcePolicy,
  JOB_SOURCE_LIMITS, JOB_SOURCE_RECOVERY_INTENTS_LIMIT, sourceIntentId, sourcePolicyId, sourceRegistration, sourceScheduleReceipt, type JobSourceIntentRow, type JobSourcePolicyRow, type JobSourceRow } from './source-realm-model';
import { jobHash, jobInteger, jobKey, jobRecord, jobScope, jobText, jobTime } from './validation';
import { JOB_WORK_LIMITS, jobWorkSourceKey } from './realm-capacity';

/** Broker-only transport. The native facade never returns admission input or a seal to its caller. */
export interface JobSourceExecutionContext {
  readonly scheduleId: string; readonly generation: number; readonly scheduledAt: number; readonly occurrenceId: string;
  readonly admission: JobAdmission; readonly seal: JobSeal;
  readonly recordedInstanceId: string | null; readonly recordedReceipt: unknown;
}
export type JobSourceStoppedCreateContext = { readonly state: 'create-missing' }
  | { readonly state: 'create-retained'; readonly receipt: JobSourceScheduleReceipt;
    readonly context: JobSourceExecutionContext; readonly hasOccurrence: boolean };

/** One primary-key occurrence lookup; historical source epochs and cancelled schedules remain reconcilable. */
export function readSourceJobExecution(context: DatabaseReadQueryContext, input: unknown): JobSourceExecutionContext | JobSourceStoppedCreateContext | null {
  const r = jobRecord(input, ['identity', 'id', 'generation', 'scheduledAt', 'stoppedCreate']), identity = normalizeJobSourceIdentity(r.identity);
  if (r.stoppedCreate !== undefined) {
    // Use the existing private owner query, preserving the Jobs realm and its
    // persisted source-policy fingerprint while reading new evidence shape.
    if (Object.keys(r).length !== 2) throw new JobsError('JOBS_INPUT_INVALID');
    return readSourceJobStoppedCreate(context, identity, r.stoppedCreate);
  }
  source(context, identity, true);
  const id = jobText(r.id, 96), generation = jobInteger(r.generation, 1), scheduledAt = jobTime(r.scheduledAt);
  const schedule = context.database.query<JobScheduleRow>('SELECT * FROM job_schedules WHERE id=? AND scope_id=?').get(id, identity.scopeId);
  if (!schedule) throw new JobsError('JOBS_NOT_FOUND'); assertSourceSchedule(schedule, identity);
  const occurrenceId = jobOccurrenceId(id, generation, scheduledAt);
  const occurrence = context.database.query<JobOccurrenceRow>('SELECT * FROM _jobs_occurrences WHERE id=? AND scope_id=?').get(occurrenceId, identity.scopeId);
  if (!occurrence) return null;
  return executionContext(context, identity, id, generation, scheduledAt, occurrenceId, occurrence);
}

/** One snapshot for the permanent create/cancel intents, current control and
 * original sealed execution binding. All queries are fixed-size primary-key reads. */
function readSourceJobStoppedCreate(context: DatabaseReadQueryContext, identity: JobSourceIdentity, input: unknown): JobSourceStoppedCreateContext {
  const r = jobRecord(input, ['requestId', 'intentDigest', 'cancelRequestId', 'policyGeneration', 'policyHash', 'scheduledAt']);
  const registry = source(context, identity, true)!, policyGeneration = jobInteger(r.policyGeneration, 1), scheduledAt = jobTime(r.scheduledAt);
  const expectedPolicy = policy(context, identity, policyGeneration);
  decodeSourcePolicy(expectedPolicy, identity, policyGeneration);
  if (expectedPolicy.digest !== digest(r.policyHash)) throw new JobsError('JOBS_INTENT_CONFLICT');
  const key = jobKey(r.requestId), cancelKey = jobKey(r.cancelRequestId), id = jobSourceScheduleId(identity, key);
  if (key === cancelKey) throw new JobsError('JOBS_INPUT_INVALID');
  const created = readSourceJobIntent(context, { identity, requestId: key, intentDigest: digest(r.intentDigest) });
  const cancelled = readSourceJobIntent(context, { identity, requestId: cancelKey, intentDigest: jobHash(['change', id, 1, 'cancel', null]) });
  const schedule = context.database.query<JobScheduleRow>('SELECT * FROM job_schedules WHERE id=? AND scope_id=?').get(id, identity.scopeId);
  if (created === null) {
    if (schedule || cancelled !== null) throw new JobsError('JOBS_STATE_INVALID');
    return { state: 'create-missing' };
  }
  if (!schedule) throw new JobsError('JOBS_STATE_INVALID');
  assertSourceSchedule(schedule, identity);
  const original = jobRecord(created) as unknown as JobSourceScheduleReceipt;
  if (original.id !== id || original.sourceId !== registry.id || original.control !== 'active' || original.revision !== 1
    || original.generation !== 1 || original.policyGeneration !== policyGeneration || original.createdAt !== original.updatedAt
    || original.createdAt !== schedule.created_at || schedule.generation !== 1
    || !(schedule.control === 'active' && schedule.revision === 1 && schedule.updated_at === original.updatedAt && cancelled === null
      || schedule.control === 'cancelled' && schedule.revision === 2 && cancelled !== null)) throw new JobsError('JOBS_INTENT_CONFLICT');
  const occurrenceId = jobOccurrenceId(id, 1, scheduledAt);
  const occurrence = context.database.query<JobOccurrenceRow>('SELECT * FROM _jobs_occurrences WHERE id=? AND scope_id=?').get(occurrenceId, identity.scopeId);
  // Open the dispatch key from the original sealed admission even when Jobs
  // never inserted the occurrence; a missing row alone is not receipt evidence.
  const execution = executionContext(context, identity, id, 1, scheduledAt, occurrenceId, occurrence);
  const receipt = sourceScheduleReceipt(schedule, execution.admission);
  if (receipt.policyGeneration !== policyGeneration || schedule.definition_name !== execution.admission.definition
    || schedule.definition_version !== execution.admission.definitionVersion
    || jobHash(receipt) !== jobHash(cancelled ?? created)) throw new JobsError('JOBS_INTENT_CONFLICT');
  return { state: 'create-retained', receipt, context: execution, hasOccurrence: occurrence !== null };
}

function executionContext(context: DatabaseReadQueryContext, identity: JobSourceIdentity, id: string, generation: number,
  scheduledAt: number, occurrenceId: string, occurrence: JobOccurrenceRow | null): JobSourceExecutionContext {
  const admissionId = jobAdmissionId(id, generation);
  if (occurrence && (occurrence.schedule_id !== id || occurrence.generation !== generation || occurrence.scheduled_at !== scheduledAt
    || occurrence.admission_id !== admissionId || (occurrence.workflow_id === null) !== (occurrence.receipt_json === null))) throw new JobsError('JOBS_STATE_INVALID');
  const row = context.database.query<JobAdmissionRow>('SELECT * FROM _jobs_admissions WHERE id=? AND scope_id=?').get(admissionId, identity.scopeId);
  if (!row || row.schedule_id !== id || row.generation !== generation) throw new JobsError('JOBS_STATE_INVALID');
  const admission = decodeJobAdmission(row);
  if (!admission.source || admission.timing.kind !== 'once' || Date.parse(admission.timing.at) !== scheduledAt) throw new JobsError('JOBS_STATE_INVALID');
  assertSourceAdmission(admission, identity, policy(context, identity, admission.source.generation));
  let recordedReceipt: unknown = null;
  if (occurrence && occurrence.receipt_json !== null) {
    try { recordedReceipt = JSON.parse(occurrence.receipt_json); } catch { throw new JobsError('JOBS_STATE_INVALID'); }
  }
  return { scheduleId: id, generation, scheduledAt, occurrenceId, admission,
    seal: normalizeJobSeal({ authorityJson: row.authority_json, authorityMac: row.authority_mac }),
    recordedInstanceId: occurrence?.workflow_id ?? null, recordedReceipt };
}

export function getJobSource(context: DatabaseReadQueryContext, input: unknown) {
  const r = jobRecord(input, ['identity']), identity = normalizeJobSourceIdentity(r.identity), row = source(context, identity);
  return row ? sourceRegistration(row, policy(context, identity, row.current_generation), identity) : null;
}

/** Fixed-size owner/source proof and usage primary-key reads; no history scans,
 * admissions, authority seals or source policy contracts are read or exposed. */
export function readSourceJobCapacity(context: DatabaseReadQueryContext, input: unknown): JobSourceCapacityRows {
  const r = jobRecord(input, ['identity']), identity = normalizeJobSourceIdentity(r.identity), row = source(context, identity);
  const usage = context.database.query<{ count: number }>('SELECT count FROM _jobs_usage WHERE id=?');
  const capacity = (id: string, limit: number): JobRetainedCapacity => {
    const retained = usage.get(id);
    let used: number;
    try { used = retained ? jobInteger(retained.count) : 0; } catch { throw new JobsError('JOBS_STATE_INVALID'); }
    return { used, limit, remaining: Math.max(0, limit - used) };
  };
  const working = context.database.query<{ count: number }>('SELECT count FROM _jobs_work_usage WHERE id=?');
  const live = (id: string, limit: number, required = true): JobRetainedCapacity => {
    const value = working.get(id);
    if (!value && required) throw new JobsError('JOBS_STATE_INVALID');
    let used: number;
    try { used = value ? jobInteger(value.count) : 0; } catch { throw new JobsError('JOBS_STATE_INVALID'); }
    return { used, limit, remaining: Math.max(0, limit - used) };
  };
  return { version: 2, source: { id: jobSourceId(identity), registered: row !== null },
    working: { sourceSchedules: live(jobWorkSourceKey(jobSourceId(identity)), JOB_WORK_LIMITS.schedulesPerSource, row !== null),
      fileSchedules: live('schedules', JOB_WORK_LIMITS.schedules), fileOccurrences: live('occurrences', JOB_WORK_LIMITS.occurrences) },
    retained: { sourceSchedules: { used: capacity('source:' + jobHash(identity), Number.MAX_SAFE_INTEGER).used },
      file: { schedules: capacity('schedules', JOB_LIMITS.schedules), intents: capacity('intents', JOB_LIMITS.intents),
      sourceRecoveryIntents: capacity('sourceRecoveryIntents', JOB_SOURCE_RECOVERY_INTENTS_LIMIT), occurrences: capacity('occurrences', JOB_LIMITS.occurrences),
      sources: capacity('sources', JOB_SOURCE_LIMITS.sources), sourcePolicies: capacity('source-policies', JOB_SOURCE_LIMITS.policies) } } };
}

/** Retired sources may still read and reconcile their immutable historical ownership. */
export function readSourceJobSchedule(context: DatabaseReadQueryContext, input: unknown) {
  const r = jobRecord(input, ['identity', 'id']), identity = normalizeJobSourceIdentity(r.identity);
  source(context, identity, true);
  const schedule = context.database.query<JobScheduleRow>('SELECT * FROM job_schedules WHERE id=? AND scope_id=?').get(jobText(r.id, 96), identity.scopeId);
  if (!schedule) throw new JobsError('JOBS_NOT_FOUND'); assertSourceSchedule(schedule, identity);
  const row = context.database.query<JobAdmissionRow>('SELECT * FROM _jobs_admissions WHERE id=? AND scope_id=?')
    .get(jobAdmissionId(schedule.id, schedule.generation), identity.scopeId);
  if (!row || row.schedule_id !== schedule.id || row.generation !== schedule.generation) throw new JobsError('JOBS_STATE_INVALID');
  const admission = decodeJobAdmission(row);
  if (!admission.source) throw new JobsError('JOBS_STATE_INVALID');
  assertSourceAdmission(admission, identity, policy(context, identity, admission.source.generation));
  return { schedule, admission, receipt: sourceScheduleReceipt(schedule, admission) };
}

/** The original permanent result is returned even after retirement, readmission or cancellation. */
export function readSourceJobIntent(context: DatabaseReadQueryContext, input: unknown) {
  const r = jobRecord(input, ['identity', 'requestId', 'intentDigest']), identity = normalizeJobSourceIdentity(r.identity);
  const id = sourceIntentId(identity, r.requestId);
  if (!source(context, identity)) return null;
  const row = context.database.query<JobSourceIntentRow>('SELECT * FROM _jobs_source_intents WHERE id=? AND scope_id=? AND source_id=?')
    .get(id, identity.scopeId, jobSourceId(identity));
  if (!row) return null;
  if (r.intentDigest !== undefined && row.digest !== digest(r.intentDigest)) throw new JobsError('JOBS_INTENT_CONFLICT');
  decodeSourcePolicy(policy(context, identity, row.policy_generation), identity, row.policy_generation);
  return decodeSourceIntent(row, identity);
}

/** A registry check is only an epoch fence; the broker independently proves physical native ownership. */
export function readJobSourceDispatch(context: DatabaseReadQueryContext, input: unknown): boolean {
  const r = jobRecord(input, ['scopeId', 'source']), scopeId = jobScope(r.scopeId), origin = normalizeJobSourceOrigin(r.source);
  owner(context, scopeId);
  const row = context.database.query<JobSourceRow>('SELECT * FROM _jobs_sources WHERE id=? AND scope_id=?').get(origin.id, scopeId);
  if (!row) throw new JobsError('JOBS_AUTHORITY_RETIRED');
  let identity: JobSourceIdentity;
  try { identity = normalizeJobSourceIdentity(JSON.parse(row.identity_json)); }
  catch { throw new JobsError('JOBS_STATE_INVALID'); }
  assertSourceRow(row, identity);
  const registration = sourceRegistration(row, policy(context, identity, row.current_generation), identity);
  if (registration.state !== 'active' || registration.generation !== origin.generation || registration.policyHash !== origin.policyHash) throw new JobsError('JOBS_AUTHORITY_RETIRED');
  return true;
}

function owner(context: DatabaseReadQueryContext, scopeId: string): void {
  const row = context.database.query<{ scope_id: string }>("SELECT scope_id FROM _jobs_owner WHERE id='application'").get();
  if (!row || row.scope_id !== scopeId) throw new JobsError('JOBS_STATE_INVALID');
}
function source(context: DatabaseReadQueryContext, identity: JobSourceIdentity, required = false): JobSourceRow | null {
  owner(context, identity.scopeId);
  const row = context.database.query<JobSourceRow>('SELECT * FROM _jobs_sources WHERE id=? AND scope_id=?').get(jobSourceId(identity), identity.scopeId);
  if (!row) { if (required) throw new JobsError('JOBS_NOT_FOUND'); return null; }
  assertSourceRow(row, identity); return row;
}
function policy(context: DatabaseReadQueryContext, identity: JobSourceIdentity, generation: number): JobSourcePolicyRow {
  const value = jobInteger(generation, 1), id = jobSourceId(identity);
  const row = context.database.query<JobSourcePolicyRow>('SELECT * FROM _jobs_source_policies WHERE id=? AND scope_id=? AND source_id=?')
    .get(sourcePolicyId(id, value), identity.scopeId, id);
  if (!row) throw new JobsError('JOBS_STATE_INVALID'); return row;
}
