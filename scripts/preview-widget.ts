/**
 * Local visual preview for the reader widget.
 *
 * Serves the built static assets from dist/static together with an in-memory
 * mock of the public API and a demo page with theme, hue, locale and width
 * controls. All data is synthetic. Usage:
 *
 *   pnpm run build:static && pnpm run preview:widget
 */
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname } from "node:path";
import { renderCommentContent } from "../src/markdown/index.ts";
import type {
  CommentSyntax,
  CommentThread,
  CreateCommentRequest,
  PublicComment,
  PublicConfig,
} from "../src/shared/types.ts";

const port = Number(process.env.PORT ?? 4173);
const root = new URL("../dist/static/", import.meta.url);
const pageSize = 3;
const replyPageSize = 2;

const config: PublicConfig = {
  version: "1",
  site_url: `http://localhost:${port}`,
  moderation_mode: "post",
  max_content_length: 3000,
  allow_anonymous: true,
  allow_remote_images: true,
  allow_image_upload: false,
  reply_notify_enabled: true,
  gravatar_enabled: false,
  misskey_instance_url: null,
  markdown: {
    syntax_modes: ["gfm", "mfm"],
    default_syntax: "gfm",
    gfm: true,
    mfm: true,
    mfm_functions: [],
    max_nesting_depth: 3,
  },
  turnstile_site_key: null,
};

let sequence = 0;
const base = Date.now();
const rows: PublicComment[] = [];

function add(
  input: {
    name?: string | null;
    url?: string | null;
    admin?: boolean;
    hue?: number;
    parent?: PublicComment;
    syntax?: CommentSyntax;
    minutesAgo: number;
    placeholder?: "hidden" | "deleted";
  },
  markdown: string,
): PublicComment {
  sequence++;
  const id = `demo${String(sequence).padStart(4, "0")}`;
  const created = new Date(base - input.minutesAgo * 60_000).toISOString();
  const parent = input.parent ?? null;
  const row: PublicComment = {
    id,
    path: "/demo/",
    parent_id: parent?.id ?? null,
    root_id: parent ? (parent.root_id ?? parent.id) : null,
    is_placeholder: Boolean(input.placeholder),
    placeholder_reason: input.placeholder ?? null,
    syntax: input.syntax ?? "gfm",
    author_name: input.placeholder ? null : (input.name ?? null),
    author_url: input.url ?? null,
    avatar_hue: input.hue ?? (sequence * 47) % 360,
    avatar_url: null,
    is_admin: Boolean(input.admin),
    content_html: input.placeholder
      ? null
      : renderCommentContent(markdown, input.syntax ?? "gfm"),
    reply_to_author:
      parent && parent.root_id !== null ? parent.author_name : null,
    created_at: created,
    updated_at: created,
  };
  rows.push(row);
  return row;
}

const first = add(
  { name: "晴空", url: "https://example.com/", minutesAgo: 60 * 26, hue: 200 },
  "这篇文章写得很清楚！特别是关于 **Shadow DOM** 隔离的部分。\n\n> 宿主站点保持独立托管\n\n想问一下 `reply-limit` 设为 `0` 时会怎样？",
);
const ownerReply = add(
  { name: "站长", admin: true, parent: first, minutesAgo: 60 * 25, hue: 280 },
  "设为 `0` 时首屏不加载回复，点击「加载更多回复」时再按需请求。",
);
add(
  { name: "Alice", parent: ownerReply, minutesAgo: 60 * 20, hue: 20 },
  "Got it, thanks! That keeps the first paint light.",
);
add(
  { name: "晴空", parent: ownerReply, minutesAgo: 60 * 19, hue: 200 },
  "明白了，谢谢～",
);
add(
  { name: "Bob", parent: first, minutesAgo: 60 * 18, hue: 140 },
  "+1，我也有同样的疑问。",
);
add(
  { name: "Misskey 用户", syntax: "mfm", minutesAgo: 90, hue: 330 },
  "$[tada 🎉] 支持 MFM 太好了！$[blur 这是一段剧透] \n**粗体** 与 <small>小字</small>",
);
const hidden = add({ placeholder: "hidden", minutesAgo: 60 * 40 }, "");
add(
  { name: "Carol", parent: hidden, minutesAgo: 60 * 39, hue: 60 },
  "上面那条被隐藏了，但回复仍然保留上下文。",
);
add(
  { name: null, minutesAgo: 3 },
  "匿名路过，表格测试：\n\n| 功能 | 状态 |\n| --- | --- |\n| GFM | ✅ |\n| MFM | ✅ |",
);
add(
  { name: "Dave", minutesAgo: 60 * 24 * 12, hue: 100 },
  "```ts\nconst hello = (name: string) => `Hello, ${name}!`;\n```\n很久以前的一条评论。",
);
add({ name: "Eve", minutesAgo: 60 * 24 * 30, hue: 250 }, "最早的一条评论 :)");

function threadsFor(path: string): CommentThread[] {
  if (path !== "/demo/") return [];
  const roots = rows
    .filter((row) => row.parent_id === null)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return roots.map((root) => {
    const replies = rows
      .filter((row) => row.root_id === root.id)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    return {
      ...root,
      reply_count: replies.length,
      replies,
      replies_next_cursor: null,
    };
  });
}

function json(response: import("node:http").ServerResponse, body: unknown) {
  response.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function error(
  response: import("node:http").ServerResponse,
  status: number,
  code: string,
  message: string,
) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: { code, message } }));
}

const types: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

const page = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>cf-comments widget preview</title>
<style>
  :root { color-scheme: light dark; --hue: 250; font-family: system-ui, sans-serif; }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  body { margin: 0; background: light-dark(oklch(0.95 0.01 var(--hue)), oklch(0.16 0.014 var(--hue))); color: light-dark(#222, #eee); }
  main { max-inline-size: var(--width, 48rem); margin: 2rem auto; padding: 1.5rem; border-radius: 1rem; background: light-dark(#fff, oklch(0.23 0.015 var(--hue))); }
  cf-comments { --cc-accent: light-dark(oklch(0.55 0.14 var(--hue)), oklch(0.75 0.14 var(--hue))); --cc-on-accent: light-dark(#fff, oklch(0.2 0.05 var(--hue))); --cc-page: light-dark(#fff, oklch(0.23 0.015 var(--hue))); --cc-card: light-dark(oklch(0.975 0.006 var(--hue)), oklch(0.27 0.016 var(--hue))); --cc-surface: light-dark(oklch(0.955 0.01 var(--hue)), oklch(0.29 0.018 var(--hue))); }
  .controls select { padding: 0.375rem 0.625rem; border: 1px solid light-dark(#bbb, #555); border-radius: 0.5rem; background: light-dark(#fff, #2a2a2e); color: inherit; font: inherit; }
  .controls input[type="range"] { vertical-align: middle; accent-color: oklch(0.6 0.14 var(--hue)); }
  form.controls { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; max-inline-size: 48rem; margin: 1rem auto 0; padding: 0 1.5rem; font-size: 0.875rem; }
</style>
</head>
<body>
<form class="controls">
  <label>主题 <select id="theme"><option value="">跟随系统</option><option>light</option><option>dark</option></select></label>
  <label>色相 <input id="hue" type="range" min="0" max="360" value="250"></label>
  <label>宽度 <input id="width" type="range" min="18" max="60" value="48"></label>
  <label>语言 <select id="lang"><option>zh-CN</option><option>en</option><option>ja</option></select></label>
  <label>页面 <select id="path"><option>/demo/</option><option>/empty/</option><option>/error/</option></select></label>
</form>
<main><cf-comments id="widget" api-base="http://localhost:${port}" path="/demo/"></cf-comments></main>
<script type="module" src="/assets/v1/comments.js"></script>
<script type="module">
  const root = document.documentElement;
  const widget = document.getElementById("widget");
  theme.onchange = () => { root.dataset.theme = theme.value; };
  hue.oninput = () => root.style.setProperty("--hue", hue.value);
  width.oninput = () => root.style.setProperty("--width", width.value + "rem");
  lang.onchange = () => { root.lang = lang.value; widget.remove(); document.querySelector("main").append(widget); };
  path.onchange = () => widget.setAttribute("path", path.value);
</script>
</body>
</html>`;

createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://localhost:${port}`);
  try {
    if (url.pathname === "/") {
      response.writeHead(200, { "Content-Type": types[".html"] });
      response.end(page);
      return;
    }
    if (url.pathname === "/v1/config") return json(response, config);
    if (url.pathname === "/v1/comments" && request.method === "GET") {
      const path = url.searchParams.get("path") ?? "/";
      await new Promise((resolve) => setTimeout(resolve, 600));
      if (path === "/error/")
        return error(response, 503, "INTERNAL_ERROR", "模拟的服务暂不可用。");
      const all = threadsFor(path);
      const offset = Number(url.searchParams.get("cursor") ?? 0);
      const limit = Number(url.searchParams.get("reply_limit") ?? 5);
      const items = all.slice(offset, offset + pageSize).map((thread) => ({
        ...thread,
        replies: thread.replies.slice(0, limit),
        replies_next_cursor:
          thread.replies.length > limit ? String(limit) : null,
      }));
      return json(response, {
        path,
        total_approved: rows.filter((row) => !row.is_placeholder).length,
        items,
        next_cursor:
          offset + pageSize < all.length ? String(offset + pageSize) : null,
      });
    }
    const replies = url.pathname.match(/^\/v1\/comments\/([^/]+)\/replies$/);
    if (replies) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const all = rows
        .filter((row) => row.root_id === replies[1])
        .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      const offset = Number(url.searchParams.get("cursor") ?? 0);
      return json(response, {
        root_id: replies[1],
        items: all.slice(offset, offset + replyPageSize),
        next_cursor:
          offset + replyPageSize < all.length
            ? String(offset + replyPageSize)
            : null,
      });
    }
    if (url.pathname === "/v1/comments" && request.method === "POST") {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw) as CreateCommentRequest;
      await new Promise((resolve) => setTimeout(resolve, 700));
      const parent = rows.find((row) => row.id === body.parent_id);
      if (body.parent_id && !parent)
        return error(response, 404, "PARENT_NOT_FOUND", "Parent not found.");
      const row = add(
        {
          name: body.author_name ?? null,
          url: body.author_url ?? null,
          parent,
          syntax: body.syntax,
          minutesAgo: 0,
        },
        body.content,
      );
      return json(response, {
        id: row.id,
        path: row.path,
        parent_id: row.parent_id,
        root_id: row.root_id,
        status: "approved",
        verification_queued: Boolean(body.notify_on_reply),
        comment: row,
      });
    }
    const file = new URL(`.${url.pathname}`, root);
    if (!file.href.startsWith(root.href)) throw new Error("outside root");
    const data = await readFile(file);
    response.writeHead(200, {
      "Content-Type":
        types[extname(file.pathname)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    response.end(data);
  } catch {
    if (!response.headersSent) error(response, 404, "NOT_FOUND", "Not found.");
  }
}).listen(port, () => {
  console.log(`Widget preview: http://localhost:${port}/`);
});
