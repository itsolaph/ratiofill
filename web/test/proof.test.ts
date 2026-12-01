// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";

import { OUTCOME_WORDS } from "../src/badge.ts";
import { integer, signedUnits, usd } from "../src/format.ts";
import { errorLogLine, fillNotionalUsd, instructionUnits, outcomeOf } from "../src/proof/data.ts";
import { renderResults } from "../src/proof/render.ts";
import { renderComparison } from "../src/proof/why.ts";
import { doc, scenario } from "./fixture.ts";

let list: HTMLElement;
let provenance: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = "<div id=list></div><div id=prov></div>";
  list = document.getElementById("list")!;
  provenance = document.getElementById("prov")!;
  renderResults(doc, { list, provenance });
});

const row = (id: string) => list.querySelector<HTMLDetailsElement>(`#result-${id}`)!;

describe("test results", () => {
  it("draws one row per recorded scenario, in order, each a native disclosure", () => {
    const rows = [...list.querySelectorAll<HTMLDetailsElement>("details.result")];
    expect(rows.map((el) => el.id)).toEqual(doc.scenarios.map((s) => `result-${s.id}`));
    for (const el of rows) {
      // The whole row is the <summary>: clickable and keyboard-operable.
      expect(el.firstElementChild!.tagName).toBe("SUMMARY");
      expect(el.open).toBe(false);
    }
  });

  it("gives every scenario exactly one outcome badge, read from the run", () => {
    for (const s of doc.scenarios) {
      const badges = row(s.id).querySelectorAll(".badge");
      expect(badges).toHaveLength(1);
      expect(badges[0].querySelector("svg")).not.toBeNull();
      expect((badges[0] as HTMLElement).dataset.outcome).toBe(outcomeOf(s));
    }
  });

  it("labels successes Both filled and atomic reverts Cancelled, nothing changed", () => {
    for (const s of doc.scenarios) {
      const badge = row(s.id).querySelector(".badge")!;
      if (s.transactions.length === 1 && s.transactions[0].success) {
        expect(outcomeOf(s)).toBe("filled");
        expect(badge.textContent).toBe("Both filled");
      }
      if (s.transactions.length === 1 && !s.transactions[0].success) {
        expect(outcomeOf(s)).toBe("cancelled");
        expect(badge.textContent).toBe(OUTCOME_WORDS.cancelled);
        expect(row(s.id).querySelector("[data-positions]")!.textContent).toBe("No change");
      }
    }
    expect(outcomeOf(scenario("atomic_fill"))).toBe("filled");
    expect(outcomeOf(scenario("leg_b_unfillable"))).toBe("cancelled");
  });

  it("shows the naive run as only leg A filled and exposed", () => {
    const s = scenario("naive_two_tx");
    expect(outcomeOf(s)).toBe("exposed");
    const el = row("naive_two_tx");
    const badge = el.querySelector(".badge")!;
    expect(badge.textContent).toMatch(/Only leg A filled/);
    expect(badge.textContent).toMatch(/exposed/);
    const failure = s.transactions[1].error!.name;
    expect(el.querySelector("summary")!.textContent).toContain(failure);
    expect(el.querySelector(".reason")!.textContent).toContain("Phoenix couldn't fill the minimum size");
  });

  it("states positions after in the row from the recorded change", () => {
    const s = scenario("atomic_fill");
    const expected = ["SOL", "BTC"]
      .map((m) => signedUnits(s.positionsAfter[m] - s.positionsBefore[m], doc.markets[m].baseLotDecimals, m))
      .join(", ");
    expect(row("atomic_fill").querySelector("[data-positions]")!.textContent).toBe(expected);
  });

  it("prints positions before and after from the run", () => {
    for (const s of doc.scenarios) {
      const rows = [...row(s.id).querySelectorAll(".positions tbody tr")];
      for (const tr of rows) {
        const market = tr.querySelector("th")!.textContent!;
        const [before, after] = [...tr.querySelectorAll("td")].map((td) => td.textContent);
        const decimals = doc.markets[market].baseLotDecimals;
        expect(before).toBe(signedUnits(s.positionsBefore[market], decimals, market));
        expect(after).toBe(signedUnits(s.positionsAfter[market], decimals, market));
      }
      expect(rows).toHaveLength(Object.keys(s.positionsAfter).length);
    }
  });

  it("prints compute units, error names and the full program log of every transaction", () => {
    for (const s of doc.scenarios) {
      const el = row(s.id);
      const cus = [...el.querySelectorAll("[data-cu]")].map((dd) => dd.textContent);
      expect(cus).toEqual(s.transactions.map((tx) => `${integer(instructionUnits(tx))} CU`));
      const logs = [...el.querySelectorAll("details.log pre")].map((pre) => pre.textContent);
      expect(logs).toEqual(s.transactions.map((tx) => tx.logs.join("\n")));
      for (const tx of s.transactions) {
        if (tx.error) expect(el.textContent).toContain(tx.error.name);
      }
      expect(el.querySelector(".result-detail")!.textContent).toContain("Solana's measure of the work");
    }
  });

  it("translates errors into plain words with numbers from the run", () => {
    expect(row("ratio_out_of_tolerance").querySelector(".reason")!.textContent).toBe(
      "Both legs filled at a hedge ratio of 0.991, outside the 1.49 to 1.51 asked for, so both were undone."
    );
    expect(row("slippage_over_budget").querySelector(".reason")!.textContent).toBe(
      "Both legs filled, but slippage came to 0.45%, over the 0.2% limit, so both were undone."
    );
    expect(row("leg_b_unfillable").querySelector(".reason")!.textContent).toBe(
      "Phoenix couldn't fill the minimum size on leg B, so leg A was undone too."
    );
  });

  it("quotes the log line Phoenix wrote, not its message template", () => {
    const tx = scenario("leg_b_unfillable").transactions[0];
    const line = errorLogLine(tx)!;
    expect(tx.logs.some((log) => log.endsWith(line))).toBe(true);
    expect(row("leg_b_unfillable").querySelector(".said")!.textContent).toBe(line);
    expect(list.textContent).not.toMatch(/<min_base>|<filled_base>/);
  });

  it("states provenance from the file", () => {
    const text = provenance.textContent!;
    expect(text).toContain(doc.provenance.phoenixProgramId);
    expect(text).toContain(doc.provenance.phoenixBpfSha256);
    expect(text).toContain(doc.provenance.riseRev.slice(0, 8));
  });

  it("draws no stamps, slips or torn copies", () => {
    expect(list.querySelector(".stamp, .stub-slip, .stub-tornoff")).toBeNull();
  });
});

describe("comparison strip", () => {
  it("tells two separate orders against RatioFill with the naive run's numbers", () => {
    const naive = scenario("naive_two_tx");
    const fill = naive.transactions[0].phoenixFills[0];
    const parts = renderComparison(doc);
    const text = parts.map((p) => p.textContent).join(" ");
    expect(text).toContain(usd(fillNotionalUsd(doc, fill)));
    expect(text).toContain(naive.transactions[1].error!.name);
    const market = fill.market;
    expect(text).toContain(signedUnits(naive.positionsAfter[market], doc.markets[market].baseLotDecimals, market));
    expect(parts[0].querySelector(".badge")!.getAttribute("data-outcome")).toBe("exposed");
    expect(parts[1].querySelector(".badge")!.getAttribute("data-outcome")).toBe("cancelled");
  });
});
