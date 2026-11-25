/** Code-owned private023 actor. Never boots the application or reads dotenv. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesChildEditRealm } from './series-child-edit-realm';

export const CALENDAR_SERIES_CHILD_EDIT_ACTOR_FLAG = '--zero-calendar-series-child-edit-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesChildEditRealm, actorFlag: CALENDAR_SERIES_CHILD_EDIT_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
