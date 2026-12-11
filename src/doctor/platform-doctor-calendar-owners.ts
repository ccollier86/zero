/** Native existing-only owner inspection. No coordinator, bind, policy
 * registration, receipt consumption or constructor-backed migration ledger. */
import type { Database } from 'bun:sqlite';
import { readDatabaseBindingIdentity } from '../databases/database-binding-identity';
import { canonicalDatabaseRootIdentity, createDatabaseRef, resolveDatabaseFile } from '../databases/database-file';
import { sameDatabaseFileIdentity } from '../databases/database-file-identity';
import { assertDatabaseOpenAdmission, type DatabaseExistingFilePin } from '../databases/database-open-admission';
import { assertDatabaseRealmMigrationSource } from '../databases/database-realm-migration-tables';
import { createDatabaseReadQuerySession, type DatabaseReadQueryContext } from '../databases/database-read-query-capability';
import type { DatabaseRealm } from '../databases/database-realm';
import { managedCalendarRealm } from '../calendar/managed-realm';
import { calendarRealm } from '../calendar/realm';
import { assertCalendarOwnerRecord } from '../calendar/runtime';
import type { CalendarOwnerRecord } from '../calendar/owner-schema';
import { readCalendarIntegrationInspection } from '../calendar/integration-inspection';
import { listCalendarIntegrationPolicies } from '../calendar/integration-queries';
import { calendarHash } from '../calendar/validation';
import { jobsRealm } from '../jobs/realm';
import { getJobSource, readSourceJobCapacity } from '../jobs/realm-source-queries';
import { jobHash, jobScope } from '../jobs/validation';
import { inspectOfflineDoctorDatabase } from './platform-doctor-offline-database';

export const CALENDAR_DOCTOR_OWNER_LIMIT = 16;

/** Both catalogs use these exact fields. Never fetch appointment, contact,
 * dispatch payload, delivery content, key or principal records. */
export function readDoctorOwners(system: Database, table: '_calendar_owners' | '_jobs_owners') {
  return system.query<CalendarOwnerRecord, [number]>(
    'SELECT id,scope_id,owner_id,root_hash,realm_fingerprint,established FROM ' + table + ' ORDER BY id LIMIT ?'
  ).all(CALENDAR_DOCTOR_OWNER_LIMIT + 1);
}

interface Adoption { status: 'prepared' | 'applied'; pin: DatabaseExistingFilePin }
function inspect<T>(root: string, record: CalendarOwnerRecord, realm: DatabaseRealm, table: '_calendar_owner' | '_jobs_owner',
  read: (context: DatabaseReadQueryContext) => T, adoption?: Adoption | null) {
  if (record.established !== 1 || record.realm_fingerprint !== realm.fingerprint) throw new Error('Unproved owner');
  const ref = createDatabaseRef(record.id);
  return inspectOfflineDoctorDatabase(resolveDatabaseFile(root, record.id).path, (database, fileIdentity) => {
    const { instanceId } = readDatabaseBindingIdentity(database, ref, realm.name);
    if (adoption && (adoption.pin.instanceId !== instanceId || !sameDatabaseFileIdentity(fileIdentity, adoption.pin.fileIdentity)))
      throw new Error('Substituted adoption source');
    const row = { table, id: 'application', equals: { owner_id: record.owner_id, scope_id: record.scope_id } };
    if (adoption?.status === 'prepared') {
      const target = managedCalendarRealm;
      assertDatabaseOpenAdmission({ database, realm: target, databaseRef: ref, instanceId, admission: { schema: 'prepare', row } });
      const stage = assertDatabaseRealmMigrationSource(database, target.migrationTableStages!, target.migrations);
      if (stage < calendarRealm.migrations.length || stage > target.migrations.length) throw new Error('Unknown adoption stage');
      if (stage === target.migrations.length) {
        assertDatabaseOpenAdmission({ database, realm: target, databaseRef: ref, instanceId, admission: { schema: 'current', row } });
      }
    } else {
      assertDatabaseOpenAdmission({ database, realm, databaseRef: ref, instanceId, admission: { schema: 'current', row } });
    }
    const session = createDatabaseReadQuerySession(database);
    try { return read(session.context); }
    finally { session.close(); }
  });
}

/** Verify the exact advertised realm. A current SYSTEM row on an old file is
 * an integrity refusal; a genuine old core can be explicitly prepared. */
export function inspectDoctorCalendarOwner(directory: string, record: CalendarOwnerRecord, managed: boolean, adoption?: Adoption | null) {
  const root = canonicalDatabaseRootIdentity(directory);
  const target = managed ? managedCalendarRealm : calendarRealm;
  assertCalendarOwnerRecord(record, calendarHash(root), target.fingerprint, true);
  const actual = record.realm_fingerprint === managedCalendarRealm.fingerprint ? managedCalendarRealm : calendarRealm;
  return inspect(root, record, actual, '_calendar_owner', context => {
    const input = { scopeId: record.scope_id, expectedOwnerId: record.owner_id };
    const view = readCalendarIntegrationInspection(context, input);
    const policies = listCalendarIntegrationPolicies(context, input);
    if (view.rules.length !== policies.length) throw new Error('Inconsistent rule catalog');
    for (const policy of policies) {
      const identity = policy.policy.source.identity;
      if (identity.ownerId !== record.owner_id || identity.scopeId !== record.scope_id ||
        identity.databaseId !== record.id || identity.rootHash !== record.root_hash ||
        !view.rules.some(rule => rule.id === policy.id && rule.ruleId === policy.ruleId && rule.epoch === policy.epoch &&
          rule.state === policy.state && rule.policyDigest === calendarHash(policy.policy))) throw new Error('Unproved rule');
    }
    return { view, policies, actual: actual === target ? 'current' as const : managed ? 'prepare' as const : 'downgrade' as const };
  }, adoption);
}

export function inspectDoctorJobsOwner(directory: string, record: CalendarOwnerRecord,
  policies: ReturnType<typeof inspectDoctorCalendarOwner>['policies']) {
  const root = canonicalDatabaseRootIdentity(directory);
  if (record.id !== 'jobs:' + jobHash(jobScope(record.scope_id)) || record.root_hash !== jobHash(root)
    || !/^job_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(record.owner_id)) {
    throw new Error('Unproved Jobs owner');
  }
  return inspect(root, record, jobsRealm, '_jobs_owner', context => policies.map(rule => {
    const input = { identity: rule.policy.source.identity };
    const registration = getJobSource(context, input), capacity = readSourceJobCapacity(context, input);
    const prior = rule.registration;
    const matched = registration && prior && registration.id === prior.id && registration.generation === prior.generation &&
      registration.policyHash === prior.policyHash && registration.state === (rule.state === 'retired' ? 'retired' : 'active');
    return { matched: !!matched, working: capacity.working.sourceSchedules.used > 0,
      pressure: [...Object.values(capacity.working), ...Object.values(capacity.retained.file)].some(item => !item.remaining) };
  }));
}
