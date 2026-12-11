import { calendarBookingTables } from './self-booking-realm';
import { CALENDAR_REMINDER_ADDITIONS } from './reminder-migration';

export { CALENDAR_REMINDER_MIGRATION } from './reminder-migration';
export { calendarReminderCommands, calendarReminderQueries } from './reminder-store';

export function calendarReminderTables() {
  return Object.freeze({ ...calendarBookingTables(), ...CALENDAR_REMINDER_ADDITIONS });
}
