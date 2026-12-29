/**
 * Plumbing shared by the chat API routes: confirming the caller, and that the
 * chat is theirs, before the route body runs.
 */

import type { NextRequest } from "next/server";
import { requireChatSessionOwner, requireSession } from "@/lib/auth";
import { requireChatSessionAccess } from "@/lib/chat/access";

type ChatSessionOwner = Extract<Awaited<ReturnType<typeof requireChatSessionOwner>>, { ok: true }>;
type SessionAuth = Extract<Awaited<ReturnType<typeof requireSession>>, { ok: true }>;

export type OwnedChatSession = ChatSessionOwner["session"];
export type ChatRouteUser = SessionAuth["user"];

interface RouteContext<P> {
  request: NextRequest;
  params: P;
}

interface ChatSessionContext<P> extends RouteContext<P> {
  sessionId: string;
  userId: string;
  session: OwnedChatSession;
}

interface SessionContext<P> extends RouteContext<P> {
  userId: string;
  user: ChatRouteUser;
}

type RouteHandler<T> = (context: T) => Response | Promise<Response>;

function withChatAuth<P extends { sessionId: string }, A extends Record<string, unknown>>(
  handler: RouteHandler<RouteContext<P> & { sessionId: string } & A>,
  authorize: (
    sessionId: string,
  ) => Promise<{ ok: true; auth: A } | { ok: false; response: Response }>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return async (request, context) => {
    const params = await context.params;
    const result = await authorize(params.sessionId);
    if (!result.ok) return result.response;
    return handler({ request, params, sessionId: params.sessionId, ...result.auth });
  };
}

/** Run a chat route after proving the caller owns `sessionId`. */
export function withChatSessionOwner<P extends { sessionId: string } = { sessionId: string }>(
  handler: RouteHandler<ChatSessionContext<P>>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  return withChatAuth<P, { userId: string; session: OwnedChatSession }>(
    handler,
    async (sessionId) => {
      const authResult = await requireChatSessionOwner(sessionId);
      if (!authResult.ok) return authResult;
      return { ok: true, auth: { userId: authResult.userId, session: authResult.session } };
    },
  );
}

interface SharedChatSessionContext<P> extends RouteContext<P> {
  sessionId: string;
  /** The account the chat's workspace and agent belong to. */
  userId: string;
  /** The signed-in account making this request. */
  viewerId: string;
  session: OwnedChatSession;
  isOwner: boolean;
  canManage: boolean;
}

/** Run a chat route after proving the caller owns `sessionId` or shares its project. */
export function withChatSessionAccess<P extends { sessionId: string } = { sessionId: string }>(
  handler: RouteHandler<SharedChatSessionContext<P>>,
): (request: NextRequest, context: { params: Promise<P> }) => Promise<Response> {
  type AccessAuth = {
    userId: string;
    viewerId: string;
    session: OwnedChatSession;
    isOwner: boolean;
    canManage: boolean;
  };
  return withChatAuth<P, AccessAuth>(handler, async (sessionId) => {
    const authResult = await requireChatSessionAccess(sessionId);
    if (!authResult.ok) return authResult;
    const { session, ownerId, viewerId, isOwner, canManage } = authResult.access;
    return {
      ok: true,
      auth: { userId: ownerId, viewerId, session, isOwner, canManage },
    };
  });
}

/** Run a chat route after proving the caller is signed in. */
export function withSession<P extends Record<string, string> = Record<string, never>>(
  handler: RouteHandler<SessionContext<P>>,
): (
  request: NextRequest,
  context?: { params?: Promise<Record<string, unknown>> },
) => Promise<Response> {
  return async (request, context) => {
    const authResult = await requireSession();
    if (!authResult.ok) return authResult.response;
    const params = context?.params ? ((await context.params) as P) : ({} as P);
    return handler({ request, params, userId: authResult.user.id, user: authResult.user });
  };
}
