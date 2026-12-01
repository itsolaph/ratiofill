// Status is always icon + word + colour, never colour alone. The three
// outcomes a pair order can have, plus small ok/warn marks for estimates.

export type Outcome = "filled" | "cancelled" | "exposed";
export type IconName = Outcome | "ok" | "warn";

const SVG_NS = "http://www.w3.org/2000/svg";

// 20×20 strokes, drawn for this page.
const PATHS: Record<IconName, string[]> = {
  // Check in a circle.
  filled: ["M10 1.75a8.25 8.25 0 1 0 0 16.5a8.25 8.25 0 1 0 0-16.5Z", "M6.2 10.3l2.6 2.6l5-5.4"],
  ok: ["M10 1.75a8.25 8.25 0 1 0 0 16.5a8.25 8.25 0 1 0 0-16.5Z", "M6.2 10.3l2.6 2.6l5-5.4"],
  // Shield: protected, nothing changed.
  cancelled: ["M10 1.8l6.6 2.6v5.1c0 4.2-2.8 7.2-6.6 8.7c-3.8-1.5-6.6-4.5-6.6-8.7V4.4Z", "M6.9 10h6.2"],
  // Triangle with a bang: exposed.
  exposed: ["M10 2.4l8.1 14.3H1.9Z", "M10 7.6v4.3", "M10 14.2v.1"],
  warn: ["M10 2.4l8.1 14.3H1.9Z", "M10 7.6v4.3", "M10 14.2v.1"],
};

export const icon = (name: IconName): SVGSVGElement => {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", `icon icon-${name}`);
  for (const d of PATHS[name]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
};

export const OUTCOME_WORDS: Record<Outcome, string> = {
  filled: "Both filled",
  cancelled: "Cancelled, nothing changed",
  exposed: "Only leg A filled, left exposed",
};

/** The outcome badge: icon, word, tinted background. */
export const outcomeBadge = (outcome: Outcome, words = OUTCOME_WORDS[outcome]): HTMLElement => {
  const badge = document.createElement("span");
  badge.className = `badge badge-${outcome}`;
  badge.dataset.outcome = outcome;
  const text = document.createElement("span");
  text.className = "badge-word";
  text.textContent = words;
  badge.append(icon(outcome), text);
  return badge;
};
