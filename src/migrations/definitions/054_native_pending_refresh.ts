/** Add an opt-in pending operation ledger. Prior rotations remain ineligible. */
import type { Migration } from '../types';
import { defineNativePendingRefresh } from './054_native_pending_refresh_schema';

export const migration: Migration = {
  version: '054',
  description: 'Native installation-bound pending refresh recovery',
  safety: 'safe',
  /** Install the empty ledger without changing live families or historical receipts. */
  up(db) {
    defineNativePendingRefresh(sql => db.exec(sql));
  },
};
