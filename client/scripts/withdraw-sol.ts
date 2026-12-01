#!/usr/bin/env node
// Withdraw native SOL collateral from the default Phoenix trader account back to the owner wallet.
// Usage: node scripts/withdraw-sol.ts --keypair <path> [--lamports N] [--send]
// Without --lamports only uncredited excess lamports are withdrawn.
import { parseArgs } from "node:util";

import { address, type Instruction } from "@solana/kit";
import {
  buildWithdrawNativeSolIx,
  createPhoenixClient,
  fetchGlobalConfiguration,
  getActiveTraderBufferAddresses,
  getGlobalTraderIndexAddresses,
  type Authority,
} from "@ellipsis-labs/rise";

import { defaultTraderAccount } from "../src/phoenix.ts";
import { connectRpc, loadKeypair, signAndSend, simulate } from "../src/transaction.ts";

const { values } = parseArgs({
  options: {
    keypair: { type: "string" },
    rpc: { type: "string", default: "https://api.mainnet-beta.solana.com" },
    send: { type: "boolean", default: false },
    lamports: { type: "string" },
  },
});
if (!values.keypair) throw new Error("--keypair required");

const signer = await loadKeypair(values.keypair);
const rpc = connectRpc(values.rpc);
const client = createPhoenixClient({ apiUrl: "https://perp-api.phoenix.trade", rpcUrl: values.rpc, ws: false } as never);
const pda = (client as unknown as { pda: { getGlobalConfigurationAddress(): Promise<string>; getProgramAddress(): string } }).pda;
const accounts = (client.rpc as unknown as { accounts: { fetchAccount(a: string): Promise<unknown> } }).accounts;
const lookup = {
  fetchAccount: accounts.fetchAccount.bind(accounts),
  addresses: { phoenixProgramAddress: pda.getProgramAddress(), globalConfigurationAddress: await pda.getGlobalConfigurationAddress() },
};
const gc = await (fetchGlobalConfiguration as (c: unknown) => Promise<{ perpAssetMapKey: string; withdrawQueueKey: string }>)({ client: lookup });
const trader = await defaultTraderAccount(signer.address);
const ix = buildWithdrawNativeSolIx({
  trader: signer.address as Authority,
  traderAccount: trader as never,
  perpAssetMap: gc.perpAssetMapKey as never,
  destination: address(signer.address),
  withdrawQueue: gc.withdrawQueueKey as never,
  action: (values.lamports ? { kind: "withExcess", lamports: BigInt(values.lamports) } : { kind: "allExcess" }) as never,
  globalTraderIndex: await getGlobalTraderIndexAddresses(lookup as never),
  activeTraderBuffer: await getActiveTraderBufferAddresses(lookup as never),
} as never) as unknown as Instruction;
const sim = await simulate(rpc, signer.address, [ix]);
console.log("withdraw sim err", JSON.stringify(sim.err ?? null), (sim.logs ?? []).filter((l) => /log:|error|failed/i.test(l)).slice(-4).join(" | "));
if (values.send && !sim.err) console.log("withdraw sig", await signAndSend(rpc, signer, [ix]));
client.dispose();
