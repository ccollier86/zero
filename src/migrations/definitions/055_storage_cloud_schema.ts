/** Private remote placement records. No legacy file is moved by installing this schema. */
export function defineStorageCloud(exec: (sql: string) => void): void {
  exec(`CREATE TABLE IF NOT EXISTS _storage_cloud_namespaces (
    namespace TEXT PRIMARY KEY, purpose TEXT NOT NULL
  )`);
  exec(`CREATE TABLE IF NOT EXISTS _storage_cloud_drives (
    drive_id TEXT PRIMARY KEY, backend TEXT NOT NULL, target TEXT, publication TEXT,
    cursor TEXT NOT NULL DEFAULT '', scan INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0
  )`);
  exec('CREATE INDEX IF NOT EXISTS storage_cloud_exports ON _storage_cloud_drives(publication) WHERE publication IS NOT NULL');
  exec('CREATE INDEX IF NOT EXISTS storage_cloud_move ON _storage_cloud_drives(due) WHERE target IS NOT NULL');
  exec(`CREATE TABLE IF NOT EXISTS _storage_cloud_bytes (
    id TEXT PRIMARY KEY, drive_id TEXT NOT NULL, backend TEXT NOT NULL,
    key TEXT NOT NULL, version TEXT, checksum TEXT, size INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('writing','live','retiring')),
    due INTEGER NOT NULL, multipart TEXT, uncertain_until INTEGER NOT NULL DEFAULT 0,
    release_for TEXT, operation_id TEXT, origin TEXT, purge_id TEXT,
    UNIQUE(backend,key)
  )`);
  exec("CREATE INDEX IF NOT EXISTS storage_cloud_work ON _storage_cloud_bytes(due) WHERE state!='live'");
  exec("CREATE INDEX IF NOT EXISTS storage_cloud_backend ON _storage_cloud_bytes(backend,state)");
  exec("CREATE INDEX IF NOT EXISTS storage_cloud_scope ON _storage_cloud_bytes(drive_id,release_for,state)");
  exec("CREATE UNIQUE INDEX IF NOT EXISTS storage_cloud_public ON _storage_cloud_bytes(release_for) WHERE state='live' AND release_for IS NOT NULL");
  exec(`CREATE TABLE IF NOT EXISTS _storage_cloud_operations (
    id TEXT PRIMARY KEY, intent TEXT NOT NULL, expires INTEGER NOT NULL
  )`);
  exec('CREATE INDEX IF NOT EXISTS storage_cloud_operations_expiry ON _storage_cloud_operations(expires)');
  exec("CREATE INDEX IF NOT EXISTS storage_cloud_release_work ON _storage_cloud_bytes(release_for,state) WHERE release_for IS NOT NULL");
  exec(`CREATE TABLE IF NOT EXISTS _storage_cloud_refs (
    object_id TEXT PRIMARY KEY, physical_id TEXT NOT NULL REFERENCES _storage_cloud_bytes(id)
  )`);
  exec('CREATE INDEX IF NOT EXISTS storage_cloud_ref ON _storage_cloud_refs(physical_id)');
  exec(`CREATE TABLE IF NOT EXISTS _storage_cloud_readers (
    id TEXT PRIMARY KEY, physical_id TEXT NOT NULL, expires INTEGER NOT NULL
  )`);
  exec('CREATE INDEX IF NOT EXISTS storage_cloud_reader ON _storage_cloud_readers(physical_id,expires)');
  exec('CREATE INDEX IF NOT EXISTS storage_cloud_expiry ON _storage_cloud_readers(expires)');
  exec(`CREATE TRIGGER IF NOT EXISTS storage_cloud_last_reference AFTER DELETE ON _storage_cloud_refs
    WHEN NOT EXISTS (SELECT 1 FROM _storage_cloud_refs WHERE physical_id=OLD.physical_id)
    BEGIN
      UPDATE _storage_cloud_bytes SET state='retiring',due=0 WHERE id=OLD.physical_id;
    END`);
}
