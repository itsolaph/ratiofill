import "./styles.css";

import { GITHUB_URL, RISE_SDK_URL } from "./config.ts";
import { h } from "./dom.ts";
import type { ProofDocument } from "./proof/data.ts";
import { renderProofBoard } from "./proof/render.ts";
import { renderWhyAtomic } from "./proof/why.ts";
import { mountTicket } from "./ticket/view.ts";

for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-github]")) link.href = GITHUB_URL;
for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-rise]")) link.href = RISE_SDK_URL;

mountTicket(document.querySelector<HTMLFormElement>("#slip")!);

const loadProof = async () => {
  const list = document.querySelector<HTMLElement>("[data-proof-list]")!;
  const provenance = document.querySelector<HTMLElement>("[data-provenance]")!;
  const why = document.querySelector<HTMLElement>("[data-why]")!;
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}proof/scenarios.json`);
    if (!response.ok) throw new Error(String(response.status));
    const doc = (await response.json()) as ProofDocument;
    renderProofBoard(doc, { list, provenance });
    why.replaceChildren(...renderWhyAtomic(doc));
    list.setAttribute("aria-busy", "false");
  } catch {
    const retry = h("button", { class: "button button-ink", type: "button" }, "Load the runs again");
    retry.addEventListener("click", () => void loadProof());
    list.replaceChildren(h("p", { class: "proof-loading" }, "The recorded runs didn't load. "), retry);
  }
};

void loadProof();
