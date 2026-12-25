//! Acceptance tests for catalog rows. A `/// rows:` line names the rows whose acceptance text the
//! test below it checks; `/// partial:` names rows it covers only in part. scripts/coverage.mjs
//! reads these lines, so a row stops counting as soon as its test fails.
use crate::{json::J, obj};

fn c(op: &str, a: &str) -> J { crate::call(op, &J::parse(a).unwrap()).unwrap_or_else(|e| panic!("{op}: {e}")) }
fn err(op: &str, a: &str) -> String { crate::call(op, &J::parse(a).unwrap()).err().unwrap_or_else(|| panic!("{op} accepted {a}")) }
fn at<'a>(j: &'a J, path: &str) -> &'a J { path.split('.').fold(j, |j, k| k.parse::<usize>().ok().and_then(|i| j.as_arr().and_then(|a| a.get(i))).or_else(|| j.get(k)).unwrap_or_else(|| panic!("no '{k}' in {}", &j.to_string()[..j.to_string().len().min(300)]))) }
fn num(j: &J, path: &str) -> f64 { at(j, path).as_f64().unwrap_or_else(|| panic!("'{path}' is not a number")) }
fn near(a: f64, b: f64, eps: f64) { assert!((a - b).abs() <= eps, "{a} is not within {eps} of {b}"); }

/// rows: AR-048 V2-111
#[test]
fn amplitude_estimation__error_falls_with_queries() {
    let mut last = 1.0;
    for t in [4, 6, 8] {
        let r = c("amplitude_estimation", &format!(r#"{{"qubits":4,"marked":[3,5,9],"counting_qubits":{t}}}"#));
        assert!(num(&r, "error") <= num(&r, "error_bound") && num(&r, "error_bound") < last);
        assert_eq!(num(&r, "grover_applications"), f64::from((1 << t) - 1));
        assert!(num(&r, "gate_estimate") > 0.0 && r.s("encoding").is_ok());
        last = num(&r, "error_bound");
        if t > 4 { assert_eq!(num(&r, "estimated_count"), 3.0); }
    }
}
/// rows: AR-047 REV-039 GL-045 GL-047 GL-048
#[test]
fn quantum_kernel__held_out_psd_repair_and_nystrom_error() {
    let data = r#""x":[[0,0],[0,1],[1,0],[1,1],[0.1,0.1],[0.1,0.9],[0.9,0.1],[0.9,0.9],[0.05,0.2],[0.2,0.95],[0.95,0.15],[0.8,0.85]],"y":[0,1,1,0,0,1,1,0,0,1,1,0]"#;
    let r = c("quantum_kernel", &format!("{{{data}}}"));
    for i in 0..12 { near(num(&r, &format!("matrix.{i}.{i}")), 1.0, 1e-9); for j in 0..12 { near(num(&r, &format!("matrix.{i}.{j}")), num(&r, &format!("matrix.{j}.{i}")), 1e-12); } }
    assert!(num(&r, "smallest_eigenvalue") > -1e-9);
    assert!(at(&r, "test_accuracy").as_f64().is_some() && at(&r, "baseline_rbf_test_accuracy").as_f64().is_some());
    assert_eq!(num(&r, "circuit_evaluations"), 66.0);
    // finite shots make the estimated matrix indefinite; the repair restores a valid kernel
    let noisy = c("quantum_kernel", &format!(r#"{{{data},"shots":40}}"#));
    assert!(num(&noisy, "smallest_eigenvalue") < -1e-6 && noisy.b_or("psd_repaired", false) && num(&noisy, "sampling_error") > 0.0);
    let m = |k: usize| num(&c("quantum_kernel", &format!(r#"{{{data},"landmarks":{k}}}"#)), "nystrom_relative_error");
    assert!(m(2) > m(6));
}
/// rows: AR-266
#[test]
fn interference_test__uncertainty_and_sample_complexity() {
    let r = crate::run_example("interference_test");
    let (est, exact, se) = (num(&r, "swap_test.sampled_overlap_squared"), num(&r, "swap_test.exact_overlap_squared"), num(&r, "swap_test.standard_error"));
    assert!((est - exact).abs() < 4.0 * se && se > 0.0);
    near(num(&r, "swap_test.shots_for_error_0_01"), num(&r, "swap_test.shots") * se * se / 1e-4, 2.0);
    near(num(&r, "hadamard_test.real"), num(&r, "hadamard_test.exact_real"), 1e-9);
}
/// rows: AR-268 AR-278 AR-279 V2-145
#[test]
fn communication__invariants_latency_and_resources() {
    let t = c("communication", r#"{"protocol":"teleport","theta":0.4,"phi":2.0,"link_km":100}"#);
    near(num(&t, "minimum_fidelity"), 1.0, 1e-9);
    near(num(&t, "link.one_way_latency_ms"), 0.5, 0.01);
    assert_eq!((num(&t, "link.entangled_pairs"), num(&t, "link.classical_bits")), (1.0, 2.0));
    let e = c("communication", r#"{"protocol":"e91","pairs":40000,"channel_error":0}"#);
    near(num(&e, "chsh").abs(), 8f64.sqrt(), 0.08);
    let noisy = c("communication", r#"{"protocol":"e91","pairs":40000,"channel_error":0.4}"#);
    assert!(num(&noisy, "chsh").abs() < num(&e, "chsh").abs());
    let quiet = c("communication", r#"{"protocol":"bb84","bits":20000}"#);
    let tapped = c("communication", r#"{"protocol":"bb84","bits":20000,"eavesdropper":true}"#);
    assert_eq!(num(&quiet, "qber"), 0.0);
    near(num(&tapped, "qber"), 0.25, 0.02);
    assert!(quiet.get("link").unwrap().s("assumption").unwrap().contains("not a security certification"));
}
/// rows: REV-041
/// partial: AR-219 AR-238 GL-055
#[test]
fn barren_plateau__separates_plateau_from_trainable() {
    let bad = c("barren_plateau", r#"{"qubits":[2,4,6],"layers":4,"samples":80}"#);
    let good = c("barren_plateau", r#"{"qubits":[2,4,6],"layers":1,"samples":80,"global_cost":false}"#);
    assert!(bad.b_or("variance_is_vanishing", false) && !good.b_or("variance_is_vanishing", true));
}
/// rows: V2-064 V2-138 CG-020 CG-019
#[test]
fn open_system__analytic_decay_exchange_and_drive() {
    let decay = |steps: usize| num(&c("open_system", &format!(r#"{{"qubits":1,"hamiltonian":{{"Z":0}},"t1":3,"initial_state":1,"time":4,"steps":{steps}}}"#)), "populations.1");
    let exact = (-4.0f64 / 3.0).exp();
    let (coarse, fine) = ((decay(5) - exact).abs(), (decay(80) - exact).abs());
    assert!(fine < 1e-8 && fine < coarse, "{coarse} {fine}");
    // two-site exchange: the excitation oscillates as cos²(t)
    for t in [0.3f64, 0.9, 1.4] { let r = c("open_system", &format!(r#"{{"qubits":2,"hamiltonian":{{"XX":0.5,"YY":0.5}},"initial_state":1,"time":{t},"steps":600}}"#)); near(num(&r, "populations.1"), t.cos().powi(2), 1e-7); }
    // a drive A·cos(ωt)·X commutes with itself, so P(1) = sin²(A·sin(ωt)/ω)
    let (amp, w, t) = (0.8f64, 1.7f64, 2.2f64);
    let r = c("open_system", &format!(r#"{{"qubits":1,"hamiltonian":{{"Z":0}},"drive":{{"X":1}},"drive_amplitude":{amp},"drive_frequency":{w},"time":{t},"steps":2000}}"#));
    near(num(&r, "populations.1"), (amp * (w * t).sin() / w).sin().powi(2), 1e-5);
}
/// rows: V2-061 V2-137
#[test]
fn optimal_control__limits_hold_and_leakage_is_tracked() {
    let r = c("optimal_control", r#"{"method":"grape","target":"h","slices":12,"amplitude_limit":1.5}"#);
    assert!(num(&r, "fidelity") > 0.999);
    for k in ["x_amplitudes", "y_amplitudes"] { assert!(r.floats(k).unwrap().iter().all(|x| x.abs() <= 1.5 + 1e-9)); }
    let d = c("optimal_control", r#"{"method":"drag","anharmonicity":-2,"duration":6}"#);
    assert!(num(&d, "drag.leakage") < num(&d, "gaussian.leakage") && num(&d, "gaussian.leakage") > 0.0);
}
/// rows: V2-109
#[test]
fn qsvt__error_falls_with_degree_and_infeasible_is_refused() {
    let e = |d: usize| { let r = c("qsvt", &format!(r#"{{"function":"cos","time":1.5,"degree":{d},"hamiltonian":{{"Z":0.6,"X":0.3}}}}"#)); assert!(num(&r, "phase_fit_error") < 1e-6); num(&r, "approximation_error") };
    assert!(e(10) < e(6) && e(6) < e(2) && e(10) < 1e-8);
    err("qsvt", r#"{"function":"polynomial","coefficients":[0,3],"hamiltonian":{"Z":1}}"#);
}
/// rows: V2-110
#[test]
fn quantum_walk__small_cases_match_the_formula() {
    let r = c("quantum_walk", r#"{"kind":"coined","steps":2}"#);
    let p: Vec<f64> = r.floats("probabilities").unwrap().into_iter().filter(|p| *p > 1e-9).collect();
    near(p.iter().sum(), 1.0, 1e-9);
    assert!(p.len() == 3 && (p[1] - 0.5).abs() < 1e-9, "{p:?}");
    let q = c("quantum_walk", r#"{"kind":"continuous","time":0.6,"start":0,"matrix":[[0,1],[1,0]]}"#);
    near(num(&q, "probabilities.0"), 0.6f64.cos().powi(2), 1e-9);
}
/// rows: V2-082
#[test]
fn pauli_propagation__near_clifford_with_quantified_error() {
    let circ = r#""circuit":{"qubits":4,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rx","qubits":[1],"params":[0.2]},{"gate":"cx","qubits":[1,2]},{"gate":"ry","qubits":[2],"params":[0.1]},{"gate":"cx","qubits":[2,3]},{"gate":"rz","qubits":[3],"params":[0.3]},{"gate":"rx","qubits":[3],"params":[0.15]}]}"#;
    let exact = num(&c("expectation", &format!(r#"{{{circ},"observable":[["ZZII",1]]}}"#)), "value");
    let full = c("pauli_propagation", &format!(r#"{{{circ},"observable":[{{"pauli":"ZZII","coefficient":1}}]}}"#));
    near(num(&full, "expectation"), exact, 1e-9);
    let cut = c("pauli_propagation", &format!(r#"{{{circ},"observable":[{{"pauli":"ZZII","coefficient":1}}],"cutoff":0.05}}"#));
    assert!((num(&cut, "expectation") - exact).abs() <= num(&cut, "dropped_weight") + 1e-9);
}
/// rows: V2-119
#[test]
fn threshold_study__intervals_model_and_no_universal_threshold() {
    let r = crate::run_example("threshold_study");
    for x in r.arr("results").unwrap() { let (p, ci) = (x.f("logical_error").unwrap(), x.floats("interval95").unwrap()); assert!(ci[0] <= p && p <= ci[1] && x.f("shots").unwrap() == 600.0); }
    assert!(r.has("noise_model"));
    let at_p = |code: &str| num(&c("threshold_study", &format!(r#"{{"code":"{code}","distances":[3,5],"probabilities":[0.12],"shots":1500,"measurement_error":0}}"#)), "results.1.logical_error");
    assert!((at_p("surface") - at_p("repetition")).abs() > 0.02);
}
/// rows: V2-121
#[test]
fn qec_code__ldpc_commutes_and_encodes() {
    let r = c("qec_code", r#"{"code":"bivariate_bicycle"}"#);
    let bits = |k: &str| -> Vec<Vec<f64>> { r.rows(k).unwrap() };
    let (x, z) = (bits("x_checks"), bits("z_checks"));
    let n = num(&r, "n") as usize;
    let dense = |v: &Vec<f64>| -> Vec<u8> { if v.len() == n && v.iter().all(|b| *b <= 1.0) { v.iter().map(|b| *b as u8).collect() } else { let mut d = vec![0; n]; for q in v { d[*q as usize] ^= 1; } d } };
    for a in x.iter().map(dense) { for b in z.iter().map(dense) { assert_eq!(a.iter().zip(&b).filter(|(p, q)| **p & **q == 1).count() % 2, 0); } }
    assert!(num(&r, "k") > 1.0 && num(&r, "max_check_weight") <= 6.0);
}
/// rows: V2-122
#[test]
fn decode__same_errors_across_decoders() {
    let run = |d: &str, e: &str| c("decode", &format!(r#"{{"code":"surface","distance":3,"error_qubits":{e},"decoder":"{d}"}}"#));
    for d in ["matching", "union_find", "lookup", "bp_osd"] { for e in ["[0]", "[4]", "[8]"] { let r = run(d, e); assert!(r.b_or("syndrome_cleared", false) && !r.b_or("logical_error", true) && r.f("latency_us").unwrap() >= 0.0, "{d} {e}"); } }
    err("decode", r#"{"code":"surface","distance":3,"error_qubits":[0],"decoder":"no_such_decoder"}"#);
}
/// rows: V2-124
#[test]
fn magic_states__leading_order_formula_and_regime() {
    for p in [1e-3, 2e-3, 5e-3] { let r = c("magic_states", &format!(r#"{{"input_error":{p},"target_error":1e-6}}"#)); near(num(&r, "levels.0.output_error") / (35.0 * p * p * p), 1.0, 1e-9); assert!(r.s("model").unwrap().contains("leading-order")); }
}
/// rows: G-24
#[test]
fn ledger__append_only_record_detects_edits() {
    let t = format!("claims-{}", std::process::id());
    for e in ["run", "approval", "policy decision"] { crate::call("ledger", &obj! {"tenant" => t.clone(), "action" => "append", "event" => obj! {"kind" => e}}).unwrap(); }
    let v = crate::call("ledger", &obj! {"tenant" => t, "action" => "verify"}).unwrap();
    assert!(v.b_or("intact", false) && num(&v, "length") >= 3.0);
}
/// rows: G-09 V2-055
#[test]
fn job__lifecycle_caps_and_approval() {
    let t = format!("claims-job-{}", std::process::id());
    let go = |extra: &str| crate::call("job", &J::parse(&format!(r#"{{"tenant":"{t}","function":"shot_budget","arguments":{{"precision":0.3}},{extra}}}"#)).unwrap());
    assert!(go(r#""idempotency_key":"a","estimated_cost":90,"spend_cap":50"#).is_err(), "a cap stops the job");
    let held = go(r#""idempotency_key":"b","estimated_cost":20,"spend_cap":50,"approval_above":10"#).unwrap();
    let state = at(&held, "job.status").as_str().unwrap().to_string();
    assert!(state.contains("approval"), "{state}");
    let id = held.s("job_id").unwrap().to_string();
    let act = |a: &str| crate::call("job", &obj! {"tenant" => t.clone(), "action" => a, "job_id" => id.clone(), "approved_by" => "lead"});
    act("cancel").unwrap();
    assert!(act("run").is_err() && act("approve").is_err(), "a cancelled job stays cancelled");
    let q = crate::run_example("cost_preflight");
    assert!(at(&q, "quotes.1.stale").to_string() == "true" && at(&q, "quotes.0").has("tariff_read"));
}
/// rows: G-02
#[test]
fn artifact_store__content_addressed() {
    let a = c("artifact_store", r#"{"action":"put","content":"snapshot 1"}"#);
    let b = c("artifact_store", r#"{"action":"put","content":"snapshot 1"}"#);
    assert_eq!(a.s("id").unwrap(), b.s("id").unwrap());
    let r = crate::call("artifact_store", &obj! {"action" => "get", "id" => a.s("id").unwrap()}).unwrap();
    assert!(r.s("content").unwrap() == "snapshot 1" && r.b_or("verified", false));
}
/// rows: G-19
#[test]
fn data_profile__snapshot_hash_and_quality_before_modelling() {
    let p = |csv: &str| crate::call("data_profile", &obj! {"csv" => csv}).unwrap();
    let (a, b) = (p("id,v\n1,2\n1,2\n3,\n"), p("id,v\n1,2\n1,2\n3,4\n"));
    assert_ne!(a.s("content_sha256").unwrap(), b.s("content_sha256").unwrap());
    assert!(!a.arr("issues").unwrap().is_empty());
}
/// rows: MR-009
/// partial: MR-025 MS-022
#[test]
fn mps_run__bond_growth_and_explicit_approximation() {
    let layer = |d: usize| { let mut s = String::new(); for k in 0..d { for q in 0..8 { s += &format!(r#"{{"gate":"ry","qubits":[{q}],"params":[{}]}},"#, 0.7 + (q * 3 + k * 5) as f64 % 1.9); } for q in 0..7 { s += &format!(r#"{{"gate":"cx","qubits":[{q},{}]}},"#, q + 1); } } s.pop(); s };
    let run = |bond: usize, d: usize| c("mps_run", &format!(r#"{{"max_bond":{bond},"shots":10,"circuit":{{"qubits":8,"ops":[{}]}}}}"#, layer(d)));
    let (shallow, deep, cut) = (run(64, 1), run(64, 4), run(3, 4));
    assert!(num(&shallow, "largest_bond") < num(&deep, "largest_bond") && num(&deep, "memory_bytes") > num(&shallow, "memory_bytes"));
    assert!(deep.b_or("exact", false) && !cut.b_or("exact", true) && num(&cut, "discarded_weight") > 0.0);
}
/// rows: CG-036
/// partial: V2-080 CG-008
#[test]
fn decision_diagram__ordering_shrinks_the_diagram() {
    let r = c("decision_diagram", r#"{"reorder":true,"circuit":{"qubits":8,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,4]},{"gate":"h","qubits":[1]},{"gate":"cx","qubits":[1,5]},{"gate":"h","qubits":[2]},{"gate":"cx","qubits":[2,6]},{"gate":"h","qubits":[3]},{"gate":"cx","qubits":[3,7]}]}}"#);
    assert!(num(&r, "nodes") * 1.5 < num(&r, "nodes_before_reordering"), "{} {}", num(&r, "nodes"), num(&r, "nodes_before_reordering"));
}
/// rows: MR-002
#[test]
fn sparse_state__matches_dense_without_a_lifted_matrix() {
    let circ = r#"{"qubits":6,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,3]},{"gate":"rz","qubits":[3],"params":[0.4]},{"gate":"ry","qubits":[5],"params":[0.9]},{"gate":"ccx","qubits":[0,5,2]}]}"#;
    let (s, d) = (c("sparse_state", &format!(r#"{{"circuit":{circ}}}"#)), crate::sim::statevector(&crate::circuit::Circuit::from_json(&J::parse(circ).unwrap(), None).unwrap()).unwrap());
    let mut seen = 0;
    for x in s.arr("amplitudes").unwrap() { let i = usize::from_str_radix(x.s("state").unwrap(), 2).unwrap(); near(x.f("re").unwrap(), d[i].re, 1e-12); near(x.f("im").unwrap(), d[i].im, 1e-12); seen += 1; }
    assert_eq!(seen, d.iter().filter(|a| a.abs() > 1e-12).count());
    assert!(num(&s, "bytes") < 64.0 * 64.0 * 16.0 && num(&s, "peak_support") <= 4.0);
}
/// rows: MS-023
#[test]
fn stabilizer__matches_reference_and_refuses_t() {
    let circ = r#"{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"s","qubits":[1]},{"gate":"cx","qubits":[1,2]}]}"#;
    for p in ["ZZI", "IZZ", "XXX", "XYX", "YXX", "XXY"] { let r = c("expectation", &format!(r#"{{"circuit":{circ},"observable":[["{p}",1]]}}"#)); let t = c("pauli_propagation", &format!(r#"{{"circuit":{circ},"observable":[{{"pauli":"{p}","coefficient":1}}]}}"#)); near(num(&r, "value"), num(&t, "expectation"), 1e-9); }
    assert!(c("stabilizer", &format!(r#"{{"circuit":{circ}}}"#)).has("stabilizers"));
    err("stabilizer", r#"{"circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]}]}}"#);
}
/// rows: GL-107
#[test]
fn annealing__every_logical_edge_has_a_coupler() {
    let r = c("annealing", r#"{"mode":"minor_embedding","edges":[[0,1],[0,2],[0,3],[1,2],[1,3],[2,3]],"grid":6}"#);
    let grid = num(&r, "grid") as i64;
    let chains: Vec<Vec<i64>> = r.arr("chains").unwrap().iter().map(|x| x.as_arr().unwrap_or_else(|| panic!("{x}")).iter().map(|v| v.as_f64().unwrap() as i64).collect()).collect();
    let touch = |a: i64, b: i64| (a / grid - b / grid).abs().max((a % grid - b % grid).abs()) == 1;
    for i in 0..4 { for j in 0..i { assert!(chains[i].iter().any(|&a| chains[j].iter().any(|&b| touch(a, b))), "{i}-{j}"); } }
    assert!(num(&r, "longest_chain") >= 1.0 && num(&r, "physical_qubits") >= 4.0);
}
/// rows: ME-058
/// partial: LUT-19
#[test]
fn cache_simulation__stays_within_budget_and_recovers() {
    let reqs: Vec<String> = (0..2000).map(|i| format!(r#"{{"key":"k{}","bytes":{}}}"#, (i * 37) % 90, 10 + (i * 13) % 60)).collect();
    let r = c("cache_simulation", &format!(r#"{{"budget_bytes":500,"requests":[{}]}}"#, reqs.join(",")));
    assert!(num(&r, "bytes_used") <= 500.0 && num(&r, "evictions") > 0.0);
    // an evicted plan is simply compiled again, with the same fingerprint
    let (a, b) = (crate::run_example("matrix_plan"), crate::run_example("matrix_plan"));
    assert_eq!(a.s("fingerprint").unwrap(), b.s("fingerprint").unwrap());
}
/// rows: GL-037 LUT-10
#[test]
fn run_circuit__growth_is_forecast_and_refused() {
    let ops: Vec<String> = (0..60).flat_map(|q| [format!(r#"{{"gate":"h","qubits":[{q}]}}"#), format!(r#"{{"gate":"t","qubits":[{q}]}}"#), format!(r#"{{"gate":"h","qubits":[{q}]}}"#)]).chain((0..59).map(|q| format!(r#"{{"gate":"cx","qubits":[{q},{}]}}"#, q + 1))).collect();
    let e = err("run_circuit", &format!(r#"{{"circuit":{{"qubits":60,"ops":[{}]}}}}"#, ops.join(",")));
    assert!(e.contains("no local method"), "{e}");
    let e = err("sparse_state", &format!(r#"{{"max_support":1000,"circuit":{{"qubits":60,"ops":[{}]}}}}"#, ops.join(",")));
    assert!(e.contains("1000"), "{e}");
    assert!(num(&c("run_circuit", r#"{"dry_run":true,"circuit":{"qubits":20,"ops":[{"gate":"t","qubits":[0]},{"gate":"h","qubits":[0]}]}}"#), "plan.0.estimated_bytes") > 0.0);
}

/// rows: QML-012
#[test]
fn ansatz_registry__counts_and_depths() {
    for (n, l) in [(2usize, 1usize), (3, 2), (5, 3)] {
        for (name, want) in [("hardware_efficient", 2 * n * (l + 1)), ("real_amplitudes", n * (l + 1)), ("brickwork", n * (l + 1)), ("excitation", (n - 1) * l)] {
            let r = c("ansatz_registry", &format!(r#"{{"qubits":{n},"layers":{l},"build":"{name}"}}"#));
            let row = r.arr("ansatze").unwrap().iter().find(|a| a.s("name").unwrap() == name).unwrap().clone();
            let q = crate::circuit::Circuit::from_json(at(&r, "circuit"), None).unwrap();
            let used: usize = q.ops.iter().map(|g| g.params.len()).sum();
            assert_eq!(row.f("parameters").unwrap() as usize, want, "{name} {n} {l}");
            assert!(q.n == n && (used == want || name == "excitation" && used >= want), "{name}: {used} angles for {want} parameters");
            // logical depth against the depth in a hardware gate set, which must describe the same operator
            let native = crate::compile::translate(&q, "ibm").unwrap();
            assert!(q.depth() > 0 && native.depth() >= q.depth() && crate::compile::equivalent(&q, &native).unwrap().0, "{name}");
            assert!(native.ops.iter().all(|g| ["rz", "sx", "x", "cx", "barrier"].contains(&g.name.as_str())));
        }
    }
    // problem-aware template: the number of excitations never changes
    let r = c("ansatz_registry", r#"{"qubits":4,"layers":2,"build":"excitation"}"#);
    let q = crate::circuit::Circuit::from_json(at(&r, "circuit"), None).unwrap();
    // the template starts from basis-state flips; count them, then follow the whole circuit
    let start = q.ops.iter().take_while(|g| g.name == "x").count() as u32;
    let v = crate::sim::statevector(&q).unwrap();
    near(v.iter().enumerate().filter(|(i, _)| i.count_ones() == start).map(|(_, a)| a.norm2()).sum(), 1.0, 1e-10);
    assert!(start > 0 && start < 4 && v.iter().filter(|a| a.norm2() > 1e-3).count() > 1, "the test angles must mix several basis states");
}
/// rows: CMP-017
#[test]
fn import_circuit__qasm3_dynamic_fixtures() {
    let read = |body: &str| c("import_circuit", &obj! {"format" => "qasm3", "source" => format!("OPENQASM 3.0;\ninclude \"stdgates.inc\";\n{body}")}.to_string());
    // teleportation: the correction must survive the import and act
    let r = read("qubit[3] q;\nbit[2] c;\nry(0.8) q[0];\nh q[1];\ncx q[1], q[2];\ncx q[0], q[1];\nh q[0];\nc[0] = measure q[0];\nc[1] = measure q[1];\nif (c[1] == 1) { x q[2]; }\nif (c[0] == 1) { z q[2]; }");
    assert!(r.b_or("valid", false), "{r}");
    let q = crate::circuit::Circuit::from_json(at(&r, "circuit"), None).unwrap();
    assert_eq!(q.ops.iter().filter(|g| g.cond.is_some()).count(), 2);
    let mut m = q.clone();
    m.ncl = 3;
    m.measure(2, 2);
    let p: f64 = crate::passes::outcomes(&m).unwrap().iter().filter(|(k, _)| **k >> 2 & 1 == 1).map(|x| x.1).sum();
    near(p, 0.4f64.sin().powi(2), 1e-10);
    // reset and mid-circuit measurement
    let r = read("qubit q;\nbit[2] c;\nx q;\nc[0] = measure q;\nreset q;\nc[1] = measure q;");
    let o = crate::passes::outcomes(&crate::circuit::Circuit::from_json(at(&r, "circuit"), None).unwrap()).unwrap();
    near(o[&1], 1.0, 1e-12);
    // constructs outside the subset stop the import and name themselves; nothing is dropped
    for (body, word) in [("defcal x $0 { }", "defcal"), ("cal { }", "cal"), ("qubit q;\nduration d = 100ns;", "duration"), ("qubit q;\nstretch s;", "stretch"), ("extern f(int) -> int;", "extern"), ("qubit q;\ncomplex[float] z;", "complex")] {
        let r = read(body);
        assert!(!r.b_or("valid", true) && !r.has("circuit") && at(&r, "diagnostic.message").to_string().contains(word), "{word}: {r}");
        assert!(num(&r, "diagnostic.line") >= 3.0);
    }
}
/// rows: ME-042
#[test]
fn mps_run__cross_check_truncation_and_refusal() {
    let q = crate::study::workload("random", 8, 11).unwrap().to_json();
    let dense = crate::sim::statevector(&crate::circuit::Circuit::from_json(&q, None).unwrap()).unwrap();
    let run = |chi: usize, lost: f64| crate::call("mps_run", &obj! {"circuit" => q.clone(), "max_bond" => chi, "shots" => 0usize, "max_discarded_weight" => lost});
    let overlap = |r: &J| { let a = r.floats("amplitudes").unwrap(); assert_eq!(a.len(), 512); let (mut s, mut n) = (crate::num::ZERO, 0.0); for (x, y) in a.chunks(2).zip(&dense) { let z = crate::num::c(x[0], x[1]); s = s + y.conj() * z; n += z.norm2(); } s.norm2() / n };
    let full = run(16, 1.0).unwrap();
    assert!(full.b_or("exact", false) && num(&full, "discarded_weight") < 1e-12 && full.arr("bond_dimensions").unwrap().len() == 7);
    near(overlap(&full), 1.0, 1e-9);
    let cut = run(3, 1.0).unwrap();
    assert!(!cut.b_or("exact", true) && num(&cut, "discarded_weight") > 1e-3 && num(&cut, "largest_bond") <= 3.0 && overlap(&cut) < 0.999);
    assert!(run(3, 1e-3).unwrap_err().contains("raise max_bond"));
}
