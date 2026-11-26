/** Exact private 027 actor. Never an application or dotenv entrypoint. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesHorizonCutoffRealm } from './series-horizon-cutoff-realm';

export const CALENDAR_SERIES_HORIZON_CUTOFF_ACTOR_FLAG = '--zero-calendar-series-horizon-cutoff-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesHorizonCutoffRealm, actorFlag: CALENDAR_SERIES_HORIZON_CUTOFF_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
