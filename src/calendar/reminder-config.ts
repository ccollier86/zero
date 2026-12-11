/** Closed, declarative server configuration. No callbacks or arbitrary workflow names. */
import { CalendarError } from './error';
import { calendarInteger, calendarKey, calendarRecord, calendarValue } from './validation';

export interface CalendarReminderRule {
  readonly id: string;
  readonly version: string;
  readonly channel: 'notification' | 'email';
  /** Relative to the appointment start. Never recomputed relative to a retry. */
  readonly dueOffsetMs: number;
  readonly maxLatenessMs: number;
}
export type CalendarRemindersConfig =
  | { readonly mode: 'active'; readonly rules: readonly CalendarReminderRule[] }
  | { readonly mode: 'evidence-only'; readonly rules: readonly [] };

export function resolveCalendarReminders(input: unknown): false | CalendarRemindersConfig {
  if (input === undefined || input === false) return false;
  if (input === true) throw new CalendarError('CALENDAR_NOT_READY');
  try {
    const value = calendarRecord(calendarValue(input));
    if (Object.keys(value).every(key => key === 'enabled')) throw new CalendarError('CALENDAR_NOT_READY');
    const { mode, rules } = calendarRecord(value, ['mode', 'rules']);
    if (!Array.isArray(rules) || rules.length > 8) throw new CalendarError('CALENDAR_CONFIG_INVALID');
    if (mode === 'evidence-only' && !rules.length) return Object.freeze({ mode, rules: Object.freeze([] as const) });
    if (mode !== 'active' || !rules.length) throw new CalendarError('CALENDAR_CONFIG_INVALID');
    const ids = new Set<string>();
    const admitted = rules.map((item): CalendarReminderRule => {
      const r = calendarRecord(item, ['id', 'version', 'channel', 'dueOffsetMs', 'maxLatenessMs']);
      const id = calendarKey(r.id, 64);
      if (ids.has(id) || r.channel !== 'notification' && r.channel !== 'email') throw new CalendarError('CALENDAR_CONFIG_INVALID');
      ids.add(id);
      return Object.freeze({ id, channel: r.channel, version: calendarKey(r.version, 64),
        dueOffsetMs: calendarInteger(r.dueOffsetMs, -31 * 86_400_000, 0),
        maxLatenessMs: calendarInteger(r.maxLatenessMs, 0, 31 * 86_400_000) });
    });
    return Object.freeze({ mode, rules: Object.freeze(admitted) });
  } catch (error) {
    if (error instanceof CalendarError && error.code === 'CALENDAR_NOT_READY') throw error;
    throw new CalendarError('CALENDAR_CONFIG_INVALID');
  }
}
