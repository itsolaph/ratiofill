//! Read-only views over Phoenix accounts and the market-order CPI for one leg.

use phoenix_rise::accounts::PhoenixAccount;
use phoenix_rise::accounts::orderbook::{ORDERBOOK_HEADER_LEN, OrderbookHeader};
use phoenix_rise::accounts::trader::Trader;
use phoenix_rise::ix;
use phoenix_rise::ix::constants::PROD_PHOENIX_PROGRAM_ID;
use phoenix_rise::ix::return_data::decode_matching_engine_cpi_response;
use phoenix_rise::ix::types::{OrderFlags, SelfTradeBehavior, Side};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::get_return_data;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, msg};

use crate::error::RatioFillError;
use crate::math::Fill;
use crate::params::LegParams;

pub const PHOENIX_PROGRAM_ID: Pubkey = PROD_PHOENIX_PROGRAM_ID.to_bytes();

/// Accounts forwarded to every Phoenix market-order CPI: the fixed
/// prefix, the market-specific pair and the dynamic tail.
pub const MAX_CPI_ACCOUNTS: usize = 16;
const MARKET_ORDER_FIXED_ACCOUNTS: usize = 8;
pub const MAX_TAIL_ACCOUNTS: usize = MAX_CPI_ACCOUNTS - MARKET_ORDER_FIXED_ACCOUNTS;

/// Market facts the invariants need, read from the orderbook header.
#[derive(Debug, Clone, Copy)]
pub struct MarketInfo {
    pub asset_id: u64,
    pub tick_size_in_quote_lots_per_base_lot: u64,
}

pub fn read_market_info(orderbook: &AccountInfo) -> Result<MarketInfo, ProgramError> {
    if !orderbook.is_owned_by(&PHOENIX_PROGRAM_ID) {
        msg!("ratiofill: orderbook is not owned by Phoenix");
        return Err(RatioFillError::InvalidPhoenixAccount.into());
    }
    let data = orderbook.try_borrow_data()?;
    let header = data
        .get(..ORDERBOOK_HEADER_LEN)
        .filter(|bytes| bytes[..8] == PhoenixAccount::Orderbook.discriminant())
        .and_then(|bytes| bytemuck::try_from_bytes::<OrderbookHeader>(bytes).ok())
        .ok_or_else(|| {
            msg!("ratiofill: account is not a Phoenix orderbook");
            ProgramError::from(RatioFillError::InvalidPhoenixAccount)
        })?;
    Ok(MarketInfo {
        asset_id: header.asset_id() as u64,
        tick_size_in_quote_lots_per_base_lot: header
            .tick_size_in_quote_lots_per_base_lot()
            .as_inner(),
    })
}

/// Signed base-lot position of the trader in one market; zero when the
/// trader holds no position entry for it.
pub fn base_lot_position(trader_account: &AccountInfo, asset_id: u64) -> Result<i64, ProgramError> {
    if !trader_account.is_owned_by(&PHOENIX_PROGRAM_ID) {
        msg!("ratiofill: trader account is not owned by Phoenix");
        return Err(RatioFillError::InvalidPhoenixAccount.into());
    }
    let data = trader_account.try_borrow_data()?;
    let trader = Trader::try_from_account_bytes(&data).map_err(|_| {
        msg!("ratiofill: account is not a Phoenix trader");
        ProgramError::from(RatioFillError::InvalidPhoenixAccount)
    })?;
    Ok(trader
        .positions()
        .find(|(id, _)| *id == asset_id)
        .map_or(0, |(_, position)| position.base_lot_position().as_inner()))
}

pub struct PhoenixAccounts<'a> {
    pub phoenix_program: &'a AccountInfo,
    pub log_authority: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub trader: &'a AccountInfo,
    pub trader_account: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
}

pub struct MarketAccounts<'a> {
    pub orderbook: &'a AccountInfo,
    pub spline_collection: &'a AccountInfo,
}

/// Places one immediate-or-cancel market order and returns what filled,
/// decoded from the Phoenix matching-engine return data.
pub fn place_leg(
    phoenix: &PhoenixAccounts<'_>,
    market: &MarketAccounts<'_>,
    leg: &LegParams,
    client_order_id: u128,
    last_valid_slot: u64,
) -> Result<Fill, ProgramError> {
    let order = ix::cpi::phoenix::PlaceMarketOrder {
        phoenix_program: phoenix.phoenix_program,
        log_authority: phoenix.log_authority,
        global_config: phoenix.global_config,
        trader: phoenix.trader,
        trader_account: phoenix.trader_account,
        perp_asset_map: phoenix.perp_asset_map,
        global_trader_index: phoenix.global_trader_index,
        active_trader_buffer: phoenix.active_trader_buffer,
        orderbook: market.orderbook,
        spline_collection: market.spline_collection,
    };
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PlaceMarketOrder::MAX_DATA_LEN },
    >::new(phoenix.phoenix_program);
    order.invoke(
        ix::cpi::phoenix::PlaceMarketOrderArgs {
            side: leg.side,
            price_in_ticks: Some(leg.limit_price_in_ticks),
            num_base_lots: leg.num_base_lots,
            num_quote_lots: None,
            min_base_lots_to_fill: leg.min_base_lots_to_fill,
            min_quote_lots_to_fill: 0,
            self_trade_behavior: SelfTradeBehavior::CancelProvide,
            match_limit: None,
            client_order_id,
            last_valid_slot: Some(last_valid_slot),
            order_flags: OrderFlags::None,
            cancel_existing: false,
        },
        &mut scratch,
    )?;
    read_fill(leg.side)
}

fn read_fill(side: Side) -> Result<Fill, ProgramError> {
    let response = get_return_data()
        .filter(|data| data.program_id() == &PHOENIX_PROGRAM_ID)
        .and_then(|data| decode_matching_engine_cpi_response(data.as_slice()).ok())
        .ok_or_else(|| {
            msg!("ratiofill: Phoenix matching response missing or malformed");
            ProgramError::from(RatioFillError::MissingReturnData)
        })?;
    // Flows are reported from the taker's side: a bid pays quote in and
    // receives base out, an ask the reverse. The taker fee is included in
    // what a bid pays and deducted from what an ask receives, so every
    // notional derived from a fill is the trader's all-in cash amount.
    Ok(match side {
        Side::Bid => Fill {
            base_lots: response.num_base_lots_out,
            quote_lots: response.num_quote_lots_in,
        },
        Side::Ask => Fill {
            base_lots: response.num_base_lots_in,
            quote_lots: response.num_quote_lots_out,
        },
    })
}

pub fn check_phoenix_program(account: &AccountInfo) -> ProgramResult {
    if account.key() != &PHOENIX_PROGRAM_ID {
        msg!("ratiofill: Phoenix program id mismatch");
        return Err(ProgramError::IncorrectProgramId);
    }
    Ok(())
}
