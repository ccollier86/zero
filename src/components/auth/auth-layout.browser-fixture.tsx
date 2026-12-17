/** Synthetic presentation fixture. No credentials or sign-in requests. */
import { createRoot } from 'react-dom/client';
import { ClientProvider } from '../../frontend/client/client-context';
import { createClient } from '../../frontend/client/sdk';
import { AuthLayout } from './auth-layout';
import { LoginForm } from './login-form';
import { RegisterForm } from './register-form';
import { ForgotPasswordForm } from './forgot-password-form';
import { PasswordInput } from './password-input';
import { OTPInput } from './otp-input';

const client = createClient({ url: location.origin, tables: {}, auth: false, autoConnect: false });
const login = <LoginForm respectRegistrationPolicy={false}
  socialProviders={['LongSyntheticProviderWithNoNaturalBreaks', 'Second provider'].map(name => ({ name, icon: null, onClick() {} }))} />;
createRoot(document.getElementById('root')!).render(<ClientProvider client={client}>
  {location.pathname === '/fields' ? <main>
    {login}
    <RegisterForm respectRegistrationPolicy={false} fields={['firstName', 'lastName', 'email', 'username', 'password']} />
    <ForgotPasswordForm respectEmailPolicy={false} />
    <PasswordInput aria-label="Shared password" className="text-xs" />
  </main> : <AuthLayout appName="LongSyntheticOrganizationWithoutNaturalBreaks" logo={<svg width="960" height="40" aria-hidden="true" />}>
    {login}
    <OTPInput value="" onChange={() => {}} />
  </AuthLayout>}
</ClientProvider>);
