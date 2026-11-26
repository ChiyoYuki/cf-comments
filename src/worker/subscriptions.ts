import { AppError, jsonResponse } from "../shared/errors.ts";
import { escapeHtml } from "../shared/html.ts";
import { hmacSha256Hex } from "../shared/id.ts";
import type { RuntimeConfig, WorkerEnv } from "./env.ts";

interface SubscriptionRow {
  email_normalized: string;
  status: "pending" | "verified" | "unsubscribed";
  verify_token_expires_at?: string | null;
}

function noStoreHtml(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    },
  });
}

function renderSubscriptionPage(params: {
  title: string;
  heading: string;
  description: string;
  siteUrl: string;
  form?: {
    actionPath: string;
    token: string;
    buttonLabel: string;
  };
}): string {
  const formHtml = params.form
    ? `<form method="POST" action="${escapeHtml(params.form.actionPath)}">
      <input type="hidden" name="token" value="${escapeHtml(params.form.token)}">
      <button type="submit">${escapeHtml(params.form.buttonLabel)}</button>
    </form>`
    : "";
  const backStyle = params.form
    ? ' style="margin-top:20px;font-size:.85rem"'
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(params.title)}</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#111827;margin:0;padding:32px 16px;display:flex;justify-content:center}
    main{max-width:460px;width:100%;background:#fff;border-radius:16px;padding:28px;box-shadow:0 4px 20px rgba(0,0,0,.08)}
    h1{font-size:1.25rem;margin:0 0 12px}
    p{color:#4b5563;line-height:1.6;margin:0 0 20px}
    button{background:#3b5bdb;color:#fff;border:none;border-radius:999px;padding:10px 22px;font-size:.95rem;cursor:pointer}
    button:hover{background:#364fc7}
    a{color:#3b5bdb;text-decoration:none}
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(params.heading)}</h1>
    <p>${escapeHtml(params.description)}</p>
    ${formHtml}
    <p${backStyle}><a href="${escapeHtml(params.siteUrl)}">返回站点</a></p>
  </main>
</body>
</html>`;
}

async function readTokenFromPost(request: Request): Promise<string> {
  const contentType = request.headers.get("Content-Type") || "";
  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as {
      token?: unknown;
    } | null;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!token) {
      throw new AppError(400, "INVALID_INPUT", "Missing token.");
    }
    return token;
  }

  const params = new URLSearchParams(await request.text());
  const token = params.get("token")?.trim();
  if (!token) {
    throw new AppError(400, "INVALID_INPUT", "Missing token.");
  }
  return token;
}

function readTokenFromQuery(request: Request, errorMessage: string): string {
  const token = new URL(request.url).searchParams.get("token")?.trim();
  if (!token) {
    throw new AppError(400, "INVALID_INPUT", errorMessage);
  }
  return token;
}

function wantsJson(request: Request): boolean {
  return (request.headers.get("Accept") || "").includes("application/json");
}

async function requireVerifySubscription(
  db: D1Database,
  secret: string,
  token: string,
): Promise<{ existing: SubscriptionRow; nowIso: string }> {
  const tokenHash = await hmacSha256Hex(secret, `verify:${token}`);
  const existing = await db
    .prepare(
      "SELECT email_normalized, status, verify_token_expires_at FROM email_subscriptions WHERE verify_token_hash = ?",
    )
    .bind(tokenHash)
    .first<SubscriptionRow>();

  const nowIso = new Date().toISOString();
  if (
    !existing ||
    (existing.verify_token_expires_at &&
      existing.verify_token_expires_at <= nowIso)
  ) {
    throw new AppError(
      400,
      "INVALID_INPUT",
      "Invalid or expired verification token.",
    );
  }
  return { existing, nowIso };
}

async function requireUnsubscribeSubscription(
  db: D1Database,
  secret: string,
  token: string,
): Promise<SubscriptionRow> {
  const tokenHash = await hmacSha256Hex(secret, `unsub:${token}`);
  const existing = await db
    .prepare(
      "SELECT email_normalized, status FROM email_subscriptions WHERE unsubscribe_token_hash = ?",
    )
    .bind(tokenHash)
    .first<SubscriptionRow>();

  if (!existing) {
    throw new AppError(400, "INVALID_INPUT", "Invalid unsubscribe token.");
  }
  return existing;
}

export async function handleGetVerifyPage(
  request: Request,
  env: WorkerEnv,
  cfg: RuntimeConfig,
): Promise<Response> {
  const token = readTokenFromQuery(request, "Missing verification token.");
  await requireVerifySubscription(env.DB, cfg.tokenSigningSecret, token);

  return noStoreHtml(
    renderSubscriptionPage({
      title: "确认订阅回复提醒",
      heading: "确认验证邮箱",
      description:
        "点击下方按钮完成邮箱验证。验证后，仅当你的评论收到已审核的新回复时才会发送提醒邮件。",
      siteUrl: cfg.siteUrl,
      form: {
        actionPath: "/v1/subscriptions/verify",
        token,
        buttonLabel: "确认验证邮箱",
      },
    }),
  );
}

export async function handlePostVerify(
  request: Request,
  env: WorkerEnv,
  cfg: RuntimeConfig,
): Promise<Response> {
  const token = await readTokenFromPost(request);
  const { existing, nowIso } = await requireVerifySubscription(
    env.DB,
    cfg.tokenSigningSecret,
    token,
  );

  await env.DB.prepare(
    `UPDATE email_subscriptions
     SET status = 'verified', verify_token_hash = NULL, verify_token_expires_at = NULL, verified_at = ?, updated_at = ?
     WHERE email_normalized = ?`,
  )
    .bind(nowIso, nowIso, existing.email_normalized)
    .run();

  if (wantsJson(request)) {
    return jsonResponse(
      { status: "verified" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  return noStoreHtml(
    renderSubscriptionPage({
      title: "邮箱验证成功",
      heading: "邮箱已验证",
      description:
        "你已成功订阅评论回复邮件提醒。今后可随时通过邮件底部的链接退订。",
      siteUrl: cfg.siteUrl,
    }),
  );
}

export async function handleGetUnsubscribePage(
  request: Request,
  env: WorkerEnv,
  cfg: RuntimeConfig,
): Promise<Response> {
  const token = readTokenFromQuery(request, "Missing unsubscribe token.");
  await requireUnsubscribeSubscription(env.DB, cfg.tokenSigningSecret, token);

  return noStoreHtml(
    renderSubscriptionPage({
      title: "退订回复提醒",
      heading: "确认退订回复邮件提醒",
      description: "点击下方按钮后，本站将不再向此邮箱发送评论回复提醒邮件。",
      siteUrl: cfg.siteUrl,
      form: {
        actionPath: "/v1/subscriptions/unsubscribe",
        token,
        buttonLabel: "确认退订",
      },
    }),
  );
}

export async function handlePostUnsubscribe(
  request: Request,
  env: WorkerEnv,
  cfg: RuntimeConfig,
): Promise<Response> {
  const token = await readTokenFromPost(request);
  const existing = await requireUnsubscribeSubscription(
    env.DB,
    cfg.tokenSigningSecret,
    token,
  );

  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE email_subscriptions
     SET status = 'unsubscribed', verify_token_hash = NULL, verify_token_expires_at = NULL, updated_at = ?
     WHERE email_normalized = ?`,
  )
    .bind(now, existing.email_normalized)
    .run();

  if (wantsJson(request)) {
    return jsonResponse(
      { status: "unsubscribed" },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  return noStoreHtml(
    renderSubscriptionPage({
      title: "已退订回复提醒",
      heading: "已成功退订",
      description: "我们已停止向该邮箱发送未来的评论回复提醒邮件。",
      siteUrl: cfg.siteUrl,
    }),
  );
}
