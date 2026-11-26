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
  if (!match) return null;

  const protocol = match[1]?.toLowerCase() as "http:" | "https:";
  const baseDomain = (match[2] ?? "").toLowerCase();
  const rawPort = match[3];
  const normalized = URL.parse(
    `${protocol}//x.${baseDomain}${rawPort ? `:${rawPort}` : ""}`,
  );
  if (!normalized) return null;

  return {
    protocol,
    baseDomain,
    port: normalized.port,
  };
}

export function isOriginAllowed(
  origin: string,
  allowedOrigins: Iterable<string>,
): boolean {
  let parsed: URL | null | undefined;

  for (const pattern of allowedOrigins) {
    if (pattern === origin) {
      return true;
    }

    const wildcard = parseWildcardOriginPattern(pattern);
    if (!wildcard) continue;

    if (parsed === undefined) {
      const url = URL.parse(origin);
      parsed = url && url.origin === origin ? url : null;
    }
    if (!parsed) continue;

    if (
      parsed.protocol === wildcard.protocol &&
      parsed.port === wildcard.port &&
      parsed.hostname.endsWith(`.${wildcard.baseDomain}`) &&
      parsed.hostname.length > wildcard.baseDomain.length + 1
    ) {
      return true;
    }
  }

  return false;
}
