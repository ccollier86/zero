import { describe, expect, test } from 'bun:test';
import { CALENDAR_SERIES_HORIZON_COMMANDS_PER_SLICE, CALENDAR_SERIES_HORIZON_JOB_KIND,
  CALENDAR_SERIES_HORIZON_MAX_SLICES, calendarSeriesHorizonCreateKey, calendarSeriesHorizonPublishedWindow,
  normalizeCalendarSeriesHorizonJobInput } from './series-horizon-job-input';

const DAY = 86_400_000;
function input() {
  const createdAtMs = Date.parse('2026-11-25T12:00:00.000Z');
  const kind: typeof CALENDAR_SERIES_HORIZON_JOB_KIND = CALENDAR_SERIES_HORIZON_JOB_KIND;
  return { kind, seriesId: 'series-1', createdAtMs,
    expiresAtMs: createdAtMs + DAY, dueAtMs: createdAtMs + 1, slice: 0,
    window: { runId: 'run-1', sourcePublicationId: 'publication-1',
      nominalFrom: '2028-02-29', nominalUntil: '2028-03-31', windowFromMs: -DAY, windowUntilMs: 30 * DAY },
    frontier: { headId: 'head-1', headRevision: 2, progressDigest: 'a'.repeat(64), viewId: 'view-1',
      pointerRevision: 1, contentRevision: 2, exceptionRevision: 1 } };
}

function rejects(value: unknown): void {
  expect(() => normalizeCalendarSeriesHorizonJobInput(value)).toThrow(expect.objectContaining({ code: 'CALENDAR_INPUT_INVALID' }));
}

describe('private Calendar horizon Jobs input', () => {
  test('retains exact identity, schedule, geometry and frontier as detached frozen data', () => {
    const raw = input(), retained = normalizeCalendarSeriesHorizonJobInput(raw);
    expect(retained).toEqual(raw);
    expect(Object.isFrozen(retained) && Object.isFrozen(retained.window) && Object.isFrozen(retained.frontier)).toBe(true);
    raw.window.runId = 'changed'; raw.frontier.headRevision++;
    expect(retained).toEqual(input());
    expect(calendarSeriesHorizonPublishedWindow(retained)).toEqual({ seriesId: retained.seriesId, runId: retained.window.runId,
      sourcePublicationId: retained.window.sourcePublicationId, createdAtMs: retained.createdAtMs, expiresAtMs: retained.expiresAtMs });
  });

  test('uses the same operation key for any retry of one run slice (including conflicting intent)', () => {
    const raw = input(), key = calendarSeriesHorizonCreateKey(raw);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(calendarSeriesHorizonCreateKey({ ...raw, dueAtMs: raw.dueAtMs + 2 })).toBe(key);
    expect(calendarSeriesHorizonCreateKey({ ...raw, slice: 1 })).not.toBe(key);
    expect(calendarSeriesHorizonCreateKey({ ...raw, window: { ...raw.window, runId: 'another-run' } })).not.toBe(key);
    expect(CALENDAR_SERIES_HORIZON_MAX_SLICES).toBe(32);
    expect(CALENDAR_SERIES_HORIZON_COMMANDS_PER_SLICE).toBe(8);
    expect(normalizeCalendarSeriesHorizonJobInput({ ...raw, slice: 31 }).slice).toBe(31);
    for (const slice of [-1, 0.5, 32, '0']) rejects({ ...raw, slice });
  });

  test('admits only canonical ordered civil dates and the exact exclusive ceiling', () => {
    const raw = input();
    for (const [nominalFrom, nominalUntil] of [['2027-02-29', '2027-03-01'], ['2028-04-31', '2028-05-01'],
      ['2028-02-29', '2028-04-01'], ['2028-02-29', '2028-02-29'], ['2028-03-01', '2028-02-29'],
      ['2028-2-29', '2028-03-01'], ['2028-02-29\n', '2028-03-01'], ['+010000-01-01', '+010000-01-01'],
      ['9999-12-31', '+010000-01-02'], ['9999-11-30', '+010000-01-01']]) {
      rejects({ ...raw, window: { ...raw.window, nominalFrom, nominalUntil } });
    }
    const ceiling = { ...raw.window, nominalFrom: '9999-12-01', nominalUntil: '+010000-01-01' };
    expect(normalizeCalendarSeriesHorizonJobInput({ ...raw, window: ceiling }).window).toEqual(ceiling);
  });

  test('checks Jobs UTC years, strictly ordered integer geometry and original deadline', () => {
    const raw = input(), max = Date.parse('9999-12-31T23:59:59.999Z');
    expect(normalizeCalendarSeriesHorizonJobInput({ ...raw, createdAtMs: max - 1, dueAtMs: max - 1, expiresAtMs: max }).expiresAtMs).toBe(max);
    for (const patch of [{ createdAtMs: -1 }, { createdAtMs: raw.dueAtMs + 1 }, { dueAtMs: raw.expiresAtMs },
      { dueAtMs: raw.dueAtMs + 0.5 }, { expiresAtMs: raw.expiresAtMs + 1 }, { expiresAtMs: max + 1 }, { expiresAtMs: Infinity }]) {
      rejects({ ...raw, ...patch });
    }
    for (const patch of [{ windowUntilMs: raw.window.windowFromMs }, { windowFromMs: raw.window.windowUntilMs + 1 },
      { windowFromMs: -8_640_000_000_000_001 }, { windowUntilMs: 8_640_000_000_000_001 }, { windowFromMs: '0' }]) {
      rejects({ ...raw, window: { ...raw.window, ...patch } });
    }
  });

  test('rejects unknown or non-data fields and invalid frontier identity', () => {
    const raw = input(); let getterReads = 0;
    rejects({ ...raw, scopeId: 'application' });
    rejects({ ...raw, kind: 'calendar-series-horizon-v2' });
    rejects({ ...raw, window: { ...raw.window, deadline: raw.expiresAtMs } });
    rejects({ ...raw, frontier: { ...raw.frontier, arbitrary: undefined } });
    rejects({ ...raw, frontier: { ...raw.frontier, get headId() { getterReads++; return 'untrusted'; } } });
    rejects({ ...raw, frontier: new Proxy(raw.frontier, { ownKeys() { getterReads++; return []; } }) });
    expect(getterReads).toBe(0);
    for (const patch of [{ headId: '' }, { headRevision: 0 }, { contentRevision: 0 }, { pointerRevision: 3 },
      { exceptionRevision: raw.frontier.contentRevision }, { exceptionRevision: -1 }, { progressDigest: 'A'.repeat(64) },
      { progressDigest: raw.frontier.progressDigest + '\n' }]) rejects({ ...raw, frontier: { ...raw.frontier, ...patch } });
    expect(Object.is(normalizeCalendarSeriesHorizonJobInput({ ...raw, slice: -0 }).slice, -0)).toBe(false);
  });
});
