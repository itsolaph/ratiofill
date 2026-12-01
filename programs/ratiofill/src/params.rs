use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix::types::Side;

use crate::error::RatioFillError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, BorshDeserialize, BorshSerialize)]
pub struct LegParams {
    pub side: Side,
    pub num_base_lots: u64,
    /// Worst acceptable price: a ceiling for bids, a floor for asks.
    pub limit_price_in_ticks: u64,
    /// Fill-or-kill when equal to `num_base_lots`.
    pub min_base_lots_to_fill: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshDeserialize, BorshSerialize)]
pub struct ExecutePairFillParams {
    pub leg_a: LegParams,
    pub leg_b: LegParams,
    pub ref_price_a_ticks: u64,
    pub ref_price_b_ticks: u64,
    /// notional_b / notional_a * 10_000.
    pub target_ratio_bps: u64,
    /// Allowed absolute deviation of the executed ratio from the target, in
    /// the same bps units as `target_ratio_bps`.
    pub ratio_tolerance_bps: u64,
    /// Ceiling on the combined adverse slippage of both legs versus the
    /// reference prices, in bps of the combined reference notional.
    pub max_combined_slippage_bps: u64,
    pub client_order_id: u128,
    pub last_valid_slot: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

impl LegParams {
    fn validate(&self) -> Result<(), RatioFillError> {
        if self.num_base_lots == 0
            || self.limit_price_in_ticks == 0
            || self.min_base_lots_to_fill == 0
            || self.min_base_lots_to_fill > self.num_base_lots
        {
            return Err(RatioFillError::InvalidParams);
        }
        Ok(())
    }
}

impl ExecutePairFillParams {
    pub fn validate(&self) -> Result<(), RatioFillError> {
        self.leg_a.validate()?;
        self.leg_b.validate()?;
        if self.ref_price_a_ticks == 0 || self.ref_price_b_ticks == 0 || self.target_ratio_bps == 0
        {
            return Err(RatioFillError::InvalidParams);
        }
        Ok(())
    }
}
