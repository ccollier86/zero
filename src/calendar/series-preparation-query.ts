import type { DatabaseReadQueryHandler } from '../databases/database-realm';
import type { DatabaseSerializableValue } from '../databases/database-operations';
import { calendarRead, CalendarError } from './error';
import { calendarActor } from './realm-model';
import { calendarHash, calendarKey, calendarRecord } from './validation';
import { createCalendarSeriesNativeSourceReader } from './series-native-source';
import type { CalendarOwnerRecord } from './owner-schema';

/** Only a native planning client can ask the actor to project this exact source.
 * This is never serialized into the browser. The writer independently verifies
 * the physical owner, policy, deadlines, resource revisions and signed packet. */
export function preparationQuery(fingerprint: () => string): DatabaseReadQueryHandler {
  const signal = new AbortController().signal;
  return (context, input) => calendarRead(() => {
    const values = calendarRecord(input, ['actor', 'owner', 'seriesId', 'policyGeneration']);
    const actor = calendarActor(values.actor);
    const owner = calendarRecord(values.owner) as unknown as CalendarOwnerRecord;
    const policyGeneration = calendarKey(values.policyGeneration);
    const assertOwnerCurrent = (current: CalendarOwnerRecord) => {
      if (!actor.manageAll || current.scope_id !== actor.scopeId || current.id !== 'calendar:' + calendarHash(actor.scopeId)
        || current.realm_fingerprint !== fingerprint() || current.established !== 1
        || current.owner_id !== owner.owner_id || current.root_hash !== owner.root_hash) throw new CalendarError('CALENDAR_FORBIDDEN');
    };
    assertOwnerCurrent(owner);
    return createCalendarSeriesNativeSourceReader({ owner, signal, policyGeneration, assertOwnerCurrent,
      assertSeriesAuthorityCurrent(generation) {
        if (generation !== policyGeneration) throw new CalendarError('CALENDAR_POLICY_STALE');
      },
    })(context, calendarKey(values.seriesId)) as unknown as DatabaseSerializableValue;
  });
}
