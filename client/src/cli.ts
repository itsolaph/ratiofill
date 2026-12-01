#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

import { address, type Address } from "@solana/kit";

import {
  PAIR_FILL_COMPUTE_UNIT_LIMIT as COMPUTE_UNIT_LIMIT,
  RATIOFILL_PROGRAM_ADDRESS,
  buildExecutePairFillInstruction,
  setComputeUnitLimitInstruction,
} from "./instruction.ts";
import { ticksToUsd } from "./market.ts";
import { decimalToBps, type Side } from "./math.ts";
import { DEFAULT_PHOENIX_API_URL, connectPhoenix, defaultTraderAccount } from "./phoenix.ts";
import { quotePairFill, toInstructionParams, type LegQuote, type PairFillQuote, type PairFillRequest } from "./plan.ts";
import { connectRpc, currentSlot, loadKeypair, signAndSend, simulate } from "./transaction.ts";

const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";

const USAGE = `Usage:
  ratiofill quote --a <SYMBOL:SIDE:SIZE> --b <SYMBOL:SIDE> [options]
  ratiofill fill  --a <SYMBOL:SIDE:SIZE> --b <SYMBOL:SIDE> --authority <PUBKEY> [options]

Legs:
  --a SOL:long:10          leg A market, side (long|short) and size in base units
  --b BTC:short            leg B market and side; size is derived from --ratio

Options:
  --ratio <x>              target notional_B / notional_A (default 1)
  --ratio-tolerance-bps <n> allowed deviation of the executed ratio (default 50)
  --max-slippage-bps <n>   combined all-in slippage budget vs book mids (default 30)
  --api <url>              Phoenix API (default ${DEFAULT_PHOENIX_API_URL})

fill options:
  --authority <pubkey>     trader wallet that will sign
  --trader-account <addr>  Phoenix trader account (default: cross-margin PDA)
  --rpc <url>              Solana RPC used for slot, blockhash and simulation
                           (default ${DEFAULT_RPC_URL})
  --program <addr>         RatioFill program id (default ${RATIOFILL_PROGRAM_ADDRESS})
  --valid-slots <n>        slots until the order expires (default 150)
  --client-order-id <n>    u128 client order id (default: random)
  --simulate               run simulateTransaction (no signature, nothing sent)
  --send --keypair <path>  sign with the keypair file and submit the transaction
`;

const parseSide = (value: string): Side => {
  switch (value.toLowerCase()) {
    case "long":
    case "buy":
    case "bid":
      return "bid";
    case "short":
    case "sell":
    case "ask":
      return "ask";
    default:
      throw new Error(`unknown side "${value}" (use long or short)`);
  }
};

const parseRequest = (values: Record<string, string | boolean | undefined>): PairFillRequest => {
  const legA = String(values.a ?? "").split(":");
  const legB = String(values.b ?? "").split(":");
  if (legA.length !== 3 || legB.length !== 2) {
    throw new Error("expected --a SYMBOL:SIDE:SIZE and --b SYMBOL:SIDE");
  }
  return {
    legA: { symbol: legA[0].toUpperCase(), side: parseSide(legA[1]), baseUnits: legA[2] },
    legB: { symbol: legB[0].toUpperCase(), side: parseSide(legB[1]) },
    targetRatioBps: decimalToBps(String(values.ratio ?? "1")),
    ratioToleranceBps: BigInt(String(values["ratio-tolerance-bps"] ?? "50")),
    maxSlippageBps: BigInt(String(values["max-slippage-bps"] ?? "30")),
  };
};

const formatLeg = (label: string, leg: LegQuote): string => {
  const usd = (ticks: bigint) => ticksToUsd(leg.market, ticks).toFixed(6).replace(/\.?0+$/, "");
  const direction = leg.side === "bid" ? "long" : "short";
  return [
    `leg ${label}: ${direction} ${leg.market.symbol} ${leg.baseLots} base lots`,
    `  reference (mid) ${usd(leg.refPriceTicks)} USD = ${leg.refPriceTicks} ticks`,
    `  limit           ${usd(leg.limitPriceTicks)} USD = ${leg.limitPriceTicks} ticks`,
    `  expected cash   ${(Number(leg.expectedQuoteLots) / 1e6).toFixed(2)} USD incl. taker fee`,
  ].join("\n");
};

const printQuote = (quote: PairFillQuote, request: PairFillRequest): void => {
  console.log(formatLeg("A", quote.legA));
  console.log(formatLeg("B", quote.legB));
  const show = (value: bigint | undefined) => (value === undefined ? "n/a" : `${value} bps`);
  console.log(
    `expected ratio ${show(quote.expectedRatioBps)} (target ${request.targetRatioBps} +/- ${request.ratioToleranceBps} bps)`
  );
  console.log(
    `expected slippage ${show(quote.expectedSlippageBps)} (budget ${request.maxSlippageBps} bps)`
  );
  for (const problem of quote.problems) console.log(`WARNING: ${problem}`);
};

const randomClientOrderId = (): bigint => BigInt(`0x${randomBytes(16).toString("hex")}`);

const describeSimulationError = (err: unknown, program: Address): string => {
  const text = JSON.stringify(err, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
  if (/ProgramAccountNotFound|InvalidProgramForExecution/.test(text)) {
    return `${text}\nThe RatioFill program is not deployed at ${program} on this cluster, so the simulation cannot execute it.`;
  }
  if (text === '"AccountNotFound"') {
    return `${text}\nThe authority has no SOL on this cluster to pay the transaction fee.`;
  }
  return text;
};

const main = async (argv: string[]): Promise<number> => {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      a: { type: "string" },
      b: { type: "string" },
      ratio: { type: "string" },
      "ratio-tolerance-bps": { type: "string" },
      "max-slippage-bps": { type: "string" },
      api: { type: "string" },
      authority: { type: "string" },
      "trader-account": { type: "string" },
      rpc: { type: "string" },
      program: { type: "string" },
      "valid-slots": { type: "string" },
      "client-order-id": { type: "string" },
      simulate: { type: "boolean" },
      send: { type: "boolean" },
      keypair: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const command = positionals[0];
  if (values.help || (command !== "quote" && command !== "fill")) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }

  const request = parseRequest(values);
  const phoenix = await connectPhoenix(values.api ?? DEFAULT_PHOENIX_API_URL);
  try {
    const marketA = phoenix.market(request.legA.symbol);
    const marketB = phoenix.market(request.legB.symbol);
    const [bookA, bookB] = await Promise.all([phoenix.book(marketA.symbol), phoenix.book(marketB.symbol)]);
    const quote = quotePairFill(request, {
      a: { market: marketA, book: bookA },
      b: { market: marketB, book: bookB },
    });
    printQuote(quote, request);
    if (command === "quote") return 0;

    if (values.send && !values.keypair) throw new Error("--send requires --keypair");
    if (values.send && quote.problems.length > 0) {
      throw new Error("refusing to send: the quote predicts a revert");
    }
    const signer = values.send && values.keypair ? await loadKeypair(values.keypair) : undefined;
    const authorityText = values.authority ?? signer?.address;
    if (!authorityText) throw new Error("fill requires --authority (or --send --keypair)");
    const authority = address(authorityText);
    if (signer && signer.address !== authority) {
      throw new Error("--authority does not match the --keypair signer");
    }
    const traderAccount = values["trader-account"]
      ? address(values["trader-account"])
      : await defaultTraderAccount(authority);
    const programAddress = values.program ? address(values.program) : RATIOFILL_PROGRAM_ADDRESS;

    const rpc = connectRpc(values.rpc ?? DEFAULT_RPC_URL);
    const validSlots = BigInt(values["valid-slots"] ?? "150");
    const params = toInstructionParams(quote, request, {
      clientOrderId: values["client-order-id"] ? BigInt(values["client-order-id"]) : randomClientOrderId(),
      lastValidSlot: (await currentSlot(rpc)) + validSlots,
      globalTraderIndexCount: phoenix.exchange.globalTraderIndex.length,
      activeTraderBufferCount: phoenix.exchange.activeTraderBuffer.length,
    });
    const instructions = [
      setComputeUnitLimitInstruction(COMPUTE_UNIT_LIMIT),
      buildExecutePairFillInstruction(
        { exchange: phoenix.exchange, trader: authority, traderAccount, marketA, marketB },
        params,
        programAddress
      ),
    ];
    console.log(`trader ${authority}, trader account ${traderAccount}`);
    console.log(`last valid slot ${params.lastValidSlot}, client order id ${params.clientOrderId}`);
    console.log(`instruction data ${Buffer.from(instructions[1].data ?? []).toString("hex")}`);

    if (signer) {
      console.log(`sent: ${await signAndSend(rpc, signer, instructions)}`);
      return 0;
    }
    if (values.simulate) {
      const result = await simulate(rpc, authority, instructions);
      for (const line of result.logs) console.log(`  ${line}`);
      console.log(`compute units ${result.unitsConsumed ?? "unknown"}`);
      if (result.err) {
        console.log(`simulation failed: ${describeSimulationError(result.err, programAddress)}`);
        return 2;
      }
      console.log("simulation succeeded");
    }
    return 0;
  } finally {
    phoenix.close();
  }
};

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
);
