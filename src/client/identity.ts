export type Identity = {
  name: string;
  email: string;
  url: string;
};

export const identityStorageKey = "cf-comments:identity";

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizeIdentity(record: Record<string, unknown>): Identity | null {
  const identity = {
    name: text(record.name, 80),
    email: text(record.email, 254),
    url: text(record.url, 512),
  };
  return identity.name || identity.email || identity.url ? identity : null;
}

/** Parses a remembered identity, ignoring anything malformed or oversized. */
export function parseIdentity(raw: string | null): Identity | null {
  if (!raw || raw.length > 4096) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    return normalizeIdentity(value as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** Reads the identity remembered on this device; storage may be unavailable. */
export function loadIdentity(storage?: Storage): Identity | null {
  try {
    return parseIdentity((storage ?? localStorage).getItem(identityStorageKey));
  } catch {
    return null;
  }
}

/** Saves (or forgets, when `identity` is null or empty) the commenter details. */
export function saveIdentity(identity: Identity | null, storage?: Storage) {
  try {
    const target = storage ?? localStorage;
    const clean = identity && normalizeIdentity(identity);
    if (clean) target.setItem(identityStorageKey, JSON.stringify(clean));
    else target.removeItem(identityStorageKey);
  } catch {
    // Private browsing or sandboxed frames may reject storage access.
  }
}
