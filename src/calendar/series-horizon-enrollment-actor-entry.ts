/** Code-owned private026 actor; never an application or dotenv entrypoint. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesHorizonEnrollmentRealm } from './series-horizon-enrollment-realm';

export const CALENDAR_SERIES_HORIZON_ENROLLMENT_ACTOR_FLAG = '--zero-calendar-series-horizon-enrollment-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesHorizonEnrollmentRealm, actorFlag: CALENDAR_SERIES_HORIZON_ENROLLMENT_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
