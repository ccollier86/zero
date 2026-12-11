/** Uses the application SDK and Guardian; no mocked calendar transport or identity. */
import { createRoot } from 'react-dom/client';
import { ClientProvider } from '../../../frontend/client/client-context';
import { createClient } from '../../../frontend/client/sdk';
import { ModalManager } from '../../../modals/modal-manager';
import { TooltipProvider } from '../../tooltip';
import { ConnectedCalendarWorkspace } from '../components/calendar-workspace';
import '../styles/calendar-tokens.css';

const client = createClient({ url: location.origin, tables: {}, auth: true, autoConnect: false });
async function replaceAccount(username: string) {
  if (client.user) await client.logout();
  await client.register({ username, email: username + '@example.test', password: 'Fixture-only-password-123!' });
  if (username === 'scheduler') mount();
  return client.user?.username;
}
Object.assign(window, { replaceAccount });
function mount() {
  createRoot(document.getElementById('root')!).render(<ClientProvider client={client}>
    <ModalManager><TooltipProvider><main style={{ display: 'flex', height: '95dvh' }}>
      <ConnectedCalendarWorkspace displayTimeZone="UTC" initialDateKey="2031-01-01" initialView="day" />
    </main></TooltipProvider></ModalManager>
  </ClientProvider>);
}
