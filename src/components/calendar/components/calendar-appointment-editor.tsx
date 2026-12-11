'use client';
/** Connected supported-field adapter over the approved recovered compact modal content. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ControlledModal, type ModalContext } from '@zero/framework/modals';
import type { CalendarAppointmentTypeSnapshot, CalendarCommandReceipt, CalendarParticipantReference, CalendarResourceView } from '../../../calendar/contracts';
import { useClientMaybe } from '../../../frontend/client/client-context';
import { calendarScopeReadable, useCalendarAppointment, useCalendarAppointmentParticipants, useCalendarAppointmentTransitions,
  useCalendarAppointmentTypes, useCalendarVisitLocations } from '../../../frontend/client/calendar-hooks';
import type { Client } from '../../../frontend/client/sdk';
import { AppointmentModalContent } from '../recovered/appointment-modal/components/appointment-modal/AppointmentModal';
import { calendarCoreTypeDefaults, calendarCoreTypeSelection } from '../models/calendar-core-type-model';
import { calendarAppointmentDraftChanged, calendarAppointmentDraftInput, calendarAppointmentDraftResourcesChanged,
  type CalendarAppointmentDraft, type CalendarAppointmentEditorSession } from '../models/calendar-appointment-editor-model';
import type { CalendarDraftMutationContext } from '../models/calendar-draft-mutation-controller';
import { calendarParticipantBindingCurrent, calendarParticipantDraft } from '../models/calendar-participant-model';
import { calendarVisitSelectionCurrent } from '../models/calendar-visit-model';
import { calendarTransitionAuthorityDenied } from '../models/calendar-transition-model';
import { calendarZonedParts, type CalendarPendingRequest } from '../models/calendar-workspace-model';
import { isEnded } from '../models/appointment-presentation';
import { calendarAddDates, calendarLocalDate } from '../models/calendar-local-date';
import { CalendarCivilDateField } from './calendar-civil-date-field';
import { calendarVisitIntervalProjection } from '../models/calendar-visit-interval-model';
import { useCalendarAppointmentReview } from './use-calendar-appointment-review';
import type { CalendarAppointmentReviewController } from '../models/calendar-appointment-review-controller';
import { CalendarAppointmentResourceFields } from './calendar-appointment-resource-fields';
import { CalendarCoreTypeFields } from './calendar-core-type-fields';
import { CalendarVisitFields } from './calendar-visit-fields';
import { useCalendarParticipantSelection } from './calendar-connected-participant-fields';
import { useCalendarDraftMutation } from './use-calendar-draft-mutation';
import { TimePicker } from './time-picker';
import { RepeatPicker } from './repeat-picker';
import { CalendarSelect } from './calendar-select';
import type { RepeatRule } from '../models/recurrence-model';
import { calendarSeriesAuthoring } from '../models/calendar-series-model';
import type { CalendarTimedSeriesAuthoring } from '../../../calendar/series-authoring';
import { Button, Checkbox, Group, Stack, Switch, Text, TextInput, Textarea } from './calendar-ui';

export interface CalendarAppointmentEditorProps {
  readonly session: CalendarAppointmentEditorSession;
  readonly resources: readonly CalendarResourceView[];
  readonly client: Client;
  readonly scopeKey: string;
  readonly readRevision?: string | number;
  readonly participants?: boolean;
  /** Native capability, not a UI grant. Missing on older servers means unavailable. */
  readonly allDayAppointments?: boolean;
  /** Native discovery capability; absent older servers retain the legacy location query shape. */
  readonly locationPolicies?: boolean;
  /** Discovery only; current independent object grants are decided by native review. */
  readonly appointmentOverrides?: boolean;
  readonly maxResources?: number;
  readonly maxParticipants?: number;
  /** Controlled series review. A repeat selection never dispatches an ordinary appointment. */
  readonly onReviewSeries?: (authoring: CalendarTimedSeriesAuthoring, trigger?: HTMLElement) => void;
  readonly clinical?: boolean;
  readonly reminders?: boolean;
  onAuthorityLost(): void;
  onClose(): void;
  onUnknown(request: CalendarPendingRequest): void;
  onRejected(request: CalendarPendingRequest): void;
  onAccepted(request: CalendarPendingRequest): void;
}
function copyDraft(value: CalendarAppointmentDraft): CalendarAppointmentDraft {
  return { ...value, resourceIds: [...value.resourceIds],
    ...(value.participants === undefined ? {} : { participants: value.participants.map(ref => ({ ...ref })) }),
    ...(value.appointmentType ? { appointmentType: { ...value.appointmentType } } : {}),
    ...(value.visitLocation ? { visitLocation: { ...value.visitLocation } } : {}) };
}
/** A→B→A client replacement is a new owner even when the old client object returns. */
export function CalendarAppointmentEditor(props: CalendarAppointmentEditorProps) {
  const contextClient = useClientMaybe(), owner = useRef({ client: props.client, contextClient, generation: 0 });
  if (owner.current.client !== props.client || owner.current.contextClient !== contextClient) owner.current = {
    client: props.client, contextClient, generation: owner.current.generation + 1 };
  const selectedOwner = owner.current, key = JSON.stringify([selectedOwner.generation, props.scopeKey, props.session.key,
    props.session.record?.id ?? null, props.session.record?.revision ?? null]);
  const currentKey = useRef(key); currentKey.current = key;
  const admitted = contextClient === props.client && calendarScopeReadable(props.client, props.scopeKey);
  useEffect(() => { if (!admitted) props.onAuthorityLost(); }, [admitted, props.onAuthorityLost]);
  if (!admitted || props.session.record?.series) return null;
  return <CurrentCalendarAppointmentEditor key={key} {...props} isOwnerCurrent={() => owner.current === selectedOwner && currentKey.current === key} />;
}
function CurrentCalendarAppointmentEditor(props: CalendarAppointmentEditorProps & { readonly isOwnerCurrent: () => boolean }) {
  const { client, scopeKey, session, readRevision, resources, isOwnerCurrent } = props;
  const record = useRef(session.record ? { ...session.record, resourceIds: [...session.record.resourceIds],
    ...(session.record.interval ? { interval: { ...session.record.interval } } : {}),
    ...(session.record.appointmentType ? { appointmentType: { ...session.record.appointmentType } } : {}),
    ...(session.record.lifecycle ? { lifecycle: { ...session.record.lifecycle } } : {}),
    ...(session.record.visit ? { visit: session.record.visit.mode === 'in-person'
      ? { ...session.record.visit, location: { ...session.record.visit.location } } : { ...session.record.visit } } : {}) } : undefined).current;
  const timeZone = useRef(session.timeZone).current;
  const [rule, setRule] = useState<RepeatRule | null>(null), [fold, setFold] = useState<'earlier' | 'later'>('earlier');
  const currentRule = useRef(rule); currentRule.current = rule;
  const contextClient = useClientMaybe(), owner = useRef({ client, contextClient, scopeKey }); owner.current = { client, contextClient, scopeKey };
  const initial = useRef(copyDraft(session.initial)).current;
  const [draft, setDraft] = useState(initial), draftRef = useRef(draft); draftRef.current = draft;
  const alive = useRef(true); useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const participantMode = useRef({ enabled: props.participants === true, retired: false }).current;
  if (participantMode.enabled !== (props.participants === true)) participantMode.retired = true;
  const allDayMode = useRef({ enabled: props.allDayAppointments === true, retired: false }).current;
  if (allDayMode.enabled !== (props.allDayAppointments === true)) allDayMode.retired = true;
  const allDay = draft.intervalKind === 'all-day-local-v1';
  const selectedType = draft.appointmentType === undefined ? record?.appointmentType : draft.appointmentType;
  const locationPolicyMode = useRef({ enabled: props.locationPolicies === true, retired: false }).current;
  if (locationPolicyMode.enabled !== (props.locationPolicies === true)) locationPolicyMode.retired = true;
  const authority = useCalendarAppointment(record?.id ?? null, readRevision);
  const management = useCalendarAppointmentTransitions(record?.id ?? null, readRevision);
  const binding = useCalendarAppointmentParticipants(participantMode.enabled && !participantMode.retired ? record?.id ?? null : null, readRevision);
  const bindingCurrent = !!record && calendarParticipantBindingCurrent(record.id, record.revision, binding.value);
  const [participantBase, setParticipantBase] = useState<readonly CalendarParticipantReference[] | null>(record && participantMode.enabled ? null : []);
  useEffect(() => {
    if (!participantMode.enabled || participantMode.retired || !record || participantBase !== null || binding.status !== 'ready' || !bindingCurrent) return;
    const refs = calendarParticipantDraft(binding.value!.participants.map(person => person.ref));
    if (refs !== null) { setParticipantBase(refs); setDraft(value => {
      const next = value.participants === undefined ? { ...value, participants: refs } : value; draftRef.current = next; return next;
    }); }
  }, [participantMode, record, participantBase, binding.status, binding.value, bindingCurrent]);
  const [typeCursor, setTypeCursor] = useState<string | null>(null), [typeHistory, setTypeHistory] = useState<(string | null)[]>([]);
  const [locationCursor, setLocationCursor] = useState<string | null>(null), [locationHistory, setLocationHistory] = useState<(string | null)[]>([]);
  const typeQuery = { resourceIds: [...draft.resourceIds].sort(), ...(typeCursor === null ? {} : { after: typeCursor }) };
  const types = useCalendarAppointmentTypes(typeQuery);
  const locationInterval = locationPolicyMode.enabled ? calendarVisitIntervalProjection(draft, timeZone, types.value, record) : null;
  const locationBasis = JSON.stringify([typeQuery.resourceIds, locationInterval?.interval ?? null]);
  const [locationPageBasis, setLocationPageBasis] = useState(locationBasis), locationOwner = useRef(locationBasis); locationOwner.current = locationBasis;
  useEffect(() => { if (locationPageBasis !== locationBasis) { setLocationCursor(null); setLocationHistory([]); setLocationPageBasis(locationBasis); } }, [locationPageBasis, locationBasis]);
  const currentLocationCursor = locationPageBasis === locationBasis ? locationCursor : null;
  const locations = useCalendarVisitLocations(draft.visitMode === 'in-person'
    ? { resourceIds: typeQuery.resourceIds, ...(currentLocationCursor === null ? {} : { after: currentLocationCursor }),
      ...(locationInterval?.interval ? { interval: locationInterval.interval } : {}) } : null);
  const assignmentChanged = calendarAppointmentDraftResourcesChanged(draft, record);
  const acceptedType = assignmentChanged ? undefined : record?.appointmentType;
  const acceptedLocation = !assignmentChanged && (!locationPolicyMode.enabled || locationInterval?.preservesAcceptedInterval)
    && record?.visit?.mode === 'in-person' ? record.visit.location : undefined;
  const typeSelection = calendarCoreTypeSelection(draft, types.value, acceptedType);
  const locationSelectable = calendarVisitSelectionCurrent(draft, locations.value, acceptedLocation);
  const [retired, setRetired] = useState(false);
  const currentAdmission = useRef({ authorityLost: true });
  const reviewOwner = useRef<CalendarAppointmentReviewController | null>(null);
  const current = (context: CalendarDraftMutationContext) => alive.current && !context.signal.aborted && isOwnerCurrent()
    && owner.current.client === client && owner.current.contextClient === client && owner.current.scopeKey === scopeKey
    && !currentAdmission.current.authorityLost && calendarScopeReadable(client, scopeKey);
  const { controller, state } = useCalendarDraftMutation({ isCurrent: current,
    readReceipt: (key, signal) => client.calendar.receipts.get(key, { signal }),
    onUnknown: props.onUnknown, onRejected: request => { reviewOwner.current?.invalidate(); return props.onRejected(request); }, onAccepted: props.onAccepted,
    onAuthorityLost: () => { setRetired(true); return props.onAuthorityLost(); } });
  const phaseRef = useRef(state.phase); phaseRef.current = state.phase;
  const editable = state.phase === 'editing' || state.phase === 'submitting';
  const readDenied = [authority, management, types, ...(draft.visitMode === 'in-person' ? [locations] : []),
    ...(participantMode.enabled ? [binding] : [])].some(read => read.status === 'error' && calendarTransitionAuthorityDenied({ code: read.code, status: null }));
  const selection = useCalendarParticipantSelection({ enabled: participantMode.enabled && !participantMode.retired,
    value: draft.participants, onChange: refs => change({ participants: refs }), maxParticipants: props.maxParticipants,
    disabled: !editable,
    accepted: bindingCurrent ? binding.value?.participants : undefined,
    acceptedStatus: record ? binding.status === 'ready' && !bindingCurrent ? 'loading' : binding.status : undefined,
    acceptedCode: binding.code, onRetryAccepted: binding.refresh });
  const authorityLost = retired || readDenied || selection.denied || participantMode.retired || allDayMode.retired || locationPolicyMode.retired
    || (allDay || !!record?.interval) && !allDayMode.enabled || contextClient !== client
    || !calendarScopeReadable(client, scopeKey) || !isOwnerCurrent();
  currentAdmission.current = { authorityLost };
  const detailPending = !!record && (authority.status !== 'ready' || management.status !== 'ready' || !authority.value || !management.value);
  const stale = !!record && (authority.value !== null && (authority.value.id !== record.id || authority.value.revision !== record.revision)
    || management.value !== null && (management.value.id !== record.id || management.value.revision !== record.revision
      || management.value.status !== (record.lifecycle?.status ?? record.status))
    || participantMode.enabled && binding.status === 'ready' && !bindingCurrent);
  const ended = !!record && isEnded(record.lifecycle?.status ?? record.status);
  const initialComparison = { ...initial, ...(participantMode.enabled && record && participantBase !== null ? { participants: participantBase } : {}) };
  const changed = calendarAppointmentDraftChanged(draft, initialComparison, record);
  const catalogCurrent = types.status === 'ready' && typeSelection.current
    && (draft.visitMode !== 'in-person' || locations.status === 'ready' && locationSelectable);
  const newResourcesCurrent = draft.resourceIds.every(id => record?.resourceIds.includes(id) || resources.some(resource => resource.id === id && resource.active));
  const participantReady = !participantMode.enabled || selection.ready && (!record || participantBase !== null && bindingCurrent);
  let exactInterval = true;
  try { if (record && !record.interval) {
    const from = calendarZonedParts(record.startAt, timeZone), to = calendarZonedParts(record.endAt, timeZone);
    exactInterval = from.date === to.date && from.offset === to.offset && from.second === 0 && to.second === 0
      && Date.parse(record.startAt) % 60000 === 0 && Date.parse(record.endAt) % 60000 === 0;
  } } catch { exactInterval = false; }
  const latest = useRef({ authorityLost, draft, catalogCurrent, detailPending, stale, ended, changed, newResourcesCurrent, participantReady, exactInterval });
  latest.current = { authorityLost, draft, catalogCurrent, detailPending, stale, ended, changed, newResourcesCurrent, participantReady, exactInterval };
  useEffect(() => { if (authorityLost) props.onAuthorityLost(); }, [authorityLost, props.onAuthorityLost]);
  function change(partial: Partial<CalendarAppointmentDraft>) {
    if (!alive.current || !isOwnerCurrent() || owner.current.contextClient !== client || latest.current.authorityLost
      || !calendarScopeReadable(client, scopeKey) || !['editing', 'submitting'].includes(phaseRef.current)) return;
    const value = draftRef.current;
    if (partial.participants !== undefined && !participantMode.enabled) return;
    if (partial.resourceIds !== undefined) {
      const nextIds = [...partial.resourceIds];
      if (nextIds.some(id => !value.resourceIds.includes(id) && !resources.some(resource => resource.id === id && resource.active))) return;
      partial = { ...partial, resourceIds: nextIds.sort() };
      if (JSON.stringify([...value.resourceIds].sort()) !== JSON.stringify(partial.resourceIds)) {
        partial = { ...partial, visitLocation: undefined,
          ...(record ? { appointmentType: value.appointmentType === undefined ? record.appointmentType : value.appointmentType } : {}) };
        setTypeCursor(null); setTypeHistory([]); setLocationCursor(null); setLocationHistory([]);
      }
    }
    const next = { ...value, ...partial };
    if (calendarAppointmentDraftChanged(next, value, record)) controller.edit();
    draftRef.current = next; setDraft(next);
    if (phaseRef.current === 'editing') setValidationError(null);
  }
  function selectType(type: CalendarAppointmentTypeSnapshot | null) {
    if (types.status !== 'ready' || latest.current.authorityLost || draftRef.current.intervalKind === 'all-day-local-v1' && type !== null) return;
    const result = calendarCoreTypeDefaults({ ...draftRef.current, resourceId: draftRef.current.resourceIds[0] ?? '' }, type, timeZone);
    change(result.change);
    setValidationError(result.error ?? null);
  }
  function selectAllDay(next: boolean) {
    const value = draftRef.current;
    if (!allDayMode.enabled || allDayMode.retired || next && (value.appointmentType === undefined ? record?.appointmentType : value.appointmentType)) return;
    let endDate = value.endDate;
    if (next && !endDate && calendarLocalDate(value.date)) { try { endDate = calendarAddDates(value.date, 1); } catch { endDate = ''; } }
    change({ intervalKind: next ? 'all-day-local-v1' : 'timed-v1', ...(next ? { endDate: endDate ?? '' } : {}) });
  }
  function typePage(next: boolean) {
    if (types.status !== 'ready' || latest.current.authorityLost || !['editing', 'submitting'].includes(phaseRef.current)) return;
    if (next && types.value?.nextAfter) { setTypeHistory([...typeHistory, typeCursor]); setTypeCursor(types.value.nextAfter); }
    else if (!next && typeHistory.length) { setTypeCursor(typeHistory.at(-1)!); setTypeHistory(typeHistory.slice(0, -1)); }
  }
  function locationPage(next: boolean) {
    if (locationOwner.current !== locationBasis || locations.status !== 'ready' || latest.current.authorityLost || !['editing', 'submitting'].includes(phaseRef.current)) return;
    if (next && locations.value?.nextAfter) { setLocationHistory([...locationHistory, locationCursor]); setLocationCursor(locations.value.nextAfter); }
    else if (!next && locationHistory.length) { setLocationCursor(locationHistory.at(-1)!); setLocationHistory(locationHistory.slice(0, -1)); }
  }
  function submit(context: ModalContext<CalendarCommandReceipt>) {
    const now = latest.current;
    if (!current(context) || now.draft !== draftRef.current || now.detailPending || now.stale || now.ended || !now.catalogCurrent
      || !now.newResourcesCurrent || !now.participantReady || !now.exactInterval || record && !now.changed) return;
    const shaped = calendarAppointmentDraftInput({ draft: copyDraft(draftRef.current), timeZone, types: types.value,
      record, participantsEnabled: participantMode.enabled, initialParticipants: participantBase,
      maxResources: props.maxResources, maxParticipants: props.maxParticipants });
    if ('error' in shaped) { setValidationError(shaped.error); return; }
    if (currentRule.current !== rule) return;
    if (rule) {
      if (state.phase !== 'editing' || !props.onReviewSeries || reviewEngaged || shaped.kind !== 'create' || shaped.input.startAt === undefined) {
        setValidationError('Review repeat settings on an eligible timed appointment. No booking was sent.'); return;
      }
      props.onReviewSeries(calendarSeriesAuthoring(shaped.input, rule, fold), session.trigger);
      return;
    }
    const selectedReview = review.submission(context, reviewBasis ?? 'invalid');
    if (!selectedReview) { setValidationError('Review the current draft explicitly or cancel exception review before saving.'); return; }
    const request: CalendarPendingRequest = { key: selectedReview.key ?? 'calendar-ui:' + crypto.randomUUID(),
      operation: shaped.kind === 'update' ? 'appointment.updated' : 'appointment.created',
      ...(record ? { id: record.id, expectedRevision: record.revision } : {}) };
    setValidationError(null);
    void controller.submit(context, request, () => shaped.kind === 'update'
      ? client.calendar.appointments.update(record!.id, shaped.input, { idempotencyKey: request.key, expectedRevision: record!.revision, signal: context.signal,
        ...(selectedReview.override ? { override: selectedReview.override } : {}) })
      : client.calendar.appointments.create(shaped.input, { idempotencyKey: request.key, signal: context.signal,
        ...(selectedReview.override ? { override: selectedReview.override } : {}) }));
  }
  const [validationError, setValidationError] = useState<string | null>(null);
  const shaped = calendarAppointmentDraftInput({ draft, timeZone, types: types.value, record,
    participantsEnabled: participantMode.enabled, initialParticipants: participantBase, maxResources: props.maxResources, maxParticipants: props.maxParticipants });
  const baseDisabled = detailPending || stale || ended || !catalogCurrent || !newResourcesCurrent
    || !participantReady || !exactInterval || 'error' in shaped || !!record && !changed;
  const reviewBasis = !rule && props.appointmentOverrides === true && !baseDisabled && 'input' in shaped ? JSON.stringify([scopeKey, session.key,
    record?.id ?? null, record?.revision ?? null, shaped.kind, shaped.input, readRevision ?? null,
    resources.filter(resource => draft.resourceIds.includes(resource.id)).map(resource => [resource.id, resource.revision, resource.active])]) : null;
  const currentReviewBasis = useRef(reviewBasis); currentReviewBasis.current = reviewBasis;
  const { review, state: reviewState } = useCalendarAppointmentReview({
    isCurrent: (context, basis) => alive.current && !context.signal.aborted && isOwnerCurrent() && owner.current.contextClient === client
      && !latest.current.authorityLost && ['editing', 'submitting'].includes(phaseRef.current) && props.appointmentOverrides === true && calendarScopeReadable(client, scopeKey) && currentReviewBasis.current === basis,
    createKey: () => 'calendar-ui:' + crypto.randomUUID(), onEdit: () => controller.edit(),
    onAuthorityLost: () => { setRetired(true); return props.onAuthorityLost(); },
  }, reviewBasis);
  reviewOwner.current = review;
  function beginReview(context: ModalContext<CalendarCommandReceipt>) {
    if (phaseRef.current !== 'editing' || !reviewBasis || baseDisabled || !current(context) || !('input' in shaped)) return;
    // This is a proposed attempt only: no mutation recovery identity is registered here.
    const captured = structuredClone(shaped), id = record?.id, revision = record?.revision;
    void review.review(context, reviewBasis, (key, signal) => captured.kind === 'update'
      ? client.calendar.appointments.reviewUpdate(id!, captured.input, { idempotencyKey: key, expectedRevision: revision!, signal })
      : client.calendar.appointments.reviewCreate(captured.input, { idempotencyKey: key, signal }));
  }
  const reviewEngaged = reviewState.phase !== 'idle';
  const reviewReady = reviewState.phase === 'ready' && reviewState.basis === reviewBasis;
  const validReason = !!reviewState.reason.trim() && reviewState.reason.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(reviewState.reason);
  const expiredReview = reviewState.result?.status === 'reviewable' && Date.parse(reviewState.result.expiresAt) <= Date.now();
  const reviewedSaveReady = !reviewEngaged || reviewReady && (reviewState.result?.status === 'clear'
    || reviewState.result?.status === 'reviewable' && reviewState.selected && validReason && !expiredReview);
  const disabled = state.phase !== 'editing' || baseDisabled || !reviewedSaveReady || !!rule && (!props.onReviewSeries || allDay || reviewEngaged);
  const buffers = { before: draft.bufferBeforeMinutes ?? record?.bufferBeforeMinutes ?? typeSelection.snapshot?.bufferBeforeMinutes ?? 0,
    after: draft.bufferAfterMinutes ?? record?.bufferAfterMinutes ?? typeSelection.snapshot?.bufferAfterMinutes ?? 0 };
  const times = Array.from({ length: 96 }, (_, index) => index * 15);
  const error = state.error ?? validationError;
  if (authorityLost) return null;
  return <ControlledModal<CalendarCommandReceipt> open identityKey={session.key} busy={state.busy}
    dirty={changed || !!rule || reviewState.selected || !!reviewState.reason || state.phase === 'unknown' || state.phase === 'accepted'} error={error}
    onOpenChange={open => { if (!open) props.onClose(); }} descriptor={{ title: record ? 'Edit appointment' : 'New appointment', trigger: session.trigger,
      allowEditingWhilePending: true,
      size: 'sm', customSize: { width: 'var(--calendar-size-420)' }, className: 'calendar-managed-dialog calendar-managed-radius-md',
      body: context => detailPending ? <Stack p="md" gap="sm"><Text>Reauthorizing current appointment details and management…</Text>
        {(authority.status === 'error' || management.status === 'error') && <Button variant="default" onClick={() => { authority.refresh(); management.refresh(); }}>Retry current access</Button>}</Stack>
        : <form noValidate onSubmit={event => { event.preventDefault(); submit(context); }}>
          <AppointmentModalContent event={{ id: record?.id ?? 'draft', title: draft.title, start: draft.start / 60, end: draft.end / 60,
            meta: '', color: '', background: '' }} isAddMode={!record} selectedStartTime={null} selectedEndTime={null}
            startTimeOptions={[]} endTimeOptions={[]} onStartTimeChange={() => {}} onEndTimeChange={() => {}}
            patientOptions={[]} providerOptions={[]} visitTypeOptions={[]} titleMaxLength={512}
            form={{ kind: 'appointment', value: { title: draft.title, date: draft.date, providerId: '', patientId: null, visitType: null,
              recurrence: 'none', location: 'unspecified', notes: '', reminder: null, sendReminder: false, status: record?.lifecycle?.status ?? record?.status ?? 'confirmed' },
              onChange: value => change({ ...(typeof value.title === 'string' ? { title: value.title } : {}), ...(typeof value.date === 'string' ? { date: value.date } : {}) }),
              submitDisabled: disabled, error,
              timeControls: <Stack gap="xs">{allDayMode.enabled && <><Switch label="All-day appointment" checked={allDay} disabled={!editable || !!selectedType} onChange={selectAllDay} />
                {!!selectedType && <Text size="xs" c="dimmed">Explicitly remove the selected appointment type below before choosing all-day. No type is cleared automatically.</Text>}</>}
                {allDay ? <Group gap="xs"><CalendarCivilDateField label="All-day start date" value={draft.date} disabled={!editable} onChange={date => change({ date })} /><Text size="xs">→</Text>
                  <CalendarCivilDateField label="All-day exclusive end date" value={draft.endDate ?? ''} disabled={!editable} onChange={endDate => change({ endDate })} />
                  <Text size="xs" c="dimmed">End date is exclusive · 1–31 calendar days · zero buffers</Text></Group>
                  : <Group gap="xs"><TimePicker label="Start time" value={draft.start} options={times} onChange={start => change({ start })} /><Text size="xs">→</Text>
                    <TimePicker label="End time" value={draft.end} options={times.filter(minute => minute > draft.start)} onChange={end => change({ end })} /></Group>}</Stack>,
              dateControl: allDay ? null : <CalendarCivilDateField value={draft.date} disabled={!editable} onChange={date => change({ date })} />,
              resourceControl: <CalendarAppointmentResourceFields value={draft.resourceIds} resources={resources} disabled={!editable} maxResources={props.maxResources}
                onChange={resourceIds => change({ resourceIds })} />,
              attendeeControl: participantMode.enabled ? selection.fields : <Text size="xs" c="dimmed">Native account participants unavailable for this opening. Contact and guest invitations are unavailable.</Text>,
              appointmentTypeControl: <Stack gap="xs"><CalendarCoreTypeFields value={draft} types={types.value} status={types.status} acceptedType={acceptedType}
                disabled={!editable || allDay} canGoBack={typeHistory.length > 0} onChange={selectType} onRetry={() => { setTypeCursor(null); setTypeHistory([]); types.refresh(); }}
                onPrevious={() => typePage(false)} onNext={() => typePage(true)} />
                {allDay ? <Text size="xs" c="dimmed">All-day appointments are untyped with zero buffers. Switch explicitly to a timed appointment to select a type or buffers.</Text> : <Group gap="xs"><TextInput aria-label="Buffer before in minutes" label="Before · minutes" type="number" min={0} max={1440} step={1}
                  value={Number.isFinite(buffers.before) ? buffers.before : ''} readOnly={!!typeSelection.snapshot} disabled={!editable || types.status !== 'ready'}
                  onChange={event => change({ bufferBeforeMinutes: event.currentTarget.value === '' ? NaN : Number(event.currentTarget.value) })} />
                  <TextInput aria-label="Buffer after in minutes" label="After · minutes" type="number" min={0} max={1440} step={1}
                    value={Number.isFinite(buffers.after) ? buffers.after : ''} readOnly={!!typeSelection.snapshot} disabled={!editable || types.status !== 'ready'}
                    onChange={event => change({ bufferAfterMinutes: event.currentTarget.value === '' ? NaN : Number(event.currentTarget.value) })} /></Group>}</Stack>,
              locationControl: <CalendarVisitFields value={draft} locations={locations.value} status={locations.status} acceptedLocation={acceptedLocation}
                coverageHint={!locationPolicyMode.enabled ? undefined : locationInterval?.interval
                  ? 'Location discovery uses the complete occupied interval, including buffers. Final eligibility is checked when saved.'
                  : locationInterval?.kind === 'unprojected-all-day'
                    ? 'Current resource-compatible locations only. Coverage of these authored dates is checked atomically when saved; no UTC boundaries are guessed.'
                    : 'Choose a valid interval and type to filter locations by occupied coverage. Final eligibility is checked when saved.'}
                disabled={!editable} canGoBack={locationHistory.length > 0} onChange={change} onRetry={locations.refresh}
                onPrevious={() => locationPage(false)} onNext={() => locationPage(true)} />,
              conflictControl: (props.appointmentOverrides === true && state.rejectionCode === 'CALENDAR_BOOKING_CONFLICT' || reviewEngaged) ? <Stack gap="xs" aria-label="Appointment overlap review">
                <Text size="xs">A scheduling conflict does not grant an exception. Only current native review can offer an appointment-overlap choice.</Text>
                {reviewState.phase === 'loading' && <Text size="xs" role="status">Reviewing this exact draft… No mutation has been submitted.</Text>}
                {reviewReady && reviewState.result?.status === 'clear' && <Text size="xs" role="status">No reviewed overlap requires an exception. A normal save still rechecks every requirement.</Text>}
                {reviewReady && reviewState.result?.status === 'non-reviewable' && <Text size="xs" role="status">This request cannot receive an overlap exception. Change the appointment or choose another time.</Text>}
                {reviewReady && reviewState.result?.status === 'reviewable' && <>
                  <Checkbox label="Allow this reviewed appointment overlap" checked={reviewState.selected} disabled={state.phase !== 'editing' || expiredReview}
                    onChange={selected => review.choose(context, reviewBasis!, selected)} />
                  <Text size="xs" c="dimmed">The reason is private. This choice does not waive any other booking requirement.</Text>
                </>}
                {(reviewState.result?.status === 'reviewable' || !!reviewState.reason) && <TextInput label="Private override reason" aria-label="Private override reason" maxLength={1024}
                  value={reviewState.reason} disabled={!editable || !reviewBasis} onChange={event => review.reason(context, reviewBasis!, event.currentTarget.value)} />}
                {!!reviewState.reason && reviewState.result?.status !== 'reviewable' && <Text size="xs" c="dimmed">Your private reason draft is retained but is not submitted by an ordinary save. A fresh reviewed choice is required.</Text>}
                {reviewState.error && <Text size="xs" role="status">{reviewState.error}</Text>}
                {expiredReview && <Text size="xs" role="status">The review expired. Review this draft again.</Text>}
                <Group gap="xs"><Button size="xs" variant="default" disabled={state.phase !== 'editing' || baseDisabled || props.appointmentOverrides !== true || reviewState.phase === 'loading'} onClick={() => beginReview(context)}>Review exception availability</Button>
                  {reviewEngaged && <Button size="xs" variant="subtle" disabled={state.phase !== 'editing'} onClick={() => { if (phaseRef.current === 'editing' && current(context)) review.cancel(); }}>Cancel exception review</Button>}</Group>
              </Stack> : undefined,
              repeatControl: !record && props.onReviewSeries && (!allDay || rule) && state.phase === 'editing' ? <Stack gap="xs">
                <RepeatPicker value={rule} start={draft.date} onChange={next => { controller.edit(); setRule(next); }} />
                {rule && <>
                  <CalendarSelect label="When local time repeats" data={['earlier', 'later']} value={fold}
                    onChange={value => { if (value === 'earlier' || value === 'later') setFold(value); }} />
                  <Text size="xs" c="dimmed">{allDay ? 'All-day series are unavailable. Clear repeat or switch to timed.' :
                    'Dates are a pattern preview, not a reservation. Missing local times are skipped.'}</Text>
                </>}
              </Stack> : <Text size="xs" c="dimmed">{rule ? 'Series review' : 'One-off appointment · recurrence unavailable'}</Text>,
              appearanceControl: <Text size="xs" c="dimmed">{props.clinical ? 'Manage attention from visit details.' : 'Per-appointment appearance and attention unavailable'}</Text>,
              notesControl: <Textarea aria-label="Notes unavailable" disabled value="" placeholder="Notes unavailable · not saved" size="xs" variant="unstyled" />,
              reminderControl: <Text size="xs" c="dimmed">{props.reminders ? 'Reminders follow server policy.' : 'Automatic reminders unavailable'}</Text>,
              sendReminderControl: <Switch label="Send reminder · unavailable" checked={false} disabled />,
              telehealthControl: draft.visitMode === 'video' ? <Text size="xs" c="dimmed">Video visit mode only · no provider call link is configured</Text> : null,
              workflowControl: <Text size="xs" c="dimmed">{props.clinical ? 'Visit progress, lobby and attention are reviewed in details. Status changes use current authorized transition actions.' : 'Clinical progress, lobby and attention unavailable. Status changes use current authorized transition actions, separately from this scheduling save.'}</Text>,
              notice: `Scheduling timezone · ${timeZone}. One atomic save reserves the complete resource set and supported fields. No invitation is sent.`,
              warning: stale ? 'The appointment changed. Your draft is preserved without rebasing; close and review current details.'
                : !exactInterval ? 'This exact-instant appointment cannot be represented by the minute-precision editor. Use the native API; no time will be clipped.' : undefined,
            }} footer={<><Button variant="default" size="xs" onClick={() => { void context.requestClose('cancel'); }}>Close</Button>
              <Group gap="xs">{state.phase === 'unknown' && state.request && <Text size="xs">Original request · {state.request.key}</Text>}
                {state.phase === 'unknown' ? <Button size="xs" disabled={state.busy} onClick={() => { void controller.reconcile(context); }}>Reconcile original request</Button>
                  : <Button size="xs" type="submit" disabled={disabled}>{state.phase === 'submitting' ? 'Submitting…' : state.phase === 'accepted' ? 'Submitted revision accepted'
                    : rule ? 'Review series…' : reviewReady && reviewState.result?.status === 'reviewable' && reviewState.selected ? 'Save with reviewed overlap' : record ? 'Save appointment' : 'Create appointment'}</Button>}</Group></>} />
        </form>,
    }} />;
}
