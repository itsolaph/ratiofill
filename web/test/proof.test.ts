// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";

import { integer, signedUnits } from "../src/format.ts";
import { errorLogLine, fillNotionalUsd, instructionUnits, stubKind } from "../src/proof/data.ts";
import { renderProofBoard } from "../src/proof/render.ts";
import { renderWhyAtomic } from "../src/proof/why.ts";
import { usd } from "../src/format.ts";
import { doc, scenario } from "./fixture.ts";

let list: HTMLElement;
let provenance: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "<div id=list></div><div id=prov></div>";
  list = document.getElementById("list")!;
  provenance = document.getElementById("prov")!;
  renderProofBoard(doc, { list, provenance });
});

const stub = (id: string) => list.querySelector<HTMLElement>(`#proof-${id}`)!;

describe("proof board", () => {
  it("draws one stub per recorded scenario, in order", () => {
    const ids = [...list.querySelectorAll("article.stub")].map((el) => el.id);
    expect(ids).toEqual(doc.scenarios.map((s) => `proof-${s.id}`));
  });

  it("stamps successes Filled and reverts Void across both copies", () => {
    for (const s of doc.scenarios) {
      const el = stub(s.id);
      const kind = stubKind(s);
      expect(el.dataset.kind).toBe(kind);
      if (kind === "torn") continue;
      const stamps = el.querySelectorAll(".stamp");
      expect(stamps).toHaveLength(1);
      expect(stamps[0].textContent).toBe(kind === "filled" ? "Filled" : "Void");
      // The stamp sits on the slip itself, over both copies.
      expect(stamps[0].parentElement!.classList.contains("stub-slip")).toBe(true);
      expect(el.querySelectorAll(".stub-white, .stub-canary")).toHaveLength(2);
    }
    expect(stubKind(scenario("atomic_fill"))).toBe("filled");
    expect(stubKind(scenario("leg_b_unfillable"))).toBe("void");
  });

  it("shows the naive run as a torn slip with only the white copy stamped", () => {
    const el = stub("naive_two_tx");
    expect(el.dataset.kind).toBe("torn");
    const stamps = el.querySelectorAll(".stamp");
    expect(stamps).toHaveLength(1);
    expect(stamps[0].closest(".stub-top")).not.toBeNull();
    expect(el.querySelector(".stub-tornoff .stamp")).toBeNull();
    const failure = scenario("naive_two_tx").transactions[1].error!.name;
    expect(el.querySelector(".stub-tornoff")!.textContent).toContain(failure);
  });

  it("prints positions before and after from the run", () => {
    for (const s of doc.scenarios) {
      const rows = [...stub(s.id).querySelectorAll(".positions tbody tr")];
      for (const row of rows) {
        const market = row.querySelector("th")!.textContent!;
        const [before, after] = [...row.querySelectorAll("td")].map((td) => td.textContent);
        const decimals = doc.markets[market].baseLotDecimals;
        expect(before).toBe(signedUnits(s.positionsBefore[market], decimals, market));
        expect(after).toBe(signedUnits(s.positionsAfter[market], decimals, market));
      }
      expect(rows).toHaveLength(Object.keys(s.positionsAfter).length);
    }
  });

  it("prints compute units, error names and the full program log of every transaction", () => {
    for (const s of doc.scenarios) {
      const el = stub(s.id);
      const cus = [...el.querySelectorAll("[data-cu]")].map((dd) => dd.textContent);
      expect(cus).toEqual(s.transactions.map((tx) => `${integer(instructionUnits(tx))} CU`));
      const logs = [...el.querySelectorAll("details.log pre")].map((pre) => pre.textContent);
      expect(logs).toEqual(s.transactions.map((tx) => tx.logs.join("\n")));
      for (const tx of s.transactions) {
        if (tx.error) expect(el.textContent).toContain(tx.error.name);
      }
    }
  });

  it("quotes the log line Phoenix wrote, not its message template", () => {
    const tx = scenario("leg_b_unfillable").transactions[0];
    const line = errorLogLine(tx)!;
    expect(tx.logs.some((log) => log.endsWith(line))).toBe(true);
    expect(stub("leg_b_unfillable").querySelector(".said")!.textContent).toBe(line);
    expect(list.textContent).not.toMatch(/<min_base>|<filled_base>/);
  });

  it("states provenance from the file", () => {
    const text = provenance.textContent!;
    expect(text).toContain(doc.provenance.phoenixProgramId);
    expect(text).toContain(doc.provenance.phoenixBpfSha256);
    expect(text).toContain(doc.provenance.riseRev.slice(0, 8));
  });
});

describe("why atomic", () => {
  it("tells the legging story with the naive run's numbers", () => {
    const naive = scenario("naive_two_tx");
    const fill = naive.transactions[0].phoenixFills[0];
    const text = renderWhyAtomic(doc).map((p) => p.textContent).join(" ");
    expect(text).toContain(usd(fillNotionalUsd(doc, fill)));
    expect(text).toContain(naive.transactions[1].error!.name);
    const market = fill.market;
    expect(text).toContain(signedUnits(naive.positionsAfter[market], doc.markets[market].baseLotDecimals, market));
  });
});
