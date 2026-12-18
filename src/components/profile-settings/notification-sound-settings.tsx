'use client';

/** The same preference controls work in the profile and as a standalone settings section. */
import { useState } from 'react';
import { useNotificationFeedbackMaybe } from '../../frontend/client/notification-feedback-provider';
import { useGuardianPresence } from '../../frontend/client/guardian-presence-hooks';
import { SOUND_TYPES, soundFor, type NotificationSoundEvent, type NotificationTone } from '../../frontend/client/notification-sound-policy';
import { cn } from '../../lib/utils';
import { Play } from '../animate-ui/icons/play';
import { Button } from '../ui/button';
import { Switch } from '../ui/switch';
import { TimePicker } from '../ui/time-picker';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';

const tones = { chat: 'Pop', mention: 'Duet', notification: 'Glass', off: 'Silent' };
const labels: Record<NotificationSoundEvent, string> = {
  chat: 'Messages', mention: 'Mentions', notification: 'Notifications',
  info: 'Information', success: 'Success', warning: 'Warnings', error: 'Errors', system: 'System',
};
export interface NotificationSoundSettingsProps {
  readOnly?: boolean;
  className?: string;
}

function Toggle({ label, checked, disabled, onChange }: {
  label: string; checked?: boolean; disabled: boolean; onChange: (checked: boolean) => void;
}) {
  return <label className="profile-settings__security-row min-h-9 cursor-pointer">{label}
    <Switch aria-label={label} checked={!!checked} onCheckedChange={onChange} disabled={disabled} />
  </label>;
}

/** Commit just once at the end of a drag. Keyboard changes commit on key up. */
function Volume({ value, disabled, onCommit }: { value: number; disabled: boolean; onCommit: (volume: number) => void }) {
  const [draft, setDraft] = useState<number>();
  const percent = Math.round((draft ?? value) * 100);
  const commit = () => {
    if (!disabled && draft !== undefined && draft !== value) onCommit(draft);
    setDraft(undefined);
  };
  return <label className="profile-settings__security-row">Volume
    <input className="min-w-16 flex-1 cursor-pointer accent-primary" aria-label="Notification volume" type="range"
      value={percent} min={0} max={100} step={1} disabled={disabled} aria-valuetext={percent + '%'}
      onChange={event => setDraft(event.currentTarget.valueAsNumber / 100)} onBlur={commit}
      onPointerUp={commit} onPointerCancel={() => setDraft(undefined)} onKeyUp={commit} />
    <span className="w-12 text-end tabular-nums">{percent}%</span>
  </label>;
}

function QuietStatuses({ disabled }: { disabled: boolean }) {
  const presence = useGuardianPresence();
  const { settings, update } = useNotificationFeedbackMaybe()!;
  if (presence.status !== 'ready' || !presence.capabilities?.statuses.length) return null;
  const quiet = settings.quietStatuses ?? [];
  return <details className="text-sm"><summary className="cursor-pointer py-2">Silence sounds by status</summary>
    {presence.capabilities.statuses.map(({ key, label }) =>
      <Toggle key={key} label={label} checked={quiet.includes(key)} disabled={disabled}
        onChange={checked => update({ quietStatuses: checked ? [...quiet, key] : quiet.filter(value => value !== key) })} />)}
  </details>;
}

export function NotificationSoundSettings({ readOnly = false, className }: NotificationSoundSettingsProps) {
  const sounds = useNotificationFeedbackMaybe();
  if (!sounds?.enabled) return null;
  const { settings, update, options, ready, status, storage, preview } = sounds;
  const locked = !ready || readOnly, hours = settings.quietHours;
  const toneRow = (event: NotificationSoundEvent) => {
    const category = event === 'chat' || event === 'mention' || event === 'notification' ? event : 'notification';
    const inherit = category !== event;
    const tone = soundFor(options, settings, category, event);
    const label = labels[event];
    return <div key={event} className="profile-settings__security-row">
      <span>{label}</span>
      <div className="flex items-center gap-1">
        <Select disabled={locked} value={inherit ? settings.tones?.[event] ?? 'default' : tone} onValueChange={value => {
          const next = { ...settings.tones };
          if (value === 'default') delete next[event]; else next[event] = value as NotificationTone;
          update({ tones: next });
        }}>
          <SelectTrigger aria-label={label + ' sound'} className="w-28"><SelectValue /></SelectTrigger>
          <SelectContent>{inherit && <SelectItem value="default">Default</SelectItem>}
            {Object.entries(tones).map(([value, name]) => <SelectItem key={value} value={value}>{name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button type="button" size="icon" variant="ghost" className="rounded-full" aria-label={'Preview ' + label.toLowerCase() + ' sound'}
          disabled={tone === 'off' || sounds.muted || status === 'loading' || status === 'unsupported'}
          onClick={() => { if (tone !== 'off') preview(tone); }}><Play aria-hidden="true" /></Button>
      </div>
    </div>;
  };
  return <section className={cn('profile-settings__section', className)} aria-label="Sounds and alerts" data-slot="notification-sound-settings">
    <header className="profile-settings__section-header"><h3>Sounds and alerts</h3>
      <p>{!ready ? 'Loading your preferences…' : storage === 'account' ? 'Changes sync across your signed-in devices.'
        : storage === 'session' ? 'Changes apply to this session.' : 'Changes apply to this account on this device.'}</p>
    </header>
    {ready && <div className="profile-settings__fields">
      <Toggle label="Do not disturb" disabled={locked} checked={settings.doNotDisturb} onChange={doNotDisturb => update({ doNotDisturb })} />
      <p className="profile-settings__hint">Pause sounds and pop-ups, including mentions. New messages still reach your inbox.</p>
      <Toggle label="Play sounds" disabled={locked || options.muted} checked={!options.muted && !settings.muted}
        onChange={checked => sounds.setMuted(!checked)} />
      {!options.muted && !settings.muted && <>
        <Volume value={settings.volume ?? options.volume} disabled={locked} onCommit={volume => update({ volume })} />
        {options.chat && toneRow('chat')}
        {options.mentions && toneRow('mention')}
        {options.notifications && toneRow('notification')}
        {status === 'blocked' && <p role="status" className="profile-settings__hint">Your browser blocked audio. Try a preview to enable it.</p>}
        {status === 'unsupported' && <p role="status" className="profile-settings__hint">This browser does not support audio.</p>}
        {options.notifications && soundFor(options, settings, 'notification') !== 'off' &&
          <details className="text-sm"><summary className="cursor-pointer py-2">Sounds by notification type</summary>
            <div className="profile-settings__fields py-2">{SOUND_TYPES.map(toneRow)}</div>
          </details>}
        <QuietStatuses disabled={locked} />
      </>}
      <Toggle label="Quiet hours" disabled={locked} checked={!!hours}
        onChange={checked => update({ quietHours: checked ? { start: '22:00', end: '07:00' } : null })} />
      {hours && <>
        <div className="grid gap-3 sm:grid-cols-2">{(['start', 'end'] as const).map(field =>
          <div key={field} className="min-w-0"><p className="profile-settings__hint">{field === 'start' ? 'From' : 'Until'}</p>
            <TimePicker value={hours[field]} aria-label={'Quiet hours ' + field} clearable={false} minuteStep={15}
              disabled={locked} onChange={value => update({ quietHours: { ...hours, [field]: value } })} /></div>)}</div>
        <p className="profile-settings__hint">{hours.start === hours.end ? 'Choose different times to pause alerts.'
          : 'Pauses sounds and pop-ups every day in this device’s time zone.'}</p>
      </>}
      {(['mutedPeople', 'mutedConversations'] as const).map(key => settings[key]?.length ?
        <div key={key} className="profile-settings__security-row">
          <span>{key === 'mutedPeople' ? 'Muted people' : 'Muted conversations'} ({settings[key].length})</span>
          <Button type="button" size="sm" variant="outline" disabled={locked}
            onClick={() => update({ [key]: [] })}>{key === 'mutedPeople' ? 'Unmute everyone' : 'Unmute all chats'}</Button>
        </div> : null)}
    </div>}
  </section>;
}
