/** Code-owned private024 actor, never an application or dotenv entrypoint. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesAdoptedEditRealm } from './series-adopted-edit-realm';

export const CALENDAR_SERIES_ADOPTED_EDIT_ACTOR_FLAG = '--zero-calendar-series-adopted-edit-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesAdoptedEditRealm, actorFlag: CALENDAR_SERIES_ADOPTED_EDIT_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
