/** Real SDK, hooks and form surfaces. Browser routes are fulfilled by the synthetic test. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ClientProvider } from '../../frontend/client/client-context';
import { createClient } from '../../frontend/client/sdk';
import { useAuth } from '../../frontend/client/auth-hooks';
import { UserProfileSecurity } from '../profile-settings/profile-settings-security';
import { AuthLayout } from './auth-layout';
import { LoginForm } from './login-form';
import { RegisterForm } from './register-form';

const client = createClient({ url: location.origin, tables: {}, auth: true,
  autoConnect: new URLSearchParams(location.search).has('sync') });
const profile = location.pathname === '/profile';
let successes = 0;
function success() { document.body.dataset.successes = String(++successes); }
function Content() {
  const auth = useAuth();
  if (profile) return auth.isAuthenticated ? <div className="profile-settings"><UserProfileSecurity /></div> : <p>Signed out</p>;
  if (auth.isAuthenticated) return <p>Signed in</p>;
  return <AuthLayout>{location.pathname === '/register'
    ? <RegisterForm onSuccess={success} />
    : <LoginForm onSuccess={success} socialProviders={location.pathname === '/custom' ? [] : undefined} />}</AuthLayout>;
}
async function render() {
  const params = new URLSearchParams(location.search);
  const restoring = params.get('restore') === '1' && params.has('zero_social');
  if (profile && !restoring) await client.login('synthetic', 'synthetic-only');
  createRoot(document.getElementById('root')!).render(
    <ClientProvider client={client}><StrictMode><Content /></StrictMode></ClientProvider>,
  );
}
void render();
