export interface WildcardOriginPattern {
  protocol: "http:" | "https:";
  baseDomain: string;
  port: string;
}

const WILDCARD_ORIGIN_RE =
  /^(https?:)\/\/\*\.((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?::(\d+))?$/i;

export function parseWildcardOriginPattern(
  pattern: string,
): WildcardOriginPattern | null {
  const match = pattern.match(WILDCARD_ORIGIN_RE);
  if (!match) {
    return null;
  }

  const protocol = match[1]?.toLowerCase() as "http:" | "https:";
  const baseDomain = match[2]?.toLowerCase();
  const rawPort = match[3];
  if (!baseDomain) {
    return null;
  }

  try {
    const normalized = new URL(
      `${protocol}//x.${baseDomain}${rawPort ? `:${rawPort}` : ""}`,
    );
    return {
      protocol,
      baseDomain,
      port: normalized.port,
    };
  } catch {
    return null;
  }
}

export function isOriginAllowed(
  origin: string,
  allowedOrigins: Iterable<string>,
): boolean {
  const patterns = Array.isArray(allowedOrigins)
    ? allowedOrigins
    : Array.from(allowedOrigins);

  if (patterns.includes(origin)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.origin !== origin) {
    return false;
  }

  for (const pattern of patterns) {
    const wildcard = parseWildcardOriginPattern(pattern);
    if (!wildcard) continue;
    if (parsed.protocol !== wildcard.protocol) continue;
    if (parsed.port !== wildcard.port) continue;
    const suffix = `.${wildcard.baseDomain}`;
    if (
      parsed.hostname.length > suffix.length &&
      parsed.hostname.endsWith(suffix)
    ) {
      return true;
    }
  }

  return false;
}
