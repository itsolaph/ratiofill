import { readFile } from "node:fs/promises";

import {
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";

export type Rpc = ReturnType<typeof createSolanaRpc>;

export const connectRpc = (url: string): Rpc => createSolanaRpc(url);

export const currentSlot = async (rpc: Rpc): Promise<bigint> =>
  rpc.getSlot({ commitment: "confirmed" }).send();

const unsignedMessage = async (rpc: Rpc, feePayer: Address, instructions: Instruction[]) => {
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

/** Load a Solana CLI keypair file (JSON array of 64 bytes). */
export const loadKeypair = async (path: string): Promise<KeyPairSigner> => {
  const bytes = Uint8Array.from(JSON.parse(await readFile(path, "utf8")) as number[]);
  return createKeyPairSignerFromBytes(bytes);
};

/** Sign with `signer` and submit; returns the transaction signature. */
export const signAndSend = async (
  rpc: Rpc,
  signer: KeyPairSigner,
  instructions: Instruction[]
): Promise<string> => {
  const message = setTransactionMessageFeePayerSigner(
    signer,
    await unsignedMessage(rpc, signer.address, instructions)
  );
  const transaction = await signTransactionMessageWithSigners(message);
  await rpc
    .sendTransaction(getBase64EncodedWireTransaction(transaction), {
      encoding: "base64",
      preflightCommitment: "confirmed",
    })
    .send();
  return getSignatureFromTransaction(transaction);
};
