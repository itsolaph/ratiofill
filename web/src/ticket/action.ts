// The one primary button and the line under it. Pure: the precedence the
// page follows is the order of the checks below, and it is unit-tested.
//
//   1. no wallet         -> "Connect wallet"
//   2. not live          -> disabled, with what the page is instead
//   3. order not valid   -> disabled, with the reason
//   4. ready             -> "Review & sign" (simulation only, nothing is sent)

import type { DeployState } from "../deploy.ts";
import type { TicketView } from "./model.ts";

export const NOT_LIVE_LABEL = "Not live on mainnet yet";
export const NOT_LIVE_NOTE =
  "This build runs against the real Phoenix program in a local test validator. See the results below.";

export type ActionKind = "connect" | "checking" | "rpc-error" | "not-deployed" | "invalid" | "busy" | "ready";

export interface PrimaryAction {
  kind: ActionKind;
  label: string;
  disabled: boolean;
  /** One line under the button, or nothing. */
  note?: string;
  /** Show the "See test results" link under the button. */
  resultsLink: boolean;
}

export interface ActionInput {
  walletConnected: boolean;
  deploy: DeployState;
  view: TicketView;
  busy: boolean;
}

export const primaryAction = ({ walletConnected, deploy, view, busy }: ActionInput): PrimaryAction => {
  if (!walletConnected) {
    return {
      kind: "connect",
      label: "Connect wallet",
      disabled: false,
      note:
        deploy === "not-deployed"
          ? "RatioFill isn't live on mainnet yet, so a connected wallet can't sign. The page only reads your address."
          : "The page only reads your address. Nothing is sent.",
      resultsLink: deploy === "not-deployed",
    };
  }
  if (deploy === "checking") {
    return { kind: "checking", label: "Checking mainnet", disabled: true, note: "Looking for RatioFill on Solana mainnet.", resultsLink: false };
  }
  if (deploy === "rpc-error") {
    return {
      kind: "rpc-error",
      label: "Can't reach Solana",
      disabled: true,
      note: "Couldn't reach the Solana RPC to check whether RatioFill is live. Retrying in 5 s.",
      resultsLink: false,
    };
  }
  if (deploy === "not-deployed") {
    return { kind: "not-deployed", label: NOT_LIVE_LABEL, disabled: true, note: NOT_LIVE_NOTE, resultsLink: true };
  }
  if (busy) {
    return { kind: "busy", label: "Simulating", disabled: true, note: "Simulating with your wallet as signer. Nothing is sent.", resultsLink: false };
  }
  if (view.kind === "waiting") {
    return { kind: "invalid", label: "Review & sign", disabled: true, note: "Waiting for live prices from Phoenix.", resultsLink: false };
  }
  if (view.kind === "invalid") {
    return { kind: "invalid", label: "Review & sign", disabled: true, note: view.message, resultsLink: false };
  }
  if (view.problems.length > 0) {
    return { kind: "invalid", label: "Review & sign", disabled: true, note: view.problems[0], resultsLink: false };
  }
  return {
    kind: "ready",
    label: "Review & sign",
    disabled: false,
    note: "Runs a simulation with your wallet as signer. Nothing is sent.",
    resultsLink: false,
  };
};
