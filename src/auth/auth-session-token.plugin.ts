/** Refresh-token rotation and logout routes. */

import { Elysia, t } from 'elysia';
import { withAuthCommitAdmission } from './auth-commit-admission';
import {
  revokeAndClearPageSessionCookie,
  resolvePageSessionCookie,
  setPageSessionCookie,
} from './page-session';
import {
  requireSessionTokenService,
  type AuthSessionPluginConfig,
} from './auth-session-dependencies';
import { authTokenSchema } from './auth-request-schema';
import { AuthError } from './types';
import { authAuditRequestFromRequest } from './auth-audit-service';

export function createAuthSessionTokenPlugin(config: AuthSessionPluginConfig) {
  return new Elysia({ name: 'auth-session-token' })
    .post('/refresh/v2', async ({ body, request }) => {
      const url = new URL(request.url);
      const endpoint = config.webOrigin
        ? new URL(url.pathname, config.webOrigin).href : url.href;
      const tokens = requireSessionTokenService(config);
      const result = await tokens.rotateWebRefreshRequest(body, endpoint);
      if (!result) throw invalidRefresh();
      // The response may arrive later than a new login. Never send Set-Cookie
      // until the SDK has durably installed this particular successor.
      return { ...result, ...resolveRefreshedTenant(config, result.refreshToken) };
    }, { body: t.Object({
      refreshToken: authTokenSchema, attemptId: t.String({ minLength: 36, maxLength: 36 }),
      proof: t.String({ minLength: 1, maxLength: 2048 }),
    }) })
    .post('/refresh/page', async ({ body, request, set }) => {
      await setPageSessionCookie(set, request, requireSessionTokenService(config), body.refreshToken, 'renew');
      return { ok: true };
    }, { body: t.Object({ refreshToken: authTokenSchema }) })
    .post(
      '/refresh',
      async ({ body, request, set }) => {
        const tokens = requireSessionTokenService(config);
        // Capture legacy ownership while its exact refresh proof is still live.
        await resolvePageSessionCookie(request, tokens);
        const result = await tokens.rotateRefreshToken(body.refreshToken);
        if (!result) throw invalidRefresh();
        const response = {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
          ...resolveRefreshedTenant(config, result.refreshToken),
        };
        await setPageSessionCookie(set, request, tokens, response.refreshToken, 'legacy-refresh');
        return response;
      },
      { body: t.Object({ refreshToken: authTokenSchema }) }
    )
    .post(
      '/logout',
      async ({ body, request, set }) => {
        const tokens = requireSessionTokenService(config);
        await resolvePageSessionCookie(request, tokens);
        if (body.refreshToken) {
          const refreshToken = body.refreshToken;
          await withAuthCommitAdmission(config, () => tokens.revokeRefreshTokenByRaw(
            refreshToken,
            authAuditRequestFromRequest(request),
          ), request.signal);
        }
        await revokeAndClearPageSessionCookie(set, request, tokens);
        return { ok: true };
      },
      {
        body: t.Object({
          refreshToken: t.Optional(authTokenSchema),
        }),
      }
    );
}

function invalidRefresh() {
  return new AuthError('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN', 401);
}

function resolveRefreshedTenant(
  config: AuthSessionPluginConfig,
  refreshToken: string,
) {
  if (config.getAuthConfig().tenancy?.mode !== 'multi') return {};
  const tenantSessions = config.getAuthTenantSessionService();
  if (!tenantSessions) {
    throw new AuthError('Auth not initialized', 'AUTH_NOT_READY', 503);
  }
  return { activeTenant: tenantSessions.issuedTenant(refreshToken) };
}
