'use client';

/**
 * change-password-form.tsx
 *
 * Renders a reusable current-user password change form. This file owns
 * browser form state only; current-password verification and token rotation
 * remain in the auth backend and SDK.
 */

import * as React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useAuth } from '../../frontend/client/auth-hooks';
import { cn } from '#zero/lib/utils';
import { Button } from '#zero/components/ui/button';
import { Label } from '#zero/components/ui/label';
import { AuthHeader } from '#zero/components/auth/auth-header';
import { PasswordInput } from '#zero/components/auth/password-input';
import { AnimateIcon } from '#zero/components/animate-ui/icons/icon';
import { CircleCheck } from '#zero/components/animate-ui/icons/circle-check';
import { CircleX } from '#zero/components/animate-ui/icons/circle-x';
import { Loader } from '#zero/components/animate-ui/icons/loader';
import { getAuthDisplayMessage, reportAuthUiError } from './auth-error';
import type { ModalContext } from '../../modals/modal-system.types';
import { bindModalFormState } from '../../modals/modal-form';
import { submitOwnedAuthModal } from './auth-modal-submit';
import {
  authFeedbackAnimate,
  authFeedbackExit,
  authFeedbackInitial,
  authPresenceTransition,
} from './auth-motion';

export interface ChangePasswordFormProps {
  onSuccess?: () => void;
  className?: string;
  /** Optional shared-manager ownership; the shell supplies the header and native submit footer. */
  modalContext?: ModalContext<void>;
  formId?: string;
}

/** Render a current-user password change form. */
export function ChangePasswordForm({ onSuccess, className, modalContext, formId }: ChangePasswordFormProps) {
  const { changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState(false);
  const pending = React.useRef(false), mounted = React.useRef(true), sequence = React.useRef(0);
  const registration = React.useRef<ReturnType<typeof bindModalFormState> | null>(null);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; }; }, []);
  React.useEffect(() => {
    if (!modalContext) return;
    const binding = bindModalFormState(modalContext as unknown as ModalContext<unknown>); registration.current = binding;
    return () => { binding.dispose(); if (registration.current === binding) registration.current = null; };
  }, [modalContext]);
  React.useEffect(() => { registration.current?.update({ dirty: Boolean(currentPassword || newPassword || confirm), busy: submitting, error }); },
    [modalContext, currentPassword, newPassword, confirm, submitting, error]);

  async function handleSubmit(event: React.FormEvent) {
    if (modalContext) {
      await submitOwnedAuthModal(modalContext, event, pending, submit);
      return;
    }
    event.preventDefault();
    if (pending.current || !mounted.current) return;
    pending.current = true;
    try { await submit(); } finally { pending.current = false; }
  }

  async function submit() {
    if (!mounted.current || modalContext?.signal.aborted) return;
    const ticket = ++sequence.current;
    const current = () => mounted.current && sequence.current === ticket && !modalContext?.signal.aborted;

    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirm) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    setError(null);
    setSuccess(false);
    try {
      await changePassword(currentPassword, newPassword);
      if (!current()) return;
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
      setSuccess(true);
      modalContext?.accept(undefined);
      // Consumer notifications cannot turn an acknowledged password rotation
      // into a failed write or replay the credential-changing operation.
      try { void Promise.resolve(onSuccess?.()).catch(cause => reportAuthUiError('changePasswordCallback', cause)); }
      catch (cause) { reportAuthUiError('changePasswordCallback', cause); }
    } catch (err) {
      if (!current()) return;
      reportAuthUiError('changePassword', err);
      setError(getAuthDisplayMessage(err, 'Failed to change password'));
    } finally {
      if (current()) setSubmitting(false);
    }
  }

  return (
    <form data-zero-auth-form id={formId} onSubmit={handleSubmit} className={cn('space-y-3', className)} aria-busy={submitting}>
      {!modalContext && <AuthHeader title="Change password" description="Update the password for the signed-in account" />}

      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="change-password-current" className="text-sm font-medium">Current password</Label>
          <PasswordInput
            id="change-password-current"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoComplete="current-password"
            required
            disabled={submitting}
            className="h-8 text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="change-password-new" className="text-sm font-medium">New password</Label>
          <PasswordInput
            id="change-password-new"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            showStrength
            required
            disabled={submitting}
            className="h-8 text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="change-password-confirm" className="text-sm font-medium">Confirm password</Label>
          <PasswordInput
            id="change-password-confirm"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
            required
            disabled={submitting}
            className="h-8 text-sm"
          />
        </div>
      </div>

      {!modalContext && <FormFeedback error={error} success={success ? 'Password changed.' : null} />}
      {modalContext && submitting && <p role="status" className="text-sm text-muted-foreground">Changing your password…</p>}

      {!modalContext && <Button type="submit" size="sm" className="h-8 w-full" disabled={submitting}>
        {submitting ? (
          <>
            <AnimateIcon animate loop>
              <Loader size={16} />
            </AnimateIcon>
            <span className="sr-only">Changing password</span>
          </>
        ) : (
          'Change password'
        )}
      </Button>}
    </form>
  );
}

function FormFeedback({ error, success }: { error: string | null; success: string | null }) {
  const message = error ?? success;
  if (!message) return null;
  const destructive = Boolean(error);

  return (
    <AnimatePresence>
      <motion.div
        initial={authFeedbackInitial}
        animate={authFeedbackAnimate}
        exit={authFeedbackExit}
        transition={authPresenceTransition}
        className="overflow-hidden"
      >
        <div
          className={cn(
            'flex items-start gap-2 rounded-md border px-3 py-2.5',
            destructive
              ? 'border-destructive/30 bg-destructive/5 text-destructive'
              : 'border-success/35 bg-success/10 text-foreground dark:border-success/45 dark:bg-success/15',
          )}
          role={destructive ? 'alert' : 'status'}
        >
          <AnimateIcon animate>
            {destructive
              ? <CircleX size={16} />
              : <CircleCheck size={16} className="text-success" />}
          </AnimateIcon>
          <p className="text-xs font-medium leading-relaxed">{message}</p>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
