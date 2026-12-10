import { defineNativeRefreshRecoveryTables } from './052_native_refresh_recovery_schema';
import type { Migration } from '../types';

export const migration: Migration = {
  version: '052',
  description: 'Installation-bound native refresh recovery',
  safety: 'safe',
  up(db) {
    defineNativeRefreshRecoveryTables(sql => db.exec(sql));
  },
};
