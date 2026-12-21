'use client';
import { useUserTimeZone } from './user-time-zone';
import { createContext, createElement, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useClientMaybe } from './client-context';
import { readAuthorizationScopeBoundaryKey, useAuthorizationScopeBoundary } from './authorization-scope-hooks';
import type { InternalClient } from './sdk';
import { useOnNewNotification } from './notification-hooks';
import type { Notification } from './notification-hooks';
import { NotificationFeedback, type NotificationSoundKind } from './notification-feedback';
import { isMutedTarget, isQuietHour, soundFor } from './notification-sound-policy';
import { useSoundPreferences } from './notification-preferences';
import { createNotificationAudio, notificationSoundOptions, type NotificationAudio, type NotificationSoundOptions, type NotificationSoundStatus } from './notification-audio';

interface FeedbackContext extends ReturnType<typeof useSoundPreferences> {
  timeZone: string;
  feedback: NotificationFeedback;
  enabled: boolean;
  options: Required<NotificationSoundOptions>;
  status: NotificationSoundStatus;
  muted: boolean;
  setMuted(value: boolean): void;
  preview(tone: NotificationSoundKind): void;
  unlock(): void;
}
const Context = createContext<FeedbackContext | null>(null);
export interface NotificationFeedbackProviderProps {
  /** Off by default. True enables messages, mentions and general notifications. */
  sounds?: boolean | NotificationSoundOptions;
  children: ReactNode;
}
/** AppProvider installs one persistent owner. A custom ClientProvider host can install this explicitly. */
export function NotificationFeedbackProvider({ sounds, children }: NotificationFeedbackProviderProps) {
  const client = useClientMaybe() as InternalClient | null, boundary = useAuthorizationScopeBoundary(client);
  const audio = useRef<NotificationAudio | null>(null);
  const [status, setStatus] = useState<NotificationSoundStatus>('disabled');
  const options = useMemo(() => notificationSoundOptions(sounds), [sounds]);
  const enabled = options.chat || options.notifications || options.mentions;
  const preferences = useSoundPreferences(client, boundary, enabled);
  const { ready, settings, update, storage } = preferences;
  const volume = settings.volume ?? options.volume;
  const disabled = !ready || options.muted || !!settings.muted || volume === 0;
  const timeZone = useUserTimeZone();
  const policy = { timeZone, boundary, ready, settings, options, enabled };
  const latest = useRef(policy);
  latest.current = policy;
  const current = useCallback(() => latest.current.boundary.ready && latest.current.boundary.key === boundary.key
    && readAuthorizationScopeBoundaryKey(client?.auth ?? null, client?._authorizationDataBoundary?.revision ?? 0) === boundary.key,
    [client, boundary.key]);
  // Keep deduplication and visible-chat registrations intact across preference changes.
  const feedback = useMemo(() => new NotificationFeedback(current, (kind, type) => {
    const { settings, options, ready } = latest.current;
    if (!ready || settings.muted || options.muted) return;
    if (settings.quietStatuses?.length) {
      const snapshot = client?.presence?.getSnapshot(), userId = client?.auth?.user?.userId;
      const own = userId && snapshot?.status === 'ready' ? snapshot.observations[userId] : null;
      if (own && !own.stale && settings.quietStatuses.includes(own.status)) return;
    }
    const tone = soundFor(options, settings, kind, type);
    if (tone !== 'off') audio.current?.play(tone, kind === 'mention');
  }, (conversationId, senderId) => {
    const { enabled, ready, settings } = latest.current;
    return enabled && (!ready || !!settings.doNotDisturb || isQuietHour(settings.quietHours, new Date(), latest.current.timeZone)
      || isMutedTarget(settings, conversationId, senderId));
  }), [current, client]);
  useOnNewNotification(notification => feedback.observe(notification));
  useLayoutEffect(() => {
    const owner = createNotificationAudio({ ...options, volume, muted: disabled }, setStatus); audio.current = owner;
    const retire = () => {
      if (readAuthorizationScopeBoundaryKey(client?.auth ?? null, (client as InternalClient | null)?._authorizationDataBoundary?.revision ?? 0) === boundary.key) return;
      if (audio.current === owner) audio.current = null; owner.dispose();
    };
    const offAuth = client?.auth?.subscribe(retire);
    const offData = (client as InternalClient | null)?._authorizationDataBoundary?.subscribe(retire);
    return () => { offAuth?.(); offData?.(); if (audio.current === owner) audio.current = null; owner.dispose(); };
  }, [boundary.key, client, disabled, options.chat, options.notifications, options.mentions]);
  useLayoutEffect(() => { audio.current?.setVolume(volume); }, [volume]);
  const setMuted = useCallback((muted: boolean) => update({ muted }), [update]);
  const preview = useCallback((tone: NotificationSoundKind) => { if (current()) audio.current?.preview(tone); }, [current]);
  const unlock = useCallback(() => { if (current()) audio.current?.unlock(); }, [current]);
  const value = useMemo(() => ({ feedback, timeZone, enabled, options, ready, settings, update, storage, status,
    muted: disabled, setMuted, preview, unlock }),
    [feedback, timeZone, enabled, options, ready, settings, update, storage, status, disabled, setMuted, preview, unlock]);
  return createElement(Context.Provider, { value }, children);
}
/** Optional for low-level compositions. It never creates a second audio owner. */
export function useNotificationFeedbackMaybe(): FeedbackContext | null { return useContext(Context); }
/** Pair controls with application preferences; unlock must run from a user gesture. No old sounds are replayed. */
export function useNotificationSounds(): Omit<FeedbackContext, 'feedback'> {
  const context = useContext(Context);
  if (!context) throw new Error('useNotificationSounds requires AppProvider or NotificationFeedbackProvider.');
  const { feedback: _, ...state } = context; return state;
}
/** Apply native quiet-chat policy to a host-owned desktop alert. Does not create an alert or grant its permission. */
export function useNotificationInterruption(): (notification: Notification) => boolean {
  const context = useContext(Context);
  const allow = useCallback((notification: Notification) => context?.feedback.allowInterruption(notification) ?? false, [context?.feedback]);
  if (!context) throw new Error('useNotificationInterruption requires AppProvider or NotificationFeedbackProvider.');
  return allow;
}
/** Internal primitive also available to custom native conversation compositions. Does not mark anything read. */
export function useNotificationConversation(conversationId: string | null, active: () => boolean): void {
  const context = useContext(Context), current = useRef(active); current.current = active;
  useLayoutEffect(() => {
    if (!context || !conversationId) return;
    return context.feedback.registerConversation(conversationId, () => current.current());
  }, [context?.feedback, conversationId]);
}
