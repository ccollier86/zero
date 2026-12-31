/** Immutable remote writes, read leases and deferred, exact-generation disposal. */
import { invokeSynchronousAuthCallback } from '../auth/auth-synchronous-callback';
import type { ReactiveDB } from '../sync/reactive-db';
import type { StorageBlobWriteResult } from './types';
import { StorageError } from './storage-error';
import { type CloudRegistry, cloudIdentity } from './cloud-config';
import { CloudMultipartBudget, MAX_CLOUD_WRITES } from './cloud-multipart';
import { createCloudTransport, type CloudTransport } from './cloud-transport';
import { detectMimeType } from './mime';
import { purgeCloudUrl, type CloudDeliveryConfig } from './cloud-delivery';

export interface CloudObject {
  id: string;
  drive_id: string;
  backend: string;
  key: string;
  size: number;
  version: string | null;
  checksum: string;
  release_for: string | null;
  operation_id: string | null;
  origin: string | null;
  multipart: string | null;
  purge_id: string | null;
  uncertain_until: number;
  state: 'writing' | 'live' | 'retiring';
}

export interface CloudWrite extends StorageBlobWriteResult {
  readonly physicalId: string;
  readonly backend: string;
}

export function unavailable(): never {
  throw new StorageError(503, 'The configured storage destination is unavailable.');
}

const READER_LEASE = 90_000;
const WRITE_LEASE = 5 * 60_000;
// Before a PUT or CompleteMultipartUpload can be sent there is no final key
// to delete. Zero denotes a confirmed publication. Positive values are deadlines.
const NOT_SENT = -1;
const LATE_WRITE_WINDOW = 86_400_000;

/** Count the bytes actually consumed and retain just the MIME detection prefix. */
class Digest {
  readonly hash = new Bun.CryptoHasher('sha256');
  readonly head = new Uint8Array(8192);
  size = 0;
  constructor(readonly expected: number) {}

  add(chunk: Uint8Array) {
    if (chunk.length > this.expected - this.size)
      throw new StorageError(413, 'Upload exceeds declared size.');
    if (this.size < this.head.length)
      this.head.set(chunk.subarray(0, this.head.length - this.size), this.size);
    this.size += chunk.length;
    this.hash.update(chunk);
  }

  finish() {
    if (this.size !== this.expected) throw new StorageError(400, 'File size differs from declaration.');
    return this.hash.digest('hex');
  }
}

/** A bounded cache for fixed private SQL. No request value is interpolated. */
export class CloudObjects {
  private readonly statements = new Map<string, ReturnType<ReactiveDB['prepare']>>();
  private readonly transports = new Map<string, CloudTransport>();
  private readonly readers = new Map<string, () => void>();
  private readonly writes = new Set<AbortController>();
  private readonly releases = new Map<string, CloudDeliveryConfig>();
  private readonly publicBackends = new Map<string, string>();
  readonly shutdown = new AbortController();

  constructor(
    readonly db: ReactiveDB,
    registry: CloudRegistry,
    private readonly wake: () => void,
    private readonly purge: typeof purgeCloudUrl = purgeCloudUrl,
  ) {
    const budget = registry.multipart ? new CloudMultipartBudget(registry.multipart) : undefined;
    for (const bucket of Object.values(registry.buckets)) {
      this.transports.set(cloudIdentity(bucket), createCloudTransport(bucket, budget));
    }
    for (const rule of registry.rules) {
      if (rule.delivery?.type === 'public' && rule.publishTo) {
        this.releases.set(rule.delivery.baseUrl, rule.delivery);
        this.publicBackends.set(rule.delivery.baseUrl, cloudIdentity(registry.buckets[rule.publishTo]));
      }
    }
  }

  sql(text: string) {
    let statement = this.statements.get(text);
    if (!statement) this.statements.set(text, (statement = this.db.prepare(text)));
    return statement;
  }

  private transport(id: string) {
    return this.transports.get(id) ?? unavailable();
  }

  /** A durable intent precedes every provider call, including multipart initiation. */
  async stage(
    drive: string,
    backend: string,
    data: Uint8Array | Blob | ReadableStream<Uint8Array> | (() => Promise<ReadableStream<Uint8Array>>),
    size: number | undefined,
    signal?: AbortSignal,
    release?: {
      objectId: string;
      operation: string;
      mime: string;
      origin: string;
      sha: string;
      authorize: () => void;
    },
  ): Promise<CloudWrite> {
    if (size === undefined || size < 0 || !Number.isSafeInteger(size)) {
      throw new StorageError(400, 'Cloud uploads require an exact content length.');
    }
    if (this.shutdown.signal.aborted || this.writes.size >= MAX_CLOUD_WRITES) unavailable();
    if (release) {
      if (
        typeof release.authorize !== 'function' ||
        this.publicBackends.get(release.origin) !== backend ||
        !['image/png', 'image/jpeg', 'image/webp'].includes(release.mime)
      )
        unavailable();
      release = Object.freeze({ ...release });
    } else if ([...this.publicBackends.values()].includes(backend)) unavailable();
    const transport = this.transport(backend);
    const id = crypto.randomUUID();
    const key = release ? 'published/' + id + '.' + release.mime.slice(6) : 'objects/' + id;
    const pending = this.sql(
      "SELECT 1 FROM _storage_cloud_bytes WHERE state!='live' LIMIT 1 OFFSET 4095",
    ).get();
    if (pending) unavailable();
    this.sql(
      `INSERT INTO _storage_cloud_bytes(id,drive_id,backend,key,size,state,due,release_for,operation_id,origin,uncertain_until)
      VALUES(?,?,?,?,?,'writing',?,?,?,?,?)`,
    ).run(
      id,
      drive,
      backend,
      key,
      size,
      Date.now() + WRITE_LEASE,
      release?.objectId ?? null,
      release?.operation ?? null,
      release?.origin ?? null,
      NOT_SENT,
    );
    const controller = new AbortController();
    this.writes.add(controller);
    const aborted = AbortSignal.any([controller.signal, this.shutdown.signal, ...(signal ? [signal] : [])]);
    const heartbeat = setInterval(() => {
      try {
        if (
          !this.sql("UPDATE _storage_cloud_bytes SET due=? WHERE id=? AND state='writing'").run(
            Date.now() + WRITE_LEASE,
            id,
          ).changes
        )
          controller.abort();
      } catch {
        controller.abort();
      }
    }, WRITE_LEASE / 3);
    try {
      const original = new Digest(size);
      const source =
        typeof data === 'function'
          ? await data()
          : data instanceof Uint8Array
            ? new Blob([data as BlobPart]).stream()
            : data instanceof Blob
              ? data.stream()
              : data;
      const stream = source.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            const captured = release ? Uint8Array.from(chunk) : chunk;
            original.add(captured);
            out.enqueue(captured);
          },
        }),
        { signal: aborted },
      );
      let checksum = '';
      const result = await transport.write(
        key,
        stream,
        size,
        aborted,
        release?.mime,
        (upload) => {
          if (
            !this.sql("UPDATE _storage_cloud_bytes SET multipart=? WHERE id=? AND state='writing'").run(
              upload,
              id,
            ).changes
          )
            unavailable();
        },
        () => {
          // Public copies may be readable immediately. Check the exact bytes and
          // journal a possible late arrival before sending the publishing request.
          checksum = original.finish();
          if (
            release &&
            (checksum !== release.sha || detectMimeType(original.head.subarray(0, size)) !== release.mime)
          )
            unavailable();
          this.db.transaction(() => {
            if (release)
              invokeSynchronousAuthCallback(release.authorize, {
                component: 'storage.cloud',
                invariant: 'synchronous-authority',
                message: 'Cloud publication authorization must complete synchronously.',
              });
            const now = Date.now();
            if (
              !this.sql(
                `UPDATE _storage_cloud_bytes SET uncertain_until=?,due=?
            WHERE id=? AND state='writing' AND due>? AND uncertain_until=?`,
              ).run(now + LATE_WRITE_WINDOW, now + WRITE_LEASE, id, now, NOT_SENT).changes
            )
              unavailable();
          });
        },
      );
      if (
        !this.sql(
          `UPDATE _storage_cloud_bytes SET multipart=NULL,version=?,uncertain_until=0
        WHERE id=? AND state='writing'`,
        ).run(result.versionId ?? null, id).changes
      )
        unavailable();
      const verification = new Digest(size);
      const reader = (await transport.read(key, undefined, aborted, result.versionId, size)).getReader();
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          verification.add(next.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (verification.finish() !== checksum) unavailable();
      const headBytes = original.head.slice(0, size);
      if (
        !this.sql("UPDATE _storage_cloud_bytes SET checksum=?,due=? WHERE id=? AND state='writing'").run(
          checksum,
          Date.now() + WRITE_LEASE,
          id,
        ).changes
      )
        unavailable();
      return { physicalId: id, backend, checksum, size, headBytes };
    } catch (error) {
      controller.abort();
      this.discard(id);
      throw error;
    } finally {
      this.writes.delete(controller);
      clearInterval(heartbeat);
    }
  }

  discard(id: string) {
    if (
      this.sql(
        `DELETE FROM _storage_cloud_bytes WHERE id=? AND state='writing'
      AND uncertain_until=? AND multipart IS NULL`,
      ).run(id, NOT_SENT).changes
    )
      return;
    this.sql("UPDATE _storage_cloud_bytes SET state='retiring',due=0 WHERE id=? AND state='writing'").run(id);
    this.wake();
  }

  /** Only a verified, still-owned generation can become visible. */
  activate(write: CloudWrite, drive: string) {
    if (
      !this.sql(
        `UPDATE _storage_cloud_bytes SET state='live',due=0
      WHERE id=? AND drive_id=? AND backend=? AND state='writing' AND checksum=? AND size=?`,
      ).run(write.physicalId, drive, write.backend, write.checksum, write.size).changes
    )
      unavailable();
  }

  get(objectId: string): CloudObject | null {
    return this.sql(
      `SELECT b.* FROM _storage_cloud_refs r JOIN _storage_cloud_bytes b ON b.id=r.physical_id
      WHERE r.object_id=? AND b.state='live'`,
    ).get(objectId) as CloudObject | null;
  }

  /** An already admitted reader may finish while retirement blocks new leases. */
  async read(obj: CloudObject, range?: { start: number; end: number }) {
    const transport = this.transport(obj.backend);
    const id = crypto.randomUUID();
    if (
      this.shutdown.signal.aborted ||
      !this.sql(
        `INSERT INTO _storage_cloud_readers(id,physical_id,expires)
      SELECT ?,id,? FROM _storage_cloud_bytes WHERE id=? AND state='live'
      AND drive_id=? AND backend=? AND key=? AND version IS ? AND size=? AND checksum=?`,
      ).run(
        id,
        Date.now() + READER_LEASE,
        obj.id,
        obj.drive_id,
        obj.backend,
        obj.key,
        obj.version,
        obj.size,
        obj.checksum,
      ).changes
    )
      unavailable();
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const release = () => {
      if (!this.readers.delete(id)) return;
      clearTimeout(timer);
      controller.abort();
      void reader?.cancel().catch(() => {});
      this.sql('DELETE FROM _storage_cloud_readers WHERE id=?').run(id);
      this.wake();
    };
    const timer = setTimeout(release, READER_LEASE);
    const renew = this.sql('UPDATE _storage_cloud_readers SET expires=? WHERE id=? AND expires>?');
    let touched = Date.now();
    this.readers.set(id, release);
    try {
      reader = (
        await transport.read(obj.key, range, controller.signal, obj.version ?? undefined, obj.size)
      ).getReader();
      return new ReadableStream<Uint8Array>({
        async pull(out) {
          try {
            const chunk = await reader!.read();
            if (controller.signal.aborted) unavailable();
            if (chunk.done) {
              out.close();
              release();
              return;
            }
            if (Date.now() - touched >= READER_LEASE / 3) {
              touched = Date.now();
              if (!renew.run(touched + READER_LEASE, id, touched).changes) unavailable();
              timer.refresh();
            }
            out.enqueue(chunk.value);
          } catch (error) {
            release();
            out.error(error);
          }
        },
        cancel: release,
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Retry one exact generation. Unknown PUT outcomes remain fenced through a late-arrival window. */
  async cleanOne() {
    const now = Date.now();
    this.sql(
      'DELETE FROM _storage_cloud_readers WHERE id IN (SELECT id FROM _storage_cloud_readers WHERE expires<=? LIMIT 64)',
    ).run(now);
    const lease = now + 5 * 60_000;
    const item = this.sql(
      `UPDATE _storage_cloud_bytes SET state='retiring',due=?
      WHERE id=(SELECT id FROM _storage_cloud_bytes WHERE state!='live' AND due<=? ORDER BY due LIMIT 1)
      RETURNING *`,
    ).get(lease, now) as CloudObject | null;
    if (!item) return false;
    if (
      this.sql('SELECT 1 FROM _storage_cloud_readers WHERE physical_id=? AND expires>?').get(item.id, now)
    ) {
      this.sql('UPDATE _storage_cloud_bytes SET due=? WHERE id=?').run(now + 5000, item.id);
      return true;
    }
    let retryLate = item.uncertain_until > now;
    if (!item.purge_id && (item.multipart || item.uncertain_until !== NOT_SENT)) {
      const transport = this.transport(item.backend);
      if (item.multipart) await transport.abortMultipart(item.key, item.multipart);
      if (item.uncertain_until !== NOT_SENT) await transport.remove(item.key, item.version ?? undefined);
    }
    if (item.origin && item.uncertain_until !== NOT_SENT) {
      const profile = this.releases.get(item.origin);
      if (profile?.type !== 'public') unavailable();
      if (profile.purge) {
        // Resume an in-flight invalidation with the same CallerReference. Each
        // later deletion needs a new one, including a final sweep after expiry.
        const finalId = item.id + '-final';
        const operation =
          item.purge_id ?? (retryLate ? crypto.randomUUID() : item.uncertain_until > 0 ? finalId : item.id);
        if (
          !item.purge_id &&
          !this.sql('UPDATE _storage_cloud_bytes SET purge_id=? WHERE id=? AND due=?').run(
            operation,
            item.id,
            lease,
          ).changes
        )
          return true;
        if (!(await this.purge(profile, item.key, operation))) {
          this.sql('UPDATE _storage_cloud_bytes SET due=? WHERE id=? AND due=?').run(
            Date.now() + 60_000,
            item.id,
            lease,
          );
          return true;
        }
        retryLate = item.uncertain_until > 0 && operation !== finalId;
      }
    }
    if (retryLate) {
      this.sql('UPDATE _storage_cloud_bytes SET purge_id=NULL,due=? WHERE id=? AND due=?').run(
        Math.min(now + 3600_000, item.uncertain_until),
        item.id,
        lease,
      );
    } else
      this.sql("DELETE FROM _storage_cloud_bytes WHERE id=? AND state='retiring' AND due=?").run(
        item.id,
        lease,
      );
    return true;
  }

  close() {
    this.shutdown.abort();
    for (const release of this.readers.values()) release();
  }
}
