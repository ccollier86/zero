'use client';

/** A status picker owns requests only while open. Guardian owns all durable state and activity reporting. */
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { useGuardianPresence } from '../../frontend/client/guardian-presence-hooks';
import type { GuardianPresenceOwnSnapshot } from '../../frontend/client/guardian-presence-parser';

type Presence = ReturnType<typeof useGuardianPresence>;
type Receipt = { self: GuardianPresenceOwnSnapshot; deadline: number; signal: AbortSignal };

export function useAccountStatus(presence: Presence | undefined) {
  const getSelf = presence?.getSelf;
  const session = useRef<{ signal: AbortSignal; pending: boolean } | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const saving = !!presence?.saving;

  // Retire stale callbacks on close, including while Radix still holds the exiting menu in its portal.
  useLayoutEffect(() => {
    setReceipt(null);
    setFailed(false);
    if (!getSelf) return;
    const controller = new AbortController();
    session.current = { signal: controller.signal, pending: false };
    return () => { session.current = null; controller.abort(); };
  }, [getSelf, attempt]);

  const run = useCallback(async (action: (signal: AbortSignal) => Promise<GuardianPresenceOwnSnapshot>) => {
    const current = session.current;
    if (!current || current.pending) return;
    current.pending = true;
    const started = performance.now();
    try {
      const self = await action(current.signal);
      if (current.signal.aborted) return;
      // Account for transport delay without trusting the browser's wall clock.
      const ttl = self.intent.expiresAt === null ? Infinity : self.intent.expiresAt - self.capabilities.serverTime;
      if (ttl <= 0) { setFailed(true); return; }
      setReceipt({ self, deadline: started + ttl, signal: current.signal });
    } catch {
      if (!current.signal.aborted) setFailed(true);
    } finally { current.pending = false; }
  }, []);

  // Do not supersede another control's pending mutation receipt with a new read.
  useLayoutEffect(() => {
    if (getSelf && !saving && !receipt && !failed) void run(getSelf);
  }, [getSelf, saving, receipt, failed, run]);

  useLayoutEffect(() => {
    if (!getSelf || !receipt || failed || saving || !Number.isFinite(receipt.deadline)) return;
    const timer = setTimeout(retry, Math.max(0, Math.min(2_147_483_647, receipt.deadline - performance.now())));
    return () => clearTimeout(timer);
  }, [getSelf, receipt, saving, failed, retry]);

  const self = receipt?.self;
  const capabilities = self?.capabilities;
  const choices = (presence?.capabilities?.statuses ?? []).filter(item => item.selectable
    && (!capabilities || capabilities.statuses.some(current => current.key === item.key && current.selectable)));
  const pending = !self || saving;
  const error = failed || !pending && (presence?.self !== self || !capabilities?.enabled
    || capabilities.state !== 'ready' || !capabilities.canSetIntent || !choices.length);
  const choose = (status: string) => {
    if (!presence || !receipt || receipt.signal.aborted || pending || error || !choices.some(item => item.key === status)) return;
    if (performance.now() >= receipt.deadline) { retry(); return; }
    const intent = receipt.self.intent;
    if (intent.status === status) return;
    void run(signal => presence.updateIntent({ status, expectedRevision: intent.revision, expiresAfterMs: null }, signal));
  };
  return { choices, selected: self?.intent.status, error, pending, saving, choose, retry };
}
