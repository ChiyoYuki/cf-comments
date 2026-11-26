const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const encoder = new TextEncoder();

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Generate a monotonically sortable ULID (26 chars, Crockford Base32).
 * Matches schema pattern ^[a-zA-Z0-9_-]{8,64}$.
 */
export function generateId(nowMs = Date.now()): string {
  let time = nowMs;
  const timeChars = new Array<string>(10);
  for (let i = 9; i >= 0; i--) {
    timeChars[i] = CROCKFORD.charAt(time % 32);
    time = Math.floor(time / 32);
  }

  const randBytes = new Uint8Array(10);
  crypto.getRandomValues(randBytes);
  let randBits = 0n;
  for (const b of randBytes) {
    randBits = (randBits << 8n) | BigInt(b);
  }

  const randChars = new Array<string>(16);
  for (let i = 15; i >= 0; i--) {
    randChars[i] = CROCKFORD.charAt(Number(randBits & 31n));
    randBits >>= 5n;
  }

  return timeChars.join("") + randChars.join("");
}

/**
 * Generate a URL-safe cryptographically random token (256 bits).
 */
export function generateRandomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Compute deterministic 0..359 hue from author display name (never from raw email).
 * Anonymous authors get a random hue per comment.
 */
export function computeAvatarHue(authorName: string | null): number {
  if (!authorName) {
    return Math.floor(Math.random() * 360);
  }
  let hash = 2166136261;
  for (let i = 0; i < authorName.length; i++) {
    hash ^= authorName.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 360;
}

export const AVATAR_HASH_RE = /^[0-9a-f]{64}$/;

export async function sha256Hex(message: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(message)));
}

export function buildGravatarUrl(
  avatarHash: string | null | undefined,
): string | null {
  if (!avatarHash || !AVATAR_HASH_RE.test(avatarHash)) {
    return null;
  }
  return `https://gravatar.com/avatar/${avatarHash}?s=96&d=404&r=g`;
}

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = encoder.encode(a);
  const bb = encoder.encode(b);
  if (ab.byteLength !== bb.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}
