'use client';

/** Account security. The server verifies the password, session and matching provider identity. */
import * as React from 'react';
import { useAuth, useAuthConfig, type AuthSocialProvider } from '../../frontend/client/auth-hooks';
import { useAuthorizationScopeBoundary } from '../../frontend/client/authorization-scope-hooks';
import { consumeSocialReturn, socialFailure, socialReturnPath } from '../auth/social-browser';
import { SocialMark, socialNames } from '../auth/social-provider';
import { PasswordInput } from '../auth/password-input';
import { Button } from '../ui/button';
import { Label } from '../ui/label';

export function ProfileSocialConnections({ blocked }: { blocked: boolean }) {
  const auth = useAuth();
  const config = useAuthConfig();
  const boundary = useAuthorizationScopeBoundary();
  const providers = config.config?.socialProviders;
  if (!boundary.ready || !auth.isAuthenticated || !auth.user || config.status !== 'ready'
    || config.bootstrapRequired || !providers?.length) return null;

  return <Connections key={JSON.stringify([boundary.key, auth.user.userId, providers])}
    auth={auth} providers={providers} blocked={blocked} />;
}

function Connections({ auth, providers, blocked }: {
  auth: ReturnType<typeof useAuth>;
  providers: readonly AuthSocialProvider[];
  blocked: boolean;
}) {
  const { listSocialLinks, finishSocialLink } = auth;
  const [links, setLinks] = React.useState<readonly AuthSocialProvider[] | null>(null);
  const [selected, setSelected] = React.useState<AuthSocialProvider | null>(null);
  const [password, setPassword] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [refresh, setRefresh] = React.useState(0);
  const mounted = React.useRef(false);
  const busy = React.useRef(false);
  const prefix = React.useId();
  const trigger = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  React.useEffect(() => {
    let active = true;
    // Defer consumption until StrictMode has retired its provisional effect.
    void Promise.resolve().then(async () => {
      if (!active) return;
      setError(null);
      try {
        const marker = consumeSocialReturn();
        if (marker && providers.includes(marker.provider)) {
          const { provider, attemptId } = marker;
          try {
            const result = await finishSocialLink(provider, attemptId);
            if (active && result?.linked) setNotice(`${socialNames[provider]} connected.`);
          } catch (cause) {
            if (active) setError(socialFailure('finishSocialLink', cause));
          }
        }
        if (!active) return;
        const current = await listSocialLinks();
        if (active && current) setLinks(current.providers);
      } catch (cause) {
        if (active) setError(socialFailure('listSocialLinks', cause));
      }
    });
    return () => { active = false; };
  }, [providers, finishSocialLink, listSocialLinks, refresh]);

  function cancel() {
    if (busy.current) return;
    setSelected(null);
    setPassword('');
    setError(null);
    trigger.current?.focus();
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !links || !password || busy.current || blocked) return;
    const unlink = links.includes(selected);
    busy.current = true;
    setPending(true);
    setPassword('');
    setError(null);
    try {
      if (unlink) {
        await auth.unlinkSocialProvider(selected, password);
        // Guardian retires the signed-in page and its session through the normal logout barrier.
      } else {
        const result = await auth.startSocialLink(selected, socialReturnPath(), password);
        if (mounted.current && result) location.assign(result.url);
      }
    } catch (cause) {
      if (mounted.current) setError(socialFailure(unlink ? 'unlinkSocialProvider' : 'startSocialLink', cause));
    } finally {
      busy.current = false;
      if (mounted.current) setPending(false);
    }
  }

  return <section aria-label="Connected sign-in methods" className="mt-4 grid min-w-0 gap-3">
    {notice && <p role="status" className="text-sm text-foreground">{notice}</p>}
    {blocked && <p className="profile-settings__hint">Save or discard profile changes before managing sign-in methods.</p>}
    {!links && !error && <p role="status" className="profile-settings__hint">Checking sign-in methods…</p>}
    {links && providers.map(provider => {
      const linked = links.includes(provider);
      const name = socialNames[provider];
      const open = selected === provider;
      return <div key={provider} className="min-w-0 space-y-2">
        <div className="profile-settings__security-row">
          <div className="flex items-center gap-3">
            <SocialMark provider={provider} />
            <div><span className="font-medium">{name}</span>
              <p className="profile-settings__hint">{linked ? 'Connected' : 'Not connected'}</p></div>
          </div>
          <Button type="button" variant="outline" size="sm" aria-expanded={open}
            disabled={blocked || pending || (!!selected && !open)}
            aria-label={open ? `Cancel ${name}` : `${linked ? 'Disconnect' : 'Connect'} ${name}`}
            onClick={e => {
              if (open) return cancel();
              trigger.current = e.currentTarget;
              setSelected(provider);
              setNotice(null);
              setError(null);
            }}>{open ? 'Cancel' : linked ? 'Disconnect' : 'Connect'}</Button>
        </div>
        {open && <form data-zero-auth-form className="grid min-w-0 gap-2 rounded-lg border border-border p-3"
          onSubmit={submit} aria-busy={pending} onKeyDown={e => { if (e.key === 'Escape') cancel(); }}>
          <p className="profile-settings__hint" id={prefix + '-help'}>{linked
            ? `Disconnecting ${name} signs you out on every device. Sign back in with your password.`
            : `Confirm your password here, then choose a ${name} account with the same verified email.`}</p>
          <Label htmlFor={prefix}>Current password</Label>
          <PasswordInput id={prefix} aria-describedby={prefix + '-help'} autoComplete="current-password"
            autoFocus required disabled={pending || blocked} value={password} onChange={e => setPassword(e.target.value)} />
          <Button type="submit" variant={linked ? 'destructive' : 'default'}
            disabled={blocked || !password || pending}>{pending ? 'Please wait…'
              : linked ? 'Disconnect and sign out' : `Continue with ${name}`}</Button>
        </form>}
      </div>;
    })}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!links && error && <Button type="button" variant="outline" size="sm" onClick={() => setRefresh(x => x + 1)}>Retry</Button>}
  </section>;
}
