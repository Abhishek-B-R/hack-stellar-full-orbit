//! Data types stored by the account and exchanged with clients.

use soroban_sdk::{contracterror, contracttype, Address, BytesN, String, Vec};

/// Most agents one account can hold. Keeps the agent index, which lives in
/// instance storage, small and bounded.
pub const MAX_AGENTS: u32 = 32;
/// Most payees one policy can allow.
pub const MAX_PAYEES: u32 = 16;
/// Most one-time approvals that can be pending for one agent.
pub const MAX_APPROVALS: u32 = 8;
/// Longest agent label, in bytes.
pub const MAX_LABEL_LEN: u32 = 32;

/// What an agent key is allowed to spend. Set by the owner, never by the agent.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Policy {
    /// The only token contract the agent may move.
    pub token: Address,
    /// Payees the agent may pay without asking. Empty means every payment
    /// needs a one-time approval.
    pub payees: Vec<Address>,
    /// Largest single payment, in token units.
    pub per_call_limit: i128,
    /// Most the agent may spend inside one period.
    pub period_limit: i128,
    /// Length of a period in ledgers. A period starts with the first payment
    /// after the previous one ended.
    pub period_ledgers: u32,
    /// Most the agent may spend under this policy over its whole life.
    pub total_limit: i128,
    /// Last ledger on which the key is valid.
    pub valid_until: u32,
}

/// Running totals for one agent. Every field has a fixed encoded size, so
/// recording a payment never changes the size of the ledger entry.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Usage {
    /// Ledger on which the current period started.
    pub period_start: u32,
    /// Spent under the policy in the current period.
    pub period_spent: i128,
    /// Spent under the policy in total. Compared against `total_limit`.
    pub total_spent: i128,
    /// Spent through one-time approvals. Tracked for the record only: the
    /// owner agreed to each of these payments, so they use up no budget.
    pub approved_spent: i128,
    /// Number of payments made, of either kind.
    pub payments: u32,
}

/// Owner consent to one payment that the policy would reject.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Approval {
    pub payee: Address,
    /// Largest amount the approval covers.
    pub amount: i128,
    /// Last ledger on which the approval can be used.
    pub valid_until: u32,
}

/// Everything the account knows about one agent key.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Agent {
    /// Human readable name shown in the owner console.
    pub label: String,
    pub policy: Policy,
    pub usage: Usage,
    pub approvals: Vec<Approval>,
    /// A frozen agent cannot pay, whatever its policy says.
    pub frozen: bool,
}

/// The signature an agent attaches to an authorization entry.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Signature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// How a payment was authorized.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// Inside the standing policy.
    Policy,
    /// Covered by a one-time approval.
    Approval,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    /// Ordered list of registered agent keys, for enumeration.
    AgentKeys,
    Agent(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The signing key is not a registered agent.
    UnknownAgent = 1,
    /// The owner froze this agent.
    AgentFrozen = 2,
    /// The agent key is past its `valid_until` ledger.
    AgentExpired = 3,
    /// The authorized call is not a plain token `transfer` from this account.
    ContextNotAllowed = 4,
    /// The call targets a token other than the one in the policy.
    TokenNotAllowed = 5,
    /// The payee is not on the allowlist and no approval covers the payment.
    PayeeNotAllowed = 6,
    /// The amount is above the per-call limit and no approval covers it.
    OverPerCallLimit = 7,
    /// The payment would exceed the budget for the current period.
    OverPeriodLimit = 8,
    /// The payment would exceed the lifetime budget.
    OverTotalLimit = 9,
    /// Amounts must be positive.
    InvalidAmount = 10,
    /// The policy or approval is malformed.
    InvalidPolicy = 11,
    /// The account already holds the maximum number of agents.
    TooManyAgents = 12,
    /// The agent already has the maximum number of pending approvals.
    TooManyApprovals = 13,
    /// A running total would overflow.
    Overflow = 14,
}
