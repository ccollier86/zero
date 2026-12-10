/** Exact private 028 actor. Never an application or dotenv entrypoint. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesHorizonRecoveryRealm } from './series-horizon-recovery-realm';

export const CALENDAR_SERIES_HORIZON_RECOVERY_ACTOR_FLAG = '--zero-calendar-series-horizon-recovery-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesHorizonRecoveryRealm, actorFlag: CALENDAR_SERIES_HORIZON_RECOVERY_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
