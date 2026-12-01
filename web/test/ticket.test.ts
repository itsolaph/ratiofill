import { describe, expect, it } from "vitest";

import { units } from "../src/proof/data.ts";
import { NOT_LIVE_LABEL, NOT_LIVE_NOTE, primaryAction } from "../src/ticket/action.ts";
import { formView, percentToBps, type TicketForm, type TicketView } from "../src/ticket/model.ts";
import { legBReason, orderSummary } from "../src/ticket/summary.ts";
import { doc, fixtureBook, fixtureMarket, scenario } from "./fixture.ts";

const atomic = scenario("atomic_fill").transactions[0];
const legAParams = atomic.instruction.params.legA!;
const legBParams = atomic.instruction.params.legB!;

const books = {
  a: { market: fixtureMarket(legAParams.market), book: fixtureBook(legAParams.market) },
  b: { market: fixtureMarket(legBParams.market), book: fixtureBook(legBParams.market) },
};

const form = (overrides: Partial<TicketForm> = {}): TicketForm => ({
  symbolA: legAParams.market,
  sideA: legAParams.side,
  sizeA: units(doc, legAParams.market, legAParams.numBaseLots),
  symbolB: legBParams.market,
  ratio: "1",
  tolerancePct: "1",
  slippagePct: "0.6",
  ...overrides,
});

const unitsA = units(doc, legAParams.market, legAParams.numBaseLots);
const unitsB = units(doc, legBParams.market, legBParams.numBaseLots);

describe("percent limits", () => {
  it("turns percentages into whole bps with string math", () => {
    expect(percentToBps("0.5")).toBe("50");
    expect(percentToBps("0.29")).toBe("29");
    expect(percentToBps("1")).toBe("100");
    expect(percentToBps(" 2.25 ")).toBe("225");
    expect(percentToBps("100")).toBe("10000");
    for (const bad of ["", "-1", "0.333", "101", "abc", "1e2"]) expect(percentToBps(bad)).toBeUndefined();
  });

  it("directs a bad custom limit to its field in percent words", () => {
    expect(formView(form({ slippagePct: "0.333" }), books)).toMatchObject({ kind: "invalid", field: "slippageBps" });
    const view = formView(form({ tolerancePct: "x" }), books);
    expect(view).toMatchObject({ kind: "invalid", field: "toleranceBps" });
    if (view.kind === "invalid") expect(view.message).toMatch(/percentage/);
  });

  it("gives leg B the opposite side of leg A", () => {
    const long = formView(form({ sideA: "bid" }), books);
    const short = formView(form({ sideA: "ask" }), books);
    if (long.kind !== "quote" || short.kind !== "quote") throw new Error("expected quotes");
    expect(long.legB.side).toBe("ask");
    expect(short.legB.side).toBe("bid");
  });
});

describe("order summary sentence", () => {
  it("says what will happen, in plain words, from the inputs", () => {
    const view = formView(form(), books);
    if (view.kind !== "quote") throw new Error(`expected a quote, got ${JSON.stringify(view)}`);
    // The fixture book sizes leg B exactly as the LiteSVM run did.
    expect(view.legB.units).toBe(unitsB);
    const { sentence, short } = orderSummary(view);
    expect(sentence).toBe(
      `You buy ${unitsA} SOL-PERP and sell ${unitsB} BTC-PERP in one transaction. ` +
        "If either leg can't fill within 0.6% slippage, nothing happens. " +
        "The same goes if the hedge ratio you get lands outside 0.99 to 1.01."
    );
    expect(short).toBe(`Buy ${unitsA} SOL, sell ${unitsB} BTC`);
    expect(legBReason(view)).toBe(`${unitsB} BTC ≈ same dollar value as ${unitsA} SOL at mid prices`);
  });

  it("swaps the verbs when leg A is the short", () => {
    const view = formView(form({ sideA: "ask" }), books);
    if (view.kind !== "quote") throw new Error("expected a quote");
    expect(orderSummary(view).sentence).toMatch(/^You sell .+ SOL-PERP and buy .+ BTC-PERP in one transaction\./);
  });

  it("explains a hedge ratio other than 1", () => {
    const view = formView(form({ ratio: "0.5" }), books);
    if (view.kind !== "quote") throw new Error("expected a quote");
    expect(legBReason(view)).toMatch(/≈ 0\.5 × the dollar value of/);
    // The program's tolerance is absolute on the ratio: 0.5 with 100 bps is 0.49 to 0.51.
    expect(orderSummary(view).sentence).toContain("lands outside 0.49 to 0.51");
  });

  it("asks for a fix instead of describing an invalid order", () => {
    expect(orderSummary(formView(form({ sizeA: "ten" }), books)).sentence).toBe("Fix the highlighted field to see your order.");
    expect(orderSummary({ kind: "waiting" }).sentence).toBe("Loading live prices from Phoenix.");
  });
});

describe("primary button precedence", () => {
  const ready = formView(form(), books);
  const invalid: TicketView = { kind: "invalid", field: "sizeA", message: "Enter leg A's size in SOL, for example 10." };

  it("asks for a wallet first, whatever else is true", () => {
    for (const deploy of ["checking", "deployed", "not-deployed", "rpc-error"] as const) {
      for (const view of [ready, invalid]) {
        const action = primaryAction({ walletConnected: false, deploy, view, busy: false });
        expect(action).toMatchObject({ kind: "connect", label: "Connect wallet", disabled: false });
      }
    }
  });

  it("says plainly when the program is not live, before any input problem", () => {
    for (const view of [ready, invalid]) {
      const action = primaryAction({ walletConnected: true, deploy: "not-deployed", view, busy: false });
      expect(action).toEqual({ kind: "not-deployed", label: NOT_LIVE_LABEL, disabled: true, note: NOT_LIVE_NOTE, resultsLink: true });
    }
    expect(NOT_LIVE_LABEL).toBe("Not live on mainnet yet");
  });

  it("never calls a failed deployment check not live", () => {
    for (const deploy of ["checking", "rpc-error"] as const) {
      const action = primaryAction({ walletConnected: true, deploy, view: ready, busy: false });
      expect(action.disabled).toBe(true);
      expect(action.label).not.toBe(NOT_LIVE_LABEL);
    }
  });

  it("disables with the reason on invalid input, then offers Review & sign", () => {
    expect(primaryAction({ walletConnected: true, deploy: "deployed", view: invalid, busy: false })).toMatchObject({
      kind: "invalid",
      disabled: true,
      note: invalid.kind === "invalid" ? invalid.message : "",
    });
    const tight = formView(form({ slippagePct: "0.1" }), books);
    if (tight.kind !== "quote") throw new Error("expected a quote");
    expect(primaryAction({ walletConnected: true, deploy: "deployed", view: tight, busy: false })).toMatchObject({
      kind: "invalid",
      disabled: true,
      note: tight.problems[0],
    });
    expect(primaryAction({ walletConnected: true, deploy: "deployed", view: ready, busy: false })).toMatchObject({
      kind: "ready",
      label: "Review & sign",
      disabled: false,
    });
    expect(primaryAction({ walletConnected: true, deploy: "deployed", view: ready, busy: true })).toMatchObject({
      kind: "busy",
      disabled: true,
    });
  });
});
