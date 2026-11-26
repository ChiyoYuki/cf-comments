import { AppError } from "./errors.ts";
import { bytesToBase64Url } from "./id.ts";

export interface CursorPayload {
  t: string;
  id: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fromBase64Url(token: string): string {
  const padded = token.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + "=".repeat(padLen));
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return decoder.decode(bytes);
}

export function encodeCursor(payload: CursorPayload): string {
  return bytesToBase64Url(
    encoder.encode(JSON.stringify({ t: payload.t, id: payload.id })),
  );
}

export function decodeCursor(raw: string): CursorPayload {
  if (!raw || raw.length > 512) {
    throw new AppError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(raw));
  } catch {
    throw new AppError(400, "INVALID_CURSOR", "Malformed pagination cursor.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new AppError(400, "INVALID_CURSOR", "Malformed pagination cursor.");
  }
  const { t, id } = parsed as Record<string, unknown>;
  if (
    typeof t !== "string" ||
    typeof id !== "string" ||
    !t ||
    !id ||
    Number.isNaN(Date.parse(t))
  ) {
    throw new AppError(400, "INVALID_CURSOR", "Malformed pagination cursor.");
  }
  return { t, id };
}
