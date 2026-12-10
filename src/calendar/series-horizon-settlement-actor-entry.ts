/** Exact private 029 actor. Never an application or dotenv entrypoint. */
import { runDatabaseActorIfRequested } from '../databases/database-actor-bootstrap';
import { calendarSeriesHorizonSettlementRealm } from './series-horizon-settlement-realm';

export const CALENDAR_SERIES_HORIZON_SETTLEMENT_ACTOR_FLAG = '--zero-calendar-series-horizon-settlement-actor';
if (import.meta.main) {
  try {
    if (!await runDatabaseActorIfRequested({ realm: calendarSeriesHorizonSettlementRealm, actorFlag: CALENDAR_SERIES_HORIZON_SETTLEMENT_ACTOR_FLAG,
      requireWriterCommitFence: true })) process.exitCode = 64;
  } catch { process.exitCode = 70; }
}
