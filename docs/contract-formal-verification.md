# Formal verification of vault-registry fee, royalty and refund math

The fee, royalty, and refund formulas live in
`contract/contracts/vault-registry/src/math.rs`. The module is `no_std` and has
no Soroban dependency. `preview_fee_split`, resale royalty capture, and
`get_remaining_refundable` all call it, so the proven code is the production
code.

## Properties

For `1 <= amount <= MAX_PRICE`, with `platform_bps + royalty_bps <= 10_000`
(enforced by `set_fee_config`):

| Harness                                | Property                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fee_split_conserves_gross`            | `platform_fee + royalty_fee + creator_remainder == amount`, `total_fee <= amount`, `creator_remainder >= 0`, and `platform_fee == destination_fee + recipient_fee`. |
| `royalty_fee_is_bounded_by_basis`      | `0 <= royalty_fee <= basis` for every rate up to 100%.                                                                                                              |
| `remaining_refundable_is_within_gross` | `0 <= remaining <= gross` whenever `0 <= refunded <= gross`.                                                                                                        |

Overflow and panic freedom are checked by Kani's default assertions over the
whole input domain, including `i128` edge values.

## Running the proofs locally

Install Kani following the instructions at
<https://model-checking.github.io/kani/>, then run:

```sh
cd contract
cargo kani -p vault-registry
```

`#[cfg(kani)]` keeps the harnesses out of normal `cargo build` and `cargo test`.

## CI

`.github/workflows/contract-formal.yml` runs the harnesses weekly and on
demand. It has `continue-on-error: true`, so a failure is reported but never
blocks a pull request.

## Unit coverage

`math.rs` also has ordinary unit tests for boundary values (zero and maximum
rates, a one-stroop amount, saturation at `i128` limits). They run with the
normal test suite. Branch coverage has not been measured yet.
