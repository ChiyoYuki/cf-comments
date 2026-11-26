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
 * Path data for Google Material Icons (Apache-2.0), injected at build time by
 * scripts/build-static.mjs from `@iconify-json/ic`. Paths target a 24×24
 * viewBox.
 */
declare const MATERIAL_ICON_PATHS: Record<IconName, string>;

export function icon(name: IconName, className = "cc-icon"): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", className);
  const path = document.createElementNS(namespace, "path");
  path.setAttribute("d", MATERIAL_ICON_PATHS[name]);
  svg.append(path);
  return svg;
}
