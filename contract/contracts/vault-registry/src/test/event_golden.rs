// ─── Golden event schema snapshot (#412) ──────────────────────────────────────
//
// Pins the exact on-wire topic symbol for every contract event and the schema
// version. Changing a topic string or the version without updating this table
// (and `docs/contract-events.md`) fails CI, so indexers and the TypeScript
// event decoder cannot break silently.

#[test]
fn event_schema_version_is_pinned() {
    assert_eq!(crate::events::EVENT_SCHEMA_VERSION, 1);
}

#[test]
fn event_topic_symbols_match_golden_snapshot() {
    let env = Env::default();
    let golden: &[(Symbol, &str)] = &[
        (crate::events::TOPIC_ACCADMIN, "accadmin"),
        (crate::events::TOPIC_ADDMOD, "addmod"),
        (crate::events::TOPIC_ADDSETTLR, "addsettlr"),
        (crate::events::TOPIC_ADDVERIF, "addverif"),
        (crate::events::TOPIC_ANCHOR, "anchor"),
        (crate::events::TOPIC_ANCHRFAIL, "anchrfail"),
        (crate::events::TOPIC_ANCHRXHST, "anchrxhst"),
        (crate::events::TOPIC_ATTREVK, "attrevk"),
        (crate::events::TOPIC_CANCEL, "cancel"),
        (crate::events::TOPIC_EMDELIST, "emdelist"),
        (crate::events::TOPIC_FLAG, "flag"),
        (crate::events::TOPIC_FLAGRSN, "flagrsn"),
        (crate::events::TOPIC_FREEZE, "freeze"),
        (crate::events::TOPIC_LEASE, "lease"),
        (crate::events::TOPIC_LEASEREVK, "leaserevk"),
        (crate::events::TOPIC_LEASERNW, "leasernw"),
        (crate::events::TOPIC_LEASESETL, "leasesetl"),
        (crate::events::TOPIC_NETINIT, "netinit"),
        (crate::events::TOPIC_NOMADMIN, "nomadmin"),
        (crate::events::TOPIC_NOMCANCEL, "nomcancel"),
        (crate::events::TOPIC_PAUSE, "pause"),
        (crate::events::TOPIC_PAYMENT, "payment"),
        (crate::events::TOPIC_PAYPAUSE, "paypause"),
        (crate::events::TOPIC_PROPOSE, "propose"),
        (crate::events::TOPIC_REACTIVE, "reactive"),
        (crate::events::TOPIC_RECOVER, "recover"),
        (crate::events::TOPIC_REFUND, "refund"),
        (crate::events::TOPIC_REFWIN, "refwin"),
        (crate::events::TOPIC_REGISTER, "register"),
        (crate::events::TOPIC_REGMEMO, "regmemo"),
        (crate::events::TOPIC_REINDEX, "reindex"),
        (crate::events::TOPIC_RESALEROY, "resaleroy"),
        (crate::events::TOPIC_RETAGIDX, "retagidx"),
        (crate::events::TOPIC_RMMOD, "rmmod"),
        (crate::events::TOPIC_RMSETTLR, "rmsettlr"),
        (crate::events::TOPIC_RMVERIF, "rmverif"),
        (crate::events::TOPIC_SETADMIN, "setadmin"),
        (crate::events::TOPIC_SETDEST, "setdest"),
        (crate::events::TOPIC_SETFEE, "setfee"),
        (crate::events::TOPIC_SETLISTED, "setlisted"),
        (crate::events::TOPIC_SETPRICE, "setprice"),
        (crate::events::TOPIC_SETPTRS, "setptrs"),
        (crate::events::TOPIC_SETRECOV, "setrecov"),
        (crate::events::TOPIC_SETREGT, "setregt"),
        (crate::events::TOPIC_SETRESROY, "setresroy"),
        (crate::events::TOPIC_SETROYAL, "setroyal"),
        (crate::events::TOPIC_SETROYOFF, "setroyoff"),
        (crate::events::TOPIC_SETTAGS, "settags"),
        (crate::events::TOPIC_SETTERMS, "setterms"),
        (crate::events::TOPIC_SETTLE, "settle"),
        (crate::events::TOPIC_TRANSFER, "transfer"),
        (crate::events::TOPIC_TTLEXT, "ttlext"),
        (crate::events::TOPIC_UNFLAG, "unflag"),
        (crate::events::TOPIC_VERIFY, "verify"),
        (crate::events::TOPIC_UPDMETA, "updmeta"),
        (crate::events::TOPIC_VERROT, "verrot"),
        (crate::events::TOPIC_MIGBEGIN, "migbegin"),
        (crate::events::TOPIC_MIGIMP, "migimp"),
        (crate::events::TOPIC_MIGFIN, "migfin"),
    ];
    assert_eq!(golden.len(), 59);
    for (topic, expected) in golden {
        assert_eq!(*topic, Symbol::new(&env, expected), "topic drift: {}", expected);
    }
}

#[test]
fn event_runtime_topic_symbols_match_golden_snapshot() {
    let env = Env::default();
    assert_eq!(crate::events::topic_pause_until(&env), Symbol::new(&env, "pause_until"));
    assert_eq!(crate::events::TOPIC_TXFRTERMS, Symbol::new(&env, "txfrterms"));
}
