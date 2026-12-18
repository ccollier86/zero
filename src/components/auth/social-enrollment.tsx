'use client';

import * as React from 'react';
import type { AuthPublicConfig, AuthSocialRegistrationParams, AuthSocialRegistrationRequired } from '../../frontend/client/auth-types';
import { AUTH_REQUEST_LIMITS } from '../../auth/auth-request-limits';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Checkbox } from '../animate-ui/components/radix/checkbox';
import { AuthHeader } from './auth-header';
import { PasswordInput } from './password-input';
import { socialNames } from './social-provider';
import { useNativeAuthContinuation } from './use-native-auth-route';

interface SocialEnrollmentProps {
  enrollment: AuthSocialRegistrationRequired;
  config: AuthPublicConfig;
  pending: boolean;
  error: string | null;
  onSubmit: (params: AuthSocialRegistrationParams) => void;
  onCancel: () => void;
  className?: string;
}

/** Explicit account creation after provider verification. Never reuse the original password draft. */
export function SocialEnrollment({ enrollment, config, pending, error, onSubmit, onCancel, className }: SocialEnrollmentProps) {
  const prefix = React.useId();
  const nativeContinuation = useNativeAuthContinuation();
  const [password, setPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [mismatch, setMismatch] = React.useState(false);
  const [mfaEnrollment, setMfaEnrollment] = React.useState(false);
  const mfa = config.mfa;
  const optionalMfa = mfa?.enabled && mfa.ready && mfa.policy === 'optional'
    && (mfa.availableMethods.length > 0 || mfa.methods.length > 0);
  const username = config.userProfile?.usernameMode !== 'email';
  const fields = [
    ...(username ? [{ name: 'username', label: 'Username', autoComplete: 'username', required: true }] : []),
    ...(['firstName', 'lastName'] as const)
      .filter(name => config.userProfile?.fields[name].enabled !== false)
      .map(name => ({
        name,
        label: name === 'firstName' ? 'First name' : 'Last name',
        autoComplete: name === 'firstName' ? 'given-name' : 'family-name',
        required: config.userProfile?.fields[name].required,
      })),
  ];

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (password !== confirm) { setMismatch(true); return; }
    const data = new FormData(event.currentTarget);
    const firstName = String(data.get('firstName') ?? '').trim();
    const lastName = String(data.get('lastName') ?? '').trim();
    onSubmit({
      attemptId: enrollment.attemptId,
      username: username ? String(data.get('username') ?? '').trim() : enrollment.email,
      password,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      ...(optionalMfa && mfaEnrollment ? { mfaEnrollment: true } : {}),
      ...(nativeContinuation ? { nativeContinuation } : {}),
    });
  }

  return <form data-zero-auth-form className={cn('space-y-4', className)} aria-busy={pending} onSubmit={submit}>
    <AuthHeader title="Finish creating your account"
      description={`Your email was verified by ${socialNames[enrollment.provider]}. Set a password so you can also sign in directly.`} />
    <div className="space-y-1.5">
      <Label htmlFor={prefix + '-email'}>Verified email</Label>
      <Input type="email" id={prefix + '-email'} value={enrollment.email} readOnly autoComplete="email" className="h-10 text-sm" />
    </div>
    {fields.map(field => <div className="space-y-1.5" key={field.name}>
      <Label htmlFor={prefix + field.name}>{field.label}{!field.required && ' (optional)'}</Label>
      <Input id={prefix + field.name} name={field.name} autoComplete={field.autoComplete}
        maxLength={field.name === 'username' ? AUTH_REQUEST_LIMITS.username : AUTH_REQUEST_LIMITS.displayName}
        required={field.required} disabled={pending} className="h-10 text-sm" />
    </div>)}
    <div className="space-y-1.5">
      <Label htmlFor={prefix + '-password'}>Password</Label>
      <PasswordInput id={prefix + '-password'} value={password} autoComplete="new-password"
        onChange={e => { setMismatch(false); setPassword(e.target.value); }}
        className="h-10 text-sm" required disabled={pending} minLength={8} maxLength={AUTH_REQUEST_LIMITS.password} showStrength />
    </div>
    <div className="space-y-1.5">
      <Label htmlFor={prefix + '-confirm'}>Confirm password</Label>
      <PasswordInput id={prefix + '-confirm'} value={confirm} autoComplete="new-password"
        onChange={e => { setMismatch(false); setConfirm(e.target.value); }}
        className="h-10 text-sm" aria-invalid={mismatch} required disabled={pending} />
    </div>
    {optionalMfa && <div className="flex items-start gap-2">
      <Checkbox id={prefix + '-mfa'} checked={mfaEnrollment} disabled={pending}
        onCheckedChange={value => setMfaEnrollment(value === true)} />
      <Label htmlFor={prefix + '-mfa'} className="text-xs font-normal leading-relaxed">Set up two-factor authentication after account creation.</Label>
    </div>}
    {(mismatch || error) && <p role="alert" className="text-sm text-destructive">{mismatch ? 'Passwords do not match.' : error}</p>}
    <Button type="submit" className="h-10 w-full" disabled={pending}>{pending ? 'Creating account…' : 'Create account'}</Button>
    <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={onCancel}>Cancel</Button>
  </form>;
}
