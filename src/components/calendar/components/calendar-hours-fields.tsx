'use client';
import { useEffect, useRef, useState } from 'react';
import type { CalendarAvailabilityPolicyInput, CalendarAvailabilityWindow } from '../../../calendar/contracts';
import type { CalendarWorkingHoursWindow } from '../../../calendar/working-hours-contracts';
import { calendarUtcField } from '../models/calendar-management-model';
import { Button, Checkbox, Group, Stack, Text, TextInput } from './calendar-ui';
import { CalendarCivilDateField } from './calendar-civil-date-field';
import { CalendarSelect } from './calendar-select';
import { TimePicker } from './time-picker';

interface Fields<T> { value: T; onChange(value: T): void }
const quarterHours = Array.from({ length: 96 }, (_, i) => i * 15);
function UtcMoment({ label, value, onChange }: Fields<string> & { label: string }) {
  const [date, setDate] = useState(value.slice(0, 10)), [time, setTime] = useState(value.slice(11, -1));
  const last = useRef(value);
  useEffect(() => {
    if (last.current === value) return;
    last.current = value;
    setDate(value.slice(0, 10)); setTime(value.slice(11, -1));
  }, [value]);
  function update(day: string, clock: string) {
    setDate(day); setTime(clock);
    last.current = calendarUtcField(day + 'T' + clock);
    onChange(last.current);
  }
  return <Stack gap="xs">
    <Text size="xs">{label} · UTC</Text>
    <CalendarCivilDateField label={label + ' date · UTC'} value={date} onChange={day => update(day, time)} />
    <TextInput required aria-label={label + ' time · UTC'} placeholder="HH:MM:SS.sss" maxLength={12}
      value={time} onChange={event => update(date, event.currentTarget.value)} />
  </Stack>;
}

export function CalendarUtcInterval({ value, onChange }: Fields<CalendarAvailabilityWindow>) {
  return <div className="calendar-form-pair">{(['startAt', 'endAt'] as const).map(field =>
    <UtcMoment key={field} label={field === 'startAt' ? 'Start' : 'End'} value={value[field]} onChange={next => onChange({ ...value, [field]: next })} />
  )}</div>;
}

export function CalendarUtcWindows({ value, onChange, limit = 100 }: Fields<readonly CalendarAvailabilityWindow[]> & { limit?: number }) {
  return <Stack gap="xs">
    {value.map((window, index) => <div key={index} className="calendar-setting-row">
      <CalendarUtcInterval value={window} onChange={next => onChange(value.map((item, i) => i === index ? next : item))} />
      <Button variant="subtle" aria-label={`Remove UTC interval ${index + 1}`} onClick={() => onChange(value.filter((_, i) => i !== index))}>Remove</Button>
    </div>)}
    <Button variant="default" disabled={value.length >= limit} onClick={() => onChange([...value, { startAt: '', endAt: '' }])}>Add UTC interval</Button>
  </Stack>;
}

function WallWindows({ value, onChange, label }: Fields<readonly CalendarWorkingHoursWindow[]> & { label: string }) {
  return <Stack gap="xs">
    <Group justify="space-between"><Text fw="var(--calendar-weight-medium)" size="sm">{label}{!value.length && ' · closed'}</Text>
      <Button size="compact-xs" variant="subtle" disabled={value.length >= 8}
        onClick={() => onChange([...value, { startMinute: 540, endMinute: 1020 }])}>Add hours</Button></Group>
    {value.map(({ startMinute, endMinute }, index) => {
      const update = (start: number, end: number) => onChange(value.map((item, i) => i === index ? { startMinute: start, endMinute: end } : item));
      return <Group key={index} gap="xs">
        <TimePicker label={`${label} start ${index + 1}`} value={startMinute} options={quarterHours} onChange={start => update(start, endMinute)} />
        <Text size="xs">to</Text>
        {endMinute !== 1440 && <TimePicker label={`${label} end ${index + 1}`} value={endMinute}
          options={quarterHours.filter(value => value > startMinute)} onChange={end => update(startMinute, end)} />}
        <Checkbox label="End of day" checked={endMinute === 1440} onChange={checked => update(startMinute, checked ? 1440 : 1439)} />
        <Button size="compact-xs" variant="subtle" onClick={() => onChange(value.filter((_, i) => i !== index))}>Remove</Button>
      </Group>;
    })}
  </Stack>;
}

export function CalendarHoursFields({ value, onChange, timeZone }: Fields<CalendarAvailabilityPolicyInput> & { timeZone: string }) {
  return <Stack gap="sm">
    <CalendarSelect label="Working hours" value={value.kind === 'weekly-local-v1' ? 'weekly' : value.mode}
      data={[{ value: 'weekly', label: 'Weekly hours and exceptions' }, { value: 'windows', label: 'Explicit UTC intervals' }, { value: 'unrestricted', label: 'Unrestricted hours' }]}
      onChange={mode => {
        if (mode === 'weekly') onChange({ kind: 'weekly-local-v1', fold: 'earlier', coverage: { from: '', until: '' }, weekly: [], overrides: [] });
        else if (mode === 'windows' || mode === 'unrestricted') onChange({ kind: 'explicit-utc-v1', mode, windows: [] });
      }} />
    <Text size="xs" c="dimmed">Saving replaces the entire hours policy. A date with no hours is closed. Existing reservations remain.</Text>
    {value.kind === 'explicit-utc-v1'
      ? value.mode === 'windows' ? <CalendarUtcWindows value={value.windows} onChange={windows => onChange({ ...value, windows })} />
        : <Text size="sm">No hours restriction. Conflicts and other policies still apply.</Text>
      : <>
        <Text size="sm">Local time · {timeZone}. Outside the coverage dates, new bookings are not qualified.</Text>
        <div className="calendar-form-pair">
          <div><Text size="xs">From</Text><CalendarCivilDateField label="Coverage from" value={value.coverage.from}
            onChange={from => onChange({ ...value, coverage: { ...value.coverage, from } })} /></div>
          <div><Text size="xs">Until (exclusive)</Text><CalendarCivilDateField label="Coverage until" value={value.coverage.until}
            onChange={until => onChange({ ...value, coverage: { ...value.coverage, until } })} /></div>
        </div>
        <CalendarSelect label="When the clock repeats" value={value.fold} data={['earlier', 'later']}
          onChange={fold => { if (fold === 'earlier' || fold === 'later') onChange({ ...value, fold }); }} />
        {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((label, i) =>
          <WallWindows key={label} label={label} value={value.weekly.find(item => item.day === i + 1)?.windows ?? []}
            onChange={windows => onChange({ ...value, weekly: [...value.weekly.filter(item => item.day !== i + 1), { day: i + 1, windows }] })} />)}
        <Text size="sm">Exceptions replace the entire date, including holidays.</Text>
        {value.overrides.map((override, index) => {
          const replace = (next: typeof override) => onChange({ ...value, overrides: value.overrides.map((item, i) => i === index ? next : item) });
          return <Stack gap="xs" key={index}>
            <Group justify="space-between">
              <CalendarCivilDateField label="Exception date" value={override.date} onChange={date => replace({ ...override, date })} />
              <Button variant="subtle" onClick={() => onChange({ ...value, overrides: value.overrides.filter((_, i) => i !== index) })}>Remove date</Button>
            </Group>
            <WallWindows label={override.date || 'Exception'} value={override.windows} onChange={windows => replace({ ...override, windows })} />
          </Stack>;
        })}
        <Button variant="default" disabled={value.overrides.length >= 128}
          onClick={() => onChange({ ...value, overrides: [...value.overrides, { date: '', windows: [] }] })}>Add exception date</Button>
      </>}
  </Stack>;
}
