use pinocchio::program_error::ProgramError;

/// Custom error codes surfaced as `ProgramError::Custom(code)`.
///
/// Codes live in 6000..6100 (0x1770..), clear of Phoenix's matching-engine
/// codes (0x6000..), so a failed transaction says which program rejected it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum RatioFillError {
    InvalidParams = 6000,
    SameMarket = 6001,
    InvalidPhoenixAccount = 6002,
    SlotExpired = 6003,
    MissingReturnData = 6004,
    LegUnderfilled = 6005,
    PositionMismatch = 6006,
    RatioOutOfTolerance = 6007,
    SlippageExceeded = 6008,
    MathOverflow = 6009,
    TooManyAccounts = 6010,
}

impl From<RatioFillError> for ProgramError {
    fn from(error: RatioFillError) -> Self {
        ProgramError::Custom(error as u32)
    }
}
