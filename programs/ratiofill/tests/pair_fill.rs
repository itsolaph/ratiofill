//! LiteSVM integration tests for `execute_pair_fill` against the deployed
//! mainnet Phoenix Eternal BPF. Every test asserts on the trader's Phoenix
//! positions read back from chain state, not only on logs.

mod common;

use common::{Harness, Leg, OTHER_PAYER, PROGRAM_IX_INDEX, PairFill, START_SLOT, TxFailure, setup};
use phoenix_rise::ix::types::Side;
use ratiofill::RatioFillError;
use solana_instruction::error::InstructionError;

const SOL_LOTS: u64 = 1_000; // 10 SOL
const BTC_LOTS: u64 = 150; // 0.015 BTC
/// Upper bound we hold the happy path to; the runtime ceiling is 1.4M.
const HAPPY_PATH_CU_BUDGET: u64 = 250_000;
const PHOENIX_MARKET_ORDER_LOG: &str = "Phoenix Eternal: Place Market Order";
/// Phoenix `OrderIocMinimumNotMet`, propagated unchanged through our CPI.
const PHOENIX_IOC_MINIMUM_NOT_MET: u32 = 0x6002;

/// Long 10 SOL, willing to pay up to the second ask level.
fn long_sol() -> Leg {
    Leg {
        symbol: "SOL",
        side: Side::Bid,
        base_lots: SOL_LOTS,
        limit_usd: 151.0,
        ref_usd: 150.5,
    }
}

/// Short 0.015 BTC, willing to sell down to the second bid level.
fn short_btc() -> Leg {
    Leg {
        symbol: "BTC",
        side: Side::Ask,
        base_lots: BTC_LOTS,
        limit_usd: 99_000.0,
        ref_usd: 99_500.0,
    }
}

/// Dollar-neutral hedge: ~$1,505 long SOL against ~$1,492 short BTC.
fn neutral_hedge() -> PairFill {
    PairFill {
        leg_a: long_sol(),
        leg_b: short_btc(),
        target_ratio_bps: 10_000,
        ratio_tolerance_bps: 100,
        max_combined_slippage_bps: 10,
        last_valid_slot: START_SLOT + 100,
    }
}

fn send_pair_fill(h: &mut Harness, fill: &PairFill) -> Result<common::TxOutcome, TxFailure> {
    let params = h.params(fill);
    let ix = h.pair_fill_ix(fill.leg_a.symbol, fill.leg_b.symbol, &params);
    h.send(ix)
}

fn assert_program_error(failure: &TxFailure, expected: RatioFillError) {
    assert_eq!(
        failure.instruction_error(),
        (PROGRAM_IX_INDEX, InstructionError::Custom(expected as u32)),
        "unexpected failure: {:?}",
        failure.err
    );
}

/// The trader account is byte-for-byte what it was before the failed tx.
fn assert_untouched(h: &Harness, before: &[u8]) {
    assert!(
        h.trader_account_bytes() == before,
        "trader account changed after a reverted transaction"
    );
    assert_eq!(h.position("SOL"), 0);
    assert_eq!(h.position("BTC"), 0);
}

#[test]
fn atomic_fill_opens_both_legs() {
    let Some(mut h) = setup() else { return };
    assert_eq!((h.position("SOL"), h.position("BTC")), (0, 0));

    let outcome = send_pair_fill(&mut h, &neutral_hedge()).expect("pair fill should succeed");

    assert_eq!(h.position("SOL"), SOL_LOTS as i64);
    assert_eq!(h.position("BTC"), -(BTC_LOTS as i64));
    let line = outcome
        .logs
        .iter()
        .find(|log| log.contains("ratiofill: filled "))
        .expect("structured fill log line");
    assert!(
        line.contains(&format!("a={SOL_LOTS}@")) && line.contains(&format!("b={BTC_LOTS}@")),
        "{line}"
    );
    assert!(line.contains("ratio_bps=") && line.contains("slip_bps="), "{line}");
    eprintln!("happy path compute units: {}", outcome.compute_units);
    assert!(
        outcome.compute_units < HAPPY_PATH_CU_BUDGET,
        "happy path used {} CU",
        outcome.compute_units
    );
}

#[test]
fn leg_b_unfillable_reverts_leg_a() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let mut fill = neutral_hedge();
    // Best BTC bid is 99,500: a sell floor of 100,500 cannot match anything.
    fill.leg_b.limit_usd = 100_500.0;

    let failure = send_pair_fill(&mut h, &fill).expect_err("leg B must fail");

    assert_eq!(
        failure.instruction_error(),
        (PROGRAM_IX_INDEX, InstructionError::Custom(PHOENIX_IOC_MINIMUM_NOT_MET))
    );
    let market_orders = failure
        .logs
        .iter()
        .filter(|log| log.contains(PHOENIX_MARKET_ORDER_LOG))
        .count();
    assert_eq!(market_orders, 2, "leg A must have executed before leg B failed");
    assert_untouched(&h, &before);
}

#[test]
fn leg_b_larger_than_book_reverts_leg_a() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let mut fill = neutral_hedge();
    // 1 BTC: maker levels and spline liquidity inside the limit cover 0.18 BTC.
    fill.leg_b.base_lots = 10_000;
    fill.ratio_tolerance_bps = 1_000_000;

    let failure = send_pair_fill(&mut h, &fill).expect_err("leg B must fail");

    assert_eq!(
        failure.instruction_error(),
        (PROGRAM_IX_INDEX, InstructionError::Custom(PHOENIX_IOC_MINIMUM_NOT_MET))
    );
    assert_untouched(&h, &before);
}

#[test]
fn ratio_out_of_tolerance_reverts() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let mut fill = neutral_hedge();
    fill.target_ratio_bps = 15_000;
    fill.max_combined_slippage_bps = 10_000;

    let failure = send_pair_fill(&mut h, &fill).expect_err("ratio must fail");

    assert_program_error(&failure, RatioFillError::RatioOutOfTolerance);
    assert!(failure.has_log("ratiofill: ratio 9910 bps outside 15000 +/- 100 bps"));
    assert_untouched(&h, &before);
}

#[test]
fn slippage_over_budget_reverts() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let mut fill = neutral_hedge();
    // Reference prices at mid: paying the spread plus fees costs ~45 bps.
    fill.leg_a.ref_usd = 150.0;
    fill.leg_b.ref_usd = 100_000.0;
    fill.max_combined_slippage_bps = 20;
    fill.ratio_tolerance_bps = 10_000;

    let failure = send_pair_fill(&mut h, &fill).expect_err("slippage must fail");

    assert_program_error(&failure, RatioFillError::SlippageExceeded);
    assert!(failure.has_log("exceeds 20 bps"));
    assert_untouched(&h, &before);
}

#[test]
fn expired_slot_reverts() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let mut fill = neutral_hedge();
    fill.last_valid_slot = START_SLOT - 1;

    let failure = send_pair_fill(&mut h, &fill).expect_err("expired order must fail");

    assert_program_error(&failure, RatioFillError::SlotExpired);
    assert!(!failure.has_log(PHOENIX_MARKET_ORDER_LOG));
    assert_untouched(&h, &before);
}

#[test]
fn missing_signer_rejected() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let params = h.params(&neutral_hedge());
    let mut ix = h.pair_fill_ix("SOL", "BTC", &params);
    ix.accounts[3].is_signer = false;

    let failure = h
        .send_with_payer(ix, OTHER_PAYER)
        .expect_err("unsigned trader must fail");

    assert_eq!(
        failure.instruction_error(),
        (PROGRAM_IX_INDEX, InstructionError::MissingRequiredSignature)
    );
    assert_untouched(&h, &before);
}

#[test]
fn same_market_rejected() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let mut fill = neutral_hedge();
    fill.leg_b = Leg {
        symbol: "SOL",
        side: Side::Ask,
        base_lots: SOL_LOTS,
        limit_usd: 149.0,
        ref_usd: 149.5,
    };

    let failure = send_pair_fill(&mut h, &fill).expect_err("same market must fail");

    assert_program_error(&failure, RatioFillError::SameMarket);
    assert_untouched(&h, &before);
}

#[test]
fn wrong_phoenix_program_rejected() {
    let Some(mut h) = setup() else { return };
    let before = h.trader_account_bytes();
    let params = h.params(&neutral_hedge());
    let mut ix = h.pair_fill_ix("SOL", "BTC", &params);
    ix.accounts[0].pubkey = h.program_id;

    let failure = h.send(ix).expect_err("impostor program must fail");

    assert_eq!(
        failure.instruction_error(),
        (PROGRAM_IX_INDEX, InstructionError::IncorrectProgramId)
    );
    assert_untouched(&h, &before);
}

/// The problem RatioFill exists to solve: legging into the pair with two
/// independent transactions leaves a naked directional position when the
/// second leg fails.
#[test]
fn naive_two_tx_leaves_naked_leg() {
    let Some(mut h) = setup() else { return };
    let mut leg_b = short_btc();
    leg_b.limit_usd = 100_500.0;

    let leg_a_ix = h.direct_market_order_ix(&long_sol());
    h.send(leg_a_ix).expect("leg A alone succeeds");
    let leg_b_ix = h.direct_market_order_ix(&leg_b);
    let failure = h.send(leg_b_ix).expect_err("leg B alone fails");
    assert_eq!(failure.custom_code(), PHOENIX_IOC_MINIMUM_NOT_MET);

    assert_eq!(h.position("SOL"), SOL_LOTS as i64, "naked long SOL remains");
    assert_eq!(h.position("BTC"), 0, "no hedge was opened");
}
