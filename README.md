# RatioFill

Open a hedged pair on Phoenix perps in one atomic Solana instruction, for example long SOL-PERP against short BTC-PERP at your exact notional ratio and slippage budget. If either leg misses, **both legs revert**, so there is no legging risk.

**Mainnet program:** [`ExuzgAz5qBNB2i4vUKNiCMA3Am7QmreMcqnqnfWT9B5q`](https://explorer.solana.com/address/ExuzgAz5qBNB2i4vUKNiCMA3Am7QmreMcqnqnfWT9B5q) (deploy tx [`36TV6aDg…JzhE2G`](https://explorer.solana.com/tx/36TV6aDgNofZeipJe79H5XDNwU2RfJXZ9jdf4oTf8L4N5gnePoBdPRKxGWgyNHkFyLutCe4s4J1iTbk9ufJzhE2G)). The on-chain bytes match `target/deploy/ratiofill.so` built from this repository (sha256 `6e6fd364…daad34`).

**First live pair fills (mainnet, 10 SOL lots vs 1 BTC lot):**
- Open: long SOL / short BTC, [`2c8vHeBw…TfeDvePq`](https://explorer.solana.com/tx/2c8vHeBwtGdz98CUMuA9hK7XfBLQZp2Yo2JV85Ve97cmvuoD7YarSc2yE1TgBJUcGgLXnDREiChbYemrTfeDvePq): `ratiofill: filled a=10@7353 b=1@60529 ratio_bps=8231 slip_bps=5`, 381,402 CU.
- Close: short SOL / long BTC, [`26AFXmXJ…7dS7CbhVE`](https://explorer.solana.com/tx/26AFXmXJ3BosTCBhCAYawehJGxkpykoJnSN5APYVFpH8zAieVjnjBAPh3NMjrNAGVioX55UgeUSVpRE7dS7CbhVE): `ratiofill: filled a=10@7346 b=1@60570 ratio_bps=8244 slip_bps=3`.

A live pair fill uses about 381k CU, so the client asks for 800k (the earlier 400k ceiling was too tight on mainnet). `client/scripts/onboard.ts` registers a Phoenix trader and deposits native SOL collateral; `client/scripts/withdraw-sol.ts` takes it back out.

## The problem: legging risk

A pair or hedge trade is two orders. Sent as two transactions, the first leg can fill while the second fails: the book moved, liquidity was pulled, the transaction expired or simply dropped. The trader is left holding a naked directional position they never wanted, usually at the worst moment.

`naive_two_tx_leaves_naked_leg` reproduces this against the real Phoenix program. Leg A (long 10 SOL) lands, leg B (short BTC) fails, and the trader ends up long SOL with no hedge.

## How it works

`execute_pair_fill` is a single instruction in a small Pinocchio program. It places both legs as Phoenix immediate-or-cancel market orders through CPI and checks the result before returning:

```mermaid
sequenceDiagram
    participant T as Trader (signer)
    participant R as RatioFill program
    participant P as Phoenix Eternal
    T->>R: execute_pair_fill(legs, ref prices, ratio, budgets, last_valid_slot)
    R->>R: validate accounts, signer, distinct markets, slot
    R->>R: snapshot trader positions in market A and B
    R->>P: CPI place_market_order(leg A, IOC, min fill = size)
    P-->>R: return data (base / quote lots filled)
    R->>P: CPI place_market_order(leg B, IOC, min fill = size)
    P-->>R: return data (base / quote lots filled)
    R->>R: reload positions and check invariants
    alt every invariant holds
        R-->>T: success + "ratiofill: filled a=..@.. b=..@.. ratio_bps=.. slip_bps=.."
    else any check fails (including a Phoenix error on either leg)
        R-->>T: error, whole transaction reverts, including leg A's fill
    end
```

Invariants checked on-chain. All math is checked integer arithmetic with u128/i128 intermediates; there are no floats.

| # | Check | Error |
|---|-------|-------|
| a | Each leg filled between its minimum and its size (fill-or-kill by default), and the trader's position moved by exactly that fill in the right direction | `LegUnderfilled` 6005, `PositionMismatch` 6006 |
| b | `|notional_B / notional_A × 10⁴ − target_ratio_bps| ≤ ratio_tolerance_bps`, checked by cross-multiplication | `RatioOutOfTolerance` 6007 |
| c | Combined adverse cost of both fills against the reference prices ≤ `max_combined_slippage_bps` of the combined reference notional (signed, so price improvement never fails) | `SlippageExceeded` 6008 |
| d | Current slot ≤ `last_valid_slot` (also forwarded to Phoenix) | `SlotExpired` 6003 |

Notionals are the cash amounts Phoenix reports in its matching-engine return data, so taker fees are included ("all-in"). With a 3.5 bps taker fee a perfectly sized hedge shows a ratio a few bps from target; set the tolerance accordingly. The client's quote shows the expected value before you send.

Other errors: `InvalidParams` 6000, `SameMarket` 6001, `InvalidPhoenixAccount` 6002, `MissingReturnData` 6004, `MathOverflow` 6009, `TooManyAccounts` 6010. Phoenix's own errors, such as `OrderIocMinimumNotMet` (0x6002) when a leg cannot fill, propagate unchanged.

### Accounts

| # | Account | |
|---|---------|---|
| 0 | Phoenix Eternal program | must be `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` |
| 1 | Phoenix log authority | |
| 2 | Phoenix global configuration | writable |
| 3 | Trader authority | signer |
| 4 | Trader account | writable, Phoenix-owned |
| 5 | Perp asset map | writable |
| 6, 7 | Orderbook A, spline collection A | writable |
| 8, 9 | Orderbook B, spline collection B | writable, distinct from A |
| 10.. | Global trader index accounts, then active trader buffer accounts | writable; counts in params |

Instruction data is `sha256("global:execute_pair_fill")[..8]` followed by borsh `ExecutePairFillParams` (see `programs/ratiofill/src/params.rs`). `fixtures/execute_pair_fill.golden.json` pins the encoding, and both the Rust and TypeScript tests check it.

## Security model

- **Non-custodial.** The program never holds funds. It has no PDA vault, no state accounts and no authority of its own. It forwards the trader's signature to Phoenix, which enforces that the signer owns the trader account.
- **The trader signs every trade.** Without the trader's signature the instruction is rejected before any CPI.
- **Only the real Phoenix.** The Phoenix program id is pinned; an impostor program account is rejected. Orderbook and trader accounts must be Phoenix-owned and carry the right discriminator.
- **Atomic by construction.** Every check runs in the same instruction as both CPIs, so any failure, ours or Phoenix's, rolls back both fills.
- **No upgrade surface beyond the program itself.** The program has no admin keys and no configurable state.

## Test results

LiteSVM integration tests run against the **real mainnet Phoenix Eternal, Ember and Hawkeye BPFs**, fetched read-only into LiteSVM, on the Rise localnet fixture (BTC, ETH and SOL markets with seeded books). Every test reads trader positions back from chain state. Every revert test also asserts the exact error and that the trader account is byte-for-byte unchanged.

| Test | Scenario | Result |
|------|----------|--------|
| `atomic_fill_opens_both_legs` | long 10 SOL + short 0.015 BTC, 1:1 notional | ✅ SOL +1000 lots, BTC −150 lots, log line emitted |
| `leg_b_unfillable_reverts_leg_a` | leg B limit above the best bid | ✅ Phoenix 0x6002 after leg A filled, positions unchanged |
| `leg_b_larger_than_book_reverts_leg_a` | leg B 1 BTC; book plus spline liquidity fills only 0.18 BTC | ✅ Phoenix 0x6002, positions unchanged |
| `ratio_out_of_tolerance_reverts` | target 1.5, executed 0.991 | ✅ 6007, positions unchanged |
| `slippage_over_budget_reverts` | 45 bps all-in vs a 20 bps budget | ✅ 6008, positions unchanged |
| `expired_slot_reverts` | `last_valid_slot` in the past | ✅ 6003, no CPI issued |
| `missing_signer_rejected` | trader not a signer | ✅ `MissingRequiredSignature` |
| `same_market_rejected` | SOL against SOL | ✅ 6001 |
| `wrong_phoenix_program_rejected` | impostor Phoenix program account | ✅ `IncorrectProgramId` |
| `naive_two_tx_leaves_naked_leg` | the problem: two separate transactions | ✅ naked long 10 SOL, no hedge |

Happy-path cost: **118,834 compute units** for the whole instruction (two Phoenix market orders at about 41k and 45k), far below the 1.4M limit.

Also included: 5 Rust unit tests for the invariant math, 2 encoding tests, and 21 TypeScript unit tests (math, encoding golden vector, account layout, quoting). On the same fixture book, the TypeScript estimate reproduces the program's on-chain fill exactly: 1,505,526,750 / 1,491,977,625 quote lots, ratio 9910 bps, 45 bps slippage vs mids.

## Running the tests

Requirements: Rust with `cargo-build-sbf` (Solana 3.x platform tools), Node ≥ 24.

```sh
# program
cargo build-sbf --manifest-path programs/ratiofill/Cargo.toml
PHOENIX_MAINNET_BPF_PROGRAMS=1 RISE_SDK_LOCALNET_REQUIRE_PROGRAMS=1 \
  cargo test --manifest-path programs/ratiofill/Cargo.toml

# client
npm --prefix client install
npm --prefix client test
npm --prefix client run typecheck
```

Phoenix is deployed on mainnet only, so the test harness defaults to fetching the mainnet protocol BPFs. The fetch reads programdata accounts from a public RPC (override with `PHOENIX_MAINNET_RPC_URL`) and caches them under `target/deploy/.cache` for 24 hours. Missing artifacts fail the suite rather than skipping it.

## Proof export

`programs/ratiofill/tests/export_proof.rs` runs five scenarios in LiteSVM against the mainnet Phoenix Eternal BPF and writes what each run did to `web/public/proof/scenarios.json`. The web page's "What happens in each case" results table renders that file. The scenarios are atomic fill, leg B unfillable, the naive two-transaction path, ratio out of tolerance, and slippage over budget.

Each scenario records:
- the instructions sent (params and data hex);
- success or the error name and code;
- compute units and trimmed program logs;
- trader positions read back from the Phoenix trader account before and after;
- fills decoded from Phoenix return data, including fills a revert rolled back.

Provenance: the Phoenix program id, the sha256 of the BPF that was loaded, the rise-public git revision and the run time. Regenerate after building the program:

```sh
cargo build-sbf --manifest-path programs/ratiofill/Cargo.toml
RATIOFILL_EXPORT=web/public/proof/scenarios.json \
  cargo test --manifest-path programs/ratiofill/Cargo.toml --test export_proof
```

Without `RATIOFILL_EXPORT` the test is a no-op, so the normal suite stays read-only. Two exports differ only in `runAt` (and in `phoenixBpfFetchedAt` when the 24-hour BPF cache has been refreshed in between).

## Web app

`web/` is the landing page and live pair order form: Vite and vanilla TypeScript, with no UI framework. It imports sizing, quoting and instruction encoding straight from `client/src` and uses the client's single install of `@solana/kit` and the Rise SDK, so install the client first:

```sh
npm --prefix client install
npm --prefix web install
npm --prefix web run dev          # or: run build, run preview
npm --prefix web test             # model vs. the LiteSVM run, summary sentence, button states, results, wallet order
npm --prefix web run typecheck
```

- **Markets and books** come from the public Phoenix API: `/v1/view/exchange/markets`, `/v1/view/exchange/keys` and `/v1/view/orderbook/<SYMBOL>`. Books refresh every 4 s and pause while the tab is hidden.
- **Deployment check**: the page reads the RatioFill program account through `VITE_RPC_URL`. The default is `https://solana-rpc.publicnode.com`, because `api.mainnet-beta.solana.com` answers browser origins with 403.
- **When the program is missing** (for example on another cluster), the order button reads "Not live on mainnet yet" and points to the test results. Nothing is ever sent: the most the page does is `simulateTransaction` when the program is deployed and a wallet is connected.
- **Wallets** are discovered through Wallet Standard, with Solflare listed first, then Phantom and Backpack. The page only calls `standard:connect` to read the signer's address.
- **The GitHub link** is set in `web/src/config.ts` (`GITHUB_URL`).

Screenshots for review: `node web/scripts/shoot-page.mjs <url> ./shots --root web` (full-page slices plus an overflow report) and `node web/scripts/shoot-viewport.mjs` (scrolled viewport, for the sticky bar and focus states).

## Client and CLI

`client/` is a small TypeScript library and CLI built on [`@ellipsis-labs/rise`](https://www.npmjs.com/package/@ellipsis-labs/rise) and `@solana/kit`. It reads Phoenix exchange metadata (markets, global trader index and active trader buffer accounts) and live L2 books from `https://perp-api.phoenix.trade`. It then:
- uses book mids as reference prices;
- sizes leg B from the target ratio;
- sets each leg's limit price from the slippage budget;
- walks the book to predict the executed ratio and all-in slippage.

```sh
node client/src/cli.ts quote --a SOL:long:10 --b BTC:short --ratio 1 --max-slippage-bps 30

node client/src/cli.ts fill --a SOL:long:10 --b BTC:short --ratio 1 \
  --authority <TRADER_PUBKEY> --simulate          # simulateTransaction only, unsigned
```

`fill` only builds the transaction unless you ask for more. `--simulate` runs an unsigned `simulateTransaction`. Nothing is signed or sent unless you pass `--send --keypair <path>`, and the CLI refuses to send when its quote predicts a revert. The program id defaults to this repository's build; pass `--program` for another deployment.

## Credits

Built on the [Phoenix Rise SDK](https://github.com/Ellipsis-Labs/rise-public) (MIT): the `phoenix-rise` CPI helpers and account views, the `phoenix-rise-litesvm-test` localnet fixture, and the `@ellipsis-labs/rise` TypeScript SDK. Phoenix documentation: <https://docs.phoenix.trade>.

Web type: Archivo, Public Sans and IBM Plex Mono (SIL Open Font License, via Fontsource; licences in `web/public/fonts`). Photography generated for this project.

## License

MIT, see [LICENSE](LICENSE).
