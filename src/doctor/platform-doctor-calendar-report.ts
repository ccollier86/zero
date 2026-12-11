/** Static remediation and aggregate observations only. */
import type { inspectCalendarPlan } from './platform-doctor-calendar-plan';
import type { PlatformDoctorFindingSink, PlatformDoctorSeverity } from './platform-doctor-contracts';

export function reportCalendarPlan(plan: ReturnType<typeof inspectCalendarPlan>, migrate: boolean, findings: PlatformDoctorFindingSink) {
  const add = (severity: PlatformDoctorSeverity, code: string, message: string, hint: string) =>
    findings.push({ severity, code: 'calendar.' + code, path: 'calendar', docs: './docs-next/cli/doctor/calendar.md', message, hint });
  const installation = migrate ? 'warning' : 'error';
  if (plan.invalidJournal) {
    add('error', 'adoption.invalid', 'Calendar adoption evidence is incompatible.',
      'Keep the installation stopped. Reconcile the original SYSTEM journal, owner identities and files before any setup action.');
    return;
  }
  if (plan.catalog !== 'ready' || plan.managed && (plan.wake !== 'ready' || plan.jobsCatalog !== 'ready')) {
    const invalid = plan.catalog === 'invalid' || plan.managed && (plan.wake === 'invalid' || plan.jobsCatalog === 'invalid');
    add(invalid ? 'error' : installation, 'catalog.' + (invalid ? 'invalid' : 'missing'),
      'SYSTEM catalogs: Calendar ' + plan.catalog + (plan.managed ? ', wake ' + plan.wake + ', Jobs ' + plan.jobsCatalog : '') + '.',
      invalid ? 'Stop activation and reconcile retained ownership metadata. Do not replace catalogs.' :
        'Use the installation-authorized setup path. Missing metadata does not prove an empty installation.');
  }
  if (plan.truncated) add('warning', 'owners.partial', 'Only the first 16 owners of each catalog were examined.',
    'Inspect all remaining scopes under host authority before any rollout or retirement.');
  if (plan.pressure) add('warning', 'capacity.review', 'A file or retained/live work budget reached its configured limit.',
    'Review Calendar and Jobs capacity before admitting new owners or work. Preserve historical evidence.');
  if (plan.prepare) add(plan.preparing ? installation : 'error', 'owners.preparation_required', plan.prepare + ' verified core owner(s) require managed preparation.',
    'For controlled installation only, set calendar.prepareExisting: true and migrate: true. Do not rotate identity or rewrite SYSTEM rows.');
  if (plan.interrupted) add('error', 'adoption.interrupted', plan.interrupted + ' pinned owner adoption(s) await completion.',
    'Resume the managed profile using calendar.prepareExisting: true and migrate: true with the same files and authority. Do not downgrade.');
  if (plan.applied) add('info', 'adoption.applied', plan.applied + ' completed adoption(s) match the physical instance and file.',
    'Preserve original SYSTEM and private file evidence. Remove the one-time preparation flag after setup.');
  if (plan.downgrade) add('error', 'owners.downgrade', plan.downgrade + ' managed owner(s) cannot be opened by the configured core realm.',
    'Restore the managed profile and retain evidence-only ownership while reconciling outstanding work.');
  if (plan.unproved || plan.unfinished || plan.jobsUnproved) add('error', 'owners.unproved',
    'Unverified Calendar owners: ' + plan.unproved + '; incomplete: ' + plan.unfinished + '; unverified Jobs owners: ' + plan.jobsUnproved + '.',
    'Check the stopped, checkpointed files, owner binding, roots and exact ledger against SYSTEM. Never repair a mismatch by rebinding.');
  if (plan.current) add('info', 'owners.observed', plan.current + ' owner(s) match the configured Calendar realm and SYSTEM identity.',
    'Point-in-time physical schema evidence only. It does not prove actor availability or authorize migration.');
  else if (plan.catalog === 'ready' && !(plan.interrupted || plan.prepare || plan.downgrade || plan.unproved || plan.unfinished))
    add('warning', 'owners.none_observed', 'No established Calendar owner was observed.',
      'Provision only via authorized setup; there is no physical capture or delivery evidence yet.');
  if (!plan.managed && !plan.rules) return;
  if (plan.changed || plan.removed || plan.missing) add('warning', 'activation.review',
    'Absent or inactive configured rules: ' + plan.missing + '; changed policies: ' + plan.changed +
      '; non-retired rules outside configuration: ' + plan.removed + '.',
    'Review each retained epoch before activation or retirement. Removing configuration does not retire a rule. Reconcile original request receipts first.');
  add('info', 'capture.observed', 'Retained rule selections: ' + plan.rules + '; active: ' + plan.active + '; retired: ' + plan.retired +
    '; highest observed epoch: ' + plan.latestEpoch + '.',
    'Source capture state alone does not prove Jobs registration, automatic intake or delivery.');
  add(plan.registrationUnknown || plan.torrentUnknown ? 'warning' : 'info', 'downstream.observed',
    'Matching Jobs registrations: ' + plan.registrations + '; matching persisted Torrent pins: ' + plan.pins +
      '; unproved registrations: ' + plan.registrationUnknown + '; unproved pins: ' + plan.torrentUnknown + '.',
    'These are independent stopped-file observations. Verify runtime catalog registration and channel readiness separately.');
  if (plan.controls || plan.dispatch || plan.effects || plan.working || plan.review) {
    const gates = [plan.controls && 'controls', plan.dispatch && 'dispatch', plan.effects && 'unsettled effects',
      plan.working && 'source schedules', plan.review && 'unknown or blocked outcomes'].filter(Boolean).join(', ');
    add('warning', 'retirement.outstanding', 'Reconciliation required: ' + gates + '.',
      'Keep the evidence owner and downstream dependencies available. Reconcile original controls and outcomes; do not retry unknown work with new keys.');
  }
  add('info', 'retirement.uncertified', 'Safe disable is not certified by Doctor.',
    'Review every owner and generation under a live authority fence. Empty queues, retirement receipts or stopped files cannot establish physical drain.');
}
