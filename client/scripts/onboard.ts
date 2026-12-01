#!/usr/bin/env node
// Register a Phoenix trader account (no-referral builder flow) and deposit native SOL collateral.
// Usage: node scripts/onboard.ts --keypair <path> [--deposit-sol 0.4] [--send]
import { parseArgs } from "node:util";

import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { buildNativeSolDepositFlow, createPhoenixClient, decodeTrader, type Authority } from "@ellipsis-labs/rise";

import { defaultTraderAccount } from "../src/phoenix.ts";
import { connectRpc, loadKeypair, signAndSend, simulate } from "../src/transaction.ts";

const { values } = parseArgs({
  options: {
    keypair: { type: "string" },
    rpc: { type: "string", default: "https://api.mainnet-beta.solana.com" },
    "deposit-sol": { type: "string" },
    send: { type: "boolean", default: false },
  },
});
if (!values.keypair) throw new Error("--keypair required");

type AnyIx = {
  programId?: string;
  programAddress?: string;
  keys?: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  accounts?: { address: string; role: AccountRole }[];
  data: Uint8Array | number[];
};
const toKit = (ix: AnyIx): Instruction => ({
  programAddress: address(String(ix.programAddress ?? ix.programId)),
  accounts: ix.accounts
    ? ix.accounts.map((a) => ({ address: address(String(a.address)), role: a.role }))
    : (ix.keys ?? []).map((k) => ({
        address: address(String(k.pubkey)),
        role: k.isSigner
          ? k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER
          : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY,
      })),
  data: Uint8Array.from(ix.data),
});

const signer = await loadKeypair(values.keypair);
const authority = signer.address as Authority;
const rpc = connectRpc(values.rpc);
const client = createPhoenixClient({
  apiUrl: "https://perp-api.phoenix.trade",
  rpcUrl: values.rpc,
  exchangeMetadata: { stream: false },
  ws: false,
} as Parameters<typeof createPhoenixClient>[0]);
await client.exchange.ready();
const trader = await defaultTraderAccount(signer.address);
console.log("authority", authority, "trader", trader);

const info = await rpc.getAccountInfo(trader, { encoding: "base64" }).send();
if (!info.value) {
  console.log("trader account missing: registering");
  const built = await client.api.exchange().buildRegisterIxs({ traderAuthority: authority, txFeePayer: authority, maxPositions: 128 });
  const bh = await rpc.getLatestBlockhash({ commitment: "finalized" }).send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (tx) => setTransactionMessageFeePayer(signer.address, tx),
    (tx) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: bh.value.blockhash as Blockhash, lastValidBlockHeight: bh.value.lastValidBlockHeight }, tx),
    (tx) => appendTransactionMessageInstructions(built.instructions.map((i) => toKit(i as AnyIx)), tx),
  );
  const signed = await partiallySignTransaction([signer.keyPair], compileTransaction(msg));
  if (!values.send) { console.log("dry run: register built,", built.instructions.length, "ixs"); }
  else {
    const res = await client.api.exchange().sendRegisterIxs({
      transaction: getBase64EncodedWireTransaction(signed), traderAuthority: authority, txFeePayer: authority,
      maxPositions: 128, traderPdaIndex: 0, traderSubaccountIndex: 0,
    });
    console.log("register sig", res.signature);
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if ((await rpc.getAccountInfo(trader, { encoding: "base64" }).send()).value) break;
    }
  }
} else {
  const t = decodeTrader(Buffer.from(info.value.data[0], "base64"));
  console.log("trader exists; native SOL collateral lamports", String(t.nativeSolCollateral), "quote lots", String(t.state.quoteLotCollateral));
}

if (values["deposit-sol"]) {
  const lamports = BigInt(Math.round(Number(values["deposit-sol"]) * 1e9));
  const pda = (client as unknown as { pda: { getGlobalConfigurationAddress(): Promise<string>; getProgramAddress(): string } }).pda;
  const accounts = (client.rpc as unknown as { accounts: { fetchAccount(a: string): Promise<unknown> } }).accounts;
  const helper = {
    fetchAccount: accounts.fetchAccount.bind(accounts),
    addresses: { phoenixProgramAddress: pda.getProgramAddress(), globalConfigurationAddress: await pda.getGlobalConfigurationAddress() },
  };
  const flow = await buildNativeSolDepositFlow({ authority, traderPdaIndex: 0, subaccountIndex: 0, lamports }, helper as never);
  const ixs = flow.instructions.map((i) => toKit(i as unknown as AnyIx));
  const sim = await simulate(rpc, signer.address, ixs);
  console.log("deposit sim err", JSON.stringify(sim.err ?? null), "logs", (sim.logs ?? []).slice(-3).join(" | "));
  if (values.send && !sim.err) console.log("deposit sig", await signAndSend(rpc, signer, ixs));
}
client.dispose();
