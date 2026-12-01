//! RatioFill: open two Phoenix perp legs in a fixed notional ratio inside one
//! instruction, or revert both.

mod error;
mod execute_pair_fill;
mod math;
mod params;
mod phoenix;

use borsh::BorshDeserialize;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, msg};

pub use error::RatioFillError;
pub use params::{ExecutePairFillParams, LegParams};

pinocchio_pubkey::declare_id!("ExuzgAz5qBNB2i4vUKNiCMA3Am7QmreMcqnqnfWT9B5q");

/// `sha256("global:execute_pair_fill")[..8]`, matching the Anchor convention
/// used across the Phoenix Rise programs.
pub const EXECUTE_PAIR_FILL_DISCRIMINATOR: [u8; 8] = [0xbf, 0x4d, 0x76, 0x30, 0x40, 0xb3, 0xee, 0xe0];

pinocchio::entrypoint!(process_instruction);

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    let Some((tag, data)) = instruction_data.split_first_chunk::<8>() else {
        msg!("ratiofill: missing instruction discriminator");
        return Err(ProgramError::InvalidInstructionData);
    };
    match *tag {
        EXECUTE_PAIR_FILL_DISCRIMINATOR => {
            let params = ExecutePairFillParams::try_from_slice(data).map_err(|_| {
                msg!("ratiofill: invalid execute_pair_fill params");
                ProgramError::InvalidInstructionData
            })?;
            execute_pair_fill::process(accounts, &params)
        }
        _ => {
            msg!("ratiofill: unknown instruction discriminator");
            Err(ProgramError::InvalidInstructionData)
        }
    }
}
