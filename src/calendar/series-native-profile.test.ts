/** Pure launch-profile metadata only. No factory launch, files or processes. */
import { expect, test } from 'bun:test';
import { calendarSeriesNativeProfile, isCalendarSeriesHorizonProfile } from './series-native-profile';

test('native Calendar profiles bind distinct exact actor flags and source entries; legacy default remains21', () => {
  const original = calendarSeriesNativeProfile(), selected = calendarSeriesNativeProfile('selected-children-v1');
  const edited = calendarSeriesNativeProfile('single-child-edits-v1');
  const adopted = calendarSeriesNativeProfile('adopted-child-edits-v1');
  const forward = calendarSeriesNativeProfile('forward-child-append-v1');
  const horizon = calendarSeriesNativeProfile('horizon-enrollment-v1'), cutoff = calendarSeriesNativeProfile('horizon-cutoff-v1');
  const recovery = calendarSeriesNativeProfile('horizon-recovery-v1');
  expect(original).toEqual({ id: 'materialization-v1', realmVersion: '21', actorEntrypoint: 'series-actor-entry.ts', actorFlag: '--zero-calendar-series-actor', projectionRowLimit: 256 });
  expect(selected).toEqual({ id: 'selected-children-v1', realmVersion: '22', actorEntrypoint: 'series-children-actor-entry.ts', actorFlag: '--zero-calendar-series-children-actor', projectionRowLimit: 153 });
  expect(edited).toEqual({ id: 'single-child-edits-v1', realmVersion: '23', actorEntrypoint: 'series-child-edit-actor-entry.ts', actorFlag: '--zero-calendar-series-child-edit-actor', projectionRowLimit: 153 });
  expect(adopted).toEqual({ id: 'adopted-child-edits-v1', realmVersion: '24', actorEntrypoint: 'series-adopted-edit-actor-entry.ts', actorFlag: '--zero-calendar-series-adopted-edit-actor', projectionRowLimit: 153 });
  expect(forward).toEqual({ id: 'forward-child-append-v1', realmVersion: '25', actorEntrypoint: 'series-forward-append-actor-entry.ts', actorFlag: '--zero-calendar-series-forward-append-actor', projectionRowLimit: 153 });
  expect(horizon).toEqual({ id: 'horizon-enrollment-v1', realmVersion: '26', actorEntrypoint: 'series-horizon-enrollment-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-enrollment-actor', projectionRowLimit: 153 });
  expect(cutoff).toEqual({ id: 'horizon-cutoff-v1', realmVersion: '27', actorEntrypoint: 'series-horizon-cutoff-actor-entry.ts', actorFlag: '--zero-calendar-series-horizon-cutoff-actor', projectionRowLimit: 153 });
  expect(isCalendarSeriesHorizonProfile(horizon.id)).toBe(true);
  expect(isCalendarSeriesHorizonProfile(cutoff.id)).toBe(true);
  expect(recovery).toEqual({ id: 'horizon-recovery-v1', realmVersion: '28', actorEntrypoint: 'series-horizon-recovery-actor-entry.ts',
    actorFlag: '--zero-calendar-series-horizon-recovery-actor', projectionRowLimit: 153 });
  expect(isCalendarSeriesHorizonProfile(recovery.id)).toBe(true);
  expect(isCalendarSeriesHorizonProfile(forward.id)).toBe(false);
  expect(Object.isFrozen(forward)).toBe(true);
  expect(Object.isFrozen(original)).toBe(true); expect(Object.isFrozen(selected)).toBe(true); expect(Object.isFrozen(edited)).toBe(true);
  expect(calendarSeriesNativeProfile('materialization-v1')).toBe(original);
  for (const value of ['constructor', '__proto__', 'toString', '../app/server.ts', '22', null, {}, new String('materialization-v1')]) {
    expect(() => calendarSeriesNativeProfile(value as never)).toThrow();
  }
});
