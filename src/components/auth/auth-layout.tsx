'use client';

import * as React from 'react';
import { MotionConfig, motion, useReducedMotion } from 'motion/react';

import { cn } from '#zero/lib/utils';
import { Card, CardContent } from '#zero/components/ui/card';
import { GradientText } from '#zero/components/animate-ui/primitives/texts/gradient';
import {
  authShellAnimate,
  authShellInitial,
  authShellTransition,
} from './auth-motion';

// ─── Types ───────────────────────────────────────────────────────────────────

interface AuthLayoutProps {
  appName?: string;
  logo?: React.ReactNode;
  image?: React.ReactNode;
  gradient?: string;
  background?: 'plain' | 'grid' | 'dot-grid' | 'radial-grid';
  children: React.ReactNode;
  className?: string;
}

// ─── AuthLayout ──────────────────────────────────────────────────────────────

function AuthLayout({
  appName,
  logo,
  image,
  gradient,
  background = 'dot-grid',
  children,
  className,
}: AuthLayoutProps) {
  const displayName = appName ?? 'Zero';
  const reduceMotion = useReducedMotion();

  return (
    <MotionConfig reducedMotion="user">
      <div data-zero-auth-layout className={cn('relative min-w-0 bg-background text-foreground', className)}>
        <AuthBackground variant={background} />

        <motion.div
          data-zero-auth-shell
          className="relative mx-auto flex w-full min-w-0 max-w-md flex-col justify-center"
          initial={reduceMotion ? false : authShellInitial}
          animate={reduceMotion ? undefined : authShellAnimate}
          transition={reduceMotion ? { duration: 0 } : authShellTransition}
        >
          <div data-zero-auth-brand className="mb-6 flex min-w-0 justify-center">
            {image ?? <AuthBrand appName={displayName} gradient={gradient} logo={logo} />}
          </div>

          <Card className="w-full min-w-0 border-border/80 bg-card/90 backdrop-blur-xl">
            <CardContent className="min-w-0">
              {children}
            </CardContent>
          </Card>
        </motion.div>
      </div>
    </MotionConfig>
  );
}

function AuthBackground({ variant }: { variant: NonNullable<AuthLayoutProps['background']> }) {
  const glow = <div data-zero-auth-glow={variant} className="pointer-events-none absolute inset-0" />;
  if (variant === 'plain') return glow;
  const pattern =
    variant === 'grid'
      ? 'bg-[linear-gradient(to_right,var(--border)_1px,transparent_1px),linear-gradient(to_bottom,var(--border)_1px,transparent_1px)] bg-[size:42px_42px]'
      : variant === 'radial-grid'
        ? 'bg-[radial-gradient(circle,var(--border)_1px,transparent_1px)] bg-[size:24px_24px]'
        : 'bg-[radial-gradient(circle,var(--muted-foreground)_1px,transparent_1px)] bg-[size:22px_22px]';

  return (
    <>
      <div className={cn('pointer-events-none absolute inset-0 opacity-[0.28] dark:opacity-[0.18]', pattern)} />
      {glow}
    </>
  );
}

function AuthBrand({
  appName,
  gradient,
  logo,
  size = 'md',
}: {
  appName: string;
  gradient?: string;
  logo?: React.ReactNode;
  size?: 'md' | 'lg';
}) {
  return (
    <div data-zero-auth-identity className="flex min-w-0 flex-col items-center gap-3 text-center">
      {logo ? (
        <div className="max-w-full shrink-0">{logo}</div>
      ) : (
        <div className="flex size-12 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-lg shadow-primary/20">
          <span className="text-base font-bold">{appName.slice(0, 1).toUpperCase()}</span>
        </div>
      )}
      <GradientText
        text={appName}
        className={cn('font-bold', size === 'lg' ? 'text-2xl' : 'text-xl')}
        gradient={gradient || 'linear-gradient(90deg, var(--foreground), color-mix(in oklab, var(--primary) 22%, var(--foreground)), var(--foreground))'}
      />
    </div>
  );
}

export { AuthLayout, type AuthLayoutProps };
