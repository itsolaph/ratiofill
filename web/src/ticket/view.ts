// Wires the pair ticket: markets and books from Phoenix, the model, the
// deployment check, wallets and the instruction the client builds. Polled
// values only ever change text nodes, so inputs keep focus and value.

import { PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_PROGRAM_ADDRESS } from "@ellipsis-labs/rise";
import { address } from "@solana/kit";

import { encodeExecutePairFill } from "@client/encoding.ts";
import {
  DEFAULT_VALID_SLOTS,
  PAIR_FILL_COMPUTE_UNIT_LIMIT,
  buildExecutePairFillInstruction,
  setComputeUnitLimitInstruction,
  type PhoenixExchangeAccounts,
} from "@client/instruction.ts";
import { defaultTraderAccount } from "@client/phoenix.ts";
import { toInstructionParams } from "@client/plan.ts";
import { connectRpc, currentSlot, simulate, type Rpc } from "@client/rpc.ts";
import type { Side } from "@client/math.ts";

import { POLL_MS, RETRY_MS, RPC_URL } from "../config.ts";
import { checkDeployment, type DeployState } from "../deploy.ts";
import { h, setText } from "../dom.ts";
import { bps, bpsAsRatio, feeSentence, integer, usd } from "../format.ts";
import { fetchBook, fetchExchangeKeys, fetchMarkets, type ExchangeKeys, type LiveBook, type LiveMarket } from "../phoenix-api.ts";
import { createStamp, landStamp } from "../stamp.ts";
import { connectWallet, watchWallets, type WalletChoice } from "../wallets.ts";
import { ticketView, type LegView, type TicketField, type TicketState, type TicketView } from "./model.ts";

const API_DOWN = "Phoenix API didn't answer. Retrying in 5 s.";
const NOT_DEPLOYED =
  "Program not deployed on mainnet yet. The run below is from the real Phoenix program in a local validator.";
const RPC_DOWN = "Couldn't reach the Solana RPC to check whether RatioFill is deployed. Retrying in 5 s.";

const randomClientOrderId = (): bigint => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`);
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export const mountTicket = (form: HTMLFormElement): void => {
  const $ = <T extends Element = HTMLElement>(selector: string) => form.querySelector<T>(selector);
  const root = form.closest("section") ?? document.body;
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const radio = (name: string) => (form.elements.namedItem(name) as RadioNodeList).value as Side;

  const rpc: Rpc = connectRpc(RPC_URL);
  const clientOrderId = randomClientOrderId();
  let markets = new Map<string, LiveMarket>();
  let keys: ExchangeKeys | undefined;
  const books: { a?: LiveBook; b?: LiveBook } = {};
  let bookGeneration = 0;
  let pollTimer: number | undefined;
  let deploy: DeployState = "checking";
  let wallets: WalletChoice[] = [];
  let signer: { name: string; address: string; traderAccount: string } | undefined;
  let view: TicketView = { kind: "waiting" };
  let busy = false;

  const state = (): TicketState => ({
    symbolA: select("symbolA").value,
    sideA: radio("sideA"),
    sizeA: input("sizeA").value,
    symbolB: select("symbolB").value,
    sideB: radio("sideB"),
    ratio: input("ratio").value,
    toleranceBps: input("toleranceBps").value,
    slippageBps: input("slippageBps").value,
  });

  // ------------------------------------------------------------- alerts

  const alertBox = $("[data-alert]")!;
  const showAlert = (text?: string) => {
    alertBox.hidden = !text;
    setText(alertBox, text ?? "", false);
  };

  // ------------------------------------------------------------ markets

  const fillSelect = (el: HTMLSelectElement, preferred: string, avoid?: string) => {
    const options = [...markets.values()].map(({ info, name }) =>
      h("option", { value: info.symbol }, name === info.symbol ? info.symbol : `${info.symbol}, ${name}`)
    );
    el.replaceChildren(...options);
    const fallback = [...markets.keys()].find((symbol) => symbol !== avoid) ?? "";
    el.value = markets.has(preferred) && preferred !== avoid ? preferred : fallback;
    el.disabled = false;
  };

  const loadMarkets = async (): Promise<void> => {
    try {
      const [list, exchange] = await Promise.all([fetchMarkets(), fetchExchangeKeys()]);
      markets = new Map(list.map((m) => [m.info.symbol, m]));
      keys = exchange;
      fillSelect(select("symbolA"), "SOL");
      fillSelect(select("symbolB"), "BTC", select("symbolA").value);
      showAlert();
      updateFees();
      void poll();
    } catch {
      showAlert(API_DOWN);
      window.setTimeout(loadMarkets, RETRY_MS);
    }
  };

  // -------------------------------------------------------------- books

  const schedule = (ms: number) => {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(poll, ms);
  };

  const poll = async (): Promise<void> => {
    window.clearTimeout(pollTimer);
    if (document.hidden || markets.size === 0) return;
    const generation = ++bookGeneration;
    const { symbolA, symbolB } = state();
    try {
      const [a, b] = await Promise.all([fetchBook(symbolA), fetchBook(symbolB)]);
      if (generation !== bookGeneration) return;
      books.a = a;
      books.b = b;
      showAlert();
      render();
      schedule(POLL_MS);
    } catch {
      if (generation !== bookGeneration) return;
      showAlert(API_DOWN);
      schedule(RETRY_MS);
    }
  };

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) window.clearTimeout(pollTimer);
    else void poll();
  });

  // ------------------------------------------------------------- render

  const legOut = (leg: "A" | "B", data?: LegView) => {
    const scope = $(`[data-quote="${leg}"]`)!;
    const cell = (key: string) => scope.querySelector(`[data-q="${key}"]`);
    if (!data) return;
    setText(cell("bid"), data.bestBidUsd !== undefined ? usd(data.bestBidUsd) : "None");
    setText(cell("mid"), usd(data.midUsd));
    setText(cell("ask"), data.bestAskUsd !== undefined ? usd(data.bestAskUsd) : "None");
    setText(
      cell("avg"),
      data.estAvgUsd === undefined ? "No fill" : data.fillsCompletely ? usd(data.estAvgUsd) : `Partial, ${usd(data.estAvgUsd)}`
    );
  };

  /** Top of book straight from the poll, for when there is no quote. */
  const bookOut = (leg: "A" | "B", book?: LiveBook) => {
    if (!book) return;
    const scope = $(`[data-quote="${leg}"]`)!;
    const cell = (key: string) => scope.querySelector(`[data-q="${key}"]`);
    const bid = book.bids[0]?.[0];
    const ask = book.asks[0]?.[0];
    setText(cell("bid"), bid !== undefined ? usd(bid) : "None");
    setText(cell("ask"), ask !== undefined ? usd(ask) : "None");
    setText(cell("mid"), bid !== undefined && ask !== undefined ? usd((bid + ask) / 2) : "None");
    setText(cell("avg"), "?");
  };

  const markInvalid =(field?: TicketField, message?: string) => {
    for (const name of ["sizeA", "ratio", "toleranceBps", "slippageBps"] as const) {
      input(name).toggleAttribute("aria-invalid", name === field);
    }
    select("symbolB").toggleAttribute("aria-invalid", field === "symbolB");
    setText($('[data-note="A"]'), field && field !== "symbolB" ? message ?? "" : "", false);
    setText($('[data-note="B"]'), field === "symbolB" ? message ?? "" : "", false);
  };

  const renderProblems = (problems: string[]) => {
    const list = $("[data-problems]")!;
    const text = problems.join("\n");
    if (list.dataset.text === text) return;
    list.dataset.text = text;
    list.replaceChildren(...problems.map((problem) => h("li", {}, problem)));
  };

  const render = () => {
    const s = state();
    view = ticketView(s, {
      a: books.a && markets.get(s.symbolA) ? { market: markets.get(s.symbolA)!.info, book: books.a } : undefined,
      b: books.b && markets.get(s.symbolB) ? { market: markets.get(s.symbolB)!.info, book: books.b } : undefined,
    });
    setText($('[data-unit="A"]'), s.symbolA, false);
    setText($('[data-unit="B"]'), s.symbolB, false);
    setText($("[data-carbon]"), `Ratio ${s.ratio.trim() || "?"}, within ${s.toleranceBps.trim() || "?"} bps, slippage up to ${s.slippageBps.trim() || "?"} bps`, false);
    if (books.a) setText($("[data-slot]"), `Phoenix slot ${integer(books.a.slot)}`);

    if (view.kind === "quote") {
      markInvalid();
      legOut("A", view.legA);
      legOut("B", view.legB);
      setText($("[data-size-b]"), view.legB.units);
      setText($('[data-out="ratio"]'), view.expectedRatioBps !== undefined ? bpsAsRatio(view.expectedRatioBps) : "Needs a full fill");
      setText($('[data-out="slip"]'), view.expectedSlippageBps !== undefined ? bps(view.expectedSlippageBps) : "Needs a full fill");
      renderProblems(view.problems);
    } else if (view.kind === "invalid") {
      markInvalid(view.field, view.message);
      bookOut("A", books.a);
      bookOut("B", books.b);
      setText($("[data-size-b]"), "?");
      setText($('[data-out="ratio"]'), "?");
      setText($('[data-out="slip"]'), "?");
      renderProblems([]);
    }
    renderPreview();
  };

  // ------------------------------------------------- instruction preview

  const exchangeAccounts = (): PhoenixExchangeAccounts | undefined =>
    keys && {
      programAddress: PHOENIX_PROGRAM_ADDRESS,
      logAuthority: PHOENIX_LOG_AUTHORITY_ADDRESS,
      globalConfig: address(keys.globalConfig),
      perpAssetMap: address(keys.perpAssetMap),
      globalTraderIndex: keys.globalTraderIndex.map((key) => address(key)),
      activeTraderBuffer: keys.activeTraderBuffer.map((key) => address(key)),
    };

  const buildInstruction = (lastValidSlot: bigint) => {
    if (view.kind !== "quote" || !keys) return undefined;
    const params = toInstructionParams(view.quote, view.request, {
      clientOrderId,
      lastValidSlot,
      globalTraderIndexCount: keys.globalTraderIndex.length,
      activeTraderBufferCount: keys.activeTraderBuffer.length,
    });
    const exchange = exchangeAccounts()!;
    const instruction = signer
      ? buildExecutePairFillInstruction(
          {
            exchange,
            trader: address(signer.address),
            traderAccount: address(signer.traderAccount),
            marketA: view.quote.legA.market,
            marketB: view.quote.legB.market,
          },
          params
        )
      : undefined;
    return { params, data: encodeExecutePairFill(params), instruction };
  };

  const renderPreview = () => {
    const details = $<HTMLDetailsElement>("[data-ix]")!;
    if (view.kind !== "quote" || !books.a || !keys) {
      details.hidden = true;
      return;
    }
    const built = buildInstruction(BigInt(books.a.slot) + DEFAULT_VALID_SLOTS);
    if (!built) return;
    details.hidden = false;
    const accounts = built.instruction ? `, ${built.instruction.accounts?.length ?? 0} accounts` : "";
    setText(
      $("[data-ix-summary]"),
      `execute_pair_fill as built by the client: ${built.data.length} bytes${accounts}, valid through slot ${integer(built.params.lastValidSlot)}`,
      false
    );
    setText($("[data-ix-hex]"), hex(built.data), false);
  };

  // --------------------------------------------------- action and stamp

  const stampSlot = $("[data-stamp-slot]")!;
  const clearStamp = () => stampSlot.replaceChildren();

  const sticky = root.querySelector<HTMLElement>("[data-sticky]")!;
  const stickyText = sticky.querySelector<HTMLElement>("[data-sticky-text]")!;
  const stickyProof = sticky.querySelector<HTMLElement>("[data-sticky-proof]")!;
  const stickySign = sticky.querySelector<HTMLButtonElement>("[data-sticky-sign]")!;

  // The action nodes persist across renders so keyboard focus stays on the
  // sign button while a simulation runs; busy is aria-disabled, not
  // disabled, because disabling a focused button drops focus to <body>.
  const action = $("[data-action]")!;
  const actionState = h("p", { class: "action-state", role: "status" });
  const signButton = h("button", { class: "button button-ink button-sign button-primary", type: "button", "data-sign": "" }, "Sign both legs");
  signButton.addEventListener("click", () => void signBothLegs());
  const proofLink = h("a", { class: "button button-ink", href: "#proof" }, "See the proof");
  let shownDeploy: DeployState | undefined;

  const renderAction = (result?: string) => {
    if (shownDeploy !== deploy) {
      shownDeploy = deploy;
      action.replaceChildren(
        ...(deploy === "deployed" ? [signButton, actionState] : deploy === "checking" ? [actionState] : [actionState, proofLink])
      );
    }
    setText(signButton, busy ? "Simulating" : "Sign both legs", false);
    signButton.toggleAttribute("aria-disabled", busy);
    setText(
      actionState,
      deploy === "deployed"
        ? result ?? "Runs simulateTransaction with your wallet as signer. Nothing is sent."
        : deploy === "not-deployed"
          ? NOT_DEPLOYED
          : deploy === "rpc-error"
            ? RPC_DOWN
            : "Checking whether RatioFill is deployed on mainnet.",
      false
    );
    stickySign.hidden = deploy !== "deployed";
    stickyProof.hidden = deploy === "deployed";
    stickySign.toggleAttribute("aria-disabled", busy);
    setText(
      stickyText,
      deploy === "deployed"
        ? "Both legs, one signature"
        : deploy === "not-deployed"
          ? "Not deployed on mainnet yet"
          : deploy === "rpc-error"
            ? "RPC unreachable, retrying"
            : "Checking deployment",
      false
    );
  };

  const runDeploymentCheck = async () => {
    deploy = await checkDeployment(rpc);
    renderAction();
    if (deploy === "rpc-error") window.setTimeout(runDeploymentCheck, RETRY_MS);
  };

  const signBothLegs = async () => {
    if (deploy !== "deployed" || busy) return;
    if (!signer) {
      renderAction("Connect a wallet under Signer first. The page only reads its address.");
      $<HTMLElement>("[data-wallets] button, [data-wallets] a")?.focus();
      return;
    }
    if (view.kind !== "quote") {
      renderAction("Fix the ticket first: see the note above.");
      return;
    }
    busy = true;
    renderAction();
    try {
      const built = buildInstruction((await currentSlot(rpc)) + DEFAULT_VALID_SLOTS);
      if (!built?.instruction) throw new Error("the ticket changed while building");
      const result = await simulate(rpc, address(signer.address), [
        setComputeUnitLimitInstruction(PAIR_FILL_COMPUTE_UNIT_LIMIT),
        built.instruction,
      ]);
      const units = result.unitsConsumed !== undefined ? `${integer(result.unitsConsumed)} CU` : "unknown CU";
      const filled = result.err === null;
      const detail = filled
        ? `Simulation filled both legs, ${units}. Nothing was sent.`
        : `Simulation reverted both legs: ${JSON.stringify(result.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}. Nothing was sent.`;
      const stamp = createStamp(filled ? "Filled" : "Void", detail);
      stampSlot.replaceChildren(stamp);
      landStamp(stamp);
      busy = false;
      renderAction(detail);
    } catch (error) {
      busy = false;
      renderAction(`The simulation didn't run: ${error instanceof Error ? error.message : String(error)}. Try again.`);
    }
  };
  stickySign.addEventListener("click", () => void signBothLegs());

  // ------------------------------------------------------------ wallets

  const renderWallets = () => {
    const list = $("[data-wallets]")!;
    list.replaceChildren(
      ...wallets.map((choice) => {
        if (!choice.wallet) {
          return h("li", {}, h("a", { class: "wallet", href: choice.installUrl!, target: "_blank", rel: "noopener" }, `Get ${choice.name}`));
        }
        if (signer?.name === choice.name) {
          return h("li", {}, h("span", { class: "wallet is-connected typed" }, `${choice.name}, ${signer.address.slice(0, 4)}…${signer.address.slice(-4)}`));
        }
        const button = h("button", { class: "wallet", type: "button" }, `Connect ${choice.name}`);
        button.addEventListener("click", async () => {
          try {
            const walletAddress = await connectWallet(choice.wallet!);
            const traderAccount = await defaultTraderAccount(address(walletAddress));
            signer = { name: choice.name, address: walletAddress, traderAccount };
            renderWallets();
            render();
          } catch (error) {
            showAlert(`${choice.name} didn't connect: ${error instanceof Error ? error.message : String(error)}`);
          }
        });
        return h("li", {}, button);
      })
    );
  };

  watchWallets((choices) => {
    wallets = choices;
    renderWallets();
  });

  // ---------------------------------------------------------------- fees

  const updateFees = () => {
    const fees = document.querySelector<HTMLElement>("[data-fees]");
    if (!fees || markets.size === 0) return;
    fees.textContent = feeSentence([...markets.values()].map((m) => m.info.takerFeeMicro));
  };

  // ------------------------------------------------------------- events

  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("input", (event) => {
    const target = event.target as HTMLElement;
    clearStamp();
    if (target instanceof HTMLSelectElement) {
      books.a = target.name === "symbolA" ? undefined : books.a;
      books.b = target.name === "symbolB" ? undefined : books.b;
      for (const cell of form.querySelectorAll(`[data-quote="${target.name === "symbolA" ? "A" : "B"}"] dd`)) {
        cell.textContent = "";
        cell.classList.add("is-loading");
      }
      void poll();
      return;
    }
    render();
  });

  renderAction();
  void loadMarkets();
  void runDeploymentCheck();
};
