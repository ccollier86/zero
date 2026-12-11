/** Staff drafts preserve the distinction between authored wall minutes and UTC instants. */
import type { CalendarAvailabilityPolicyInput, CalendarAvailabilityWindow, CalendarResourceLocationPolicyInput } from '../../../calendar/contracts';
import { normalizeCalendarAvailabilityPolicy } from '../../../calendar/working-hours-model';

export function calendarUtcField(input: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(input)) return '';
  const value = new Date(input + 'Z');
  if (!Number.isFinite(value.valueOf())) return '';
  const canonical = value.toISOString();
  return canonical.startsWith(input) ? canonical : '';
}

export function calendarWindowsValid(windows: readonly CalendarAvailabilityWindow[]): boolean {
  return windows.every(({ startAt, endAt }) => Number.isFinite(Date.parse(startAt)) && Date.parse(endAt) > Date.parse(startAt));
}

export function calendarHoursError(draft: CalendarAvailabilityPolicyInput): string | null {
  try { normalizeCalendarAvailabilityPolicy(draft); return null; }
  catch {
    return draft.kind === 'weekly-local-v1'
      ? 'Use ordered times, a coverage span of 1–366 days and unique override dates inside it.'
      : 'Check each UTC interval. The end must be after the start.';
  }
}

export function calendarPolicyLocations(draft: CalendarResourceLocationPolicyInput): readonly string[] {
  return draft.kind === 'static-v1' ? draft.locationIds : draft.assignments.map(item => item.locationId);
}

/** Never convert an effective assignment to unrestricted coverage merely by selecting another site. */
export function calendarSelectSite(draft: CalendarResourceLocationPolicyInput, id: string, checked: boolean): CalendarResourceLocationPolicyInput {
  if (calendarPolicyLocations(draft).includes(id) === checked) return draft;
  if (draft.kind === 'static-v1') return { kind: draft.kind, locationIds: checked ? [...draft.locationIds, id] : draft.locationIds.filter(item => item !== id) };
  return { kind: draft.kind, assignments: checked ? [...draft.assignments, { locationId: id, windows: [] }] : draft.assignments.filter(item => item.locationId !== id) };
}

export function calendarClock(minute: number): string {
  return minute < 0 ? '' : [Math.floor(minute / 60), minute % 60].map(value => String(value).padStart(2, '0')).join(':');
}
