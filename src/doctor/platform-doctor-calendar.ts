/** Configuration by default. Project-root opt-in adds bounded host evidence. */
import { calendarUsesManagedRealm } from '../calendar/config';
import type { ResolvedConfig } from '../frontend/server/types';
import type { PlatformDoctorFinding, PlatformDoctorFindingSink } from './platform-doctor-contracts';
import { withDoctorDatabase } from './platform-doctor-system-database-inspection';
import { reportCalendarPlan } from './platform-doctor-calendar-report';
type CalendarChecks = Pick<ResolvedConfig, 'calendar'> & Partial<Pick<ResolvedConfig, 'jobs' | 'workflows' | 'systemDb' | 'migrate'>>;
type Planner = typeof import('./platform-doctor-calendar-plan');

export function checkCalendar(config: CalendarChecks, findings: PlatformDoctorFindingSink, projectRoot?: string): void {
  if (!config.calendar) return;
  const docs = './docs-next/backend/calendar/index.md';
  if (config.calendar.readiness !== 'configured') findings.push({ severity: 'warning', code: 'calendar.setup.timezone_required', path: 'calendar.timezone', docs,
    message: 'Calendar scheduling timezone setup is incomplete.',
    hint: 'Choose an explicit IANA scheduling timezone. The host, browser and display timezone do not configure booking authority.' });
  findings.push({ severity: 'info', code: 'calendar.core.configured', path: 'calendar', docs,
    message: 'Calendar is declared for private Guardian and Fabric scheduling.',
    hint: 'This is configuration evidence only, not actor/storage readiness. Availability and participant policy remain owner-scoped. Managed capabilities require separate admission.' });
  const calendar = config.calendar, managed = calendarUsesManagedRealm(calendar);
  if (managed && (!config.jobs || !config.workflows)) {
    findings.push({ severity: 'error', code: 'calendar.dependencies.required', path: 'calendar', docs,
      message: 'The managed Calendar profile requires Jobs and Torrent.',
      hint: 'Configure Jobs and leave workflows enabled. Do not replace native definitions with application registrations.' });
    return;
  }
  // Keep the fixed realm and native queries cold when Calendar is disabled
  // or the caller requests pure configuration with no custom Job catalog.
  const planner = (): Planner => require('./platform-doctor-calendar-plan');
  if (managed && config.jobs) {
    if (config.jobs.catalog.list().length && planner().calendarJobCatalogCollision(config.jobs)) findings.push({ severity: 'error', code: 'calendar.catalog.collision',
      path: 'jobs.definitions', docs, message: 'An application Job collides with a reserved Calendar definition.',
      hint: 'Remove that application definition. The platform supplies Calendar definitions and their registered workflows.' });
    findings.push({ severity: 'info', code: 'calendar.managed.configured', path: 'calendar', docs,
      message: 'Managed Calendar is selected; reminder mode: ' + (calendar.reminders ? calendar.reminders.mode : 'off') + '.',
      hint: 'Automatic intake, execution authority and channel delivery are not tested. Doctor never invokes registration callbacks or starts providers.' });
  }
  if (!projectRoot) return;
  const errors: PlatformDoctorFinding[] = [];
  let plan: ReturnType<Planner['inspectCalendarPlan']> | undefined;
  if (config.systemDb) withDoctorDatabase(config.systemDb, projectRoot, 'systemDb', errors, system => {
    plan = planner().inspectCalendarPlan(system, calendar, config.jobs || false);
  }, true);
  if (!plan || errors.length) {
    findings.push({ severity: 'warning', code: 'calendar.evidence.unknown', path: 'systemDb', docs,
      message: 'Calendar ownership, adoption and retirement evidence is unavailable.',
      hint: 'Stop the deployment and inspect the existing checkpointed SYSTEM and private files. Missing or live evidence does not prove a new installation or safe disable.' });
    return;
  }
  reportCalendarPlan(plan, config.migrate !== false, findings);
}
