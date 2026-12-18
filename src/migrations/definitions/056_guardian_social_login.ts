/** Add private provider bindings and short-lived browser flows without inferring any identities. */
import type { Migration } from '../types';
import { defineGuardianSocialLogin } from './056_guardian_social_login_schema';

export const migration: Migration = {
  version: '056',
  description: 'Guardian social sign-in identities and browser flows',
  safety: 'safe',
  up(db) {
    defineGuardianSocialLogin(db);
  },
};
