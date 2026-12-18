/** Drive-scoped placement. Only physical references change during a move. */
import type { ReactiveDB } from '../sync/reactive-db';
import { defineStorageCloud } from '../migrations/definitions/055_storage_cloud_schema';
import { cloudIdentity, type CloudRegistry, type CloudRule } from './cloud-config';
import { CloudObjects, unavailable, type CloudObject, type CloudWrite } from './cloud-objects';
import { CloudLinks } from './cloud-links';
import type { StorageStudioDriveProfile } from './storage-studio-schema';
import type { StorageStudioPlacement } from './storage-studio-contracts';
import type { ObjectRecord, StorageAdapter, StorageBlobWriteResult } from './types';
import { storageBlobMutationKey, type StorageBlobLifecycle } from './storage-blob-lifecycle';

interface Binding {
  drive_id: string;
  backend: string;
  target: string | null;
  cursor: string;
  scan: number;
}

const LOCAL = 'local';

export class CloudStorage {
  readonly objects: CloudObjects;
  readonly links: CloudLinks;
  private readonly types = new Map<string, StorageStudioPlacement['backend']>([[LOCAL, LOCAL]]);
  private readonly rules = new Map<string, CloudRule>();
  private readonly unsubscribe: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private busy?: Promise<void>;
  private pending = false;

  static open(
    db: ReactiveDB,
    registry: CloudRegistry | undefined,
    adapter: StorageAdapter,
    blobs: StorageBlobLifecycle,
    mode: 'single' | 'multi',
  ) {
    if (!registry) {
      // Even a configuration rollback must not create a second local copy of a remote drive.
      if (
        !db.prepare("SELECT 1 FROM sqlite_master WHERE name='_storage_cloud_drives'").get() ||
        (!db.prepare('SELECT 1 FROM _storage_cloud_drives LIMIT 1').get() &&
          !db.prepare('SELECT 1 FROM _storage_cloud_bytes LIMIT 1').get())
      )
        return;
      registry = { buckets: {}, rules: [] };
    }
    return new CloudStorage(db, registry, adapter, blobs, mode);
  }

  private constructor(
    private db: ReactiveDB,
    private registry: CloudRegistry,
    private adapter: StorageAdapter,
    private blobs: StorageBlobLifecycle,
    mode: 'single' | 'multi',
  ) {
    defineStorageCloud((sql) => db.exec(sql));
    this.objects = new CloudObjects(db, registry, () => this.wake());
    this.links = new CloudLinks(this.objects, registry);
    for (const bucket of Object.values(registry.buckets)) this.types.set(cloudIdentity(bucket), bucket.type);
    db.exec(
      "CREATE INDEX IF NOT EXISTS storage_cloud_files ON storage_objects(drive_id,object_id) WHERE type='file'",
    );
    db.transaction(() => {
      for (const rule of registry.rules) {
        this.rules.set(JSON.stringify([rule.tenantId, rule.driveKey]), rule);
      }
      const exports = this.objects
        .sql(
          `SELECT drive_id,publication FROM _storage_cloud_drives
        WHERE publication IS NOT NULL AND EXISTS (SELECT 1 FROM _storage_cloud_bytes b
        WHERE b.drive_id=_storage_cloud_drives.drive_id AND release_for IS NOT NULL)`,
        )
        .all() as { drive_id: string; publication: string }[];
      for (const prior of exports) {
        const profile = this.profile(prior.drive_id);
        if (!profile || prior.publication !== this.publication(this.rule(profile))) {
          throw new Error(
            '[storage] Restore the public CDN settings and withdraw outstanding releases before changing delivery.',
          );
        }
      }
      for (const rule of registry.rules) {
        if (!!rule.tenantId !== (mode === 'multi')) {
          throw new Error('[storage] Specify tenantId only for multi-tenant storage, on every placement.');
        }
        const scope = rule.tenantId ?? 'application';
        const profile = this.objects
          .sql(
            `SELECT * FROM _storage_drive_profiles
          WHERE scope_kind=? AND scope_id=? AND owner_kind=? AND owner_id=? AND drive_key=?`,
          )
          .get(
            rule.tenantId ? 'tenant' : 'application',
            scope,
            rule.tenantId ? 'organization' : 'application',
            scope,
            rule.driveKey,
          ) as StorageStudioDriveProfile | null;
        for (const alias of [rule.bucket, rule.publishTo]) {
          if (!alias || alias === LOCAL) continue;
          const bucket = registry.buckets[alias];
          const namespace = new Bun.CryptoHasher('sha256')
            .update(
              JSON.stringify([bucket.type, bucket.type === 'r2' ? bucket.accountId : '', bucket.bucket]),
            )
            .digest('hex');
          const purpose = alias === rule.bucket ? 'private' : 'public';
          const existing = this.objects
            .sql('SELECT purpose FROM _storage_cloud_namespaces WHERE namespace=?')
            .get(namespace) as { purpose: string } | null;
          if (existing && existing.purpose !== purpose)
            throw new Error('[storage] Public and private buckets cannot change roles.');
          if (!existing)
            this.objects.sql('INSERT INTO _storage_cloud_namespaces VALUES(?,?)').run(namespace, purpose);
        }
        if (profile) this.bind(profile);
      }
    });
    this.unsubscribe = db.onChange((change) => {
      if (change.table === 'storage_objects') this.wake();
    });
    this.wake();
  }

  private rule(profile: StorageStudioDriveProfile) {
    if (profile.owner_kind === 'user') return;
    return this.rules.get(
      JSON.stringify([profile.scope_kind === 'tenant' ? profile.scope_id : undefined, profile.drive_key]),
    );
  }

  private profile(driveId: string) {
    return this.objects
      .sql('SELECT * FROM _storage_drive_profiles WHERE drive_id=?')
      .get(driveId) as StorageStudioDriveProfile | null;
  }

  private binding(id: string) {
    return this.objects.sql('SELECT * FROM _storage_cloud_drives WHERE drive_id=?').get(id) as Binding | null;
  }

  private publication(rule?: CloudRule) {
    if (!rule?.publishTo || rule.delivery?.type !== 'public') return null;
    const purge = rule.delivery.purge;
    return JSON.stringify([
      rule.delivery.baseUrl,
      cloudIdentity(this.registry.buckets[rule.publishTo]),
      purge?.type,
      purge?.type === 'cloudfront' ? purge.distributionId : purge?.zoneId,
    ]);
  }

  private identity(rule: CloudRule) {
    return rule.bucket === LOCAL ? LOCAL : cloudIdentity(this.registry.buckets[rule.bucket]);
  }

  /** Called in the Studio create transaction and on startup for exact owner/key matches. */
  bind(profile: StorageStudioDriveProfile) {
    const rule = this.rule(profile);
    if (!rule) return;
    const id = profile.drive_id;
    const desired = this.identity(rule);
    const row = this.binding(id);
    const current = row?.backend ?? LOCAL;
    if (row?.target && row.target !== desired) {
      throw new Error('[storage] Finish the current drive move before changing its destination.');
    }
    if (!this.types.has(current))
      throw new Error('[storage] Keep the source bucket registered until migration finishes.');
    if (!row && desired === LOCAL) return;
    const moving =
      current !== desired &&
      !!this.objects.sql("SELECT 1 FROM storage_objects WHERE drive_id=? AND type='file' LIMIT 1").get(id);
    if (moving && !row?.target && !rule.migrate) {
      throw new Error(
        '[storage] Existing files on ' + rule.driveKey + ' require migrate: true. Back up the drive first.',
      );
    }
    if (!row?.target) {
      this.objects
        .sql(
          `INSERT INTO _storage_cloud_drives(drive_id,backend,target) VALUES(?,?,?)
        ON CONFLICT(drive_id) DO UPDATE SET backend=excluded.backend,target=excluded.target,cursor='',due=0`,
        )
        .run(id, moving ? current : desired, moving ? desired : null);
    }
    this.objects
      .sql('UPDATE _storage_cloud_drives SET publication=? WHERE drive_id=?')
      .run(this.publication(rule), id);
    this.links.bind(id, rule);
  }

  /** Never infer a local destination for a previously bound but now unconfigured cloud drive. */
  destination(id: string) {
    const row = this.binding(id);
    if (!row) return;
    const target = row.target ?? row.backend;
    if (target === LOCAL && !row.target) return;
    const profile = this.profile(id);
    const rule = profile && this.rule(profile);
    if (!rule || profile.lifecycle !== 'ready' || this.identity(rule) !== target) unavailable();
    return target === LOCAL ? undefined : target;
  }

  placement(driveId: string): StorageStudioPlacement | undefined {
    const row = this.binding(driveId);
    if (row && (!this.types.has(row.backend) || (row.target && !this.types.has(row.target)))) return;
    const profile = row && this.profile(driveId);
    const rule = profile && this.rule(profile);
    const delivery = rule && rule.delivery;
    return {
      backend: this.types.get(row?.backend ?? LOCAL) ?? unavailable(),
      ...(row?.target && { migratingTo: this.types.get(row.target) ?? unavailable() }),
      delivery: delivery?.type ?? 'zero',
      ...(delivery && { origin: new URL(delivery.baseUrl).origin }),
      ...(delivery && delivery.type !== 'public' && { maxTtlSeconds: delivery.ttlSeconds }),
    };
  }

  unlink(objectId: string) {
    const removed = this.objects
      .sql('DELETE FROM _storage_cloud_refs WHERE object_id=?')
      .run(objectId).changes;
    if (removed) this.db.afterCommit(() => this.wake());
    return !!removed;
  }

  link(objectId: string, physical: string) {
    this.objects
      .sql('INSERT INTO _storage_cloud_refs(object_id,physical_id) VALUES(?,?)')
      .run(objectId, physical);
  }

  copied(driveId: string, backend?: string) {
    // A copied source may be behind the high-water mark. Revisit it before completing the move.
    this.objects
      .sql(
        "UPDATE _storage_cloud_drives SET cursor='',scan=scan+1,due=0 WHERE drive_id=? AND target IS NOT NULL AND target!=?",
      )
      .run(driveId, backend ?? LOCAL);
  }

  /** A single-file compare-and-swap leaves concurrent edits, deletes and copies authoritative. */
  private async transfer(row: Binding, file: ObjectRecord, old: CloudObject | null) {
    const target = row.target!;
    const checksum = file.checksum ?? unavailable();
    const stream = old ? await this.objects.read(old) : await this.adapter.readBlob(checksum);
    if (!stream) unavailable();
    const signal = this.objects.shutdown.signal;
    let staged: StorageBlobWriteResult | undefined;
    let committed = false;
    try {
      staged =
        target === LOCAL
          ? await this.adapter.writeBlob(stream, file.size_bytes || undefined, { signal })
          : await this.objects.stage(row.drive_id, target, stream, file.size_bytes, signal);
      if (staged.checksum !== checksum || staged.size !== file.size_bytes) unavailable();
      await this.blobs.run([storageBlobMutationKey(checksum)], async () => {
        if (target === LOCAL && !(await this.adapter.blobExists(checksum))) unavailable();
        this.db.transaction(() => {
          signal.throwIfAborted();
          const current = this.objects
            .sql('SELECT checksum FROM storage_objects WHERE object_id=? AND drive_id=?')
            .get(file.object_id, row.drive_id) as { checksum: string } | null;
          if (
            this.binding(row.drive_id)?.target !== target ||
            (this.destination(row.drive_id) ?? LOCAL) !== target
          )
            return;
          if (current?.checksum !== checksum || this.objects.get(file.object_id)?.id !== old?.id) {
            // A deleted version or a newer upload already routed to the target won the race.
            this.advance(row, file.object_id);
            return;
          }
          this.blobs.releaseObject(file);
          if (target === LOCAL) this.blobs.incrementInTransaction(checksum, file.size_bytes);
          else {
            const remote = staged as CloudWrite;
            this.objects.activate(remote, row.drive_id);
            this.link(file.object_id, remote.physicalId);
          }
          this.advance(row, file.object_id);
          committed = true;
        });
      });
    } finally {
      if (!stream.locked) await stream.cancel().catch(() => {});
      if (staged && target === LOCAL) {
        if (!committed) await this.blobs.cleanupUnreferenced(staged.checksum, staged.size);
        if (staged.publicationId) this.adapter.settleBlobPublication?.(staged.publicationId);
      } else if (staged && !committed) this.objects.discard((staged as CloudWrite).physicalId);
    }
  }

  private advance(row: Binding, id: string) {
    this.objects
      .sql(
        'UPDATE _storage_cloud_drives SET cursor=?,due=0 WHERE drive_id=? AND target=? AND cursor=? AND scan=?',
      )
      .run(id, row.drive_id, row.target, row.cursor, row.scan);
  }

  private async moveOne() {
    const row = this.objects
      .sql(
        `SELECT * FROM _storage_cloud_drives WHERE target IS NOT NULL AND due<=?
      ORDER BY due LIMIT 1`,
      )
      .get(Date.now()) as Binding | null;
    if (!row) return false;
    if (
      !this.objects
        .sql('UPDATE _storage_cloud_drives SET due=? WHERE drive_id=? AND target=? AND due<=?')
        .run(Date.now() + 30_000, row.drive_id, row.target, Date.now()).changes
    )
      return true;
    if ((this.destination(row.drive_id) ?? LOCAL) !== row.target) unavailable();
    const file = this.objects
      .sql(
        `SELECT * FROM storage_objects WHERE drive_id=? AND type='file'
      AND object_id>? ORDER BY object_id LIMIT 1`,
      )
      .get(row.drive_id, row.cursor) as ObjectRecord | null;
    if (!file) {
      this.objects
        .sql(
          `UPDATE _storage_cloud_drives SET backend=target,target=NULL,cursor='',due=0
        WHERE drive_id=? AND cursor=? AND target=? AND scan=?`,
        )
        .run(row.drive_id, row.cursor, row.target, row.scan);
    } else {
      const old = this.objects.get(file.object_id);
      if ((old?.backend ?? LOCAL) === row.target) this.advance(row, file.object_id);
      else await this.transfer(row, file, old);
    }
    return true;
  }

  /** Retire previous releases when the deployment's public access ceiling is lowered. */
  withdrawPublic() {
    this.objects
      .sql(
        `UPDATE _storage_cloud_bytes SET state='retiring',due=0
      WHERE release_for IS NOT NULL AND state IN ('live','writing')`,
      )
      .run();
    this.wake();
  }

  /** Read-only operator snapshot. No keys, paths, credentials or user records. */
  status(driveId: string) {
    const row = this.binding(driveId);
    const counts = this.objects
      .sql(
        `SELECT COUNT(*) AS files, COALESCE(SUM(size_bytes),0) AS bytes
      FROM storage_objects WHERE drive_id=? AND type='file'`,
      )
      .get(driveId) as { files: number; bytes: number };
    const work = this.objects
      .sql(
        `SELECT state,COUNT(*) AS count FROM _storage_cloud_bytes
      WHERE drive_id=? AND state!='live' GROUP BY state`,
      )
      .all(driveId) as { state: string; count: number }[];
    return {
      ...counts,
      placement: this.placement(driveId),
      inProgress: !!row?.target,
      writing: work.find((r) => r.state === 'writing')?.count ?? 0,
      retiring: work.find((r) => r.state === 'retiring')?.count ?? 0,
    };
  }

  /** Only schedule work for a new event or the nearest persistent retry deadline. */
  wake(delay = 0) {
    if (this.objects.shutdown.signal.aborted) return;
    if (this.busy) {
      this.pending = true;
      return;
    }
    if (this.timer && delay === 0 && this.pending) return;
    clearTimeout(this.timer);
    this.pending = delay === 0;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pending = false;
      this.busy = this.maintain()
        .catch(() => 30_000)
        .then((delay) => {
          this.busy = undefined;
          const now = this.pending;
          this.pending = false;
          if (now || delay !== null) this.wake(now ? 0 : delay!);
        });
    }, delay);
    this.timer.unref();
  }

  private async maintain() {
    for (let i = 0; i < 8 && !this.objects.shutdown.signal.aborted; ++i) {
      const cleaned = await this.objects.cleanOne().catch(() => false);
      const moved = await this.moveOne().catch(() => false);
      if (!cleaned && !moved) break;
    }
    const next = this.objects
      .sql(
        `SELECT MIN(due) AS due FROM (
      SELECT MIN(due) AS due FROM _storage_cloud_bytes WHERE state!='live'
      UNION ALL SELECT MIN(due) FROM _storage_cloud_drives WHERE target IS NOT NULL)`,
      )
      .get() as { due: number | null };
    return next.due === null ? null : Math.max(10, next.due - Date.now());
  }

  async stop() {
    this.unsubscribe();
    clearTimeout(this.timer);
    this.objects.close();
    await Promise.all([this.links.stop(), this.busy]);
  }
}
