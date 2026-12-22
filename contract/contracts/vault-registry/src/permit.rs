//! Creator-signed off-chain registration permits (`register_with_permit`).
//!
//! A creator signs a domain-separated preimage off-chain with their Ed25519
//! key; any relayer account may then submit the registration on their behalf.
//! The preimage binds the signature to:
//!
//! - the deployed network (`NetworkId`), so a permit cannot be replayed on
//!   another Stellar network;
//! - this contract's address, so a permit cannot be replayed against another
//!   registry deployment;
//! - a fixed domain tag (`REGISTER_PERMIT`);
//! - the creator's per-address nonce, which must match the stored value and is
//!   incremented on success, so every permit is single-use;
//! - a ledger-timestamp deadline;
//! - a SHA-256 digest of the registration payload (id, price, metadata, tags).

use soroban_sdk::{xdr::ToXdr, Address, Bytes, BytesN, Env, String, Vec};

use crate::{DataKey, Error, PERMIT_DOMAIN_TAG};

/// Extract the raw Ed25519 public key that backs a Stellar account address.
///
/// Soroban addresses have no accessor for the underlying key, so the address is
/// serialised to its XDR `ScAddress` form. For an account address that is
/// `[0,0,0,0]` (ScAddressType::Account) followed by `[0,0,0,0]`
/// (PublicKeyType::Ed25519) and the 32-byte key: 40 bytes in total.
/// Contract addresses and any other shape are rejected with `Unauthorized`,
/// because they have no Ed25519 key a creator could sign with.
pub(crate) fn account_key(env: &Env, address: &Address) -> Result<BytesN<32>, Error> {
    let xdr: Bytes = address.clone().to_xdr(env);
    if xdr.len() != 40 {
        return Err(Error::Unauthorized);
    }
    for i in 0..8u32 {
        if xdr.get(i) != Some(0) {
            return Err(Error::Unauthorized);
        }
    }
    let mut key = [0u8; 32];
    for (i, byte) in key.iter_mut().enumerate() {
        *byte = xdr.get(8 + i as u32).ok_or(Error::Unauthorized)?;
    }
    Ok(BytesN::from_array(env, &key))
}

/// SHA-256 digest of the registration payload that a permit commits to.
///
/// Each variable-length field is length-prefixed (u32, big-endian) so distinct
/// payloads cannot collide by shifting bytes between adjacent fields.
pub(crate) fn payload_hash(
    env: &Env,
    id: &String,
    price: i128,
    metadata: &String,
    tags: &Vec<String>,
) -> BytesN<32> {
    let mut buf = Bytes::new(env);
    append_string(env, &mut buf, id);
    buf.append(&Bytes::from_array(env, &price.to_be_bytes()));
    append_string(env, &mut buf, metadata);
    buf.append(&Bytes::from_array(env, &tags.len().to_be_bytes()));
    for tag in tags.iter() {
        append_string(env, &mut buf, &tag);
    }
    env.crypto().sha256(&buf).into()
}

fn append_string(env: &Env, buf: &mut Bytes, value: &String) {
    let bytes = crate::VaultRegistry::string_bytes(value);
    buf.append(&Bytes::from_array(env, &(bytes.len() as u32).to_be_bytes()));
    buf.append(&Bytes::from_slice(env, &bytes));
}

/// Build the exact byte string the creator signs.
pub(crate) fn signing_preimage(
    env: &Env,
    creator_key: &BytesN<32>,
    nonce: u64,
    deadline: u64,
    payload: &BytesN<32>,
) -> Result<Bytes, Error> {
    let network_id: BytesN<32> = env
        .storage()
        .instance()
        .get(&DataKey::NetworkId)
        .ok_or(Error::NetworkNotInitialized)?;

    let mut buf = Bytes::new(env);
    buf.append(&Bytes::from_slice(env, PERMIT_DOMAIN_TAG.as_bytes()));
    buf.append(&Bytes::from_array(env, &network_id.to_array()));
    buf.append(&env.current_contract_address().to_xdr(env));
    buf.append(&Bytes::from_array(env, &creator_key.to_array()));
    buf.append(&Bytes::from_array(env, &nonce.to_be_bytes()));
    buf.append(&Bytes::from_array(env, &deadline.to_be_bytes()));
    buf.append(&Bytes::from_array(env, &payload.to_array()));
    Ok(buf)
}

/// Verify the expiry and the signature of a permit. Nonce handling is the
/// caller's responsibility (it must read, compare, and then bump the stored
/// nonce). A signature that does not verify makes `ed25519_verify` trap, which
/// reverts the whole invocation deterministically.
pub(crate) fn verify(
    env: &Env,
    creator_key: &BytesN<32>,
    nonce: u64,
    deadline: u64,
    payload: &BytesN<32>,
    signature: &BytesN<64>,
) -> Result<(), Error> {
    if env.ledger().timestamp() > deadline {
        return Err(Error::PermitExpired);
    }
    let message = signing_preimage(env, creator_key, nonce, deadline, payload)?;
    env.crypto().ed25519_verify(creator_key, &message, signature);
    Ok(())
}
