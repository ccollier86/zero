'use client';

import { useCallback } from 'react';
import { useGuardianPresence } from '../../frontend/client/guardian-presence-hooks';
import { guardianAvatarPresence } from '../../frontend/client/guardian-presence-presentation';
import type { GuardianPresenceClientSnapshot } from '../../frontend/client/guardian-presence-client';
import type { MessagingParticipant } from '../../messaging/presentation';

/** One feed subscription per consumer; never creates activity trackers or grants chat access. */
export function useMessagingPresence() {
  const presence = useGuardianPresence();
  const presenceFor = useCallback((participant: MessagingParticipant) => participant.kind === 'user'
    ? guardianAvatarPresence(presence, participant.id) : undefined, [presence.status, presence.capabilities, presence.observations]);
  return { status: presence.status, presenceFor };
}

/** Guardian updates the row on status, connection or owner changes. It never reports last activity here. */
export function conversationHeaderPresence(snapshot: GuardianPresenceClientSnapshot, participant: MessagingParticipant) {
  const observation = snapshot.observations[participant.id], policy = snapshot.capabilities;
  if (participant.kind !== 'user' || observation?.userId !== participant.id || !policy?.enabled || policy.state !== 'ready') return;
  const presence = guardianAvatarPresence(snapshot, participant.id);
  if (!presence || observation.status !== 'away') return presence;
  if (!observation.connected || observation.freshUntil <= policy.serverTime) return;

  // Sync advances the owner's deadline at each checkpoint. Use that confirmed server time
  // as a lower bound so a skewed device clock cannot inflate the duration. No extra timer.
  const confirmedAt = Math.max(policy.serverTime, observation.freshUntil - policy.ownerLeaseDurationMs);
  const minutes = Math.floor((confirmedAt - observation.updatedAt) / 60_000);
  if (!Number.isSafeInteger(minutes) || minutes < 1 || observation.updatedAt <= 0) return presence;
  const elapsed = minutes < 60 ? minutes + ' min' : minutes < 1440 ? Math.floor(minutes / 60) + ' hr'
    : Math.floor(minutes / 1440) + (minutes < 2880 ? ' day' : ' days');
  return { ...presence, label: presence.label + ' for ' + elapsed };
}
