'use client';

/** Read-only drive placement and version-bound delivery actions. */

import { useUserTimeZone } from '../../frontend/client/user-time-zone';
import * as React from 'react';
import { isStorageStudioMutationError } from '../../frontend/client/storage-studio-client';
import { parseDelivery } from '../../frontend/client/storage-studio-response';
import { modals } from '../../modals';
import type { StorageDeliveryResult, StorageStudioPlacement } from '../../storage/storage-studio-contracts';
import type { FileInfo } from '../../storage/types';
import { Copy } from '../animate-ui/icons/copy';
import { Button } from '../ui/button';
import type { StorageManagementController, StorageStudioOperations } from './storage-management-controller';
import { StorageInspectorRows, StorageInspectorSection } from './storage-studio-inspector-primitives';

const LOCATIONS = { local: 'Local filesystem', r2: 'Cloudflare R2', s3: 'Amazon S3' };
const DELIVERY = { zero: 'Zero', worker: 'Cloudflare Worker', cloudfront: 'Amazon CloudFront', public: 'Public CDN' };
const ACCESS = {
  zero: 'Checked on each request',
  worker: 'Checked on each request',
  cloudfront: 'Valid until expiry',
  public: 'Public release',
};

export function StorageDrivePlacement({ placement }: { placement: StorageStudioPlacement }) {
  const rows: Array<[string, string]> = [
    ['Stored on', LOCATIONS[placement.backend]],
    ['Delivery', DELIVERY[placement.delivery]],
    ['Access', ACCESS[placement.delivery]],
  ];
  if (placement.origin) rows.push(['Origin', placement.origin]);
  if (placement.maxTtlSeconds) rows.push(['Link lifetime', `Up to ${placement.maxTtlSeconds} seconds`]);
  if (placement.migratingTo) rows.push(['Moving to', LOCATIONS[placement.migratingTo]]);
  return (
    <StorageInspectorSection title="Storage and delivery" description="Configured by this application.">
      <StorageInspectorRows rows={rows} />
    </StorageInspectorSection>
  );
}

type Delivery = NonNullable<StorageStudioOperations['delivery']>;
type Mutation = 'publish' | 'withdraw';

export function StorageFileDelivery({ controller, file }: {
  controller: StorageManagementController;
  file: FileInfo;
}) {
  const drive = controller.selectedDrive;
  const placement = drive?.placement;
  const access = controller.selectedFileAccess;
  const delivery = controller.operations.delivery;
  if (!drive || !placement || !placement.origin || placement.delivery === 'zero' || !delivery
    || controller.status !== 'ready' || drive.profile.lifecycle !== 'ready' || !access?.canRead
    || file.type !== 'file' || file.driveId !== drive.drive.drive_id || !file.checksum) return null;
  const isPublic = drive.drive.public === 1 || file.isPublic || access.isPublic;
  const key = JSON.stringify([
    file.driveId, file.id, file.path, file.checksum, file.updatedAt, drive.profile.generation,
    drive.profile.revision, placement.delivery, placement.origin, isPublic, access.canAdmin,
  ]);
  return (
    <DeliveryActions
      key={key}
      placement={placement}
      file={file}
      delivery={delivery}
      disabled={Boolean(controller.busy || controller.loading)}
      isPublic={isPublic}
      canAdmin={access.canAdmin}
      publicAllowed={controller.capabilities?.policy.allowPublicObjects === true}
    />
  );
}

function DeliveryActions({ file, placement, delivery, disabled, isPublic, canAdmin, publicAllowed }: {
  file: FileInfo;
  placement: StorageStudioPlacement;
  delivery: Delivery;
  disabled: boolean;
  isPublic: boolean;
  canAdmin: boolean;
  publicAllowed: boolean;
}) {
  const viewerTimeZone = useUserTimeZone();
  const publication = placement.delivery === 'public';
  const [status, setStatus] = React.useState<StorageDeliveryResult>();
  const [pending, setPending] = React.useState(publication);
  const [notice, setNotice] = React.useState('');
  const request = React.useRef<AbortController | null>(null);
  const retry = React.useRef<{ action: Mutation; operationId: string } | null>(null);
  // The parent key binds this component to one exact file revision and origin.
  const target = React.useRef({ file, placement }).current;

  const run = React.useCallback(async (action: 'inspect' | 'resolve' | Mutation, trigger?: Element) => {
    if (request.current) return;
    const active = new AbortController();
    const { signal } = active;
    request.current = active;
    setPending(true);
    setNotice('');
    try {
      if (action === 'publish' || action === 'withdraw') {
        const publishing = action === 'publish';
        const confirmed = await modals.confirm({
          title: publishing ? 'Publish this image?' : 'Withdraw this image?',
          description: publishing
            ? `Anyone can access this version of ${target.file.name}. Cached copies can remain available after withdrawal.`
            : 'The released URL will be retired. Cached copies may remain available. File visibility in Zero stays unchanged.',
          trigger,
          confirmLabel: publishing ? 'Publish' : 'Withdraw',
          variant: 'destructive',
          holdToConfirm: true,
        });
        if (!confirmed || signal.aborted) return;
      }
      const options = {
        signal,
        placement: target.placement,
        operationId: retry.current?.action === action ? retry.current.operationId : undefined,
      };
      if (action === 'resolve') {
        const result = await copyDeliveryLink(
          () => delivery(target.file, action, options), signal, target.placement,
        );
        if (!signal.aborted) setNotice(result.expiresAt
          ? `Link copied. Expires at ${new Date(result.expiresAt).toLocaleTimeString(undefined, { timeZone: viewerTimeZone })}.`
          : 'Published URL copied.');
        return;
      }
      const result = await delivery(target.file, action, options);
      if (signal.aborted) return;
      if (result.kind !== 'public' || !result.state) throw new Error('Publication status unavailable.');
      if (action !== 'inspect') retry.current = null;
      setStatus(result);
    } catch (error) {
      if (signal.aborted) return;
      if (action === 'publish' || action === 'withdraw') {
        retry.current = isStorageStudioMutationError(error) && error.requiresSameIdempotencyKey
          ? { action, operationId: error.operationId } : null;
        setStatus(undefined);
        setNotice('Could not confirm the change. Check status before retrying.');
      } else {
        setNotice(action === 'resolve' ? 'Could not copy a link. Try again or use Download.' : 'Could not check publication status.');
      }
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  }, [delivery, target, viewerTimeZone]);

  React.useLayoutEffect(() => {
    setStatus(undefined);
    setNotice('');
    setPending(false);
    retry.current = null;
    if (publication) void run('inspect');
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [publication, run]);

  const canPublish = canAdmin && isPublic && publicAllowed && status?.canPublish
    && status.state === 'unpublished' && /^image\/(png|jpeg|webp)$/i.test(file.mimeType ?? '');
  const canCopy = !publication || (isPublic && status?.state === 'published');
  const descriptions = {
    worker: 'Access is checked on every request.',
    cloudfront: 'Anyone with a link may use it until it expires, even after access changes.',
    public: 'Only approved public images can be released. Cached copies can outlive withdrawal.',
    zero: '',
  };
  const ttl = placement.maxTtlSeconds ? ` Links last up to ${placement.maxTtlSeconds} seconds.` : '';
  return (
    <StorageInspectorSection title={DELIVERY[placement.delivery]} description={descriptions[placement.delivery] + ttl}>
      <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3 text-xs">
        <p className="break-words font-medium">{placement.origin}</p>
        {publication && <p role="status" className="text-muted-foreground">
          {status?.state === 'published' ? 'Published' : status?.state === 'withdrawing' ? 'Withdrawal pending'
            : status?.state === 'unpublished' ? 'Not published' : pending ? 'Checking publication…' : 'Status unavailable'}
        </p>}
        <div className="flex flex-wrap gap-2">
          {canCopy && <Button size="sm" variant="outline" disabled={pending || disabled} onClick={() => void run('resolve')}>
            <Copy className="size-4" aria-hidden="true" />
            {publication ? 'Copy published URL' : 'Copy temporary link'}
          </Button>}
          {canPublish && <Button size="sm" disabled={pending || disabled} onClick={(event) => void run('publish', event.currentTarget)}>
            Publish
          </Button>}
          {canAdmin && status?.canWithdraw && <Button size="sm" variant="outline" disabled={pending || disabled}
            onClick={(event) => void run('withdraw', event.currentTarget)}>Withdraw</Button>}
          {publication && (!status || status.state === 'withdrawing') && <Button size="sm" variant="outline"
            disabled={pending || disabled} onClick={() => void run('inspect')}>Check status</Button>}
        </div>
        {notice && <p role="status" className="text-muted-foreground">{notice}</p>}
      </div>
    </StorageInspectorSection>
  );
}

/** Keep WebKit's clipboard call in the user gesture. Never put a signed link in the DOM. */
async function copyDeliveryLink(
  resolve: () => Promise<StorageDeliveryResult>,
  signal: AbortSignal,
  placement: StorageStudioPlacement,
) {
  const clipboard = navigator.clipboard;
  if (!clipboard) throw new Error('Clipboard unavailable.');
  const link = resolve().then((value) => {
    signal.throwIfAborted();
    // A custom controller may bypass the native SDK's origin check.
    const result = parseDelivery(value, placement);
    if (!result.url) throw new Error('Link unavailable.');
    return { url: result.url, expiresAt: result.expiresAt };
  });
  if (typeof ClipboardItem === 'function' && typeof clipboard.write === 'function') {
    const item = link.then(({ url }) => new Blob([url], { type: 'text/plain' }));
    const write = async () => clipboard.write([new ClipboardItem({ 'text/plain': item })]);
    await Promise.all([item, write()]);
  } else {
    const { url } = await link;
    signal.throwIfAborted();
    await clipboard.writeText(url);
  }
  return link;
}
