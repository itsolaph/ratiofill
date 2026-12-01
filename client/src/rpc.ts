// Read-only RPC helpers with no Node dependencies, so the CLI and the web
// ticket share them: slot, deployment check and unsigned simulation.

import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
} from "@solana/kit";

export type Rpc = ReturnType<typeof createSolanaRpc>;

export const connectRpc = (url: string): Rpc => createSolanaRpc(url);

export const currentSlot = async (rpc: Rpc): Promise<bigint> =>
  rpc.getSlot({ commitment: "confirmed" }).send();

/** True when `programAddress` holds an executable account on this cluster. */
export const isProgramDeployed = async (rpc: Rpc, programAddress: Address): Promise<boolean> => {
  const { value } = await rpc
    .getAccountInfo(programAddress, { encoding: "base64", commitment: "confirmed" })
    .send();
  return value !== null && value.executable;
};

export const unsignedMessage = async (rpc: Rpc, feePayer: Address, instructions: Instruction[]) => {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  return pipe(
    createTransactionMessage({ version: 0 }),
    (message) => setTransactionMessageFeePayer(feePayer, message),
    (message) => setTransactionMessageLifetimeUsingBlockhash(blockhash, message),
    (message) => appendTransactionMessageInstructions(instructions, message)
  );
};

export interface SimulationResult {
  err: unknown;
  logs: readonly string[];
  unitsConsumed: bigint | undefined;
}

/**
 * simulateTransaction with signature verification off: nothing is signed
 * and nothing can land on chain.
 */
export const simulate = async (
  rpc: Rpc,
  feePayer: Address,
  instructions: Instruction[]
): Promise<SimulationResult> => {
  const transaction = compileTransaction(await unsignedMessage(rpc, feePayer, instructions));
  const { value } = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: true,
      commitment: "confirmed",
    })
    .send();
  return { err: value.err, logs: value.logs ?? [], unitsConsumed: value.unitsConsumed };
};
