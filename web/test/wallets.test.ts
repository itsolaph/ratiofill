import type { Wallet } from "@wallet-standard/base";
import { describe, expect, it } from "vitest";

import { PREFERRED_WALLETS, connectWallet, walletChoices } from "../src/wallets.ts";

const fake = (name: string, opts: { chains?: string[]; connect?: boolean; address?: string } = {}): Wallet => {
  const chains = (opts.chains ?? ["solana:mainnet", "solana:devnet"]) as Wallet["chains"];
  const account = { address: opts.address ?? `${name}-address`, publicKey: new Uint8Array(32), chains, features: [] };
  return {
    version: "1.0.0",
    name,
    icon: "data:image/svg+xml,<svg/>",
    chains,
    accounts: [],
    features:
      opts.connect === false
        ? {}
        : { "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) } },
  } as unknown as Wallet;
};

describe("wallet choices", () => {
  it("puts Solflare first, then Phantom and Backpack, then the rest by name", () => {
    const choices = walletChoices([fake("Backpack"), fake("Glow"), fake("Phantom"), fake("Solflare"), fake("Coin98")]);
    expect(choices.map((c) => c.name)).toEqual(["Solflare", "Phantom", "Backpack", "Coin98", "Glow"]);
    expect(choices.every((c) => c.wallet)).toBe(true);
  });

  it("keeps Solflare first as an install link when it is not detected", () => {
    const choices = walletChoices([fake("Phantom")]);
    expect(choices[0]).toEqual({ name: "Solflare", installUrl: PREFERRED_WALLETS[0].installUrl });
    expect(choices[1].wallet?.name).toBe("Phantom");
    expect(choices[2]).toMatchObject({ name: "Backpack" });
  });

  it("offers the three install links with no wallets at all", () => {
    expect(walletChoices([]).map((c) => [c.name, Boolean(c.installUrl)])).toEqual([
      ["Solflare", true],
      ["Phantom", true],
      ["Backpack", true],
    ]);
  });

  it("ignores wallets without Solana mainnet or standard:connect", () => {
    const choices = walletChoices([fake("Solflare", { chains: ["ethereum:1"] }), fake("Glow", { connect: false })]);
    expect(choices.map((c) => c.name)).toEqual(["Solflare", "Phantom", "Backpack"]);
    expect(choices[0].wallet).toBeUndefined();
  });

  it("reads the address through standard:connect only", async () => {
    await expect(connectWallet(fake("Solflare", { address: "So1flareAddress" }))).resolves.toBe("So1flareAddress");
  });
});
