// Wires the pair order form: markets and books from Phoenix, the model, the
// summary sentence, the one primary button, the wallet dialog and the
// instruction the client builds. Polled values only ever change text nodes,
// so inputs keep focus and value.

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

import { icon, outcomeBadge } from "../badge.ts";
import { POLL_MS, RETRY_MS, RPC_URL } from "../config.ts";
import { checkDeployment, type DeployState } from "../deploy.ts";
import { h, setText } from "../dom.ts";
import { feeSentence, integer, percent, ratioBand, ratioText, usd, usdShort } from "../format.ts";
import { fetchBook, fetchExchangeKeys, fetchMarkets, type ExchangeKeys, type LiveBook, type LiveMarket } from "../phoenix-api.ts";
import { connectWallet, watchWallets, type WalletChoice } from "../wallets.ts";
import { primaryAction } from "./action.ts";
import { formView, oppositeSide, percentToBps, type TicketField, type TicketForm, type TicketView } from "./model.ts";
import { legBReason, orderSummary } from "./summary.ts";

const API_DOWN = "Phoenix API didn't answer. Retrying in 5 s.";

const randomClientOrderId = (): bigint => {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`);
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const sideWords = (side: Side) => (side === "bid" ? "Buy (long)" : "Sell (short)");

interface TimedBook {
  book: LiveBook;
  at: number;
}

export const mountTicket = (form: HTMLFormElement, dialog: HTMLDialogElement): void => {
  const $ = <T extends Element = HTMLElement>(selector: string) => form.querySelector<T>(selector);
  const section = form.closest("section") ?? document.body;
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const radio = (name: string) => (form.elements.namedItem(name) as RadioNodeList).value;

  const rpc: Rpc = connectRpc(RPC_URL);
  const clientOrderId = randomClientOrderId();
  let markets = new Map<string, LiveMarket>();
  let keys: ExchangeKeys | undefined;
  const books: { a?: TimedBook; b?: TimedBook } = {};
  let bookGeneration = 0;
  let pollTimer: number | undefined;
  let deploy: DeployState = "checking";
  let wallets: WalletChoice[] = [];
  let signer: { name: string; address: string; traderAccount: string } | undefined;
  let view: TicketView = { kind: "waiting" };
  let busy = false;

  const limitPct = (kind: "slippage" | "tolerance") => {
    const preset = radio(`${kind}Preset`);
    return preset === "custom" ? input(`${kind}Custom`).value : preset;
  };

  const state = (): TicketForm => ({
    symbolA: select("symbolA").value,
    sideA: radio("sideA") as Side,
    sizeA: input("sizeA").value,
    symbolB: select("symbolB").value,
    ratio: input("ratio").value,
    tolerancePct: limitPct("tolerance"),
    slippagePct: limitPct("slippage"),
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
      const at = Date.now();
      books.a = { book: a, at };
      books.b = { book: b, at };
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

  // "Live from Phoenix, updated 4 s ago", from the last successful fetch.
  const renderAges = () => {
    for (const [leg, timed] of [["A", books.a], ["B", books.b]] as const) {
      const el = $(`[data-quote="${leg}"] [data-live]`);
      if (!timed) {
        setText(el, "Loading live prices from Phoenix", false);
        continue;
      }
      const seconds = Math.max(0, Math.round((Date.now() - timed.at) / 1000));
      setText(el, `Live from Phoenix, updated ${seconds} s ago`, false);
    }
  };
  window.setInterval(renderAges, 1000);

  // ------------------------------------------------------------- render

  const quoteOut = (leg: "A" | "B", timed?: TimedBook) => {
    if (!timed) return;
    const scope = $(`[data-quote="${leg}"]`)!;
    const cell = (key: string) => scope.querySelector(`[data-q="${key}"]`);
    const bid = timed.book.bids[0]?.[0];
    const ask = timed.book.asks[0]?.[0];
    setText(cell("bid"), bid !== undefined ? usd(bid) : "None");
    setText(cell("ask"), ask !== undefined ? usd(ask) : "None");
    setText(cell("mid"), bid !== undefined && ask !== undefined ? usd((bid + ask) / 2) : "None");
  };

  const FIELD_INPUTS: Record<TicketField, () => Element | null> = {
    sizeA: () => input("sizeA"),
    ratio: () => input("ratio"),
    slippageBps: () => input("slippageCustom"),
    toleranceBps: () => input("toleranceCustom"),
    symbolB: () => select("symbolB"),
  };

  const markInvalid = (field?: TicketField, message?: string) => {
    for (const [name, el] of Object.entries(FIELD_INPUTS)) {
      el()?.toggleAttribute("aria-invalid", name === field);
      setText($(`[data-error="${name}"]`), name === field ? message ?? "" : "", false);
    }
  };

  /** A ✓ or ⚠ mark with its word, redrawn only when the state changes. */
  const setMark = (el: HTMLElement | null, ok?: boolean) => {
    if (!el) return;
    const key = ok === undefined ? "" : ok ? "ok" : "warn";
    if (el.dataset.state === key) return;
    el.dataset.state = key;
    el.replaceChildren(
      ...(ok === undefined
        ? []
        : [icon(ok ? "ok" : "warn"), h("span", { class: "sr-only" }, ok ? "Within your limit: " : "Over your limit: ")])
    );
  };

  const renderProblems = (problems: string[]) => {
    const list = $("[data-problems]")!;
    const text = problems.join("\n");
    if (list.dataset.text === text) return;
    list.dataset.text = text;
    list.replaceChildren(...problems.map((problem) => h("li", {}, icon("warn"), h("span", {}, problem))));
  };

  const renderLimits = (s: TicketForm) => {
    for (const kind of ["slippage", "tolerance"] as const) {
      const fieldset = $(`[data-preset="${kind}"]`)!;
      const custom = radio(`${kind}Preset`) === "custom";
      fieldset.querySelector<HTMLElement>("[data-custom]")!.hidden = !custom;
      const value = percentToBps(kind === "slippage" ? s.slippagePct : s.tolerancePct);
      setText(fieldset.querySelector("[data-bps]"), value !== undefined ? `= ${integer(BigInt(value))} basis points` : "", false);
    }
  };

  const render = () => {
    const s = state();
    const sideB = oppositeSide(s.sideA);
    const a = books.a && markets.get(s.symbolA);
    const b = books.b && markets.get(s.symbolB);
    view = formView(s, {
      a: a && books.a ? { market: a.info, book: books.a.book } : undefined,
      b: b && books.b ? { market: b.info, book: books.b.book } : undefined,
    });

    // Leg B's side follows leg A's.
    const pill = $("[data-side-b]")!;
    setText(pill, sideWords(sideB), false);
    pill.classList.toggle("side-bid", sideB === "bid");
    pill.classList.toggle("side-ask", sideB === "ask");
    setText($('[data-unit="A"]'), s.symbolA, false);
    setText($('[data-unit="B"]'), s.symbolB, false);
    renderLimits(s);
    quoteOut("A", books.a);
    quoteOut("B", books.b);
    renderAges();

    const summary = orderSummary(view);
    setText($("[data-sentence]"), summary.sentence, false);
    setText(section.querySelector("[data-bar-text]"), summary.short, false);

    if (view.kind === "quote") {
      markInvalid();
      const { legA, legB } = view;
      setText($("[data-size-b]"), legB.units);
      setText($("[data-why-b]"), legBReason(view), false);
      setText(
        $('[data-out="value"]'),
        legA.estNotionalUsd !== undefined && legB.estNotionalUsd !== undefined
          ? `${usdShort(legA.estNotionalUsd)} and ${usdShort(legB.estNotionalUsd)}`
          : "Book too thin to fill"
      );
      setText($('[data-out="slip"]'), view.expectedSlippageBps !== undefined ? percent(view.expectedSlippageBps) : "Needs a full fill");
      setText($('[data-out="slip-limit"]'), `limit ${percent(view.request.maxSlippageBps)}`, false);
      setText($('[data-out="ratio"]'), view.expectedRatioBps !== undefined ? ratioText(view.expectedRatioBps) : "Needs a full fill");
      setText(
        $('[data-out="ratio-target"]'),
        `target ${ratioText(view.request.targetRatioBps)}, allowed ${ratioBand(view.request.targetRatioBps, view.request.ratioToleranceBps)}`,
        false
      );
      setMark($('[data-mark="slip"]'), view.slippageWithin);
      setMark($('[data-mark="ratio"]'), view.ratioWithin);
      renderProblems(view.problems);
    } else {
      markInvalid(view.kind === "invalid" ? view.field : undefined, view.kind === "invalid" ? view.message : undefined);
      setText($("[data-size-b]"), view.kind === "invalid" ? "?" : "");
      setText($("[data-why-b]"), "", false);
      for (const key of ["value", "slip", "ratio"]) setText($(`[data-out="${key}"]`), view.kind === "invalid" ? "?" : "");
      setText($('[data-out="slip-limit"]'), "", false);
      setText($('[data-out="ratio-target"]'), "", false);
      setMark($('[data-mark="slip"]'));
      setMark($('[data-mark="ratio"]'));
      renderProblems([]);
    }
    renderPreview();
    renderAction();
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

  setText(
    $("[data-cu-help]"),
    `Compute units (CU) are Solana's measure of the work a transaction does. This order asks for up to ${integer(PAIR_FILL_COMPUTE_UNIT_LIMIT)} CU; one transaction can use at most 1.4 million.`,
    false
  );

  const renderPreview = () => {
    if (view.kind !== "quote" || !books.a || !keys) {
      setText($("[data-ix-summary]"), "The instruction appears here once the order is valid.", false);
      setText($("[data-ix-hex]"), "", false);
      return;
    }
    const built = buildInstruction(BigInt(books.a.book.slot) + DEFAULT_VALID_SLOTS);
    if (!built) return;
    const accounts = built.instruction ? `, ${built.instruction.accounts?.length ?? 0} accounts` : "";
    setText(
      $("[data-ix-summary]"),
      `The execute_pair_fill instruction the client built from the live books: ${built.data.length} bytes${accounts}, valid through Solana slot ${integer(built.params.lastValidSlot)}.`,
      false
    );
    setText($("[data-ix-hex]"), hex(built.data), false);
  };

  // ------------------------------------------------------ primary action

  const primary = $<HTMLButtonElement>("[data-primary]")!;
  const barButton = section.querySelector<HTMLButtonElement>("[data-bar-button]")!;
  const note = $("[data-action-note]")!;
  const resultsLink = $("[data-results-link]")!;
  const connected = $("[data-connected]")!;
  const result = $("[data-result]")!;

  // Buttons persist across renders and use aria-disabled, so focus never
  // drops to <body> when the state changes under the pointer or keyboard.
  const renderAction = () => {
    const action = primaryAction({ walletConnected: Boolean(signer), deploy, view, busy });
    for (const button of [primary, barButton]) {
      setText(button, action.label, false);
      button.toggleAttribute("aria-disabled", action.disabled);
      button.dataset.kind = action.kind;
    }
    setText(note, action.note ?? "", false);
    resultsLink.hidden = !action.resultsLink;
    connected.hidden = !signer;
    if (signer) setText(connected, `Connected: ${signer.name}, ${signer.address.slice(0, 4)}…${signer.address.slice(-4)}`, false);
  };

  const onPrimary = () => {
    const action = primaryAction({ walletConnected: Boolean(signer), deploy, view, busy });
    if (action.disabled) return;
    if (action.kind === "connect") {
      renderWallets();
      dialog.showModal();
      return;
    }
    if (action.kind === "ready") void reviewAndSign();
  };
  primary.addEventListener("click", onPrimary);
  barButton.addEventListener("click", onPrimary);

  const runDeploymentCheck = async () => {
    deploy = await checkDeployment(rpc);
    renderAction();
    if (deploy === "rpc-error") window.setTimeout(runDeploymentCheck, RETRY_MS);
  };

  const reviewAndSign = async () => {
    if (!signer || busy) return;
    busy = true;
    result.replaceChildren();
    renderAction();
    try {
      const built = buildInstruction((await currentSlot(rpc)) + DEFAULT_VALID_SLOTS);
      if (!built?.instruction) throw new Error("the order changed while building");
      const sim = await simulate(rpc, address(signer.address), [
        setComputeUnitLimitInstruction(PAIR_FILL_COMPUTE_UNIT_LIMIT),
        built.instruction,
      ]);
      const units = sim.unitsConsumed !== undefined ? `${integer(sim.unitsConsumed)} CU` : "unknown CU";
      const filled = sim.err === null;
      const error = JSON.stringify(sim.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      result.replaceChildren(
        outcomeBadge(filled ? "filled" : "cancelled", filled ? "Simulation: both filled" : "Simulation: cancelled, nothing changed"),
        h(
          "p",
          { class: "helper" },
          filled ? `Both legs would fill, using ${units}. Nothing was sent.` : `The simulation was cancelled with ${error}. Nothing was sent.`
        )
      );
    } catch (error) {
      result.replaceChildren(
        h("p", { class: "helper" }, `The simulation didn't run: ${error instanceof Error ? error.message : String(error)}. Try again.`)
      );
    } finally {
      busy = false;
      renderAction();
    }
  };

  // ------------------------------------------------------ wallet dialog

  const walletList = dialog.querySelector<HTMLElement>("[data-wallets]")!;
  const walletError = dialog.querySelector<HTMLElement>("[data-wallet-error]")!;

  const renderWallets = () => {
    walletList.replaceChildren(
      ...wallets.map((choice) => {
        const name = h("span", { class: "wallet-name" }, choice.name);
        if (!choice.wallet) {
          return h(
            "li",
            { class: "wallet" },
            name,
            h("span", { class: "wallet-state" }, "Not installed"),
            h("a", { class: "button button-quiet", href: choice.installUrl!, target: "_blank", rel: "noopener" }, `Install ${choice.name}`)
          );
        }
        if (signer?.name === choice.name) {
          return h("li", { class: "wallet" }, name, h("span", { class: "wallet-state" }, "Connected"));
        }
        const button = h("button", { class: "button button-primary", type: "button" }, `Connect ${choice.name}`);
        button.addEventListener("click", async () => {
          try {
            const walletAddress = await connectWallet(choice.wallet!);
            const traderAccount = await defaultTraderAccount(address(walletAddress));
            signer = { name: choice.name, address: walletAddress, traderAccount };
            setText(walletError, "", false);
            dialog.close();
            render();
          } catch (error) {
            setText(walletError, `${choice.name} didn't connect: ${error instanceof Error ? error.message : String(error)}`, false);
          }
        });
        return h("li", { class: "wallet" }, name, h("span", { class: "wallet-state" }, "Detected"), button);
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
    result.replaceChildren();
    if (target instanceof HTMLSelectElement) {
      const leg = target.name === "symbolA" ? "A" : "B";
      if (leg === "A") books.a = undefined;
      else books.b = undefined;
      for (const cell of form.querySelectorAll(`[data-quote="${leg}"] dd`)) {
        cell.textContent = "";
        cell.classList.add("is-loading");
      }
      render();
      void poll();
      return;
    }
    if (target instanceof HTMLInputElement && target.type === "radio" && target.value === "custom" && target.checked) {
      render();
      form.querySelector<HTMLInputElement>(`[name="${target.name.replace("Preset", "Custom")}"]`)?.focus();
      return;
    }
    render();
  });

  render();
  void loadMarkets();
  void runDeploymentCheck();
};
