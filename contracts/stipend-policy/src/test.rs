#![cfg(test)]

extern crate std;

use ed25519_dalek::{Signer as _, SigningKey};
use ed25519_verifier::Ed25519Verifier;
use p256::ecdsa::{Signature as P256Signature, SigningKey as PasskeyKey};
use soroban_sdk::{
    auth::{Context, ContractContext, ContractExecutable, CreateContractHostFnContext},
    contract, contractimpl, contracttype, symbol_short,
    testutils::{storage::Persistent as _, Address as _, BytesN as _, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, ToXdr,
        WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, Map, String, Symbol, TryIntoVal, Val, Vec,
};
use stellar_accounts::{
    smart_account::{AuthDigestPreimage, AuthPayload, ContextRuleType, Signer, SmartAccountError},
    verifiers::webauthn::WebAuthnSigData,
};
use stipend_account::{StipendAccount, StipendAccountClient};
use webauthn_verifier::WebAuthnVerifier;

use crate::{
    rules::usd_value, Approval, BudgetParams, DataKey, Error, OracleAsset, PriceData, Route,
    StipendPolicy, StipendPolicyClient, MAX_APPROVALS, MAX_PAYEES, MAX_PREPAID_LEDGERS,
};

const START_LEDGER: u32 = 1_000;
const START_TIME: u64 = 1_800_000_000;
const DAY: u32 = 17_280;
const MONTH: u32 = 30 * DAY;
/// One whole unit of a seven-decimal token, and one US dollar in budget units.
const UNIT: i128 = 10_000_000;
/// One US dollar at the mock oracle's fourteen decimals.
const ORACLE_ONE: i128 = 100_000_000_000_000;
const LEAD_RULE: u32 = 0;

// ---------------------------------------------------------------------------
// A stand-in for the Reflector price feed
// ---------------------------------------------------------------------------

#[contracttype]
enum OracleKey {
    Price,
}

#[contract]
struct MockOracle;

#[contractimpl]
impl MockOracle {
    pub fn set_price(e: Env, price: Option<PriceData>) {
        match price {
            Some(price) => e.storage().instance().set(&OracleKey::Price, &price),
            None => e.storage().instance().remove(&OracleKey::Price),
        }
    }

    pub fn lastprice(e: Env, asset: OracleAsset) -> Option<PriceData> {
        if asset != OracleAsset::Other(symbol_short!("USDC")) {
            return None;
        }
        e.storage().instance().get(&OracleKey::Price)
    }

    pub fn decimals(_e: Env) -> u32 {
        14
    }
}

// ---------------------------------------------------------------------------
// Fixture: a team account with a passkey lead and one agent
// ---------------------------------------------------------------------------

struct Fixture {
    e: Env,
    account: StipendAccountClient<'static>,
    policy: StipendPolicyClient<'static>,
    oracle: MockOracleClient<'static>,
    token: Address,
    vendor: Address,
    ed25519_verifier: Address,
    webauthn_verifier: Address,
    lead: PasskeyKey,
    agent: SigningKey,
    agent_rule: u32,
}

impl Fixture {
    /// An account whose lead is a passkey, with no agents yet.
    fn without_agent() -> Self {
        let e = Env::default();
        e.ledger().set_sequence_number(START_LEDGER);
        e.ledger().set_timestamp(START_TIME);
        e.mock_all_auths();

        let issuer = Address::generate(&e);
        let token = e.register_stellar_asset_contract_v2(issuer).address();
        let oracle = MockOracleClient::new(&e, &e.register(MockOracle, ()));
        let ed25519_verifier = e.register(Ed25519Verifier, ());
        let webauthn_verifier = e.register(WebAuthnVerifier, ());
        let policy = StipendPolicyClient::new(&e, &e.register(StipendPolicy, ()));

        let lead = PasskeyKey::from_slice(&[11; 32]).unwrap();
        let lead_signer = passkey_signer(&e, &webauthn_verifier, &lead);
        let account_id = e.register(
            StipendAccount,
            (vec![&e, lead_signer], Map::<Address, Val>::new(&e)),
        );
        StellarAssetClient::new(&e, &token).mint(&account_id, &(100 * UNIT));

        let f = Self {
            account: StipendAccountClient::new(&e, &account_id),
            policy,
            oracle,
            token,
            vendor: Address::generate(&e),
            ed25519_verifier,
            webauthn_verifier,
            lead,
            agent: SigningKey::from_bytes(&[7; 32]),
            agent_rule: 0,
            e,
        };
        f.set_price(ORACLE_ONE);
        f
    }

    /// The same account with one agent: 0.50 USD per call, 2 USD a month, one
    /// allowed vendor, key valid for a week.
    fn new() -> Self {
        let mut f = Self::without_agent();
        f.agent_rule = f.add_agent(&f.agent, &f.params(), Some(START_LEDGER + 7 * DAY));
        f
    }

    fn params(&self) -> BudgetParams {
        BudgetParams {
            payees: vec![&self.e, self.vendor.clone()],
            per_call_usd: UNIT / 2,
            period_usd: 2 * UNIT,
            period_ledgers: MONTH,
            oracle: self.oracle.address.clone(),
            oracle_asset: symbol_short!("USDC"),
            max_price_age: 3_600,
        }
    }

    fn agent_signer(&self, key: &SigningKey) -> Signer {
        Signer::External(
            self.ed25519_verifier.clone(),
            Bytes::from_array(&self.e, &key.verifying_key().to_bytes()),
        )
    }

    fn add_agent(&self, key: &SigningKey, params: &BudgetParams, valid_until: Option<u32>) -> u32 {
        let mut policies = Map::<Address, Val>::new(&self.e);
        policies.set(self.policy.address.clone(), params.into_val(&self.e));
        self.account
            .add_context_rule(
                &ContextRuleType::CallContract(self.token.clone()),
                &String::from_str(&self.e, "research-agent"),
                &valid_until,
                &vec![&self.e, self.agent_signer(key)],
                &policies,
            )
            .id
    }

    /// Sets the oracle price of one USDC, observed now.
    fn set_price(&self, price: i128) {
        self.oracle.set_price(&Some(PriceData {
            price,
            timestamp: self.e.ledger().timestamp(),
        }));
    }

    fn transfer_context(&self, token: &Address, payee: &Address, amount: i128) -> Context {
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: symbol_short!("transfer"),
            args: (self.account.address.clone(), payee.clone(), amount).into_val(&self.e),
        })
    }

    /// What every signer of the account signs for a given host payload.
    fn digest(&self, payload: &BytesN<32>, rule_ids: &Vec<u32>) -> BytesN<32> {
        AuthDigestPreimage {
            account: self.account.address.clone(),
            signature_payload: payload.clone(),
            context_rule_ids: rule_ids.clone(),
        }
        .digest(&self.e)
    }

    fn agent_payload(
        &self,
        key: &SigningKey,
        payload: &BytesN<32>,
        rule_ids: Vec<u32>,
    ) -> AuthPayload {
        let digest = self.digest(payload, &rule_ids);
        let mut signers = Map::new(&self.e);
        signers.set(
            self.agent_signer(key),
            Bytes::from_array(&self.e, &key.sign(&digest.to_array()).to_bytes()),
        );
        AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        }
    }

    fn lead_payload(&self, key: &PasskeyKey, payload: &BytesN<32>) -> AuthPayload {
        let rule_ids = vec![&self.e, LEAD_RULE];
        let digest = self.digest(payload, &rule_ids);
        let mut signers = Map::new(&self.e);
        signers.set(
            passkey_signer(&self.e, &self.webauthn_verifier, &self.lead),
            passkey_assertion(&self.e, key, &digest),
        );
        AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        }
    }

    /// Runs `__check_auth` the way the host would. `true` when authorized.
    fn check_auth(&self, signature: AuthPayload, contexts: Vec<Context>) -> bool {
        let payload = BytesN::<32>::random(&self.e);
        self.check_auth_for(&payload, signature, contexts)
    }

    fn check_auth_for(
        &self,
        payload: &BytesN<32>,
        signature: AuthPayload,
        contexts: Vec<Context>,
    ) -> bool {
        self.e
            .try_invoke_contract_check_auth::<SmartAccountError>(
                &self.account.address,
                payload,
                signature.into_val(&self.e),
                &contexts,
            )
            .is_ok()
    }

    /// The agent signs for exactly these contexts under its own rule.
    fn agent_authorizes(&self, contexts: Vec<Context>) -> bool {
        let payload = BytesN::<32>::random(&self.e);
        let rule_ids = Vec::from_iter(&self.e, contexts.iter().map(|_| self.agent_rule));
        let signature = self.agent_payload(&self.agent, &payload, rule_ids);
        self.check_auth_for(&payload, signature, contexts)
    }

    fn pay(&self, payee: &Address, amount: i128) -> bool {
        self.agent_authorizes(vec![
            &self.e,
            self.transfer_context(&self.token, payee, amount),
        ])
    }

    fn quote(&self, payee: &Address, amount: i128) -> Result<Route, Error> {
        match self
            .policy
            .try_quote(&self.account.address, &self.agent_rule, payee, &amount)
        {
            Ok(quote) => Ok(quote.expect("a decodable quote").route),
            Err(error) => Err(error.expect("a policy error, not a host error")),
        }
    }

    fn budget(&self) -> crate::Budget {
        self.policy
            .budget(&self.account.address, &self.agent_rule)
            .expect("policy is installed")
    }

    fn approve(&self, payee: &Address, amount: i128, valid_until: u32) {
        self.policy.approve(
            &self.account.address,
            &self.agent_rule,
            payee,
            &amount,
            &valid_until,
        );
    }

    fn advance(&self, ledgers: u32) {
        let now = self.e.ledger().sequence();
        self.e.ledger().set_sequence_number(now + ledgers);
        let time = self.e.ledger().timestamp();
        self.e.ledger().set_timestamp(time + u64::from(ledgers) * 5);
    }
}

fn passkey_signer(e: &Env, verifier: &Address, key: &PasskeyKey) -> Signer {
    let public_key = key.verifying_key().to_encoded_point(false);
    Signer::External(
        verifier.clone(),
        Bytes::from_slice(e, public_key.as_bytes()),
    )
}

/// A WebAuthn assertion over `challenge`, as an authenticator and browser
/// would produce it, in the encoding the verifier contract expects.
fn passkey_assertion(e: &Env, key: &PasskeyKey, challenge: &BytesN<32>) -> Bytes {
    let mut encoded = [0u8; 43];
    stellar_accounts::verifiers::utils::base64_url_encode(&mut encoded, &challenge.to_array());
    let client_data = std::format!(
        r#"{{"type":"webauthn.get","challenge":"{}","origin":"http://localhost:4020","crossOrigin":false}}"#,
        core::str::from_utf8(&encoded).unwrap()
    );
    let client_data = Bytes::from_slice(e, client_data.as_bytes());

    // rpIdHash, flags (user present and verified), signature counter.
    let mut authenticator_data = [0u8; 37];
    authenticator_data[..32].copy_from_slice(&[0xAA; 32]);
    authenticator_data[32] = 0x05;

    let mut message = std::vec::Vec::from(authenticator_data);
    message.extend_from_slice(&e.crypto().sha256(&client_data).to_array());
    let signature: P256Signature = key.sign(&message);
    let signature = signature.normalize_s().unwrap_or(signature);

    WebAuthnSigData {
        signature: BytesN::from_array(e, &signature.to_bytes().into()),
        authenticator_data: Bytes::from_array(e, &authenticator_data),
        client_data,
    }
    .to_xdr(e)
}

// ---------------------------------------------------------------------------
// Paying inside the budget
// ---------------------------------------------------------------------------

#[test]
fn payment_inside_the_budget_is_authorized_and_recorded() {
    let f = Fixture::new();
    assert!(f.pay(&f.vendor, UNIT / 4));

    let usage = f.budget().usage;
    assert_eq!(usage.period_spent_usd, UNIT / 4);
    assert_eq!(usage.total_spent_usd, UNIT / 4);
    assert_eq!(usage.approved_spent, 0);
    assert_eq!(usage.payments, 1);
}

#[test]
fn payment_at_exactly_the_per_call_limit_is_allowed() {
    let f = Fixture::new();
    assert!(f.pay(&f.vendor, UNIT / 2));
    assert!(!f.pay(&f.vendor, UNIT / 2 + 1));
}

#[test]
fn recording_a_payment_does_not_change_the_entry_size_or_emit_events() {
    let f = Fixture::new();
    let key = DataKey::Budget(f.account.address.clone(), f.agent_rule);
    let size = |f: &Fixture| {
        f.e.as_contract(&f.policy.address, || {
            f.e.storage()
                .persistent()
                .get::<_, Val>(&key)
                .map(|value| value.to_xdr(&f.e).len())
        })
    };
    let before = size(&f);
    assert!(f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.e.events().all().events().len(), 0);
    assert!(f.pay(&f.vendor, UNIT / 2));
    assert_eq!(size(&f), before);
}

#[test]
fn several_transfers_in_one_authorization_share_the_budget() {
    let f = Fixture::new();
    let transfer = |amount| f.transfer_context(&f.token, &f.vendor, amount);
    let half = UNIT / 2;
    assert!(f.agent_authorizes(vec![&f.e, transfer(half), transfer(half), transfer(half)]));
    assert_eq!(f.budget().usage.period_spent_usd, 3 * half);
    // 1.5 spent of 2: two more halves do not fit, and nothing is recorded.
    assert!(!f.agent_authorizes(vec![&f.e, transfer(half), transfer(half)]));
    assert_eq!(f.budget().usage.period_spent_usd, 3 * half);
}

// ---------------------------------------------------------------------------
// Who may sign
// ---------------------------------------------------------------------------

#[test]
fn payment_without_the_agent_signature_is_refused() {
    let f = Fixture::new();
    let unsigned = AuthPayload {
        signers: Map::new(&f.e),
        context_rule_ids: vec![&f.e, f.agent_rule],
    };
    let context = f.transfer_context(&f.token, &f.vendor, UNIT / 4);
    assert!(!f.check_auth(unsigned, vec![&f.e, context]));
    assert_eq!(f.budget().usage.payments, 0);
}

#[test]
fn signature_by_another_key_is_refused() {
    let f = Fixture::new();
    let stranger = SigningKey::from_bytes(&[9; 32]);
    let payload = BytesN::<32>::random(&f.e);
    let context = f.transfer_context(&f.token, &f.vendor, UNIT / 4);

    // A key that is not on the rule.
    let signature = f.agent_payload(&stranger, &payload, vec![&f.e, f.agent_rule]);
    assert!(!f.check_auth_for(&payload, signature, vec![&f.e, context.clone()]));

    // The agent's key named as signer, but the signature made by someone else.
    let mut forged = f.agent_payload(&f.agent, &payload, vec![&f.e, f.agent_rule]);
    let digest = f.digest(&payload, &forged.context_rule_ids);
    forged.signers.set(
        f.agent_signer(&f.agent),
        Bytes::from_array(&f.e, &stranger.sign(&digest.to_array()).to_bytes()),
    );
    assert!(!f.check_auth_for(&payload, forged, vec![&f.e, context]));
}

#[test]
fn signature_cannot_be_replayed_for_another_payload_or_rule() {
    let f = Fixture::new();
    let context = f.transfer_context(&f.token, &f.vendor, UNIT / 4);
    let payload = BytesN::<32>::random(&f.e);
    let signature = f.agent_payload(&f.agent, &payload, vec![&f.e, f.agent_rule]);

    let other_payload = BytesN::<32>::random(&f.e);
    assert!(!f.check_auth_for(
        &other_payload,
        signature.clone(),
        vec![&f.e, context.clone()]
    ));

    // The same signature presented under the lead's rule.
    let mut as_lead = signature;
    as_lead.context_rule_ids = vec![&f.e, LEAD_RULE];
    assert!(!f.check_auth_for(&payload, as_lead, vec![&f.e, context]));
}

#[test]
fn enforce_cannot_be_called_by_anyone_but_the_account() {
    let f = Fixture::new();
    f.e.set_auths(&[]);
    let rule = f.account.get_context_rule(&f.agent_rule);
    let result = f.policy.try_enforce(
        &f.transfer_context(&f.token, &f.vendor, UNIT / 4),
        &rule.signers,
        &rule,
        &f.account.address,
    );
    assert!(result.is_err());
    assert_eq!(f.budget().usage.payments, 0);
}

// ---------------------------------------------------------------------------
// What the budget refuses
// ---------------------------------------------------------------------------

#[test]
fn vendor_outside_the_allowlist_is_refused() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    assert!(!f.pay(&stranger, UNIT / 4));
    assert_eq!(f.quote(&stranger, UNIT / 4), Err(Error::PayeeNotAllowed));
    assert_eq!(f.budget().usage.payments, 0);
}

#[test]
fn amount_above_the_per_call_limit_is_refused() {
    let f = Fixture::new();
    assert!(!f.pay(&f.vendor, UNIT));
    assert_eq!(f.quote(&f.vendor, UNIT), Err(Error::OverPerCallLimit));
}

#[test]
fn zero_and_negative_amounts_are_refused() {
    let f = Fixture::new();
    assert!(!f.pay(&f.vendor, 0));
    assert!(!f.pay(&f.vendor, -1));
    assert_eq!(f.quote(&f.vendor, 0), Err(Error::InvalidAmount));
}

#[test]
fn monthly_budget_is_enforced_and_resets() {
    let f = Fixture::new();
    // The key outlives the month in this test.
    f.account
        .update_context_rule_valid_until(&f.agent_rule, &Some(START_LEDGER + 3 * MONTH));
    for _ in 0..4 {
        assert!(f.pay(&f.vendor, UNIT / 2));
    }
    assert!(!f.pay(&f.vendor, 1));
    assert_eq!(f.quote(&f.vendor, 1), Err(Error::OverPeriodLimit));

    f.advance(MONTH - 1);
    f.set_price(ORACLE_ONE);
    assert!(!f.pay(&f.vendor, 1));

    f.advance(1);
    f.set_price(ORACLE_ONE);
    assert!(f.pay(&f.vendor, UNIT / 2));
    let usage = f.budget().usage;
    assert_eq!(usage.period_spent_usd, UNIT / 2);
    assert_eq!(usage.total_spent_usd, 5 * UNIT / 2);
    assert_eq!(usage.period_start, START_LEDGER + MONTH);
}

#[test]
fn expired_rule_is_refused() {
    let f = Fixture::new();
    f.advance(7 * DAY);
    f.set_price(ORACLE_ONE);
    assert!(f.pay(&f.vendor, UNIT / 4));

    f.advance(1);
    f.set_price(ORACLE_ONE);
    assert!(!f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Err(Error::Expired));
}

#[test]
fn frozen_agent_is_refused_until_unfrozen() {
    let f = Fixture::new();
    f.policy
        .set_frozen(&f.account.address, &f.agent_rule, &true);
    assert!(!f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Err(Error::Frozen));

    f.policy
        .set_frozen(&f.account.address, &f.agent_rule, &false);
    assert!(f.pay(&f.vendor, UNIT / 4));
}

#[test]
fn removed_agent_is_refused_and_its_budget_deleted() {
    let f = Fixture::new();
    assert_eq!(f.policy.rules(&f.account.address), vec![&f.e, f.agent_rule]);
    f.account.remove_context_rule(&f.agent_rule);

    assert!(!f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.policy.budget(&f.account.address, &f.agent_rule), None);
    assert_eq!(f.policy.rules(&f.account.address).len(), 0);
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Err(Error::NotInstalled));
}

#[test]
fn failed_payment_leaves_usage_untouched() {
    let f = Fixture::new();
    assert!(f.pay(&f.vendor, UNIT / 4));
    let before = f.budget();
    assert!(!f.pay(&f.vendor, UNIT));
    assert!(!f.pay(&Address::generate(&f.e), UNIT / 4));
    assert_eq!(f.budget(), before);
}

// ---------------------------------------------------------------------------
// The agent can do nothing but transfer the budget's token
// ---------------------------------------------------------------------------

#[test]
fn other_token_is_refused() {
    let f = Fixture::new();
    let issuer = Address::generate(&f.e);
    let other = f.e.register_stellar_asset_contract_v2(issuer).address();
    assert!(!f.agent_authorizes(vec![&f.e, f.transfer_context(&other, &f.vendor, UNIT / 4)]));
}

#[test]
fn token_functions_other_than_transfer_are_refused() {
    let f = Fixture::new();
    let call = |fn_name: Symbol, args: Vec<Val>| {
        Context::Contract(ContractContext {
            contract: f.token.clone(),
            fn_name,
            args,
        })
    };
    let account = f.account.address.clone();
    let approve = call(
        symbol_short!("approve"),
        (
            account.clone(),
            f.vendor.clone(),
            UNIT / 4,
            START_LEDGER + 10,
        )
            .into_val(&f.e),
    );
    let burn = call(
        symbol_short!("burn"),
        (account.clone(), UNIT / 4).into_val(&f.e),
    );
    let transfer_from = call(
        Symbol::new(&f.e, "transfer_from"),
        (account.clone(), account, f.vendor.clone(), UNIT / 4).into_val(&f.e),
    );
    for context in [approve, burn, transfer_from] {
        assert!(!f.agent_authorizes(vec![&f.e, context]));
    }
}

#[test]
fn malformed_transfer_arguments_are_refused() {
    let f = Fixture::new();
    let transfer = |args: Vec<Val>| {
        Context::Contract(ContractContext {
            contract: f.token.clone(),
            fn_name: symbol_short!("transfer"),
            args,
        })
    };
    let account = f.account.address.clone();
    let amount = UNIT / 4;
    let cases: [Vec<Val>; 5] = [
        // Spending from another address.
        (f.vendor.clone(), f.vendor.clone(), amount).into_val(&f.e),
        // Too few and too many arguments.
        (account.clone(), f.vendor.clone()).into_val(&f.e),
        (account.clone(), f.vendor.clone(), amount, amount).into_val(&f.e),
        // Wrong argument types.
        (account.clone(), f.vendor.clone(), 5u32).into_val(&f.e),
        (account, 7u32, amount).into_val(&f.e),
    ];
    for args in cases {
        assert!(!f.agent_authorizes(vec![&f.e, transfer(args)]));
    }
}

#[test]
fn agent_cannot_act_on_the_account_the_policy_or_deploy_contracts() {
    let f = Fixture::new();
    let own_admin = Context::Contract(ContractContext {
        contract: f.account.address.clone(),
        fn_name: Symbol::new(&f.e, "remove_context_rule"),
        args: (LEAD_RULE,).into_val(&f.e),
    });
    let self_approval = Context::Contract(ContractContext {
        contract: f.policy.address.clone(),
        fn_name: symbol_short!("approve"),
        args: (
            f.account.address.clone(),
            f.agent_rule,
            f.vendor.clone(),
            50 * UNIT,
            START_LEDGER + 10,
        )
            .into_val(&f.e),
    });
    let deploy = Context::CreateContractHostFn(CreateContractHostFnContext {
        executable: ContractExecutable::Wasm(BytesN::from_array(&f.e, &[1; 32])),
        salt: BytesN::from_array(&f.e, &[2; 32]),
    });
    for context in [own_admin, self_approval, deploy] {
        assert!(!f.agent_authorizes(vec![&f.e, context]));
    }

    // Nor can it claim the lead's rule for itself.
    let payload = BytesN::<32>::random(&f.e);
    let signature = f.agent_payload(&f.agent, &payload, vec![&f.e, LEAD_RULE]);
    let context = f.transfer_context(&f.token, &f.vendor, UNIT / 4);
    assert!(!f.check_auth_for(&payload, signature, vec![&f.e, context]));
}

#[test]
fn empty_context_list_changes_nothing() {
    let f = Fixture::new();
    f.agent_authorizes(Vec::new(&f.e));
    assert_eq!(f.budget().usage.payments, 0);
}

// ---------------------------------------------------------------------------
// Pricing in USD
// ---------------------------------------------------------------------------

#[test]
fn budget_is_charged_in_usd_at_the_oracle_price() {
    let f = Fixture::new();
    // One token is worth two dollars: a quarter token costs half a dollar.
    f.set_price(2 * ORACLE_ONE);
    assert!(!f.pay(&f.vendor, UNIT / 4 + 1));
    assert!(f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.budget().usage.period_spent_usd, UNIT / 2);

    // At half a dollar per token a whole token fits the per-call limit.
    f.set_price(ORACLE_ONE / 2);
    assert!(f.pay(&f.vendor, UNIT));
    assert_eq!(f.budget().usage.period_spent_usd, UNIT);
}

#[test]
fn stale_or_missing_price_fails_closed() {
    let f = Fixture::new();
    f.advance(721); // 3605 seconds, just past the accepted age
    assert!(!f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Err(Error::StalePrice));

    f.oracle.set_price(&None);
    assert!(!f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Err(Error::PriceUnavailable));

    f.oracle.set_price(&Some(PriceData {
        price: 0,
        timestamp: f.e.ledger().timestamp(),
    }));
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Err(Error::PriceUnavailable));

    f.set_price(ORACLE_ONE);
    assert!(f.pay(&f.vendor, UNIT / 4));
}

#[test]
fn price_dated_in_the_future_is_accepted_as_fresh() {
    let f = Fixture::new();
    f.oracle.set_price(&Some(PriceData {
        price: ORACLE_ONE,
        timestamp: f.e.ledger().timestamp() + 30,
    }));
    assert!(f.pay(&f.vendor, UNIT / 4));
}

#[test]
fn usd_value_rounds_up_and_reports_overflow() {
    // 7-decimal token, 14-decimal oracle, price exactly one dollar.
    assert_eq!(usd_value(UNIT, 7, ORACLE_ONE, 14), Ok(UNIT));
    // The smallest unit at a price just under a dollar still costs one unit.
    assert_eq!(usd_value(1, 7, ORACLE_ONE - 1, 14), Ok(1));
    assert_eq!(usd_value(3, 7, ORACLE_ONE / 3, 14), Ok(1));
    // An 18-decimal token: one whole token at 2000 USD.
    assert_eq!(
        usd_value(1_000_000_000_000_000_000, 18, 2_000 * ORACLE_ONE, 14),
        Ok(2_000 * UNIT)
    );
    // Dust of an 18-decimal token is charged the smallest unit, never zero.
    assert_eq!(usd_value(1, 18, ORACLE_ONE, 14), Ok(1));
    assert_eq!(
        usd_value(i128::MAX, 7, ORACLE_ONE, 14),
        Err(Error::Overflow)
    );
    assert_eq!(usd_value(UNIT, 7, 0, 14), Err(Error::PriceUnavailable));
    assert_eq!(usd_value(UNIT, 7, -1, 14), Err(Error::PriceUnavailable));
    assert_eq!(
        usd_value(UNIT, 19, ORACLE_ONE, 14),
        Err(Error::InvalidParams)
    );
}

// ---------------------------------------------------------------------------
// One-time approvals
// ---------------------------------------------------------------------------

#[test]
fn approval_covers_one_payment_to_a_new_vendor() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    f.approve(&stranger, UNIT / 4, START_LEDGER + 10);
    assert_eq!(f.quote(&stranger, UNIT / 4), Ok(Route::Approval));

    assert!(f.pay(&stranger, UNIT / 4));
    assert!(!f.pay(&stranger, UNIT / 4));
    assert_eq!(f.budget().approvals.len(), 0);
}

#[test]
fn approved_payment_leaves_the_budget_available() {
    let f = Fixture::new();
    f.approve(&f.vendor, 50 * UNIT, START_LEDGER + 10);
    assert!(f.pay(&f.vendor, 50 * UNIT));

    let usage = f.budget().usage;
    assert_eq!(usage.approved_spent, 50 * UNIT);
    assert_eq!(usage.period_spent_usd, 0);
    assert_eq!(usage.payments, 1);
    for _ in 0..4 {
        assert!(f.pay(&f.vendor, UNIT / 2));
    }
}

#[test]
fn approval_does_not_cover_another_amount_or_vendor() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    f.approve(&stranger, UNIT, START_LEDGER + 10);
    assert!(!f.pay(&stranger, UNIT + 1));
    assert!(!f.pay(&stranger, UNIT - 1));
    assert!(!f.pay(&Address::generate(&f.e), UNIT));
    assert!(f.pay(&stranger, UNIT));
}

#[test]
fn budget_is_used_before_an_approval() {
    let f = Fixture::new();
    f.approve(&f.vendor, 5 * UNIT, START_LEDGER + 10);
    assert_eq!(f.quote(&f.vendor, UNIT / 4), Ok(Route::Budget));
    assert!(f.pay(&f.vendor, UNIT / 4));
    assert_eq!(f.budget().approvals.len(), 1);
}

#[test]
fn approval_works_when_the_oracle_is_down() {
    let f = Fixture::new();
    f.oracle.set_price(&None);
    f.approve(&f.vendor, UNIT / 4, START_LEDGER + 10);
    assert!(f.pay(&f.vendor, UNIT / 4));
}

#[test]
fn expired_approval_is_ignored_and_pruned() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    f.approve(&stranger, UNIT, START_LEDGER + 10);
    f.advance(11);
    f.set_price(ORACLE_ONE);
    assert!(!f.pay(&stranger, UNIT));

    f.approve(&stranger, UNIT, START_LEDGER + 100);
    assert_eq!(
        f.budget().approvals,
        vec![
            &f.e,
            Approval {
                payee: stranger,
                amount: UNIT,
                valid_until: START_LEDGER + 100
            }
        ]
    );
}

#[test]
fn approval_does_not_bypass_freeze_or_expiry() {
    let f = Fixture::new();
    let far = START_LEDGER + 30 * DAY;
    f.approve(&f.vendor, 5 * UNIT, far);
    f.policy
        .set_frozen(&f.account.address, &f.agent_rule, &true);
    assert!(!f.pay(&f.vendor, 5 * UNIT));
    f.policy
        .set_frozen(&f.account.address, &f.agent_rule, &false);

    f.advance(7 * DAY + 1);
    f.set_price(ORACLE_ONE);
    assert!(!f.pay(&f.vendor, 5 * UNIT));
}

#[test]
fn approvals_are_capped_and_validated() {
    let f = Fixture::new();
    let account = &f.account.address;
    let try_approve = |amount: i128, valid_until: u32| {
        f.policy
            .try_approve(account, &f.agent_rule, &f.vendor, &amount, &valid_until)
            .map(|ok| ok.unwrap())
            .map_err(|error| error.unwrap())
    };
    assert_eq!(try_approve(0, START_LEDGER + 10), Err(Error::InvalidAmount));
    assert_eq!(
        try_approve(-1, START_LEDGER + 10),
        Err(Error::InvalidAmount)
    );
    assert_eq!(
        try_approve(UNIT, START_LEDGER - 1),
        Err(Error::InvalidParams)
    );
    assert_eq!(
        f.policy
            .try_approve(account, &99, &f.vendor, &UNIT, &(START_LEDGER + 10))
            .map_err(|error| error.unwrap()),
        Err(Error::NotInstalled)
    );

    for _ in 0..MAX_APPROVALS {
        assert_eq!(try_approve(UNIT, START_LEDGER + 10), Ok(()));
    }
    assert_eq!(
        try_approve(UNIT, START_LEDGER + 10),
        Err(Error::TooManyApprovals)
    );
}

// ---------------------------------------------------------------------------
// The lead and its passkey
// ---------------------------------------------------------------------------

#[test]
fn lead_functions_of_the_policy_require_the_account() {
    let f = Fixture::new();
    f.e.set_auths(&[]);
    let account = &f.account.address;
    let far = START_LEDGER + 10;
    assert!(f
        .policy
        .try_approve(account, &f.agent_rule, &f.vendor, &UNIT, &far)
        .is_err());
    assert!(f
        .policy
        .try_set_frozen(account, &f.agent_rule, &true)
        .is_err());
    assert!(f
        .policy
        .try_set_params(account, &f.agent_rule, &f.params())
        .is_err());
    let rule = f.account.get_context_rule(&f.agent_rule);
    assert!(f.policy.try_install(&f.params(), &rule, account).is_err());
    assert!(f.policy.try_uninstall(&rule, account).is_err());

    let budget = f.budget();
    assert!(!budget.frozen);
    assert_eq!(budget.approvals.len(), 0);
}

/// Builds the authorization entry for `policy.approve(...)` signed by a
/// passkey, exactly as a client would for a real transaction.
fn approval_entry(
    f: &Fixture,
    passkey: &PasskeyKey,
    payee: &Address,
    amount: i128,
    valid_until: u32,
) -> SorobanAuthorizationEntry {
    let args: std::vec::Vec<ScVal> = [
        f.account.address.to_val(),
        f.agent_rule.into_val(&f.e),
        payee.to_val(),
        amount.into_val(&f.e),
        valid_until.into_val(&f.e),
    ]
    .iter()
    .map(|value| value.try_into_val(&f.e).unwrap())
    .collect();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: (&f.policy.address).into(),
            function_name: "approve".try_into().unwrap(),
            args: args.try_into().unwrap(),
        }),
        sub_invocations: xdr::VecM::default(),
    };
    sign_entry(f, invocation, |payload| f.lead_payload(passkey, payload))
}

fn sign_entry(
    f: &Fixture,
    invocation: SorobanAuthorizedInvocation,
    sign: impl FnOnce(&BytesN<32>) -> AuthPayload,
) -> SorobanAuthorizationEntry {
    let nonce = 42;
    let expiration = f.e.ledger().sequence() + 10;
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: f.e.ledger().network_id().to_array().into(),
        nonce,
        signature_expiration_ledger: expiration,
        invocation: invocation.clone(),
    });
    let payload =
        f.e.crypto()
            .sha256(&Bytes::from_slice(
                &f.e,
                &preimage.to_xdr(Limits::none()).unwrap(),
            ))
            .to_bytes();
    let signature: Val = sign(&payload).into_val(&f.e);
    let address: ScAddress = (&f.account.address).into();
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address,
            nonce,
            signature_expiration_ledger: expiration,
            signature: signature.try_into_val(&f.e).unwrap(),
        }),
        root_invocation: invocation,
    }
}

#[test]
fn lead_grants_a_one_time_approval_with_a_passkey() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    let far = START_LEDGER + 10;
    let approve = |f: &Fixture| {
        f.policy.try_approve(
            &f.account.address,
            &f.agent_rule,
            &stranger,
            &(5 * UNIT),
            &far,
        )
    };

    // Another passkey: the assertion is well formed but the key is not the lead's.
    let impostor = PasskeyKey::from_slice(&[12; 32]).unwrap();
    f.e.set_auths(&[approval_entry(&f, &impostor, &stranger, 5 * UNIT, far)]);
    assert!(approve(&f).is_err());

    // The lead's passkey, but for a different amount than the call asks for.
    f.e.set_auths(&[approval_entry(&f, &f.lead, &stranger, 50 * UNIT, far)]);
    assert!(approve(&f).is_err());
    assert_eq!(f.budget().approvals.len(), 0);

    f.e.set_auths(&[approval_entry(&f, &f.lead, &stranger, 5 * UNIT, far)]);
    assert!(approve(&f).is_ok());
    assert_eq!(f.budget().approvals.len(), 1);

    // The agent can now make exactly that payment.
    assert!(f.pay(&stranger, 5 * UNIT));
    assert!(!f.pay(&stranger, 5 * UNIT));
}

#[test]
fn token_transfer_moves_funds_only_with_a_valid_agent_signature() {
    let f = Fixture::new();
    let token = TokenClient::new(&f.e, &f.token);
    let amount = UNIT / 4;
    let invocation = || {
        let args: std::vec::Vec<ScVal> = [
            f.account.address.to_val(),
            f.vendor.to_val(),
            amount.into_val(&f.e),
        ]
        .iter()
        .map(|value| value.try_into_val(&f.e).unwrap())
        .collect();
        SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: (&f.token).into(),
                function_name: "transfer".try_into().unwrap(),
                args: args.try_into().unwrap(),
            }),
            sub_invocations: xdr::VecM::default(),
        }
    };
    let entry = |key: &SigningKey| {
        sign_entry(&f, invocation(), |payload| {
            f.agent_payload(key, payload, vec![&f.e, f.agent_rule])
        })
    };

    // Signed by the wrong key: the transfer must fail and move nothing.
    f.e.set_auths(&[entry(&SigningKey::from_bytes(&[9; 32]))]);
    assert!(token
        .try_transfer(&f.account.address, &f.vendor, &amount)
        .is_err());
    assert_eq!(token.balance(&f.vendor), 0);

    // Signed by the agent: funds move and usage is recorded.
    f.e.set_auths(&[entry(&f.agent)]);
    token.transfer(&f.account.address, &f.vendor, &amount);
    assert_eq!(token.balance(&f.vendor), amount);
    assert_eq!(token.balance(&f.account.address), 100 * UNIT - amount);
    assert_eq!(f.budget().usage.total_spent_usd, amount);
}

// ---------------------------------------------------------------------------
// Installing and changing budgets
// ---------------------------------------------------------------------------

#[test]
fn malformed_budgets_are_rejected() {
    let f = Fixture::without_agent();
    let key = SigningKey::from_bytes(&[8; 32]);
    let install = |params: &BudgetParams, rule_type: ContextRuleType| {
        let mut policies = Map::<Address, Val>::new(&f.e);
        policies.set(f.policy.address.clone(), params.into_val(&f.e));
        f.account
            .try_add_context_rule(
                &rule_type,
                &String::from_str(&f.e, "agent"),
                &None,
                &vec![&f.e, f.agent_signer(&key)],
                &policies,
            )
            .is_ok()
    };
    let token_rule = || ContextRuleType::CallContract(f.token.clone());
    let with = |change: fn(&mut BudgetParams)| {
        let mut params = f.params();
        change(&mut params);
        params
    };

    assert!(!install(&with(|p| p.per_call_usd = 0), token_rule()));
    assert!(!install(
        &with(|p| p.period_usd = p.per_call_usd - 1),
        token_rule()
    ));
    assert!(!install(&with(|p| p.period_ledgers = 0), token_rule()));
    assert!(!install(&with(|p| p.max_price_age = 0), token_rule()));
    let mut crowded = f.params();
    for _ in 0..MAX_PAYEES {
        crowded.payees.push_back(Address::generate(&f.e));
    }
    assert!(!install(&crowded, token_rule()));
    // An agent rule must be scoped to one token contract.
    assert!(!install(&f.params(), ContextRuleType::Default));

    assert!(install(&f.params(), token_rule()));
    assert_eq!(f.policy.rules(&f.account.address).len(), 1);
}

#[test]
fn changing_a_budget_keeps_usage_and_freeze() {
    let f = Fixture::new();
    assert!(f.pay(&f.vendor, UNIT / 2));
    f.policy
        .set_frozen(&f.account.address, &f.agent_rule, &true);

    let mut tighter = f.params();
    tighter.per_call_usd = UNIT / 10;
    f.policy
        .set_params(&f.account.address, &f.agent_rule, &tighter);

    let budget = f.budget();
    assert_eq!(budget.params, tighter);
    assert_eq!(budget.usage.total_spent_usd, UNIT / 2);
    assert!(budget.frozen);

    let mut broken = f.params();
    broken.per_call_usd = 0;
    assert!(f
        .policy
        .try_set_params(&f.account.address, &f.agent_rule, &broken)
        .is_err());
}

#[test]
fn accounts_do_not_share_budgets() {
    let f = Fixture::new();
    // A second team account using the same policy contract and the same agent key.
    let lead = passkey_signer(&f.e, &f.webauthn_verifier, &f.lead);
    let other = StipendAccountClient::new(
        &f.e,
        &f.e.register(
            StipendAccount,
            (vec![&f.e, lead], Map::<Address, Val>::new(&f.e)),
        ),
    );
    let mut policies = Map::<Address, Val>::new(&f.e);
    policies.set(f.policy.address.clone(), f.params().into_val(&f.e));
    let other_rule = other
        .add_context_rule(
            &ContextRuleType::CallContract(f.token.clone()),
            &String::from_str(&f.e, "other-agent"),
            &None,
            &vec![&f.e, f.agent_signer(&f.agent)],
            &policies,
        )
        .id;
    // Both accounts number their first agent rule the same way.
    assert_eq!(other_rule, f.agent_rule);

    assert!(f.pay(&f.vendor, UNIT / 2));
    f.policy
        .set_frozen(&f.account.address, &f.agent_rule, &true);

    let untouched = f.policy.budget(&other.address, &other_rule).unwrap();
    assert_eq!(untouched.usage.payments, 0);
    assert!(!untouched.frozen);
    assert_eq!(f.policy.rules(&other.address), vec![&f.e, other_rule]);
}

#[test]
fn budget_entry_lives_at_least_until_the_key_expires() {
    let f = Fixture::new();
    let ttl = f.e.as_contract(&f.policy.address, || {
        f.e.storage()
            .persistent()
            .get_ttl(&DataKey::Budget(f.account.address.clone(), f.agent_rule))
    });
    assert!(ttl >= 7 * DAY);

    // Changing the budget must not buy more lifetime than the key can use.
    f.policy
        .set_params(&f.account.address, &f.agent_rule, &f.params());
    let after = f.e.as_contract(&f.policy.address, || {
        f.e.storage()
            .persistent()
            .get_ttl(&DataKey::Budget(f.account.address.clone(), f.agent_rule))
    });
    assert_eq!(after, ttl);

    // A key that never expires is prepaid up to a fixed horizon.
    let forever = f.add_agent(&SigningKey::from_bytes(&[8; 32]), &f.params(), None);
    let ttl = f.e.as_contract(&f.policy.address, || {
        f.e.storage()
            .persistent()
            .get_ttl(&DataKey::Budget(f.account.address.clone(), forever))
    });
    assert_eq!(ttl, MAX_PREPAID_LEDGERS);
}

#[test]
fn a_small_payment_does_not_use_up_a_larger_approval() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    f.approve(&stranger, 5 * UNIT, START_LEDGER + 10);
    f.approve(&stranger, UNIT, START_LEDGER + 10);
    assert!(f.pay(&stranger, UNIT));
    assert!(f.pay(&stranger, 5 * UNIT));

    // Without a price, a routine payment must not fall back on an approval either.
    f.approve(&f.vendor, 5 * UNIT, START_LEDGER + 10);
    f.oracle.set_price(&None);
    assert!(!f.pay(&f.vendor, 1));
    assert_eq!(f.budget().approvals.len(), 1);
}

#[test]
fn the_period_starts_with_its_first_payment() {
    let f = Fixture::new();
    f.advance(100);
    f.set_price(ORACLE_ONE);
    assert!(f.pay(&f.vendor, UNIT / 2));
    assert_eq!(f.budget().usage.period_start, START_LEDGER + 100);

    f.advance(100);
    f.set_price(ORACLE_ONE);
    assert!(f.pay(&f.vendor, UNIT / 2));
    assert_eq!(f.budget().usage.period_start, START_LEDGER + 100);
}

#[test]
fn a_shorter_period_does_not_hand_out_a_fresh_budget() {
    let f = Fixture::new();
    for _ in 0..4 {
        assert!(f.pay(&f.vendor, UNIT / 2));
    }
    f.advance(1_000);
    f.set_price(ORACLE_ONE);
    let mut params = f.params();
    params.period_ledgers = 1_000;
    f.policy
        .set_params(&f.account.address, &f.agent_rule, &params);
    assert_eq!(f.quote(&f.vendor, 1), Err(Error::OverPeriodLimit));

    f.advance(1_000);
    f.set_price(ORACLE_ONE);
    assert!(f.pay(&f.vendor, UNIT / 2));
}

#[test]
fn a_longer_period_does_not_bring_old_spending_back() {
    let f = Fixture::new();
    let mut params = f.params();
    params.period_ledgers = 1_000;
    f.policy
        .set_params(&f.account.address, &f.agent_rule, &params);
    for _ in 0..4 {
        assert!(f.pay(&f.vendor, UNIT / 2));
    }
    f.advance(1_000);
    f.set_price(ORACLE_ONE);
    f.policy
        .set_params(&f.account.address, &f.agent_rule, &f.params());
    assert!(f.pay(&f.vendor, UNIT / 2));
    assert_eq!(f.budget().usage.period_spent_usd, UNIT / 2);
}
