/** Mount the real sign-in controls, application provider and workspace on one synthetic origin. */
import { createRoot } from 'react-dom/client';
import { useAuth } from '../../frontend/client/auth-hooks';
import { AppProvider } from '../../frontend/client/app-provider';
import { AuthLayout } from '../auth/auth-layout';
import { LoginForm } from '../auth/login-form';
import { Button } from '../ui/button';
import { AppShell } from './app-shell';

const params = new URLSearchParams(location.search);

/** Keep a tall inner region and multiple header actions so clipped navigation is detectable. */
function Example() {
  const { isAuthenticated } = useAuth();
  if (!isAuthenticated && !params.has('document')) return <AuthLayout appName="Test workspace" background="plain">
    <LoginForm />
  </AuthLayout>;
  const documentMode = params.has('document');
  return <AppShell contentMode={documentMode ? 'document' : 'workspace'}
    brand={{ name: 'Test workspace', href: '#first' }}
    nav={[{ label: 'Folders', items: Array.from({ length: 28 }, (_, i) => ({ label: 'Folder ' + (i + 1), href: '#folder-' + i })) }]}
    header={{ title: 'Upcoming appointments and other events', actions: <>
      <Button type="button" variant="ghost">New appointment</Button>
      <Button type="button" variant="outline">Filter appointments</Button>
    </> }}>
    <div data-testid="rows" className={documentMode ? '' : 'min-h-0 flex-1 overflow-y-auto'}>
      {Array.from({ length: 80 }, (_, i) => <p key={i} className="p-3">Appointment {i + 1}</p>)}
    </div>
  </AppShell>;
}

createRoot(document.getElementById('root')!).render(
  <AppProvider url={location.origin} tables={{}} initialPathname="/login" publicPaths={['/login']} auth presence={false}>
    <Example />
  </AppProvider>,
);
