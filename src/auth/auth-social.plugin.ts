/** Provider-specific Guardian browser routes. Upstream codes never reach the host application's UI. */
import { Elysia, t } from 'elysia';
import { withAuthCommitAdmission } from './auth-commit-admission';
import { admitAuthRequest } from './auth-request-admission';
import {
  authDisplayNameSchema, authNativeContinuationSchema, authNewPasswordSchema, authPasswordSchema, authUsernameSchema,
} from './auth-request-schema';
import { requireSessionServices, type AuthSessionPluginConfig } from './auth-session-dependencies';
import { expired, SocialFlow, socialRandom, socialReturnUrl, type SocialResult } from './auth-social-flow';
import { exchangeSocialCode, socialAuthorizationUrl, type SocialProviderId } from './auth-social-providers';
import {
  finishSocial, listSocialLinks, registerSocial, socialActor, socialLoginProof, unlinkSocial, type SocialConfig,
} from './auth-social-service';
import { appendSetCookieHeader, clearPageSessionCookie, syncPageSessionCookie } from './page-session';
import { AuthError } from './types';

const start = t.Object({
  intent: t.Union([t.Literal('login'), t.Literal('link')]),
  returnTo: t.String({ minLength: 1, maxLength: 4096 }),
  password: t.Optional(authPasswordSchema),
});
const registration = t.Object({
  username: authUsernameSchema, password: authNewPasswordSchema,
  firstName: t.Optional(authDisplayNameSchema), lastName: t.Optional(authDisplayNameSchema),
  mfaEnrollment: t.Optional(t.Boolean()), nativeContinuation: t.Optional(authNativeContinuationSchema),
});

function requireBrowser(config: SocialConfig, request: Request) {
  if (request.headers.get('origin') !== config.social.origin
    || (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) {
    throw new AuthError('Sign-in requires the application origin.', 'SOCIAL_FAILED', 403);
  }
  const services = requireSessionServices(config);
  if (services.store.isBootstrapRequired()) throw new AuthError('Finish setup first.', 'SOCIAL_SIGNUP_DISABLED', 403);
  return services;
}

function admit(config: SocialConfig, request: Request, peerAddress?: string, userId?: string, email?: string) {
  admitAuthRequest({
    service: config.getRequestAdmissionService?.() ?? null, request, peerAddress,
    flow: email ? 'registration' : 'login', subject: email ?? userId,
  });
}

/** Claim the state once before exchange and save only a verified identity or generic failure. */
async function callback(config: SocialConfig, provider: SocialProviderId, request: Request) {
  const flow = new SocialFlow(config.social, provider, request);
  const params = new URL(request.url).searchParams;
  const states = params.getAll('state');
  const codes = params.getAll('code');
  const errors = params.getAll('error');
  if (states.length !== 1 || codes.length + errors.length !== 1) throw expired();
  const state = states[0]!;
  const attempt = await withAuthCommitAdmission(config, () => flow.claim(state));
  let result: SocialResult;
  if (errors.length) {
    result = { ...attempt, error: errors[0] === 'access_denied' ? 'SOCIAL_CANCELLED' : 'SOCIAL_FAILED' };
  } else {
    try {
      const identity = await exchangeSocialCode(flow.authorization(state), codes[0]!);
      result = { ...attempt, identity };
    } catch {
      result = { ...attempt, error: 'SOCIAL_FAILED' };
    }
  }
  await withAuthCommitAdmission(config, () => config.social.db.transaction(() => {
    const proof = !result.link && result.identity ? socialLoginProof(config, result.identity) : undefined;
    flow.advance('claimed', 'ready', { ...result, proof });
  }));
  return new Response(null, { status: 303, headers: {
    location: attempt.returnTo, 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
  } });
}

/** Mount only the explicit providers. Distinct callback paths prevent provider mix-up. */
function createProviderPlugin(config: SocialConfig, provider: SocialProviderId) {
  const { social } = config;
  return new Elysia({ name: 'auth-social-' + provider, prefix: '/social/' + provider })
    .post('/start', async ({ request, body, server, set }) => {
      requireBrowser(config, request);
      const returnTo = socialReturnUrl(social.origin, body.returnTo, provider);
      const actor = body.intent === 'link' ? await socialActor(config, request) : undefined;
      admit(config, request, server?.requestIP(request)?.address, actor?.userId);
      await actor?.verify(body.password);
      const flow = new SocialFlow(social, provider);
      const state = socialRandom();
      const url = socialAuthorizationUrl(flow.authorization(state));
      await withAuthCommitAdmission(config, () => flow.start(state, { returnTo, link: actor?.current().fingerprint }));
      appendSetCookieHeader(set, flow.cookie());
      return { url };
    }, { body: start })
    .get('/callback', ({ request, set }) => {
      set.headers['referrer-policy'] = 'no-referrer';
      return callback(config, provider, request);
    })
    .post('/finish', async ({ request, set }) => {
      const { tokenService } = requireBrowser(config, request);
      const flow = new SocialFlow(social, provider, request);
      const response = await finishSocial(config, flow, request);
      if (!('registrationRequired' in response)) {
        appendSetCookieHeader(set, flow.cookie(true));
        if (!('linked' in response)) await syncPageSessionCookie(set, request, tokenService, response, { clearWhenMissing: true });
      }
      return response;
    })
    .post('/register', async ({ request, body, set, server }) => {
      const { tokenService } = requireBrowser(config, request);
      const flow = new SocialFlow(social, provider, request);
      admit(config, request, server?.requestIP(request)?.address, undefined, flow.read('signup').identity?.email);
      const response = await registerSocial(config, flow, request, body);
      appendSetCookieHeader(set, flow.cookie(true));
      await syncPageSessionCookie(set, request, tokenService, response, { clearWhenMissing: true });
      return response;
    }, { body: registration })
    .post('/unlink', async ({ request, body, set, server }) => {
      const { tokenService } = requireBrowser(config, request);
      const actor = await socialActor(config, request);
      admit(config, request, server?.requestIP(request)?.address, actor.userId);
      await actor.verify(body.password);
      const response = await unlinkSocial(config, provider, actor);
      clearPageSessionCookie(set, request, tokenService);
      return response;
    }, { body: t.Object({ password: authPasswordSchema }) });
}

export function createAuthSocialPlugin(config: AuthSessionPluginConfig, social: SocialConfig['social']) {
  const options = { ...config, social };
  const plugin = new Elysia({ name: 'auth-social' })
    .get('/social/links', ({ request }) => listSocialLinks(options, request));
  for (const id of config.getAuthConfig().social!.providers) plugin.use(createProviderPlugin(options, id));
  return plugin;
}
