// Wallet Standard discovery. Only `standard:connect` is ever used: the page
// reads the trader's address to build the instruction and never asks a
// wallet to sign.

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";

/** Shown in this order whether or not they are installed. */
export const PREFERRED_WALLETS = [
  { name: "Solflare", installUrl: "https://solflare.com/download" },
  { name: "Phantom", installUrl: "https://phantom.com/download" },
  { name: "Backpack", installUrl: "https://backpack.app/downloads" },
] as const;

const SOLANA_MAINNET = "solana:mainnet";
const CONNECT = "standard:connect";

export interface WalletChoice {
  name: string;
  wallet?: Wallet;
  installUrl?: string;
}

const preferredIndex = (name: string): number => {
  const index = PREFERRED_WALLETS.findIndex((p) => name.toLowerCase().startsWith(p.name.toLowerCase()));
  return index === -1 ? PREFERRED_WALLETS.length : index;
};

export const isUsable = (wallet: Wallet): boolean =>
  CONNECT in wallet.features && wallet.chains.some((chain) => chain === SOLANA_MAINNET);

/**
 * Solflare first, then Phantom and Backpack, then any other detected Solana
 * wallet by name. Preferred wallets that are not detected become install
 * links in the same slot.
 */
export const walletChoices = (detected: readonly Wallet[]): WalletChoice[] => {
  const usable = detected.filter(isUsable);
  const choices: WalletChoice[] = PREFERRED_WALLETS.map((preferred) => {
    const wallet = usable.find((w) => preferredIndex(w.name) === PREFERRED_WALLETS.indexOf(preferred));
    return wallet ? { name: wallet.name, wallet } : { name: preferred.name, installUrl: preferred.installUrl };
  });
  const others = usable
    .filter((w) => preferredIndex(w.name) === PREFERRED_WALLETS.length)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((wallet) => ({ name: wallet.name, wallet }));
  return [...choices, ...others];
};

/** Current wallets plus a callback whenever one registers or leaves. */
export const watchWallets = (onChange: (choices: WalletChoice[]) => void): (() => void) => {
  const registry = getWallets();
  const emit = () => onChange(walletChoices(registry.get()));
  const offRegister = registry.on("register", emit);
  const offUnregister = registry.on("unregister", emit);
  emit();
  return () => {
    offRegister();
    offUnregister();
  };
};

interface ConnectFeature {
  [CONNECT]: { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly WalletAccount[] }> };
}

/** Ask the wallet for its account; returns the first Solana address. */
export const connectWallet = async (wallet: Wallet): Promise<string> => {
  const feature = (wallet.features as unknown as ConnectFeature)[CONNECT];
  const { accounts } = await feature.connect();
  const account = accounts.find((a) => a.chains.some((chain) => chain.startsWith("solana:"))) ?? accounts[0];
  if (!account) throw new Error(`${wallet.name} returned no account`);
  return account.address;
};
