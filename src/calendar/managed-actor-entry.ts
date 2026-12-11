import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { managedCalendarRealm } from './managed-realm';

if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: managedCalendarRealm, actorFlag: '--zero-calendar-managed-actor',
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
