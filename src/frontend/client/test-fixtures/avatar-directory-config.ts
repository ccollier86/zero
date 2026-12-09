import { normalizeAuthUserProfile } from '../../../auth/auth-config-user-profile';
import type { AuthPublicConfig } from '../auth-types';

export function avatarDirectoryConfig(enabled: boolean): AuthPublicConfig {
  const { contacts, completion, avatars, ...profile } = normalizeAuthUserProfile({ avatars: enabled });
  return {
    registration: { mode: 'admin-only', bootstrapRequired: false, publicRegistrationEnabled: false },
    userProfile: {
      ...profile, state: 'ready', regional: { ...profile.regional, editable: true },
      avatars: { ...avatars, editable: enabled, state: enabled ? 'ready' : 'disabled' },
    },
  };
}
