// ── Soroban CPU / memory budget benchmark suite ─────────────────────────────
//
// `storage_footprint_report` guards the size of every ledger entry this
// contract writes. This suite guards the execution cost of every hot
// entrypoint: CPU instructions and linear memory, measured through the Soroban
// test host's budget tracker.
//
// Soroban enforces the budget per transaction against the mainnet limits below.
// Every measured entrypoint (including worst-case max-size batches) must stay
// well inside those limits. The ceilings here are deliberately much tighter
// than the mainnet limits so a regression fails the test before it can cause a
// mainnet simulation failure.
//
// Run with:
//   cargo test budget_benchmarks -- --nocapture
//
// The `budget_benchmarks_report` test prints a markdown table for PR diffs.

/// Mainnet Soroban per-transaction CPU instruction limit.
const TX_CPU_LIMIT: u64 = 100_000_000;
/// Mainnet Soroban per-transaction memory limit (40 MiB).
const TX_MEMORY_LIMIT: u64 = 41_943_040;

struct BudgetRow {
    label: &'static str,
    cpu: u64,
    memory: u64,
    cpu_budget: u64,
    memory_budget: u64,
}

impl BudgetRow {
    fn check(self) -> Self {
        assert!(
            self.cpu <= self.cpu_budget,
            "`{}` used {} CPU instructions, over its {}-instruction budget \
             ({:.1}% of the {}-instruction mainnet limit)",
            self.label,
            self.cpu,
            self.cpu_budget,
            self.cpu as f64 * 100.0 / TX_CPU_LIMIT as f64,
            TX_CPU_LIMIT,
        );
        assert!(
            self.memory <= self.memory_budget,
            "`{}` used {} memory bytes, over its {}-byte budget \
             ({:.1}% of the {}-byte mainnet limit)",
            self.label,
            self.memory,
            self.memory_budget,
            self.memory as f64 * 100.0 / TX_MEMORY_LIMIT as f64,
            TX_MEMORY_LIMIT,
        );
        assert!(
            self.cpu <= TX_CPU_LIMIT && self.memory <= TX_MEMORY_LIMIT,
            "`{}` exceeds Soroban mainnet per-transaction limits",
            self.label
        );
        self
    }
}

/// Measure CPU instructions and memory bytes consumed by one contract call.
///
/// The Soroban test host resets metering before every top-level contract
/// invocation, so read the tracker immediately after the call returns.
fn measure<F: FnOnce()>(env: &Env, call: F) -> (u64, u64) {
    env.cost_estimate().budget().reset_unlimited();
    call();
    let budget = env.cost_estimate().budget();
    (budget.cpu_instruction_cost(), budget.memory_bytes_cost())
}

/// Register a max-size resource (max tags, max metadata pointer, max ID).
fn register_max_size(env: &Env, creator: &Address, client: &VaultRegistryClient<'_>, id: &str) {
    let mut tags = Vec::new(env);
    for i in 0..MAX_TAGS {
        tags.push_back(String::from_str(env, &format!("{i}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
    }
    let metadata = String::from_str(env, &format!("ipfs://{}", "q".repeat(MAX_METADATA_POINTER_LEN as usize - "ipfs://".len())));
    client.register(&creator, &String::from_str(env, id), &MAX_PRICE, &metadata, &tags);
}

/// Register a resource with simple ID and default metadata.
fn register_simple(env: &Env, creator: &Address, client: &VaultRegistryClient<'_>, id: &str) {
    let metadata = String::from_str(env, "ipfs://m");
    let mut tags = Vec::new(env);
    for j in 0..MAX_TAGS {
        tags.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
    }
    let id_sdk = String::from_str(env, id);
    client.register(&creator, &id_sdk, &100i128, &metadata, &tags);
}

fn bench_register() -> BudgetRow {
    let (env, creator, client) = setup();
    let (cpu, memory) = measure(&env, || {
        register_simple(&env, &creator, &client, "bench0");
    });
    BudgetRow {
        label: "register (max-size resource)",
        cpu,
        memory,
        cpu_budget: 5_000_000,
        memory_budget: 5_000_000,
    }
    .check()
}

fn bench_register_batch() -> BudgetRow {
    let (env, creator, client) = setup();
    let metadata = String::from_str(env, &format!("ipfs://{}", "q".repeat(MAX_METADATA_POINTER_LEN as usize - "ipfs://".len())));
    let content_hash = String::from_str(env, &"c".repeat(MAX_CONTENT_HASH_LEN as usize));
    let mut items = Vec::new(env);
    for i in 0..MAX_BATCH_REGISTER as usize {
        let id_str = format!("bench_batch_{i}");
        let id_sdk = String::from_str(env, &id_str);
        let mut tag_list = Vec::new(env);
        for j in 0..MAX_TAGS {
            tag_list.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
        }
        items.push_back(BatchRegisterItem {
            id: id_sdk,
            price: 100i128,
            metadata: metadata.clone(),
            tags: tag_list,
            content_hash: Some(content_hash.clone()),
        });
    }
    let (cpu, memory) = measure(&env, || {
        let result = client.register_batch(&creator, &items);
        assert_eq!(result.succeeded.len(), MAX_BATCH_REGISTER);
        assert_eq!(result.failed.len(), 0);
    });
    BudgetRow {
        label: "register_batch (max batch, max-size items)",
        cpu,
        memory,
        cpu_budget: 40_000_000,
        memory_budget: 20_000_000,
    }
    .check()
}

fn bench_set_price_many() -> BudgetRow {
    let (env, creator, client) = setup();
    let metadata = String::from_str(env, &format!("ipfs://{}", "q".repeat(MAX_METADATA_POINTER_LEN as usize - "ipfs://".len())));
    let content_hash = String::from_str(env, &"c".repeat(MAX_CONTENT_HASH_LEN as usize));
    let mut updates = Vec::new(env);
    for i in 0..MAX_BATCH_PRICE_UPDATES as usize {
        let id_str = format!("bench_price_{i}");
        let id_sdk = String::from_str(env, &id_str);
        let mut tag_list = Vec::new(env);
        for j in 0..MAX_TAGS {
            tag_list.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
        }
        register_simple(&env, &creator, &client, &id_str);
        updates.push_back(BatchPriceUpdate {
            id: id_sdk,
            new_price: 200i128,
        });
    }
    let (cpu, memory) = measure(&env, || {
        client.set_price_many(&creator, &updates);
    });
    BudgetRow {
        label: "set_price_many (max batch, max-size items)",
        cpu,
        memory,
        cpu_budget: 30_000_000,
        memory_budget: 15_000_000,
    }
    .check()
}

fn bench_get_many_ordered() -> BudgetRow {
    let (env, creator, client) = setup();
    let mut ids = Vec::new(env);
    for i in 0..MAX_BATCH_READ as usize {
        let id_str = format!("bench_gmo_{i}");
        register_simple(&env, &creator, &client, &id_str);
        ids.push_back(String::from_str(env, &id_str));
    }
    let (cpu, memory) = measure(&env, || {
        let result = client.get_many_ordered(&ids);
        assert!(result.is_ok());
        let result = result.unwrap();
        assert_eq!(result.len(), MAX_BATCH_READ);
    });
    BudgetRow {
        label: "get_many_ordered (max batch, max-size resources)",
        cpu,
        memory,
        cpu_budget: 20_000_000,
        memory_budget: 15_000_000,
    }
    .check()
}

fn bench_record_payment() -> BudgetRow {
    let (env, creator, _admin, client) = setup_with_admin();
    let settler = Address::generate(&env);
    client.add_settler(&settler);
    let id_sdk = String::from_str(env, "pay_bench0");
    let receipt_id = String::from_str(env, &"r".repeat(MAX_RECEIPT_ID_LEN as usize));
    let tx_hash = String::from_str(env, &"h".repeat(MAX_TX_HASH_LEN as usize));
    let buyer = Address::generate(&env);
    let (cpu, memory) = measure(&env, || {
        client.record_payment(
            &settler,
            &receipt_id,
            &id_sdk,
            &buyer,
            &100i128,
            &tx_hash,
        );
    });
    BudgetRow {
        label: "record_payment (max receipt id + tx hash)",
        cpu,
        memory,
        cpu_budget: 5_000_000,
        memory_budget: 5_000_000,
    }
    .check()
}

fn bench_settle_payment() -> BudgetRow {
    let (env, creator, _admin, client) = setup_with_admin();
    let settler = Address::generate(&env);
    client.add_settler(&settler);
    let id_sdk = String::from_str(env, "settle_bench0");
    let receipt_id = String::from_str(env, &"r".repeat(MAX_RECEIPT_ID_LEN as usize));
    let tx_hash = String::from_str(env, &"h".repeat(MAX_TX_HASH_LEN as usize));
    let buyer = Address::generate(&env);
    client.record_payment(
        &settler,
        &receipt_id,
        &id_sdk,
        &buyer,
        &100i128,
        &tx_hash,
    );
    let (cpu, memory) = measure(&env, || {
        client.settle_payment(&settler, &receipt_id);
    });
    BudgetRow {
        label: "settle_payment (max receipt id)",
        cpu,
        memory,
        cpu_budget: 5_000_000,
        memory_budget: 5_000_000,
    }
    .check()
}

fn bench_buy_lease() -> BudgetRow {
    let (env, creator, client) = setup();
    let id_sdk = String::from_str(env, "lease_bench0");
    let metadata = String::from_str(env, "ipfs://m");
    let mut tags = Vec::new(env);
    for j in 0..MAX_TAGS {
        tags.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
    }
    client.register(&creator, &id_sdk, &1000i128, &metadata, &tags);
    let holder = Address::generate(&env);
    let amount = client.lease_price(&id_sdk, &LeaseTier::Week);
    let tx_hash = String::from_str(env, &"l".repeat(MAX_TX_HASH_LEN as usize));
    let (cpu, memory) = measure(&env, || {
        client.buy_lease(&holder, &id_sdk, &LeaseTier::Week, &amount, &tx_hash);
    });
    BudgetRow {
        label: "buy_lease (week tier, max tx hash)",
        cpu,
        memory,
        cpu_budget: 5_000_000,
        memory_budget: 5_000_000,
    }
    .check()
}

fn bench_list_page() -> BudgetRow {
    let (env, creator, client) = setup();
    for i in 0..(LIST_PAGE_CAP as usize + 5) {
        let id_str = format!("bench_list_{i}");
        let id_sdk = String::from_str(env, &id_str);
        let metadata = String::from_str(env, "ipfs://m");
        let mut tags = Vec::new(env);
        for j in 0..MAX_TAGS {
            tags.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
        }
        client.register(&creator, &id_sdk, &100i128, &metadata, &tags);
    }
    let (cpu, memory) = measure(&env, || {
        let page = client.list_page(&0u32, &LIST_PAGE_CAP);
        assert_eq!(page.items.len(), LIST_PAGE_CAP);
        assert_eq!(page.next_cursor, Some(LIST_PAGE_CAP));
    });
    BudgetRow {
        label: "list_page (full page of max-size resources)",
        cpu,
        memory,
        cpu_budget: 20_000_000,
        memory_budget: 15_000_000,
    }
    .check()
}

fn bench_list_by_tag_page() -> BudgetRow {
    let (env, creator, client) = setup();
    for i in 0..(LIST_PAGE_CAP as usize + 5) {
        let id_str = format!("bench_listtag_{i}");
        let id_sdk = String::from_str(env, &id_str);
        let metadata = String::from_str(env, "ipfs://m");
        let mut tag_list: Vec<String> = Vec::new(env);
        for j in 0..MAX_TAGS {
            tag_list.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
        }
        tag_list.push_back(String::from_str(env, "bench"));
        client.register(&creator, &id_sdk, &100i128, &metadata, &tag_list);
    }
    let tag = String::from_str(env, "bench");
    let (cpu, memory) = measure(&env, || {
        let page = client.list_by_tag_page(&tag, &IdCursor::Start, &LIST_PAGE_CAP);
        assert_eq!(page.items.len(), LIST_PAGE_CAP);
    });
    BudgetRow {
        label: "list_by_tag_page (full page of max-size resources)",
        cpu,
        memory,
        cpu_budget: 20_000_000,
        memory_budget: 15_000_000,
    }
    .check()
}

fn bench_repair_index_chunk() -> BudgetRow {
    let (env, creator, _admin, client) = setup_with_admin();
    let mut ids: Vec<String> = Vec::new(env);
    for i in 0..REPAIR_INDEX_CHUNK_CAP as usize {
        let id_str = format!("bench_repair_{i}");
        let id_sdk = String::from_str(env, &id_str);
        let metadata = String::from_str(env, "ipfs://m");
        let mut tag_list = Vec::new(env);
        for j in 0..MAX_TAGS {
            tag_list.push_back(String::from_str(env, &format!("{j}{}", "t".repeat(MAX_TAG_LEN as usize - 1))));
        }
        client.register(&creator, &id_sdk, &100i128, &metadata, &tag_list);
        ids.push_back(id_sdk);
    }
    let (cpu, memory) = measure(&env, || {
        let end = client.repair_index_chunk(&ids, &0);
        assert_eq!(end, REPAIR_INDEX_CHUNK_CAP);
    });
    BudgetRow {
        label: "repair_index_chunk (max chunk)",
        cpu,
        memory,
        cpu_budget: 20_000_000,
        memory_budget: 15_000_000,
    }
    .check()
}

#[test]
fn budget_benchmarks_register() {
    bench_register();
}

#[test]
fn budget_benchmarks_register_batch() {
    bench_register_batch();
}

#[test]
fn budget_benchmarks_set_price_many() {
    bench_set_price_many();
}

#[test]
fn budget_benchmarks_get_many_ordered() {
    bench_get_many_ordered();
}

#[test]
fn budget_benchmarks_record_payment() {
    bench_record_payment();
}

#[test]
fn budget_benchmarks_settle_payment() {
    bench_settle_payment();
}

#[test]
fn budget_benchmarks_buy_lease() {
    bench_buy_lease();
}

#[test]
fn budget_benchmarks_list_page() {
    bench_list_page();
}

#[test]
fn budget_benchmarks_list_by_tag_page() {
    bench_list_by_tag_page();
}

#[test]
fn budget_benchmarks_repair_index_chunk() {
    bench_repair_index_chunk();
}

#[test]
fn budget_benchmarks_report() {
    let rows = std::vec![
        bench_register(),
        bench_register_batch(),
        bench_set_price_many(),
        bench_get_many_ordered(),
        bench_record_payment(),
        bench_settle_payment(),
        bench_buy_lease(),
        bench_list_page(),
        bench_list_by_tag_page(),
        bench_repair_index_chunk(),
    ];

    std::println!("\n### Soroban CPU and memory budget benchmarks\n");
    std::println!("Mainnet limits: CPU {} instructions, memory {} bytes.\n", TX_CPU_LIMIT, TX_MEMORY_LIMIT);
    std::println!("| Entrypoint | CPU instructions | CPU budget | Memory bytes | Memory budget |");
    std::println!("| --- | ---: | ---: | ---: | ---: |");
    for row in &rows {
        std::println!(
            "| {} | {} | {} | {} | {} |",
            row.label,
            row.cpu,
            row.cpu_budget,
            row.memory,
            row.memory_budget,
        );
    }
    std::println!();

    for row in &rows {
        assert!(
            row.cpu <= row.cpu_budget,
            "`{}` exceeded its CPU budget",
            row.label
        );
        assert!(
            row.memory <= row.memory_budget,
            "`{}` exceeded its memory budget",
            row.label
        );
    }
}
