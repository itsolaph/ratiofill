//! Proof export for the web page. Runs the five pitch scenarios in LiteSVM
//! against the real mainnet Phoenix Eternal BPF and writes what each run
//! actually did (instructions, results, compute units, logs, positions read
//! back from the trader account, fills decoded from Phoenix return data) as
//! JSON. Every value in the file comes from the run or from the artifacts it
//! loaded; nothing is typed in by hand.
//!
//! Skipped unless `RATIOFILL_EXPORT` names the output file:
//!
//! ```sh
//! RATIOFILL_EXPORT=web/public/proof/scenarios.json \
//!   cargo test --manifest-path programs/ratiofill/Cargo.toml --test export_proof -- --nocapture
//! ```
//!
//! A relative path is resolved against the repository root.

#[allow(dead_code)]
mod common;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use common::{
    CLIENT_ORDER_ID, Harness, Leg, PairFill, TxFailure, TxOutcome, long_sol, neutral_hedge,
    setup, short_btc,
};
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use phoenix_rise::ix::diagnostics::decode_program_error;
use phoenix_rise::ix::return_data::decode_matching_engine_cpi_response;
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::mainnet_bpf_program_cache_dir;
use ratiofill::{ExecutePairFillParams, LegParams, RatioFillError};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError;
use solana_transaction_error::TransactionError;

const EXPORT_ENV: &str = "RATIOFILL_EXPORT";
const ETERNAL_BPF_FILE: &str = "phoenix_eternal-mainnet.so";
const FINGERPRINT_FILE: &str = "mainnet-bpf-programs.fingerprint";
const MARKETS: [&str; 2] = ["SOL", "BTC"];

const ALL_ERRORS: [RatioFillError; 11] = [
    RatioFillError::InvalidParams,
    RatioFillError::SameMarket,
    RatioFillError::InvalidPhoenixAccount,
    RatioFillError::SlotExpired,
    RatioFillError::MissingReturnData,
    RatioFillError::LegUnderfilled,
    RatioFillError::PositionMismatch,
    RatioFillError::RatioOutOfTolerance,
    RatioFillError::SlippageExceeded,
    RatioFillError::MathOverflow,
    RatioFillError::TooManyAccounts,
];

#[test]
fn export_proof_scenarios() {
    let Some(target) = std::env::var_os(EXPORT_ENV) else {
        eprintln!("skipping: set {EXPORT_ENV}=<path> to write the proof scenarios");
        return;
    };
    let target = repo_root().join(PathBuf::from(target));

    let scenarios = vec![
        atomic_fill(),
        leg_b_unfillable(),
        naive_two_tx(),
        ratio_out_of_tolerance(),
        slippage_over_budget(),
    ];
    // Market metadata and provenance come from a fresh harness so they
    // describe exactly the fixture and binaries the scenarios ran on.
    let h = setup().expect("Phoenix artifacts are required for the proof export");
    let document = json!({
        "provenance": provenance(&h),
        "markets": markets(&h),
        "scenarios": scenarios,
    });

    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).expect("create proof directory");
    }
    let mut text = serde_json::to_string_pretty(&document).expect("serialize proof");
    text.push('\n');
    std::fs::write(&target, text).expect("write proof file");
    eprintln!("wrote {}", target.display());
}

// ---------------------------------------------------------------- scenarios

fn atomic_fill() -> Value {
    let mut h = setup().expect("harness");
    let fill = neutral_hedge();
    let before = positions(&h);
    let tx = send_pair_fill(&mut h, "execute_pair_fill", &fill);
    assert_eq!(tx["success"], json!(true), "atomic fill must succeed");
    scenario(
        "atomic_fill",
        "Atomic pair fill",
        "Long SOL and short BTC at a 1:1 notional target, both legs inside one execute_pair_fill instruction.",
        before,
        vec![tx],
        positions(&h),
    )
}

fn leg_b_unfillable() -> Value {
    let mut h = setup().expect("harness");
    let mut fill = neutral_hedge();
    // Best BTC bid is 99,500: a sell floor of 100,500 cannot match anything.
    fill.leg_b.limit_usd = 100_500.0;
    let before = positions(&h);
    let tx = send_pair_fill(&mut h, "execute_pair_fill", &fill);
    assert_eq!(tx["success"], json!(false), "leg B must fail");
    scenario(
        "leg_b_unfillable",
        "Leg B unfillable",
        "Same pair, but leg B's sell floor sits above the best BTC bid. Leg A fills inside the instruction, leg B cannot, and the whole transaction reverts.",
        before,
        vec![tx],
        positions(&h),
    )
}

fn naive_two_tx() -> Value {
    let mut h = setup().expect("harness");
    let mut leg_b = short_btc();
    leg_b.limit_usd = 100_500.0;
    let before = positions(&h);
    let tx_a = send_direct(&mut h, "leg A alone (Phoenix place_market_order)", &long_sol());
    let tx_b = send_direct(&mut h, "leg B alone (Phoenix place_market_order)", &leg_b);
    assert_eq!(tx_a["success"], json!(true), "leg A alone succeeds");
    assert_eq!(tx_b["success"], json!(false), "leg B alone fails");
    scenario(
        "naive_two_tx",
        "Naive two-transaction path",
        "The same unfillable pair sent as two separate Phoenix market orders. Leg A lands, leg B fails, and nothing undoes leg A.",
        before,
        vec![tx_a, tx_b],
        positions(&h),
    )
}

fn ratio_out_of_tolerance() -> Value {
    let mut h = setup().expect("harness");
    let mut fill = neutral_hedge();
    fill.target_ratio_bps = 15_000;
    fill.max_combined_slippage_bps = 10_000;
    let before = positions(&h);
    let tx = send_pair_fill(&mut h, "execute_pair_fill", &fill);
    assert_eq!(tx["error"]["name"], json!("RatioOutOfTolerance"));
    scenario(
        "ratio_out_of_tolerance",
        "Ratio out of tolerance",
        "Both legs fill, but the executed notional ratio lands outside the target band, so the program reverts both.",
        before,
        vec![tx],
        positions(&h),
    )
}

fn slippage_over_budget() -> Value {
    let mut h = setup().expect("harness");
    let mut fill = neutral_hedge();
    // Reference prices at mid: paying the spread plus fees costs ~45 bps.
    fill.leg_a.ref_usd = 150.0;
    fill.leg_b.ref_usd = 100_000.0;
    fill.max_combined_slippage_bps = 20;
    fill.ratio_tolerance_bps = 10_000;
    let before = positions(&h);
    let tx = send_pair_fill(&mut h, "execute_pair_fill", &fill);
    assert_eq!(tx["error"]["name"], json!("SlippageExceeded"));
    scenario(
        "slippage_over_budget",
        "Slippage over budget",
        "Both legs fill, but crossing the spread plus taker fees costs more than the slippage budget measured from the mids, so the program reverts both.",
        before,
        vec![tx],
        positions(&h),
    )
}

fn scenario(
    id: &str,
    name: &str,
    summary: &str,
    before: Value,
    transactions: Vec<Value>,
    after: Value,
) -> Value {
    json!({
        "id": id,
        "name": name,
        "summary": summary,
        "positionsBefore": before,
        "positionsAfter": after,
        "transactions": transactions,
    })
}

// ------------------------------------------------------------ transactions

fn send_pair_fill(h: &mut Harness, label: &str, fill: &PairFill) -> Value {
    let params = h.params(fill);
    let ix = h.pair_fill_ix(fill.leg_a.symbol, fill.leg_b.symbol, &params);
    let instruction = json!({
        "program": "ratiofill",
        "programId": ix.program_id.to_string(),
        "name": "execute_pair_fill",
        "accounts": ix.accounts.len(),
        "dataHex": hex(&ix.data),
        "params": pair_params_json(fill, &params),
    });
    let legs = [(fill.leg_a.symbol, fill.leg_a.side), (fill.leg_b.symbol, fill.leg_b.side)];
    send(h, label, ix, instruction, &legs)
}

fn send_direct(h: &mut Harness, label: &str, leg: &Leg) -> Value {
    let ix = h.direct_market_order_ix(leg);
    let instruction = json!({
        "program": "phoenix",
        "programId": ix.program_id.to_string(),
        "name": "place_market_order",
        "accounts": ix.accounts.len(),
        "dataHex": hex(&ix.data),
        "params": {
            "market": leg.symbol,
            "side": side_name(leg.side),
            "numBaseLots": leg.base_lots,
            "limitPriceInTicks": h.ticks(leg.symbol, leg.limit_usd),
            "minBaseLotsToFill": leg.base_lots,
            "clientOrderId": CLIENT_ORDER_ID.to_string(),
        },
    });
    send(h, label, ix, instruction, &[(leg.symbol, leg.side)])
}

fn send(
    h: &mut Harness,
    label: &str,
    ix: Instruction,
    instruction: Value,
    legs: &[(&str, Side)],
) -> Value {
    let program_id = ix.program_id.to_string();
    let result = h.send(ix);
    let (success, error, logs, compute_units) = match &result {
        Ok(TxOutcome { logs, compute_units }) => (true, Value::Null, logs, *compute_units),
        Err(failure) => (false, error_json(failure), &failure.logs, failure.compute_units),
    };
    json!({
        "label": label,
        "instruction": instruction,
        "success": success,
        "error": error,
        "computeUnits": {
            "transaction": compute_units,
            "instruction": instruction_compute_units(logs, &program_id),
        },
        "phoenixFills": phoenix_fills(logs, legs, success),
        "fillLog": logs.iter().find_map(|line| line.strip_prefix("Program log: ratiofill: filled ")).map(parse_fill_log),
        "ratiofillMessages": ratiofill_messages(logs),
        "logs": trim_logs(logs),
        "positionsAfter": positions(h),
    })
}

fn pair_params_json(fill: &PairFill, params: &ExecutePairFillParams) -> Value {
    let leg = |symbol: &str, leg: &LegParams| {
        json!({
            "market": symbol,
            "side": side_name(leg.side),
            "numBaseLots": leg.num_base_lots,
            "limitPriceInTicks": leg.limit_price_in_ticks,
            "minBaseLotsToFill": leg.min_base_lots_to_fill,
        })
    };
    json!({
        "legA": leg(fill.leg_a.symbol, &params.leg_a),
        "legB": leg(fill.leg_b.symbol, &params.leg_b),
        "refPriceATicks": params.ref_price_a_ticks,
        "refPriceBTicks": params.ref_price_b_ticks,
        "targetRatioBps": params.target_ratio_bps,
        "ratioToleranceBps": params.ratio_tolerance_bps,
        "maxCombinedSlippageBps": params.max_combined_slippage_bps,
        "clientOrderId": params.client_order_id.to_string(),
        "lastValidSlot": params.last_valid_slot,
        "globalTraderIndexCount": params.global_trader_index_count,
        "activeTraderBufferCount": params.active_trader_buffer_count,
    })
}

fn error_json(failure: &TxFailure) -> Value {
    let (index, error) = match &failure.err {
        TransactionError::InstructionError(index, error) => (Some(*index), error.clone()),
        other => {
            return json!({ "source": "runtime", "name": format!("{other:?}") });
        }
    };
    match error {
        InstructionError::Custom(code) => {
            if let Some(ours) = ALL_ERRORS.iter().find(|e| **e as u32 == code) {
                json!({
                    "instructionIndex": index,
                    "source": "ratiofill",
                    "code": code,
                    "name": format!("{ours:?}"),
                })
            } else {
                let info = decode_program_error(&PHOENIX_PROGRAM_ID, code)
                    .expect("custom error is neither ratiofill's nor Phoenix's");
                json!({
                    "instructionIndex": index,
                    "source": "phoenix",
                    "code": code,
                    "codeHex": format!("{code:#x}"),
                    "name": info.name,
                    "message": info.message,
                })
            }
        }
        other => json!({
            "instructionIndex": index,
            "source": "runtime",
            "name": format!("{other:?}"),
        }),
    }
}

/// `Program <id> consumed N of M compute units` for the top-level program.
fn instruction_compute_units(logs: &[String], program_id: &str) -> Option<u64> {
    let prefix = format!("Program {program_id} consumed ");
    let mut depth = 0usize;
    for line in logs {
        if let Some(d) = invoke_depth(line) {
            depth = d;
        } else if depth == 1
            && let Some(rest) = line.strip_prefix(&prefix)
        {
            return rest.split_whitespace().next().and_then(|n| n.parse().ok());
        }
        if is_exit(line) {
            depth = depth.saturating_sub(1);
        }
    }
    None
}

/// Phoenix matching-engine results, decoded from the `Program return:` line
/// each market order leaves in the log, matched to legs in execution order.
/// `persisted` is false when the transaction reverted and the fill was
/// rolled back with it.
fn phoenix_fills(logs: &[String], legs: &[(&str, Side)], persisted: bool) -> Vec<Value> {
    let prefix = format!("Program return: {} ", *PHOENIX_PROGRAM_ID);
    logs.iter()
        .filter_map(|line| line.strip_prefix(&prefix))
        .zip(legs.iter().zip(["A", "B"]))
        .map(|(encoded, ((symbol, side), leg))| {
            let bytes = BASE64.decode(encoded.trim()).expect("base64 return data");
            let response = decode_matching_engine_cpi_response(&bytes).expect("Phoenix response");
            // A bid pays quote in and receives base out, an ask the reverse;
            // quote amounts include the taker fee.
            let (base_lots, quote_lots) = match side {
                Side::Bid => (response.num_base_lots_out, response.num_quote_lots_in),
                Side::Ask => (response.num_base_lots_in, response.num_quote_lots_out),
            };
            json!({
                "leg": leg,
                "market": symbol,
                "side": side_name(*side),
                "baseLots": base_lots,
                "quoteLots": quote_lots,
                "persisted": persisted,
            })
        })
        .collect()
}

/// `a=1000@150552 b=150@99465 ratio_bps=9910 slip_bps=3`
fn parse_fill_log(rest: &str) -> Value {
    let mut out = serde_json::Map::new();
    for field in rest.split_whitespace() {
        let Some((key, value)) = field.split_once('=') else { continue };
        let entry = match value.split_once('@') {
            Some((lots, ticks)) => json!({
                "baseLots": lots.parse::<u64>().expect("lots"),
                "avgPriceTicks": ticks.parse::<u64>().expect("ticks"),
            }),
            None => json!(value.parse::<i64>().expect("integer field")),
        };
        out.insert(key.to_string(), entry);
    }
    Value::Object(out)
}

/// Keep the lines that tell the story: our program and the Phoenix market
/// orders it invokes, Phoenix's own messages, and every exit status. Drop
/// the compute-budget preamble, Phoenix's self-CPI event-log frames,
/// return-data blobs and bookkeeping chatter.
fn trim_logs(logs: &[String]) -> Vec<String> {
    // Program ids of the active invocation frames; a frame is hidden when
    // it, or any frame below it, re-invokes its own caller.
    let mut frames: Vec<(String, bool)> = Vec::new();
    let mut out = Vec::new();
    for line in logs {
        if invoke_depth(line).is_some() {
            let program = line.split_whitespace().nth(1).unwrap_or_default().to_string();
            let hidden = frames
                .last()
                .is_some_and(|(parent, parent_hidden)| *parent_hidden || *parent == program);
            frames.push((program, hidden));
        }
        let hidden = frames.last().is_some_and(|(_, hidden)| *hidden);
        let keep = !hidden
            && !line.starts_with("Program ComputeBudget")
            && !line.starts_with("Program return: ")
            && !line.starts_with("Program data: ")
            && !is_noise(line);
        if keep {
            out.push(line.clone());
        }
        if is_exit(line) {
            frames.pop();
        }
    }
    out
}

/// Messages our program logged (`ratiofill: ...`).
fn ratiofill_messages(logs: &[String]) -> Vec<String> {
    logs.iter()
        .filter_map(|line| line.strip_prefix("Program log: "))
        .filter(|message| message.starts_with("ratiofill: "))
        .map(str::to_string)
        .collect()
}

fn is_noise(line: &str) -> bool {
    let Some(message) = line.strip_prefix("Program log: ") else { return false };
    message.starts_with("Attempting to add position")
        || message.starts_with("Successfully added position")
        // A bare base58 account key.
        || (!message.contains(' ') && (32..=44).contains(&message.len()))
}

fn invoke_depth(line: &str) -> Option<usize> {
    let start = line.find(" invoke [")?;
    line[start + " invoke [".len()..].strip_suffix(']')?.parse().ok()
}

fn is_exit(line: &str) -> bool {
    line.starts_with("Program ") && (line.ends_with(" success") || line.contains(" failed: "))
}

// ------------------------------------------------------- state and metadata

fn positions(h: &Harness) -> Value {
    let mut map = serde_json::Map::new();
    for symbol in MARKETS {
        map.insert(symbol.to_string(), json!(h.position(symbol)));
    }
    Value::Object(map)
}

fn markets(h: &Harness) -> Value {
    let quote_decimals = h.context.fixture_mint("fakeUsdc").decimals;
    let mut map = serde_json::Map::new();
    for symbol in MARKETS {
        let market = h.market(symbol);
        // Ticks -> USD per base unit, checked against the fixture's own
        // USD -> ticks conversion so the page cannot drift from the run.
        let usd_per_tick = market.tick_size_in_quote_lots_per_base_lot as f64
            * 10f64.powi(market.base_lot_decimals as i32 - quote_decimals as i32);
        let probe = h.ticks(symbol, 1_000.0);
        assert!(
            (probe as f64 * usd_per_tick - 1_000.0).abs() < usd_per_tick,
            "tick conversion for {symbol} disagrees with the fixture"
        );
        map.insert(
            symbol.to_string(),
            json!({
                "assetId": h.asset_id(symbol),
                "baseLotDecimals": market.base_lot_decimals,
                "tickSizeInQuoteLotsPerBaseLot": market.tick_size_in_quote_lots_per_base_lot,
                "quoteDecimals": quote_decimals,
                "takerFeeMicro": market.default_taker_fee_micro,
                "bids": market.liquidity.bids.iter().map(|l| json!([l.price_usd, l.base_quantity])).collect::<Vec<_>>(),
                "asks": market.liquidity.asks.iter().map(|l| json!([l.price_usd, l.base_quantity])).collect::<Vec<_>>(),
            }),
        );
    }
    Value::Object(map)
}

fn provenance(h: &Harness) -> Value {
    let cache = mainnet_bpf_program_cache_dir();
    let eternal = std::fs::read(cache.join(ETERNAL_BPF_FILE)).expect("read Phoenix Eternal BPF");
    let fingerprint = std::fs::read_to_string(cache.join(FINGERPRINT_FILE)).unwrap_or_default();
    let fingerprint_field = |key: &str| {
        fingerprint
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{key}=")))
            .map(str::to_string)
    };
    let eternal_line = fingerprint
        .lines()
        .find(|line| line.contains(&format!("file={ETERNAL_BPF_FILE}")))
        .unwrap_or_default();
    assert!(
        eternal_line.contains(&format!("id={}", *PHOENIX_PROGRAM_ID)),
        "cached Eternal BPF is not the pinned Phoenix program"
    );
    let ratiofill_so = std::fs::read(repo_root().join("target/deploy/ratiofill.so"))
        .expect("read ratiofill.so");
    let (rise_version, rise_rev) = rise_revision();
    let generated = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock after epoch")
        .as_secs();
    json!({
        "phoenixProgramId": PHOENIX_PROGRAM_ID.to_string(),
        "phoenixBpfSha256": sha256_hex(&eternal),
        "phoenixBpfBytes": eternal.len(),
        "phoenixBpfSource": fingerprint_field("rpc_url"),
        "phoenixBpfFetchedAt": fingerprint_field("fetched_at_unix_secs")
            .and_then(|secs| secs.parse::<u64>().ok())
            .map(iso_utc),
        "ratiofillProgramId": h.program_id.to_string(),
        "ratiofillSoSha256": sha256_hex(&ratiofill_so),
        "riseCrate": format!("phoenix-rise-litesvm-test {rise_version}"),
        "riseRev": rise_rev,
        "fixture": "Rise SDK localnet fixture (default-localnet.json)",
        "runAt": iso_utc(generated),
    })
}

/// Version and git revision of the rise-public crates the harness was
/// built against, from the published crate's `.cargo_vcs_info.json`.
fn rise_revision() -> (String, String) {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    let output = Command::new(env!("CARGO"))
        .args(["metadata", "--format-version", "1", "--offline", "--manifest-path"])
        .arg(&manifest)
        .output()
        .expect("run cargo metadata");
    assert!(output.status.success(), "cargo metadata failed");
    let metadata: Value = serde_json::from_slice(&output.stdout).expect("metadata json");
    let package = metadata["packages"]
        .as_array()
        .and_then(|packages| {
            packages
                .iter()
                .find(|p| p["name"] == "phoenix-rise-litesvm-test")
        })
        .expect("phoenix-rise-litesvm-test in cargo metadata");
    let crate_dir = Path::new(package["manifest_path"].as_str().expect("manifest path"))
        .parent()
        .expect("crate dir")
        .to_path_buf();
    let vcs: Value = serde_json::from_str(
        &std::fs::read_to_string(crate_dir.join(".cargo_vcs_info.json"))
            .expect("read .cargo_vcs_info.json"),
    )
    .expect("vcs info json");
    (
        package["version"].as_str().expect("version").to_string(),
        vcs["git"]["sha1"].as_str().expect("git sha1").to_string(),
    )
}

// ----------------------------------------------------------------- helpers

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
        .canonicalize()
        .expect("repository root")
}

fn side_name(side: Side) -> &'static str {
    match side {
        Side::Bid => "bid",
        Side::Ask => "ask",
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Seconds since the epoch as `YYYY-MM-DDTHH:MM:SSZ`.
fn iso_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3_600,
        rem % 3_600 / 60,
        rem % 60
    )
}
