/** Closed fixed-025 actor projection. No workflow capability or executable
 * policy crosses IPC. The parent guards the managed dispatch; this side only
 * projects matching local persisted facts from the pinned query snapshot. */
import type { DatabaseSerializableValue } from '../databases/database-operations';
import type { DatabaseReadQueryContext } from '../databases/database-realm';
import { CalendarError } from './error';
import type { CalendarOwnerRecord } from './owner-schema';
import { createCalendarSeriesForwardPublishedSourceReader, type CalendarSeriesForwardPublishedSourceSnapshot,
  type CalendarSeriesPublishedWindow } from './series-native-source';
import { calendarHash, calendarInteger, calendarJson, calendarKey, calendarRecord, calendarScope, calendarValue } from './validation';

export const CALENDAR_SERIES_FORWARD_SOURCE_QUERY = 'calendar.series.run';
export const CALENDAR_SERIES_FORWARD_SOURCE_KIND = 'calendar-series-forward-source-v1';
const OWNER = ['id', 'scope_id', 'owner_id', 'root_hash', 'realm_fingerprint', 'established'] as const;
const WINDOW = ['runId', 'seriesId', 'sourcePublicationId', 'createdAtMs', 'expiresAtMs'] as const;
const PAYLOAD = ['kind', 'owner', 'policyGeneration', 'window'] as const;
const HASH = /^[a-f0-9]{64}$/u;
const REALM = /^sha256:[a-f0-9]{64}$/u;
const ACTOR_READ_SIGNAL = new AbortController().signal;

function invalid(): never { throw new CalendarError('CALENDAR_INPUT_INVALID'); }
function forbidden(): never { throw new CalendarError('CALENDAR_FORBIDDEN'); }
function digest(value: unknown): string { return typeof value === 'string' && HASH.test(value) ? value : invalid(); }

function input(value: unknown, realmFingerprint: string) {
  const packet = calendarRecord(calendarValue(value), PAYLOAD);
  if (packet.kind !== CALENDAR_SERIES_FORWARD_SOURCE_KIND || Object.keys(packet).length !== PAYLOAD.length) return invalid();
  const r = calendarRecord(packet.owner, OWNER), w = calendarRecord(packet.window, WINDOW);
  if (Object.keys(r).length !== OWNER.length || Object.keys(w).length !== WINDOW.length) return invalid();
  const scope = calendarScope(r.scope_id);
  if (r.id !== 'calendar:' + calendarHash(scope) || r.established !== 1 || !REALM.test(realmFingerprint)
    || r.realm_fingerprint !== realmFingerprint) return forbidden();
  const owner = Object.freeze({ id: r.id, scope_id: scope, owner_id: calendarKey(r.owner_id),
    root_hash: digest(r.root_hash), realm_fingerprint: realmFingerprint, established: 1 } satisfies CalendarOwnerRecord);
  const createdAtMs = calendarInteger(w.createdAtMs), expiresAtMs = calendarInteger(w.expiresAtMs);
  if (expiresAtMs <= createdAtMs || expiresAtMs - createdAtMs > 86_400_000) return invalid();
  const window = Object.freeze({ runId: calendarKey(w.runId), seriesId: calendarKey(w.seriesId),
    sourcePublicationId: calendarKey(w.sourcePublicationId), createdAtMs, expiresAtMs } satisfies CalendarSeriesPublishedWindow);
  return Object.freeze({ kind: CALENDAR_SERIES_FORWARD_SOURCE_KIND, owner, policyGeneration: digest(packet.policyGeneration), window });
}

/** Parent-only shape/identity capture. This DTO never grants fresh writes. */
export function calendarSeriesForwardSourceProjectionInput(owner: CalendarOwnerRecord, policyGeneration: string,
  window: CalendarSeriesPublishedWindow, realmFingerprint: string) {
  return input({ kind: CALENDAR_SERIES_FORWARD_SOURCE_KIND, owner, policyGeneration, window }, realmFingerprint);
}

export function readCalendarSeriesForwardSourceProjection(context: DatabaseReadQueryContext, raw: DatabaseSerializableValue,
  realmFingerprint: string): CalendarSeriesForwardPublishedSourceSnapshot {
  const { owner, window, policyGeneration } = input(raw, realmFingerprint);
  // The actor has no JS workflow/session authority. These code-owned checks
  // only hold the detached projection inputs fixed across the local reader;
  // the reader independently checks actual owner, grant, phase and deadline.
  const ownerIdentity = calendarJson(owner), windowIdentity = calendarJson(window);
  return createCalendarSeriesForwardPublishedSourceReader({ owner, policyGeneration, signal: ACTOR_READ_SIGNAL,
    assertOwnerCurrent(actual) { if (calendarJson(actual) !== ownerIdentity) return forbidden(); },
    assertSeriesAuthorityCurrent(actual) { if (actual !== policyGeneration) return forbidden(); },
    assertWindowCurrent(actual) { if (calendarJson(actual) !== windowIdentity) return forbidden(); },
  }, window)(context);
}
