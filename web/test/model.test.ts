import { describe, expect, it } from "vitest";

import { fillAverageUsd, units } from "../src/proof/data.ts";
import { ticketView, type TicketState } from "../src/ticket/model.ts";
import { doc, fixtureBook, fixtureMarket, scenario } from "./fixture.ts";

const atomic = scenario("atomic_fill").transactions[0];
const legAParams = atomic.instruction.params.legA!;
const legBParams = atomic.instruction.params.legB!;

const books = {
  a: { market: fixtureMarket(legAParams.market), book: fixtureBook(legAParams.market) },
  b: { market: fixtureMarket(legBParams.market), book: fixtureBook(legBParams.market) },
};

const ticket = (overrides: Partial<TicketState> = {}): TicketState => ({
  symbolA: legAParams.market,
  sideA: legAParams.side,
  sizeA: units(doc, legAParams.market, legAParams.numBaseLots),
  symbolB: legBParams.market,
  sideB: legBParams.side,
  ratio: String(Number(atomic.instruction.params.targetRatioBps) / 10_000),
  toleranceBps: String(atomic.instruction.params.ratioToleranceBps),
  // Wide enough that the client's per-leg limits reach the second level,
  // like the run's explicit limits did.
  slippageBps: "60",
  ...overrides,
});

describe("ticket model against the LiteSVM run", () => {
  it("sizes leg B like the run and predicts its on-chain fills exactly", () => {
    const view = ticketView(ticket(), books);
    if (view.kind !== "quote") throw new Error(`expected a quote, got ${JSON.stringify(view)}`);

    expect(view.legB.baseLots).toBe(BigInt(legBParams.numBaseLots));
    expect(view.legB.units).toBe(units(doc, legBParams.market, legBParams.numBaseLots));

    const [fillA, fillB] = atomic.phoenixFills;
    expect(view.quote.legA.expectedQuoteLots).toBe(BigInt(fillA.quoteLots));
    expect(view.quote.legB.expectedQuoteLots).toBe(BigInt(fillB.quoteLots));
    expect(view.expectedRatioBps).toBe(BigInt(atomic.fillLog!.ratio_bps as number));
    expect(view.legA.estAvgUsd).toBeCloseTo(fillAverageUsd(doc, fillA), 6);
    expect(view.legB.estAvgUsd).toBeCloseTo(fillAverageUsd(doc, fillB), 6);
    expect(view.problems).toEqual([]);
  });

  it("predicts the combined slippage the program measured against the mids", () => {
    const slip = scenario("slippage_over_budget").transactions[0];
    const measured = /combined slippage (\d+) bps/.exec(slip.ratiofillMessages.join("\n"));
    expect(measured).not.toBeNull();
    const view = ticketView(ticket(), books);
    if (view.kind !== "quote") throw new Error("expected a quote");
    expect(view.expectedSlippageBps).toBe(BigInt(measured![1]));
  });

  it("flags the ratio the program rejected", () => {
    const params = scenario("ratio_out_of_tolerance").transactions[0].instruction.params;
    const view = ticketView(
      ticket({ ratio: String(Number(params.targetRatioBps) / 10_000), toleranceBps: String(params.ratioToleranceBps) }),
      books
    );
    if (view.kind !== "quote") throw new Error("expected a quote");
    expect(view.problems.some((p) => p.includes("ratio would land outside"))).toBe(true);
  });

  it("explains a leg the book cannot fill inside the budget", () => {
    const view = ticketView(ticket({ slippageBps: "10" }), books);
    if (view.kind !== "quote") throw new Error("expected a quote");
    expect(view.legA.fillsCompletely).toBe(false);
    expect(view.problems[0]).toMatch(/^Leg A: the SOL book fills 0 of 10 SOL/);
    expect(view.expectedRatioBps).toBeUndefined();
  });
});

describe("ticket input handling", () => {
  it("waits until both books are in", () => {
    expect(ticketView(ticket(), { a: books.a })).toEqual({ kind: "waiting" });
  });

  it.each([
    [{ sizeA: "ten" }, "sizeA", /Enter leg A's size/],
    [{ sizeA: "0" }, "sizeA", /Enter leg A's size/],
    [{ sizeA: "0.001" }, "sizeA", /steps of 0.01/],
    [{ ratio: "1.23456" }, "ratio", /up to 4 places/],
    [{ ratio: "0" }, "ratio", /above zero/],
    [{ toleranceBps: "-1" }, "toleranceBps", /whole bps/],
    [{ slippageBps: "20000" }, "slippageBps", /whole bps/],
  ] as const)("directs %o to the %s field", (overrides, field, message) => {
    const view = ticketView(ticket(overrides), books);
    expect(view.kind).toBe("invalid");
    if (view.kind !== "invalid") return;
    expect(view.field).toBe(field);
    expect(view.message).toMatch(message);
  });

  it("refuses the same market on both legs", () => {
    const view = ticketView(ticket({ symbolB: legAParams.market }), { a: books.a, b: books.a });
    expect(view).toMatchObject({ kind: "invalid", field: "symbolB" });
  });

  it("explains a one-sided book instead of throwing", () => {
    const view = ticketView(ticket(), { a: books.a, b: { ...books.b, book: { bids: [], asks: books.b.book.asks } } });
    expect(view).toMatchObject({ kind: "invalid" });
    if (view.kind === "invalid") expect(view.message).toMatch(/one-sided/);
  });

  it("explains leg B rounding to zero lots", () => {
    const view = ticketView(ticket({ sizeA: "0.01", ratio: "0.0001" }), books);
    expect(view).toMatchObject({ kind: "invalid", field: "sizeA" });
    if (view.kind === "invalid") expect(view.message).toMatch(/rounds to zero BTC lots/);
  });
});
