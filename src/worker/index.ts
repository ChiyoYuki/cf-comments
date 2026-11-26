import { cleanupEmailOutbox, drainEmailOutbox } from "../email/outbox.ts";
import { AppError, errorResponse } from "../shared/errors.ts";
import { buildCorsHeaders } from "./auth.ts";
import { parseRuntimeConfig, type WorkerEnv } from "./env.ts";
import {
  handleAdminBackfillAvatars,
  handleAdminCreateComment,
  handleAdminExport,
  handleAdminImport,
  handleAdminListComments,
  handleAdminUpdateComment,
} from "./handlers/admin.ts";
import {
  handleCreateComment,
  handleGetConfig,
  handleListComments,
  handleListReplies,
  handlePreview,
} from "./handlers/public.ts";
import {
  handleGetUnsubscribePage,
  handleGetVerifyPage,
  handlePostUnsubscribe,
  handlePostVerify,
} from "./subscriptions.ts";

function applyHeaders(response: Response, extra: Headers): Response {
  if (!extra.has("Access-Control-Allow-Origin")) {
    return response;
  }
  const merged = new Headers(response.headers);
  extra.forEach((value, key) => {
    merged.set(key, value);
  });
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}

async function dispatchApiRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
  pathname: string,
  method: string,
  cfg: ReturnType<typeof parseRuntimeConfig>,
): Promise<Response> {
  if (pathname === "/v1/config" && method === "GET") {
    return handleGetConfig(cfg);
  }
  if (pathname === "/v1/comments" && method === "GET") {
    return handleListComments(request, env, cfg);
  }
  if (pathname === "/v1/comments" && method === "POST") {
    return handleCreateComment(request, env, cfg, ctx);
  }
  if (pathname === "/v1/preview" && method === "POST") {
    return handlePreview(request, env, cfg);
  }
  if (pathname === "/v1/subscriptions/verify" && method === "GET") {
    return handleGetVerifyPage(request, env, cfg);
  }
  if (pathname === "/v1/subscriptions/verify" && method === "POST") {
    return handlePostVerify(request, env, cfg);
  }
  if (pathname === "/v1/subscriptions/unsubscribe" && method === "GET") {
    return handleGetUnsubscribePage(request, env, cfg);
  }
  if (pathname === "/v1/subscriptions/unsubscribe" && method === "POST") {
    return handlePostUnsubscribe(request, env, cfg);
  }
  if (pathname === "/v1/admin/comments" && method === "GET") {
    return handleAdminListComments(request, env);
  }
  if (pathname === "/v1/admin/comments" && method === "POST") {
    return handleAdminCreateComment(request, env, cfg, ctx);
  }
  if (pathname === "/v1/admin/export" && method === "GET") {
    return handleAdminExport(request, env, cfg);
  }
  if (pathname === "/v1/admin/import" && method === "POST") {
    return handleAdminImport(request, env, cfg);
  }
  if (pathname === "/v1/admin/avatars/backfill" && method === "POST") {
    return handleAdminBackfillAvatars(request, env);
  }

  const repliesMatch =
    method === "GET"
      ? pathname.match(/^\/v1\/comments\/([^/]+)\/replies$/)
      : null;
  if (repliesMatch?.[1]) {
    return handleListReplies(
      request,
      env,
      cfg,
      decodeURIComponent(repliesMatch[1]),
    );
  }

  const adminCommentMatch =
    method === "PATCH"
      ? pathname.match(/^\/v1\/admin\/comments\/([^/]+)$/)
      : null;
  if (adminCommentMatch?.[1]) {
    return handleAdminUpdateComment(
      request,
      env,
      cfg,
      ctx,
      decodeURIComponent(adminCommentMatch[1]),
    );
  }

  throw new AppError(404, "COMMENT_NOT_FOUND", "Endpoint not found.");
}

export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const cfg = parseRuntimeConfig(env);
    const { pathname } = new URL(request.url);
    const method = request.method.toUpperCase();
    const isAdminRoute = pathname.startsWith("/v1/admin/");
    const corsHeaders = buildCorsHeaders(request, cfg, isAdminRoute);

    if (method === "OPTIONS" && pathname.startsWith("/v1/")) {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    try {
      const response = await dispatchApiRequest(
        request,
        env,
        ctx,
        pathname,
        method,
        cfg,
      );
      return applyHeaders(response, corsHeaders);
    } catch (err) {
      if (err instanceof AppError) {
        const headers = new Headers(corsHeaders);
        if (isAdminRoute || pathname.startsWith("/v1/subscriptions/")) {
          headers.set("Cache-Control", "no-store");
        }
        return errorResponse(err, headers);
      }
      console.error("Unhandled worker error:", err);
      return errorResponse(
        new AppError(500, "INTERNAL_ERROR", "Internal server error."),
        corsHeaders,
      );
    }
  },

  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(drainEmailOutbox(env).then(() => cleanupEmailOutbox(env.DB)));
  },
} satisfies ExportedHandler<WorkerEnv>;
