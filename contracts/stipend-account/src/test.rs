#![cfg(test)]

extern crate std;

use ed25519_dalek::{Signer as _, SigningKey};
use soroban_sdk::{
    auth::{Context, ContractContext, ContractExecutable, CreateContractHostFnContext},
    symbol_short,
    testutils::{
        storage::Persistent as _, Address as _, BytesN as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, IntoVal, String, Symbol, Val, Vec,
};

use crate::{
    Agent, Approval, DataKey, Error, Policy, Route, Signature, StipendAccount,
    StipendAccountClient, MAX_AGENTS, MAX_APPROVALS, MAX_PAYEES,
};

const START_LEDGER: u32 = 1_000;
const DAY: u32 = 17_280;
/// One USDC in the 7 decimal units Stellar assets use.
const UNIT: i128 = 10_000_000;

struct Fixture {
    e: Env,
    account: StipendAccountClient<'static>,
    owner: Address,
    token: Address,
    merchant: Address,
    agent: SigningKey,
}

impl Fixture {
    fn new() -> Self {
        let e = Env::default();
        e.ledger().set_sequence_number(START_LEDGER);
        let owner = Address::generate(&e);
        let issuer = Address::generate(&e);
        let token = e.register_stellar_asset_contract_v2(issuer).address();
        let id = e.register(StipendAccount, (owner.clone(),));
        let account = StipendAccountClient::new(&e, &id);
        e.mock_all_auths();
        StellarAssetClient::new(&e, &token).mint(&id, &(100 * UNIT));
        Self {
            account,
            owner,
            token,
            merchant: Address::generate(&e),
            agent: SigningKey::from_bytes(&[7; 32]),
            e,
        }
    }

    fn key(&self) -> BytesN<32> {
        key_of(&self.e, &self.agent)
    }

    /// 0.5 per call, 2 per day, 5 in total, one allowed merchant, valid for a week.
    fn policy(&self) -> Policy {
        Policy {
            token: self.token.clone(),
            payees: vec![&self.e, self.merchant.clone()],
            per_call_limit: UNIT / 2,
            period_limit: 2 * UNIT,
            period_ledgers: DAY,
            total_limit: 5 * UNIT,
            valid_until: START_LEDGER + 7 * DAY,
        }
    }

    fn register_agent(&self) {
        self.account.set_agent(
            &self.key(),
            &String::from_str(&self.e, "research-bot"),
            &self.policy(),
        );
    }

    fn agent_state(&self) -> Agent {
        self.account
            .agent(&self.key())
            .expect("agent is registered")
    }

    fn transfer_context(&self, token: &Address, payee: &Address, amount: i128) -> Context {
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: symbol_short!("transfer"),
            args: (self.account.address.clone(), payee.clone(), amount).into_val(&self.e),
        })
    }

    /// Runs `__check_auth` the way the host would for the given contexts.
    fn check_auth(&self, signer: &SigningKey, contexts: Vec<Context>) -> Result<(), Error> {
        let payload = BytesN::<32>::random(&self.e);
        let signature = Signature {
            public_key: key_of(&self.e, signer),
            signature: BytesN::from_array(&self.e, &signer.sign(&payload.to_array()).to_bytes()),
        };
        self.e
            .try_invoke_contract_check_auth::<Error>(
                &self.account.address,
                &payload,
                signature.into_val(&self.e),
                &contexts,
            )
            .map_err(|error| error.expect("a contract error, not a host error"))
    }

    fn pay(&self, payee: &Address, amount: i128) -> Result<(), Error> {
        let context = self.transfer_context(&self.token, payee, amount);
        self.check_auth(&self.agent, vec![&self.e, context])
    }

    fn advance(&self, ledgers: u32) {
        let now = self.e.ledger().sequence();
        self.e.ledger().set_sequence_number(now + ledgers);
    }
}

fn key_of(e: &Env, signer: &SigningKey) -> BytesN<32> {
    BytesN::from_array(e, &signer.verifying_key().to_bytes())
}

// ---------------------------------------------------------------------------
// Paying inside the policy
// ---------------------------------------------------------------------------

#[test]
fn payment_inside_policy_is_authorized_and_recorded() {
    let f = Fixture::new();
    f.register_agent();

    assert_eq!(f.pay(&f.merchant, UNIT / 4), Ok(()));

    let usage = f.agent_state().usage;
    assert_eq!(usage.period_spent, UNIT / 4);
    assert_eq!(usage.total_spent, UNIT / 4);
    assert_eq!(usage.payments, 1);
}

#[test]
fn payment_at_exactly_the_per_call_limit_is_allowed() {
    let f = Fixture::new();
    f.register_agent();
    assert_eq!(f.pay(&f.merchant, UNIT / 2), Ok(()));
}

#[test]
fn recording_a_payment_does_not_change_the_entry_size() {
    use soroban_sdk::xdr::ToXdr;
    let f = Fixture::new();
    f.register_agent();
    let before = f.agent_state().to_xdr(&f.e).len();
    f.pay(&f.merchant, UNIT / 4).unwrap();
    f.pay(&f.merchant, UNIT / 2).unwrap();
    assert_eq!(f.agent_state().to_xdr(&f.e).len(), before);
}

#[test]
fn payment_emits_no_events() {
    use soroban_sdk::testutils::Events as _;
    let f = Fixture::new();
    f.register_agent();
    // Reading events returns those of the last invocation only.
    f.pay(&f.merchant, UNIT / 4).unwrap();
    assert_eq!(f.e.events().all().events().len(), 0);
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

#[test]
fn unknown_key_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    let stranger = SigningKey::from_bytes(&[9; 32]);
    let context = f.transfer_context(&f.token, &f.merchant, 1);
    assert_eq!(
        f.check_auth(&stranger, vec![&f.e, context]),
        Err(Error::UnknownAgent)
    );
}

#[test]
fn forged_signature_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    let payload = BytesN::<32>::random(&f.e);
    let stranger = SigningKey::from_bytes(&[9; 32]);
    // Claims to be the agent but is signed by somebody else.
    let signature = Signature {
        public_key: f.key(),
        signature: BytesN::from_array(&f.e, &stranger.sign(&payload.to_array()).to_bytes()),
    };
    let context = f.transfer_context(&f.token, &f.merchant, 1);
    let result = f.e.try_invoke_contract_check_auth::<Error>(
        &f.account.address,
        &payload,
        signature.into_val(&f.e),
        &vec![&f.e, context],
    );
    assert!(matches!(result, Err(Err(_))), "expected a host error");
    assert_eq!(f.agent_state().usage.payments, 0);
}

#[test]
fn payee_outside_the_allowlist_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    let other = Address::generate(&f.e);
    assert_eq!(f.pay(&other, 1), Err(Error::PayeeNotAllowed));
}

#[test]
fn amount_above_the_per_call_limit_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    assert_eq!(
        f.pay(&f.merchant, UNIT / 2 + 1),
        Err(Error::OverPerCallLimit)
    );
}

#[test]
fn zero_and_negative_amounts_are_refused() {
    let f = Fixture::new();
    f.register_agent();
    assert_eq!(f.pay(&f.merchant, 0), Err(Error::InvalidAmount));
    assert_eq!(f.pay(&f.merchant, -1), Err(Error::InvalidAmount));
}

#[test]
fn period_budget_is_enforced_and_resets() {
    let f = Fixture::new();
    f.register_agent();
    for _ in 0..4 {
        f.pay(&f.merchant, UNIT / 2).unwrap();
    }
    assert_eq!(f.pay(&f.merchant, 1), Err(Error::OverPeriodLimit));

    // One ledger short of a full period: still the same period.
    f.advance(DAY - 1);
    assert_eq!(f.pay(&f.merchant, 1), Err(Error::OverPeriodLimit));

    f.advance(1);
    assert_eq!(f.pay(&f.merchant, UNIT / 2), Ok(()));
    let usage = f.agent_state().usage;
    assert_eq!(usage.period_start, START_LEDGER + DAY);
    assert_eq!(usage.period_spent, UNIT / 2);
    assert_eq!(usage.total_spent, 5 * UNIT / 2);
}

#[test]
fn lifetime_budget_is_enforced_across_periods() {
    let f = Fixture::new();
    f.register_agent();
    // 2 per day for two days, then 1 more on the third: 5 in total.
    for day in 0..3 {
        let payments = if day < 2 { 4 } else { 2 };
        for _ in 0..payments {
            f.pay(&f.merchant, UNIT / 2).unwrap();
        }
        f.advance(DAY);
    }
    assert_eq!(f.agent_state().usage.total_spent, 5 * UNIT);
    assert_eq!(f.pay(&f.merchant, 1), Err(Error::OverTotalLimit));
}

#[test]
fn expired_key_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    f.advance(7 * DAY);
    assert_eq!(f.pay(&f.merchant, 1), Ok(()), "valid on its last ledger");
    f.advance(1);
    assert_eq!(f.pay(&f.merchant, 1), Err(Error::AgentExpired));
}

#[test]
fn frozen_agent_is_refused_until_unfrozen() {
    let f = Fixture::new();
    f.register_agent();
    f.account.set_frozen(&f.key(), &true);
    assert_eq!(f.pay(&f.merchant, 1), Err(Error::AgentFrozen));
    f.account.set_frozen(&f.key(), &false);
    assert_eq!(f.pay(&f.merchant, 1), Ok(()));
}

#[test]
fn removed_agent_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    f.account.remove_agent(&f.key());
    assert_eq!(f.pay(&f.merchant, 1), Err(Error::UnknownAgent));
    assert_eq!(f.account.agent_keys().len(), 0);
}

#[test]
fn failed_payment_leaves_usage_untouched() {
    let f = Fixture::new();
    f.register_agent();
    f.pay(&f.merchant, UNIT / 4).unwrap();
    let before = f.agent_state();
    assert_eq!(f.pay(&f.merchant, UNIT), Err(Error::OverPerCallLimit));
    assert_eq!(f.agent_state(), before);
}

// ---------------------------------------------------------------------------
// Only plain token transfers
// ---------------------------------------------------------------------------

#[test]
fn other_token_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    let other_token =
        f.e.register_stellar_asset_contract_v2(Address::generate(&f.e))
            .address();
    let context = f.transfer_context(&other_token, &f.merchant, 1);
    assert_eq!(
        f.check_auth(&f.agent, vec![&f.e, context]),
        Err(Error::TokenNotAllowed)
    );
}

#[test]
fn functions_other_than_transfer_are_refused() {
    let f = Fixture::new();
    f.register_agent();
    for name in ["approve", "burn", "transfer_from", "set_agent"] {
        let context = Context::Contract(ContractContext {
            contract: f.token.clone(),
            fn_name: Symbol::new(&f.e, name),
            args: (f.account.address.clone(), f.merchant.clone(), 1_i128).into_val(&f.e),
        });
        assert_eq!(
            f.check_auth(&f.agent, vec![&f.e, context]),
            Err(Error::ContextNotAllowed),
            "{name} must not be authorized"
        );
    }
}

#[test]
fn agent_cannot_call_owner_functions_on_the_account() {
    let f = Fixture::new();
    f.register_agent();
    let context = Context::Contract(ContractContext {
        contract: f.account.address.clone(),
        fn_name: Symbol::new(&f.e, "withdraw"),
        args: (f.token.clone(), f.merchant.clone(), 1_i128).into_val(&f.e),
    });
    assert_eq!(
        f.check_auth(&f.agent, vec![&f.e, context]),
        Err(Error::TokenNotAllowed)
    );
}

#[test]
fn malformed_transfer_arguments_are_refused() {
    let f = Fixture::new();
    f.register_agent();
    let account = f.account.address.clone();
    let cases: [Vec<Val>; 4] = [
        // Too few arguments.
        (account.clone(), f.merchant.clone()).into_val(&f.e),
        // Too many arguments.
        (account.clone(), f.merchant.clone(), 1_i128, 1_i128).into_val(&f.e),
        // Amount is not an i128.
        (account.clone(), f.merchant.clone(), 1_u32).into_val(&f.e),
        // The sender is not this account.
        (f.merchant.clone(), f.merchant.clone(), 1_i128).into_val(&f.e),
    ];
    for args in cases {
        let context = Context::Contract(ContractContext {
            contract: f.token.clone(),
            fn_name: symbol_short!("transfer"),
            args,
        });
        assert_eq!(
            f.check_auth(&f.agent, vec![&f.e, context]),
            Err(Error::ContextNotAllowed)
        );
    }
}

#[test]
fn contract_creation_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    let context = Context::CreateContractHostFn(CreateContractHostFnContext {
        executable: ContractExecutable::Wasm(BytesN::random(&f.e)),
        salt: BytesN::random(&f.e),
    });
    assert_eq!(
        f.check_auth(&f.agent, vec![&f.e, context]),
        Err(Error::ContextNotAllowed)
    );
}

#[test]
fn empty_context_list_is_refused() {
    let f = Fixture::new();
    f.register_agent();
    assert_eq!(
        f.check_auth(&f.agent, Vec::new(&f.e)),
        Err(Error::ContextNotAllowed)
    );
}

#[test]
fn several_transfers_in_one_authorization_share_the_budget() {
    let f = Fixture::new();
    f.register_agent();
    let half = f.transfer_context(&f.token, &f.merchant, UNIT / 2);
    let contexts = vec![&f.e, half.clone(), half.clone(), half.clone(), half.clone()];
    assert_eq!(f.check_auth(&f.agent, contexts), Ok(()));
    assert_eq!(f.agent_state().usage.period_spent, 2 * UNIT);

    // A batch that would overshoot is refused as a whole.
    f.advance(DAY);
    let contexts = vec![
        &f.e,
        half.clone(),
        half.clone(),
        half.clone(),
        half.clone(),
        half,
    ];
    assert_eq!(
        f.check_auth(&f.agent, contexts),
        Err(Error::OverPeriodLimit)
    );
    assert_eq!(f.agent_state().usage.total_spent, 2 * UNIT);
}

// ---------------------------------------------------------------------------
// One-time approvals
// ---------------------------------------------------------------------------

#[test]
fn approval_covers_one_payment_to_a_new_payee() {
    let f = Fixture::new();
    f.register_agent();
    let other = Address::generate(&f.e);
    f.account
        .approve(&f.key(), &other, &(3 * UNIT), &(START_LEDGER + 100));

    assert_eq!(f.pay(&other, 3 * UNIT), Ok(()));
    let agent = f.agent_state();
    assert_eq!(agent.approvals.len(), 0, "approval is consumed");
    assert_eq!(agent.usage.approved_spent, 3 * UNIT);
    assert_eq!(
        agent.usage.period_spent, 0,
        "approved spend uses no period budget"
    );
    assert_eq!(
        agent.usage.total_spent, 0,
        "approved spend uses no lifetime budget"
    );
    assert_eq!(agent.usage.payments, 1);

    assert_eq!(f.pay(&other, 1), Err(Error::PayeeNotAllowed));
}

#[test]
fn approval_covers_a_payment_above_the_per_call_limit() {
    let f = Fixture::new();
    f.register_agent();
    f.account
        .approve(&f.key(), &f.merchant, &UNIT, &(START_LEDGER + 100));
    assert_eq!(f.pay(&f.merchant, UNIT), Ok(()));
    assert_eq!(f.pay(&f.merchant, UNIT), Err(Error::OverPerCallLimit));
}

#[test]
fn approved_payment_leaves_the_budgets_available() {
    let f = Fixture::new();
    f.register_agent();
    // Far above the lifetime budget of 5.
    f.account
        .approve(&f.key(), &f.merchant, &(50 * UNIT), &(START_LEDGER + 100));
    assert_eq!(f.pay(&f.merchant, 50 * UNIT), Ok(()));

    // The standing policy still has its full budget.
    for _ in 0..4 {
        assert_eq!(f.pay(&f.merchant, UNIT / 2), Ok(()));
    }
    let usage = f.agent_state().usage;
    assert_eq!(usage.approved_spent, 50 * UNIT);
    assert_eq!(usage.total_spent, 2 * UNIT);
    assert_eq!(usage.payments, 5);
}

#[test]
fn approval_does_not_cover_a_larger_amount_or_another_payee() {
    let f = Fixture::new();
    f.register_agent();
    let other = Address::generate(&f.e);
    f.account
        .approve(&f.key(), &other, &UNIT, &(START_LEDGER + 100));
    assert_eq!(f.pay(&other, UNIT + 1), Err(Error::PayeeNotAllowed));
    assert_eq!(
        f.pay(&Address::generate(&f.e), UNIT),
        Err(Error::PayeeNotAllowed)
    );
    assert_eq!(f.agent_state().approvals.len(), 1);
}

#[test]
fn policy_is_used_before_an_approval() {
    let f = Fixture::new();
    f.register_agent();
    f.account
        .approve(&f.key(), &f.merchant, &UNIT, &(START_LEDGER + 100));
    // Fits the policy, so the approval must stay available.
    assert_eq!(f.pay(&f.merchant, UNIT / 4), Ok(()));
    assert_eq!(f.agent_state().approvals.len(), 1);
}

#[test]
fn expired_approval_is_ignored_and_pruned() {
    let f = Fixture::new();
    f.register_agent();
    let other = Address::generate(&f.e);
    f.account
        .approve(&f.key(), &other, &UNIT, &(START_LEDGER + 10));
    f.advance(11);
    assert_eq!(f.pay(&other, UNIT), Err(Error::PayeeNotAllowed));

    f.account
        .approve(&f.key(), &other, &UNIT, &(START_LEDGER + 100));
    assert_eq!(
        f.agent_state().approvals.len(),
        1,
        "the stale approval is dropped"
    );
}

#[test]
fn approval_does_not_bypass_freeze_or_expiry() {
    let f = Fixture::new();
    f.register_agent();
    f.account
        .approve(&f.key(), &f.merchant, &UNIT, &(START_LEDGER + 8 * DAY));
    f.account.set_frozen(&f.key(), &true);
    assert_eq!(f.pay(&f.merchant, UNIT), Err(Error::AgentFrozen));
    f.account.set_frozen(&f.key(), &false);
    f.advance(7 * DAY + 1);
    assert_eq!(f.pay(&f.merchant, UNIT), Err(Error::AgentExpired));
}

#[test]
fn approvals_are_capped_and_validated() {
    let f = Fixture::new();
    f.register_agent();
    let until = START_LEDGER + 100;
    assert_eq!(
        f.account.try_approve(&f.key(), &f.merchant, &0, &until),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        f.account
            .try_approve(&f.key(), &f.merchant, &1, &(START_LEDGER - 1)),
        Err(Ok(Error::InvalidPolicy))
    );
    assert_eq!(
        f.account
            .try_approve(&BytesN::random(&f.e), &f.merchant, &1, &until),
        Err(Ok(Error::UnknownAgent))
    );
    for _ in 0..MAX_APPROVALS {
        f.account.approve(&f.key(), &f.merchant, &1, &until);
    }
    assert_eq!(
        f.account.try_approve(&f.key(), &f.merchant, &1, &until),
        Err(Ok(Error::TooManyApprovals))
    );
}

// ---------------------------------------------------------------------------
// Owner functions
// ---------------------------------------------------------------------------

#[test]
fn owner_functions_require_the_owner() {
    let f = Fixture::new();
    f.register_agent();
    // Drop the blanket mock so that missing authorization fails.
    f.e.set_auths(&[]);
    let key = f.key();
    let label = String::from_str(&f.e, "x");

    assert!(f.account.try_set_agent(&key, &label, &f.policy()).is_err());
    assert!(f.account.try_remove_agent(&key).is_err());
    assert!(f.account.try_set_frozen(&key, &true).is_err());
    assert!(f
        .account
        .try_approve(&key, &f.merchant, &1, &(START_LEDGER + 1))
        .is_err());
    assert!(f.account.try_withdraw(&f.token, &f.merchant, &1).is_err());
    assert!(f.account.try_set_owner(&f.merchant).is_err());

    // Authorization from somebody who is not the owner does not help either.
    let stranger = Address::generate(&f.e);
    let result = f
        .account
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &f.account.address,
                fn_name: "set_frozen",
                args: (key.clone(), true).into_val(&f.e),
                sub_invokes: &[],
            },
        }])
        .try_set_frozen(&key, &true);
    assert!(result.is_err());
    assert!(!f.agent_state().frozen);
}

#[test]
fn owner_can_withdraw() {
    let f = Fixture::new();
    let token = TokenClient::new(&f.e, &f.token);
    f.account.withdraw(&f.token, &f.owner, &(40 * UNIT));
    assert_eq!(token.balance(&f.owner), 40 * UNIT);
    assert_eq!(token.balance(&f.account.address), 60 * UNIT);
    assert_eq!(
        f.account.try_withdraw(&f.token, &f.owner, &0),
        Err(Ok(Error::InvalidAmount))
    );
}

#[test]
fn ownership_can_be_handed_over() {
    let f = Fixture::new();
    let new_owner = Address::generate(&f.e);
    f.account.set_owner(&new_owner);
    assert_eq!(f.account.owner(), new_owner);
}

#[test]
fn replacing_a_policy_keeps_usage_and_freeze() {
    let f = Fixture::new();
    f.register_agent();
    f.pay(&f.merchant, UNIT / 2).unwrap();
    f.account.set_frozen(&f.key(), &true);

    let mut tighter = f.policy();
    tighter.per_call_limit = UNIT / 10;
    f.account
        .set_agent(&f.key(), &String::from_str(&f.e, "renamed"), &tighter);

    let agent = f.agent_state();
    assert_eq!(agent.policy, tighter);
    assert_eq!(agent.label, String::from_str(&f.e, "renamed"));
    assert_eq!(agent.usage.total_spent, UNIT / 2);
    assert!(agent.frozen);
    assert_eq!(f.account.agent_keys().len(), 1);
}

#[test]
fn key_that_never_expires_is_kept_alive_up_to_the_network_maximum() {
    let f = Fixture::new();
    let mut policy = f.policy();
    policy.valid_until = u32::MAX;
    f.account
        .set_agent(&f.key(), &String::from_str(&f.e, "long-lived"), &policy);

    let max_ttl = f.e.storage().max_ttl();
    let ttl = f.e.as_contract(&f.account.address, || {
        f.e.storage().persistent().get_ttl(&DataKey::Agent(f.key()))
    });
    assert_eq!(ttl, max_ttl);
    assert_eq!(f.pay(&f.merchant, UNIT / 2), Ok(()));
}

#[test]
fn agent_entry_lives_at_least_until_the_key_expires() {
    let f = Fixture::new();
    f.register_agent();
    let ttl = f.e.as_contract(&f.account.address, || {
        f.e.storage().persistent().get_ttl(&DataKey::Agent(f.key()))
    });
    assert!(ttl >= 7 * DAY);
}

#[test]
fn malformed_policies_are_rejected() {
    let f = Fixture::new();
    let label = String::from_str(&f.e, "bot");
    let reject = |policy: Policy| {
        assert_eq!(
            f.account.try_set_agent(&f.key(), &label, &policy),
            Err(Ok(Error::InvalidPolicy))
        );
    };

    reject(Policy {
        per_call_limit: 0,
        ..f.policy()
    });
    reject(Policy {
        period_limit: UNIT / 4,
        ..f.policy()
    });
    reject(Policy {
        total_limit: UNIT,
        ..f.policy()
    });
    reject(Policy {
        period_ledgers: 0,
        ..f.policy()
    });
    reject(Policy {
        valid_until: START_LEDGER - 1,
        ..f.policy()
    });

    let mut payees = Vec::new(&f.e);
    for _ in 0..=MAX_PAYEES {
        payees.push_back(Address::generate(&f.e));
    }
    reject(Policy {
        payees,
        ..f.policy()
    });

    let long_label = String::from_str(&f.e, "a-label-that-is-longer-than-thirty-two-bytes");
    assert_eq!(
        f.account.try_set_agent(&f.key(), &long_label, &f.policy()),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn agent_count_is_capped() {
    let f = Fixture::new();
    let label = String::from_str(&f.e, "bot");
    for _ in 0..MAX_AGENTS {
        f.account
            .set_agent(&BytesN::random(&f.e), &label, &f.policy());
    }
    assert_eq!(
        f.account
            .try_set_agent(&BytesN::random(&f.e), &label, &f.policy()),
        Err(Ok(Error::TooManyAgents))
    );
}

#[test]
fn unknown_agents_are_reported() {
    let f = Fixture::new();
    let key = BytesN::random(&f.e);
    assert_eq!(
        f.account.try_remove_agent(&key),
        Err(Ok(Error::UnknownAgent))
    );
    assert_eq!(
        f.account.try_set_frozen(&key, &true),
        Err(Ok(Error::UnknownAgent))
    );
    assert_eq!(f.account.agent(&key), None);
}

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

#[test]
fn quote_predicts_the_outcome_without_spending() {
    let f = Fixture::new();
    f.register_agent();
    let other = Address::generate(&f.e);
    let key = f.key();

    assert_eq!(
        f.account.quote(&key, &f.token, &f.merchant, &(UNIT / 2)),
        Route::Policy
    );
    assert_eq!(
        f.account.try_quote(&key, &f.token, &f.merchant, &UNIT),
        Err(Ok(Error::OverPerCallLimit))
    );
    assert_eq!(
        f.account.try_quote(&key, &f.token, &other, &1),
        Err(Ok(Error::PayeeNotAllowed))
    );
    assert_eq!(
        f.account.try_quote(&key, &other, &f.merchant, &1),
        Err(Ok(Error::TokenNotAllowed))
    );

    f.account
        .approve(&key, &other, &UNIT, &(START_LEDGER + 100));
    assert_eq!(
        f.account.quote(&key, &f.token, &other, &UNIT),
        Route::Approval
    );

    let agent = f.agent_state();
    assert_eq!(agent.usage.payments, 0);
    assert_eq!(agent.approvals.len(), 1);
    assert_eq!(
        agent.approvals.get(0),
        Some(Approval {
            payee: other,
            amount: UNIT,
            valid_until: START_LEDGER + 100
        })
    );
}

// ---------------------------------------------------------------------------
// End to end with a real token contract
// ---------------------------------------------------------------------------

#[test]
fn token_transfer_moves_funds_only_with_a_valid_agent_signature() {
    use soroban_sdk::xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
    };
    use soroban_sdk::TryIntoVal;

    let f = Fixture::new();
    f.register_agent();
    let token = TokenClient::new(&f.e, &f.token);
    let amount = UNIT / 4;

    let account_address: ScAddress = (&f.account.address).into();
    let args: std::vec::Vec<ScVal> = [
        f.account.address.to_val(),
        f.merchant.to_val(),
        amount.into_val(&f.e),
    ]
    .iter()
    .map(|value| value.try_into_val(&f.e).unwrap())
    .collect();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: (&f.token).into(),
            function_name: "transfer".try_into().unwrap(),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: xdr::VecM::default(),
    };
    let nonce = 42;
    let expiration = START_LEDGER + 10;
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: f.e.ledger().network_id().to_array().into(),
        nonce,
        signature_expiration_ledger: expiration,
        invocation: invocation.clone(),
    });
    let payload =
        f.e.crypto()
            .sha256(&soroban_sdk::Bytes::from_slice(
                &f.e,
                &preimage.to_xdr(Limits::none()).unwrap(),
            ))
            .to_array();

    let entry = |signer: &SigningKey| {
        let signature = Signature {
            public_key: f.key(),
            signature: BytesN::from_array(&f.e, &signer.sign(&payload).to_bytes()),
        };
        let signature: Val = signature.into_val(&f.e);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: account_address.clone(),
                nonce,
                signature_expiration_ledger: expiration,
                signature: signature.try_into_val(&f.e).unwrap(),
            }),
            root_invocation: invocation.clone(),
        }
    };

    // Signed by the wrong key: the transfer must fail and move nothing.
    f.e.set_auths(&[entry(&SigningKey::from_bytes(&[9; 32]))]);
    assert!(token
        .try_transfer(&f.account.address, &f.merchant, &amount)
        .is_err());
    assert_eq!(token.balance(&f.merchant), 0);

    // Signed by the agent: funds move and usage is recorded.
    f.e.set_auths(&[entry(&f.agent)]);
    token.transfer(&f.account.address, &f.merchant, &amount);
    assert_eq!(token.balance(&f.merchant), amount);
    assert_eq!(token.balance(&f.account.address), 100 * UNIT - amount);
    assert_eq!(f.agent_state().usage.total_spent, amount);
}
