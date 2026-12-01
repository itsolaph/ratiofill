// Every external location the page talks to, in one place.

/** TODO(repo): replace with the public repository URL before launch. */
export const GITHUB_URL = "https://github.com/";

/** Read-only mainnet RPC. The default must allow browser origins (CORS). */
export const RPC_URL: string =
  import.meta.env.VITE_RPC_URL || "https://solana-rpc.publicnode.com";

export const PHOENIX_API_URL = "https://perp-api.phoenix.trade";

/** Book refresh interval; paused while the tab is hidden. */
export const POLL_MS = 4_000;
/** Wait before retrying after the Phoenix API fails. */
export const RETRY_MS = 5_000;

export const RISE_SDK_URL = "https://github.com/Ellipsis-Labs/rise-public";
export const PHOENIX_DOCS_URL = "https://docs.phoenix.trade";
