// Tiny element builder: h("p", { class: "x" }, "text", child).

type Child = Node | string | number | null | undefined | false;

export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    el.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === "number" ? String(child) : child);
  }
  return el;
};

/**
 * Update text only when it changed, and mark the change so CSS can tick it.
 * Never replaces the node, so focus and selection elsewhere are untouched.
 */
export const setText = (el: Element | null, text: string, tick = true): void => {
  if (!el || el.textContent === text) return;
  const hadValue = el.textContent !== "" && !el.classList.contains("is-loading");
  el.textContent = text;
  el.classList.remove("is-loading");
  if (tick && hadValue) {
    el.classList.remove("is-ticking");
    void (el as HTMLElement).offsetWidth;
    el.classList.add("is-ticking");
  }
};
