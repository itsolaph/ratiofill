use phoenix_rise::ix::types::Side;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;
use pinocchio::{ProgramResult, msg};

use crate::error::RatioFillError;
use crate::math::{self, Fill};
use crate::params::{ExecutePairFillParams, LegParams};
use crate::phoenix::{
    self, MAX_TAIL_ACCOUNTS, MarketAccounts, MarketInfo, PhoenixAccounts, check_phoenix_program,
};

const FIXED_ACCOUNT_COUNT: usize = 10;

struct PairFillAccounts<'a> {
    phoenix: PhoenixAccounts<'a>,
    market_a: MarketAccounts<'a>,
    market_b: MarketAccounts<'a>,
}

impl<'a> PairFillAccounts<'a> {
    fn load(
        accounts: &'a [AccountInfo],
        params: &ExecutePairFillParams,
    ) -> Result<Self, ProgramError> {
        let gti_count = params.global_trader_index_count as usize;
        let atb_count = params.active_trader_buffer_count as usize;
        if gti_count == 0 || atb_count == 0 {
            msg!("ratiofill: dynamic Phoenix account tail must not be empty");
            return Err(RatioFillError::InvalidParams.into());
        }
        if gti_count + atb_count > MAX_TAIL_ACCOUNTS {
            msg!("ratiofill: dynamic Phoenix account tail too long");
            return Err(RatioFillError::TooManyAccounts.into());
        }
        let gti_end = FIXED_ACCOUNT_COUNT + gti_count;
        if accounts.len() != gti_end + atb_count {
            msg!("ratiofill: invalid account count");
            return Err(ProgramError::NotEnoughAccountKeys);
        }

        let loaded = Self {
            phoenix: PhoenixAccounts {
                phoenix_program: &accounts[0],
                log_authority: &accounts[1],
                global_config: &accounts[2],
                trader: &accounts[3],
                trader_account: &accounts[4],
                perp_asset_map: &accounts[5],
                global_trader_index: &accounts[FIXED_ACCOUNT_COUNT..gti_end],
                active_trader_buffer: &accounts[gti_end..],
            },
            market_a: MarketAccounts {
                orderbook: &accounts[6],
                spline_collection: &accounts[7],
            },
            market_b: MarketAccounts {
                orderbook: &accounts[8],
                spline_collection: &accounts[9],
            },
        };
        loaded.validate()?;
        Ok(loaded)
    }

    fn validate(&self) -> ProgramResult {
        check_phoenix_program(self.phoenix.phoenix_program)?;
        if !self.phoenix.trader.is_signer() {
            msg!("ratiofill: trader must sign");
            return Err(ProgramError::MissingRequiredSignature);
        }
        if self.market_a.orderbook.key() == self.market_b.orderbook.key()
            || self.market_a.spline_collection.key() == self.market_b.spline_collection.key()
        {
            msg!("ratiofill: leg A and leg B must use different markets");
            return Err(RatioFillError::SameMarket.into());
        }
        Ok(())
    }
}

pub fn process(accounts: &[AccountInfo], params: &ExecutePairFillParams) -> ProgramResult {
    params.validate().inspect_err(|_| {
        msg!("ratiofill: invalid params");
    })?;
    let accounts = PairFillAccounts::load(accounts, params)?;

    let slot = Clock::get()?.slot;
    if slot > params.last_valid_slot {
        msg!(&format!(
            "ratiofill: expired at slot {slot}, last valid slot {}",
            params.last_valid_slot
        ));
        return Err(RatioFillError::SlotExpired.into());
    }

    let info_a = phoenix::read_market_info(accounts.market_a.orderbook)?;
    let info_b = phoenix::read_market_info(accounts.market_b.orderbook)?;
    if info_a.asset_id == info_b.asset_id {
        msg!("ratiofill: leg A and leg B trade the same asset");
        return Err(RatioFillError::SameMarket.into());
    }

    let trader_account = accounts.phoenix.trader_account;
    let before_a = phoenix::base_lot_position(trader_account, info_a.asset_id)?;
    let before_b = phoenix::base_lot_position(trader_account, info_b.asset_id)?;

    let fill_a = phoenix::place_leg(
        &accounts.phoenix,
        &accounts.market_a,
        &params.leg_a,
        params.client_order_id,
        params.last_valid_slot,
    )?;
    let fill_b = phoenix::place_leg(
        &accounts.phoenix,
        &accounts.market_b,
        &params.leg_b,
        params.client_order_id,
        params.last_valid_slot,
    )?;

    let after_a = phoenix::base_lot_position(trader_account, info_a.asset_id)?;
    let after_b = phoenix::base_lot_position(trader_account, info_b.asset_id)?;
    check_leg("A", &params.leg_a, fill_a, before_a, after_a)?;
    check_leg("B", &params.leg_b, fill_b, before_b, after_b)?;

    let notional_a = fill_a.quote_lots as u128;
    let notional_b = fill_b.quote_lots as u128;
    let ratio_bps = math::ratio_bps(notional_a, notional_b)?;
    if !math::ratio_within_tolerance(
        notional_a,
        notional_b,
        params.target_ratio_bps,
        params.ratio_tolerance_bps,
    )? {
        msg!(&format!(
            "ratiofill: ratio {ratio_bps} bps outside {} +/- {} bps",
            params.target_ratio_bps, params.ratio_tolerance_bps
        ));
        return Err(RatioFillError::RatioOutOfTolerance.into());
    }

    let (adverse_a, reference_a) = slippage_terms(&params.leg_a, fill_a, params.ref_price_a_ticks, info_a)?;
    let (adverse_b, reference_b) = slippage_terms(&params.leg_b, fill_b, params.ref_price_b_ticks, info_b)?;
    let adverse_total = adverse_a
        .checked_add(adverse_b)
        .ok_or(RatioFillError::MathOverflow)?;
    let reference_total = reference_a
        .checked_add(reference_b)
        .ok_or(RatioFillError::MathOverflow)?;
    let slip_bps = math::slippage_bps(adverse_total, reference_total)?;
    if !math::slippage_within_budget(
        adverse_total,
        reference_total,
        params.max_combined_slippage_bps,
    )? {
        msg!(&format!(
            "ratiofill: combined slippage {slip_bps} bps exceeds {} bps",
            params.max_combined_slippage_bps
        ));
        return Err(RatioFillError::SlippageExceeded.into());
    }

    msg!(&format!(
        "ratiofill: filled a={}@{} b={}@{} ratio_bps={ratio_bps} slip_bps={slip_bps}",
        fill_a.base_lots,
        math::average_price_ticks(fill_a, info_a.tick_size_in_quote_lots_per_base_lot),
        fill_b.base_lots,
        math::average_price_ticks(fill_b, info_b.tick_size_in_quote_lots_per_base_lot),
    ));
    Ok(())
}

/// A leg must fill between its minimum and its size, and the trader's
/// position must have moved by exactly that fill in the leg's direction.
fn check_leg(label: &str, leg: &LegParams, fill: Fill, before: i64, after: i64) -> ProgramResult {
    if fill.base_lots < leg.min_base_lots_to_fill || fill.base_lots > leg.num_base_lots {
        msg!(&format!(
            "ratiofill: leg {label} filled {} of {} base lots (min {})",
            fill.base_lots, leg.num_base_lots, leg.min_base_lots_to_fill
        ));
        return Err(RatioFillError::LegUnderfilled.into());
    }
    let filled = i64::try_from(fill.base_lots).map_err(|_| RatioFillError::MathOverflow)?;
    let expected_delta = match leg.side {
        Side::Bid => filled,
        Side::Ask => -filled,
    };
    let delta = after
        .checked_sub(before)
        .ok_or(RatioFillError::MathOverflow)?;
    if delta != expected_delta {
        msg!(&format!(
            "ratiofill: leg {label} position moved {delta} base lots, expected {expected_delta}"
        ));
        return Err(RatioFillError::PositionMismatch.into());
    }
    Ok(())
}

fn slippage_terms(
    leg: &LegParams,
    fill: Fill,
    ref_price_ticks: u64,
    info: MarketInfo,
) -> Result<(i128, u128), RatioFillError> {
    let reference = math::notional_quote_lots(
        fill.base_lots,
        ref_price_ticks,
        info.tick_size_in_quote_lots_per_base_lot,
    )?;
    let adverse = math::adverse_quote_lots(leg.side, fill.quote_lots, reference)?;
    Ok((adverse, reference))
}
