/** Code-owned private025 actor, never an application or dotenv entrypoint. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesForwardAppendRealm } from './series-forward-append-realm';

export const CALENDAR_SERIES_FORWARD_APPEND_ACTOR_FLAG = '--zero-calendar-series-forward-append-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesForwardAppendRealm, actorFlag: CALENDAR_SERIES_FORWARD_APPEND_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
