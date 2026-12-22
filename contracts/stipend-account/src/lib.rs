//! # Stipend account
//!
//! A Soroban smart account that holds an owner's funds and lets AI agents
//! spend them within limits the owner sets.
//!
//! * The **owner** is any Stellar address. It registers agent keys, sets
//!   their policies, freezes or removes them, grants one-time approvals and
//!   withdraws funds. Owner functions are authorized by the owner address
//!   itself, so the owner can be a keypair, a multisig or another smart wallet.
//! * An **agent** is an ed25519 session key. It can do exactly one thing:
//!   authorize a token `transfer` out of this account, and only when the
//!   transfer fits its policy or a pending approval. That is what an x402
//!   `exact` payment on Stellar needs, so an agent can pay x402 invoices
//!   while being unable to do anything else with the funds.
//!
//! ## Why the payment path looks the way it does
//!
//! `__check_auth` runs inside every payment, so its cost is paid on every API
//! call the agent makes. Three rules keep that cost flat and small:
//!
//! 1. All state for an agent lives in one ledger entry and a payment only
//!    rewrites fixed-size counters, so the entry never grows and no rent is
//!    due.
//! 2. TTLs are extended only in owner functions, never while paying.
//! 3. No events are emitted while paying. Besides the fee, x402 facilitators
//!    reject a payment whose simulation shows any contract event other than
//!    the token transfer.

#![no_std]

mod policy;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contractevent, contractimpl,
    crypto::Hash,
    symbol_short, token, Address, BytesN, Env, String, Symbol, TryFromVal, Vec,
};

pub use types::{
    Agent, Approval, DataKey, Error, Policy, Route, Signature, Usage, MAX_AGENTS, MAX_APPROVALS,
    MAX_LABEL_LEN, MAX_PAYEES,
};

const TRANSFER: Symbol = symbol_short!("transfer");

/// Emitted when the owner registers an agent or replaces its policy.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentSet {
    #[topic]
    pub key: BytesN<32>,
    pub policy: Policy,
}

/// Emitted when the owner removes an agent.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentRemoved {
    #[topic]
    pub key: BytesN<32>,
}

/// Emitted when the owner freezes or unfreezes an agent.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentFrozen {
    #[topic]
    pub key: BytesN<32>,
    pub frozen: bool,
}

/// Emitted when the owner grants a one-time approval.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovalGranted {
    #[topic]
    pub key: BytesN<32>,
    pub approval: Approval,
}

/// Emitted when the owner withdraws funds.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Withdrawn {
    #[topic]
    pub token: Address,
    pub to: Address,
    pub amount: i128,
}

/// Emitted when ownership moves to another address.
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerChanged {
    pub owner: Address,
}

#[contract]
pub struct StipendAccount;

#[contractimpl]
impl StipendAccount {
    /// Creates an account controlled by `owner`.
    pub fn __constructor(e: Env, owner: Address) {
        e.storage().instance().set(&DataKey::Owner, &owner);
    }

    /// The address that controls this account.
    pub fn owner(e: Env) -> Address {
        read_owner(&e)
    }

    /// Hands the account to a new owner. Both the current and the new owner
    /// must sign, so ownership cannot be sent to an address nobody controls.
    pub fn set_owner(e: Env, new_owner: Address) {
        read_owner(&e).require_auth();
        new_owner.require_auth();
        e.storage().instance().set(&DataKey::Owner, &new_owner);
        OwnerChanged { owner: new_owner }.publish(&e);
    }

    /// Registers the agent `key` with `policy`, or replaces the policy of an
    /// existing agent. Replacing a policy keeps the agent's usage, pending
    /// approvals and frozen state, so tightening a limit cannot be used to
    /// reset what was already spent.
    pub fn set_agent(e: Env, key: BytesN<32>, label: String, policy: Policy) -> Result<(), Error> {
        read_owner(&e).require_auth();
        validate_policy(&e, &label, &policy)?;

        let storage_key = DataKey::Agent(key.clone());
        let agent = match read_agent(&e, &key) {
            Some(existing) => Agent {
                label,
                policy: policy.clone(),
                ..existing
            },
            None => {
                let mut keys = read_agent_keys(&e);
                if keys.len() >= MAX_AGENTS {
                    return Err(Error::TooManyAgents);
                }
                keys.push_back(key.clone());
                e.storage().instance().set(&DataKey::AgentKeys, &keys);
                Agent {
                    label,
                    policy: policy.clone(),
                    usage: Usage {
                        period_start: e.ledger().sequence(),
                        period_spent: 0,
                        total_spent: 0,
                        approved_spent: 0,
                        payments: 0,
                    },
                    approvals: Vec::new(&e),
                    frozen: false,
                }
            }
        };
        e.storage().persistent().set(&storage_key, &agent);
        keep_alive_until(&e, &storage_key, policy.valid_until);

        AgentSet { key, policy }.publish(&e);
        Ok(())
    }

    /// Removes an agent. Its key stops working immediately.
    pub fn remove_agent(e: Env, key: BytesN<32>) -> Result<(), Error> {
        read_owner(&e).require_auth();
        if read_agent(&e, &key).is_none() {
            return Err(Error::UnknownAgent);
        }
        e.storage()
            .persistent()
            .remove(&DataKey::Agent(key.clone()));

        let mut keys = read_agent_keys(&e);
        if let Some(index) = keys.first_index_of(&key) {
            keys.remove(index);
        }
        e.storage().instance().set(&DataKey::AgentKeys, &keys);

        AgentRemoved { key }.publish(&e);
        Ok(())
    }

    /// Freezes or unfreezes an agent without touching its policy or usage.
    pub fn set_frozen(e: Env, key: BytesN<32>, frozen: bool) -> Result<(), Error> {
        read_owner(&e).require_auth();
        let mut agent = read_agent(&e, &key).ok_or(Error::UnknownAgent)?;
        agent.frozen = frozen;
        e.storage()
            .persistent()
            .set(&DataKey::Agent(key.clone()), &agent);
        AgentFrozen { key, frozen }.publish(&e);
        Ok(())
    }

    /// Lets the agent make one payment of up to `amount` to `payee` before
    /// ledger `valid_until`, even if the policy would reject it. The approval
    /// is consumed by the first payment that uses it.
    pub fn approve(
        e: Env,
        key: BytesN<32>,
        payee: Address,
        amount: i128,
        valid_until: u32,
    ) -> Result<(), Error> {
        read_owner(&e).require_auth();
        let now = e.ledger().sequence();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if valid_until < now {
            return Err(Error::InvalidPolicy);
        }
        let mut agent = read_agent(&e, &key).ok_or(Error::UnknownAgent)?;

        // Drop approvals that can no longer be used so they do not hold a slot.
        let mut approvals = Vec::new(&e);
        for approval in agent.approvals.iter() {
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
        agent.approvals = approvals;
        e.storage()
            .persistent()
            .set(&DataKey::Agent(key.clone()), &agent);

        ApprovalGranted { key, approval }.publish(&e);
        Ok(())
    }

    /// Moves `amount` of `token` out of the account to `to`.
    pub fn withdraw(e: Env, token: Address, to: Address, amount: i128) -> Result<(), Error> {
        read_owner(&e).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        token::TokenClient::new(&e, &token).transfer(&e.current_contract_address(), &to, &amount);
        Withdrawn { token, to, amount }.publish(&e);
        Ok(())
    }

    /// The agent registered under `key`, if any.
    pub fn agent(e: Env, key: BytesN<32>) -> Option<Agent> {
        read_agent(&e, &key)
    }

    /// Keys of all registered agents, oldest first.
    pub fn agent_keys(e: Env) -> Vec<BytesN<32>> {
        read_agent_keys(&e)
    }

    /// Tells whether the agent could pay `amount` of `token` to `payee` right
    /// now, without paying. Clients call this through simulation to explain a
    /// refusal before they sign anything.
    pub fn quote(
        e: Env,
        key: BytesN<32>,
        token: Address,
        payee: Address,
        amount: i128,
    ) -> Result<Route, Error> {
        let mut agent = read_agent(&e, &key).ok_or(Error::UnknownAgent)?;
        if token != agent.policy.token {
            return Err(Error::TokenNotAllowed);
        }
        policy::authorize(&mut agent, e.ledger().sequence(), &payee, amount)
    }
}

#[contractimpl]
impl CustomAccountInterface for StipendAccount {
    type Error = Error;
    type Signature = Signature;

    /// Called by the host whenever something requires this account's
    /// authorization. Only agent keys sign as the account, and only for
    /// token transfers that their policy or an approval allows.
    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        // Traps on a bad signature, which fails the authorization.
        e.crypto().ed25519_verify(
            &signature.public_key,
            &signature_payload.into(),
            &signature.signature,
        );

        let storage_key = DataKey::Agent(signature.public_key.clone());
        let mut agent: Agent = e
            .storage()
            .persistent()
            .get(&storage_key)
            .ok_or(Error::UnknownAgent)?;

        if auth_contexts.is_empty() {
            return Err(Error::ContextNotAllowed);
        }
        let now = e.ledger().sequence();
        for context in auth_contexts.iter() {
            let (payee, amount) = transfer_from_context(&e, &agent.policy, &context)?;
            policy::authorize(&mut agent, now, &payee, amount)?;
        }

        e.storage().persistent().set(&storage_key, &agent);
        Ok(())
    }
}

/// Extracts payee and amount from an authorization context, rejecting
/// everything that is not `token.transfer(this_account, payee, amount)`.
///
/// Limiting agents to `transfer` matters: `approve` would let an agent hand
/// out an allowance that is spent later outside any budget, and `burn` would
/// destroy funds.
fn transfer_from_context(
    e: &Env,
    policy: &Policy,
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
    if *contract != policy.token {
        return Err(Error::TokenNotAllowed);
    }
    if *fn_name != TRANSFER || args.len() != 3 {
        return Err(Error::ContextNotAllowed);
    }
    let from = address_arg(e, args, 0)?;
    if from != e.current_contract_address() {
        return Err(Error::ContextNotAllowed);
    }
    let payee = address_arg(e, args, 1)?;
    let amount = args
        .get(2)
        .and_then(|value| i128::try_from_val(e, &value).ok())
        .ok_or(Error::ContextNotAllowed)?;
    Ok((payee, amount))
}

fn address_arg(e: &Env, args: &Vec<soroban_sdk::Val>, index: u32) -> Result<Address, Error> {
    args.get(index)
        .and_then(|value| Address::try_from_val(e, &value).ok())
        .ok_or(Error::ContextNotAllowed)
}

fn validate_policy(e: &Env, label: &String, policy: &Policy) -> Result<(), Error> {
    let limits_ok = policy.per_call_limit > 0
        && policy.period_limit >= policy.per_call_limit
        && policy.total_limit >= policy.period_limit;
    let valid = limits_ok
        && policy.period_ledgers > 0
        && policy.valid_until >= e.ledger().sequence()
        && policy.payees.len() <= MAX_PAYEES
        && label.len() <= MAX_LABEL_LEN;
    if valid {
        Ok(())
    } else {
        Err(Error::InvalidPolicy)
    }
}

fn read_owner(e: &Env) -> Address {
    e.storage()
        .instance()
        .get(&DataKey::Owner)
        .expect("constructor sets the owner")
}

fn read_agent(e: &Env, key: &BytesN<32>) -> Option<Agent> {
    e.storage().persistent().get(&DataKey::Agent(key.clone()))
}

fn read_agent_keys(e: &Env) -> Vec<BytesN<32>> {
    e.storage()
        .instance()
        .get(&DataKey::AgentKeys)
        .unwrap_or_else(|| Vec::new(e))
}

/// Makes sure the agent entry and the contract instance stay live until
/// ledger `until`, capped at the network maximum. Rent is paid here, by the
/// owner, so that payments never have to extend anything.
fn keep_alive_until(e: &Env, agent_key: &DataKey, until: u32) {
    let ledgers = until
        .saturating_sub(e.ledger().sequence())
        .min(e.storage().max_ttl());
    if ledgers == 0 {
        return;
    }
    e.storage()
        .persistent()
        .extend_ttl(agent_key, ledgers, ledgers);
    e.storage().instance().extend_ttl(ledgers, ledgers);
}
