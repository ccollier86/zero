/** Native authenticated messaging transport. Guardian owns identity; services own behavior; no provider work or SQL runs in handlers. */
import { Elysia } from 'elysia';
import { createAuthMiddleware, type AuthMiddlewareAuthorizationOptions } from '../auth/auth.middleware';
import type { TokenService } from '../auth/token-service';
import type { LoggingRuntime } from '../logging/logging-runtime';
import type { MessagingService } from './service';
import { MESSAGING_API, type ConversationQuery, type MessageHistoryQuery } from './contracts';
import { currentMessagingRequest } from './http-authority';
import { projectMessagingHttpError } from './http-errors';
import { readMessagingBody, readMessagingQuery } from './http-input';
import { messagingFail, messagingChoice, messagingId, messagingInteger, messagingRecord } from './validation';
import { captureInboxIds } from './inbox-queries';
import { messagingProjectionStream } from './stream';
import { createMessagingAttachmentRoutes } from './attachment-routes';
import { createMessagingReviewRoutes } from './review-routes';

export interface MessagingPluginConfig { getNativeAvatars?(): import('../auth/auth-user-avatar-service').AuthUserAvatarService | null; getService(): MessagingService | null; getTokenService(): TokenService | null; readonly authorization: AuthMiddlewareAuthorizationOptions; getLoggingRuntime?(): LoggingRuntime | null }
/** The caller, not the HTTP layer, retains a mutation identity after an interrupted response. */
export function createMessagingPlugin(config: MessagingPluginConfig) {
  const mutation = (request: Request) => ({ requestId: messagingId(request.headers.get('Idempotency-Key')), signal: request.signal });
  const context = (auth: Parameters<typeof currentMessagingRequest>[1], request: Request) => currentMessagingRequest(config, auth, request);
  const read = (auth: Parameters<typeof currentMessagingRequest>[1], request: Request) => context(auth, request).facade;
  /** Recheck the exact closed period on actor invalidations. Never subscribe to a former group's live timeline. */
  const history = async (auth: Parameters<typeof currentMessagingRequest>[1], request: Request, live: boolean, periodId?: string) => {
    const captured = context(auth, request), options = { signal: request.signal };
    const query = readMessagingQuery(request, periodId === undefined ? ['after', 'limit'] : ['before', 'limit', 'search']);
    // Leave removes the actor from the live roster. Retain only the IDs on
    // this admitted page so edits/deletions can retract its displayed content.
    const retainedMessages = live && periodId !== undefined ? new Set<string>() : undefined;
    const load = async (facade: typeof captured.facade) => {
      if (periodId === undefined) return facade.historyPeriods.list(query, options);
      const page = await facade.historyPeriods.messages(periodId, query, options);
      if (retainedMessages) {
        retainedMessages.clear();
        for (const item of page.items) if (!item.deleted) retainedMessages.add(item.id);
      }
      return page;
    };
    if (!live) return load(captured.facade);
    await load(captured.facade);
    const projection = captured.service.projectionForAuthority(captured.authority);
    return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope,
      () => load(projection), request.signal, { actorId: captured.authority.access.requireUser().userId, retainedMessages }),
    { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
  };
  const inboxIds = (request: Request) => {
    const { ids } = readMessagingQuery(request, ['ids']);
    return captureInboxIds(typeof ids === 'string' ? ids.split(',') : []);
  };
  const noQuery = (request: Request) => { readMessagingQuery(request, []); };
  return new Elysia({ name: 'zero-messaging', prefix: MESSAGING_API })
    .use(createAuthMiddleware(config.getTokenService, config.authorization))
    .onBeforeHandle(({ set }) => { set.headers['Cache-Control'] = 'private, no-store'; })
    .onError(({ error, code, set }) => { if (code === 'NOT_FOUND') return; const failure = projectMessagingHttpError(error, code); set.status = failure.status; set.headers['Cache-Control'] = 'private, no-store'; return failure.body; })
    .get('/config', ({ access, request }) => { noQuery(request); return read(access.requireUser(), request).capabilities(); })
    .get('/directory', ({ access, request }) => read(access.requireUser(), request).directory(readMessagingQuery(request, ['after', 'limit', 'search']) as never, { signal: request.signal }))
    .get('/directory/live', async ({ access, request }) => {
      const captured = context(access.requireUser(), request), query = readMessagingQuery(request, ['after', 'limit', 'search']);
      await captured.facade.directory({ ...query, limit: 1 } as never, { signal: request.signal });
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope, () => projection.directory(query as never, { signal: request.signal }), request.signal,
        { actorId: captured.authority.access.requireUser().userId }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .get('/assistants', ({ access, request }) => { noQuery(request); return read(access.requireUser(), request).assistants.list({ signal: request.signal }); })
    .post('/assistants/:id/conversations', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); return read(user, request).assistants.open(params.id, await readMessagingBody(request) as never, options); }, { parse: 'none' })
    .get('/receipts/:id', ({ access, params, request }) => { noQuery(request); return read(access.requireUser(), request).receipt(params.id, { signal: request.signal }); })
    .get('/history-periods', ({ access, request }) => history(access.requireUser(), request, false))
    .get('/history-periods/live', ({ access, request }) => history(access.requireUser(), request, true))
    .get('/history-periods/:periodId/messages', ({ access, params, request }) => history(access.requireUser(), request, false, params.periodId))
    .get('/history-periods/:periodId/messages/live', ({ access, params, request }) => history(access.requireUser(), request, true, params.periodId))
    .get('/inbox-summary', ({ access, request }) => read(access.requireUser(), request).inboxSummary(inboxIds(request), { signal: request.signal }))
    .get('/inbox-summary/live', async ({ access, request }) => {
      const captured = context(access.requireUser(), request), ids = inboxIds(request), options = { signal: request.signal };
      await captured.facade.inboxSummary(ids, options);
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope,
        () => projection.inboxSummary(ids, options), request.signal, { actorId: captured.authority.access.requireUser().userId }),
      { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .get('/conversations', ({ access, request }) => read(access.requireUser(), request).conversations.list(readMessagingQuery(request, ['after', 'limit', 'archived', 'filter']) as ConversationQuery, { signal: request.signal }))
    .get('/conversations/live', async ({ access, request }) => {
      const captured = context(access.requireUser(), request), query = readMessagingQuery(request, ['after', 'limit', 'archived', 'filter']) as ConversationQuery;
      await captured.facade.conversations.list({ ...query, limit: 1 }, { signal: request.signal });
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope, () => projection.conversations.list(query, { signal: request.signal }), request.signal, { actorId: captured.authority.access.requireUser().userId }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .get('/conversations/:conversationId', ({ access, params, request }) => { noQuery(request); return read(access.requireUser(), request).conversations.get(params.conversationId, { signal: request.signal }); })
    .get('/conversations/:conversationId/read-sharing', ({ access, params, request }) => {
      noQuery(request);
      return read(access.requireUser(), request).conversations.readSharing(params.conversationId, { signal: request.signal });
    })
    .post('/conversations/:conversationId/read-sharing', async ({ access, params, request }) => {
      const user = access.requireUser(), options = mutation(request);
      noQuery(request);
      const r = messagingRecord(await readMessagingBody(request), ['enabled', 'expectedRevision']);
      return read(user, request).conversations.setReadSharing(params.conversationId, r.enabled as boolean, messagingInteger(r.expectedRevision, 0), options);
    }, { parse: 'none' })
    .get('/conversations/:conversationId/messages/:messageId/read-time', ({ access, params, request }) => {
      noQuery(request);
      return read(access.requireUser(), request).conversations.readTime(params.conversationId, params.messageId, { signal: request.signal });
    })
    .get('/conversations/:conversationId/messages/:messageId/read-time/live', async ({ access, params, request }) => {
      noQuery(request);
      const captured = context(access.requireUser(), request), conversationId = messagingId(params.conversationId);
      const messageId = messagingId(params.messageId), options = { signal: request.signal };
      await captured.facade.conversations.readTime(conversationId, messageId, options);
      const projection = captured.service.projectionForAuthority(captured.authority);
      // An open detail shows only the current server decision. A contact block can arrive outside this thread.
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope,
        () => projection.conversations.readTime(conversationId, messageId, options), request.signal,
        { actorId: captured.authority.access.requireUser().userId, conversationId, contactChanges: true }),
      { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
.get('/conversations/:conversationId/people/:userId/avatar', ({ access, params, request }) => {
      noQuery(request);
      const auth = access.requireUser(), avatars = config.getNativeAvatars?.();
      if (!avatars) messagingFail('MESSAGING_NOT_FOUND', 404);
      return avatars.messagingPeer(auth, request, messagingId(params.conversationId), messagingId(params.userId));
    })
    .get('/conversations/:conversationId/people/:userId/avatar/:revision/:assetId', async ({ access, params, request }) => {
      noQuery(request);
      const auth = access.requireUser(), avatars = config.getNativeAvatars?.();
      if (!avatars || !/^[1-9][0-9]{0,15}$/.test(params.revision) || !/^ava_[a-f0-9-]{36}$/.test(params.assetId)) messagingFail('MESSAGING_NOT_FOUND', 404);
      const delivered = await avatars.downloadMessagingPeer(auth, request, messagingId(params.conversationId), messagingId(params.userId),
        messagingInteger(Number(params.revision)), params.assetId);
      request.signal.throwIfAborted();
      return new Response(delivered.stream, { headers: { 'Content-Type': 'image/webp', 'Content-Length': String(delivered.size),
        'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } });
    })
    .get('/conversations/:conversationId/people', ({ access, params, request }) => { noQuery(request); return read(access.requireUser(), request).conversations.people(params.conversationId, { signal: request.signal }); })
    .get('/conversations/:conversationId/people/live', async ({ access, params, request }) => {
      noQuery(request); const captured = context(access.requireUser(), request), id = messagingId(params.conversationId);
      await captured.facade.conversations.people(id, { signal: request.signal });
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope, () => projection.conversations.people(id, { signal: request.signal }), request.signal,
        { actorId: captured.authority.access.requireUser().userId, conversationId: id, contactChanges: true }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .post('/conversations', async ({ access, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); return read(user, request).conversations.create(await readMessagingBody(request) as never, options); }, { parse: 'none' })
    .post('/conversations/:conversationId/:action', async ({ access, params, request }) => {
      const user = access.requireUser(), options = mutation(request); noQuery(request); const action = messagingChoice(params.action, ['rename', 'archive', 'add', 'remove', 'transfer', 'read', 'takeover', 'hand-back']);
      const allowed = action === 'rename' ? ['expectedRevision', 'title'] : action === 'archive' ? ['expectedRevision', 'archived'] : action === 'add' || action === 'remove' || action === 'transfer' ? ['expectedRevision', 'userId'] : action === 'read' ? ['throughSequence'] : action === 'takeover' ? ['expectedEpoch'] : ['expectedEpoch', 'owner'];
      const r = messagingRecord(await readMessagingBody(request), allowed), api = read(user, request).conversations;
      if (action === 'read') return api.markRead(params.conversationId, messagingInteger(r.throughSequence, 0), options);
      if (action === 'takeover') return api.takeover(params.conversationId, messagingInteger(r.expectedEpoch), options);
      if (action === 'hand-back') return api.handBack(params.conversationId, messagingInteger(r.expectedEpoch), messagingChoice(r.owner, ['assistant', 'triage']), options);
      const revision = messagingInteger(r.expectedRevision);
      if (action === 'rename') return api.rename(params.conversationId, revision, r.title as string, options);
      if (action === 'archive') return api.archive(params.conversationId, revision, r.archived as boolean, options);
      if (action === 'transfer') return api.transferOwnership(params.conversationId, revision, messagingId(r.userId), options);
      return action === 'add' ? api.addParticipant(params.conversationId, revision, messagingId(r.userId), options) : api.removeParticipant(params.conversationId, revision, messagingId(r.userId), options);
    }, { parse: 'none' })
    .get('/conversations/:conversationId/messages', ({ access, params, request }) => read(access.requireUser(), request).messages.list(params.conversationId, readMessagingQuery(request, ['before', 'after', 'limit', 'search', 'shared']) as MessageHistoryQuery, { signal: request.signal }))
    .get('/conversations/:conversationId/messages/live', async ({ access, params, request }) => {
      const captured = context(access.requireUser(), request), query = readMessagingQuery(request, ['before', 'after', 'limit', 'search', 'shared']) as MessageHistoryQuery, id = messagingId(params.conversationId);
      await captured.facade.messages.list(id, { ...query, limit: 1 }, { signal: request.signal });
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope, () => projection.messages.list(id, query, { signal: request.signal }), request.signal, { actorId: captured.authority.access.requireUser().userId, conversationId: id, contactChanges: true }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .post('/conversations/:conversationId/messages', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); return read(user, request).messages.send(params.conversationId, await readMessagingBody(request) as never, options); }, { parse: 'none' })
    .get('/conversations/:conversationId/messages/:messageId', ({ access, params, request }) => { noQuery(request); return read(access.requireUser(), request).messages.get(params.conversationId, params.messageId, { signal: request.signal }); })
    .put('/conversations/:conversationId/messages/:messageId', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); const r = messagingRecord(await readMessagingBody(request), ['expectedRevision', 'text']); return read(user, request).messages.edit(params.conversationId, params.messageId, messagingInteger(r.expectedRevision), r.text as string, options); }, { parse: 'none' })
    .delete('/conversations/:conversationId/messages/:messageId', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); const r = messagingRecord(await readMessagingBody(request), ['expectedRevision']); return read(user, request).messages.remove(params.conversationId, params.messageId, messagingInteger(r.expectedRevision), options); }, { parse: 'none' })
    .post('/conversations/:conversationId/messages/:messageId/reactions', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); const r = messagingRecord(await readMessagingBody(request), ['emoji', 'selected']); return read(user, request).messages.react(params.conversationId, params.messageId, r.emoji as string, r.selected as boolean, options); }, { parse: 'none' })
    .get('/contacts', ({ access, request }) => read(access.requireUser(), request).contacts.list(readMessagingQuery(request, ['after', 'limit']) as never, { signal: request.signal }))
    .get('/contacts/live', async ({ access, request }) => {
      const captured = context(access.requireUser(), request), query = readMessagingQuery(request, ['after', 'limit']) as { after?: string; limit?: number };
      await captured.facade.contacts.list({ ...query, limit: 1 }, { signal: request.signal });
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope, () => projection.contacts.list(query, { signal: request.signal }), request.signal,
        { actorId: captured.authority.access.requireUser().userId }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .post('/contacts/:id/:action', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); const action = messagingChoice(params.action, ['request', 'respond', 'block', 'unblock']); const r = messagingRecord(await readMessagingBody(request), action === 'respond' ? ['expectedRevision', 'accept'] : []), api = read(user, request).contacts;
      return action === 'respond' ? api.respond(params.id, messagingInteger(r.expectedRevision), r.accept as boolean, options) : api[action](params.id, options);
    }, { parse: 'none' })
    .post('/support', async ({ access, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); return read(user, request).support.open(await readMessagingBody(request) as never, options); }, { parse: 'none' })
    .get('/support/inboxes', ({ access, request }) => { noQuery(request); return read(access.requireUser(), request).support.inboxes({ signal: request.signal }); })
    .get('/support/queue', ({ access, request }) => read(access.requireUser(), request).support.queue(readMessagingQuery(request, ['after', 'limit', 'owner', 'inboxId']) as never, { signal: request.signal }))
    .get('/support/queue/live', async ({ access, request }) => {
      const captured = context(access.requireUser(), request), query = readMessagingQuery(request, ['after', 'limit', 'owner', 'inboxId']) as never;
      await captured.facade.support.queue(query, { signal: request.signal });
      const projection = captured.service.projectionForAuthority(captured.authority);
      return new Response(messagingProjectionStream(captured.service.runtime, captured.authority.scope, () => projection.support.queue(query, { signal: request.signal }), request.signal,
        { actorId: captured.authority.access.requireUser().userId, supportQueue: true }), { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'private, no-store', 'X-Accel-Buffering': 'no' } });
    })
    .post('/support/:id/claim', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); const r = messagingRecord(await readMessagingBody(request), ['expectedEpoch']); return read(user, request).support.claim(params.id, messagingInteger(r.expectedEpoch), options); }, { parse: 'none' })
    .post('/support/:id/request-human', async ({ access, params, request }) => { const user = access.requireUser(), options = mutation(request); noQuery(request); const r = messagingRecord(await readMessagingBody(request), ['expectedEpoch']); return read(user, request).support.requestHuman(params.id, messagingInteger(r.expectedEpoch), options); }, { parse: 'none' })
    .use(createMessagingAttachmentRoutes(config))
    .use(createMessagingReviewRoutes(config));
}
