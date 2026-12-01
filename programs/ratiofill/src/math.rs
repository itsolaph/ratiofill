//! Pure integer math for the pair-fill invariants. Everything is computed in
//! quote lots, which are shared by every Phoenix perp market, using u128/i128
//! intermediates so no product of two u64 values can overflow.

use phoenix_rise::ix::types::Side;

use crate::error::RatioFillError;

pub const BPS: u128 = 10_000;

/// Base and quote lots that actually changed hands for one leg.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fill {
    pub base_lots: u64,
    pub quote_lots: u64,
}

/// Quote lots for `base_lots` at `price_in_ticks`.
pub fn notional_quote_lots(
    base_lots: u64,
    price_in_ticks: u64,
    tick_size_in_quote_lots_per_base_lot: u64,
) -> Result<u128, RatioFillError> {
    (base_lots as u128)
        .checked_mul(price_in_ticks as u128)
        .and_then(|value| value.checked_mul(tick_size_in_quote_lots_per_base_lot as u128))
        .ok_or(RatioFillError::MathOverflow)
}

/// Volume-weighted average fill price in ticks, rounded down.
pub fn average_price_ticks(fill: Fill, tick_size_in_quote_lots_per_base_lot: u64) -> u64 {
    let denominator = (fill.base_lots as u128) * (tick_size_in_quote_lots_per_base_lot as u128);
    if denominator == 0 {
        return 0;
    }
    ((fill.quote_lots as u128) / denominator) as u64
}

/// Executed notional ratio `notional_b / notional_a` in bps, rounded down.
pub fn ratio_bps(notional_a: u128, notional_b: u128) -> Result<u128, RatioFillError> {
    if notional_a == 0 {
        return Err(RatioFillError::MathOverflow);
    }
    notional_b
        .checked_mul(BPS)
        .map(|scaled| scaled / notional_a)
        .ok_or(RatioFillError::MathOverflow)
}

/// Exact check of `|notional_b / notional_a * 10_000 - target| <= tolerance`
/// by cross-multiplication, so rounding can never let a bad ratio through.
pub fn ratio_within_tolerance(
    notional_a: u128,
    notional_b: u128,
    target_ratio_bps: u64,
    ratio_tolerance_bps: u64,
) -> Result<bool, RatioFillError> {
    let scaled_b = notional_b
        .checked_mul(BPS)
        .ok_or(RatioFillError::MathOverflow)?;
    let scaled_target = notional_a
        .checked_mul(target_ratio_bps as u128)
        .ok_or(RatioFillError::MathOverflow)?;
    let allowed = notional_a
        .checked_mul(ratio_tolerance_bps as u128)
        .ok_or(RatioFillError::MathOverflow)?;
    Ok(scaled_b.abs_diff(scaled_target) <= allowed)
}

/// Signed cost of a fill versus its reference notional, in quote lots.
/// Positive means the trader did worse than the reference price.
pub fn adverse_quote_lots(
    side: Side,
    executed_quote_lots: u64,
    reference_quote_lots: u128,
) -> Result<i128, RatioFillError> {
    let executed = executed_quote_lots as i128;
    let reference = i128::try_from(reference_quote_lots).map_err(|_| RatioFillError::MathOverflow)?;
    let adverse = match side {
        Side::Bid => executed.checked_sub(reference),
        Side::Ask => reference.checked_sub(executed),
    };
    adverse.ok_or(RatioFillError::MathOverflow)
}

/// Combined adverse slippage in bps of the combined reference notional,
/// truncated toward zero. Negative values are price improvement.
pub fn slippage_bps(adverse_total: i128, reference_total: u128) -> Result<i128, RatioFillError> {
    let reference = i128::try_from(reference_total).map_err(|_| RatioFillError::MathOverflow)?;
    if reference == 0 {
        return Err(RatioFillError::MathOverflow);
    }
    adverse_total
        .checked_mul(BPS as i128)
        .map(|scaled| scaled / reference)
        .ok_or(RatioFillError::MathOverflow)
}

/// Exact check of `adverse_total / reference_total * 10_000 <= max_bps`.
/// Favourable fills (negative adverse cost) always pass.
pub fn slippage_within_budget(
    adverse_total: i128,
    reference_total: u128,
    max_combined_slippage_bps: u64,
) -> Result<bool, RatioFillError> {
    let scaled_adverse = adverse_total
        .checked_mul(BPS as i128)
        .ok_or(RatioFillError::MathOverflow)?;
    let allowed = reference_total
        .checked_mul(max_combined_slippage_bps as u128)
        .and_then(|value| i128::try_from(value).ok())
        .ok_or(RatioFillError::MathOverflow)?;
    Ok(scaled_adverse <= allowed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ratio_tolerance_is_exact_at_the_boundary() {
        // notional_b / notional_a = 1.5 exactly.
        assert!(ratio_within_tolerance(2_000, 3_000, 15_000, 0).unwrap());
        // 1.5005 is 5 bps above target.
        assert!(ratio_within_tolerance(20_000, 30_010, 15_000, 5).unwrap());
        assert!(!ratio_within_tolerance(20_000, 30_010, 15_000, 4).unwrap());
        // Below target is symmetric.
        assert!(ratio_within_tolerance(20_000, 29_990, 15_000, 5).unwrap());
        assert!(!ratio_within_tolerance(20_000, 29_990, 15_000, 4).unwrap());
    }

    #[test]
    fn adverse_cost_sign_follows_side() {
        assert_eq!(adverse_quote_lots(Side::Bid, 1_010, 1_000).unwrap(), 10);
        assert_eq!(adverse_quote_lots(Side::Bid, 990, 1_000).unwrap(), -10);
        assert_eq!(adverse_quote_lots(Side::Ask, 990, 1_000).unwrap(), 10);
        assert_eq!(adverse_quote_lots(Side::Ask, 1_010, 1_000).unwrap(), -10);
    }

    #[test]
    fn favourable_slippage_never_fails() {
        assert!(slippage_within_budget(-500, 10_000, 0).unwrap());
        assert!(slippage_within_budget(10, 10_000, 10).unwrap());
        assert!(!slippage_within_budget(11, 10_000, 10).unwrap());
        assert_eq!(slippage_bps(-25, 10_000).unwrap(), -25);
    }

    #[test]
    fn notional_and_average_price_round_trip() {
        let quote = notional_quote_lots(400, 1_005_000, 100).unwrap();
        let fill = Fill {
            base_lots: 400,
            quote_lots: quote as u64,
        };
        assert_eq!(average_price_ticks(fill, 100), 1_005_000);
        assert_eq!(ratio_bps(2_000, 3_000).unwrap(), 15_000);
    }

    #[test]
    fn overflow_is_reported_not_wrapped() {
        assert_eq!(
            notional_quote_lots(u64::MAX, u64::MAX, u64::MAX),
            Err(RatioFillError::MathOverflow)
        );
    }
}
