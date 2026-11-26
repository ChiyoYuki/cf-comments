import type { CommentSyntax } from "../shared/types.ts";
import { renderGfm } from "./gfm.ts";
import {
  ALLOWED_MFM_FUNCTIONS,
  MFM_MAX_NESTING_DEPTH,
  type MfmRenderOptions,
  renderMfm,
} from "./mfm.ts";

export { ALLOWED_MFM_FUNCTIONS, MFM_MAX_NESTING_DEPTH };

/**
 * Render comment source text using the explicitly selected syntax (`gfm` or `mfm`).
 * Always produces a sanitized inner HTML fragment without an outer `.cc-md` wrapper.
 */
export function renderCommentContent(
  source: string,
  syntax: CommentSyntax = "gfm",
  options: MfmRenderOptions = {},
): string {
  return syntax === "mfm" ? renderMfm(source, options) : renderGfm(source);
}
