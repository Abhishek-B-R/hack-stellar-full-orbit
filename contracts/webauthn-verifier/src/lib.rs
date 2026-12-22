//! Stateless WebAuthn verifier for smart account signers. A passkey is
//! registered on an account as `Signer::External(this_contract, key_data)`,
//! where `key_data` is the 65-byte uncompressed P-256 public key, optionally
//! followed by the credential id so clients can find the credential again.

#![no_std]

use soroban_sdk::{contract, contractimpl, panic_with_error, xdr::FromXdr, Bytes, Env, Vec};
use stellar_accounts::verifiers::{
    utils::extract_from_bytes,
    webauthn::{self, WebAuthnError, WebAuthnSigData},
    Verifier,
};

#[contract]
pub struct WebAuthnVerifier;

#[contractimpl]
impl Verifier for WebAuthnVerifier {
    type KeyData = Bytes;
    /// XDR encoding of [`WebAuthnSigData`]. Smart accounts carry signatures as
    /// opaque bytes, so the structure is decoded here.
    type SigData = Bytes;

    /// Traps unless `sig_data` is a WebAuthn assertion by the passkey in
    /// `key_data` whose challenge is `hash`, with user presence and user
    /// verification asserted.
    fn verify(e: &Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        let sig_data = WebAuthnSigData::from_xdr(e, &sig_data)
            .unwrap_or_else(|_| panic_with_error!(e, WebAuthnError::SignaturePayloadInvalid));
        let public_key = extract_from_bytes(e, &key_data, 0..65)
            .unwrap_or_else(|| panic_with_error!(e, WebAuthnError::KeyDataInvalid));
        webauthn::verify(e, &hash, &public_key, &sig_data)
    }

    fn canonicalize_key(e: &Env, key_data: Bytes) -> Bytes {
        webauthn::canonicalize_key(e, &key_data)
    }

    fn batch_canonicalize_key(e: &Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        webauthn::batch_canonicalize_key(e, &key_data)
    }
}
