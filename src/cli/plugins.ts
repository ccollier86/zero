/** Read-only setup for provider adapters that ship with Zero. No app imports or credential access. */
import { requireSocialOrigin } from '../auth/auth-social-config';

const catalog = {
  google: 'Sign in with Google',
  github: 'Sign in with GitHub',
  r2: 'Cloudflare R2 drives and optional Cloudflare delivery',
  s3: 'Amazon S3 drives and optional CloudFront delivery',
} as const;
type Adapter = keyof typeof catalog;

function usage(): string {
  return [
    'Bundled providers',
    ...Object.entries(catalog).map(([name, description]) => '  ' + name.padEnd(10) + description),
    '',
    'zero plugins setup google github --origin https://app.example.com',
    'zero plugins setup r2 s3',
    '',
    'Choose one or more providers. Setup prints server settings and does not change files.',
  ].join('\n');
}

/** Print only the requested settings. Existing auth and drive policies stay app-owned. */
export function providerSetup(args: string[]): string {
  if (!args.length || (args.length === 1 && ['list', '--list', '--help', '-h'].includes(args[0]!))) return usage();
  if (args[0] !== 'setup') throw new Error('Use zero plugins --list or zero plugins setup <provider...>.');
  const selected = new Set<Adapter>();
  let origin: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const name = args[i]!;
    if (name === '--origin') {
      if (origin) throw new Error('Supply --origin once.');
      origin = requireSocialOrigin(args[++i]);
    } else if (Object.hasOwn(catalog, name)) {
      selected.add(name as Adapter);
    } else {
      throw new Error('Unknown provider or option. Run zero plugins --list.');
    }
  }
  if (!selected.size) throw new Error('Choose a provider from zero plugins --list.');
  const login = [...selected].filter(id => id === 'google' || id === 'github');
  const storage = [...selected].filter(id => id === 'r2' || id === 's3');
  const lines = ['These providers are included in Zero. Merge these settings into your server configuration.'];
  if (login.length) {
    const host = origin ?? 'https://app.example.com';
    lines.push('', 'Guardian · SYSTEM migration 056',
      'Set app.publicUrl to ' + host + (origin ? '.' : ' (replace this example origin).'),
      'auth: { social: { ' + login.map(id => id + ': true').join(', ') + ' } }', '');
    for (const id of login) {
      const prefix = id.toUpperCase();
      lines.push(catalog[id], '  Web callback  ' + host + '/auth/social/' + id + '/callback',
        '  Server secrets  ' + prefix + '_CLIENT_ID, ' + prefix + '_CLIENT_SECRET');
    }
    lines.push('Keep nativeApps and native PKCE for desktop and mobile. Configure provider callbacks on the web server.',
      'Set auth.social.registration to false for existing accounts only.',
      'Guide  docs-next/backend/guardian/social-login.md');
  }
  if (storage.length) {
    lines.push('', 'Managed storage · SYSTEM migration 055',
      'Replace the sample bucket names and drive keys. Keep existing Studio policies.',
      "import { cloudBucketFromEnv } from '@zero/framework/storage';",
      'storage: {', '  studio: { enabled: true },', '  cloud: {', '    buckets: {');
    for (const id of storage) {
      lines.push("      " + id + "_private: cloudBucketFromEnv('" + id + "', 'my-private-" + id + "-bucket'),");
    }
    lines.push('    },', '    drives: { ' + storage.map(id => id + "_files: '" + id + "_private'").join(', ') + ' },',
      '  },', '}');
    if (selected.has('r2')) lines.push('R2 server variables  R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY');
    if (selected.has('s3')) lines.push('S3 server variables  AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY',
      'Optional  AWS_SESSION_TOKEN, AWS_EXPECTED_BUCKET_OWNER');
    lines.push('For multi-tenant drives include the exact tenant ID. Existing files require a separate move.',
      'CDN delivery remains off until configured.',
      'Guides  docs-next/backend/storage/cloud-drives.md and cloud-delivery.md');
  }
  lines.push('', 'Run zero doctor after configuration. Restart the server to apply changes.');
  return lines.join('\n');
}
