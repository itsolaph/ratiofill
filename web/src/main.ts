import "./styles.css";

import { GITHUB_URL, RISE_SDK_URL } from "./config.ts";
import { h } from "./dom.ts";
import type { ProofDocument } from "./proof/data.ts";
import { renderResults } from "./proof/render.ts";
import { renderComparison } from "./proof/why.ts";
import { mountTicket } from "./ticket/view.ts";

for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-github]")) link.href = GITHUB_URL;
for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-rise]")) link.href = RISE_SDK_URL;

mountTicket(
  document.querySelector<HTMLFormElement>("#ticket")!,
  document.querySelector<HTMLDialogElement>("#wallet-dialog")!
);

// A link to one result (#result-<id>) opens that row.
const openLinkedResult = () => {
  const target = location.hash.startsWith("#result-") ? document.getElementById(location.hash.slice(1)) : null;
  if (target instanceof HTMLDetailsElement) target.open = true;
};
window.addEventListener("hashchange", openLinkedResult);

const loadResults = async () => {
  const list = document.querySelector<HTMLElement>("[data-results]")!;
  const provenance = document.querySelector<HTMLElement>("[data-provenance]")!;
  const compare = document.querySelector<HTMLElement>("[data-compare]")!;
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}proof/scenarios.json`);
    if (!response.ok) throw new Error(String(response.status));
    const doc = (await response.json()) as ProofDocument;
    renderResults(doc, { list, provenance });
    compare.replaceChildren(...renderComparison(doc));
    list.setAttribute("aria-busy", "false");
    openLinkedResult();
  } catch {
    const retry = h("button", { class: "button button-quiet", type: "button" }, "Load the runs again");
    retry.addEventListener("click", () => void loadResults());
    list.replaceChildren(h("p", { class: "loading-line" }, "The recorded runs didn't load. "), retry);
  }
};

void loadResults();
