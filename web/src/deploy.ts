// Is the RatioFill program live on the configured cluster? Three answers
// plus "still asking"; an RPC failure is never reported as "not deployed".

import { RATIOFILL_PROGRAM_ADDRESS } from "@client/instruction.ts";
import { isProgramDeployed, type Rpc } from "@client/rpc.ts";

export type DeployState = "checking" | "deployed" | "not-deployed" | "rpc-error";

export const checkDeployment = async (rpc: Rpc): Promise<Exclude<DeployState, "checking">> => {
  try {
    return (await isProgramDeployed(rpc, RATIOFILL_PROGRAM_ADDRESS)) ? "deployed" : "not-deployed";
  } catch {
    return "rpc-error";
  }
};
