import { describe, expect, it } from "vitest";

import { bpsAsRatio, feeSentence, lotsToUnits, signedUnits } from "../src/format.ts";
import { doc } from "./fixture.ts";

describe("format", () => {
  it("states the taker-fee range from the market list, in bps", () => {
    const fees = Object.values(doc.markets).map((m) => BigInt(m.takerFeeMicro));
    const bps = Number(fees[0]) / 100;
    expect(feeSentence(fees)).toContain(`${bps} bps of notional across the ${fees.length} active markets`);
    expect(feeSentence([300n, 500n])).toContain("3 to 5 bps");
    expect(feeSentence([300n, 500n])).toContain("RatioFill takes nothing.");
  });

  it("converts lots exactly, with signs", () => {
    expect(lotsToUnits(150n, 4)).toBe("0.015");
    expect(lotsToUnits(123_456_700n, 2)).toBe("1,234,567");
    expect(signedUnits(-150, 4, "BTC")).toBe("−0.015 BTC");
    expect(signedUnits(1000, 2, "SOL")).toBe("+10 SOL");
    expect(signedUnits(0, 2, "SOL")).toBe("0 SOL");
    expect(bpsAsRatio(9910n)).toBe("0.9910");
  });
});
