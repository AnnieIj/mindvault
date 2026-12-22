# Vault Registry WASM Size Budget

Issue: `#393` — enforce a hard WASM byte ceiling and audit the release profile.

Soroban enforces a maximum contract WASM size and charges deployment and
execution costs per byte. The `vault-registry` contract exposes 155 public
functions, so its optimized binary must be measured and capped in CI.

## Release profile audit

`contract/Cargo.toml` defines `[profile.release]`:

| Setting            | Value       | Purpose                                               |
| ------------------ | ----------- | ----------------------------------------------------- |
| `opt-level`        | `"z"`       | Optimize for smallest code size.                      |
| `lto`              | `true`      | Cross-crate inlining and dead-code removal.           |
| `codegen-units`    | `1`         | Let LLVM see the whole crate; enables smaller output. |
| `panic`            | `"abort"`   | Remove unwind tables and landing pads.                |
| `strip`            | `"symbols"` | Remove debug symbols and the WASM name section.       |
| `debug`            | `0`         | No DWARF data.                                        |
| `debug-assertions` | `false`     | Remove `debug_assert!` checks.                        |
| `overflow-checks`  | `true`      | Keep arithmetic overflow checks for safety.           |

This is the recommended Soroban release profile. `stellar contract build
--optimize` runs the Stellar WASM optimizer on top of the Cargo output. No
further profile change was needed; the remaining savings come from code.

## Hard ceiling

The ceiling is **114,688 bytes (112 KB)**, enforced by
`scripts/check-wasm-size.mjs` from:

- `.github/workflows/contract-ci.yml` (build-and-test and security-and-size jobs)
- `contract/contracts/vault-registry/Makefile` (`make preflight`)

The check exits non-zero when the artifact size is greater than the ceiling.
The ceiling was raised from 96 KB to 112 KB when access leases, anchor
back-off, and cursor-based page listings landed (see `contract/README.md`).
If a real feature needs more room, raise the ceiling in the script invocation
in both CI and the Makefile, update this table, and explain the growth in the
PR.

## Running the check

```bash
# From the repository root, after building the optimized artifact:
cd contract && stellar contract build --optimize
cd ..
node scripts/check-wasm-size.mjs \
  --wasm contract/target/wasm32v1-none/release/vault_registry.wasm \
  --max-bytes 114688
```

Or `pnpm contract:wasm:size` from the repository root using the default
artifact path.

Flags:

- `--wasm <path>` — artifact to check (default:
  `contract/target/wasm32v1-none/release/vault_registry.wasm`).
- `--max-bytes <n>` — hard ceiling (default: `114688`, or `WASM_MAX_BYTES`).
- `--top <n>` — number of hotspots to list (default: `20`).

Exit codes: `0` within budget, `1` over budget, `2` missing or invalid
artifact.

## Size hotspots

The script always prints a section breakdown (Type, Import, Function, Code,
Data, Custom, etc.) parsed directly from the WASM binary. For per-function
hotspots it uses, in order:

1. `twiggy top -n <N> <wasm>` when `twiggy` is on `PATH`
   (`cargo install twiggy`).
2. `wasm-objdump -h <wasm>` plus the WASM name section when `wasm-objdump` is
   on `PATH` (`apt-get install wabt`).
3. A built-in parser for the WASM name section, which names the largest
   function bodies. Release builds strip symbols, so this is usually empty;
   `twiggy` or `wasm-objdump` on an unstripped `cargo build --release` output
   gives the most detail.

Show only the hotspots without enforcing the ceiling:

```bash
node scripts/check-wasm-size.mjs --max-bytes 999999999
```

## Bloat removed

- Replaced the four `.expect("...")` panic messages in
  `bump_listed_count` and `bump_creator_listed_count` (in
  `contract/contracts/vault-registry/src/lib.rs`) with a bare `panic!()`.
  The checked arithmetic and trap behaviour are unchanged, but the message
  strings and their formatting code are no longer included in the binary.
- Audited the release profile and confirmed it already uses the smallest
  Soroban settings (`opt-level = "z"`, LTO, one codegen unit, `panic =
"abort"`, stripped symbols).
- The contract has no remaining `format!` calls or `expect` messages outside
  tests; the one generic helper (`bump_persistent`) is only instantiated for
  `DataKey` and `AuxKey`.

`scripts/check-wasm-size.test.mjs` covers the parser, the budget decision, and
the CLI exit codes (`0`, `1`, `2`).
