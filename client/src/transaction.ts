import { readFile } from "node:fs/promises";

import {
  createKeyPairSignerFromBytes,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  setTransactionMessageFeePayerSigner,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";

import { unsignedMessage, type Rpc } from "./rpc.ts";

// Browser-safe read-only helpers live in rpc.ts; re-exported for the CLI.
export { connectRpc, currentSlot, simulate, type Rpc, type SimulationResult } from "./rpc.ts";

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
