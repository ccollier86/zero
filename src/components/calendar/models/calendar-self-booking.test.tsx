/** Real React hook owners in the repository's memory DOM; no browser layout claim. */
import { expect, test } from 'bun:test';
import { act, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createHookContainer, installMinimalHookDom } from '../../../frontend/client/test-fixtures/react-hook-dom';
import type { CalendarBookingVisitor, CalendarSelfBooking } from '../../../calendar/self-booking-contracts';
import { CalendarBookingReviewPanel, CalendarSelfBookingForm, type CalendarSelfBookingFormProps } from '../components/calendar-self-booking';
import { Button, Checkbox } from '../components/calendar-ui';

type Element = ReactElement<Record<string, any>>;
function elements(tree: ReactNode): Element[] {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  return isValidElement<Record<string, any>>(tree) ? [tree, ...elements(tree.props.children)] : [];
}
async function mounted(render: () => ReactNode, run: (get: () => Element[]) => Promise<void>) {
  const restore = installMinimalHookDom();
  try {
    let tree: ReactNode;
    function Capture() { tree = render(); return null; }
    const { createRoot } = await import('react-dom/client'), root = createRoot(createHookContainer());
    try {
      await act(async () => { root.render(<Capture />); });
      await run(() => elements(tree));
    } finally { await act(async () => root.unmount()); }
  } finally { restore(); }
}
const slot = { startAt: '2035-01-01T09:00:00.000Z', endAt: '2035-01-01T10:00:00.000Z',
  expiresAt: '2035-01-01T08:00:00.000Z', slot: 'private-slot' };
const provider = { alias: 'a', label: 'Provider A' };
const result = { requestId: 'key', status: 'pending-review' as const, capacity: 'unreserved' as const, provider,
  startAt: slot.startAt, endAt: slot.endAt, expiresAt: slot.expiresAt };

test('retired visitor selection cannot submit; lost response checks original key only and never announces a pending request confirmed', async () => {
  let pendingKey = '', submitted = 0, reads = 0;
  const booking: CalendarBookingVisitor = {
    async offers() { return { items: [slot], providers: [provider], mode: 'review-unreserved', timeZone: 'UTC', nextFrom: null, label: 'Consult' }; },
    async confirm(_input, opts) { submitted++; expect(opts.idempotencyKey).toBe(pendingKey); throw new Error('lost response'); },
    async status(input) { reads++; expect(input.requestId).toBe(pendingKey); return { ...result, requestId: input.requestId }; },
  };
  await mounted(() => {
    const child = CalendarSelfBookingForm({ booking, intakeId: 'consult', scopeKey: 'scope', onRequest: key => { pendingKey = key; } }).props.children;
    return (child.type as (props: CalendarSelfBookingFormProps) => ReactNode)(child.props);
  }, async get => {
    const clickTime = () => get().find(e => e.type === Button && e.props['aria-pressed'] !== undefined)!.props.onClick();
    const consent = (checked: boolean) => get().find(e => e.type === Checkbox)!.props.onChange(checked);
    const submit = () => get().find(e => e.props.children === 'Request appointment')!.props.onClick;
    await act(async () => { clickTime(); });
    await act(async () => { consent(true); });
    const retired = submit();
    await act(async () => { consent(false); });
    await act(async () => { retired(); });
    expect(submitted).toBe(0);
    await act(async () => { consent(true); });
    await act(async () => { submit()(); submit()(); });
    expect(submitted).toBe(1);
    expect(reads).toBe(1);
    expect(pendingKey).not.toBe('');
    expect(get().some(e => e.props.children === 'Waiting for review')).toBe(true);
    expect(get().some(e => e.props.children === 'Appointment confirmed')).toBe(false);
  });
});
test('repeated clock times have distinct labels and selecting an expired offer cannot dispatch', async () => {
  const items = ['05', '06'].map(hour => ({ slot: 'fixture-' + hour,
    startAt: '2025-11-02T' + hour + ':30:00.000Z', endAt: '2025-11-02T' + hour + ':45:00.000Z',
    expiresAt: '2025-11-01T20:00:00.000Z' }));
  const booking: CalendarBookingVisitor = {
    async offers() { return { items, providers: [provider], mode: 'instant', timeZone: 'America/New_York', nextFrom: null, label: 'Visit' }; },
    async confirm() { throw new Error('An expired offer cannot be submitted'); },
    async status() { return null; },
  };
  await mounted(() => {
    const child = CalendarSelfBookingForm({ booking, intakeId: 'visit', scopeKey: 'scope' }).props.children;
    return (child.type as (props: CalendarSelfBookingFormProps) => ReactNode)(child.props);
  }, async get => {
    const times = get().filter(e => e.type === Button && e.props['aria-pressed'] !== undefined);
    expect(times).toHaveLength(2);
    expect(times[0]!.props.children).not.toEqual(times[1]!.props.children);
    await act(async () => { times[0]!.props.onClick(); });
    expect(get().some(e => e.props.children === 'This offer has expired. Refresh times to select a new offer.')).toBe(true);
    expect(get().some(e => e.type === Checkbox || e.props.children === 'Confirm appointment')).toBe(false);
  });
});
test('review panel locks unresolved decisions to their original key and direction', async () => {
  const attempts: string[] = [];
  const booking = {
    async pending() { return attempts.length ? [] : [{ ...result, recipientLabel: 'Synthetic', reviewId: 'review' }]; },
    async decide(input: { decision: string }, options: { idempotencyKey: string }) {
      attempts.push(input.decision + ':' + options.idempotencyKey);
      if (attempts.length === 1) throw new Error('lost');
      return { ...result, status: 'confirmed' };
    },
  } as unknown as CalendarSelfBooking;
  await mounted(() => CalendarBookingReviewPanel({ booking }), async get => {
    const click = (label: string) => get().find(e => e.props.children === label)!.props.onClick();
    await act(async () => { click('Approve'); });
    expect(get().some(e => e.props.children === 'Decline')).toBe(false);
    await act(async () => { click('Retry same decision'); });
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toBe(attempts[1]);
    expect(get().some(e => e.props.children === 'Appointment confirmed.')).toBe(true);
  });
});
