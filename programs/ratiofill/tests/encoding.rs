//! Pins the instruction wire format against the golden vector shared with the
//! TypeScript client, so the two encoders cannot drift apart.

use borsh::to_vec;
use phoenix_rise::ix::constants::compute_discriminant;
use phoenix_rise::ix::types::Side;
use ratiofill::{EXECUTE_PAIR_FILL_DISCRIMINATOR, ExecutePairFillParams, LegParams};
use serde_json::Value;

const GOLDEN: &str = include_str!("../../../fixtures/execute_pair_fill.golden.json");

fn int<T: std::str::FromStr>(value: &Value) -> T {
    match value {
        Value::String(text) => text.parse().ok(),
        Value::Number(number) => number.to_string().parse().ok(),
        _ => None,
    }
    .unwrap_or_else(|| panic!("golden value {value} is not an integer"))
}

fn leg(value: &Value) -> LegParams {
    LegParams {
        side: match value["side"].as_str() {
            Some("bid") => Side::Bid,
            Some("ask") => Side::Ask,
            other => panic!("golden side {other:?}"),
        },
        num_base_lots: int(&value["numBaseLots"]),
        limit_price_in_ticks: int(&value["limitPriceInTicks"]),
        min_base_lots_to_fill: int(&value["minBaseLotsToFill"]),
    }
}

#[test]
fn discriminator_is_anchor_style_hash() {
    assert_eq!(
        EXECUTE_PAIR_FILL_DISCRIMINATOR,
        compute_discriminant("global:execute_pair_fill")
    );
}

#[test]
fn params_match_golden_vector() {
    let golden: Value = serde_json::from_str(GOLDEN).expect("golden JSON");
    let p = &golden["params"];
    let params = ExecutePairFillParams {
        leg_a: leg(&p["legA"]),
        leg_b: leg(&p["legB"]),
        ref_price_a_ticks: int(&p["refPriceATicks"]),
        ref_price_b_ticks: int(&p["refPriceBTicks"]),
        target_ratio_bps: int(&p["targetRatioBps"]),
        ratio_tolerance_bps: int(&p["ratioToleranceBps"]),
        max_combined_slippage_bps: int(&p["maxCombinedSlippageBps"]),
        client_order_id: int(&p["clientOrderId"]),
        last_valid_slot: int(&p["lastValidSlot"]),
        global_trader_index_count: int(&p["globalTraderIndexCount"]),
        active_trader_buffer_count: int(&p["activeTraderBufferCount"]),
    };
    let mut data = EXECUTE_PAIR_FILL_DISCRIMINATOR.to_vec();
    data.extend(to_vec(&params).expect("serialize"));
    let hex: String = data.iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(hex, golden["dataHex"].as_str().expect("dataHex"));
}
