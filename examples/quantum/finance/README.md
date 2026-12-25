# Finance & Quantitative Pricing (25 Quantum Workflows)

> Amplitude estimation for quadratic speedup in Monte Carlo derivative pricing, QAOA portfolio selection, and risk-correlation sampling.

Every workflow below includes a **`.sq` JSON visual diagram** (22–25 connected blocks, zero BPMN blocks, loadable directly in **Flow Canvas**) and a **`.rs` standalone zero-crate Rust executable** invoking `sqv-engine`.

| ID | Title | Blocks | Hardware Target | Noise | SDK Format | Files |
|---|---|---:|---|---|---|---|
| `Q001` | European Call Option Amplitude Estimation | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q001_european-call-option-amplitude-estimation.sq) · [rust](Q001_european-call-option-amplitude-estimation.rs) |
| `Q002` | Asian Path-Dependent Option Tail Risk | 23 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q002_asian-path-dependent-option-tail-risk.sq) · [rust](Q002_asian-path-dependent-option-tail-risk.rs) |
| `Q003` | Barrier Knock-Out Derivative Pricing | 23 | `grid-9` | `neutral-atom-like` | `qiskit` | [diagram](Q003_barrier-knock-out-derivative-pricing.sq) · [rust](Q003_barrier-knock-out-derivative-pricing.rs) |
| `Q004` | Value-at-Risk (99% VaR) Capital Reserve | 23 | `line-5` | `light-depolarizing` | `cirq` | [diagram](Q004_value-at-risk-99-var-capital-reserve.sq) · [rust](Q004_value-at-risk-99-var-capital-reserve.rs) |
| `Q005` | Conditional VaR (CVaR) Stress Test | 23 | `line-5-directed` | `superconducting-like` | `braket` | [diagram](Q005_conditional-var-cvar-stress-test.sq) · [rust](Q005_conditional-var-cvar-stress-test.rs) |
| `Q006` | Discrete Markowitz Portfolio Selection | 23 | `grid-9` | `trapped-ion-like` | `pennylane` | [diagram](Q006_discrete-markowitz-portfolio-selection.sq) · [rust](Q006_discrete-markowitz-portfolio-selection.rs) |
| `Q007` | Multi-Period Tax-Loss Harvesting | 23 | `line-5` | `neutral-atom-like` | `qsharp` | [diagram](Q007_multi-period-tax-loss-harvesting.sq) · [rust](Q007_multi-period-tax-loss-harvesting.rs) |
| `Q008` | Cross-Currency FX Triangular Arbitrage | 23 | `line-5-directed` | `light-depolarizing` | `quil` | [diagram](Q008_cross-currency-fx-triangular-arbitrage.sq) · [rust](Q008_cross-currency-fx-triangular-arbitrage.rs) |
| `Q009` | Credit Default Correlation Basket | 23 | `grid-9` | `superconducting-like` | `qasm3` | [diagram](Q009_credit-default-correlation-basket.sq) · [rust](Q009_credit-default-correlation-basket.rs) |
| `Q010` | Counterparty CVA Exposure Simulation | 23 | `ring-12` | `trapped-ion-like` | `qasm2` | [diagram](Q010_counterparty-cva-exposure-simulation.sq) · [rust](Q010_counterparty-cva-exposure-simulation.rs) |
| `Q011` | Repo Collateral Haircut Optimization | 23 | `line-5-directed` | `neutral-atom-like` | `qiskit` | [diagram](Q011_repo-collateral-haircut-optimization.sq) · [rust](Q011_repo-collateral-haircut-optimization.rs) |
| `Q012` | Mortgage Prepayment Rate Scenario Pruning | 23 | `grid-9` | `light-depolarizing` | `cirq` | [diagram](Q012_mortgage-prepayment-rate-scenario-pruning.sq) · [rust](Q012_mortgage-prepayment-rate-scenario-pruning.rs) |
| `Q013` | Corporate Bond Index Tracking Subset | 23 | `line-5` | `superconducting-like` | `braket` | [diagram](Q013_corporate-bond-index-tracking-subset.sq) · [rust](Q013_corporate-bond-index-tracking-subset.rs) |
| `Q014` | High-Frequency Order-Book Liquidation | 23 | `line-5-directed` | `trapped-ion-like` | `pennylane` | [diagram](Q014_high-frequency-order-book-liquidation.sq) · [rust](Q014_high-frequency-order-book-liquidation.rs) |
| `Q015` | Sovereign Yield-Curve Factor PCA | 23 | `grid-9` | `neutral-atom-like` | `qsharp` | [diagram](Q015_sovereign-yield-curve-factor-pca.sq) · [rust](Q015_sovereign-yield-curve-factor-pca.rs) |
| `Q016` | ETF Creation-Redemption Basket Match | 23 | `line-5` | `light-depolarizing` | `quil` | [diagram](Q016_etf-creation-redemption-basket-match.sq) · [rust](Q016_etf-creation-redemption-basket-match.rs) |
| `Q017` | Intraday Margin Collateral Reallocation | 23 | `line-5-directed` | `superconducting-like` | `qasm3` | [diagram](Q017_intraday-margin-collateral-reallocation.sq) · [rust](Q017_intraday-margin-collateral-reallocation.rs) |
| `Q018` | Pension Asset-Liability Duration Match | 23 | `grid-9` | `trapped-ion-like` | `qasm2` | [diagram](Q018_pension-asset-liability-duration-match.sq) · [rust](Q018_pension-asset-liability-duration-match.rs) |
| `Q019` | Crypto Perpetual Funding Arbitrage | 23 | `line-5` | `neutral-atom-like` | `qiskit` | [diagram](Q019_crypto-perpetual-funding-arbitrage.sq) · [rust](Q019_crypto-perpetual-funding-arbitrage.rs) |
| `Q020` | Merger Arbitrage Spread Factor Hedge | 23 | `line-5-directed` | `light-depolarizing` | `cirq` | [diagram](Q020_merger-arbitrage-spread-factor-hedge.sq) · [rust](Q020_merger-arbitrage-spread-factor-hedge.rs) |
| `Q021` | Private Credit Covenant Breach Clustering | 23 | `grid-9` | `superconducting-like` | `braket` | [diagram](Q021_private-credit-covenant-breach-clustering.sq) · [rust](Q021_private-credit-covenant-breach-clustering.rs) |
| `Q022` | Clearinghouse Default Fund Sizing | 23 | `ring-12` | `trapped-ion-like` | `pennylane` | [diagram](Q022_clearinghouse-default-fund-sizing.sq) · [rust](Q022_clearinghouse-default-fund-sizing.rs) |
| `Q023` | Commodity Futures Roll-Yield Schedule | 23 | `line-5-directed` | `neutral-atom-like` | `qsharp` | [diagram](Q023_commodity-futures-roll-yield-schedule.sq) · [rust](Q023_commodity-futures-roll-yield-schedule.rs) |
| `Q024` | Treasury Cash-Pool Netting Matrix | 23 | `grid-9` | `light-depolarizing` | `quil` | [diagram](Q024_treasury-cash-pool-netting-matrix.sq) · [rust](Q024_treasury-cash-pool-netting-matrix.rs) |
| `Q025` | Algorithmic Pairs-Trading Cointegration | 23 | `line-5` | `superconducting-like` | `qasm3` | [diagram](Q025_algorithmic-pairs-trading-cointegration.sq) · [rust](Q025_algorithmic-pairs-trading-cointegration.rs) |
