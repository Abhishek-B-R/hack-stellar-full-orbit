//! Data types stored by the policy and exchanged with clients.

use soroban_sdk::{contracterror, contracttype, Address, Symbol, Vec};

/// Most vendors one budget can allow.
pub const MAX_PAYEES: u32 = 16;
/// Most one-time approvals that can be pending for one agent.
pub const MAX_APPROVALS: u32 = 8;
/// Most agent rules of one account this policy tracks.
pub const MAX_RULES: u32 = 32;
/// Budgets are kept in US dollars with seven decimals, like Stellar assets.
pub const USD_DECIMALS: u32 = 7;
/// Largest number of decimals accepted for the token and the oracle.
pub const MAX_DECIMALS: u32 = 18;

/// What the lead allows one agent to spend. Passed as the install parameter
/// when the policy is attached to the agent's context rule.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BudgetParams {
    /// Vendors the agent may pay without asking. Empty means every payment
    /// needs a one-time approval.
    pub payees: Vec<Address>,
    /// Largest single payment, in USD with [`USD_DECIMALS`] decimals.
    pub per_call_usd: i128,
    /// Most the agent may spend inside one period, in USD.
    pub period_usd: i128,
    /// Length of a budget period in ledgers; about 518,400 for 30 days. A
    /// period starts with the first payment after the previous one ended.
    pub period_ledgers: u32,
    /// Reflector-compatible price oracle quoting in USD.
    pub oracle: Address,
    /// Symbol under which the oracle lists the token, for example `USDC`.
    pub oracle_asset: Symbol,
    /// Oldest oracle price that is still trusted, in seconds.
    pub max_price_age: u64,
}

/// Running totals for one agent. Every field has a fixed encoded size, so
/// recording a payment never changes the size of the ledger entry.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Usage {
    /// Ledger on which the current period started.
    pub period_start: u32,
    /// USD spent under the budget in the current period.
    pub period_spent_usd: i128,
    /// USD spent under the budget since the policy was installed.
    pub total_spent_usd: i128,
    /// Token units paid through one-time approvals, outside the budget.
    pub approved_spent: i128,
    /// Number of payments authorized, by budget or by approval.
    pub payments: u32,
}

/// The lead's permission for a single payment that the budget would refuse.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub payee: Address,
    /// The exact amount this approval covers, in token units.
    pub amount: i128,
    /// Last ledger on which the approval can be used.
    pub valid_until: u32,
}

/// Everything the policy knows about one agent rule of one account.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Budget {
    /// The only token contract the agent may move; taken from the rule.
    pub token: Address,
    pub token_decimals: u32,
    pub oracle_decimals: u32,
    pub params: BudgetParams,
    pub usage: Usage,
    pub approvals: Vec<Approval>,
    pub frozen: bool,
}

/// How a payment was authorized.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// It fit the budget.
    Budget,
    /// It used up a one-time approval.
    Approval,
}

/// Answer of [`crate::StipendPolicy::quote`].
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Quote {
    pub route: Route,
    /// USD value of the payment at the current oracle price, or zero when an
    /// approval covers it and no price was needed.
    pub usd: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Budget of one context rule of one smart account.
    Budget(Address, u32),
    /// Ids of the rules of one smart account that carry this policy.
    Rules(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The policy is not installed for this account and rule.
    NotInstalled = 1,
    /// The lead has frozen the agent.
    Frozen = 2,
    /// The agent's rule is past its `valid_until` ledger.
    Expired = 3,
    /// The agent tried to authorize something other than a plain transfer of
    /// the budget's token out of the account.
    ContextNotAllowed = 4,
    /// The vendor is not on the allowlist and no approval covers the payment.
    PayeeNotAllowed = 5,
    /// The payment is worth more than the per-call limit.
    OverPerCallLimit = 6,
    /// The payment would exceed the budget for the current period.
    OverPeriodLimit = 7,
    /// Amounts must be positive.
    InvalidAmount = 8,
    /// The budget parameters or the approval are malformed.
    InvalidParams = 9,
    /// The agent already has the maximum number of pending approvals.
    TooManyApprovals = 10,
    /// A running total would overflow.
    Overflow = 11,
    /// The oracle has no price for the token.
    PriceUnavailable = 12,
    /// The oracle's latest price is older than the budget accepts.
    StalePrice = 13,
    /// Not every signer of the agent's rule signed.
    SignerMissing = 14,
    /// The policy is already installed for this account and rule.
    AlreadyInstalled = 15,
    /// The account already has the maximum number of rules with this policy.
    TooManyRules = 16,
}
