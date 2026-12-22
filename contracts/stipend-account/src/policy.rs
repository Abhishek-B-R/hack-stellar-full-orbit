//! The spending rules, kept free of storage and authorization so that they
//! can be tested in isolation and reused by the read-only `quote`.

use soroban_sdk::Address;

use crate::types::{Agent, Error, Route};

/// Decides whether `agent` may pay `amount` to `payee` on ledger `now`, and
/// if so records the payment in `agent`.
///
/// The standing policy is tried first. A payment the policy rejects because
/// of its payee or its size can still go through when the owner has left a
/// matching one-time approval, which is then consumed. Approved payments are
/// recorded separately and use up neither the period nor the lifetime
/// budget, since the owner signed off on each of them individually.
///
/// On error `agent` is left untouched.
pub fn authorize(
    agent: &mut Agent,
    now: u32,
    payee: &Address,
    amount: i128,
) -> Result<Route, Error> {
    if agent.frozen {
        return Err(Error::AgentFrozen);
    }
    if now > agent.policy.valid_until {
        return Err(Error::AgentExpired);
    }
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }

    match check_policy(agent, now, payee, amount) {
        Ok(period_spent) => {
            let total_spent = add(agent.usage.total_spent, amount)?;
            let payments = agent.usage.payments.checked_add(1).ok_or(Error::Overflow)?;
            if period_elapsed(agent, now) {
                agent.usage.period_start = now;
            }
            agent.usage.period_spent = period_spent;
            agent.usage.total_spent = total_spent;
            agent.usage.payments = payments;
            Ok(Route::Policy)
        }
        Err(policy_error) => {
            let index = find_approval(agent, now, payee, amount).ok_or(policy_error)?;
            let approved_spent = add(agent.usage.approved_spent, amount)?;
            let payments = agent.usage.payments.checked_add(1).ok_or(Error::Overflow)?;
            agent.approvals.remove(index);
            agent.usage.approved_spent = approved_spent;
            agent.usage.payments = payments;
            Ok(Route::Approval)
        }
    }
}

/// Checks the standing policy and returns what `period_spent` would become.
fn check_policy(agent: &Agent, now: u32, payee: &Address, amount: i128) -> Result<i128, Error> {
    let policy = &agent.policy;
    if !policy.payees.contains(payee) {
        return Err(Error::PayeeNotAllowed);
    }
    if amount > policy.per_call_limit {
        return Err(Error::OverPerCallLimit);
    }
    let spent_this_period = if period_elapsed(agent, now) {
        0
    } else {
        agent.usage.period_spent
    };
    let period_spent = add(spent_this_period, amount)?;
    if period_spent > policy.period_limit {
        return Err(Error::OverPeriodLimit);
    }
    if add(agent.usage.total_spent, amount)? > policy.total_limit {
        return Err(Error::OverTotalLimit);
    }
    Ok(period_spent)
}

/// A period is over once `period_ledgers` ledgers have passed since it started.
fn period_elapsed(agent: &Agent, now: u32) -> bool {
    now.saturating_sub(agent.usage.period_start) >= agent.policy.period_ledgers
}

/// Index of the first live approval that covers the payment.
fn find_approval(agent: &Agent, now: u32, payee: &Address, amount: i128) -> Option<u32> {
    agent
        .approvals
        .iter()
        .position(|a| a.payee == *payee && amount <= a.amount && now <= a.valid_until)
        .map(|index| index as u32)
}

fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::Overflow)
}
