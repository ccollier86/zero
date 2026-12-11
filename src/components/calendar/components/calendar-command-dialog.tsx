'use client';
/** One native owner and one pre-dispatch receipt slot for every staff command. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ControlledModal, type ModalContext } from '@zero/framework/modals';
import type { CalendarCommandReceipt, CalendarRequestOptions } from '../../../calendar/contracts';
import type { Client } from '../../../frontend/client/sdk';
import { calendarScopeReadable } from '../../../frontend/client/calendar-hooks';
import type { CalendarPendingRequest } from '../models/calendar-workspace-model';
import { Button, Group, Stack, Text } from './calendar-ui';
import { useCalendarDraftMutation } from './use-calendar-draft-mutation';

export interface CalendarCommandOwner {
  client: Client;
  scopeKey: string;
  trigger?: HTMLElement;
  onUnknown(request: CalendarPendingRequest): void;
  onRejected(request: CalendarPendingRequest): void;
  onAccepted(request: CalendarPendingRequest): void;
  onAuthorityLost(): void;
  onClose(): void;
}

interface CommandProps<T> extends CalendarCommandOwner {
  title: string;
  action: string;
  operation: CalendarCommandReceipt['operation'] | ((draft: T) => CalendarCommandReceipt['operation']);
  /** Omit only for a creation. Re-rendering with a newer revision invalidates the opening. */
  target?: { id: string; revision: number };
  initial: T;
  blocked?: string;
  destructive?: boolean;
  validate?(value: T): string | null;
  fields(value: T, change: (next: T) => void): ReactNode;
  dispatch(value: T, options: CalendarRequestOptions): Promise<CalendarCommandReceipt>;
}

export function CalendarCommandDialog<T>(props: CommandProps<T>) {
  const { client, scopeKey, target, operation } = props;
  const [base] = useState(() => ({ target, operation, initial: props.initial }));
  const [draft, setDraft] = useState(base.initial);
  const [retired, setRetired] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const stale = target?.id !== base.target?.id || target?.revision !== base.target?.revision
    || typeof operation === 'string' && operation !== base.operation;
  const diagnostic = stale ? 'The source revision changed. Close and review current data before saving.' : props.blocked || props.validate?.(draft);
  const { state, controller } = useCalendarDraftMutation({
    ...props,
    isCurrent: context => alive.current && !retired && !context.signal.aborted && calendarScopeReadable(client, scopeKey),
    readReceipt: (key, signal) => client.calendar.receipts.get(key, { signal }),
    onAuthorityLost() { setRetired(true); props.onAuthorityLost(); },
  });
  const active = useRef({ draft, diagnostic });
  active.current = { draft, diagnostic };
  function submit(context: ModalContext<CalendarCommandReceipt>) {
    if (active.current.draft !== draft || active.current.diagnostic || state.phase !== 'editing') return;
    const key = 'calendar-ui:' + crypto.randomUUID();
    const request = { key, operation: typeof operation === 'string' ? operation : operation(draft),
      ...(target ? { id: target.id, expectedRevision: target.revision } : {}) };
    void controller.submit(context, request, () => props.dispatch(draft, { idempotencyKey: key, signal: context.signal }));
  }
  if (retired) return null;
  return <ControlledModal<CalendarCommandReceipt> open identityKey={JSON.stringify([base.operation, base.target?.id, base.target?.revision])}
    busy={state.busy} dirty={draft !== base.initial} error={state.error} onOpenChange={open => { if (!open) props.onClose(); }}
    descriptor={{ title: props.title, trigger: props.trigger, size: 'md', customSize: { width: 'var(--calendar-size-560)' },
      className: 'calendar-managed-dialog calendar-managed-radius-md', allowEditingWhilePending: true,
      body: context => <form onSubmit={event => { event.preventDefault(); submit(context); }}>
        <Stack p="md" gap="md">
          {props.fields(draft, next => { controller.edit(); setDraft(next); })}
          {state.phase === 'editing' && diagnostic && <Text size="xs" role="status">{diagnostic}</Text>}
          {state.error && <Text size="xs" role="alert">{state.error}</Text>}
          {state.phase === 'unknown' && <Text size="xs">Original request · {state.request?.key}</Text>}
          <Group justify="space-between">
            <Button variant="subtle" onClick={() => { void context.requestClose('cancel'); }}>Close</Button>
            {state.phase === 'unknown'
              ? <Button disabled={state.busy} onClick={() => { void controller.reconcile(context); }}>Reconcile original request</Button>
              : <Button type="submit" color={props.destructive ? 'red' : 'blue'} disabled={state.phase !== 'editing' || !!diagnostic}>
                {state.busy ? 'Submitting…' : state.phase === 'accepted' ? 'Accepted' : props.action}
              </Button>}
          </Group>
        </Stack>
      </form> }} />;
}
