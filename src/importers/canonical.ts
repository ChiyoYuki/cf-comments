import { renderCommentContent } from "../markdown/index.ts";
import { AppError } from "../shared/errors.ts";
import { computeAvatarHue, sha256Hex } from "../shared/id.ts";
import {
  normalizeEmail,
  normalizeHttpUrl,
  normalizePath,
} from "../shared/path.ts";
import {
  type CanonicalExport,
  type CommentRow,
  type CommentStatus,
  type CommentSyntax,
  type ExportComment,
  type ExportPathAlias,
  type ImportReport,
  VALID_COMMENT_STATUSES,
} from "../shared/types.ts";

const ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

function validationError(message: string): never {
  throw new AppError(400, "VALIDATION_ERROR", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseIsoDate(value: unknown, label: string): string {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    validationError(`Invalid ${label}.`);
  }
  return new Date(value).toISOString();
}

export function validateCanonicalExport(raw: unknown): CanonicalExport {
  if (!isRecord(raw)) {
    validationError("Export payload must be an object.");
  }
  if (raw.format !== "cf-comments" || raw.version !== 1) {
    validationError(
      "Unsupported export format or version (expected cf-comments v1).",
    );
  }
  const exportedAt = parseIsoDate(raw.exported_at, "exported_at timestamp");
  if (typeof raw.include_private !== "boolean") {
    validationError("include_private must be a boolean.");
  }
  if (!Array.isArray(raw.comments)) {
    validationError("comments must be an array.");
  }

  const includePrivate = raw.include_private;
  const seenIds = new Set<string>();
  const validatedComments: ExportComment[] = [];

  for (let i = 0; i < raw.comments.length; i++) {
    const c = raw.comments[i];
    if (!isRecord(c)) {
      validationError(`comments[${i}] must be an object.`);
    }

    if (typeof c.id !== "string" || !ID_RE.test(c.id)) {
      validationError(`comments[${i}].id is invalid.`);
    }
    if (seenIds.has(c.id)) {
      validationError(`Duplicate comment id: ${c.id}.`);
    }
    seenIds.add(c.id);

    if (typeof c.path !== "string") {
      validationError(`comments[${i}].path must be a string.`);
    }
    const normalizedPath = normalizePath(c.path);
    if (normalizedPath !== c.path) {
      validationError(
        `comments[${i}].path must be canonical (${normalizedPath}).`,
      );
    }

    if (
      c.parent_id !== null &&
      (typeof c.parent_id !== "string" || !ID_RE.test(c.parent_id))
    ) {
      validationError(`comments[${i}].parent_id is invalid.`);
    }

    if (
      typeof c.status !== "string" ||
      !VALID_COMMENT_STATUSES.has(c.status as CommentStatus)
    ) {
      validationError(`comments[${i}].status is invalid.`);
    }
    const status = c.status as CommentStatus;

    let syntax: CommentSyntax = "gfm";
    if (c.syntax !== undefined) {
      if (c.syntax !== "gfm" && c.syntax !== "mfm") {
        validationError(`comments[${i}].syntax must be 'gfm' or 'mfm'.`);
      }
      syntax = c.syntax;
    }

    if (typeof c.is_admin !== "boolean") {
      validationError(`comments[${i}].is_admin must be boolean.`);
    }

    if (!includePrivate && "author_email" in c) {
      validationError(
        `comments[${i}].author_email is forbidden when include_private is false.`,
      );
    }

    let authorEmail: string | null | undefined;
    if (includePrivate && c.author_email !== undefined) {
      if (c.author_email !== null && typeof c.author_email !== "string") {
        validationError(`comments[${i}].author_email is invalid.`);
      }
      authorEmail = normalizeEmail(c.author_email);
    }

    let authorName: string | null = null;
    if (c.author_name !== undefined && c.author_name !== null) {
      if (typeof c.author_name !== "string" || c.author_name.length > 80) {
        validationError(`comments[${i}].author_name is invalid.`);
      }
      authorName = c.author_name.trim() || null;
    }

    let authorUrl: string | null = null;
    if (c.author_url !== undefined && c.author_url !== null) {
      if (typeof c.author_url !== "string") {
        validationError(`comments[${i}].author_url is invalid.`);
      }
      authorUrl = normalizeHttpUrl(c.author_url);
    }

    let contentMarkdown: string | null = null;
    if (status === "deleted") {
      if (c.content_markdown !== null) {
        validationError(
          `comments[${i}].content_markdown must be null when status is deleted.`,
        );
      }
    } else {
      if (
        typeof c.content_markdown !== "string" ||
        c.content_markdown.trim().length === 0 ||
        c.content_markdown.length > 10000
      ) {
        validationError(
          `comments[${i}].content_markdown must be a non-empty string (<=10000 chars).`,
        );
      }
      contentMarkdown = c.content_markdown;
    }

    const createdAt = parseIsoDate(c.created_at, `comments[${i}].created_at`);
    const updatedAt =
      typeof c.updated_at === "string" &&
      !Number.isNaN(Date.parse(c.updated_at))
        ? new Date(c.updated_at).toISOString()
        : createdAt;

    let source: { system: string; external_id: string } | undefined;
    if (c.source !== undefined) {
      if (
        !isRecord(c.source) ||
        typeof c.source.system !== "string" ||
        typeof c.source.external_id !== "string"
      ) {
        validationError(`comments[${i}].source is invalid.`);
      }
      source = {
        system: c.source.system.trim(),
        external_id: c.source.external_id.trim(),
      };
    }

    validatedComments.push({
      id: c.id,
      path: normalizedPath,
      parent_id: c.parent_id,
      status,
      syntax,
      author_name: status === "deleted" ? null : authorName,
      author_url: status === "deleted" ? null : authorUrl,
      ...(includePrivate
        ? { author_email: status === "deleted" ? null : (authorEmail ?? null) }
        : {}),
      is_admin: c.is_admin,
      content_markdown: contentMarkdown,
      created_at: createdAt,
      updated_at: updatedAt,
      ...(source ? { source } : {}),
    });
  }

  const pathAliases: ExportPathAlias[] = [];
  if (raw.path_aliases !== undefined) {
    if (!Array.isArray(raw.path_aliases)) {
      validationError("path_aliases must be an array.");
    }
    for (const alias of raw.path_aliases) {
      if (
        !isRecord(alias) ||
        typeof alias.alias_path !== "string" ||
        typeof alias.canonical_path !== "string"
      ) {
        validationError("Invalid path_alias entry.");
      }
      pathAliases.push({
        alias_path: normalizePath(alias.alias_path),
        canonical_path: normalizePath(alias.canonical_path),
      });
    }
  }

  return {
    format: "cf-comments",
    version: 1,
    exported_at: exportedAt,
    ...(typeof raw.site === "string" ? { site: raw.site } : {}),
    include_private: includePrivate,
    ...(pathAliases.length > 0 ? { path_aliases: pathAliases } : {}),
    comments: validatedComments,
  };
}

export async function exportCanonicalFromDb(
  db: D1Database,
  options: { includePrivate: boolean; siteUrl?: string },
): Promise<CanonicalExport> {
  const { results: rows } = await db
    .prepare("SELECT * FROM comments ORDER BY created_at ASC, id ASC")
    .all<CommentRow>();

  const { results: aliases } = await db
    .prepare(
      "SELECT alias_path, canonical_path FROM path_aliases ORDER BY alias_path ASC",
    )
    .all<ExportPathAlias>();

  const comments: ExportComment[] = rows.map((row) => {
    const base: ExportComment = {
      id: row.id,
      path: row.path,
      parent_id: row.parent_id,
      status: row.status,
      syntax: row.syntax,
      author_name: row.author_name,
      author_url: row.author_url,
      is_admin: row.is_admin === 1,
      content_markdown: row.content_markdown,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };

    if (options.includePrivate) {
      base.author_email = row.author_email;
    }

    if (row.import_source && row.import_external_id) {
      base.source = {
        system: row.import_source,
        external_id: row.import_external_id,
      };
    }

    return base;
  });

  return {
    format: "cf-comments",
    version: 1,
    exported_at: new Date().toISOString(),
    ...(options.siteUrl ? { site: options.siteUrl } : {}),
    include_private: options.includePrivate,
    ...(aliases.length > 0 ? { path_aliases: aliases } : {}),
    comments,
  };
}

export async function importCanonicalToDb(
  db: D1Database,
  rawPayload: unknown,
  options: { dryRun: boolean; misskeyInstanceUrl?: string | null },
): Promise<ImportReport> {
  const payload = validateCanonicalExport(rawPayload);
  const errors: string[] = [];

  // Load existing IDs and import provenance keys for idempotency
  const { results: existingRows } = await db
    .prepare(
      "SELECT id, path, root_id, import_source, import_external_id FROM comments",
    )
    .all<{
      id: string;
      path: string;
      root_id: string | null;
      import_source: string | null;
      import_external_id: string | null;
    }>();

  const existingById = new Map<
    string,
    { path: string; root_id: string | null }
  >();
  const existingSourceKeys = new Set<string>();
  for (const r of existingRows) {
    existingById.set(r.id, { path: r.path, root_id: r.root_id });
    if (r.import_source && r.import_external_id) {
      existingSourceKeys.add(`${r.import_source}:${r.import_external_id}`);
    }
  }

  const incomingById = new Map<string, ExportComment>();
  for (const c of payload.comments) {
    incomingById.set(c.id, c);
  }

  // Validate tree integrity (orphans, cycles, cross-path replies) and topologically order
  const resolvedRootId = new Map<string, string | null>();
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: ExportComment[] = [];

  function visit(comment: ExportComment): boolean {
    if (visited.has(comment.id)) return true;
    if (visiting.has(comment.id)) {
      errors.push(`Cycle detected involving comment ${comment.id}.`);
      return false;
    }
    visiting.add(comment.id);
    try {
      if (comment.parent_id === null) {
        resolvedRootId.set(comment.id, null);
      } else {
        const parentIncoming = incomingById.get(comment.parent_id);
        const parentExisting = existingById.get(comment.parent_id);
        if (!parentIncoming && !parentExisting) {
          errors.push(
            `Orphan comment ${comment.id}: parent_id ${comment.parent_id} not found.`,
          );
          return false;
        }

        if (parentIncoming) {
          if (parentIncoming.path !== comment.path) {
            errors.push(
              `Cross-path reply ${comment.id}: path ${comment.path} != parent path ${parentIncoming.path}.`,
            );
            return false;
          }
          if (!visit(parentIncoming)) {
            return false;
          }
          resolvedRootId.set(
            comment.id,
            resolvedRootId.get(parentIncoming.id) ?? parentIncoming.id,
          );
        } else if (parentExisting) {
          if (parentExisting.path !== comment.path) {
            errors.push(
              `Cross-path reply ${comment.id}: path ${comment.path} != existing parent path ${parentExisting.path}.`,
            );
            return false;
          }
          resolvedRootId.set(
            comment.id,
            parentExisting.root_id ?? comment.parent_id,
          );
        }
      }

      visited.add(comment.id);
      ordered.push(comment);
      return true;
    } finally {
      visiting.delete(comment.id);
    }
  }

  for (const c of payload.comments) {
    visit(c);
  }

  if (errors.length > 0) {
    return {
      dry_run: options.dryRun,
      total: payload.comments.length,
      inserted: 0,
      skipped_existing: 0,
      warnings: [],
      errors,
    };
  }

  let inserted = 0;
  let skippedExisting = 0;
  const statements: D1PreparedStatement[] = [];

  if (payload.path_aliases) {
    const now = new Date().toISOString();
    for (const alias of payload.path_aliases) {
      statements.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO path_aliases (alias_path, canonical_path, created_at) VALUES (?, ?, ?)",
          )
          .bind(alias.alias_path, alias.canonical_path, now),
      );
    }
  }

  for (const c of ordered) {
    const sourceKey = c.source
      ? `${c.source.system}:${c.source.external_id}`
      : null;
    if (
      existingById.has(c.id) ||
      (sourceKey && existingSourceKeys.has(sourceKey))
    ) {
      skippedExisting++;
      continue;
    }

    const rootId = resolvedRootId.get(c.id) ?? null;
    const syntax: CommentSyntax = c.syntax ?? "gfm";
    const html =
      c.status === "deleted" || !c.content_markdown
        ? null
        : renderCommentContent(c.content_markdown, syntax, {
            misskeyInstanceUrl: options.misskeyInstanceUrl,
          });
    const avatarHue = computeAvatarHue(c.author_name ?? null);
    const avatarHash =
      c.status !== "deleted" && c.author_email
        ? await sha256Hex(c.author_email)
        : null;
    const importSource = c.source?.system ?? "canonical";
    const importExternalId = c.source?.external_id ?? c.id;

    // Historical imports NEVER enable notify_on_reply or trigger emails
    statements.push(
      db
        .prepare(
          `INSERT INTO comments
           (id, path, parent_id, root_id, status, author_name, author_email, author_url,
            avatar_hue, avatar_hash, is_admin, notify_on_reply, syntax, content_markdown, content_html,
            import_source, import_external_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          c.id,
          c.path,
          c.parent_id,
          rootId,
          c.status,
          c.author_name ?? null,
          c.author_email ?? null,
          c.author_url ?? null,
          avatarHue,
          avatarHash,
          c.is_admin ? 1 : 0,
          syntax,
          c.content_markdown,
          html,
          importSource,
          importExternalId,
          c.created_at,
          c.updated_at ?? c.created_at,
        ),
    );
    inserted++;
  }

  if (!options.dryRun && statements.length > 0) {
    await db.batch(statements);
  }

  return {
    dry_run: options.dryRun,
    total: payload.comments.length,
    inserted,
    skipped_existing: skippedExisting,
    warnings: [],
    errors,
  };
}
