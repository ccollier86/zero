/** Explicit version-bound publications and short-lived private grants. */
import { timingSafeEqual } from 'node:crypto';
import { cloudIdentity, type CloudRegistry, type CloudRule } from './cloud-config';
import { issueCloudFrontUrl, issueWorkerUrl, verifyWorkerTicket } from './cloud-delivery';
import { type CloudObject, type CloudObjects, unavailable } from './cloud-objects';
import type { StorageDeliveryRequest, StorageDeliveryResult } from './storage-studio-contracts';
import type { FileInfo } from './types';
import { StorageError } from './storage-error';

interface Authority {
  actor: string;
  admin: boolean;
  allowPublic: boolean;
  /** Must resolve current session, drive generation, path permissions and exact file version. */
  check: () => FileInfo;
  expiresAt?: number;
}

const IMAGE = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class CloudLinks {
  private readonly active = new Set<Promise<StorageDeliveryResult>>();
  private readonly rules = new Map<string, CloudRule>();
  private readonly tickets = new Map<
    string,
    { check: () => void; physical: string; mime: string; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(
    private store: CloudObjects,
    private registry: CloudRegistry,
  ) {
    // Retire the public copy in the same transaction as any visibility or version change.
    for (const [name, trigger] of [
      ['remove', 'DELETE ON storage_objects'],
      [
        'change',
        `UPDATE OF public,path,checksum ON storage_objects
        WHEN OLD.public!=NEW.public OR OLD.path!=NEW.path OR OLD.checksum IS NOT NEW.checksum`,
      ],
    ])
      store.db.exec(`CREATE TRIGGER IF NOT EXISTS storage_cloud_${name} AFTER ${trigger}
      BEGIN UPDATE _storage_cloud_bytes SET state='retiring',due=0
        WHERE release_for=OLD.object_id AND state='live'; END`);
    if (store.sql("SELECT 1 FROM sqlite_master WHERE name='_storage_drive_profiles'").get()) {
      store.db
        .exec(`CREATE TRIGGER IF NOT EXISTS storage_cloud_suspend AFTER UPDATE OF lifecycle ON _storage_drive_profiles
        WHEN NEW.lifecycle!='ready'
        BEGIN UPDATE _storage_cloud_bytes SET state='retiring',due=0
          WHERE drive_id=OLD.drive_id AND release_for IS NOT NULL AND state='live'; END`);
    }
  }

  bind(id: string, rule: CloudRule) {
    this.rules.set(id, rule);
    const origin = rule.delivery?.type === 'public' ? rule.delivery.baseUrl : null;
    const target = rule.publishTo ? cloudIdentity(this.registry.buckets[rule.publishTo]) : null;
    this.store
      .sql(
        `UPDATE _storage_cloud_bytes SET state='retiring',due=0 WHERE drive_id=?
      AND state='live' AND release_for IS NOT NULL AND (origin IS NOT ? OR backend IS NOT ?)`,
      )
      .run(id, origin, target);
  }

  /** No shared authorization cache. Bounded proofs re-run the captured authority fence. */
  authorize(url: string, secret: string) {
    if (!secret || secret.length > 512) return;
    for (const rule of this.registry.rules) {
      const profile = rule.delivery;
      if (profile?.type !== 'worker' || !url.startsWith(profile.baseUrl + '/')) continue;
      const actual = Buffer.from(secret);
      const expected = Buffer.from(profile.secret);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) continue;
      const decoded = verifyWorkerTicket(profile, url);
      if (!decoded) continue;
      const ticket = this.tickets.get(decoded.proof);
      if (!ticket) return;
      try {
        ticket.check();
      } catch {
        return;
      }
      const row = this.store
        .sql("SELECT * FROM _storage_cloud_bytes WHERE id=? AND state='live'")
        .get(ticket.physical) as CloudObject | null;
      if (
        !row ||
        row.key !== decoded.path ||
        row.backend !== cloudIdentity(this.registry.buckets[rule.bucket])
      )
        return;
      return { key: row.key, sha256: row.checksum, size: row.size, contentType: ticket.mime };
    }
  }

  async request(
    drive: string,
    input: StorageDeliveryRequest,
    authority: Authority,
  ): Promise<StorageDeliveryResult> {
    if (this.store.shutdown.signal.aborted || this.active.size >= 128) unavailable();
    const task = this.deliver(drive, input, authority);
    this.active.add(task);
    try {
      return await task;
    } finally {
      this.active.delete(task);
    }
  }

  private async deliver(
    drive: string,
    input: StorageDeliveryRequest,
    authority: Authority,
  ): Promise<StorageDeliveryResult> {
    const file = authority.check();
    const rule = this.rules.get(drive);
    const profile = rule?.delivery;
    if (!rule || !profile) {
      if (input.action === 'inspect' || input.action === 'resolve') return { kind: 'zero' };
      throw new StorageError(403, 'Public delivery is disabled.');
    }
    const physical = this.store.get(file.id);
    const check = () => {
      const current = authority.check();
      if (
        this.store.shutdown.signal.aborted ||
        current.id !== file.id ||
        current.checksum !== file.checksum ||
        current.isPublic !== file.isPublic ||
        current.updatedAt !== file.updatedAt ||
        this.store.get(file.id)?.id !== physical?.id
      )
        throw new StorageError(409, 'The file changed.');
    };
    if (profile.type === 'public') return this.publication(file, physical, rule, input, authority, check);
    if (input.action === 'inspect') return { kind: profile.type };
    if (input.action !== 'resolve') throw new StorageError(403, 'Public delivery is disabled.');
    if (!physical || physical.backend !== cloudIdentity(this.registry.buckets[rule.bucket])) unavailable();
    const expiry = Math.min(Date.now() + profile.ttlSeconds! * 1000, authority.expiresAt ?? Infinity);
    if (expiry <= Date.now() + 1000)
      throw new StorageError(403, 'Renew the session before requesting delivery.');
    if (profile.type === 'cloudfront') {
      return { kind: profile.type, ...issueCloudFrontUrl(profile, physical.key, expiry) };
    }
    if (this.tickets.size >= 4096) unavailable();
    const proof = crypto.randomUUID();
    const grant = issueWorkerUrl(profile, physical.key, proof, expiry);
    const timer = setTimeout(() => this.tickets.delete(proof), Math.max(1, grant.expiresAt - Date.now()));
    timer.unref();
    this.tickets.set(proof, {
      physical: physical.id,
      check,
      timer,
      mime: file.mimeType ?? 'application/octet-stream',
    });
    return { kind: profile.type, ...grant };
  }

  private async publication(
    file: FileInfo,
    remote: CloudObject | null,
    rule: CloudRule,
    input: StorageDeliveryRequest,
    auth: Authority,
    check: () => void,
  ): Promise<StorageDeliveryResult> {
    const profile = rule.delivery!;
    const id = file.id;
    const status = () => {
      const item = this.store
        .sql(
          `SELECT * FROM _storage_cloud_bytes WHERE release_for=?
        AND state='live'`,
        )
        .get(id) as CloudObject | null;
      const waiting = !!this.store
        .sql(
          `SELECT 1 FROM _storage_cloud_bytes WHERE release_for=?
        AND state!='live' LIMIT 1`,
        )
        .get(id);
      const allowed = !!(auth.allowPublic && file.isPublic && remote && IMAGE.has(file.mimeType ?? ''));
      const result: StorageDeliveryResult = {
        kind: 'public',
        state: item ? 'published' : waiting ? 'withdrawing' : 'unpublished',
        canPublish: auth.admin && allowed && !item && !waiting,
        canWithdraw: auth.admin && !!item,
      };
      return { result, item, allowed };
    };
    const { result, item, allowed } = status();
    if (input.action === 'inspect') return result;
    if (input.action === 'resolve') {
      if (!allowed || !item || item.checksum !== file.checksum || item.origin !== profile.baseUrl) {
        throw new StorageError(404, 'No public release exists.');
      }
      return { ...result, url: profile.baseUrl + '/' + item.key };
    }
    if (!auth.admin) throw new StorageError(403, 'Storage administrator access required.');
    if (!input.operationId || !/^[a-zA-Z0-9._-]{1,128}$/.test(input.operationId)) {
      throw new StorageError(400, 'Supply a stable publication operation ID.');
    }
    const operation = new Bun.CryptoHasher('sha256')
      .update(JSON.stringify([auth.actor, file.driveId, input.operationId]))
      .digest('hex');
    const intent = JSON.stringify([input.action, id, file.checksum, file.path]);
    const receipt = this.store
      .sql('SELECT intent FROM _storage_cloud_operations WHERE id=?')
      .get(operation) as { intent: string } | null;
    if (receipt && receipt.intent !== intent) throw new StorageError(409, 'Operation ID already used.');
    if (receipt) return result;
    const record = () => {
      this.store
        .sql(
          `DELETE FROM _storage_cloud_operations WHERE id IN
        (SELECT id FROM _storage_cloud_operations WHERE expires<? LIMIT 32)`,
        )
        .run(Date.now());
      this.store
        .sql('INSERT INTO _storage_cloud_operations VALUES(?,?,?)')
        .run(operation, intent, Date.now() + 86_400_000);
    };
    if (input.action === 'withdraw') {
      this.store.db.transaction(() => {
        check();
        // A delayed retry of a cancelled publisher must not undo this withdrawal.
        this.store
          .sql(`INSERT OR IGNORE INTO _storage_cloud_operations(id,intent,expires)
            SELECT operation_id,?,? FROM _storage_cloud_bytes
            WHERE release_for=? AND state='writing' AND operation_id IS NOT NULL`)
          .run(JSON.stringify(['publish', id, file.checksum, file.path]), Date.now() + 86_400_000, id);
        this.store
          .sql(
            "UPDATE _storage_cloud_bytes SET state='retiring',due=0 WHERE release_for=? AND state IN ('live','writing')",
          )
          .run(id);
        record();
      });
      return status().result;
    }
    if (!allowed || !remote) throw new StorageError(403, 'Publication requires a public PNG, JPEG or WebP.');
    if (item) {
      record();
      return result;
    }
    if (!result.canPublish) throw new StorageError(409, 'Another release is pending.');
    // Install the durable writing intent before yielding to the origin. A concurrent
    // withdrawal then always has an exact generation to cancel.
    let source: ReadableStream<Uint8Array> | undefined;
    try {
      check();
      if (!status().result.canPublish) throw new StorageError(409, 'Another release is pending.');
      const write = await this.store.stage(
        file.driveId,
        cloudIdentity(this.registry.buckets[rule.publishTo!]),
        async () => (source = await this.store.read(remote)),
        file.sizeBytes,
        undefined,
        {
          objectId: id,
          operation,
          origin: profile.baseUrl,
          mime: file.mimeType!,
          sha: file.checksum!,
          authorize: check,
        },
      );
      try {
        this.store.db.transaction(() => {
          check();
          this.store.activate(write, file.driveId);
          record();
        });
      } catch (error) {
        this.store.discard(write.physicalId);
        throw error;
      }
      return status().result;
    } finally {
      if (source && !source.locked) await source.cancel().catch(() => {});
    }
  }

  async stop() {
    for (const entry of this.tickets.values()) clearTimeout(entry.timer);
    this.tickets.clear();
    await Promise.allSettled(this.active);
  }
}
