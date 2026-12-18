/** Add empty, server-owned storage placement and cleanup records. */
import type { Migration } from '../types';
import { defineStorageCloud } from './055_storage_cloud_schema';

export const migration: Migration = {
  version: '055',
  description: 'Per-drive object storage, publication and recovery',
  safety: 'safe',
  up(db) { defineStorageCloud(sql => db.exec(sql)); },
};
