/** Isolated fixture. No network, credentials, storage, provider delivery or operational actions. */
import { createRoot } from 'react-dom/client';
import type { CalendarAppointmentView, CalendarCapabilities, CalendarResourceView } from '../../../calendar/contracts';
import { ClientProvider } from '../../../frontend/client/client-context';
import type { Client } from '../../../frontend/client/sdk';
import { ModalManager } from '../../../modals/modal-manager';
import { TooltipProvider } from '../../tooltip';
import { ConnectedCalendarWorkspace } from '../components/calendar-workspace';
import '../styles/calendar-tokens.css';

const capabilities: CalendarCapabilities = { manage: true, timeZone: 'UTC', createOwn: true, participants: false, clinical: true, recurrence: true,
  locationPolicies: true, allDayAppointments: true, limits: { maxPageSize: 100, maxRangeDays: 31, maxResources: 16, maxParticipants: 20 } };
const catalog: CalendarResourceView[] = Array.from({ length: 15 }, (_, i) => ({
  id: 'staff-' + i, label: 'Staff ' + (i + 1), revision: 1, kind: 'person', timeZone: 'UTC', ownerId: null, active: true,
  allowed: ['manage', 'details', 'book', 'busy'],
}));
const record: CalendarAppointmentView = { id: 'synthetic', revision: 3, resourceIds: ['staff-0'], title: 'Synthetic visit', status: 'confirmed',
  timeZone: 'UTC', startAt: '2026-11-16T10:00:00.000Z', endAt: '2026-11-16T11:00:00.000Z', createdBy: 'staff',
  bufferBeforeMinutes: 0, bufferAfterMinutes: 0, visit: { mode: 'video' },
  clinical: { stage: 'waiting', waitingRoom: 'virtual', attention: 'running-late', arrivedAt: '2026-11-16T09:55:00.000Z', reason: null } };
const page = (items: readonly unknown[] = []) => ({ items, truncated: false, nextAfter: null });
const watch = (data: unknown) => (_query: unknown, publish: (item: unknown) => void) => { publish(data); return () => {}; };
const client = { calendar: {
  capabilities: { watch: watch(capabilities).bind(null, null) },
  resources: { watch: (query: { regions?: string[] }, publish: (item: unknown) => void) => watch(page(query.regions?.length ? [] : catalog))(query, publish) },
  locations: { watch: watch(page([{ id: 'location-1', label: 'North', region: 'Remote', active: true, revision: 1 }])) },
  types: { watch: watch(page()) },
  appointments: { watch: watch(page([record])), watchDates: watch(page()), get: async () => record,
    watchTransitions: watch({ id: record.id, revision: record.revision, status: record.status, policyRevision: 1,
      allowed: [{ status: 'cancelled', requiresReason: true }],
      clinical: { stages: ['scheduled', 'waiting', 'in-session'], waitingRooms: ['none', 'virtual'], attention: ['none', 'running-late'], requiresReason: true } }) },
  blocks: { watch: watch(page()) },
  lifecycle: { watch: watch({ extended: true, revision: 1, noShowReason: 'optional', cancellationReason: 'required' }).bind(null, null) },
  series: { async create(value: unknown) {
    document.querySelector('output')!.textContent = JSON.stringify(value);
    throw new Error('Synthetic transport outcome unknown');
  } },
} } as unknown as Client;
createRoot(document.getElementById('root')!).render(<ClientProvider client={client}>
  <ModalManager><TooltipProvider><main style={{ display: 'flex', height: '95dvh' }}>
    <ConnectedCalendarWorkspace displayTimeZone="UTC" initialDateKey="2026-11-16" initialView="day" />
  </main><output hidden /></TooltipProvider></ModalManager>
</ClientProvider>);
