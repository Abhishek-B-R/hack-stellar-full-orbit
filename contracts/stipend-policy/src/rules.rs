//! The spending rules, kept free of storage, authorization and oracle calls
//! so that they can be tested in isolation and reused by the read-only
//! `quote`.

use soroban_sdk::Address;

use crate::types::{Budget, BudgetParams, Error, Route, MAX_DECIMALS, USD_DECIMALS};

/// Decides whether the agent may pay `amount` token units to `payee` on
/// ledger `now`, and if so records the payment in `budget`.
///
/// `usd_value` prices the payment in USD. It is only called when the vendor
/// is on the allowlist, so an approved payment to anyone else needs no price.
///
/// The standing budget is tried first. A payment it rejects can still go
/// through when the lead has left a matching one-time approval, which is then
/// consumed. Approved payments are recorded separately and do not use up the
/// budget, since the lead signed off on each of them individually.
///
/// Returns the route taken and the USD value charged to the budget (zero for
/// approvals). On error `budget` is left untouched.
pub fn authorize(
    budget: &mut Budget,
    now: u32,
    payee: &Address,
    amount: i128,
    usd_value: impl FnOnce() -> Result<i128, Error>,
) -> Result<(Route, i128), Error> {
    if budget.frozen {
        return Err(Error::Frozen);
    }
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }

    match check_budget(budget, now, payee, usd_value) {
        Ok((usd, period_spent)) => {
            let total_spent = add(budget.usage.total_spent_usd, usd)?;
            let payments = next_payment_count(budget)?;
            // The clock starts with the first payment of a period.
            if period_elapsed(budget, now) || budget.usage.period_spent_usd == 0 {
                budget.usage.period_start = now;
            }
            budget.usage.period_spent_usd = period_spent;
            budget.usage.total_spent_usd = total_spent;
            budget.usage.payments = payments;
            Ok((Route::Budget, usd))
        }
        Err(budget_error) => {
            let index = find_approval(budget, now, payee, amount).ok_or(budget_error)?;
            let approved_spent = add(budget.usage.approved_spent, amount)?;
            let payments = next_payment_count(budget)?;
            budget.approvals.remove(index);
            budget.usage.approved_spent = approved_spent;
            budget.usage.payments = payments;
            Ok((Route::Approval, 0))
        }
    }
}

/// Checks the standing budget. Returns the USD value of the payment and what
/// `period_spent_usd` would become.
fn check_budget(
    budget: &Budget,
    now: u32,
    payee: &Address,
    usd_value: impl FnOnce() -> Result<i128, Error>,
) -> Result<(i128, i128), Error> {
    let params = &budget.params;
    if !params.payees.contains(payee) {
        return Err(Error::PayeeNotAllowed);
    }
    let usd = usd_value()?;
    if usd <= 0 {
        // A positive amount is never free; a zero value means the price is unusable.
        return Err(Error::PriceUnavailable);
    }
    if usd > params.per_call_usd {
        return Err(Error::OverPerCallLimit);
    }
    let spent_this_period = if period_elapsed(budget, now) {
        0
    } else {
        budget.usage.period_spent_usd
    };
    let period_spent = add(spent_this_period, usd)?;
    if period_spent > params.period_usd {
        return Err(Error::OverPeriodLimit);
    }
    Ok((usd, period_spent))
}

/// A period is over once `period_ledgers` ledgers have passed since it started.
fn period_elapsed(budget: &Budget, now: u32) -> bool {
    now.saturating_sub(budget.usage.period_start) >= budget.params.period_ledgers
}

/// Changes the parameters of a budget without rewriting what was spent.
///
/// A period that is over under the old parameters is closed first, so a longer
/// one cannot bring its spending back. If the length changes in the middle of
/// a period, the period starts over with its spending kept, so a shorter one
/// cannot hand out a fresh budget early.
pub fn replace_params(budget: &mut Budget, now: u32, params: BudgetParams) {
    if period_elapsed(budget, now) {
        budget.usage.period_start = now;
        budget.usage.period_spent_usd = 0;
    } else if params.period_ledgers != budget.params.period_ledgers {
        budget.usage.period_start = now;
    }
    budget.params = params;
}

/// Index of the first live approval for exactly this payment. The amount has to
/// match: a smaller payment must not use up an approval meant for a larger one.
fn find_approval(budget: &Budget, now: u32, payee: &Address, amount: i128) -> Option<u32> {
    budget
        .approvals
        .iter()
        .position(|a| a.payee == *payee && amount == a.amount && now <= a.valid_until)
        .map(|index| index as u32)
}

fn next_payment_count(budget: &Budget) -> Result<u32, Error> {
    budget.usage.payments.checked_add(1).ok_or(Error::Overflow)
}

fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::Overflow)
}

/// USD value, with [`USD_DECIMALS`] decimals, of `amount` token units at
/// `price` USD per whole token. Rounds up, so rounding can never let an agent
/// spend more than its budget.
pub fn usd_value(
    amount: i128,
    token_decimals: u32,
    price: i128,
    oracle_decimals: u32,
) -> Result<i128, Error> {
    if amount <= 0 || price <= 0 {
        return Err(Error::PriceUnavailable);
    }
    if token_decimals > MAX_DECIMALS || oracle_decimals > MAX_DECIMALS {
        return Err(Error::InvalidParams);
    }
    // usd = amount * price * 10^USD_DECIMALS / 10^(token_decimals + oracle_decimals).
    // The powers of ten are folded into one factor first so that the
    // intermediate product stays as small as possible.
    let product = amount.checked_mul(price).ok_or(Error::Overflow)?;
    let scale = token_decimals + oracle_decimals;
    if scale <= USD_DECIMALS {
        return product
            .checked_mul(pow10(USD_DECIMALS - scale))
            .ok_or(Error::Overflow);
    }
    let divisor = pow10(scale - USD_DECIMALS);
    let quotient = product / divisor;
    if product % divisor == 0 {
        Ok(quotient)
    } else {
        quotient.checked_add(1).ok_or(Error::Overflow)
    }
}

/// `10^exponent`; callers keep the exponent at or below `2 * MAX_DECIMALS`,
/// which fits an `i128`.
fn pow10(exponent: u32) -> i128 {
    10i128.pow(exponent)
}
