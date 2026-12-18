'use client';

import * as React from 'react';

import { cn } from '#zero/lib/utils';
import { Button } from '#zero/components/ui/button';
import { Separator } from '#zero/components/ui/separator';

// ─── Types ───────────────────────────────────────────────────────────────────

interface SocialProvider {
  name: string;
  label?: string;
  icon: React.ReactNode;
  onClick: () => void;
}

interface SocialLoginGroupProps {
  providers: SocialProvider[];
  dividerText?: string;
  disabled?: boolean;
  stacked?: boolean;
  className?: string;
}

// ─── SocialLoginGroup ────────────────────────────────────────────────────────

function SocialLoginGroup({
  providers,
  dividerText = 'OR',
  disabled = false,
  stacked = false,
  className,
}: SocialLoginGroupProps) {
  if (providers.length === 0) return null;

  return (
    <div data-zero-auth-social className={cn('min-w-0 space-y-3', className)}>
      <div className="relative flex items-center justify-center">
        <Separator className="absolute w-full" />
        <span className="relative bg-card px-2 text-xs text-muted-foreground">
          {dividerText}
        </span>
      </div>
      <div className={cn(
        stacked ? 'grid grid-cols-1 gap-2' : providers.length > 1 ? 'grid grid-cols-1 gap-2 sm:grid-cols-2' : 'flex',
      )}>
        {providers.map((provider) => (
          <Button
            key={provider.name}
            type="button"
            variant="outline"
            size="sm"
            className={cn('h-auto min-h-8 w-full min-w-0 whitespace-normal', stacked && 'min-h-10 text-sm')}
            disabled={disabled}
            onClick={provider.onClick}
          >
            {provider.icon}
            <span className="min-w-0 wrap-anywhere">{provider.label ?? provider.name}</span>
          </Button>
        ))}
      </div>
    </div>
  );
}

export { SocialLoginGroup, type SocialLoginGroupProps, type SocialProvider };
