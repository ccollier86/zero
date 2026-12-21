'use client';

import { useState } from 'react';
import { useUserTimeZone } from '../../../frontend/client/user-time-zone';
import { parseWallTime, wallTimeDraft } from '../../../time/zone';
import { DatePicker } from './date-picker';
import { formatDatePickerCalendarValue, parseDatePickerCalendarValue } from './date-picker-value';

/** The schema exposes a date picker for an instant. Keep its original clock and precision when changing days. */
export function InstantDateField({ value, disabled, placeholder, onChange }: {
  value: unknown; disabled?: boolean; placeholder?: string; onChange(value: string): void;
}) {
  const zone = useUserTimeZone();
  const epoch = typeof value === 'string' ? Date.parse(value) : NaN;
  const wall = Number.isFinite(epoch) ? wallTimeDraft(epoch, zone) : '';
  const [error, setError] = useState('');
  return <>
    <DatePicker disabled={disabled} placeholder={placeholder} value={parseDatePickerCalendarValue(wall.slice(0, 10))}
      onChange={date => {
        if (!date) { setError(''); onChange(''); return; }
        const day = formatDatePickerCalendarValue(date);
        try {
          const next = day === wall.slice(0, 10) ? new Date(epoch).toISOString() : parseWallTime(day + (wall.slice(10) || 'T00:00'), zone);
          setError('');
          onChange(next);
        } catch (cause) { setError(cause instanceof Error ? cause.message : 'Choose a valid local date.'); }
      }} />
    {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
  </>;
}
