'use client';

/** The account menu observes the existing SDK feed. No provider is required by a standalone shell. */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimateIcon, ChevronDown, ChevronLeft, ChevronRight, Signal, ZeroIcon } from '#zero/components/animate-ui/icons';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '#zero/components/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '#zero/components/sidebar';
import { Avatar, AvatarFallback, AvatarImage } from '#zero/components/ui/avatar';
import { AvatarPresenceIndicator } from '../avatar-group/avatar-presence-indicator';
import type { AvatarPresence } from '../avatar-group/avatar-group-types';
import { useClientMaybe } from '../../frontend/client/client-context';
import { useAuthorizationScopeBoundary } from '../../frontend/client/authorization-scope-hooks';
import { useGuardianPresence } from '../../frontend/client/guardian-presence-hooks';
import { guardianAvatarPresence } from '../../frontend/client/guardian-presence-presentation';
import { getInitials } from './app-shell-utils';
import type { AppShellUser } from './app-shell.types';
import { useAccountStatus } from './use-account-status';

type AccountMenuProps = { user: AppShellUser; children: ReactNode };
type Presence = ReturnType<typeof useGuardianPresence>;

export function AppShellAccountMenu(props: AccountMenuProps) {
  const client = useClientMaybe();
  const boundary = useAuthorizationScopeBoundary(client);
  const id = client?.user?.userId;
  if (!client?.presence || !boundary.ready || !client.isAuthenticated || !id
    || (props.user.userId !== undefined && props.user.userId !== id)) return <AccountMenu {...props} />;
  return <ConnectedAccountMenu key={boundary.key} {...props} userId={id} />;
}

function ConnectedAccountMenu({ userId, ...props }: AccountMenuProps & { userId: string }) {
  const feed = useGuardianPresence();
  const ready = feed.status === 'ready' && feed.capabilities?.enabled && feed.capabilities.state === 'ready';
  const live = ready && feed.observations[userId]?.userId === userId ? guardianAvatarPresence(feed, userId) : undefined;
  const editable = ready && feed.capabilities?.canSetIntent && feed.capabilities.statuses.some(item => item.selectable);
  return <AccountMenu {...props} live={live} presence={editable ? feed : undefined} />;
}

function AccountIdentity({ user, live }: { user: AppShellUser; live?: AvatarPresence }) {
  // The collapsed rail hides direct span children. Keep the avatar in its own fixed-size first cell.
  return <>
    <div className="relative size-8 shrink-0 rounded-full">
      <Avatar>
        {user.avatar && <AvatarImage src={user.avatar} alt={user.name} className="object-cover" />}
        <AvatarFallback>{user.fallback ?? getInitials(user.name, user.email)}</AvatarFallback>
      </Avatar>
      <AvatarPresenceIndicator enabled presence={live} />
    </div>
    <div className="grid min-w-0 flex-1 text-left text-sm leading-tight">
      <span className="truncate font-semibold">{user.name}</span>
      {user.email && <span className="truncate text-xs">{user.email}</span>}
    </div>
  </>;
}

const tones = { success: 'text-success', warning: 'text-warning', destructive: 'text-destructive',
  muted: 'text-muted-foreground', primary: 'text-primary' };

function StatusLabel({ live }: { live?: AvatarPresence }) {
  return <>
    <span aria-hidden="true" className={live ? tones[live.tone] : 'text-muted-foreground'}>
      {live?.icon ?? <Signal className="size-4" />}
    </span>
    <span>Status</span>
    {live && <span className="ml-auto truncate text-xs text-muted-foreground">{live.label}</span>}
  </>;
}

function AccountMenu({ user, children, live, presence }: AccountMenuProps & { live?: AvatarPresence; presence?: Presence }) {
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<'account' | 'status' | 'back'>('account');
  const viewport = useRef<HTMLDivElement>(null);
  const editing = open && !!presence && screen === 'status';
  const mobileStatus = isMobile && editing;
  const status = useAccountStatus(editing ? presence : undefined);
  useLayoutEffect(() => {
    if (!open || !presence) { setScreen('account'); return; }
    if (!isMobile || screen === 'account') return;
    viewport.current?.querySelector<HTMLElement>('[data-account-navigation]')?.focus();
  }, [open, isMobile, screen, !!presence]);

  const label = <StatusLabel live={live} />;
  const choices = <StatusChoices status={status} />;
  return <SidebarMenu><SidebarMenuItem>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <AnimateIcon asChild animateOnHover animateOnTap>
          <SidebarMenuButton size="lg" tooltip={user.name} aria-description={live?.label}
            className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground">
            <AccountIdentity user={user} live={live} />
            <ChevronDown className="ml-auto size-4" />
          </SidebarMenuButton>
        </AnimateIcon>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 max-w-[calc(100vw-1rem)] rounded-lg"
        side={isMobile ? 'top' : 'right'} align={isMobile ? 'start' : 'end'} collisionPadding={8} viewportRef={viewport}
        onEscapeKeyDown={event => { if (mobileStatus) { event.preventDefault(); setScreen('back'); } }}
        onKeyDown={event => {
          if (mobileStatus && event.key === 'ArrowLeft') { event.preventDefault(); setScreen('back'); }
        }}>
        <DropdownMenuLabel className="p-0 font-normal">
          <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
            <AccountIdentity user={user} live={live} />
          </div>
        </DropdownMenuLabel>
        {mobileStatus ? <div data-account-slide="forward">
          <DropdownMenuSeparator />
          <DropdownMenuItem data-account-navigation="" className="zero-account-status-row" onSelect={event => {
            event.preventDefault(); setScreen('back');
          }}><ChevronLeft aria-hidden="true" />Back<span className="ml-auto text-xs text-muted-foreground">Status</span></DropdownMenuItem>
          {choices}
        </div> : <div data-account-slide={isMobile && screen === 'back' ? 'back' : undefined}>
          {(presence || live) && <>
            <DropdownMenuSeparator />
            {!presence ? <DropdownMenuLabel className="flex items-center gap-2 font-normal [&_svg]:size-4">{label}</DropdownMenuLabel>
              : isMobile ? <DropdownMenuItem className="zero-account-status-row" data-account-navigation=""
                onSelect={event => { event.preventDefault(); setScreen('status'); }}>
                {label}<ChevronRight aria-hidden="true" className={live ? '' : 'ml-auto'} />
              </DropdownMenuItem>
              : <DropdownMenuSub open={editing} onOpenChange={next => setScreen(next ? 'status' : 'account')}>
                <DropdownMenuSubTrigger className="zero-account-status-row gap-2 [&_svg]:size-4 [&_[data-slot=chevron]]:ml-0">
                  {label}{!live && <span className="ml-auto" />}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-56 rounded-lg" collisionPadding={8} sideOffset={6}>
                  <DropdownMenuLabel className="text-xs text-muted-foreground">Set status</DropdownMenuLabel>
                  {choices}
                </DropdownMenuSubContent>
              </DropdownMenuSub>}
          </>}
          {children}
        </div>}
      </DropdownMenuContent>
    </DropdownMenu>
  </SidebarMenuItem></SidebarMenu>;
}

function StatusChoices({ status }: { status: ReturnType<typeof useAccountStatus> }) {
  if (status.error) return <>
    <p role="alert" className="px-2 py-1.5 text-xs text-destructive">Couldn’t confirm your status.</p>
    <DropdownMenuItem className="zero-account-status-row" onSelect={event => {
      event.preventDefault(); status.retry();
    }}>Reload status</DropdownMenuItem>
  </>;
  return <>
    <DropdownMenuRadioGroup aria-label="Status" value={status.selected ?? ''}>
      {status.choices.map(item => <DropdownMenuRadioItem key={item.key} value={item.key} textValue={item.label}
        className="zero-account-status-row" disabled={status.pending}
        onSelect={event => { event.preventDefault(); status.choose(item.key); }}>
        <ZeroIcon aria-hidden="true" className={tones[item.tone]} name={item.icon ?? 'radio'} />
        <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
      </DropdownMenuRadioItem>)}
    </DropdownMenuRadioGroup>
    {status.pending && <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
      {status.saving ? 'Saving status…' : 'Loading status…'}
    </p>}
  </>;
}
