import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesHorizonRedriveRealm } from './series-horizon-redrive-realm';

export const CALENDAR_SERIES_HORIZON_REDRIVE_ACTOR_FLAG = '--zero-calendar-series-horizon-redrive-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesHorizonRedriveRealm, actorFlag: CALENDAR_SERIES_HORIZON_REDRIVE_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
