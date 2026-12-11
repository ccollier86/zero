/** Pure internal admission only: no files, actor factories, routes, timers or providers are opened. */
import { isAbsolute, relative, resolve } from 'node:path';
import { createAuthorizationKernel, type AccessRequirement, type AuthorizationKernel } from '../auth/authorization-kernel';
import type { NormalizedAuthBehaviorConfig } from '../auth/types';
import { CalendarError } from './error';
import { resolveCalendarReminders, type CalendarRemindersConfig } from './reminder-config';
import { resolveCalendarSelfBooking, type CalendarSelfBookingConfig, type ResolvedCalendarSelfBookingConfig } from './self-booking-config';
import { normalizeCalendarSeriesHorizonPlanningPolicy, type CalendarSeriesHorizonPlanningPolicy } from './series-horizon-enrollment';
import { normalizeCalendarTimeZone } from './time';
import { calendarHash, calendarInteger, calendarRecord, calendarText, calendarValue } from './validation';

export interface CalendarOverridesConfig {
  readonly kind: 'appointment-overlap-v1';
  /** Explicit independent requirement. Object grants are additionally mandatory. */
  readonly use: AccessRequirement;
  /** Independent administration plus normal resource management; no owner shortcut. */
  readonly manageGrants: AccessRequirement;
}
export interface ResolvedCalendarOverridesConfig extends CalendarOverridesConfig { readonly policyHash: string }

export interface CalendarConfig {
  readonly rootDirectory?: string;
  /** Explicit scheduling zone; omission/null requires setup. Never inferred from the host or viewer. */
  readonly timezone?: string | null;
  /** false disables own-creation; it is a deny sentinel, not Guardian's public-access scalar. */
  readonly createOwn?: AccessRequirement;
  /** Delegated management may require a configured permission, role or trusted property instead of admin. */
  readonly manage?: AccessRequirement;
  readonly maxRangeDays?: number;
  readonly maxPageSize?: number;
  readonly maxResources?: number;
  readonly maxParticipants?: number;
  /** Native canonical participants are closed unless an offline-provable subject policy is explicit. */
  readonly participants?: false | { readonly userEligibility: AccessRequirement };
  readonly overrides?: false | CalendarOverridesConfig;
  readonly maxActiveDatabases?: number;
  readonly maxDatabaseFiles?: number;
  readonly recurrence?: boolean | Partial<CalendarSeriesHorizonPlanningPolicy>;
  readonly reminders?: false | CalendarRemindersConfig;
  readonly selfBooking?: false | CalendarSelfBookingConfig;
  /** Installation-only opt-in to upgrade retained, established core 019 owners
   * before publishing a managed Calendar. Also requires explicit migrate:true. */
  readonly prepareExisting?: boolean;
  /** Opt-in visit progress, independent of the appointment's final outcome. */
  readonly clinical?: boolean;
}

export interface ResolvedCalendarConfig {
  readonly rootDirectory: string;
  readonly timezone: string | null;
  /** Configuration admission is not storage, actor, domain or provider readiness. */
  readonly readiness: 'setup-required' | 'configured';
  /** false is a calendar deny sentinel: never pass it to Guardian as a public-access declaration. */
  readonly createOwn: AccessRequirement;
  readonly manage: AccessRequirement;
  readonly maxRangeDays: number;
  readonly maxPageSize: number;
  readonly maxResources: number;
  readonly maxParticipants: number;
  readonly participants: false | { readonly userEligibility: AccessRequirement };
  readonly overrides: false | ResolvedCalendarOverridesConfig;
  readonly maxActiveDatabases: number;
  readonly maxDatabaseFiles: number;
  readonly recurrence: false | CalendarSeriesHorizonPlanningPolicy;
  readonly reminders: false | CalendarRemindersConfig;
  readonly selfBooking: false | ResolvedCalendarSelfBookingConfig;
  readonly prepareExisting?: true;
  readonly clinical?: true;
}

const CONFIG_FIELDS = [
  'rootDirectory', 'timezone', 'createOwn', 'manage', 'maxRangeDays', 'maxPageSize',
  'maxResources', 'maxParticipants', 'participants', 'maxActiveDatabases', 'maxDatabaseFiles',
  'recurrence', 'reminders', 'selfBooking', 'overrides', 'clinical', 'prepareExisting',
] as const;
const ACCESS_FIELDS = [
  'user', 'credentials', 'platformRole', 'tenant', 'scopeRole', 'permission',
  'allPermissions', 'anyPermissions', 'properties',
] as const;
const SESSION_ACCESS = Object.freeze({ user: 'required' as const, credentials: Object.freeze(['session'] as const) });

/** Explicit auth:false cannot produce an unauthenticated calendar; disabled declarations are entirely inert. */
export function resolveCalendarConfig(
  input: CalendarConfig | boolean | undefined,
  projectRoot: string,
  auth: NormalizedAuthBehaviorConfig | null,
): ResolvedCalendarConfig | false {
  if (input === undefined || input === false) return false;
  try {
    if (!auth) throw new CalendarError('CALENDAR_CONFIG_INVALID');
    const record = input === true ? {} : calendarRecord(input, CONFIG_FIELDS);
    if (record.clinical !== undefined && typeof record.clinical !== 'boolean') throw new CalendarError('CALENDAR_CONFIG_INVALID');
    if (record.prepareExisting !== undefined && typeof record.prepareExisting !== 'boolean') throw new CalendarError('CALENDAR_CONFIG_INVALID');
    const root = calendarText(projectRoot, 4096);
    if (!isAbsolute(root) || root.trim() !== root) throw new CalendarError('CALENDAR_CONFIG_INVALID');
    const directory = calendarText(record.rootDirectory === undefined ? 'data/zero.calendar' : record.rootDirectory, 4096);
    if (directory.trim() !== directory) throw new CalendarError('CALENDAR_CONFIG_INVALID');
    const rootDirectory = resolve(root, directory);
    // A private feature root cannot swallow the project or one of its ancestors.
    const projectWithinRoot = relative(rootDirectory, resolve(root));
    if (!projectWithinRoot || projectWithinRoot !== '..' && !projectWithinRoot.startsWith('../') && !isAbsolute(projectWithinRoot)) {
      throw new CalendarError('CALENDAR_CONFIG_INVALID');
    }
    const kernel = createAuthorizationKernel(auth);
    const createOwn = admitAccess(record.createOwn === undefined ? 'user' : record.createOwn, kernel, false);
    const manage = admitAccess(record.manage === undefined ? (auth.tenancy.mode === 'multi' ? { permission: 'tenant.members:manage' } : 'admin') : record.manage, kernel, true);
    const timezone = record.timezone === undefined || record.timezone === null ? null : normalizeCalendarTimeZone(record.timezone);
    const maxActiveDatabases = calendarInteger(record.maxActiveDatabases === undefined ? 4 : record.maxActiveDatabases, 1, 64);
    const participants = admitParticipants(record.participants, kernel);
    const maxResources = calendarInteger(record.maxResources === undefined ? 16 : record.maxResources, 1, 16);
    const config: ResolvedCalendarConfig = {
      rootDirectory, timezone, readiness: timezone === null ? 'setup-required' : 'configured', createOwn, manage,
      maxRangeDays: calendarInteger(record.maxRangeDays === undefined ? 31 : record.maxRangeDays, 1, 31),
      maxPageSize: calendarInteger(record.maxPageSize === undefined ? 100 : record.maxPageSize, 1, 100),
      maxResources,
      maxParticipants: calendarInteger(record.maxParticipants === undefined ? 100 : record.maxParticipants, 1, 100),
      participants,
      overrides: admitOverrides(record.overrides, kernel),
      maxActiveDatabases, maxDatabaseFiles: calendarInteger(record.maxDatabaseFiles === undefined ? 1000 : record.maxDatabaseFiles, maxActiveDatabases, 10_000),
      recurrence: record.recurrence === undefined || record.recurrence === false ? false
        : normalizeCalendarSeriesHorizonPlanningPolicy({ ...defaultCalendarHorizonPolicy,
          ...(record.recurrence === true ? {} : calendarRecord(record.recurrence, ['leadMs', 'windowDays', 'ttlMs', 'retryMs'])) }),
      reminders: resolveCalendarReminders(record.reminders),
      selfBooking: resolveCalendarSelfBooking(record.selfBooking, { maxResources, participants, tenancy: auth.tenancy.mode }),
      ...(record.clinical ? { clinical: true } : {}),
      ...(record.prepareExisting ? { prepareExisting: true } : {}),
    };
    if (config.prepareExisting && !calendarUsesManagedRealm(config)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
    if (config.reminders && config.reminders.rules.some(rule => rule.channel === 'email')
      && (!auth.userProfile.enabled || !auth.userProfile.contacts.enabled)) throw new CalendarError('CALENDAR_NOT_READY');
    if (calendarUsesManagedRealm(config) && !timezone || config.reminders && config.reminders.mode === 'active' && !participants) {
      throw new CalendarError('CALENDAR_NOT_READY');
    }
    return Object.freeze(config);
  } catch (error) {
    if (error instanceof CalendarError && error.code === 'CALENDAR_NOT_READY') throw error;
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
}

function admitOverrides(input: unknown, kernel: AuthorizationKernel): ResolvedCalendarConfig['overrides'] {
  if (input === undefined || input === false) return false;
  const row = calendarRecord(input, ['kind', 'use', 'manageGrants']);
  if (row.kind !== 'appointment-overlap-v1' || !Object.hasOwn(row, 'use') || !Object.hasOwn(row, 'manageGrants')) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  // Calendar false is a deny sentinel, never Guardian's public declaration.
  const use = row.use === false ? false : admitAccess(row.use, kernel, false);
  const manageGrants = row.manageGrants === false ? false : admitAccess(row.manageGrants, kernel, true);
  return Object.freeze({ kind: 'appointment-overlap-v1', use, manageGrants,
    policyHash: calendarHash(['calendar.overrides.config.v1', 'appointment-overlap-v1', use, manageGrants]) });
}

function admitParticipants(input: unknown, kernel: AuthorizationKernel): ResolvedCalendarConfig['participants'] {
  if (input === undefined || input === false) return false;
  const record = calendarRecord(input, ['userEligibility']);
  // Guardian's true scalar authenticates a request. Offline eligibility needs
  // a deliberate account rule; no credential/session/MFA assertion can be proved.
  if (record.userEligibility === undefined || record.userEligibility === true || record.userEligibility === false) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  const requirement = calendarValue(record.userEligibility) as AccessRequirement;
  if (requirement && typeof requirement === 'object') {
    const rule = calendarRecord(requirement, ACCESS_FIELDS);
    if (rule.credentials !== undefined) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  if (kernel.compile(requirement).user !== 'required') throw new CalendarError('CALENDAR_CONFIG_INVALID');
  return Object.freeze({ userEligibility: deepFreeze(requirement) });
}

function admitAccess(input: unknown, kernel: AuthorizationKernel, management: boolean): AccessRequirement {
  if (!management && input === false) return false;
  const requirement = calendarValue(input) as AccessRequirement;
  if (requirement && typeof requirement === 'object') {
    const record = calendarRecord(requirement, ACCESS_FIELDS);
    // Native/API-key calendar admission is deferred, even when a declaration also permits sessions.
    if (record.credentials !== undefined && (!Array.isArray(record.credentials)
      || record.credentials.length !== 1 || record.credentials[0] !== 'session')) {
      throw new CalendarError('CALENDAR_CONFIG_INVALID');
    }
  }
  const own = kernel.compile(requirement);
  if (own.user !== 'required' || management && !own.platformRoleGroups.length && !own.scopeRoleGroups.length
    && !own.allPermissions.length && !own.anyPermissionGroups.length && !own.propertyGroups.length) {
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
  // Validate the fixed guard too. Future request services still require fresh scope/object authorization.
  kernel.compile(requirement, SESSION_ACCESS);
  return deepFreeze(requirement);
}

export const defaultCalendarHorizonPolicy = Object.freeze({ leadMs: 7 * 86400000, windowDays: 28, ttlMs: 3600000, retryMs: 30000 });
export function calendarUsesManagedRealm(config: ResolvedCalendarConfig | false): boolean {
  return !!config && !!(config.recurrence || config.reminders || config.selfBooking || config.clinical);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
