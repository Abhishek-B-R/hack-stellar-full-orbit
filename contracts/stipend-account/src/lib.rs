//! # Stipend team account
//!
//! The smart account that holds a team's funds. It is the OpenZeppelin smart
//! account from `stellar-accounts` with nothing added but a constructor:
//! authorization is entirely made of context rules, signers and policies.
//!
//! * Rule 0 is the **lead**: a `Default` rule, normally one passkey, that may
//!   authorize anything. The lead adds and removes agent rules, grants
//!   one-time approvals and moves funds.
//! * Each **agent** gets its own rule scoped to one token contract, signed by
//!   the agent's session key and guarded by the `stipend-policy` contract,
//!   which decides whether a given payment fits the agent's budget.

#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    Address, BytesN, Env, Map, String, Val, Vec,
};
use stellar_accounts::smart_account::{
    add_context_rule, do_check_auth, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType,
    Signer, SmartAccount, SmartAccountError,
};

/// Name of the rule created by the constructor.
pub const LEAD_RULE_NAME: &str = "lead";

#[contract]
pub struct StipendAccount;

#[contractimpl]
impl StipendAccount {
    /// Creates the account with one `Default` rule held by `signers`, guarded
    /// by `policies` (usually none). All of them must sign to act as the lead.
    pub fn __constructor(e: Env, signers: Vec<Signer>, policies: Map<Address, Val>) {
        add_context_rule(
            &e,
            &ContextRuleType::Default,
            &String::from_str(&e, LEAD_RULE_NAME),
            None,
            &signers,
            &policies,
        );
    }
}

#[contractimpl]
impl CustomAccountInterface for StipendAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), SmartAccountError> {
        do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for StipendAccount {}
