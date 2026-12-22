//! # Stipend budget policy
//!
//! A policy for OpenZeppelin smart accounts that turns a context rule into an
//! expense account for an AI agent: a vendor allowlist, a per-call cap and a
//! budget per period, all in US dollars, priced through a Reflector oracle.
//!
//! The lead of a team account attaches this policy to a rule that is scoped
//! to one token contract and signed by the agent's session key. From then on
//! the account calls [`Policy::enforce`] inside `__check_auth` for everything
//! that key tries to authorize. The policy lets exactly one thing through: a
//! `transfer` of that token out of the account that fits the budget or uses
//! up a one-time approval from the lead. That is what an x402 `exact`
//! payment on Stellar needs, so an agent can pay x402 invoices while being
//! unable to do anything else with the funds.
//!
//! One policy contract serves any number of accounts and rules. State is
//! keyed by `(smart account, rule id)` and only the account itself can change
//! its own entries.
//!
//! ## Why the payment path looks the way it does
//!
//! `enforce` runs inside every payment, so its cost is paid on every API call
//! the agent makes:
//!
//! 1. All state for a rule lives in one ledger entry and a payment only
//!    rewrites fixed-size counters, so the entry never grows.
//! 2. TTLs are extended in the lead's functions, never while paying.
//! 3. No events are emitted while paying. x402 facilitators reject a payment
//!    whose simulation shows any contract event other than the token
//!    transfer. The transfer event itself is the audit record of a payment.

#![no_std]

mod rules;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractclient, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, token, Address, Env, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, ContextRuleType, Signer},
};

pub use rules::usd_value;
pub use types::{
    Approval, Budget, BudgetParams, DataKey, Error, Quote, Route, Usage, MAX_APPROVALS,
    MAX_DECIMALS, MAX_PAYEES, MAX_RULES, USD_DECIMALS,
};

const TRANSFER: Symbol = symbol_short!("transfer");

/// Longest lifetime, in ledgers, the policy prepays for a budget: about 90
/// days. Keys can live longer; anyone can extend the entries again later.
pub const MAX_PREPAID_LEDGERS: u32 = 90 * 17_280;

/// How Reflector names an asset: a Stellar asset contract or a ticker.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OracleAsset {
    Stellar(Address),
    Other(Symbol),
}

/// A price as Reflector reports it.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PriceData {
    /// Price in the oracle's base asset (USD), scaled by its `decimals`.
    pub price: i128,
    /// Unix time of the observation, in seconds.
    pub timestamp: u64,
}

/// The part of the Reflector price feed interface (SEP-40) the policy uses.
#[contractclient(name = "OracleClient")]
pub trait Oracle {
    fn lastprice(e: Env, asset: OracleAsset) -> Option<PriceData>;
    fn decimals(e: Env) -> u32;
}

/// The part of the smart account interface the policy reads.
#[contractclient(name = "AccountClient")]
pub trait Account {
    fn get_context_rule(e: Env, context_rule_id: u32) -> ContextRule;
}

/// Emitted when the policy is attached to an agent rule.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BudgetInstalled {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub token: Address,
    pub params: BudgetParams,
}

/// Emitted when the lead replaces the parameters of a budget.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BudgetChanged {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub params: BudgetParams,
}

/// Emitted when the policy is removed from an agent rule.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BudgetUninstalled {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
}

/// Emitted when the lead freezes or unfreezes an agent.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentFrozen {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub frozen: bool,
}

/// Emitted when the lead grants a one-time approval.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovalGranted {
    #[topic]
    pub smart_account: Address,
    #[topic]
    pub context_rule_id: u32,
    pub approval: Approval,
}

#[contract]
pub struct StipendPolicy;

#[contractimpl]
impl Policy for StipendPolicy {
    type AccountParams = BudgetParams;

    /// Called by the smart account for every context an agent rule is asked
    /// to authorize. Traps unless the context is a payment the budget or an
    /// approval allows, and records it.
    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        // A rule with policies leaves it to the policy to decide which of its
        // signers must have signed. Here it is all of them: without this check
        // nobody would need the agent's key at all.
        if context_rule.signers.is_empty()
            || authenticated_signers.len() != context_rule.signers.len()
        {
            panic_with_error!(e, Error::SignerMissing)
        }

        let key = DataKey::Budget(smart_account.clone(), context_rule.id);
        let mut budget = read_budget(e, &key).unwrap_or_else(|error| panic_with_error!(e, error));

        let (payee, amount) = transfer_from_context(e, &budget.token, &smart_account, &context)
            .unwrap_or_else(|error| panic_with_error!(e, error));
        let now = e.ledger().sequence();
        let view = budget_view(&budget);
        if let Err(error) = rules::authorize(&mut budget, now, &payee, amount, || {
            price_in_usd(e, &view, amount)
        }) {
            panic_with_error!(e, error)
        }

        e.storage().persistent().set(&key, &budget);
    }

    /// Called by the smart account when the lead attaches the policy to a
    /// rule. The rule must be scoped to the token contract the agent will
    /// spend and must have at least one signer.
    fn install(
        e: &Env,
        install_params: BudgetParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();

        let ContextRuleType::CallContract(token) = context_rule.context_type.clone() else {
            panic_with_error!(e, Error::InvalidParams)
        };
        if context_rule.signers.is_empty() {
            panic_with_error!(e, Error::InvalidParams)
        }
        validate_params(e, &install_params);

        let key = DataKey::Budget(smart_account.clone(), context_rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, Error::AlreadyInstalled)
        }

        let token_decimals = token::TokenClient::new(e, &token).decimals();
        let oracle_decimals = OracleClient::new(e, &install_params.oracle).decimals();
        if token_decimals > MAX_DECIMALS || oracle_decimals > MAX_DECIMALS {
            panic_with_error!(e, Error::InvalidParams)
        }

        let rules_key = DataKey::Rules(smart_account.clone());
        let mut rule_ids = read_rule_ids(e, &smart_account);
        if rule_ids.len() >= MAX_RULES {
            panic_with_error!(e, Error::TooManyRules)
        }
        rule_ids.push_back(context_rule.id);
        e.storage().persistent().set(&rules_key, &rule_ids);

        let budget = Budget {
            token: token.clone(),
            token_decimals,
            oracle_decimals,
            params: install_params.clone(),
            usage: Usage {
                period_start: e.ledger().sequence(),
                period_spent_usd: 0,
                total_spent_usd: 0,
                approved_spent: 0,
                payments: 0,
            },
            approvals: Vec::new(e),
            frozen: false,
        };
        e.storage().persistent().set(&key, &budget);
        keep_alive(e, &key, &rules_key, context_rule.valid_until);

        BudgetInstalled {
            smart_account,
            context_rule_id: context_rule.id,
            token,
            params: install_params,
        }
        .publish(e);
    }

    /// Called by the smart account when the policy or the whole rule is
    /// removed. The agent's budget and pending approvals are deleted.
    fn uninstall(e: &Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();

        let key = DataKey::Budget(smart_account.clone(), context_rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(e, Error::NotInstalled)
        }
        e.storage().persistent().remove(&key);

        let mut rule_ids = read_rule_ids(e, &smart_account);
        if let Some(index) = rule_ids.first_index_of(context_rule.id) {
            rule_ids.remove(index);
        }
        e.storage()
            .persistent()
            .set(&DataKey::Rules(smart_account.clone()), &rule_ids);

        BudgetUninstalled {
            smart_account,
            context_rule_id: context_rule.id,
        }
        .publish(e);
    }
}

#[contractimpl]
impl StipendPolicy {
    /// Replaces the parameters of an agent's budget. Usage, pending approvals
    /// and the frozen state are kept, so tightening a limit cannot be used to
    /// reset what was already spent.
    pub fn set_params(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
        params: BudgetParams,
    ) -> Result<(), Error> {
        smart_account.require_auth();
        validate_params(&e, &params);
        let key = DataKey::Budget(smart_account.clone(), context_rule_id);
        let mut budget = read_budget(&e, &key)?;

        let oracle_decimals = OracleClient::new(&e, &params.oracle).decimals();
        if oracle_decimals > MAX_DECIMALS {
            return Err(Error::InvalidParams);
        }
        budget.oracle_decimals = oracle_decimals;
        rules::replace_params(&mut budget, e.ledger().sequence(), params.clone());
        e.storage().persistent().set(&key, &budget);
        let valid_until = read_rule(&e, &smart_account, context_rule_id)?.valid_until;
        keep_alive(
            &e,
            &key,
            &DataKey::Rules(smart_account.clone()),
            valid_until,
        );

        BudgetChanged {
            smart_account,
            context_rule_id,
            params,
        }
        .publish(&e);
        Ok(())
    }

    /// Freezes or unfreezes an agent without touching its budget or usage.
    pub fn set_frozen(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
        frozen: bool,
    ) -> Result<(), Error> {
        smart_account.require_auth();
        let key = DataKey::Budget(smart_account.clone(), context_rule_id);
        let mut budget = read_budget(&e, &key)?;
        budget.frozen = frozen;
        e.storage().persistent().set(&key, &budget);

        AgentFrozen {
            smart_account,
            context_rule_id,
            frozen,
        }
        .publish(&e);
        Ok(())
    }

    /// Lets the agent make one payment of exactly `amount` token units to
    /// `payee` before ledger `valid_until`, even if the budget would reject
    /// it. The approval is consumed by the first payment that uses it.
    pub fn approve(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
        payee: Address,
        amount: i128,
        valid_until: u32,
    ) -> Result<(), Error> {
        smart_account.require_auth();
        let now = e.ledger().sequence();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if valid_until < now {
            return Err(Error::InvalidParams);
        }
        let key = DataKey::Budget(smart_account.clone(), context_rule_id);
        let mut budget = read_budget(&e, &key)?;

        // Drop approvals that can no longer be used so they do not hold a slot.
        let mut approvals = Vec::new(&e);
        for approval in budget.approvals.iter() {
            if approval.valid_until >= now {
                approvals.push_back(approval);
            }
        }
        if approvals.len() >= MAX_APPROVALS {
            return Err(Error::TooManyApprovals);
        }
        let approval = Approval {
            payee,
            amount,
            valid_until,
        };
        approvals.push_back(approval.clone());
        budget.approvals = approvals;
        e.storage().persistent().set(&key, &budget);

        ApprovalGranted {
            smart_account,
            context_rule_id,
            approval,
        }
        .publish(&e);
        Ok(())
    }

    /// The budget of one agent rule, if the policy is installed for it.
    pub fn budget(e: Env, smart_account: Address, context_rule_id: u32) -> Option<Budget> {
        e.storage()
            .persistent()
            .get(&DataKey::Budget(smart_account, context_rule_id))
    }

    /// Ids of the rules of `smart_account` that carry this policy, oldest first.
    pub fn rules(e: Env, smart_account: Address) -> Vec<u32> {
        read_rule_ids(&e, &smart_account)
    }

    /// Tells whether the agent could pay `amount` token units to `payee`
    /// right now, without paying. Clients call this through simulation to
    /// explain a refusal before they sign anything.
    pub fn quote(
        e: Env,
        smart_account: Address,
        context_rule_id: u32,
        payee: Address,
        amount: i128,
    ) -> Result<Quote, Error> {
        let key = DataKey::Budget(smart_account.clone(), context_rule_id);
        let mut budget = read_budget(&e, &key)?;

        // The account itself rejects expired rules before the policy runs.
        let rule = read_rule(&e, &smart_account, context_rule_id)?;
        if rule
            .valid_until
            .is_some_and(|valid_until| valid_until < e.ledger().sequence())
        {
            return Err(Error::Expired);
        }

        let view = budget_view(&budget);
        let (route, usd) =
            rules::authorize(&mut budget, e.ledger().sequence(), &payee, amount, || {
                price_in_usd(&e, &view, amount)
            })?;
        Ok(Quote { route, usd })
    }
}

/// What pricing needs from a budget, copied out so the budget itself can be
/// borrowed mutably while the price is fetched.
struct PricingView {
    oracle: Address,
    oracle_asset: Symbol,
    oracle_decimals: u32,
    token_decimals: u32,
    max_price_age: u64,
}

fn budget_view(budget: &Budget) -> PricingView {
    PricingView {
        oracle: budget.params.oracle.clone(),
        oracle_asset: budget.params.oracle_asset.clone(),
        oracle_decimals: budget.oracle_decimals,
        token_decimals: budget.token_decimals,
        max_price_age: budget.params.max_price_age,
    }
}

/// USD value of `amount` token units at the oracle's latest price. Fails
/// closed: without a fresh, positive price nothing fits the budget.
fn price_in_usd(e: &Env, view: &PricingView, amount: i128) -> Result<i128, Error> {
    let asset = OracleAsset::Other(view.oracle_asset.clone());
    let price = OracleClient::new(e, &view.oracle)
        .try_lastprice(&asset)
        .ok()
        .and_then(Result::ok)
        .flatten()
        .ok_or(Error::PriceUnavailable)?;
    if price.price <= 0 {
        return Err(Error::PriceUnavailable);
    }
    let age = e.ledger().timestamp().saturating_sub(price.timestamp);
    if age > view.max_price_age {
        return Err(Error::StalePrice);
    }
    rules::usd_value(
        amount,
        view.token_decimals,
        price.price,
        view.oracle_decimals,
    )
}

/// Extracts payee and amount from an authorization context, rejecting
/// everything that is not `token.transfer(smart_account, payee, amount)`.
///
/// Limiting agents to `transfer` matters: `approve` would let an agent hand
/// out an allowance that is spent later outside any budget, and `burn` would
/// destroy funds.
fn transfer_from_context(
    e: &Env,
    token: &Address,
    smart_account: &Address,
    context: &Context,
) -> Result<(Address, i128), Error> {
    let Context::Contract(ContractContext {
        contract,
        fn_name,
        args,
    }) = context
    else {
        return Err(Error::ContextNotAllowed);
    };
    if contract != token || *fn_name != TRANSFER || args.len() != 3 {
        return Err(Error::ContextNotAllowed);
    }
    let from = address_arg(e, args, 0)?;
    if from != *smart_account {
        return Err(Error::ContextNotAllowed);
    }
    let payee = address_arg(e, args, 1)?;
    let amount = args
        .get(2)
        .and_then(|value| i128::try_from_val(e, &value).ok())
        .ok_or(Error::ContextNotAllowed)?;
    Ok((payee, amount))
}

fn address_arg(e: &Env, args: &Vec<Val>, index: u32) -> Result<Address, Error> {
    args.get(index)
        .and_then(|value| Address::try_from_val(e, &value).ok())
        .ok_or(Error::ContextNotAllowed)
}

fn validate_params(e: &Env, params: &BudgetParams) {
    let valid = params.per_call_usd > 0
        && params.period_usd >= params.per_call_usd
        && params.period_ledgers > 0
        && params.max_price_age > 0
        && params.payees.len() <= MAX_PAYEES;
    if !valid {
        panic_with_error!(e, Error::InvalidParams)
    }
}

fn read_budget(e: &Env, key: &DataKey) -> Result<Budget, Error> {
    e.storage().persistent().get(key).ok_or(Error::NotInstalled)
}

fn read_rule(e: &Env, smart_account: &Address, context_rule_id: u32) -> Result<ContextRule, Error> {
    AccountClient::new(e, smart_account)
        .try_get_context_rule(&context_rule_id)
        .ok()
        .and_then(Result::ok)
        .ok_or(Error::NotInstalled)
}

fn read_rule_ids(e: &Env, smart_account: &Address) -> Vec<u32> {
    e.storage()
        .persistent()
        .get(&DataKey::Rules(smart_account.clone()))
        .unwrap_or_else(|| Vec::new(e))
}

/// Keeps a budget and the account's rule index live until ledger `until`, at
/// most [`MAX_PREPAID_LEDGERS`] ahead. Rent is paid here, by the lead, so that
/// payments never have to extend anything. The contract's own code is shared by
/// every team and far more expensive to keep, so no single lead pays for it.
fn keep_alive(e: &Env, budget_key: &DataKey, rules_key: &DataKey, until: Option<u32>) {
    let max = MAX_PREPAID_LEDGERS.min(e.storage().max_ttl());
    let ledgers = until.map_or(max, |until| {
        until.saturating_sub(e.ledger().sequence()).min(max)
    });
    if ledgers == 0 {
        return;
    }
    e.storage()
        .persistent()
        .extend_ttl(budget_key, ledgers, ledgers);
    e.storage()
        .persistent()
        .extend_ttl(rules_key, ledgers, ledgers);
}
