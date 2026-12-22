default: build

all: test

test: build
	cargo test

build:
	stellar contract build
	@ls -l target/wasm32v1-none/release/*.wasm

fmt:
	cargo fmt --all

clean:
	cargo clean

# Run all locally-verifiable pre-deploy checks in one step.
# Mirrors what .github/workflows/contract-ci.yml enforces in CI:
#   1. cargo test   — full test suite including event-schema and workflow tests
#   2. optimized build + WASM size guard (budget: 114,688 bytes; see
#      docs/contract-wasm-size-budget.md)
#   3. no_std compatibility check
#
# See docs/contract-upgrade-checklist.md for the full deployment checklist,
# including network, contract ID, and client binding regeneration steps that
# cannot be automated here.
# Print the storage footprint report (see docs/contract-storage-footprint.md).
# The same test also enforces the per-entry budgets during `make test`.
footprint:
	cargo test storage_footprint_report -- --nocapture

preflight:
	@echo "==> [1/3] Running tests..."
	cargo test
	@echo "==> [2/3] Building optimized WASM..."
	stellar contract build --manifest-path Cargo.toml --optimize
	@WASM=target/wasm32v1-none/release/vault_registry.wasm; \
	echo "    Checking WASM size and hotspots..."; \
	node ../../../scripts/check-wasm-size.mjs --wasm "$$WASM" --max-bytes 114688
	@echo "==> [3/3] Checking no_std compatibility..."
	cargo build --release --target wasm32-unknown-unknown --no-default-features
	@echo "==> preflight passed."

.PHONY: default all test build fmt clean footprint preflight
