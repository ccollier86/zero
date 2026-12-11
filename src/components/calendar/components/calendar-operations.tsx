'use client';
import { useEffect, useRef, useState } from 'react';
import type { CalendarOperations, CalendarOperationsInspection, CalendarOperationsReceipt, CalendarOperationsRule } from '../../../calendar/operations-contracts';
import { calendarScopeReadable } from '../../../frontend/client/calendar-hooks';
import { CalendarMutationError } from '../../../frontend/client/calendar-mutation';
import type { Client } from '../../../frontend/client/sdk';
import { IconBell, IconRotateClockwise } from './calendar-icons';
import { Badge, Button, Group, Paper, Stack, Text } from './calendar-ui';

export interface CalendarOperationsPanelProps {
  readonly client: Client;
  readonly operations: CalendarOperations | undefined;
  readonly pending: boolean;
  readonly scopeKey: string;
}
type Attempt = Pick<CalendarOperationsReceipt, 'action' | 'ruleId' | 'expected' | 'requestId'> & { scopeKey: string };
// Keep a single original identity through tab changes in this client. Never
// persist a session, a working snapshot or a receipt to browser storage.
const unresolved = new WeakMap<Client, Attempt>();

function matches(attempt: Attempt, receipt: CalendarOperationsReceipt) {
  return attempt.requestId === receipt.requestId && attempt.action === receipt.action && attempt.ruleId === receipt.ruleId
    && attempt.expected.id === receipt.expected.id && attempt.expected.epoch === receipt.expected.epoch
    && attempt.expected.policyDigest === receipt.expected.policyDigest;
}
function actionFor(rule: CalendarOperationsRule) {
  if (rule.state !== 'retired') return 'retire';
  return rule.configured && !rule.pendingControl && rule.downstream?.state !== 'active' ? 'reactivate' : null;
}

export function CalendarOperationsPanel(props: CalendarOperationsPanelProps) {
  return props.operations
    ? <RuleControls key={props.scopeKey} {...props} operations={props.operations} />
    : <Text role="status">Reminder management is unavailable.</Text>;
}

function RuleControls({ operations, pending, client, scopeKey }: CalendarOperationsPanelProps & { operations: CalendarOperations }) {
  const [facts, setFacts] = useState<CalendarOperationsInspection | null>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<CalendarOperationsRule | null>(null);
  const [attempt, setAttempt] = useState(() => {
    const active = unresolved.get(client);
    return active?.scopeKey === scopeKey ? active : undefined;
  });
  const lifetime = useRef<AbortController | null>(null);
  const locked = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); lifetime.current = null; };
  }, [client, operations]);
  useEffect(() => {
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && calendarScopeReadable(client, scopeKey);
    if (!current()) return;
    setFailed(false); setFacts(undefined); setConfirm(null);
    void operations.inspect({ signal: controller.signal }).then(value => {
      if (current()) setFacts(value);
    }, () => { if (current()) setFailed(true); });
    return () => controller.abort();
  }, [operations, client, scopeKey, revision]);

  async function run(rule?: CalendarOperationsRule) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !calendarScopeReadable(client, scopeKey) || pending || locked.current) return;
    const held = unresolved.get(client);
    if (rule && (held?.scopeKey === scopeKey || confirm !== rule || !facts?.rules.includes(rule))) return;
    const action = rule && actionFor(rule);
    const item: Attempt | undefined = rule && action ? {
      scopeKey, ruleId: rule.ruleId, expected: rule.selection, action, requestId: 'calendar-reminder:' + crypto.randomUUID(),
    } : attempt;
    if (!item || !rule && held !== item) return;
    locked.current = true; setBusy(true); setMessage(''); setConfirm(null);
    unresolved.set(client, item); setAttempt(item);
    const current = () => !signal.aborted && calendarScopeReadable(client, scopeKey) && unresolved.get(client) === item;
    try {
      const receipt = rule
        ? await operations[item.action](item.ruleId, { idempotencyKey: item.requestId, expected: item.expected, signal })
        : await operations.requests.get(item.requestId, { signal });
      if (!current()) return;
      if (!receipt || !matches(item, receipt)) { setMessage('No matching receipt is visible yet. Check this request again.'); return; }
      unresolved.delete(client); setAttempt(undefined);
      setMessage(receipt.localState === 'retired'
        ? 'Calendar stopped new reminders for this rule. Already admitted notices can still arrive.'
        : 'Calendar accepted reactivation. Check registration before relying on new reminders.');
      refresh(n => n + 1);
    } catch (error) {
      if (!current()) return;
      if (rule && error instanceof CalendarMutationError && error.idempotencyKey === item.requestId && !error.requiresReconciliation) {
        unresolved.delete(client); setAttempt(undefined);
        setMessage('The rule change was rejected. Check the current rule and your permissions.');
      } else setMessage('The outcome is unknown. Check the original request before making another change.');
      refresh(n => n + 1);
    } finally {
      locked.current = false;
      if (!signal.aborted && calendarScopeReadable(client, scopeKey)) setBusy(false);
    }
  }

  const notices = facts?.effects.reminders;
  const disabled = pending || busy || !!attempt;
  return <Stack gap="sm" aria-label="Reminder delivery">
    <Group justify="space-between">
      <Group gap="xs"><IconBell /><Text fw={600}>Appointment reminders</Text></Group>
      <Button variant="default" disabled={busy} onClick={() => refresh(n => n + 1)}><IconRotateClockwise />Refresh status</Button>
    </Group>
    {message && <Text role="status">{message}</Text>}
    {attempt && <Stack gap="xs">
      <Text size="xs" style={{ overflowWrap: 'anywhere' }}>Original request · {attempt.requestId}</Text>
      <Button variant="light" disabled={pending || busy} onClick={() => { void run(); }}>Check original request</Button>
    </Stack>}
    {failed ? <Text role="alert">Cannot read reminder status. Check your permissions or refresh.</Text>
      : facts === undefined ? <Text role="status">Checking reminder status…</Text>
        : !facts?.rules.length ? <Text>No reminder rules have been registered for this calendar yet.</Text> : <>
          {facts.rules.map(rule => {
            const action = actionFor(rule), label = action === 'retire' ? 'Retire' : 'Reactivate';
            return <Paper withBorder key={rule.ruleId} p="sm"><Stack gap="xs">
              <Group justify="space-between" gap="xs">
                <Text fw={600} style={{ overflowWrap: 'anywhere' }}>{rule.ruleId}</Text>
                <Badge color={rule.state === 'active' ? 'green' : 'gray'}>{rule.state}</Badge>
              </Group>
              <Text size="xs">Generation {rule.selection.epoch} · Jobs: {rule.downstream?.state ?? 'not registered'}
                {rule.downstream && !rule.downstream.matchesPolicy ? ' · different policy' : ''}{!rule.configured ? ' · removed from configuration' : ''}</Text>
              {rule.pendingControl && <Text size="xs" role="status">Pending: {rule.pendingControl.action}
                {rule.pendingControl.lastFailure && ' · ' + rule.pendingControl.lastFailure}</Text>}
              {rule.capacity && <Text size="xs" c="dimmed">{rule.capacity.activeSchedules.remaining} working schedule slots left for this rule</Text>}
              {action && (confirm !== rule
                ? <Group><Button variant="default" disabled={disabled} onClick={() => setConfirm(rule)}>{label} rule…</Button></Group>
                : <>
                  <Text>{action === 'retire' ? 'Stop new reminders for this rule? Notices already admitted can still arrive.'
                    : 'Start a new generation for future appointment changes? Existing appointments are not backfilled.'}</Text>
                  <Group>
                    <Button variant="subtle" disabled={busy} onClick={() => setConfirm(null)}>Cancel</Button>
                    <Button color={action === 'retire' ? 'red' : 'blue'} disabled={disabled} onClick={() => { void run(rule); }}>Confirm {label.toLowerCase()}</Button>
                  </Group>
                </>)}
            </Stack></Paper>;
          })}
          {(facts.dispatch.blocked || facts.dispatch.unknown) && <Text role="alert">Some scheduling requests are blocked or unresolved.</Text>}
          {notices?.reviewRequired ? <Text role="alert">A reminder needs manual review. Do not resend without evidence.</Text>
            : facts.effects.admittedButUnsettled && <Text role="status">Some reminder outcomes are still unknown.</Text>}
          {notices?.nativeNotice && <Text size="xs">In-app notices accepted. This does not confirm they were read.</Text>}
          {notices?.email?.accepted && <Text size="xs">The email provider accepted some reminders. Delivery is not confirmed.</Text>}
          {notices?.email?.partial && <Text role="alert">Some email reminders were accepted for only part of their audience.</Text>}
          {notices?.email?.rejected && <Text role="alert">The email provider rejected some recipients.</Text>}
          {notices?.email?.suppressed && <Text size="xs">Some emails were stopped before sending.</Text>}
          {notices?.email?.unknown && <Text role="alert">Some email outcomes are unknown. Check provider evidence before taking action.</Text>}
          {notices?.emptyAudience && <Text size="xs">Some reminders had no eligible recipients.</Text>}
          <Text size="xs" c="dimmed">{facts.retained.intents.remaining} reminder records and {facts.retained.policies.remaining} policy versions remaining.
            Calendar and Jobs report separately. Retiring a rule does not make its history safe to remove.</Text>
        </>}
  </Stack>;
}
