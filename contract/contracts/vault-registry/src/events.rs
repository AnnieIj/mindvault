//! Single source of truth for every contract event topic emitted by
//! `vault-registry`.
//!
//! Every `env.events().publish(...)` call site uses one of the constants below
//! instead of an inline `symbol_short!` literal. Renaming a topic therefore
//! requires changing it here, where the golden test in
//! `src/test/event_golden.rs` and the documentation in
//! `docs/contract-events.md` both pick it up.
//!
//! # Schema versioning
//!
//! [`EVENT_SCHEMA_VERSION`] identifies the wire format of the event topics and
//! payloads. Bump it when a topic is renamed, a topic is removed, or a payload
//! gains, loses, or reorders fields. Purely additive new topics do not require
//! a bump but must be documented in `docs/contract-events.md`.

use soroban_sdk::{symbol_short, Env, Symbol};

/// Version of the contract event schema (topics and payload layouts).
pub const EVENT_SCHEMA_VERSION: u32 = 1;

/// Topic symbol `accadmin`.
pub const TOPIC_ACCADMIN: Symbol = symbol_short!("accadmin");
/// Topic symbol `addmod`.
pub const TOPIC_ADDMOD: Symbol = symbol_short!("addmod");
/// Topic symbol `addsettlr`.
pub const TOPIC_ADDSETTLR: Symbol = symbol_short!("addsettlr");
/// Topic symbol `addverif`.
pub const TOPIC_ADDVERIF: Symbol = symbol_short!("addverif");
/// Topic symbol `anchor`.
pub const TOPIC_ANCHOR: Symbol = symbol_short!("anchor");
/// Topic symbol `anchrfail`.
pub const TOPIC_ANCHRFAIL: Symbol = symbol_short!("anchrfail");
/// Topic symbol `anchrxhst`.
pub const TOPIC_ANCHRXHST: Symbol = symbol_short!("anchrxhst");
/// Topic symbol `attrevk`.
pub const TOPIC_ATTREVK: Symbol = symbol_short!("attrevk");
/// Topic symbol `cancel`.
pub const TOPIC_CANCEL: Symbol = symbol_short!("cancel");
/// Topic symbol `emdelist`.
pub const TOPIC_EMDELIST: Symbol = symbol_short!("emdelist");
/// Topic symbol `flag`.
pub const TOPIC_FLAG: Symbol = symbol_short!("flag");
/// Topic symbol `flagrsn`.
pub const TOPIC_FLAGRSN: Symbol = symbol_short!("flagrsn");
/// Topic symbol `freeze`.
pub const TOPIC_FREEZE: Symbol = symbol_short!("freeze");
/// Topic symbol `lease`.
pub const TOPIC_LEASE: Symbol = symbol_short!("lease");
/// Topic symbol `leaserevk`.
pub const TOPIC_LEASEREVK: Symbol = symbol_short!("leaserevk");
/// Topic symbol `leasernw`.
pub const TOPIC_LEASERNW: Symbol = symbol_short!("leasernw");
/// Topic symbol `leasesetl`.
pub const TOPIC_LEASESETL: Symbol = symbol_short!("leasesetl");
/// Topic symbol `netinit`.
pub const TOPIC_NETINIT: Symbol = symbol_short!("netinit");
/// Topic symbol `nomadmin`.
pub const TOPIC_NOMADMIN: Symbol = symbol_short!("nomadmin");
/// Topic symbol `nomcancel`.
pub const TOPIC_NOMCANCEL: Symbol = symbol_short!("nomcancel");
/// Topic symbol `pause`.
pub const TOPIC_PAUSE: Symbol = symbol_short!("pause");
/// Topic symbol `payment`.
pub const TOPIC_PAYMENT: Symbol = symbol_short!("payment");
/// Topic symbol `paypause`.
pub const TOPIC_PAYPAUSE: Symbol = symbol_short!("paypause");
/// Topic symbol `propose`.
pub const TOPIC_PROPOSE: Symbol = symbol_short!("propose");
/// Topic symbol `reactive`.
pub const TOPIC_REACTIVE: Symbol = symbol_short!("reactive");
/// Topic symbol `recover`.
pub const TOPIC_RECOVER: Symbol = symbol_short!("recover");
/// Topic symbol `refund`.
pub const TOPIC_REFUND: Symbol = symbol_short!("refund");
/// Topic symbol `refwin`.
pub const TOPIC_REFWIN: Symbol = symbol_short!("refwin");
/// Topic symbol `register`.
pub const TOPIC_REGISTER: Symbol = symbol_short!("register");
/// Topic symbol `regmemo`.
pub const TOPIC_REGMEMO: Symbol = symbol_short!("regmemo");
/// Topic symbol `reindex`.
pub const TOPIC_REINDEX: Symbol = symbol_short!("reindex");
/// Topic symbol `resaleroy`.
pub const TOPIC_RESALEROY: Symbol = symbol_short!("resaleroy");
/// Topic symbol `retagidx`.
pub const TOPIC_RETAGIDX: Symbol = symbol_short!("retagidx");
/// Topic symbol `rmmod`.
pub const TOPIC_RMMOD: Symbol = symbol_short!("rmmod");
/// Topic symbol `rmsettlr`.
pub const TOPIC_RMSETTLR: Symbol = symbol_short!("rmsettlr");
/// Topic symbol `rmverif`.
pub const TOPIC_RMVERIF: Symbol = symbol_short!("rmverif");
/// Topic symbol `setadmin`.
pub const TOPIC_SETADMIN: Symbol = symbol_short!("setadmin");
/// Topic symbol `setdest`.
pub const TOPIC_SETDEST: Symbol = symbol_short!("setdest");
/// Topic symbol `setfee`.
pub const TOPIC_SETFEE: Symbol = symbol_short!("setfee");
/// Topic symbol `setlisted`.
pub const TOPIC_SETLISTED: Symbol = symbol_short!("setlisted");
/// Topic symbol `setprice`.
pub const TOPIC_SETPRICE: Symbol = symbol_short!("setprice");
/// Topic symbol `setptrs`.
pub const TOPIC_SETPTRS: Symbol = symbol_short!("setptrs");
/// Topic symbol `setrecov`.
pub const TOPIC_SETRECOV: Symbol = symbol_short!("setrecov");
/// Topic symbol `setregt`.
pub const TOPIC_SETREGT: Symbol = symbol_short!("setregt");
/// Topic symbol `setresroy`.
pub const TOPIC_SETRESROY: Symbol = symbol_short!("setresroy");
/// Topic symbol `setroyal`.
pub const TOPIC_SETROYAL: Symbol = symbol_short!("setroyal");
/// Topic symbol `setroyoff`.
pub const TOPIC_SETROYOFF: Symbol = symbol_short!("setroyoff");
/// Topic symbol `settags`.
pub const TOPIC_SETTAGS: Symbol = symbol_short!("settags");
/// Topic symbol `setterms`.
pub const TOPIC_SETTERMS: Symbol = symbol_short!("setterms");
/// Topic symbol `settle`.
pub const TOPIC_SETTLE: Symbol = symbol_short!("settle");
/// Topic symbol `transfer`.
pub const TOPIC_TRANSFER: Symbol = symbol_short!("transfer");
/// Topic symbol `ttlext`.
pub const TOPIC_TTLEXT: Symbol = symbol_short!("ttlext");
/// Topic symbol `unflag`.
pub const TOPIC_UNFLAG: Symbol = symbol_short!("unflag");
/// Topic symbol `updmeta`.
pub const TOPIC_UPDMETA: Symbol = symbol_short!("updmeta");
/// Topic symbol `verify`.
pub const TOPIC_VERIFY: Symbol = symbol_short!("verify");
/// Topic symbol `verrot`.
pub const TOPIC_VERROT: Symbol = symbol_short!("verrot");

/// Topic symbol `txfrterms` (ownership transfer with terms).
pub const TOPIC_TXFRTERMS: Symbol = symbol_short!("txfrterms");

/// Topic symbol `pause_until` (scheduled pause). Longer than the 9-character
/// limit of `symbol_short!`, so it is built at runtime.
pub fn topic_pause_until(env: &Env) -> Symbol {
    Symbol::new(env, "pause_until")
}

/// Topic symbol `migbegin` (migration import window opened).
pub const TOPIC_MIGBEGIN: Symbol = symbol_short!("migbegin");
/// Topic symbol `migimp` (migrated resource imported).
pub const TOPIC_MIGIMP: Symbol = symbol_short!("migimp");
/// Topic symbol `migfin` (migration import window finalized).
pub const TOPIC_MIGFIN: Symbol = symbol_short!("migfin");
