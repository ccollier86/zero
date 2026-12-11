/** Closed native package profiles, not authored config, arbitrary realm
 * overrides or application-process fallbacks. These do not enable a public API. */
import { CalendarError } from './error';
import { CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT, CALENDAR_SERIES_LEGACY_PROJECTION_ROW_LIMIT } from './series-projection-budgets';

type CalendarSeriesHorizonRecoveryProfile = 'horizon-recovery-v1' | 'horizon-settlement-v1' | 'horizon-redrive-v1' | 'managed-v1';
type CalendarSeriesHorizonCutoffProfile = 'horizon-cutoff-v1' | CalendarSeriesHorizonRecoveryProfile;
export type CalendarSeriesHorizonProfile = 'horizon-enrollment-v1' | CalendarSeriesHorizonCutoffProfile;
export type CalendarSeriesNativeProfile = 'materialization-v1' | 'selected-children-v1' | 'single-child-edits-v1' | 'adopted-child-edits-v1' | 'forward-child-append-v1' | CalendarSeriesHorizonProfile;
const PROFILES = Object.freeze({
  'managed-v1': Object.freeze({ id: 'managed-v1', realmVersion: '33', actorEntrypoint: 'managed-actor-entry.ts', actorFlag: '--zero-calendar-managed-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'materialization-v1': Object.freeze({ id: 'materialization-v1', realmVersion: '21', actorEntrypoint: 'series-actor-entry.ts', actorFlag: '--zero-calendar-series-actor', projectionRowLimit: CALENDAR_SERIES_LEGACY_PROJECTION_ROW_LIMIT }),
  'selected-children-v1': Object.freeze({ id: 'selected-children-v1', realmVersion: '22', actorEntrypoint: 'series-children-actor-entry.ts', actorFlag: '--zero-calendar-series-children-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'single-child-edits-v1': Object.freeze({ id: 'single-child-edits-v1', realmVersion: '23', actorEntrypoint: 'series-child-edit-actor-entry.ts', actorFlag: '--zero-calendar-series-child-edit-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'adopted-child-edits-v1': Object.freeze({ id: 'adopted-child-edits-v1', realmVersion: '24', actorEntrypoint: 'series-adopted-edit-actor-entry.ts', actorFlag: '--zero-calendar-series-adopted-edit-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'forward-child-append-v1': Object.freeze({ id: 'forward-child-append-v1', realmVersion: '25', actorEntrypoint: 'series-forward-append-actor-entry.ts', actorFlag: '--zero-calendar-series-forward-append-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'horizon-enrollment-v1': Object.freeze({ id: 'horizon-enrollment-v1', realmVersion: '26', actorEntrypoint: 'series-horizon-enrollment-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-enrollment-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'horizon-cutoff-v1': Object.freeze({ id: 'horizon-cutoff-v1', realmVersion: '27', actorEntrypoint: 'series-horizon-cutoff-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-cutoff-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'horizon-recovery-v1': Object.freeze({ id: 'horizon-recovery-v1', realmVersion: '28', actorEntrypoint: 'series-horizon-recovery-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-recovery-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'horizon-settlement-v1': Object.freeze({ id: 'horizon-settlement-v1', realmVersion: '29', actorEntrypoint: 'series-horizon-settlement-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-settlement-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
  'horizon-redrive-v1': Object.freeze({ id: 'horizon-redrive-v1', realmVersion: '30', actorEntrypoint: 'series-horizon-redrive-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-redrive-actor', projectionRowLimit: CALENDAR_SERIES_SELECTED_PROJECTION_ROW_LIMIT }),
});

export function calendarSeriesNativeProfile(profile: CalendarSeriesNativeProfile = 'materialization-v1') {
  if (typeof profile !== 'string' || !Object.hasOwn(PROFILES, profile)) throw new CalendarError('CALENDAR_CONFIG_INVALID');
  return PROFILES[profile];
}

export function isCalendarSeriesHorizonProfile(profile: unknown): profile is CalendarSeriesHorizonProfile {
  return profile === 'horizon-enrollment-v1' || isCalendarSeriesHorizonCutoffProfile(profile);
}

export function isCalendarSeriesHorizonCutoffProfile(profile: unknown): profile is CalendarSeriesHorizonCutoffProfile {
  return profile === 'horizon-cutoff-v1' || isCalendarSeriesHorizonRecoveryProfile(profile);
}

export function isCalendarSeriesHorizonRecoveryProfile(profile: unknown): profile is CalendarSeriesHorizonRecoveryProfile {
  return profile === 'horizon-recovery-v1' || isCalendarSeriesHorizonSettlementProfile(profile);
}

export function isCalendarSeriesHorizonSettlementProfile(profile: unknown): profile is 'horizon-settlement-v1' | 'horizon-redrive-v1' | 'managed-v1' {
  return profile === 'managed-v1' || profile === 'horizon-settlement-v1' || profile === 'horizon-redrive-v1';
}
