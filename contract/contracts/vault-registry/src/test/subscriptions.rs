// ─── Subscriptions (#407) ────────────────────────────────────────────────────
//
// Creator plans, settler-recorded terms, and the timestamp boundaries of
// `subscription_status`. Timestamps are ledger seconds. The base time is
// `SUB_T0`, and the plan used below is a 100 s term with a 50 s grace window,
// so the first term expires at `SUB_T0 + 100` and grace ends at `SUB_T0 + 150`.

const SUB_T0: u64 = 1_000;

fn sub_set_time(env: &Env, timestamp: u64) {
    env.ledger().with_mut(|li| li.timestamp = timestamp);
}

fn sub_tx(env: &Env, label: &str) -> String {
    String::from_str(env, label)
}

fn sub_setup<'a>() -> (Env, Address, Address, Address, String, VaultRegistryClient<'a>) {
    let (env, creator, settler, holder, client) = lease_setup();
    let id = register_priced(&env, &creator, &client, "subscribe01", 10i128);
    client.set_subscription_plan(&id, &100u64, &10i128, &50u64);
    sub_set_time(&env, SUB_T0);
    (env, creator, settler, holder, id, client)
}

#[test]
fn subscription_plan_rejects_out_of_range_terms_and_accepts_the_limits() {
    let (_env, _creator, _settler, _holder, id, client) = sub_setup();

    for (period, price, grace) in [
        (0u64, 10i128, 0u64),
        (MAX_SUBSCRIPTION_PERIOD_SECS + 1, 10, 0),
        (100, 0, 0),
        (100, MAX_PRICE + 1, 0),
        (100, 10, 101),
    ] {
        assert_eq!(
            client.try_set_subscription_plan(&id, &period, &price, &grace),
            Err(Ok(Error::InvalidSubscriptionPlan)),
            "period={period} price={price} grace={grace} must be rejected"
        );
    }

    // The limits themselves are valid: a one-second term, the longest term,
    // and grace equal to the period.
    client.set_subscription_plan(&id, &1u64, &1i128, &0u64);
    client.set_subscription_plan(
        &id,
        &MAX_SUBSCRIPTION_PERIOD_SECS,
        &MAX_PRICE,
        &MAX_SUBSCRIPTION_PERIOD_SECS,
    );
    let plan = client.get_subscription_plan(&id);
    assert_eq!(plan.period_secs, MAX_SUBSCRIPTION_PERIOD_SECS);
    assert_eq!(plan.price_per_period, MAX_PRICE);
    assert_eq!(plan.grace_secs, MAX_SUBSCRIPTION_PERIOD_SECS);
    assert!(plan.active);
}

#[test]
fn subscription_status_changes_exactly_at_expiry_and_grace_end() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    let first = client.subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-sub-1"));
    assert_eq!(first.expiry_timestamp, SUB_T0 + 100);
    assert_eq!(first.grace_secs, 50);

    for (timestamp, expected) in [
        (SUB_T0, SubscriptionStatus::Active),
        (SUB_T0 + 99, SubscriptionStatus::Active),
        (SUB_T0 + 100, SubscriptionStatus::GracePeriod),
        (SUB_T0 + 149, SubscriptionStatus::GracePeriod),
        (SUB_T0 + 150, SubscriptionStatus::Expired),
    ] {
        sub_set_time(&env, timestamp);
        assert_eq!(
            client.subscription_status(&holder, &id),
            expected,
            "status at timestamp {timestamp}"
        );
    }
}

#[test]
fn zero_grace_goes_straight_from_active_to_expired_at_expiry() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    client.set_subscription_plan(&id, &100u64, &10i128, &0u64);
    client.subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-zero"));

    sub_set_time(&env, SUB_T0 + 99);
    assert_eq!(client.subscription_status(&holder, &id), SubscriptionStatus::Active);
    sub_set_time(&env, SUB_T0 + 100);
    assert_eq!(client.subscription_status(&holder, &id), SubscriptionStatus::Expired);
}

#[test]
fn extensions_start_at_the_later_of_now_and_current_expiry() {
    let (env, _creator, settler, holder, id, client) = sub_setup();

    // First term from now (1000): expires at 1100.
    let first = client.subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-a"));
    assert_eq!(first.expiry_timestamp, SUB_T0 + 100);

    // Early payment at 1050 extends from the current expiry, not from now.
    sub_set_time(&env, SUB_T0 + 50);
    let second =
        client.extend_subscription(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-b"));
    assert_eq!(second.expiry_timestamp, SUB_T0 + 200);

    // After the grace window (200 + 50 = 250) the term restarts from now.
    sub_set_time(&env, SUB_T0 + 300);
    let third = client.subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-c"));
    assert_eq!(third.expiry_timestamp, SUB_T0 + 400);
    assert_eq!(client.subscription_status(&holder, &id), SubscriptionStatus::Active);
    assert_eq!(client.get_subscription(&holder, &id).expiry_timestamp, SUB_T0 + 400);
}

#[test]
fn extend_subscription_requires_an_existing_term() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    assert_eq!(
        client.try_extend_subscription(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-x")),
        Err(Ok(Error::NotFound))
    );
    assert_eq!(
        client.try_subscription_status(&holder, &id),
        Err(Ok(Error::NotFound))
    );
}

#[test]
fn subscription_payment_must_match_the_plan_price() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    assert_eq!(
        client.try_subscribe(&settler, &holder, &id, &9i128, &sub_tx(&env, "tx-low")),
        Err(Ok(Error::PaymentAmountMismatch))
    );
}

#[test]
fn disabling_a_plan_blocks_new_terms_but_not_paid_ones() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    client.subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-paid"));

    client.disable_subscription_plan(&id);
    assert!(!client.get_subscription_plan(&id).active);

    let newcomer = Address::generate(&env);
    assert_eq!(
        client.try_subscribe(&settler, &newcomer, &id, &10i128, &sub_tx(&env, "tx-new")),
        Err(Ok(Error::SubscriptionPlanInactive))
    );
    assert_eq!(
        client.try_extend_subscription(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-ext")),
        Err(Ok(Error::SubscriptionPlanInactive))
    );

    // The paid term keeps its schedule: still in grace at 1120.
    sub_set_time(&env, SUB_T0 + 120);
    assert_eq!(
        client.subscription_status(&holder, &id),
        SubscriptionStatus::GracePeriod
    );
}

#[test]
fn subscribing_without_a_plan_is_rejected_as_inactive() {
    let (env, _creator, settler, holder, _id, client) = sub_setup();
    let bare = register_priced(
        &env,
        &Address::generate(&env),
        &client,
        "subnoplan1",
        10i128,
    );
    assert_eq!(
        client.try_subscribe(&settler, &holder, &bare, &10i128, &sub_tx(&env, "tx-bare")),
        Err(Ok(Error::SubscriptionPlanInactive))
    );
}

#[test]
fn recorded_terms_keep_the_grace_window_they_started_with() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    client.subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-grace"));

    // Removing grace from the plan must not shorten the term already paid.
    client.set_subscription_plan(&id, &100u64, &10i128, &0u64);

    sub_set_time(&env, SUB_T0 + 120);
    assert_eq!(
        client.subscription_status(&holder, &id),
        SubscriptionStatus::GracePeriod
    );
    assert_eq!(client.get_subscription(&holder, &id).grace_secs, 50);
}

#[test]
fn subscriptions_respect_the_buyer_allowlist() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    client.set_access_policy(&id, &AccessPolicy::Allowlist);

    assert_eq!(
        client.try_subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-gate")),
        Err(Ok(Error::BuyerNotAllowlisted))
    );

    let mut buyers = Vec::new(&env);
    buyers.push_back(holder.clone());
    client.grant_buyer_access(&id, &buyers);
    assert!(matches!(
        client.try_subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-gate-ok")),
        Ok(Ok(_))
    ));
}

#[test]
fn subscription_start_plus_period_overflow_is_rejected() {
    let (env, _creator, settler, holder, id, client) = sub_setup();
    client.set_subscription_plan(&id, &MAX_SUBSCRIPTION_PERIOD_SECS, &10i128, &0u64);

    sub_set_time(&env, u64::MAX - 10);
    assert_eq!(
        client.try_subscribe(&settler, &holder, &id, &10i128, &sub_tx(&env, "tx-ovf")),
        Err(Ok(Error::SubscriptionOverflow))
    );
}
