use std::path::PathBuf;
use std::sync::Once;

use borsh::to_vec;
use phoenix_rise::accounts::orderbook::{ORDERBOOK_HEADER_LEN, OrderbookHeader};
use phoenix_rise::accounts::trader::Trader;
use phoenix_rise::ix::constants::{
    PHOENIX_GLOBAL_CONFIGURATION, PHOENIX_LOG_AUTHORITY, PHOENIX_PROGRAM_ID,
};
use phoenix_rise::ix::market_order::{MarketOrderParams, create_place_market_order_ix};
use phoenix_rise::ix::types::{SelfTradeBehavior, Side};
use phoenix_rise_litesvm_test::{
    FixtureActor, FixtureMarket, PHOENIX_MAINNET_BPF_PROGRAMS_ENV, REQUIRED_PROGRAM_ARTIFACT_ENV,
    SdkLocalnetContext, SdkLocalnetProgram,
    default_sdk_localnet_fixture, find_sdk_localnet_program_paths, mainnet_bpf_programs_enabled,
    parse_pubkey, parse_pubkeys, sdk_localnet_vm_required,
};
use ratiofill::{EXECUTE_PAIR_FILL_DISCRIMINATOR, ExecutePairFillParams, LegParams};
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::error::InstructionError;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

const PROGRAM_SO_ENV: &str = "RATIOFILL_PROGRAM_SO";
pub const TRADER: &str = "taker0";
pub const OTHER_PAYER: &str = "taker1";
pub const CLIENT_ORDER_ID: u128 = 42;
pub const START_SLOT: u64 = 200;
/// The compute-budget instruction comes first, so ours is at index 1.
pub const PROGRAM_IX_INDEX: u8 = 1;

pub struct Harness {
    pub context: SdkLocalnetContext,
    pub program_id: Pubkey,
    pub trader: FixtureActor,
}

/// Fresh localnet with the Phoenix fixture markets primed with liquidity and
/// the ratiofill program loaded. Returns `None` (test skipped) only when
/// protocol artifacts are absent and not required.
pub fn setup() -> Option<Harness> {
    default_to_mainnet_bpfs();
    let Some(program_paths) = find_sdk_localnet_program_paths() else {
        assert!(
            !sdk_localnet_vm_required(),
            "missing Phoenix protocol SBF artifacts"
        );
        eprintln!("skipping: Phoenix protocol SBF artifacts are missing");
        return None;
    };
    if program_paths.hawkeye.is_none() && !mainnet_bpf_programs_enabled() {
        assert!(!sdk_localnet_vm_required(), "missing Hawkeye SBF artifact");
        eprintln!("skipping: Hawkeye SBF artifact is missing");
        return None;
    }
    let program_path = program_so_path();
    if !program_path.exists() {
        assert!(
            !sdk_localnet_vm_required(),
            "missing {}; run cargo build-sbf first",
            program_path.display()
        );
        eprintln!("skipping: {} is missing", program_path.display());
        return None;
    }

    let fixture = default_sdk_localnet_fixture().expect("fixture should deserialize");
    let program_id = Pubkey::new_from_array(ratiofill::ID);
    let mut context = SdkLocalnetContext::new_with_programs(
        fixture,
        program_paths,
        [SdkLocalnetProgram::new(program_id, program_path)],
    );
    context.execute_setup();
    context.svm.warp_to_slot(START_SLOT);
    context.send_fixture_transaction("oracleSetPrices");
    context.send_fixture_transaction("splineUpdatePrices");
    context.send_fixture_transaction("orderbookPlaceLevels");
    let trader = context.actor(TRADER);
    Some(Harness {
        context,
        program_id,
        trader,
    })
}

/// Phoenix is deployed on mainnet only, so the deployed BPFs are the only
/// protocol build these tests can run against. Default to fetching them and
/// to failing (not skipping) when they are unavailable; explicit environment
/// values still win.
fn default_to_mainnet_bpfs() {
    static DEFAULTS: Once = Once::new();
    DEFAULTS.call_once(|| {
        for name in [PHOENIX_MAINNET_BPF_PROGRAMS_ENV, REQUIRED_PROGRAM_ARTIFACT_ENV] {
            if std::env::var_os(name).is_none() {
                // SAFETY: runs once, before any test thread reads the
                // environment; every other caller blocks on the `Once`.
                unsafe { std::env::set_var(name, "1") };
            }
        }
    });
}

fn program_so_path() -> PathBuf {
    if let Ok(path) = std::env::var(PROGRAM_SO_ENV) {
        return PathBuf::from(path);
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/ratiofill.so")
}

pub const SOL_LOTS: u64 = 1_000; // 10 SOL
pub const BTC_LOTS: u64 = 150; // 0.015 BTC
pub const PHOENIX_MARKET_ORDER_LOG: &str = "Phoenix Eternal: Place Market Order";
/// Phoenix `OrderIocMinimumNotMet`, propagated unchanged through our CPI.
pub const PHOENIX_IOC_MINIMUM_NOT_MET: u32 = 0x6002;

/// Long 10 SOL, willing to pay up to the second ask level.
pub fn long_sol() -> Leg {
    Leg {
        symbol: "SOL",
        side: Side::Bid,
        base_lots: SOL_LOTS,
        limit_usd: 151.0,
        ref_usd: 150.5,
    }
}

/// Short 0.015 BTC, willing to sell down to the second bid level.
pub fn short_btc() -> Leg {
    Leg {
        symbol: "BTC",
        side: Side::Ask,
        base_lots: BTC_LOTS,
        limit_usd: 99_000.0,
        ref_usd: 99_500.0,
    }
}

/// Dollar-neutral hedge: ~$1,505 long SOL against ~$1,492 short BTC.
pub fn neutral_hedge() -> PairFill {
    PairFill {
        leg_a: long_sol(),
        leg_b: short_btc(),
        target_ratio_bps: 10_000,
        ratio_tolerance_bps: 100,
        max_combined_slippage_bps: 10,
        last_valid_slot: START_SLOT + 100,
    }
}

/// One leg as a test describes it, in USD for readability.
#[derive(Clone, Copy)]
pub struct Leg {
    pub symbol: &'static str,
    pub side: Side,
    pub base_lots: u64,
    pub limit_usd: f64,
    pub ref_usd: f64,
}

pub struct PairFill {
    pub leg_a: Leg,
    pub leg_b: Leg,
    pub target_ratio_bps: u64,
    pub ratio_tolerance_bps: u64,
    pub max_combined_slippage_bps: u64,
    pub last_valid_slot: u64,
}

impl Harness {
    pub fn market(&self, symbol: &str) -> FixtureMarket {
        self.context.market(symbol)
    }

    pub fn ticks(&self, symbol: &str, price_usd: f64) -> u64 {
        let quote_decimals = self.context.fixture_mint("fakeUsdc").decimals;
        self.market(symbol)
            .price_usd_to_ticks(price_usd, quote_decimals)
    }

    pub fn params(&self, fill: &PairFill) -> ExecutePairFillParams {
        let leg = |leg: &Leg| LegParams {
            side: leg.side,
            num_base_lots: leg.base_lots,
            limit_price_in_ticks: self.ticks(leg.symbol, leg.limit_usd),
            min_base_lots_to_fill: leg.base_lots,
        };
        ExecutePairFillParams {
            leg_a: leg(&fill.leg_a),
            leg_b: leg(&fill.leg_b),
            ref_price_a_ticks: self.ticks(fill.leg_a.symbol, fill.leg_a.ref_usd),
            ref_price_b_ticks: self.ticks(fill.leg_b.symbol, fill.leg_b.ref_usd),
            target_ratio_bps: fill.target_ratio_bps,
            ratio_tolerance_bps: fill.ratio_tolerance_bps,
            max_combined_slippage_bps: fill.max_combined_slippage_bps,
            client_order_id: CLIENT_ORDER_ID,
            last_valid_slot: fill.last_valid_slot,
            global_trader_index_count: self.gti().len() as u8,
            active_trader_buffer_count: self.atb().len() as u8,
        }
    }

    pub fn pair_fill_ix(
        &self,
        symbol_a: &str,
        symbol_b: &str,
        params: &ExecutePairFillParams,
    ) -> Instruction {
        let market_a = self.market(symbol_a);
        let market_b = self.market(symbol_b);
        let mut accounts = vec![
            AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
            AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
            AccountMeta::new_readonly(self.trader_key(), true),
            AccountMeta::new(self.trader_account(), false),
            AccountMeta::new(self.perp_asset_map(), false),
            AccountMeta::new(key(&market_a.orderbook), false),
            AccountMeta::new(key(&market_a.spline), false),
            AccountMeta::new(key(&market_b.orderbook), false),
            AccountMeta::new(key(&market_b.spline), false),
        ];
        accounts.extend(
            self.gti()
                .into_iter()
                .chain(self.atb())
                .map(|pubkey| AccountMeta::new(pubkey, false)),
        );
        let mut data = EXECUTE_PAIR_FILL_DISCRIMINATOR.to_vec();
        data.extend(to_vec(params).expect("params serialize"));
        Instruction {
            program_id: self.program_id,
            accounts,
            data,
        }
    }

    /// A plain Phoenix market order sent outside ratiofill: what a client
    /// does today when it legs into a pair one transaction at a time.
    pub fn direct_market_order_ix(&self, leg: &Leg) -> Instruction {
        let market = self.market(leg.symbol);
        let params = MarketOrderParams::builder()
            .trader(self.trader_key())
            .trader_account(self.trader_account())
            .perp_asset_map(self.perp_asset_map())
            .orderbook(key(&market.orderbook))
            .spline_collection(key(&market.spline))
            .global_trader_index(self.gti())
            .active_trader_buffer(self.atb())
            .side(leg.side)
            .price_in_ticks(self.ticks(leg.symbol, leg.limit_usd))
            .num_base_lots(leg.base_lots)
            .min_base_lots_to_fill(leg.base_lots)
            .self_trade_behavior(SelfTradeBehavior::CancelProvide)
            .client_order_id(CLIENT_ORDER_ID)
            .build()
            .expect("market order params");
        create_place_market_order_ix(params)
            .expect("market order ix")
            .into()
    }

    pub fn send(&mut self, ix: Instruction) -> Result<TxOutcome, TxFailure> {
        self.send_with_payer(ix, TRADER)
    }

    pub fn send_with_payer(&mut self, ix: Instruction, payer: &str) -> Result<TxOutcome, TxFailure> {
        let instructions = vec![
            ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            ix,
        ];
        let payer_seed = self.context.actor(payer).seed;
        match self
            .context
            .try_send_instructions_with_metadata(instructions, &payer_seed)
        {
            Ok(meta) => {
                print_logs("ok", &meta.logs);
                Ok(TxOutcome {
                    logs: meta.logs,
                    compute_units: meta.compute_units_consumed,
                })
            }
            Err(failed) => {
                print_logs("failed", &failed.meta.logs);
                Err(TxFailure {
                    err: failed.err,
                    logs: failed.meta.logs,
                    compute_units: failed.meta.compute_units_consumed,
                })
            }
        }
    }

    /// Signed base-lot position of the trader in `symbol`, read back from
    /// the Phoenix trader account; zero when no entry exists.
    pub fn position(&self, symbol: &str) -> i64 {
        let asset_id = self.asset_id(symbol);
        let data = self.context.account_data(&self.trader_account());
        let trader = Trader::try_from_account_bytes(&data).expect("decode trader account");
        trader
            .positions()
            .find(|(id, _)| *id == asset_id)
            .map_or(0, |(_, position)| position.base_lot_position().as_inner())
    }

    pub fn trader_account_bytes(&self) -> Vec<u8> {
        self.context.account_data(&self.trader_account())
    }

    pub fn asset_id(&self, symbol: &str) -> u64 {
        let data = self.context.account_data(&key(&self.market(symbol).orderbook));
        let header: OrderbookHeader = bytemuck::pod_read_unaligned(&data[..ORDERBOOK_HEADER_LEN]);
        header.asset_id() as u64
    }

    pub fn trader_key(&self) -> Pubkey {
        key(&self.trader.pubkey)
    }

    pub fn trader_account(&self) -> Pubkey {
        key(&self.trader.trader_account)
    }

    fn perp_asset_map(&self) -> Pubkey {
        key(&self.context.fixture.addresses.perp_asset_map)
    }

    fn gti(&self) -> Vec<Pubkey> {
        parse_pubkeys(&self.context.fixture.addresses.global_trader_index)
    }

    fn atb(&self) -> Vec<Pubkey> {
        parse_pubkeys(&self.context.fixture.addresses.active_trader_buffer)
    }
}

#[derive(Debug)]
pub struct TxOutcome {
    pub logs: Vec<String>,
    pub compute_units: u64,
}

#[derive(Debug)]
pub struct TxFailure {
    pub err: TransactionError,
    pub logs: Vec<String>,
    /// Read by the proof export; `pair_fill` does not need it.
    #[allow(dead_code)]
    pub compute_units: u64,
}

impl TxFailure {
    pub fn instruction_error(&self) -> (u8, InstructionError) {
        match &self.err {
            TransactionError::InstructionError(index, error) => (*index, error.clone()),
            other => panic!("expected an instruction error, got {other:?}"),
        }
    }

    pub fn custom_code(&self) -> u32 {
        match self.instruction_error() {
            (_, InstructionError::Custom(code)) => code,
            (_, other) => panic!("expected a custom error, got {other:?}"),
        }
    }

    pub fn has_log(&self, needle: &str) -> bool {
        self.logs.iter().any(|log| log.contains(needle))
    }
}

pub fn key(value: &str) -> Pubkey {
    parse_pubkey(value).expect("fixture pubkey")
}

/// Captured by the test harness; visible with `--nocapture` or on failure.
fn print_logs(label: &str, logs: &[String]) {
    eprintln!("--- {label} transaction logs ---\n{}", logs.join("\n"));
}
