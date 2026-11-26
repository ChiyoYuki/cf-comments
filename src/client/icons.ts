import type { CommentSyntax } from "../shared/types.ts";

export type IconName =
  | "reply"
  | "send"
  | "close"
  | "visibility"
  | "forum"
  | "expand"
  | "person"
  | "mail"
  | "link"
  | "verified"
  | "check"
  | "error"
  | "schedule"
  | "refresh"
  | "arrow";

/**
 * Path data injected at build time by scripts/build-static.mjs from
 * `@iconify-json/ic` and `@iconify-json/simple-icons` (24×24 viewBox).
 */
declare const MATERIAL_ICON_PATHS: Record<IconName, string>;
declare const SIMPLE_SYNTAX_ICONS: Record<CommentSyntax, string>;

const SVG_NS = "http://www.w3.org/2000/svg";

function svgIcon(pathData: string, className?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (className) svg.setAttribute("class", className);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", pathData);
  svg.append(path);
  return svg;
}

export function icon(name: IconName, className = "cc-icon"): SVGSVGElement {
  return svgIcon(MATERIAL_ICON_PATHS[name], className);
}

export function syntaxIcon(mode: CommentSyntax): SVGSVGElement {
  return svgIcon(SIMPLE_SYNTAX_ICONS[mode]);
}
