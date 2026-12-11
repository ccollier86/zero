/** In-memory native modal and React controller. No database, network or browser layout claims. */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, isValidElement, type ReactElement, type ReactNode } from 'react';
import type { Root } from 'react-dom/client';
import type { CalendarAppointmentView, CalendarRequestOptions } from '../../../calendar/contracts';
import type { CalendarSeriesChangeSelection, CalendarSeriesChangeReview, CalendarTimedSeriesAuthoring } from '../../../calendar/series-api';
import { ClientProvider } from '../../../frontend/client/client-context';
import { useAuthorizationScopeBoundary } from '../../../frontend/client/authorization-scope-hooks';
import type { Client } from '../../../frontend/client/sdk';
import { configureFrontendObservability } from '../../../frontend/client/observability';
import { createHookContainer, installMinimalHookDom } from '../../../frontend/client/test-fixtures/react-hook-dom';
import { ModalHostContext } from '../../../modals/modal-host-context';
import { modals } from '../../../modals/modal-events';
import { modalStore } from '../../../modals/modal-store';
import type { ControlledModalProps } from '../../../modals/modal-controlled';
import type { ModalContext, ModalDescriptor } from '../../../modals/modal-system.types';
import { CalendarSeriesDialog } from '../components/calendar-series-dialog';
import { RepeatPicker } from '../components/repeat-picker';
import { useCalendarSeriesRequest } from '../components/use-calendar-series-request';

let root: Root, restore: () => void;
beforeEach(async () => {
  restore = installMinimalHookDom();
  configureFrontendObservability({ http: false, console: false });
  modals.discardAll();
  root = (await import('react-dom/client')).createRoot(createHookContainer());
});
afterEach(async () => {
  try { await act(async () => root.unmount()); }
  finally { modals.discardAll(); restore(); }
});

const record: CalendarAppointmentView = { id: 'visit', revision: 2, resourceIds: ['room'], title: 'Moved occurrence',
  startAt: '2031-01-02T14:00:00.000Z', endAt: '2031-01-02T14:30:00.000Z', timeZone: 'UTC', bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0, status: 'confirmed', createdBy: 'staff', series: { kind: 'series-child-v1', seriesId: 'original',
    nominalKey: 'timed-v1:2031-01-02T09:07:03.125', logicalSegmentId: 'first', sourceGeneration: 1,
    exceptionRevision: 1, editPolicy: 'canonical-series-action' } };
const authoring: CalendarTimedSeriesAuthoring = { kind: 'timed-series-v1',
  template: { title: 'Default series', resourceIds: ['room', 'calendar'], participants: [{ kind: 'guardian-user', userId: 'account' }],
    bufferBeforeMinutes: 3, bufferAfterMinutes: 7, appointmentType: null, visit: { mode: 'video' } },
  recurrence: { kind: 'timed-local-v1', localStart: '2031-01-01T09:07:03.125', timeZone: 'UTC', durationMilliseconds: 1_800_000,
    fold: 'earlier', rule: { frequency: 'daily', interval: 1, end: { kind: 'after', count: 20 } } } };
const rule = { frequency: 'weekly', weekdays: [4], interval: 1, end: { kind: 'after', count: 3 } } as const;
async function mount(exceptions: number, changed = false) {
  const selections: CalendarSeriesChangeSelection[] = [], receipts: string[] = [];
  const writes: { review: CalendarSeriesChangeReview; source: CalendarTimedSeriesAuthoring; key: string }[] = [];
  const client = { calendar: {
    lifecycle: { watch: () => () => {} },
    series: {
      get: async () => ({ id: 'original', lifecycle: 'active', plan: { state: 'published' }, generationId: 'generation',
        publishedGenerationId: 'generation', publishedPublicationId: 'publication', authoring }),
      async reviewChange(selection: CalendarSeriesChangeSelection) {
        selections.push(selection);
        const replace = selection.exceptions === 'replace';
        return { selection, affected: replace && changed ? 6 : 5, exceptions,
          nominalKey: record.series!.nominalKey, manifest: (replace ? 'b' : 'a').repeat(64) };
      },
      async change(review: CalendarSeriesChangeReview, source: CalendarTimedSeriesAuthoring, options: CalendarRequestOptions) {
        writes.push({ review, source, key: options.idempotencyKey });
        throw new Error('Synthetic transport failure');
      },
      async receipt(key: string) {
        receipts.push(key);
        return { acceptance: { operation: 'series.plan.accepted', requestId: key, seriesId: receipts.length === 1 ? 'original' : 'successor',
          controlRevision: 1 }, state: 'published', publication: { operation: 'series.publication.applied' } };
      },
    },
  } } as unknown as Client;
  let accepted = 0;
  function Dialog({ revision }: { revision: number }) {
    const boundary = useAuthorizationScopeBoundary();
    const actions = useCalendarSeriesRequest(client, boundary.key, true, () => {}, () => {});
    return <CalendarSeriesDialog record={record} participants={false} currentRevision={revision}
      actions={actions} onClose={() => {}} onAccepted={() => { accepted++; }} />;
  }
  const render = (revision: number) => act(async () => root.render(<ClientProvider client={client}>
    <ModalHostContext.Provider value><Dialog revision={revision} /></ModalHostContext.Provider>
  </ClientProvider>));
  await render(2);
  return { selections, writes, receipts, render, accepted: () => accepted };
}

function body() {
  const modal = modalStore.getSnapshot().context.modals[0]!, context = modals.getContext(modal.id)! as ModalContext<boolean>;
  const descriptor = modal.descriptor as ModalDescriptor<boolean>;
  const node = typeof descriptor.body === 'function' ? descriptor.body(context) : descriptor.body;
  const current = (node as ReactElement<{ bridge: { read(): ControlledModalProps<boolean> } }>).props.bridge.read().descriptor;
  return typeof current.body === 'function' ? current.body(context) : current.body;
}
function elements(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  return isValidElement<Record<string, any>>(node) ? [node, ...elements(node.props.children)] : [];
}
function field(label: string) {
  const value = elements(body()).find(item => item.props.label === label || item.props.children === label);
  expect(value).toBeDefined(); return value!.props;
}
const replace = 'Replace future visits', consent = 'Replace the reviewed exceptions';
const confirm = 'I understand the new pattern will create new visit IDs';
const set = (label: string, value: unknown) => act(async () => { field(label).onChange(value); });
const chooseRule = () => act(async () => { elements(body()).find(item => item.type === RepeatPicker)!.props.onChange(rule); });

test('following requires explicit exception opt-in and repeat; unknown response uses the successor receipt without resending', async () => {
  const f = await mount(2);
  expect(field('Change scope').value).toBe('one'); expect(f.selections).toEqual([]);
  const single = field('Save occurrence').onClick;
  await set('Change scope', 'following');
  await act(async () => { single(); });
  expect(f.selections).toEqual([{ seriesId: 'original', scope: 'following', appointmentId: 'visit', exceptions: 'reject' }]);
  expect(field(consent).checked).toBe(false); expect(field(replace).disabled).toBe(true);
  await set(consent, true);
  expect(f.selections[1]).toEqual({ ...f.selections[0], exceptions: 'replace' });
  expect(field('Local start time').value).toBe('09:07:03.125');
  expect(field(confirm).disabled).toBe(true);
  await chooseRule(); await set(confirm, true);
  const submit = field(replace);
  expect(submit.disabled).toBe(false);
  await act(async () => { submit.onClick(); submit.onClick(); });
  expect(f.writes).toHaveLength(1);
  expect(f.writes[0]!.review.manifest).toBe('b'.repeat(64));
  expect(f.writes[0]!.source).toEqual({ ...authoring, recurrence: { ...authoring.recurrence, localStart: '2031-01-02T09:07:03.125', rule } });
  await act(async () => { field('Check original request').onClick(); });
  expect(f.accepted()).toBe(0);
  await act(async () => { field('Check original request').onClick(); });
  expect(f.accepted()).toBe(1);
  expect(f.receipts).toEqual([f.writes[0]!.key, f.writes[0]!.key]); expect(f.writes).toHaveLength(1);
});

test('all unstarted omits the appointment ID; edits and live revision changes disarm confirmation and retained submit callbacks', async () => {
  const f = await mount(0);
  await set('Change scope', 'unstarted');
  expect(f.selections).toEqual([{ seriesId: 'original', scope: 'unstarted', exceptions: 'reject' }]);
  expect(elements(body()).some(item => item.props.label === consent)).toBe(false);
  await chooseRule(); await set(confirm, true);
  const first = field(replace).onClick;
  await set('Replacement title', { currentTarget: { value: 'A different title' } });
  expect(field(confirm).checked).toBe(false); expect(field(replace).disabled).toBe(true);
  await act(async () => { first(); });
  await set(confirm, true);
  const second = field(replace).onClick;
  await f.render(3);
  await act(async () => { second(); });
  expect(field(replace).disabled).toBe(true); expect(f.writes).toEqual([]);
});

test('changed exception review cannot be submitted; retry starts with replacement off', async () => {
  const f = await mount(1, true);
  await set('Change scope', 'following'); await set(consent, true);
  expect(field(replace).disabled).toBe(true);
  await act(async () => { field(replace).onClick(); });
  expect(f.writes).toEqual([]);
  await act(async () => { field('Review again').onClick(); });
  expect(f.selections.map(item => item.exceptions)).toEqual(['reject', 'replace', 'reject']);
  expect(field(consent).checked).toBe(false);
});
