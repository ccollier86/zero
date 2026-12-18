'use client';

/** Shared continuation for ordinary and provider-assisted account creation. */
import * as React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useAuth } from '../../frontend/client/auth-hooks';
import { cn } from '../../lib/utils';
import { AnimateIcon } from '../animate-ui/icons/icon';
import { CircleCheck } from '../animate-ui/icons/circle-check';
import { CircleX } from '../animate-ui/icons/circle-x';
import { Loader } from '../animate-ui/icons/loader';
import { Send } from '../animate-ui/icons/send';
import { Button } from '../ui/button';
import { AuthHeader } from './auth-header';
import { getAuthDisplayMessage, reportAuthUiError } from './auth-error';
import { authFeedbackAnimate, authFeedbackExit, authFeedbackInitial, authPresenceTransition } from './auth-motion';
import { useNativeAuthContinuation } from './use-native-auth-route';

export function PendingEmailVerification({ email: pendingVerificationEmail, loginHref, onBack, className }: {
  email: string;
  className?: string;
  loginHref?: string;
  onBack?: () => void;
}) {
  const { resendVerificationEmail } = useAuth();
  const nativeContinuation = useNativeAuthContinuation();
  const [error, setError] = React.useState<string | null>(null);
  const [resendingVerification, setResendingVerification] = React.useState(false);
  const [verificationResent, setVerificationResent] = React.useState(false);

  async function handleResendVerification() {
    if (!pendingVerificationEmail || resendingVerification) return;
    setResendingVerification(true);
    setVerificationResent(false);
    setError(null);
    try {
      await resendVerificationEmail(pendingVerificationEmail, nativeContinuation ?? undefined);
      setVerificationResent(true);
    } catch (err) {
      reportAuthUiError('resendVerificationEmail', err);
      setError(getAuthDisplayMessage(err, 'Failed to request verification email'));
    } finally {
      setResendingVerification(false);
    }
  }

  return (
    <div className={cn('space-y-4', className)}>
      <AuthHeader
        title="Check your email"
        description={`We sent a verification link to ${pendingVerificationEmail}.`}
      />

      <div className="flex items-start gap-2 rounded-md border border-success/35 bg-success/10 px-3 py-2.5 text-sm text-foreground dark:border-success/45 dark:bg-success/15">
        <AnimateIcon animate>
          <CircleCheck size={16} className="mt-px flex-shrink-0 text-success" />
        </AnimateIcon>
        Verify your email before signing in.
      </div>

      <AnimatePresence>
        {error && (
          <motion.div
            initial={authFeedbackInitial}
            animate={authFeedbackAnimate}
            exit={authFeedbackExit}
            transition={authPresenceTransition}
            className="overflow-hidden"
          >
            <div
              className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2.5"
              role="alert"
            >
              <AnimateIcon animate>
                <CircleX size={16} className="mt-px flex-shrink-0 text-destructive" />
              </AnimateIcon>
              <p className="text-xs font-medium leading-relaxed text-destructive">
                {error}
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Button
        type="button"
        variant="outline"
        className="h-10 w-full"
        disabled={resendingVerification}
        onClick={handleResendVerification}
      >
        {resendingVerification ? (
          <AnimateIcon animate loop>
            <Loader size={16} />
          </AnimateIcon>
        ) : (
          <AnimateIcon animateOnHover>
            <Send size={16} />
          </AnimateIcon>
        )}
        Send another link
      </Button>

      {verificationResent && (
        <p className="text-center text-xs text-muted-foreground">
          If the account still needs verification, a new link was sent.
        </p>
      )}

      {loginHref ? <a href={loginHref} className="block text-center text-sm text-primary hover:underline">
        Back to sign in
      </a> : <Button type="button" variant="ghost" className="w-full" onClick={onBack}>Back to sign in</Button>}
    </div>
  );
}
