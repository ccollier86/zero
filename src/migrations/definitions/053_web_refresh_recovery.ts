import type { Migration } from '../types';
import { defineWebRefreshRecovery } from './053_web_refresh_recovery_schema';

export const migration: Migration = {
  version: '053',
  description: 'Browser refresh lineage and operation-bound recovery',
  safety: 'safe',
  up(db) {
    defineWebRefreshRecovery(sql => db.exec(sql));
  },
};
