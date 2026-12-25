//! Assurance: independent checks of results, numeric policy, method planning with refusals, profiles,
//! stage-by-stage explanations, error budgets, claim gates, declarative plugins and instance import.
use crate::circuit::{Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, sha256, Mat, Rng, C, ZERO};
use crate::platform::{canonical, choices, features, hmac, now, run_named, space, stable, VERSION};
use crate::sim::{self, Noise};
use crate::{obj, Op};
use std::collections::BTreeMap;
use std::time::Instant;

pub fn fingerprint(circ: &Circuit) -> String { sha256(canonical(&circ.to_json()).as_bytes()) }
fn close(a: &J, b: &J, tol: f64) -> bool {
    match (a, b) {
        (J::Num(x), J::Num(y)) => (x - y).abs() <= tol * (1.0 + x.abs().max(y.abs())),
        (J::Arr(x), J::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| close(p, q, tol)),
        (J::Obj(x), J::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.iter().any(|(l, w)| k == l && close(v, w, tol))),
        _ => a == b,
    }
}

// ── verification ────────────────────────────────────────────────────────────
fn verify_result(a: &J) -> R {
    let kind = a.s("kind")?;
    let tol = a.f_or("tolerance", 1e-6)?;
    let mut checks: Vec<(String, bool, String)> = vec![];
    let mut add = |n: &str, ok: bool, d: String| checks.push((n.to_string(), ok, d));
    match kind {
        // run the function again and compare every field that was claimed
        "rerun" => {
            let r = stable(&run_named(a.s("function")?, a.get("arguments").unwrap_or(&J::Obj(vec![])))?);
            let claim = a.get("claimed").and_then(J::as_obj).ok_or("'claimed' holds the fields to check")?;
            if claim.is_empty() { return Err("'claimed' is empty".into()); }
            for (k, v) in claim { match r.get(k) { None => add(k, false, "the function returns no such field".into()), Some(w) => add(k, close(&stable(v), w, tol), format!("recomputed {}", w.to_string().chars().take(80).collect::<String>())) } }
        }
        // an optimisation answer: feasibility, objective, and whether a better answer exists
        "solution" => {
            let m = crate::opt::Model::from_json(a.get("model").ok_or("'model' is required")?)?;
            let x: Vec<u8> = a.uints("assignment")?.into_iter().map(|v| v.min(2) as u8).collect();
            if x.len() != m.names.len() || x.contains(&2) { add("assignment", false, "one 0 or 1 per variable is needed".into()); }
            else {
                let bad: Vec<String> = m.cons.iter().filter(|q| q.soft.is_none() && crate::opt::Model::violation(q, &x) > 1e-9).map(|q| q.name.clone()).collect();
                add("constraints", bad.is_empty(), if bad.is_empty() { "all hold".into() } else { format!("broken: {}", bad.join(", ")) });
                let v = m.value(&x);
                if a.has("objective") { let q = a.f("objective")?; add("objective", (q - v).abs() <= tol * (1.0 + v.abs()), format!("recomputed {v}")); }
                if a.b_or("claimed_optimal", false) { let e = crate::opt::exact(&m, 2_000_000); add("optimality", e.optimal && m.score(&x) <= m.score(&e.x) + 1e-9, if e.optimal { format!("proven optimum {}", e.value) } else { "optimality could not be proven within the node limit".into() }); }
            }
        }
        // measured counts against the exact distribution, by a chi-square test
        "distribution" => {
            let circ = crate::ops_sim::circuit_of(a)?;
            if circ.n > 16 || circ.ops.iter().any(|g| g.cond.is_some()) { return Err("the exact check covers unitary circuits up to 16 qubits".into()); }
            let mut u = circ.clone();
            u.ops.retain(|g| g.name != "measure");
            let p: Vec<f64> = sim::statevector(&u)?.iter().map(|z| z.norm2()).collect();
            let counts = a.get("counts").and_then(J::as_obj).ok_or("'counts' maps bit strings to numbers")?;
            let (mut n, mut impossible, mut h) = (0.0, vec![], vec![0.0; p.len()]);
            for (k, v) in counts { let i = usize::from_str_radix(k, 2).ok().filter(|i| *i < p.len() && k.len() == circ.n).ok_or_else(|| format!("'{k}' is not an outcome of this circuit"))?; let v = v.as_f64().filter(|x| *x >= 0.0).ok_or("counts are non-negative numbers")?; if v > 0.0 && p[i] < 1e-12 { impossible.push(k.clone()); } h[i] = v; n += v; }
            if n < 1.0 { return Err("there are no counts".into()); }
            add("only possible outcomes", impossible.is_empty(), if impossible.is_empty() { "ok".into() } else { format!("zero-probability outcomes were reported: {}", impossible.join(", ")) });
            // pool rare outcomes so that every cell expects at least five counts
            let (mut chi, mut cells, mut rest) = (0.0, 0.0, (0.0, 0.0));
            for (o, q) in h.iter().zip(&p) { let e = q * n; if e >= 5.0 { chi += (o - e) * (o - e) / e; cells += 1.0; } else { rest.0 += o; rest.1 += e; } }
            if rest.1 > 0.5 { chi += (rest.0 - rest.1).powi(2) / rest.1; cells += 1.0; }
            let df: f64 = (cells - 1.0f64).max(1.0);
            let z = ((chi / df).cbrt() - (1.0 - 2.0 / (9.0 * df))) / (2.0 / (9.0 * df)).sqrt();
            add("chi-square", z < 4.0, format!("statistic {chi:.2} on {df} degrees of freedom (z = {z:.2})"));
        }
        // an energy and a state: normalisation, expectation and residual
        "ground_energy" => {
            let n = a.u_max("qubits", 0, 10)?;
            if n == 0 { return Err("'qubits' is required".into()); }
            let h = sim::observable(a.get("hamiltonian").ok_or("'hamiltonian' is required")?, n)?;
            let e0 = crate::num::eigh(&sim::h_matrix(&h, n)).0[0];
            let e = a.f("energy")?;
            add("not below the exact ground energy", e >= e0 - tol, format!("exact {e0}"));
            add("within the stated error", (e - e0).abs() <= a.f_or("claimed_error", 1e-3)?, format!("difference {:.3e}", e - e0));
        }
        o => return Err(format!("unknown kind '{o}'; use rerun, solution, distribution or ground_energy")),
    }
    let ok = checks.iter().all(|x| x.1);
    Ok(obj! {"status" => if ok { "verified" } else { "invalid" }, "verified" => ok, "failed_checks" => checks.iter().filter(|x| !x.1).map(|x| x.0.clone()).collect::<Vec<_>>(), "checks" => J::Arr(checks.into_iter().map(|(n, ok, d)| obj! {"check" => n, "passed" => ok, "detail" => d}).collect())})
}
/// An advantage or speed-up label is allowed only when the evidence for it is present.
fn claim_gate(a: &J) -> R {
    let claim = a.s("claim")?;
    let e = a.get("evidence").ok_or("'evidence' is required")?;
    let mut missing = vec![];
    let need = |k: &str, why: &str, missing: &mut Vec<String>| if !e.b_or(k, false) { missing.push(why.to_string()); };
    need("same_instances", "both methods ran on the same instances", &mut missing);
    need("held_out", "instances were not used for tuning", &mut missing);
    need("tuned_classical_baseline", "the classical baseline was tuned with the same budget", &mut missing);
    need("end_to_end_time", "loading, queueing, readout and post-processing are in the time", &mut missing);
    let word = claim.to_lowercase();
    let strong = ["advantage", "supremacy", "faster", "speed-up", "speedup", "outperform", "beats", "better than"].iter().any(|w| word.contains(w));
    if strong && ["quantum", "qpu"].iter().any(|w| word.contains(w)) { need("ran_on_quantum_hardware", "a quantum device produced the result (a simulator cannot show quantum advantage)", &mut missing); if e.get("job_id").and_then(J::as_str).is_none_or(str::is_empty) { missing.push("the provider's job id".into()); } }
    let ci = e.floats("improvement_interval95").unwrap_or_default();
    if ci.len() != 2 { missing.push("a 95% interval for the improvement".into()); } else if ci[0] <= 0.0 { missing.push("the interval excludes zero improvement".into()); }
    if e.f_or("instances", 0.0)? < 10.0 { missing.push("at least 10 instances".into()); }
    if !e.has("source") { missing.push("a link or hash for the raw results".into()); }
    let allowed = !strong || missing.is_empty();
    Ok(obj! {"allowed" => allowed, "label" => if allowed { claim } else { "no advantage shown" }, "strong_claim" => strong, "missing_evidence" => missing, "note" => "the gate checks that evidence was supplied; it does not audit the evidence itself"})
}
fn numeric_policy(a: &J) -> R {
    if a.has("values") {
        // JSON cannot carry NaN or infinity, so they arrive as text and are refused by name
        let mut bad = vec![];
        let mut v = vec![];
        for (i, x) in a.arr("values")?.iter().enumerate() { match x { J::Num(y) if y.is_finite() => v.push(*y), J::Str(s) if ["nan", "inf", "-inf", "infinity", "-infinity"].contains(&s.to_lowercase().as_str()) => bad.push(obj! {"index" => i, "value" => s.as_str()}), _ => bad.push(obj! {"index" => i, "value" => "not a number"}) } }
        if !bad.is_empty() { return Ok(obj! {"accepted" => false, "nonfinite" => J::Arr(bad), "policy" => "non-finite inputs are rejected; nothing was computed"}); }
        let over: Vec<usize> = v.iter().enumerate().filter(|x| (*x.1 as f32).is_infinite()).map(|x| x.0).collect();
        let under: Vec<usize> = v.iter().enumerate().filter(|x| *x.1 != 0.0 && *x.1 as f32 == 0.0).map(|x| x.0).collect();
        let worst = v.iter().filter(|x| **x != 0.0 && (**x as f32).is_finite()).map(|x| ((f64::from(*x as f32) - x) / x).abs()).fold(0.0, f64::max);
        return Ok(obj! {"accepted" => true, "count" => v.len(), "single_precision" => obj! {"overflow_at" => over, "underflow_at" => under, "largest_relative_error" => worst}, "square_overflows_double" => v.iter().enumerate().filter(|x| (x.1 * x.1).is_infinite()).map(|x| x.0).collect::<Vec<_>>()});
    }
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let (n, gates) = (a.u_max("qubits", 5, 10)?.max(2), a.u_max("gates", 200, 5000)?);
    let circ = random_circuit(n, gates, 0.5, &mut rng);
    let tol = 1e-14 * (gates as f64 + 10.0);
    let s = sim::statevector(&circ)?;
    let mut back = circ.clone();
    back.ops.extend(circ.inverse()?.ops);
    let z = sim::statevector(&back)?;
    let mut bell = Circuit::new(2);
    bell.g("h", &[0]).g("cx", &[0, 1]);
    let b = sim::statevector(&bell)?;
    let corr = |w: &str| -> R<f64> { Ok(sim::Pauli::parse(w, 1.0, 2)?.expect(&b)) };
    let noise = Noise::from_json(Some(&J::parse(r#"{"depolarizing":0.05}"#)?))?;
    let d = sim::Density::run(&bell, &noise)?.matrix();
    let mut turned = circ.clone();
    turned.phase += 0.7;
    let t = sim::statevector(&turned)?;
    let overlap = crate::num::dot(&s, &t);
    let rows = [("normalisation", (crate::num::norm(&s) - 1.0).abs()), ("reversibility", (z[0].abs() - 1.0).abs()), ("Bell ZZ = +1", (corr("ZZ")? - 1.0).abs()), ("Bell XX = +1", (corr("XX")? - 1.0).abs()), ("Bell YY = -1", (corr("YY")? + 1.0).abs()), ("mixed-state trace", (d.trace() - c(1.0, 0.0)).abs()), ("mixed state is Hermitian", d.sub(&d.dag()).frob()), ("global phase changes no probability", s.iter().zip(&t).map(|(a, b)| (a.norm2() - b.norm2()).abs()).fold(0.0, f64::max)), ("global phase overlap", (overlap.abs() - 1.0).abs())];
    let purity = d.mul(&d).trace().re;
    // the same circuit in single precision
    let mut f: Vec<(f32, f32)> = vec![(0.0, 0.0); 1 << n];
    f[0].0 = 1.0;
    for g in &circ.ops { let (ctl, tg, m) = crate::circuit::resolve(g)?; let mask: usize = ctl.iter().map(|q| 1 << q).sum(); for i in 0..1usize << n { if i & mask != mask || tg.iter().any(|q| i >> q & 1 == 1) { continue; } let ix: Vec<usize> = (0..m.r).map(|k| tg.iter().enumerate().fold(i, |a, (b, q)| a | (k >> b & 1) << q)).collect(); let old: Vec<_> = ix.iter().map(|j| f[*j]).collect(); for (r, j) in ix.iter().enumerate() { let mut v = (0f32, 0f32); for (k, o) in old.iter().enumerate() { let w = m.at(r, k); let (x, y) = (w.re as f32, w.im as f32); v.0 += x * o.0 - y * o.1; v.1 += x * o.1 + y * o.0; } f[*j] = v; } } }
    let single = f.iter().zip(&s).map(|(a, b)| (c(f64::from(a.0), f64::from(a.1)) - *b * C::expi(-circ.phase)).norm2()).sum::<f64>().sqrt();
    let passed = rows.iter().all(|x| x.1 <= tol) && single < 1e-6 * (gates as f64).sqrt().max(1.0);
    Ok(obj! {"passed" => passed, "tolerance" => tol, "checks" => J::Arr(rows.iter().map(|x| obj! {"check" => x.0, "error" => x.1, "passed" => x.1 <= tol}).collect()), "mixed_state_purity" => purity, "single_precision_state_error" => single, "policy" => obj! {"default_type" => "complex double", "nonfinite_input" => "rejected", "unitarity_tolerance" => 1e-9}})
}
pub fn random_circuit(n: usize, gates: usize, two: f64, rng: &mut Rng) -> Circuit {
    let mut q = Circuit::new(n);
    for _ in 0..gates { let a = rng.below(n); if n > 1 && rng.chance(two) { let b = (a + 1 + rng.below(n - 1)) % n; q.g(["cx", "cz", "swap"][rng.below(3)], &[a, b]); } else { match rng.below(5) { 0 => { q.g("h", &[a]); } 1 => { q.g("t", &[a]); } 2 => { q.r("rx", &[a], &[rng.range(-3.0, 3.0)]); } 3 => { q.r("rz", &[a], &[rng.range(-3.0, 3.0)]); } _ => { q.g("s", &[a]); } } } }
    q
}

// ── planning ────────────────────────────────────────────────────────────────
struct Est { name: &'static str, ok: bool, why: String, bytes: f64, seconds: f64, exact: bool }
/// Upper bound on every bond of a chain: gates across a cut, limited by the smaller side.
fn bond_bits(circ: &Circuit) -> Vec<f64> { (1..circ.n).map(|k| { let x = circ.ops.iter().filter(|g| g.is_unitary() && g.qubits.iter().any(|q| *q < k) && g.qubits.iter().any(|q| *q >= k)).map(|g| if g.name == "swap" || g.name == "iswap" { 2.0 } else { 1.0 }).sum::<f64>(); x.min(k as f64).min((circ.n - k) as f64) }).collect() }
fn components(circ: &Circuit) -> Vec<Vec<usize>> {
    let mut p: Vec<usize> = (0..circ.n).collect();
    fn root(p: &mut [usize], mut i: usize) -> usize { while p[i] != i { p[i] = p[p[i]]; i = p[i]; } i }
    for g in &circ.ops { if g.name != "barrier" { for w in g.qubits.windows(2) { let (a, b) = (root(&mut p, w[0]), root(&mut p, w[1])); p[a] = b; } } }
    let mut m: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for q in 0..circ.n { let r = root(&mut p, q); m.entry(r).or_default().push(q); }
    m.into_values().collect()
}
fn estimates(circ: &Circuit, noise: bool, shots: usize) -> Vec<Est> {
    let f = features(circ);
    let mut v: Vec<Est> = choices(&f, noise, shots).into_iter().map(|x| Est { name: x.method, ok: x.feasible, why: x.reason, bytes: x.bytes, seconds: x.seconds, exact: true }).collect();
    let b = bond_bits(circ);
    let top = b.iter().copied().fold(0.0, f64::max);
    let small = circ.ops.iter().all(|g| g.qubits.len() <= 2);
    let bytes: f64 = (0..circ.n).map(|i| { let l = if i == 0 { 0.0 } else { b[i - 1] }; let r = b.get(i).copied().unwrap_or(0.0); 32.0 * 2f64.powf(l + r) }).sum();
    v.push(Est { name: "mps", ok: f.unitary && !noise && small && top <= 7.0 && circ.n <= 512, why: if !small { "needs gates on at most two qubits".into() } else if noise || !f.unitary { "needs a noiseless unitary circuit".into() } else { format!("bond dimension at most 2^{top:.0}") }, bytes, seconds: f.gates as f64 * 2f64.powf(3.0 * top) * 4e-7 + shots as f64 * circ.n as f64 * 2f64.powf(2.0 * top) * 2e-8, exact: true });
    let parts = components(circ);
    let widest = parts.iter().map(Vec::len).max().unwrap_or(0);
    v.push(Est { name: "product", ok: f.unitary && !noise && parts.len() > 1 && widest <= 20, why: format!("{} independent part(s), the widest has {widest} qubit(s)", parts.len()), bytes: parts.iter().map(|p| 16.0 * 2f64.powi(p.len() as i32)).sum(), seconds: f.gates as f64 * 2f64.powi(widest as i32) * 2e-9 + shots as f64 * parts.len() as f64 * 5e-8, exact: true });
    v
}
fn text_bits(b: impl Iterator<Item = bool>) -> String { let v: Vec<char> = b.map(|x| if x { '1' } else { '0' }).collect(); v.into_iter().rev().collect() }
pub fn execute(circ: &Circuit, how: &str, shots: usize, rng: &mut Rng) -> R<(BTreeMap<String, usize>, f64)> {
    let mut out = BTreeMap::new();
    let mut u = circ.clone();
    if how != "stabilizer" { u.ops.retain(|g| g.name != "measure" && g.name != "barrier"); }
    let bytes = match how {
        "mps" => { let mut m = crate::repr::Mps::new(u.n); for g in &u.ops { m.gate(g, 1 << 10)?; } for s in m.sample(shots, rng) { *out.entry(text_bits(s.iter().map(|x| *x == 1))).or_insert(0) += 1; } m.sites.iter().map(|s| s.2.len() * 16).sum::<usize>() as f64 }
        "product" => {
            let parts = components(&u);
            let mut bytes = 0.0;
            let mut sampled: Vec<(Vec<usize>, Vec<usize>)> = vec![];
            for p in parts { let mut s = Circuit::new(p.len()); for g in &u.ops { if g.qubits.iter().all(|q| p.contains(q)) { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|q| p.iter().position(|x| x == q).unwrap_or(0)).collect(); s.ops.push(h); } } let v = sim::statevector(&s)?; bytes += v.len() as f64 * 16.0; let mut cum = vec![0.0; v.len()]; let mut t = 0.0; for (i, z) in v.iter().enumerate() { t += z.norm2(); cum[i] = t; } sampled.push((p, (0..shots).map(|_| { let r = rng.f64() * t; cum.partition_point(|x| *x < r).min(v.len() - 1) }).collect())); }
            for k in 0..shots { let mut b = vec![false; u.n]; for (p, s) in &sampled { for (i, q) in p.iter().enumerate() { b[*q] = s[k] >> i & 1 == 1; } } *out.entry(text_bits(b.into_iter())).or_insert(0) += 1; }
            bytes
        }
        "sparse" => { let (s, peak) = crate::matrix::sparse_run(&u, 1_000_000)?; let keys: Vec<_> = s.keys().copied().collect(); let p: Vec<f64> = s.values().map(|z| z.norm2()).collect(); for (i, n) in sim::draw(&p, shots, rng) { out.insert(text_bits((0..u.n).map(|q| crate::matrix::kbit(&keys[i], q) == 1)), n); } peak as f64 * 96.0 }
        "statevector" => { let s = sim::statevector(&u)?; let p: Vec<f64> = s.iter().map(|z| z.norm2()).collect(); for (i, n) in sim::draw(&p, shots, rng) { out.insert(sim::bits_str(i, u.n), n); } s.len() as f64 * 16.0 }
        "stabilizer" => { if !u.ops.iter().any(|g| g.name == "measure") { for q in 0..u.n { u.measure(q, q); } } for _ in 0..shots.min(20_000) { let (_, b) = crate::stab::run(&u, rng)?; *out.entry(text_bits(b.iter().map(|x| *x != 0))).or_insert(0) += 1; } (2 * u.n * (2 * u.n / 64 + 1) * 8) as f64 }
        "density" => { let d = sim::Density::run(&u, &Noise::from_json(None)?)?; for (i, n) in sim::draw(&d.probs(), shots, rng) { out.insert(sim::bits_str(i, u.n), n); } d.v.len() as f64 * 16.0 }
        o => return Err(format!("unknown method '{o}'")),
    };
    Ok((out, bytes))
}
/// May a state held by one method be handed to another without losing information?
fn conversion(from: &str, to: &str, f: &crate::platform::Features) -> Result<&'static str, String> {
    if from == to { return Ok("no conversion"); }
    match (from, to) {
        (_, "stabilizer") if f.non_clifford > 0 || from == "extended_stabilizer" => Err(format!("a {from} state is not a stabilizer state in general; converting it would silently drop its non-Clifford part")),
        ("density", _) => Err("a mixed state does not fit a pure-state method".into()),
        (_, "stabilizer") => Err(format!("a {from} state would have to be recognised as a stabilizer state first; rerun the circuit instead")),
        (_, "statevector" | "density") if f.n > sim::MAX_SV => Err(format!("{} qubits do not fit a dense vector", f.n)),
        ("extended_stabilizer" | "stabilizer" | "mps" | "sparse" | "product" | "statevector", "statevector" | "sparse" | "mps" | "density") => Ok("amplitudes are written out and read in"),
        _ => Err(format!("no conversion from {from} to {to} exists")),
    }
}
fn plan_method(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let shots = a.u_max("shots", 1000, 200_000)?;
    let noise = a.b_or("noisy", false);
    let cap = a.f_or("max_memory_bytes", 5e8)?;
    let time = a.f_or("max_seconds", 30.0)?;
    let f = features(&circ);
    let est = estimates(&circ, noise, shots);
    let want = a.s_or("method", "auto");
    let from = a.s_or("current_method", "");
    let refuse = |e: &Est| -> Option<String> { if !e.ok { Some(e.why.clone()) } else if e.bytes > cap { Some(format!("needs {:.2e} bytes, the cap is {cap:.2e}", e.bytes)) } else if e.seconds > time { Some(format!("estimated {:.1} s, the cap is {time} s", e.seconds)) } else if !from.is_empty() { conversion(from, e.name, &f).err() } else { None } };
    let rows: Vec<J> = est.iter().map(|e| { let r = refuse(e); obj! {"method" => e.name, "accepted" => r.is_none(), "reason" => r.unwrap_or_else(|| e.why.clone()), "estimated_bytes" => e.bytes, "estimated_seconds" => e.seconds, "exact" => e.exact} }).collect();
    let pick = if want == "auto" { est.iter().filter(|e| refuse(e).is_none()).min_by(|x, y| x.seconds.total_cmp(&y.seconds)) } else { let e = est.iter().find(|e| e.name == want).ok_or_else(|| format!("unknown method '{want}'"))?; if let Some(r) = refuse(e) { return Ok(obj! {"accepted" => false, "requested" => want, "reason" => r, "candidates" => J::Arr(rows), "note" => "no other method was substituted"}); } Some(e) };
    let caps = obj! {"max_memory_bytes" => cap, "max_seconds" => time};
    let Some(p) = pick else { return Ok(obj! {"accepted" => false, "reason" => format!("no method can run these {} qubits within the caps", circ.n), "caps" => caps, "candidates" => J::Arr(rows)}) };
    let mut out = vec![("accepted".to_string(), J::from(true)), ("method".into(), J::from(p.name)), ("reason".into(), J::from(p.why.clone())), ("approximation".into(), J::from(if p.exact { "none" } else { "truncated" })), ("caps".into(), caps), ("candidates".into(), J::Arr(rows))];
    if !from.is_empty() { out.push(("conversion".into(), J::from(conversion(from, p.name, &f).unwrap_or("")))); }
    if a.b_or("execute", false) {
        let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
        let t = Instant::now();
        let (counts, bytes) = execute(&circ, p.name, shots, &mut rng)?;
        let s = t.elapsed().as_secs_f64();
        let mut top: Vec<_> = counts.iter().collect();
        top.sort_by(|x, y| y.1.cmp(x.1).then(x.0.cmp(y.0)));
        out.push(("counts".into(), J::Obj(top.iter().take(64).map(|(k, v)| (k.to_string(), J::from(**v))).collect())));
        out.push(("forecast_and_actual".into(), obj! {"seconds" => vec![p.seconds, s], "bytes" => vec![p.bytes, bytes]}));
    }
    Ok(J::Obj(out))
}
/// Fit the cost model on training circuits and test the choices on circuits it has not seen.
fn planner_study(a: &J) -> R {
    let (train, test) = (a.u_max("training_circuits", 24, 100)?.max(12), a.u_max("held_out_circuits", 12, 60)?.max(6));
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let shots = 200;
    let methods = ["sparse", "statevector", "mps", "product", "stabilizer"];
    let make = |k: usize, rng: &mut Rng| -> Circuit { let n = 4 + rng.below(9); match k % 4 { 0 => random_circuit(n, 10 + rng.below(60), 0.4, rng), 1 => { let mut q = Circuit::new(n); q.g("h", &[0]); for i in 1..n { q.g("cx", &[i - 1, i]); } for _ in 0..rng.below(20) { q.r("rz", &[rng.below(n)], &[rng.f64()]); } q } 2 => { let mut q = Circuit::new(n); for i in 0..n { for _ in 0..1 + rng.below(4) { q.r("ry", &[i], &[rng.f64()]); } } q } _ => { let mut q = Circuit::new(n); for _ in 0..10 + rng.below(60) { let i = rng.below(n); match rng.below(3) { 0 => { q.g("h", &[i]); } 1 => { q.g("s", &[i]); } _ => { q.g("cx", &[i, (i + 1) % n]); } } } q } } };
    let time_of = |q: &Circuit, m: &str| -> R<f64> { let mut best = f64::INFINITY; for s in 0..3 { let t = Instant::now(); execute(q, m, shots, &mut Rng::new(s))?; best = best.min(t.elapsed().as_secs_f64()); } Ok(best) };
    // features: 1, the analytic forecast, gates, sampling work and matrix sparsity
    let feat = |q: &Circuit, e: &Est| -> Vec<f64> { let f = features(q); let nz: f64 = q.ops.iter().filter_map(|g| crate::circuit::resolve(g).ok()).map(|(_, _, m)| m.d.iter().filter(|z| z.abs() > 1e-12).count() as f64 / m.d.len() as f64).sum::<f64>() / q.ops.len().max(1) as f64; vec![1.0, (e.seconds + 1e-9).ln(), (f.gates as f64 + 1.0).ln(), q.n as f64, nz] };
    let run = |count: usize, rng: &mut Rng| -> R<Vec<(Vec<(usize, Vec<f64>, f64, f64)>, usize)>> { (0..count).map(|k| { let q = make(k, rng); let est = estimates(&q, false, shots); let v = methods.iter().enumerate().filter_map(|(i, m)| est.iter().find(|e| e.name == *m && e.ok).map(|e| (i, e))).map(|(i, e)| Ok((i, feat(&q, e), time_of(&q, methods[i])?, e.seconds))).collect::<R<Vec<_>>>()?; Ok((v, q.n)) }).collect() };
    let data = run(train, &mut rng)?;
    let held = run(test, &mut rng)?;
    let mut w: Vec<Vec<f64>> = vec![];
    for m in 0..methods.len() { let rows: Vec<(&Vec<f64>, f64)> = data.iter().flat_map(|d| d.0.iter()).filter(|r| r.0 == m).map(|r| (&r.1, r.2.ln())).collect(); let mut g = Mat::zeros(5, 5); for i in 0..5 { for j in 0..5 { g.set(i, j, c(rows.iter().map(|r| r.0[i] * r.0[j]).sum::<f64>() + if i == j { 0.05 } else { 0.0 }, 0.0)); } } let b: Vec<C> = (0..5).map(|i| c(rows.iter().map(|r| r.0[i] * r.1).sum(), 0.0)).collect(); w.push(crate::num::solve(&g, &b).map_or(vec![0.0; 5], |v| v.iter().map(|z| z.re).collect())); }
    let t0 = Instant::now();
    let guess = |m: usize, f: &[f64]| w[m].iter().zip(f).map(|(a, b)| a * b).sum::<f64>().exp();
    let (mut le, mut he, mut lr, mut hr, mut lc, mut hc) = (vec![], vec![], 0.0, 0.0, 0, 0);
    for (r, _) in &held {
        let best = r.iter().map(|x| x.2).fold(f64::INFINITY, f64::min);
        let l = r.iter().min_by(|x, y| guess(x.0, &x.1).total_cmp(&guess(y.0, &y.1))).ok_or("no method")?;
        let h = r.iter().min_by(|x, y| x.3.total_cmp(&y.3)).ok_or("no method")?;
        lr += l.2 - best; hr += h.2 - best; lc += usize::from(l.2 <= best * 1.25); hc += usize::from(h.2 <= best * 1.25);
        for x in r { le.push((guess(x.0, &x.1) / x.2).ln().abs()); he.push(((x.3 + 1e-9) / x.2).ln().abs()); }
    }
    let over = t0.elapsed().as_secs_f64() * 1e6 / test as f64;
    let mean = |v: &[f64]| (v.iter().sum::<f64>() / v.len().max(1) as f64).exp();
    Ok(obj! {"training_circuits" => train, "held_out_circuits" => test, "learned" => obj! {"typical_time_error_factor" => mean(&le), "within_25_percent_of_best" => lc as f64 / test as f64, "total_time_lost_ms" => lr * 1e3}, "analytic_rule" => obj! {"typical_time_error_factor" => mean(&he), "within_25_percent_of_best" => hc as f64 / test as f64, "total_time_lost_ms" => hr * 1e3},
        "use" => if lr < hr { "the learned model lost less time on held-out circuits" } else { "keep the analytic rule; the learned model did not do better" }, "planner_overhead_us" => over, "safety" => "only methods accepted by the exact feasibility rules are candidates, so a wrong forecast costs time, never correctness", "weights" => J::Obj(methods.iter().zip(&w).map(|(m, v)| (m.to_string(), J::from(v.clone()))).collect())})
}

// ── profile, stages and error budget ────────────────────────────────────────
fn profile_circuit(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 20 { return Err("profiles cover up to 20 qubits".into()); }
    let mut kinds: BTreeMap<String, (usize, f64, usize)> = BTreeMap::new();
    let mut s = sim::zero_state(circ.n)?;
    let t0 = Instant::now();
    let mut peak = 1;
    for g in circ.ops.iter().filter(|g| g.is_unitary() && g.cond.is_none()) {
        let t = Instant::now();
        sim::apply_gate(&mut s, g)?;
        let e = kinds.entry(g.name.clone()).or_default();
        e.0 += 1; e.1 += t.elapsed().as_secs_f64() * 1e6; e.2 += s.len() >> g.qubits.len().min(circ.n);
        peak = peak.max(s.iter().filter(|z| z.norm2() > 1e-24).count());
    }
    let total = t0.elapsed().as_secs_f64() * 1e6;
    let settings = obj! {"method" => "statevector", "precision" => "complex double", "threads" => sim::threads(), "engine_version" => VERSION, "platform" => format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)};
    let fp = fingerprint(&circ);
    let mut v: Vec<_> = kinds.into_iter().collect();
    v.sort_by(|x, y| y.1 .1.total_cmp(&x.1 .1));
    Ok(obj! {"circuit_fingerprint" => fp.clone(), "settings" => settings.clone(), "report_id" => sha256(format!("{fp}|{}", canonical(&settings)).as_bytes()), "total_us" => total, "state_bytes" => s.len() * 16, "peak_nonzero_amplitudes" => peak, "norm_error" => (crate::num::norm(&s) - 1.0).abs(), "by_gate" => J::Arr(v.into_iter().map(|(k, (n, us, blocks))| obj! {"gate" => k, "count" => n, "us" => us, "blocks_touched" => blocks}).collect())})
}
/// Every stage a circuit passes through, with its settings, hashes and what changed.
fn explain_run(a: &J) -> R {
    let defaults: [(&str, J); 6] = [("optimization_level", J::from(2usize)), ("basis", J::from("ibm")), ("topology", J::from("all")), ("shots", J::from(1000usize)), ("seed", J::from(1usize)), ("method", J::from("auto"))];
    let mut used = vec![];
    let mut changed = vec![];
    if let Some(o) = a.get("overrides").and_then(J::as_obj) { for (k, v) in o { let d = defaults.iter().find(|x| x.0 == k).ok_or_else(|| format!("unknown setting '{k}'; settings: {}", defaults.iter().map(|x| x.0).collect::<Vec<_>>().join(", ")))?; if std::mem::discriminant(&d.1) != std::mem::discriminant(v) { return Err(format!("setting '{k}' has the wrong type")); } } }
    for (k, d) in &defaults { let v = a.get("overrides").and_then(|o| o.get(k)); if v.is_some_and(|v| v != d) { changed.push(k.to_string()); } used.push((k.to_string(), v.unwrap_or(d).clone())); }
    let set = J::Obj(used);
    let mut stages = vec![];
    let mut push = |level: &str, input: &str, q: &Circuit, note: String| stages.push(obj! {"stage" => level, "accepts" => input, "sha256" => fingerprint(q), "qubits" => q.n, "gates" => q.ops.len(), "two_qubit_gates" => q.ops.iter().filter(|g| g.qubits.len() == 2 && g.is_unitary()).count(), "depth" => q.depth(), "note" => note});
    let circ = if a.has("source") { crate::interop::import(a.s_or("format", "qasm3"), a.get("source").ok_or("source")?, a.get("bind"))?.circuit } else { crate::ops_sim::circuit_of(a)? };
    if circ.n > 10 { return Err("explanations cover up to 10 qubits".into()); }
    push("source", "text or circuit JSON", &circ, "parsed; gate names resolved and parameters bound".into());
    let level = set.u_max("optimization_level", 2, 3)?;
    let mut trace = vec![];
    let opt = crate::compile::optimize(&circ, level, &mut trace)?;
    push("optimised", "bound circuit", &opt, format!("level {level}, {} pass step(s)", trace.len()));
    let basis = set.s_or("basis", "ibm");
    let low = crate::compile::translate(&opt, basis)?;
    push("translated", "circuit without unresolved gates", &low, format!("only gates of {basis}"));
    let topo = set.s_or("topology", "all");
    let mut ready = low.clone();
    let mut layout: Vec<usize> = (0..circ.n).collect();
    if topo != "all" && circ.n > 1 { let r = crate::compile::route(&low, circ.n, &crate::compile::topology(topo, circ.n)?, None, 8, false)?; layout = r.final_layout.clone(); ready = r.circuit; push("routed", "native circuit", &ready, format!("{} swap(s) for {topo}", r.swaps)); }
    let dynamic = circ.ops.iter().any(|g| g.name == "measure" || g.name == "reset" || g.cond.is_some());
    let same = if dynamic { None } else { Some(crate::compile::equivalent(&circ, &low)?.0) };
    let mut plan = vec![("circuit".to_string(), ready.to_json()), ("shots".into(), set.get("shots").cloned().unwrap_or(J::Null)), ("seed".into(), set.get("seed").cloned().unwrap_or(J::Null)), ("method".into(), set.get("method").cloned().unwrap_or(J::Null)), ("execute".into(), J::from(!dynamic))];
    if dynamic { plan.retain(|x| x.0 != "execute"); }
    let run = if dynamic { crate::call("run_circuit", &J::Obj(plan))? } else { crate::call("plan_method", &J::Obj(plan))? };
    // which source gates can influence one output bit, checked by removing the others
    let mut lineage = J::Null;
    if a.has("explain_qubit") {
        let q = a.u_max("explain_qubit", 0, circ.n - 1)?;
        if dynamic { return Err("tracing an output needs a unitary circuit".into()); }
        let mut cone = std::collections::BTreeSet::from([q]);
        let mut keep = vec![];
        for (i, g) in circ.ops.iter().enumerate().rev() { if g.name != "barrier" && g.qubits.iter().any(|x| cone.contains(x)) { cone.extend(&g.qubits); keep.push(i); } }
        keep.reverse();
        let mut part = circ.clone();
        part.ops = keep.iter().map(|i| circ.ops[*i].clone()).collect();
        let at = |c: &Circuit, q: usize| -> R<f64> { Ok(sim::prob_one(&sim::statevector(c)?, q)) };
        let (full, cut) = (at(&ready, layout[q])?, at(&part, q)?);
        lineage = obj! {"qubit" => q, "source_operations" => keep.clone(), "unrelated_operations" => circ.ops.len() - keep.len(), "probability_after_all_stages" => full, "probability_from_these_operations_alone" => cut, "confirmed" => (full - cut).abs() < 1e-9};
    }
    Ok(obj! {"settings" => set, "changed_from_default" => changed, "stages" => J::Arr(stages), "passes" => J::Arr(trace), "stages_equivalent" => same, "final_layout" => layout, "plan" => run, "lineage" => lineage, "bit_order" => "qubit 0 is the rightmost bit; after routing, read bits through final_layout"})
}
/// Collect every approximation a result depends on, and name what is not known.
fn error_budget(a: &J) -> R {
    let mut rows: Vec<(String, Option<f64>, &str)> = vec![];
    let known = [("discarded_weight", "MPS truncation; state error is at most the square root of twice this weight", true), ("dropped_weight", "Pauli terms removed; bounds the expectation error", false), ("pruned_probability", "amplitudes removed from a sparse state", true), ("trotter_error", "product-formula error", false), ("synthesis_error", "rotation approximation", false), ("sampling_error", "standard error from finite shots", false), ("readout_error", "remaining readout bias", false), ("grid_error", "discretisation of a distribution", false), ("basis_set_error", "finite basis in chemistry", false)];
    let r = a.get("result").ok_or("'result' is the output of another function")?;
    fn find(j: &J, k: &str) -> Option<f64> { match j { J::Obj(o) => o.iter().find(|x| x.0 == k).and_then(|x| x.1.as_f64()).or_else(|| o.iter().find_map(|x| find(&x.1, k))), J::Arr(v) => v.iter().find_map(|x| find(x, k)), _ => None } }
    for (k, why, root) in known { if let Some(v) = find(r, k) { rows.push((k.into(), Some(if root { (2.0 * v.max(0.0)).sqrt() } else { v.abs() }), why)); } }
    for u in a.get("applies").and_then(J::as_arr).unwrap_or(&[]) { let u = u.as_str().ok_or("'applies' lists names")?; if !rows.iter().any(|x| x.0 == u) { rows.push((u.into(), None, "applies to this run but was not measured")); } }
    let total: f64 = rows.iter().filter_map(|x| x.1).sum();
    let unknown: Vec<String> = rows.iter().filter(|x| x.1.is_none()).map(|x| x.0.clone()).collect();
    let limit = a.f_or("limit", f64::INFINITY)?;
    let big = rows.iter().filter(|x| x.1.is_some()).max_by(|x, y| x.1.partial_cmp(&y.1).unwrap_or(std::cmp::Ordering::Equal)).map(|x| x.0.clone());
    Ok(obj! {"terms" => J::Arr(rows.iter().map(|x| obj! {"source" => x.0.clone(), "error" => x.1, "known" => x.1.is_some(), "meaning" => x.2}).collect()), "sum_of_known_terms" => total, "largest_known_term" => big, "unknown_terms" => unknown.clone(), "complete" => unknown.is_empty(), "within_limit" => if unknown.is_empty() { J::from(total <= limit) } else { J::Null }, "note" => "a sum of worst cases; it is a total only when no term is unknown"})
}

// ── plugins ─────────────────────────────────────────────────────────────────
const PERMISSIONS: [&str; 3] = ["compute", "read_data", "store"];
/// Functions a plugin step may call, by permission. Everything else, and all secrets, stay out of reach.
fn step_allowed(op: &str, granted: &[String]) -> Result<(), String> {
    let need = match op { "ledger" | "job" | "policy_check" | "evidence_passport" | "workflow" | "plugin_host" | "secrets_vault" | "approval_inbox" | "write_columns" | "tenant_admin" => return Err(format!("'{op}' is never available to plugins")), "artifact_store" | "matrix_load" | "model_registry" | "expression_cache" => "store", "read_columns" | "read_spreadsheet" | "sample_datasets" | "data_pipeline" | "data_profile" => "read_data", _ => "compute" };
    if granted.iter().any(|g| g == need) { Ok(()) } else { Err(format!("'{op}' needs the '{need}' permission")) }
}
fn plugin_checks(m: &J) -> Vec<String> {
    let mut bad = vec![];
    for k in ["id", "version", "publisher", "license", "engine"] { if m.get(k).and_then(J::as_str).is_none_or(str::is_empty) { bad.push(format!("'{k}' is missing")); } }
    let id = m.s_or("id", "");
    if !id.is_empty() && !(id.contains('.') && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')) { bad.push("an id looks like vendor.name".into()); }
    let major = |v: &str| v.trim_start_matches('^').split('.').next().and_then(|x| x.parse::<u32>().ok());
    if major(m.s_or("engine", "")) != major(VERSION) { bad.push(format!("made for engine '{}', this is {VERSION}", m.s_or("engine", ""))); }
    let granted: Vec<String> = m.get("permissions").and_then(J::as_arr).map(|v| v.iter().filter_map(J::as_str).map(String::from).collect()).unwrap_or_default();
    for p in &granted { if !PERMISSIONS.contains(&p.as_str()) { bad.push(format!("permission '{p}' does not exist")); } }
    for k in ["binary", "script", "command", "entry", "url"] { if m.has(k) { bad.push(format!("'{k}' is not accepted: plugins are data, never code")); } }
    match m.get("functions").and_then(J::as_obj) {
        None => bad.push("'functions' is missing".into()),
        Some(fs) => for (name, f) in fs {
            if crate::registry().iter().any(|o| o.name == name) { bad.push(format!("'{name}' would replace a built-in function")); }
            match f.get("steps").and_then(J::as_arr) { None => bad.push(format!("'{name}' has no steps")), Some(st) => for s in st { let op = s.s_or("function", ""); if !crate::registry().iter().any(|o| o.name == op) { bad.push(format!("'{name}' calls unknown function '{op}'")); } else if let Err(e) = step_allowed(op, &granted) { bad.push(format!("'{name}': {e}")); } } }
            if f.get("test").is_none() { bad.push(format!("'{name}' has no test")); }
        },
    }
    for cap in m.get("claims").and_then(J::as_arr).unwrap_or(&[]) { if let Some(x) = cap.as_str() { if ["gpu", "qpu", "hardware", "native"].iter().any(|w| x.to_lowercase().contains(w)) { bad.push(format!("claim '{x}' cannot be met by a declarative plugin")); } } }
    bad
}
fn substitute(j: &J, input: &J) -> R<J> {
    if let Some(k) = j.get("$input").and_then(J::as_str) { return input.get(k).cloned().or_else(|| j.get("default").cloned()).ok_or_else(|| format!("input '{k}' is required")); }
    Ok(match j { J::Obj(o) => J::Obj(o.iter().map(|(k, v)| Ok((k.clone(), substitute(v, input)?))).collect::<R<_>>()?), J::Arr(v) => J::Arr(v.iter().map(|x| substitute(x, input)).collect::<R<_>>()?), x => x.clone() })
}
fn plugin_run(m: &J, name: &str, input: &J) -> R { let f = m.get("functions").and_then(|f| f.get(name)).ok_or_else(|| format!("the plugin has no function '{name}'"))?; let r = crate::call("workflow", &obj! {"steps" => substitute(f.get("steps").ok_or("no steps")?, input)?})?; r.get("result").cloned().ok_or_else(|| "no result".into()) }
fn conformance(m: &J) -> Vec<J> {
    m.get("functions").and_then(J::as_obj).unwrap_or(&[]).iter().map(|(name, f)| { let t = f.get("test").cloned().unwrap_or(J::Null); let r = plugin_run(m, name, t.get("input").unwrap_or(&J::Obj(vec![]))); let (ok, why) = match (&r, t.get("expect").and_then(J::as_obj)) { (Err(e), _) => (false, e.clone()), (_, None) => (false, "the test expects nothing".into()), (Ok(r), Some(x)) => { let miss: Vec<String> = x.iter().filter(|(k, v)| !r.get(k).is_some_and(|w| close(v, w, 1e-9))).map(|(k, _)| k.clone()).collect(); (miss.is_empty() && !x.is_empty(), if miss.is_empty() { "ok".into() } else { format!("differs in {}", miss.join(", ")) }) } }; obj! {"function" => name.as_str(), "passed" => ok, "detail" => why} }).collect()
}
/// Install, list, run and remove signed plugins. A plugin is a set of named workflows over built-in functions.
fn plugin_host(a: &J) -> R {
    let path = space(a)?.join("plugins.json");
    let mut db: Vec<(String, J)> = std::fs::read_to_string(&path).ok().and_then(|s| J::parse(&s).ok()).and_then(|j| j.as_obj().map(<[_]>::to_vec)).unwrap_or_default();
    let save = |db: &Vec<(String, J)>| std::fs::write(&path, J::Obj(db.clone()).to_string()).map_err(|e| e.to_string());
    let digest = |m: &J| sha256(canonical(m).as_bytes());
    match a.s_or("action", "list") {
        "list" => Ok(obj! {"plugins" => J::Arr(db.iter().map(|(k, v)| obj! {"id" => k.as_str(), "version" => v.get("manifest").map_or("", |m| m.s_or("version", "")), "publisher" => v.get("manifest").map_or("", |m| m.s_or("publisher", "")), "functions" => v.get("manifest").and_then(|m| m.get("functions")).and_then(J::as_obj).map(|f| f.iter().map(|x| x.0.clone()).collect::<Vec<_>>()), "sha256" => v.s_or("sha256", "")}).collect()), "built_in_functions" => crate::registry().len()}),
        "sign" => { let k = a.s("key")?; if k.len() < 16 { return Err("the publisher key needs at least 16 characters".into()); } let m = a.get("manifest").ok_or("'manifest' is required")?; Ok(obj! {"signature" => hmac(k.as_bytes(), canonical(m).as_bytes()), "sha256" => digest(m)}) }
        "check" => { let m = a.get("manifest").ok_or("'manifest' is required")?; let bad = plugin_checks(m); let t = if bad.is_empty() { conformance(m) } else { vec![] }; let ok = bad.is_empty() && t.iter().all(|x| x.b_or("passed", false)); Ok(obj! {"conforms" => ok, "problems" => bad, "tests" => J::Arr(t)}) }
        "install" => {
            let m = a.get("manifest").ok_or("'manifest' is required")?;
            let id = m.s_or("id", "").to_string();
            let trusted = a.get("trusted_publishers").and_then(|t| t.get(m.s_or("publisher", ""))).and_then(J::as_str).ok_or("the publisher is not on the trusted list; nothing was installed")?;
            if trusted.len() < 16 || hmac(trusted.as_bytes(), canonical(m).as_bytes()) != a.s_or("signature", "") { return Err("the signature does not match the manifest; nothing was installed".into()); }
            let bad = plugin_checks(m);
            if !bad.is_empty() { return Err(format!("the plugin was refused: {}", bad.join("; "))); }
            if a.get("approved_by").and_then(J::as_str).is_none_or(str::is_empty) { return Err("someone has to approve the plugin ('approved_by'); nothing was installed".into()); }
            let version = |v: &str| v.split('.').map(|x| x.parse().unwrap_or(0)).collect::<Vec<u32>>();
            if let Some((_, old)) = db.iter().find(|x| x.0 == id) { let o = old.get("manifest").map_or("", |m| m.s_or("version", "")); if version(m.s_or("version", "")) <= version(o) { return Err(format!("'{id}' {o} is already installed; a new version must be higher")); } }
            for (k, v) in &db { if *k != id { for (f, _) in m.get("functions").and_then(J::as_obj).unwrap_or(&[]) { if v.get("manifest").and_then(|m| m.get("functions")).is_some_and(|x| x.has(f)) { return Err(format!("'{f}' is already provided by '{k}'")); } } } }
            let t = conformance(m);
            if let Some(x) = t.iter().find(|x| !x.b_or("passed", false)) { return Err(format!("its own test failed: {x}")); }
            db.retain(|x| x.0 != id);
            db.push((id.clone(), obj! {"manifest" => m.clone(), "sha256" => digest(m), "approved_by" => a.s("approved_by")?, "installed" => now() as f64}));
            save(&db)?;
            Ok(obj! {"installed" => id, "tests" => J::Arr(t)})
        }
        "uninstall" => { let id = a.s("id")?; let n = db.len(); db.retain(|x| x.0 != id); if db.len() == n { return Err(format!("'{id}' is not installed")); } save(&db)?; Ok(obj! {"uninstalled" => id, "remaining" => db.len()}) }
        "run" => {
            let id = a.s("id")?;
            let v = &db.iter().find(|x| x.0 == id).ok_or_else(|| format!("'{id}' is not installed, so it cannot run"))?.1;
            let m = v.get("manifest").ok_or("the record is damaged")?;
            if digest(m) != v.s_or("sha256", "") { return Err("the stored plugin changed after approval; it will not run".into()); }
            let bad = plugin_checks(m);
            if !bad.is_empty() { return Err(format!("the plugin no longer passes its checks: {}", bad.join("; "))); }
            Ok(obj! {"plugin" => id, "function" => a.s("function")?, "result" => plugin_run(m, a.s("function")?, a.get("input").unwrap_or(&J::Obj(vec![])))?})
        }
        o => Err(format!("unknown action '{o}'; use list, sign, check, install, run or uninstall")),
    }
}

// ── instances ───────────────────────────────────────────────────────────────
/// Read standard optimisation files. Anything that cannot be represented is an error, never dropped.
fn instance_import(a: &J) -> R {
    let text = a.s("text")?;
    if text.len() > 2_000_000 { return Err("the file is larger than 2 MB".into()); }
    let num = |s: &str| s.parse::<f64>().ok().filter(|x| x.is_finite()).ok_or_else(|| format!("'{s}' is not a number"));
    let kind = match a.s_or("format", "auto") { "auto" => { let t = text.trim_start(); if t.contains("\nROWS") { "mps" } else if t.lines().any(|l| l.starts_with("p cnf")) { "cnf" } else if t.lines().any(|l| l.starts_with("p edge") || l.starts_with("p col")) { "graph" } else if t.contains("NODE_COORD_SECTION") || t.contains("EDGE_WEIGHT_SECTION") { "tsplib" } else if t.lines().any(|l| l.starts_with("p qubo")) { "qubo" } else if t.to_lowercase().contains("subject to") || t.to_lowercase().contains("\nst\n") { "lp" } else { return Err("the format was not recognised; name it".into()) } } k => k };
    type Row = (String, Vec<(usize, f64)>, String, f64);
    let mut names: Vec<String> = vec![];
    let mut cost: Vec<f64> = vec![];
    let (mut rows, mut int, mut lo, mut hi): (Vec<Row>, Vec<bool>, Vec<f64>, Vec<f64>) = (vec![], vec![], vec![], vec![]);
    let mut max = false;
    fn var(n: &str, names: &mut Vec<String>, cost: &mut Vec<f64>, int: &mut Vec<bool>, lo: &mut Vec<f64>, hi: &mut Vec<f64>) -> usize { names.iter().position(|x| x == n).unwrap_or_else(|| { names.push(n.into()); cost.push(0.0); int.push(false); lo.push(0.0); hi.push(f64::INFINITY); names.len() - 1 }) }
    match kind {
        "mps" => {
            let (mut sec, mut goal, mut integer, mut free) = ("", String::new(), false, vec![]);
            for (k, l) in text.lines().enumerate() {
                let bad = |m: &str| format!("line {}: {m}", k + 1);
                if l.starts_with('*') || l.trim().is_empty() { continue; }
                let w: Vec<&str> = l.split_whitespace().collect();
                if !l.starts_with(' ') && !l.starts_with('\t') { sec = match w[0] { "NAME" => "NAME", "ROWS" => "ROWS", "COLUMNS" => "COLUMNS", "RHS" => "RHS", "BOUNDS" => "BOUNDS", "RANGES" => "RANGES", "OBJSENSE" => { if w.get(1) == Some(&"MAX") { max = true; } "OBJSENSE" } "ENDATA" => break, o => return Err(bad(&format!("section '{o}' is not supported"))) }; continue; }
                match sec {
                    "OBJSENSE" => max = w[0].starts_with("MAX"),
                    "ROWS" => { if w.len() != 2 { return Err(bad("a row has a type and a name")); } match w[0] { "N" => if goal.is_empty() { goal = w[1].into() } else { free.push(w[1].to_string()) }, "L" | "G" | "E" => rows.push((w[1].into(), vec![], match w[0] { "L" => "<=", "G" => ">=", _ => "==" }.into(), 0.0)), o => return Err(bad(&format!("row type '{o}'"))) } }
                    "COLUMNS" => { if w.len() >= 3 && w[1] == "'MARKER'" { integer = w[2] == "'INTORG'"; continue; } if w.len() < 3 || w.len() % 2 == 0 { return Err(bad("a column line has a name and pairs")); } let v = var(w[0], &mut names, &mut cost, &mut int, &mut lo, &mut hi); if integer { int[v] = true; } for p in w[1..].chunks(2) { let x = num(p[1])?; if p[0] == goal { cost[v] = x; } else if free.iter().any(|f| f == p[0]) { return Err(bad("a second objective row is not supported")); } else { rows.iter_mut().find(|r| r.0 == p[0]).ok_or_else(|| bad(&format!("row '{}' was not declared", p[0])))?.1.push((v, x)); } } }
                    "RHS" => { let s = w.len() % 2; for p in w[s..].chunks(2) { if p[0] == goal { return Err(bad("an objective constant is not supported")); } rows.iter_mut().find(|r| r.0 == p[0]).ok_or_else(|| bad(&format!("row '{}' was not declared", p[0])))?.3 = num(p[1])?; } }
                    "RANGES" => { let s = w.len() % 2; for p in w[s..].chunks(2) { let r = rows.iter().find(|r| r.0 == p[0]).cloned().ok_or_else(|| bad("unknown row"))?; let g = num(p[1])?; let (op, rhs) = match r.2.as_str() { "<=" => (">=", r.3 - g.abs()), ">=" => ("<=", r.3 + g.abs()), _ => return Err(bad("a range on an equality is not supported")) }; rows.push((format!("{} range", r.0), r.1, op.into(), rhs)); } }
                    "BOUNDS" => { if w.len() < 3 { return Err(bad("a bound has a type, a set and a column")); } let v = names.iter().position(|n| n == w[2]).ok_or_else(|| bad("the column was not declared"))?; let x = if w.len() > 3 { num(w[3])? } else { 0.0 }; match w[0] { "UP" => hi[v] = x, "LO" => lo[v] = x, "FX" => { lo[v] = x; hi[v] = x; } "BV" => { int[v] = true; hi[v] = 1.0; } "FR" => lo[v] = f64::NEG_INFINITY, "MI" => lo[v] = f64::NEG_INFINITY, "PL" => {} "UI" => { int[v] = true; hi[v] = x; } "LI" => { int[v] = true; lo[v] = x; } o => return Err(bad(&format!("bound type '{o}'"))) } }
                    _ => return Err(bad("data outside a section")),
                }
            }
            if goal.is_empty() { return Err("the file has no objective row".into()); }
        }
        "lp" => {
            let clean: String = text.lines().map(|l| l.split('\\').next().unwrap_or("")).collect::<Vec<_>>().join("\n");
            let mut sec = "";
            let mut parts: Vec<(&str, String)> = vec![];
            for l in clean.lines() { let t = l.trim().to_lowercase(); let s = match t.as_str() { "maximize" | "maximise" | "max" => { max = true; "goal" } "minimize" | "minimise" | "min" => "goal", "subject to" | "st" | "s.t." | "such that" => "rows", "bounds" => "bounds", "binary" | "binaries" | "bin" => "binary", "general" | "generals" | "gen" | "integers" => "general", "end" => "end", _ => { if !t.is_empty() { if sec.is_empty() || sec == "end" { return Err(format!("'{}' is outside a section", l.trim())); } parts.push((sec, l.trim().into())); } continue } }; sec = s; }
            let mut expr = |s: &str| -> R<Vec<(usize, f64)>> { let t = s.replace('+', " + ").replace('-', " - ").replace('*', " "); if t.contains('[') || t.contains('^') { return Err("quadratic terms are not supported in this reader".into()); } let (mut sign, mut k, mut out) = (1.0, None, vec![]); for w in t.split_whitespace() { match w { "+" => {} "-" => sign = -sign, _ => if let Ok(x) = w.parse::<f64>() { if k.is_some() { return Err(format!("two numbers in a row near '{w}'")); } k = Some(x); } else { if !w.starts_with(|c: char| c.is_alphabetic() || c == '_') { return Err(format!("'{w}' is not a variable")); } out.push((var(w, &mut names, &mut cost, &mut int, &mut lo, &mut hi), sign * k.unwrap_or(1.0))); sign = 1.0; k = None; } } } if k.is_some() { return Err("a constant inside an expression is not supported".into()); } Ok(out) };
            let strip = |s: &str| -> (Option<String>, String) { match s.split_once(':') { Some((n, r)) => (Some(n.trim().into()), r.into()), None => (None, s.into()) } };
            let mut goal = String::new();
            let mut cur = String::new();
            let mut lines = vec![];
            for (s, l) in &parts { match *s { "goal" => { goal += " "; goal += &strip(l).1; } "rows" => { cur += " "; cur += l; if let Some(p) = cur.rfind(['<', '>', '=']) { if num(cur[p + 1..].trim()).is_ok() { lines.push(std::mem::take(&mut cur)); } } } _ => {} } }
            if !cur.trim().is_empty() { return Err(format!("constraint '{}' has no right-hand side", cur.trim())); }
            let terms = expr(&goal)?;
            for l in &lines { let (n, body) = strip(l); let p = body.find(['<', '>', '=']).ok_or("no operator")?; let q = body.rfind(['<', '>', '=']).unwrap_or(p); if q > p + 1 { return Err("double-sided constraints are not supported".into()); } let op = match &body[p..=q] { "<" | "<=" | "=<" => "<=", ">" | ">=" | "=>" => ">=", "=" | "==" => "==", o => return Err(format!("operator '{o}'")) }; rows.push((n.unwrap_or_else(|| format!("c{}", rows.len() + 1)), expr(&body[..p])?, op.into(), num(body[q + 1..].trim())?)); }
            for (v, x) in terms { cost[v] += x; }
            for (s, l) in &parts { match *s { "binary" | "general" => for w in l.split_whitespace() { let v = names.iter().position(|n| n == w).ok_or_else(|| format!("'{w}' is not used in the model"))?; int[v] = true; if *s == "binary" { hi[v] = 1.0; } }, "bounds" => { let w: Vec<&str> = l.split_whitespace().collect(); let at = |n: &str| names.iter().position(|x| x == n).ok_or_else(|| format!("'{n}' is not used in the model")); match w.as_slice() { [n, "<=", x] => hi[at(n)?] = num(x)?, [n, ">=", x] => lo[at(n)?] = num(x)?, [n, "=", x] => { let v = at(n)?; lo[v] = num(x)?; hi[v] = lo[v]; } [x, "<=", n, "<=", y] => { let v = at(n)?; lo[v] = num(x)?; hi[v] = num(y)?; } [n, "free"] => lo[at(n)?] = f64::NEG_INFINITY, _ => return Err(format!("bound '{l}' is not supported")) } } _ => {} } }
        }
        "cnf" | "graph" | "qubo" => {
            let (mut n, mut want, mut data) = (0, 0, vec![]);
            let mut cur = vec![];
            for l in text.lines() { let w: Vec<&str> = l.split_whitespace().collect(); if w.is_empty() || w[0] == "c" { continue; } if w[0] == "p" { let q = if kind == "qubo" { (w.get(3), w.get(5)) } else { (w.get(2), w.get(3)) }; n = q.0.and_then(|x| x.parse().ok()).ok_or("the problem line is not readable")?; want = q.1.and_then(|x| x.parse::<usize>().ok()).ok_or("the problem line is not readable")?; continue; } match kind { "cnf" => for x in w { let v: i64 = x.parse().map_err(|_| format!("'{x}' is not a literal"))?; if v == 0 { data.push(std::mem::take(&mut cur)); } else { if v.unsigned_abs() as usize > n { return Err(format!("literal {v} is out of range")); } cur.push(v as f64); } }, "graph" => { if w[0] != "e" || w.len() != 3 { return Err(format!("line '{l}' is not an edge")); } data.push(vec![num(w[1])?, num(w[2])?]); } _ => { if w.len() != 3 { return Err(format!("line '{l}' is not an entry")); } data.push(vec![num(w[0])?, num(w[1])?, num(w[2])?]); } } }
            if !cur.is_empty() { return Err("the last clause does not end with 0".into()); }
            if kind == "qubo" { let off = data.iter().filter(|d| d[0] != d[1]).count(); if off != want { return Err(format!("the file promises {want} couplings but has {off}")); } } else if data.len() != want { return Err(format!("the file promises {want} entries but has {}", data.len())); }
            let base = if kind == "qubo" { 0.0 } else { 1.0 };
            if kind != "cnf" && data.iter().any(|d| d[..2].iter().any(|x| *x < base || *x >= n as f64 + base)) { return Err("an entry names a node outside the range".into()); }
            return Ok(match kind { "cnf" => obj! {"format" => "cnf", "variables" => n, "clauses" => J::Arr(data.iter().map(|d| J::from(d.clone())).collect()), "clause_count" => want}, "graph" => obj! {"format" => "graph", "nodes" => n, "edges" => J::Arr(data.iter().map(|d| J::from(vec![d[0] - 1.0, d[1] - 1.0])).collect()), "edge_count" => want}, _ => obj! {"format" => "qubo", "model" => obj! {"sense" => "min", "objective" => obj! {"linear" => { let mut v = vec![0.0; n]; for d in &data { if d[0] == d[1] { v[d[0] as usize] += d[2]; } } v }, "quadratic" => J::Arr(data.iter().filter(|d| d[0] != d[1]).map(|d| J::from(d.clone())).collect())}}, "entries" => data.len()} });
        }
        "tsplib" => {
            let mut h: BTreeMap<String, String> = BTreeMap::new();
            let (mut sec, mut xy, mut w, mut dem, mut depot) = (String::new(), vec![], vec![], vec![], vec![]);
            for l in text.lines() { let l = l.trim(); if l.is_empty() || l == "EOF" { continue; } if l.ends_with("_SECTION") { sec = l.into(); continue; } if let Some((k, v)) = l.split_once(':') { if sec.is_empty() { h.insert(k.trim().into(), v.trim().into()); continue; } } let v: Vec<f64> = l.split_whitespace().map(num).collect::<R<_>>()?; match sec.as_str() { "NODE_COORD_SECTION" => { if v.len() != 3 { return Err("a coordinate line has an index and two numbers".into()); } xy.push(vec![v[1], v[2]]); } "EDGE_WEIGHT_SECTION" => w.extend(v), "DEMAND_SECTION" => dem.push(v.get(1).copied().ok_or("a demand line has two numbers")?), "DEPOT_SECTION" => depot.extend(v.into_iter().filter(|x| *x > 0.0)), o => return Err(format!("section '{o}' is not supported")) } }
            let n: usize = h.get("DIMENSION").and_then(|x| x.parse().ok()).ok_or("DIMENSION is missing")?;
            if n > 2000 { return Err("up to 2000 nodes are read".into()); }
            let t = h.get("EDGE_WEIGHT_TYPE").map_or("", String::as_str);
            let m: Vec<Vec<f64>> = match t { "EUC_2D" | "CEIL_2D" => { if xy.len() != n { return Err(format!("{n} nodes were promised, {} were given", xy.len())); } xy.iter().map(|p| xy.iter().map(|q| { let d = (p[0] - q[0]).hypot(p[1] - q[1]); if t == "EUC_2D" { (d + 0.5).floor() } else { d.ceil() } }).collect()).collect() } "EXPLICIT" => { let f = h.get("EDGE_WEIGHT_FORMAT").map_or("", String::as_str); let mut d = vec![vec![0.0; n]; n]; let mut it = w.iter(); let mut next = || it.next().copied().ok_or("the weight section is too short"); for i in 0..n { let (s, e) = match f { "FULL_MATRIX" => (0, n), "LOWER_DIAG_ROW" => (0, i + 1), "UPPER_ROW" => (i + 1, n), o => return Err(format!("weight format '{o}' is not supported")) }; for j in s..e { d[i][j] = next()?; if f != "FULL_MATRIX" { d[j][i] = d[i][j]; } } } if it.next().is_some() { return Err("the weight section is too long".into()); } d } o => return Err(format!("edge weight type '{o}' is not supported")) };
            if !dem.is_empty() && dem.len() != n { return Err("a demand is missing".into()); }
            return Ok(obj! {"format" => "tsplib", "name" => h.get("NAME").cloned(), "nodes" => n, "distances" => J::Arr(m.into_iter().map(J::from).collect()), "coordinates" => J::Arr(xy.into_iter().map(J::from).collect()), "demands" => dem, "capacity" => h.get("CAPACITY").and_then(|x| x.parse::<f64>().ok()), "depots" => depot});
        }
        o => return Err(format!("unknown format '{o}'; use mps, lp, cnf, graph, qubo or tsplib")),
    }
    if names.is_empty() { return Err("the model has no variables".into()); }
    let n = names.len();
    let binary = (0..n).all(|i| int[i] && lo[i] == 0.0 && hi[i] == 1.0);
    let counts = (rows.len(), rows.iter().map(|r| r.1.len()).sum::<usize>());
    let model = binary.then(|| obj! {"sense" => if max { "max" } else { "min" }, "variables" => names.clone(), "objective" => obj! {"linear" => cost.clone()}, "constraints" => J::Arr(rows.iter().map(|r| obj! {"name" => r.0.clone(), "terms" => J::Arr(r.1.iter().map(|(i, x)| J::from(vec![*i as f64, *x])).collect()), "op" => r.2.clone(), "rhs" => r.3}).collect())});
    let lp = if lo.iter().all(|x| *x >= 0.0) { let mut cons: Vec<J> = rows.iter().map(|r| { let mut v = vec![0.0; n]; for (i, x) in &r.1 { v[*i] += x; } obj! {"a" => v, "op" => r.2.clone(), "rhs" => r.3} }).collect(); for i in 0..n { let mut e = vec![0.0; n]; e[i] = 1.0; if hi[i].is_finite() { cons.push(obj! {"a" => e.clone(), "op" => "<=", "rhs" => hi[i]}); } if lo[i] > 0.0 { cons.push(obj! {"a" => e, "op" => ">=", "rhs" => lo[i]}); } } Some(obj! {"sense" => if max { "max" } else { "min" }, "objective" => cost.clone(), "integers" => (0..n).filter(|i| int[*i]).collect::<Vec<_>>(), "constraints" => J::Arr(cons)}) } else { None };
    let mut out = vec![("format".to_string(), J::from(kind)), ("variables".into(), J::from(names)), ("integer_variables".into(), J::from(int.iter().filter(|x| **x).count())), ("constraints_read".into(), J::from(counts.0)), ("coefficients_read".into(), J::from(counts.1)), ("binary_model".into(), model.unwrap_or(J::Null)), ("linear_program".into(), lp.clone().unwrap_or(J::Null)), ("text_sha256".into(), J::from(sha256(text.as_bytes())))];
    if a.b_or("solve", false) { out.push(("solution".into(), crate::call("linear_program", &lp.ok_or("variables with negative lower bounds cannot be solved here")?)?)); }
    Ok(J::Obj(out))
}

// ── classroom ───────────────────────────────────────────────────────────────
/// Lessons and small games. Every number shown comes from the engine; every lesson lists what it assumes.
fn classroom(a: &J) -> R {
    let lessons = [("coin", "A fair quantum coin and why two flips undo each other"), ("bell_game", "The CHSH game: win more often than any classical plan"), ("teleport", "Move a qubit with two classical bits"), ("search", "Find a marked card with fewer looks"), ("error_shield", "Protect a bit with three qubits"), ("magic_square", "Win the Mermin-Peres square every time")];
    let name = a.s_or("lesson", "list");
    if name == "list" { return Ok(obj! {"lessons" => J::Arr(lessons.iter().map(|l| obj! {"id" => l.0, "title" => l.1}).collect())}); }
    let title = lessons.iter().find(|l| l.0 == name).map(|l| l.1).ok_or_else(|| format!("no lesson '{name}'"))?;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let rounds = a.u_max("rounds", 2000, 50_000)?.max(10);
    let answer = a.get("answer").and_then(J::as_f64);
    let prob = |q: &Circuit, b: usize| -> R<f64> { Ok(sim::prob_one(&sim::statevector(q)?, b)) };
    let (question, truth, tol, shown, why): (&str, f64, f64, J, &str) = match name {
        "coin" => { let mut one = Circuit::new(1); one.g("h", &[0]); let mut two = one.clone(); two.g("h", &[0]); let (p, q) = (prob(&one, 0)?, prob(&two, 0)?); let heads = (0..rounds).filter(|_| rng.chance(p)).count(); ("What is the chance of reading 1 after two flips in a row?", q, 0.02, obj! {"one_flip" => p, "two_flips" => q, "observed_heads" => heads, "rounds" => rounds, "circuit" => two.to_json()}, "The two paths to 1 cancel. A classical coin has nothing that can cancel.") }
        "bell_game" => {
            let mut score = 0.0;
            let mut table = vec![];
            for (x, y) in [(0, 0), (0, 1), (1, 0), (1, 1)] { let mut q = Circuit::new(2); q.g("h", &[0]).g("cx", &[0, 1]); let (ta, tb) = ([0.0, std::f64::consts::FRAC_PI_2][x], [std::f64::consts::FRAC_PI_4, -std::f64::consts::FRAC_PI_4][y]); q.r("ry", &[0], &[-ta]).r("ry", &[1], &[-tb]); let s = sim::statevector(&q)?; let win: f64 = (0..4usize).filter(|i| (i & 1) ^ (i >> 1) == x & y).map(|i| s[i].norm2()).sum(); score += win / 4.0; table.push(obj! {"questions" => vec![x, y], "win_probability" => win}); }
            let mut best = 0; for m in 0..16usize { best = best.max([(0, 0), (0, 1), (1, 0), (1, 1)].iter().filter(|(x, y)| (m >> x & 1) ^ (m >> (2 + y) & 1) == x & y).count()); }
            let wins = (0..rounds).filter(|_| rng.chance(score)).count();
            ("What share of rounds can the quantum team win?", score, 0.01, obj! {"quantum" => score, "best_classical" => best as f64 / 4.0, "observed" => wins as f64 / rounds as f64, "by_question" => J::Arr(table)}, "All 16 classical plans were tried; none passes 75%.")
        }
        "teleport" => { let r = crate::call("communication", &obj! {"protocol" => "teleport", "theta" => a.f_or("theta", 1.0)?, "phi" => a.f_or("phi", 0.4)?})?; let f = r.f("minimum_fidelity")?; ("How close is the received qubit to the original (0 to 1)?", f, 0.01, r, "Two classical bits still have to travel, so nothing moves faster than light.") }
        "search" => { let n = a.u_max("qubits", 4, 8)?.max(2); let dim = 1usize << n; let card = a.u_max("card", 5.min(dim - 1), dim - 1)?; let r = crate::call("grover", &obj! {"qubits" => n, "marked" => vec![sim::bits_str(card, n)]})?; let looks = (std::f64::consts::FRAC_PI_4 * (dim as f64).sqrt()).floor(); ("How many looks does the quantum search use?", looks, 0.5, obj! {"cards" => dim, "quantum_looks" => looks, "average_classical_looks" => (dim as f64 + 1.0) / 2.0, "run" => r}, "The gain is a square root, not a miracle, and it needs a way to ask the question in superposition.") }
        "error_shield" => { let p = a.f_or("error", 0.1)?.clamp(0.0, 1.0); let exact = 3.0 * p * p * (1.0 - p) + p * p * p; let mut bad = 0; for _ in 0..rounds { let e: Vec<bool> = (0..3).map(|_| rng.chance(p)).collect(); let mut q = Circuit::new(3); for (i, x) in e.iter().enumerate() { if *x { q.g("x", &[i]); } } let mut t = crate::stab::Tableau::new(3); for g in &q.ops { t.apply(g)?; } let m: Vec<u8> = (0..3).map(|i| t.measure(i, &mut rng).0).collect(); bad += usize::from(m.iter().map(|b| *b as usize).sum::<usize>() >= 2); } ("What is the error rate after the majority vote?", exact, 0.02, obj! {"physical_error" => p, "protected_error" => exact, "observed" => bad as f64 / rounds as f64, "rounds" => rounds, "helps" => exact < p}, "It helps only while the physical error is below one half, and only against flips.") }
        _ => {
            // the nine observables multiply to +1 in rows and to −1 in the last column
            let sq = [["XI", "IX", "XX"], ["IZ", "ZI", "ZZ"], ["XZ", "ZX", "YY"]];
            let m = |w: &str| -> R<Mat> { Ok(sim::h_matrix(&[sim::Pauli::parse(w, 1.0, 2)?], 2)) };
            let sign = |v: [&str; 3]| -> R<f64> { Ok(m(v[0])?.mul(&m(v[1])?).mul(&m(v[2])?).at(0, 0).re) };
            let rows: Vec<f64> = (0..3).map(|i| sign(sq[i])).collect::<R<_>>()?;
            let cols: Vec<f64> = (0..3).map(|j| sign([sq[0][j], sq[1][j], sq[2][j]])).collect::<R<_>>()?;
            let best = (0..512usize).map(|t| { let b = |i: usize| if t >> i & 1 == 1 { -1.0 } else { 1.0 }; (0..3).filter(|i| b(3 * i) * b(3 * i + 1) * b(3 * i + 2) == rows[*i]).count() + (0..3).filter(|j| b(*j) * b(j + 3) * b(j + 6) == cols[*j]).count() }).max().unwrap_or(0);
            ("How many of the six rules can a fixed table of signs satisfy?", best as f64, 0.1, obj! {"row_products" => rows, "column_products" => cols, "rules_a_fixed_table_can_meet" => best, "rules" => 6}, "All 512 fixed tables were tried. Quantum measurements meet all six rules because no fixed values exist.")
        }
    };
    let mark = answer.map(|x| obj! {"answer" => x, "correct" => (x - truth).abs() <= tol, "engine_value" => truth});
    Ok(obj! {"lesson" => name, "title" => title, "question" => question, "engine_output" => shown, "marked" => mark, "why" => why, "assumptions" => "ideal, noise-free devices unless the lesson adds an error; results are simulated on this computer"})
}

const PLUGIN: &str = r#"{"action":"check","manifest":{"id":"example.bell","version":"1.0.0","publisher":"example","license":"MIT","engine":"^4","permissions":["compute"],"functions":{"bell_energy":{"steps":[{"function":"expectation","arguments":{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]},"observable":{"$input":"observable","default":[["ZZ",1]]}}}],"test":{"input":{},"expect":{"value":1}}}}}}"#;
pub const OPS: &[Op] = &[
    Op { name: "verify_result", group: "Verification", summary: "Recompute or test a claimed result and mark it verified or invalid", run: verify_result, ids: "API-030", partial: "", example: r#"{"kind":"ground_energy","qubits":2,"hamiltonian":[["ZZ",1],["XX",1]],"energy":-2.0}"# },
    Op { name: "claim_gate", group: "Governance", summary: "Allow an advantage or speed-up label only with the evidence it needs", run: claim_gate, ids: "REV-024", partial: "", example: r#"{"claim":"quantum advantage on routing","evidence":{"same_instances":true}}"# },
    Op { name: "numeric_policy", group: "Verification", summary: "Finite-value policy, precision limits and physical invariants of the simulator", run: numeric_policy, ids: "ME-031 V2-005 AR-313", partial: "", example: r#"{"qubits":4,"gates":60}"# },
    Op { name: "plan_method", group: "Execution", summary: "Choose a simulation method with resource caps, conversion rules, reasons and refusals", run: plan_method,
        ids: "V2-065 ME-005 CG-006 CG-013 MS-024 MR-019 LUT-09 V2-077 V2-181 AR-310", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[1]}]},"execute":true,"shots":200}"# },
    Op { name: "planner_study", group: "Execution", summary: "Learned against analytic method choice on held-out circuits", run: planner_study, ids: "REV-042 QML-028 GL-060 AR-314", partial: "", example: r#"{"training_circuits":12,"held_out_circuits":6}"# },
    Op { name: "profile_circuit", group: "Execution", summary: "Time, memory and support by gate, tied to a circuit fingerprint and settings", run: profile_circuit, ids: "V2-089", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "explain_run", group: "Execution", summary: "Every stage from source to result, with defaults, overrides, hashes and lineage", run: explain_run, ids: "API-011 API-012 API-018 CMP-002 ME-052", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"x","qubits":[2]}]},"overrides":{"topology":"line"},"explain_qubit":1}"# },
    Op { name: "error_budget", group: "Verification", summary: "Collect the approximations behind a result and name the unknown ones", run: error_budget, ids: "V2-130", partial: "", example: r#"{"result":{"discarded_weight":0.0002,"sampling_error":0.01},"applies":["readout_error"]}"# },
    Op { name: "plugin_host", group: "Platform", summary: "Install, test, run and remove signed declarative plugins; never native code", run: plugin_host,
        ids: "API-038 V2-147 API-005 API-006 API-036 REV-030 COM-034 CMP-151 GL-095 GL-096 GL-097", partial: "", example: PLUGIN },
    Op { name: "instance_import", group: "Optimisation", summary: "Read MPS, LP, DIMACS, TSPLIB and QUBO files without dropping anything", run: instance_import, ids: "COM-016", partial: "", example: "{\"text\":\"Maximize\\n obj: 3 x + 2 y\\nSubject To\\n c1: x + y <= 4\\n c2: x + 3 y <= 6\\nBounds\\n x <= 3\\nEnd\\n\",\"solve\":true}" },
    Op { name: "classroom", group: "Platform", summary: "Lessons and games whose answers come from the engine", run: classroom, ids: "V2-146", partial: "", example: r#"{"lesson":"bell_game","answer":0.85}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn call(o: &str, a: &str) -> J { crate::call(o, &J::parse(a).unwrap()).unwrap_or_else(|e| panic!("{o}: {e}")) }
    fn err(o: &str, a: &J) -> String { crate::call(o, a).err().unwrap_or_else(|| panic!("{o} accepted {a}")) }
    fn at<'a>(j: &'a J, p: &str) -> &'a J { p.split('/').fold(j, |j, k| k.parse::<usize>().ok().and_then(|i| j.as_arr().and_then(|a| a.get(i))).or_else(|| j.get(k)).unwrap_or_else(|| panic!("no {k} in {j}"))) }
    #[test]
    fn verify_result__flags_invalid_results() {
        let ok = |a: &str| call("verify_result", a).b_or("verified", false);
        assert!(ok(r#"{"kind":"ground_energy","qubits":2,"hamiltonian":[["ZZ",1],["XX",1]],"energy":-2.0}"#));
        assert!(!ok(r#"{"kind":"ground_energy","qubits":2,"hamiltonian":[["ZZ",1],["XX",1]],"energy":-2.5}"#));
        let m = r#""model":{"sense":"max","objective":{"linear":[3,2,2]},"constraints":[{"name":"cap","terms":[[0,2],[1,1],[2,1]],"op":"<=","rhs":2}]}"#;
        assert!(ok(&format!(r#"{{"kind":"solution",{m},"assignment":[0,1,1],"objective":4,"claimed_optimal":true}}"#)));
        for bad in [r#""assignment":[1,1,0],"objective":5"#, r#""assignment":[1,0,0],"objective":4"#, r#""assignment":[1,0,0],"objective":3,"claimed_optimal":true"#] { let r = call("verify_result", &format!(r#"{{"kind":"solution",{m},{bad}}}"#)); assert_eq!(r.s("status").unwrap(), "invalid"); }
        let bell = r#""circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#;
        assert!(ok(&format!(r#"{{"kind":"distribution",{bell},"counts":{{"00":510,"11":490}}}}"#)));
        assert!(!ok(&format!(r#"{{"kind":"distribution",{bell},"counts":{{"00":700,"11":300}}}}"#)) && !ok(&format!(r#"{{"kind":"distribution",{bell},"counts":{{"00":500,"01":3,"11":497}}}}"#)));
        assert!(ok(&format!(r#"{{"kind":"rerun","function":"expectation","arguments":{{{bell},"observable":[["ZZ",1]]}},"claimed":{{"value":1}}}}"#)) && !ok(&format!(r#"{{"kind":"rerun","function":"expectation","arguments":{{{bell},"observable":[["ZZ",1]]}},"claimed":{{"value":0.9}}}}"#)));
    }
    #[test]
    fn claim_gate__blocks_unsupported_labels() {
        assert!(!ex("claim_gate").b_or("allowed", true));
        let full = r#""same_instances":true,"held_out":true,"tuned_classical_baseline":true,"end_to_end_time":true,"improvement_interval95":[0.02,0.1],"instances":20,"source":"sha256:1""#;
        assert!(!call("claim_gate", &format!(r#"{{"claim":"Quantum speed-up","evidence":{{{full}}}}}"#)).b_or("allowed", true));
        assert!(call("claim_gate", &format!(r#"{{"claim":"Quantum speed-up","evidence":{{{full},"ran_on_quantum_hardware":true,"job_id":"j1"}}}}"#)).b_or("allowed", false));
        assert!(call("claim_gate", r#"{"claim":"matches the classical optimum","evidence":{}}"#).b_or("allowed", false));
    }
    #[test]
    fn numeric_policy__invariants_and_limits() {
        let r = call("numeric_policy", r#"{"qubits":6,"gates":400}"#);
        assert!(r.b_or("passed", false), "{r}");
        assert!(r.f("mixed_state_purity").unwrap() < 0.999);
        assert!(r.f("single_precision_state_error").unwrap() > at(&r, "checks/0/error").as_f64().unwrap());
        let bad = call("numeric_policy", r#"{"values":[1,"NaN",2,"-inf"]}"#);
        assert!(!bad.b_or("accepted", true) && bad.arr("nonfinite").unwrap().len() == 2);
        let v = call("numeric_policy", r#"{"values":[1e200,0.1,1e-60]}"#);
        assert_eq!((at(&v, "single_precision/overflow_at").to_string(), at(&v, "single_precision/underflow_at").to_string(), at(&v, "square_overflows_double").to_string()), ("[0]".into(), "[2]".into(), "[0]".into()));
    }
    #[test]
    fn plan_method__refuses_bad_conversions_and_dense_width() {
        let t = r#""circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#;
        let r = call("plan_method", &format!(r#"{{{t},"method":"stabilizer","current_method":"extended_stabilizer"}}"#));
        assert!(!r.b_or("accepted", true) && r.s("reason").unwrap().contains("non-Clifford"));
        let clifford = r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]}]},"method":"stabilizer","current_method":"extended_stabilizer"}"#;
        assert!(!call("plan_method", clifford).b_or("accepted", true), "even a Clifford circuit does not make the held state a tableau");
        // wide: structured circuits run, dense random ones are refused with reasons
        let mut g = Rng::new(2);
        let dense = random_circuit(100, 2000, 0.5, &mut g).to_json();
        let r = crate::call("plan_method", &obj! {"circuit" => dense}).unwrap();
        assert!(!r.b_or("accepted", true) && r.arr("candidates").unwrap().iter().all(|x| !x.b_or("accepted", true) && !x.s("reason").unwrap().is_empty()));
        let ops: Vec<String> = (0..100).map(|q| format!(r#"{{"gate":"ry","qubits":[{q}],"params":[0.7]}}"#)).chain((0..99).step_by(2).map(|q| format!(r#"{{"gate":"cx","qubits":[{q},{}]}}"#, q + 1))).collect();
        let r = call("plan_method", &format!(r#"{{"circuit":{{"qubits":100,"ops":[{}]}},"execute":true,"shots":50}}"#, ops.join(",")));
        assert!(r.b_or("accepted", false) && ["product", "mps"].contains(&r.s("method").unwrap()));
        assert!(!call("plan_method", &format!(r#"{{{t},"max_memory_bytes":10}}"#)).b_or("accepted", true));
    }
    #[test]
    fn plan_method__all_methods_agree_where_they_apply() {
        let mut g = Rng::new(9);
        for k in 0..6 {
            let mut q = random_circuit(5, 20, 0.3, &mut g);
            if k % 2 == 0 { q.ops.retain(|x| matches!(x.name.as_str(), "h" | "s" | "cx" | "cz" | "swap")); }
            let s = sim::statevector(&q).unwrap();
            for e in estimates(&q, false, 100).iter().filter(|e| e.ok) {
                let shots = 4000;
                let (n, bytes) = execute(&q, e.name, shots, &mut Rng::new(3)).unwrap();
                let tv: f64 = (0..32).map(|i| (s[i].norm2() - *n.get(&sim::bits_str(i, 5)).unwrap_or(&0) as f64 / shots as f64).abs()).sum::<f64>() / 2.0;
                assert!(tv < 0.06, "{} {tv}", e.name);
                assert!(bytes <= e.bytes * 1.01 + 1.0, "{}: used {bytes}, forecast {}", e.name, e.bytes);
            }
        }
        // a GHZ state keeps its long-range correlation after a switch of representation
        let mut q = Circuit::new(12); q.g("h", &[0]); for i in 1..12 { q.g("cx", &[i - 1, i]); }
        for m in ["mps", "sparse", "statevector", "stabilizer"] { let (n, _) = execute(&q, m, 200, &mut g).unwrap(); assert!(n.len() == 2 && n.contains_key(&"0".repeat(12)) && n.contains_key(&"1".repeat(12)), "{m}"); }
    }
    #[test]
    fn planner_study__held_out_comparison() {
        let r = ex("planner_study");
        for k in ["learned", "analytic_rule"] { assert!(at(&r, k).f("typical_time_error_factor").unwrap() >= 1.0 && at(&r, k).f("total_time_lost_ms").unwrap() >= 0.0); }
        assert!(r.f("planner_overhead_us").unwrap() < 5000.0 && r.s("use").is_ok());
    }
    #[test]
    fn profile_circuit__ties_metrics_to_fingerprint_and_settings() {
        let (a, b) = (ex("profile_circuit"), ex("profile_circuit"));
        assert_eq!(a.s("report_id").unwrap(), b.s("report_id").unwrap());
        assert_eq!(a.f("peak_nonzero_amplitudes").unwrap(), 2.0);
        let other = call("profile_circuit", r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[1]}]}}"#);
        assert_ne!(a.s("circuit_fingerprint").unwrap(), other.s("circuit_fingerprint").unwrap());
        assert!(at(&a, "settings/engine_version").as_str().is_some() && at(&a, "by_gate/0/count").as_f64() == Some(1.0));
    }
    #[test]
    fn explain_run__stages_defaults_and_lineage() {
        let r = ex("explain_run");
        assert_eq!(at(&r, "changed_from_default").to_string(), r#"["topology"]"#);
        assert_eq!(at(&r, "settings/shots").as_f64(), Some(1000.0));
        assert!(r.arr("stages").unwrap().len() == 4 && r.b_or("stages_equivalent", false));
        assert!(at(&r, "lineage").b_or("confirmed", false) && at(&r, "lineage/source_operations").to_string() == "[0,1]");
        for bad in [r#"{"nope":1}"#, r#"{"shots":"many"}"#] { let mut a = J::parse(crate::registry().iter().find(|o| o.name == "explain_run").unwrap().example).unwrap(); if let J::Obj(o) = &mut a { o.retain(|x| x.0 != "overrides"); o.push(("overrides".into(), J::parse(bad).unwrap())); } err("explain_run", &a); }
    }
    #[test]
    fn error_budget__unknown_terms_are_visible() {
        let r = ex("error_budget");
        assert!(!r.b_or("complete", true) && r.get("within_limit") == Some(&J::Null) && at(&r, "unknown_terms").to_string() == r#"["readout_error"]"#);
        let mps = crate::call("mps_run", &J::parse(r#"{"max_bond":2,"shots":10,"circuit":{"qubits":4,"ops":[{"gate":"h","qubits":[0]},{"gate":"ry","qubits":[1],"params":[0.9]},{"gate":"cx","qubits":[0,2]},{"gate":"cx","qubits":[1,3]},{"gate":"cx","qubits":[1,2]}]}}"#).unwrap()).unwrap();
        let b = crate::call("error_budget", &obj! {"result" => mps, "limit" => 10.0}).unwrap();
        assert!(at(&b, "terms/0/source").as_str() == Some("discarded_weight") && b.b_or("within_limit", false));
    }
    #[test]
    fn plugin_host__signed_declarative_and_sandboxed() {
        let t = format!("plug-{}", std::process::id());
        let key = "publisher-secret-0001";
        let base = J::parse(PLUGIN).unwrap().get("manifest").unwrap().clone();
        assert!(ex("plugin_host").b_or("conforms", false), "{}", ex("plugin_host"));
        let edit = |k: &str, v: J| { let J::Obj(mut o) = base.clone() else { panic!() }; o.retain(|x| x.0 != k); o.push((k.into(), v)); J::Obj(o) };
        let go = |m: &J, sig: Option<String>, approve: bool| { let s = sig.unwrap_or_else(|| hmac(key.as_bytes(), canonical(m).as_bytes())); let mut o = vec![("tenant".to_string(), J::from(t.as_str())), ("action".into(), J::from("install")), ("manifest".into(), m.clone()), ("signature".into(), J::from(s)), ("trusted_publishers".into(), obj! {"example" => key})]; if approve { o.push(("approved_by".into(), J::from("lead"))); } crate::call("plugin_host", &J::Obj(o)) };
        let run = || crate::call("plugin_host", &obj! {"tenant" => t.as_str(), "action" => "run", "id" => "example.bell", "function" => "bell_energy", "input" => obj! {"observable" => J::parse(r#"[["XX",2]]"#).unwrap()}});
        assert!(run().is_err(), "not installed yet");
        assert!(go(&base, None, false).unwrap_err().contains("approve"));
        assert!(go(&edit("version", J::from("9.0.0")), Some(hmac(key.as_bytes(), canonical(&base).as_bytes())), true).unwrap_err().contains("signature"));
        assert!(go(&edit("command", J::from("cmd /c dir")), None, true).unwrap_err().contains("never code"));
        for op in ["ledger", "secrets_vault", "read_columns"] { let f = J::parse(&format!(r#"{{"x":{{"steps":[{{"function":"{op}","arguments":{{}}}}],"test":{{"input":{{}},"expect":{{"a":1}}}}}}}}"#)).unwrap(); assert!(go(&edit("functions", f), None, true).is_err(), "{op}"); }
        assert!(go(&edit("engine", J::from("^3")), None, true).unwrap_err().contains("engine"));
        assert!(go(&edit("claims", J::parse(r#"["GPU speed"]"#).unwrap()), None, true).is_err());
        let before = crate::registry().len();
        go(&base, None, true).unwrap();
        assert!((run().unwrap().get("result").unwrap().f("value").unwrap() - 2.0).abs() < 1e-9);
        assert!(go(&base, None, true).unwrap_err().contains("already installed"));
        // a change on disk after approval stops it
        let file = space(&obj! {"tenant" => t.as_str()}).unwrap().join("plugins.json");
        let text = std::fs::read_to_string(&file).unwrap();
        std::fs::write(&file, text.replace("\"MIT\"", "\"XIT\"")).unwrap();
        assert!(run().unwrap_err().contains("changed after approval"));
        std::fs::write(&file, text).unwrap();
        crate::call("plugin_host", &obj! {"tenant" => t.as_str(), "action" => "uninstall", "id" => "example.bell"}).unwrap();
        assert!(run().is_err() && crate::registry().len() == before);
    }
    #[test]
    fn instance_import__standard_files_keep_every_constraint() {
        assert!((at(&ex("instance_import"), "solution/objective").as_f64().unwrap_or_else(|| panic!("{}", ex("instance_import"))) - 11.0).abs() < 1e-9);
        let mps = "NAME TEST\nROWS\n N COST\n L LIM\n G MYROW\nCOLUMNS\n MARKER 'MARKER' 'INTORG'\n X COST 1 LIM 1\n Y COST 2 LIM 1\n Y MYROW 1\n MARKER 'MARKER' 'INTEND'\nRHS\n RHS LIM 4 MYROW 1\nBOUNDS\n BV BND X\n BV BND Y\nENDATA\n";
        let r = crate::call("instance_import", &obj! {"text" => mps}).unwrap();
        assert_eq!((r.f("constraints_read").unwrap(), r.f("coefficients_read").unwrap()), (2.0, 3.0));
        assert_eq!(at(&crate::call("optimize_model", &obj! {"model" => at(&r, "binary_model").clone()}).unwrap(), "classical/objective").as_f64(), Some(2.0));
        assert!(err("instance_import", &obj! {"text" => mps.replace("RHS LIM", "RHS LIMX")}).contains("LIMX"));
        let cnf = "c demo\np cnf 3 2\n1 -3 0\n2 3 -1 0\n";
        assert_eq!(crate::call("instance_import", &obj! {"text" => cnf}).unwrap().get("clauses").unwrap().to_string(), "[[1,-3],[2,3,-1]]");
        err("instance_import", &obj! {"text" => cnf.replace("3 2", "3 3")});
        assert_eq!(crate::call("instance_import", &obj! {"text" => "p edge 3 2\ne 1 2\ne 2 3\n"}).unwrap().get("edges").unwrap().to_string(), "[[0,1],[1,2]]");
        let tsp = "NAME : t\nTYPE : TSP\nDIMENSION : 3\nEDGE_WEIGHT_TYPE : EUC_2D\nNODE_COORD_SECTION\n1 0 0\n2 3 4\n3 0 8\nEOF\n";
        assert_eq!(crate::call("instance_import", &obj! {"text" => tsp}).unwrap().get("distances").unwrap().to_string(), "[[0,5,8],[5,0,5],[8,5,0]]");
        err("instance_import", &obj! {"text" => tsp.replace("DIMENSION : 3", "DIMENSION : 4")});
        let q = crate::call("instance_import", &obj! {"text" => "p qubo 0 3 2 1\n0 0 -1\n1 1 2\n0 2 -3\n"}).unwrap();
        assert_eq!(at(&q, "model/objective/linear").to_string(), "[-1,2,0]");
    }
    #[test]
    fn classroom__answers_come_from_the_engine() {
        let r = ex("classroom");
        assert!(at(&r, "marked").b_or("correct", false) && (at(&r, "engine_output/quantum").as_f64().unwrap() - 0.853_553).abs() < 1e-5 && at(&r, "engine_output/best_classical").as_f64() == Some(0.75));
        for l in ["coin", "teleport", "search", "error_shield", "magic_square"] { let r = call("classroom", &format!(r#"{{"lesson":"{l}","answer":-5}}"#)); assert!(!at(&r, "marked").b_or("correct", true) && !r.s("assumptions").unwrap().is_empty()); let v = at(&r, "marked/engine_value").as_f64().unwrap(); assert!(at(&call("classroom", &format!(r#"{{"lesson":"{l}","answer":{v}}}"#)), "marked").b_or("correct", false)); }
        assert_eq!(at(&call("classroom", r#"{"lesson":"magic_square"}"#), "engine_output/rules_a_fixed_table_can_meet").as_f64(), Some(5.0));
    }
    #[test]
    fn features_used_by_the_planner_are_not_negative() { let q = Circuit { ops: vec![Gate::new("h", &[0])], ..Circuit::new(1) }; assert!(estimates(&q, false, 1).iter().all(|e| e.bytes >= 0.0 && e.seconds >= 0.0)); assert_eq!(ZERO.re, 0.0); }
}
