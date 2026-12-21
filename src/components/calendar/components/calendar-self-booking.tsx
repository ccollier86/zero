'use client';

import { useUserTimeZone } from '../../../frontend/client/user-time-zone';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CalendarBookingOffers, CalendarBookingOutcome, CalendarBookingReview, CalendarBookingVisitor,
  CalendarSelfBooking } from '../../../calendar/self-booking-contracts';
import { Button, Checkbox, Group, Stack, Text, Title } from './calendar-ui';
import { CalendarSelect } from './calendar-select';
import '../styles/booking-preview.css';

export interface CalendarSelfBookingFormProps {
  readonly booking: CalendarBookingVisitor;
  readonly intakeId: string;
  /** Retire this view when the owning session or public invitation changes. Never use the bearer as a React key. */
  readonly scopeKey: string;
  readonly from?: string;
  readonly resumeRequestId?: string;
  /** Persist only the opaque receipt key, never the slot or bearer. Called before dispatch. */
  readonly onRequest?: (requestId: string) => void;
  readonly onAccepted?: (result: CalendarBookingOutcome) => void;
}
export interface CalendarBookingReviewPanelProps {
  readonly booking: CalendarSelfBooking;
  readonly pending?: boolean;
  readonly timeZone?: string;
}
function date(value: string, timeZone?: string) {
  // Local clock labels alone make the two choices in a fall-back fold identical.
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'shortOffset' }).format(new Date(value));
}
/** The browser can retire a stale presentation, but cannot decide the final outcome. */
function useDeadline(expiresAt?: string | null) {
  const [, redraw] = useState(0);
  const end = expiresAt ? Date.parse(expiresAt) : Infinity;
  const remaining = end - Date.now();
  useEffect(() => {
    if (!Number.isFinite(end)) return;
    const delay = Math.max(0, end - Date.now());
    if (delay > 2_147_483_647) return;
    const timer = setTimeout(() => redraw(n => n + 1), delay);
    return () => clearTimeout(timer);
  }, [end]);
  return remaining <= 0;
}
function uncertain(error: unknown) {
  const value = (error as { outcome?: unknown } | null)?.outcome;
  return value !== 'not-started' && value !== 'not-committed';
}
/** A retained callback from an old slot or scope must not submit a new command
 * through the current controller after the selection changed. */
function useCurrentView() {
  const active = useRef<object | null>(null), view = {};
  useLayoutEffect(() => {
    active.current = view;
    return () => { active.current = null; };
  });
  return () => active.current === view;
}
export function CalendarSelfBookingForm(props: CalendarSelfBookingFormProps) {
  return <section className="zero-calendar" aria-label="Book an appointment">
    <BookingSession key={JSON.stringify([props.scopeKey, props.intakeId])} {...props} />
  </section>;
}
function BookingSession({ booking, intakeId, from, resumeRequestId, onRequest, onAccepted }: CalendarSelfBookingFormProps) {
  const viewerZone = useUserTimeZone();
  const [initial] = useState(() => from ?? new Date().toISOString());
  const [cursor, setCursor] = useState(initial), [provider, setProvider] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>(), [consent, setConsent] = useState(false);
  const [page, setPage] = useState<CalendarBookingOffers>(), [error, setError] = useState('');
  const [result, setResult] = useState<CalendarBookingOutcome>(), [key, setKey] = useState(resumeRequestId);
  const [revision, refresh] = useState(0), [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const [owner] = useState(booking);
  useEffect(() => {
    if (owner !== booking) return;
    const controller = new AbortController(), { signal } = controller;
    active.current = controller;
    setError(''); setBusy(true);
    if (!key) {
      setPage(undefined); setSelected(undefined); setConsent(false);
      void booking.offers({ intakeId, from: cursor, ...(provider ? { provider } : {}) }, { signal }).then(value => {
        if (!signal.aborted) setPage(value);
      }, () => { if (!signal.aborted) setError('Times are unavailable. Check your access or try again.'); })
        .finally(() => { if (!signal.aborted) setBusy(false); });
    } else {
      void booking.status({ intakeId, requestId: key }, { signal }).then(value => {
        if (signal.aborted) return;
        if (value) setResult(value);
        else setError('No receipt yet. Check again or contact the scheduling team before making another request.');
      }, () => { if (!signal.aborted) setError('This request could not be verified. Check its status before booking again.'); })
        .finally(() => { if (!signal.aborted) setBusy(false); });
    }
    return () => { controller.abort(); active.current = null; };
  }, [owner, booking, cursor, provider, intakeId, revision, key]);
  const item = page?.items.find(item => item.slot === selected);
  const deadlinePassed = useDeadline(key ? result?.expiresAt : item?.expiresAt);
  const submitting = useRef(false);
  const currentView = useCurrentView();
  async function submit() {
    const signal = active.current?.signal;
    if (!currentView() || !signal || signal.aborted || !item || !consent || submitting.current || busy || key) return;
    if (Date.parse(item.expiresAt) <= Date.now()) { refresh(v => v + 1); return; }
    const requestId = crypto.randomUUID();
    try { onRequest?.(requestId); } catch { setError('Could not save your request reference. Try again.'); return; }
    submitting.current = true; setBusy(true); setError('');
    let accepted: CalendarBookingOutcome;
    try {
      accepted = await booking.confirm({ intakeId, slot: item.slot, consent: true }, { idempotencyKey: requestId, signal });
    } catch (cause) {
      if (signal.aborted) return;
      if (uncertain(cause)) setKey(requestId);
      else { setPage(undefined); setError('The request was not accepted. Refresh the available times.'); }
      return;
    } finally { submitting.current = false; if (!signal.aborted) setBusy(false); }
    if (signal.aborted) return;
    setResult(accepted); setKey(requestId);
    try { onAccepted?.(accepted); } catch { /* A presentation failure does not undo acceptance. */ }
  }
  if (owner !== booking) return <Text role="alert">Access changed. Reopen booking to continue.</Text>;
  if (key) return <div className="booking-result" aria-live="polite">
    <Title order={3}>{!result ? 'Checking your request' : result.status === 'confirmed' ? 'Appointment confirmed'
      : result.status === 'pending-review' ? (deadlinePassed ? 'Check request status' : 'Waiting for review')
        : result.status === 'expired' ? 'Request expired' : 'Request declined'}</Title>
    {result && <Text size="sm">{result.provider.label} · {date(result.startAt, page?.timeZone ?? viewerZone)} {page?.timeZone ?? viewerZone}</Text>}
    {result?.status === 'pending-review' && deadlinePassed && <Text size="sm">The review deadline has passed. Check status for the outcome.</Text>}
    {result?.status === 'pending-review' && !deadlinePassed && <Text size="sm">
      {result.capacity === 'reserved' ? 'This time is held, but not confirmed.' : 'This time is not reserved.'}
      {' '}Review expires {date(result.expiresAt!, page?.timeZone ?? viewerZone)}.
    </Text>}
    <Text size="xs">Request reference: {key}</Text>
    {error && <Text role="alert" size="sm">{error}</Text>}
    {(!result || result.status === 'pending-review') && <Button disabled={busy} onClick={() => refresh(v => v + 1)}>Check status</Button>}
  </div>;
  if (!page) return <Group><Text role={error ? 'alert' : 'status'}>{error || 'Checking available times…'}</Text>
    {!!error && <Button variant="default" onClick={() => refresh(v => v + 1)}>Refresh times</Button>}</Group>;
  return <div className="booking-layout" aria-busy={busy}>
    <aside className="booking-summary booking-policy"><span className="booking-eyebrow">Appointment</span><h2>{page.label}</h2>
      <p>Times shown in {page.timeZone}.</p>
      <div className="booking-local-notice">{page.mode === 'instant' ? 'Your time is reserved only after confirmation.'
        : page.mode === 'review-reserved' ? 'A temporary hold applies while your request is reviewed.'
          : 'This request needs approval. The time is not held during review.'}</div>
    </aside>
    <div className="booking-main"><Stack gap="md">
      <CalendarSelect label="Provider" disabled={busy} value={provider ?? '*'} allowDeselect={false}
        data={[{ value: '*', label: 'Any available provider' }, ...page.providers.map(p => ({ value: p.alias, label: p.label }))]}
        onChange={next => { setProvider(next === '*' ? null : next); setCursor(initial); }} />
      <Group gap="xs" role="group" aria-label="Available appointment times">
        {page.items.map(offer => <Button key={offer.slot} variant={selected === offer.slot ? 'light' : 'default'}
          disabled={busy} aria-pressed={selected === offer.slot} onClick={() => { setSelected(offer.slot); setConsent(false); }}>
          {date(offer.startAt, page.timeZone)}
        </Button>)}
        {!page.items.length && <Text role="status" size="sm">No times in this window.</Text>}
      </Group>
      <Group gap="xs">
        {cursor !== initial && <Button disabled={busy} variant="subtle" onClick={() => setCursor(initial)}>Earliest times</Button>}
        {page.nextFrom && <Button disabled={busy} variant="subtle" onClick={() => setCursor(page.nextFrom!)}>Later times</Button>}
        <Button disabled={busy} variant="subtle" onClick={() => refresh(v => v + 1)}>Refresh times</Button>
      </Group>
      {item && deadlinePassed && !busy && <Text role="status">This offer has expired. Refresh times to select a new offer.</Text>}
      {item && (!deadlinePassed || busy) && <>
        <Text size="sm">{date(item.startAt, page.timeZone)} – {date(item.endAt, page.timeZone)}</Text>
        <Checkbox disabled={busy} checked={consent} onChange={setConsent} label="I agree to submit this appointment request." />
        <Button disabled={busy || !consent} onClick={() => void submit()}>{busy ? 'Submitting…' : page.mode === 'instant' ? 'Confirm appointment' : 'Request appointment'}</Button>
      </>}
      {error && <Text role="alert">{error}</Text>}
    </Stack></div>
  </div>;
}

interface Decision { reviewId: string; decision: 'approve' | 'reject'; idempotencyKey: string }
export function CalendarBookingReviewPanel({ booking, pending, timeZone: override }: CalendarBookingReviewPanelProps) {
  const viewerZone = useUserTimeZone();
  const timeZone = override ?? viewerZone;
  const [rows, setRows] = useState<readonly CalendarBookingReview[]>(), [error, setError] = useState('');
  const [revision, refresh] = useState(0), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [unknown, setUnknown] = useState<Decision>();
  const currentView = useCurrentView();
  const current = useRef<AbortController | null>(null), submitting = useRef(false);
  const [owner] = useState(booking);
  useEffect(() => {
    if (owner !== booking) return;
    const controller = new AbortController(), { signal } = controller;
    current.current = controller; setRows(undefined); setError(''); setBusy(true);
    void booking.pending({ signal }).then(value => {
      if (!signal.aborted) setRows(value);
    }, () => { if (!signal.aborted) setError('Requests unavailable. Check your access.'); })
      .finally(() => { if (!signal.aborted) setBusy(false); });
    return () => { controller.abort(); current.current = null; };
  }, [owner, booking, revision]);
  async function decide(operation: Decision) {
    const signal = current.current?.signal;
    if (!currentView() || !signal || signal.aborted || submitting.current || busy || pending) return;
    const { idempotencyKey, ...action } = operation;
    submitting.current = true; setBusy(true); setNotice(''); setError('');
    try {
      const result = await booking.decide(action, { idempotencyKey, signal });
      if (signal.aborted) return;
      setNotice(result.status === 'confirmed' ? 'Appointment confirmed.' : 'Request declined.');
      setUnknown(undefined); refresh(v => v + 1);
    } catch (cause) {
      if (signal.aborted) return;
      setRows(undefined);
      if (unknown || uncertain(cause)) setUnknown(operation);
      else setError('Decision not accepted. Reload requests and review current availability.');
    } finally { submitting.current = false; if (!signal.aborted) setBusy(false); }
  }
  if (owner !== booking) return <Text role="alert">Access changed. Reopen the review panel.</Text>;
  return <Stack gap="md">
    <Group justify="space-between"><Title order={4}>Requests awaiting review</Title>
      <Button variant="default" disabled={busy || !!unknown} onClick={() => refresh(v => v + 1)}>Reload requests</Button>
    </Group>
    {notice && <Text role="status" size="sm">{notice}</Text>}
    {error && <Text role="alert" size="sm">{error}</Text>}
    {unknown ? <Group>
      <Text role="alert">Decision unverified. Reference: {unknown.idempotencyKey}</Text>
      <Button disabled={busy || pending} onClick={() => void decide(unknown)}>Retry same decision</Button>
    </Group> : busy ? <Text role="status">Checking requests…</Text> : rows && !rows.length ? <Text size="sm">No requests awaiting review.</Text> : null}
    {rows?.map(row => <Stack key={row.reviewId} gap="xs">
      <Text size="sm">{row.recipientLabel} · {row.provider.label} · {date(row.startAt, timeZone)} {timeZone}</Text>
      <Text size="xs" c="dimmed">{row.capacity === 'reserved' ? 'Time held' : 'Not reserved'} · Expires {date(row.expiresAt!, timeZone)}</Text>
      <Group>
        {(['approve', 'reject'] as const).map(decision => <Button key={decision} disabled={busy || pending || !!unknown}
          variant={decision === 'approve' ? 'filled' : 'default'} onClick={() => void decide({ decision, reviewId: row.reviewId, idempotencyKey: crypto.randomUUID() })}>
          {decision === 'approve' ? 'Approve' : 'Decline'}
        </Button>)}
      </Group>
    </Stack>)}
    {rows?.length === 50 && <Text size="xs">Showing the first 50 by expiry. Refresh after reviewing requests.</Text>}
  </Stack>;
}
