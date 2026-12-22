//! Optional M-of-N governance for critical admin actions (#416).
//!
//! By default the registry is controlled by a single `admin` key. An operator
//! can opt in to multi-signature control with [`enable`]: once a
//! [`GovernanceConfig`] is stored, the gated admin entry points (`set_paused`,
//! `set_fee_config`, `set_fee_recipient`, `set_fee_destination`,
//! `upgrade_wasm`) refuse direct calls with [`Error::MultisigRequired`] and can
//! only run through a proposal that reaches `threshold` approvals.
//!
//! Lifecycle of a proposal:
//! 1. A signer calls `propose` with an [`AdminAction`]; the proposer's approval
//!    is recorded automatically.
//! 2. Other signers call `approve`. Each signer may approve at most once
//!    (`DuplicateApproval`) and may withdraw their approval with `revoke`.
//! 3. Any signer calls `execute` once the number of approvals from *current*
//!    signers reaches `threshold`. Expired or already-executed proposals are
//!    rejected.
//!
//! Approvals are counted against the signer set at execution time, so rotating
//! signers with `ReplaceGovernance` invalidates approvals from removed keys.

use soroban_sdk::{contracttype, Address, BytesN, Env, Vec};

use crate::{
    Error, FeeConfig, FeeDestinationConfig, BUMP_AMOUNT, DAY_IN_LEDGERS, LIFETIME_THRESHOLD,
};

/// Upper bound on the number of governance signers.
pub const MAX_GOVERNANCE_SIGNERS: u32 = 10;

/// Upper bound on how long a proposal stays open, in ledgers (30 days).
pub const MAX_PROPOSAL_TTL_LEDGERS: u32 = 30 * DAY_IN_LEDGERS;

/// Multi-signature configuration. Stored only while governance is enabled.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct GovernanceConfig {
    /// Number of distinct current-signer approvals required to execute.
    /// Must satisfy `1 <= threshold <= signers.len()`.
    pub threshold: u32,
    /// Distinct addresses allowed to propose, approve, revoke, and execute.
    pub signers: Vec<Address>,
    /// Lifetime of a proposal from creation, in ledgers.
    pub proposal_ttl_ledgers: u32,
}

/// A critical admin action that can only run through a governance proposal
/// while governance is enabled.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum AdminAction {
    SetFeeConfig(FeeConfig),
    SetFeeRecipient(Option<Address>),
    SetFeeDestination(FeeDestinationConfig),
    SetPaused(bool),
    UpgradeWasm(BytesN<32>),
    /// Replace the signer set, threshold, or proposal TTL.
    ReplaceGovernance(GovernanceConfig),
    /// Turn multi-signature mode off and restore single-admin control.
    DisableGovernance,
}

/// A governance proposal, keyed by its numeric id.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AdminProposal {
    pub id: u64,
    pub proposer: Address,
    pub action: AdminAction,
    /// Signers who approved, in approval order. Includes the proposer.
    pub approvals: Vec<Address>,
    pub created_ledger: u32,
    /// First ledger at which the proposal is expired.
    pub expires_ledger: u32,
    pub executed: bool,
}

/// Storage keys for governance state. Kept separate from `DataKey`, which is
/// already at the Soroban union-case limit.
#[contracttype]
#[derive(Clone)]
pub enum GovernanceKey {
    /// Instance entry holding the [`GovernanceConfig`] while enabled.
    Config,
    /// Instance counter for the next proposal id.
    NextProposalId,
    /// Persistent proposal record.
    Proposal(u64),
}

/// Returns the active configuration, or `None` when governance is disabled.
pub fn load_config(env: &Env) -> Option<GovernanceConfig> {
    env.storage().instance().get(&GovernanceKey::Config)
}

/// Rejects direct (non-proposal) calls to gated admin actions while governance
/// is enabled.
pub fn ensure_direct_allowed(env: &Env) -> Result<(), Error> {
    if load_config(env).is_some() {
        return Err(Error::MultisigRequired);
    }
    Ok(())
}

fn validate_config(config: &GovernanceConfig) -> Result<(), Error> {
    let count = config.signers.len();
    if config.threshold == 0
        || config.threshold > count
        || count > MAX_GOVERNANCE_SIGNERS
        || config.proposal_ttl_ledgers == 0
        || config.proposal_ttl_ledgers > MAX_PROPOSAL_TTL_LEDGERS
    {
        return Err(Error::InvalidGovernanceConfig);
    }
    for i in 0..count {
        for j in (i + 1)..count {
            if config.signers.get(i) == config.signers.get(j) {
                return Err(Error::InvalidGovernanceConfig);
            }
        }
    }
    Ok(())
}

fn contains(list: &Vec<Address>, who: &Address) -> bool {
    list.iter().any(|a| a == *who)
}

/// Requires `who` to be a current signer and returns the active config.
fn signer_config(env: &Env, who: &Address) -> Result<GovernanceConfig, Error> {
    let config = load_config(env).ok_or(Error::GovernanceNotEnabled)?;
    if !contains(&config.signers, who) {
        return Err(Error::NotGovernanceSigner);
    }
    Ok(config)
}

fn load_proposal(env: &Env, id: u64) -> Result<AdminProposal, Error> {
    env.storage()
        .persistent()
        .get(&GovernanceKey::Proposal(id))
        .ok_or(Error::ProposalNotFound)
}

fn store_proposal(env: &Env, proposal: &AdminProposal) {
    let key = GovernanceKey::Proposal(proposal.id);
    env.storage().persistent().set(&key, proposal);
    env.storage()
        .persistent()
        .extend_ttl(&key, LIFETIME_THRESHOLD, BUMP_AMOUNT);
}

fn ensure_open(env: &Env, proposal: &AdminProposal) -> Result<(), Error> {
    if proposal.executed {
        return Err(Error::ProposalAlreadyExecuted);
    }
    if env.ledger().sequence() >= proposal.expires_ledger {
        return Err(Error::ProposalExpired);
    }
    Ok(())
}

/// Turns governance on. Only valid while governance is disabled.
pub fn enable(env: &Env, config: GovernanceConfig) -> Result<(), Error> {
    validate_config(&config)?;
    if load_config(env).is_some() {
        return Err(Error::GovernanceAlreadyEnabled);
    }
    env.storage().instance().set(&GovernanceKey::Config, &config);
    env.events().publish(
        (soroban_sdk::symbol_short!("gcfg"),),
        (
            soroban_sdk::symbol_short!("enable"),
            config.threshold,
            config.signers.len(),
        ),
    );
    Ok(())
}

/// Replaces the active configuration. Executed only via a proposal.
pub fn replace(env: &Env, config: GovernanceConfig) -> Result<(), Error> {
    validate_config(&config)?;
    if load_config(env).is_none() {
        return Err(Error::GovernanceNotEnabled);
    }
    env.storage().instance().set(&GovernanceKey::Config, &config);
    env.events().publish(
        (soroban_sdk::symbol_short!("gcfg"),),
        (
            soroban_sdk::symbol_short!("replace"),
            config.threshold,
            config.signers.len(),
        ),
    );
    Ok(())
}

/// Turns governance off. Executed only via a proposal.
pub fn disable(env: &Env) -> Result<(), Error> {
    if load_config(env).is_none() {
        return Err(Error::GovernanceNotEnabled);
    }
    env.storage().instance().remove(&GovernanceKey::Config);
    env.events().publish(
        (soroban_sdk::symbol_short!("gcfg"),),
        (soroban_sdk::symbol_short!("disable"), 0u32, 0u32),
    );
    Ok(())
}

/// Creates a proposal. The proposer must be a current signer; their approval
/// is recorded immediately. Returns the new proposal id.
pub fn propose(env: &Env, proposer: &Address, action: AdminAction) -> Result<u64, Error> {
    proposer.require_auth();
    let config = signer_config(env, proposer)?;

    let id: u64 = env
        .storage()
        .instance()
        .get(&GovernanceKey::NextProposalId)
        .unwrap_or(0);
    let next = id.checked_add(1).ok_or(Error::CountOverflow)?;
    env.storage()
        .instance()
        .set(&GovernanceKey::NextProposalId, &next);

    let now = env.ledger().sequence();
    let mut approvals = Vec::new(env);
    approvals.push_back(proposer.clone());
    let proposal = AdminProposal {
        id,
        proposer: proposer.clone(),
        action,
        approvals,
        created_ledger: now,
        expires_ledger: now.saturating_add(config.proposal_ttl_ledgers),
        executed: false,
    };
    store_proposal(env, &proposal);
    env.events().publish(
        (soroban_sdk::symbol_short!("gprop"),),
        (id, proposer.clone()),
    );
    Ok(id)
}

/// Records `signer`'s approval. Rejects duplicate approvals from the same
/// signer, and proposals that are executed or expired.
pub fn approve(env: &Env, signer: &Address, id: u64) -> Result<(), Error> {
    signer.require_auth();
    signer_config(env, signer)?;
    let mut proposal = load_proposal(env, id)?;
    ensure_open(env, &proposal)?;
    if contains(&proposal.approvals, signer) {
        return Err(Error::DuplicateApproval);
    }
    proposal.approvals.push_back(signer.clone());
    store_proposal(env, &proposal);
    env.events()
        .publish((soroban_sdk::symbol_short!("gappr"),), (id, signer.clone()));
    Ok(())
}

/// Withdraws `signer`'s approval from an open proposal.
pub fn revoke(env: &Env, signer: &Address, id: u64) -> Result<(), Error> {
    signer.require_auth();
    signer_config(env, signer)?;
    let mut proposal = load_proposal(env, id)?;
    ensure_open(env, &proposal)?;
    if !contains(&proposal.approvals, signer) {
        return Err(Error::ApprovalNotFound);
    }
    let mut remaining = Vec::new(env);
    for approver in proposal.approvals.iter() {
        if approver != *signer {
            remaining.push_back(approver);
        }
    }
    proposal.approvals = remaining;
    store_proposal(env, &proposal);
    env.events()
        .publish((soroban_sdk::symbol_short!("grevk"),), (id, signer.clone()));
    Ok(())
}

/// Checks quorum and marks the proposal executed. Returns the action for the
/// caller to apply. Storage writes are rolled back if the caller then fails.
pub fn begin_execution(env: &Env, caller: &Address, id: u64) -> Result<AdminAction, Error> {
    caller.require_auth();
    let config = signer_config(env, caller)?;
    let mut proposal = load_proposal(env, id)?;
    ensure_open(env, &proposal)?;

    let mut valid_approvals: u32 = 0;
    for approver in proposal.approvals.iter() {
        if contains(&config.signers, &approver) {
            valid_approvals += 1;
        }
    }
    if valid_approvals < config.threshold {
        return Err(Error::ThresholdNotMet);
    }

    proposal.executed = true;
    let action = proposal.action.clone();
    store_proposal(env, &proposal);
    env.events()
        .publish((soroban_sdk::symbol_short!("gexec"),), (id, caller.clone()));
    Ok(action)
}

/// Returns a proposal by id, if it exists.
pub fn get_proposal(env: &Env, id: u64) -> Option<AdminProposal> {
    env.storage().persistent().get(&GovernanceKey::Proposal(id))
}
