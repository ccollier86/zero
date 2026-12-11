/** Runs only in an isolated loopback fixture. Login, scheduling and review use the application SDK. */
import { createRoot } from 'react-dom/client';
import { ClientProvider } from '../../../frontend/client/client-context';
import { createClient } from '../../../frontend/client/sdk';
import { ModalManager } from '../../../modals/modal-manager';
import { TooltipProvider } from '../../tooltip';
import { ConnectedCalendarWorkspace } from '../components/calendar-workspace';
import { CalendarSelfBookingForm } from '../components/calendar-self-booking';
import '../styles/calendar-tokens.css';

const client = createClient({ url: location.origin, tables: {}, auth: true, autoConnect: false });
const password = 'Fixture-only-password-123!';
const manager = 'booking-manager';
const register = (username: string) => client.register({ username, password, email: username + '@example.test' });

async function seed() {
  await register(manager);
  const person = await client.calendar.resources.create({ kind: 'person', label: 'Private staff', timeZone: 'UTC' },
    { idempotencyKey: 'provider' });
  const secondary = await client.calendar.resources.create({ kind: 'person', label: 'Private alternate', timeZone: 'UTC' },
    { idempotencyKey: 'alternate' });
  const type = await client.calendar.types.create({ label: 'Private visit', durationMinutes: 30 }, { idempotencyKey: 'type' });
  return { typeId: type.id, resourceId: person.id, secondaryId: secondary.id };
}

async function mount(username: string) {
  if (username === manager) await client.login(manager, password);
  else await register(username);
  const caps = await client.calendar.capabilities.get();
  if (!caps.selfBooking || !client.user) throw new Error('Synthetic session is not ready');
  createRoot(document.getElementById('root')!).render(<ClientProvider client={client}>
    <ModalManager><TooltipProvider>
      {caps.manage ? <main style={{ display: 'flex', height: '95dvh' }}>
        <ConnectedCalendarWorkspace displayTimeZone="UTC" initialView="day" />
      </main> : <CalendarSelfBookingForm booking={client.calendar.selfBooking!} intakeId="consult"
        scopeKey="isolated-session" from={new Date(Date.now() + 86_400_000).toISOString()} />}
    </TooltipProvider></ModalManager>
  </ClientProvider>);
  return caps.manage;
}
async function pending() {
  return client.calendar.selfBooking!.pending();
}
let slot = '';
async function prepareRace(from: string) {
  if (!client.user) await register('booking-third');
  const { items } = await client.calendar.selfBooking!.offers({ intakeId: 'race', from });
  slot = items[0]!.slot;
  return items[0]!.startAt;
}
async function race() {
  try {
    const result = await client.calendar.selfBooking!.confirm({ intakeId: 'race', slot, consent: true },
      { idempotencyKey: 'same-key' });
    return result.status + ':' + result.provider.alias;
  } catch (error) {
    return (error as { code: string }).code;
  }
}
Object.assign(window, { seed, mount, pending, prepareRace, race });
