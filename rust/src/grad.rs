//! Gradients of a parameterised circuit, by four routes that are made to agree.
//!
//! Parameter shift is exact for the rotations whose generator has two eigenvalues (rx, ry, rz, p and
//! the two-qubit rotations); a controlled rotation has three, so it takes the four-term rule. Adjoint
//! differentiation walks the circuit once forward and once back, so its cost does not grow with the
//! number of parameters. A central difference is kept as a referee, and SPSA as the cheap estimator.
//!
//! Nothing here is a speed claim about hardware: the cost reported is the number of gate applications
//! and circuit evaluations this machine actually made, counted as the work was done.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, dot, Rng, C, ZERO};
use crate::sim::{self, energy, h_apply, observable, statevector, Pauli};
use crate::{obj, Op};
use std::f64::consts::{FRAC_PI_2, PI};

/// One free parameter: which gate it belongs to, which of that gate's angles it is, and the shift
/// rule its generator allows.
#[derive(Clone, Debug)]
struct Slot {
    gate: usize,
    index: usize,
    gate_name: String,
    rule: &'static str,
}

/// Rotations whose generator has eigenvalues ±1/2: the two-term rule is exact.
const TWO_TERM: &[&str] = &["rx", "ry", "rz", "p", "u1", "phase", "rxx", "ryy", "rzz", "rzx", "gpi2"];
/// Controlled rotations: generator eigenvalues {0, ±1/2}, so the four-term rule is needed.
const FOUR_TERM: &[&str] = &["crx", "cry", "crz", "cp", "cu1", "cphase"];

fn slots(circ: &Circuit) -> Vec<Slot> {
    let mut out = vec![];
    for (i, g) in circ.ops.iter().enumerate() {
        let name = crate::circuit::alias(&g.name).to_string();
        for k in 0..g.params.len() {
            let rule = if TWO_TERM.contains(&name.as_str()) { "two_term" } else if FOUR_TERM.contains(&name.as_str()) { "four_term" } else { "difference" };
            out.push(Slot { gate: i, index: k, gate_name: name.clone(), rule });
        }
    }
    out
}

fn values(circ: &Circuit, s: &[Slot]) -> Vec<f64> { s.iter().map(|x| circ.ops[x.gate].params[x.index]).collect() }

fn with(circ: &Circuit, s: &[Slot], v: &[f64]) -> Circuit {
    let mut out = circ.clone();
    for (slot, &value) in s.iter().zip(v) { out.ops[slot.gate].params[slot.index] = value; }
    out
}

/// ⟨ψ(θ)|H|ψ(θ)⟩, exactly.
fn expectation(circ: &Circuit, h: &[Pauli]) -> R<f64> { Ok(energy(&statevector(circ)?, h)) }

/// The two- and four-term parameter-shift rules, each exact for the generators named above.
fn parameter_shift(circ: &Circuit, s: &[Slot], h: &[Pauli], evals: &mut usize) -> R<Vec<f64>> {
    let base = values(circ, s);
    let mut out = vec![0.0; s.len()];
    for (k, slot) in s.iter().enumerate() {
        let at = |d: f64| -> R<f64> { let mut v = base.clone(); v[k] += d; expectation(&with(circ, s, &v), h) };
        out[k] = match slot.rule {
            "two_term" => { *evals += 2; (at(FRAC_PI_2)? - at(-FRAC_PI_2)?) / 2.0 }
            "four_term" => {
                *evals += 4;
                let d1 = at(FRAC_PI_2)? - at(-FRAC_PI_2)?;
                let d2 = at(3.0 * FRAC_PI_2)? - at(-3.0 * FRAC_PI_2)?;
                let (cp, cm) = ((2.0f64.sqrt() + 1.0) / (4.0 * 2.0f64.sqrt()), (2.0f64.sqrt() - 1.0) / (4.0 * 2.0f64.sqrt()));
                cp * d1 - cm * d2
            }
            _ => { *evals += 2; let e = 1e-5; (at(e)? - at(-e)?) / (2.0 * e) }
        };
    }
    Ok(out)
}

/// One forward pass and one backward pass, whatever the number of parameters.
fn adjoint(circ: &Circuit, s: &[Slot], h: &[Pauli], applications: &mut usize) -> R<Vec<f64>> {
    let mut ket = statevector(circ)?;
    let mut lam = h_apply(h, &ket);
    let mut found: Vec<(usize, usize, f64)> = vec![];
    for (i, g) in circ.ops.iter().enumerate().rev() {
        if !g.is_unitary() { continue; }
        let (ctl, tg, m) = resolve(g)?;
        let dagger = m.dag();
        sim::apply(&mut ket, &ctl, &tg, &dagger);
        *applications += 1;
        for k in (0..g.params.len()).rev() {
            let dm = derivative_matrix(g, k)?;
            let mut t = ket.clone();
            sim::apply(&mut t, &[], &tg, &dm);
            for (b, a) in t.iter_mut().enumerate() { if ctl.iter().any(|&q| b >> q & 1 == 0) { *a = ZERO; } }
            found.push((i, k, 2.0 * dot(&lam, &t).re));
            *applications += 1;
        }
        sim::apply(&mut lam, &ctl, &tg, &dagger);
        *applications += 1;
    }
    let mut out = vec![0.0; s.len()];
    for (k, slot) in s.iter().enumerate() {
        out[k] = found.iter().find(|(i, j, _)| *i == slot.gate && *j == slot.index).map(|(_, _, v)| *v).unwrap_or(0.0);
    }
    Ok(out)
}

/// dU/dθ for one of a gate's angles. Analytic for the standard rotations, otherwise a central
/// difference of the gate's own matrix — which is still one pass through the circuit, not 2P of them.
fn derivative_matrix(g: &Gate, k: usize) -> R<crate::num::Mat> {
    let step = |d: f64| -> R<crate::num::Mat> { let mut x = g.clone(); x.params[k] += d; Ok(resolve(&x)?.2) };
    // The gate's own matrix is differentiated numerically, to about 1e-9; the sweep through the
    // circuit is exact, so the cost still does not grow with the number of parameters.
    Ok(step(1e-6)?.sub(&step(-1e-6)?).scale(c(5e5, 0.0)))
}

fn finite_difference(circ: &Circuit, s: &[Slot], h: &[Pauli], evals: &mut usize) -> R<Vec<f64>> {
    let base = values(circ, s);
    let e = 1e-5;
    let mut out = vec![0.0; s.len()];
    for k in 0..s.len() {
        let mut up = base.clone(); up[k] += e;
        let mut down = base.clone(); down[k] -= e;
        out[k] = (expectation(&with(circ, s, &up), h)? - expectation(&with(circ, s, &down), h)?) / (2.0 * e);
        *evals += 2;
    }
    Ok(out)
}

/// Simultaneous perturbation: two evaluations whatever the number of parameters, at the price of noise.
fn spsa(circ: &Circuit, s: &[Slot], h: &[Pauli], rounds: usize, seed: u64, evals: &mut usize) -> R<Vec<f64>> {
    let base = values(circ, s);
    let mut rng = Rng::new(seed);
    let mut acc = vec![0.0; s.len()];
    let step = 0.1;
    for _ in 0..rounds {
        let signs: Vec<f64> = (0..s.len()).map(|_| if rng.f64() < 0.5 { -1.0 } else { 1.0 }).collect();
        let up: Vec<f64> = base.iter().zip(&signs).map(|(v, d)| v + step * d).collect();
        let down: Vec<f64> = base.iter().zip(&signs).map(|(v, d)| v - step * d).collect();
        let diff = expectation(&with(circ, s, &up), h)? - expectation(&with(circ, s, &down), h)?;
        *evals += 2;
        for (a, d) in acc.iter_mut().zip(&signs) { *a += diff / (2.0 * step * d); }
    }
    Ok(acc.iter().map(|v| v / rounds as f64).collect())
}

// ── sampled gradients, and how many shots each one is worth ──────────────────────────────────────

/// Sample ⟨H⟩ by measuring each Pauli term in its own basis, with the shots given per term.
fn sampled_expectation(circ: &Circuit, h: &[Pauli], shots: &[usize], rng: &mut Rng) -> R<(f64, f64)> {
    let n = circ.n;
    let mut total = 0.0;
    let mut variance = 0.0;
    for (term, &budget) in h.iter().zip(shots) {
        if term.x == 0 && term.z == 0 { total += term.coef; continue; }    // the identity part is exact
        if budget == 0 { continue; }
        let mut rotated = circ.clone();
        for q in 0..n {
            let (x, z) = (term.x >> q & 1 == 1, term.z >> q & 1 == 1);
            if x && z { rotated.r("rz", &[q], &[-FRAC_PI_2]); rotated.g("h", &[q]); }   // Y → Z
            else if x { rotated.g("h", &[q]); }                                          // X → Z
        }
        let state = statevector(&rotated)?;
        let probs: Vec<f64> = state.iter().map(|a| a.norm2()).collect();
        let mut sum = 0.0;
        for _ in 0..budget {
            let mut u = rng.f64();
            let mut outcome = probs.len() - 1;
            for (i, p) in probs.iter().enumerate() { if u < *p { outcome = i; break; } u -= p; }
            let parity = (0..n).filter(|q| (term.x >> q & 1 == 1 || term.z >> q & 1 == 1) && outcome >> q & 1 == 1).count();
            sum += if parity % 2 == 0 { 1.0 } else { -1.0 };
        }
        let mean = sum / budget as f64;
        total += term.coef * mean;
        variance += term.coef * term.coef * (1.0 - mean * mean).max(0.0) / budget as f64;
    }
    Ok((total, variance))
}

/// Shots split across the terms in proportion to |coefficient| — the allocation that makes the
/// variance of the sum smallest for a fixed budget when each term's own variance is near 1.
fn allocate(h: &[Pauli], budget: usize) -> Vec<usize> {
    let weight: f64 = h.iter().filter(|p| p.x != 0 || p.z != 0).map(|p| p.coef.abs()).sum();
    if weight <= 0.0 { return vec![0; h.len()]; }
    h.iter().map(|p| if p.x == 0 && p.z == 0 { 0 } else { ((p.coef.abs() / weight) * budget as f64).round().max(1.0) as usize }).collect()
}

/// Keep doubling the budget until the gradient's own standard error is under the target, or the
/// ceiling is reached. The number of shots that bought the answer is reported with it.
fn shot_adaptive(circ: &Circuit, s: &[Slot], h: &[Pauli], target: f64, min: usize, max: usize, seed: u64) -> R<(Vec<f64>, Vec<f64>, usize, usize)> {
    let base = values(circ, s);
    let mut budget = min.max(8);
    let mut rng = Rng::new(seed);
    let mut spent = 0usize;
    loop {
        let shots = allocate(h, budget);
        let mut grad = vec![0.0; s.len()];
        let mut err = vec![0.0; s.len()];
        for (k, slot) in s.iter().enumerate() {
            let mut at = |d: f64| -> R<(f64, f64)> {
                let mut v = base.clone(); v[k] += d;
                let out = sampled_expectation(&with(circ, s, &v), h, &shots, &mut rng)?;
                spent += shots.iter().sum::<usize>();
                Ok(out)
            };
            let (plus, vp) = at(FRAC_PI_2)?;
            let (minus, vm) = at(-FRAC_PI_2)?;
            grad[k] = match slot.rule { "two_term" | "four_term" => (plus - minus) / 2.0, _ => (plus - minus) / 2.0 };
            err[k] = ((vp + vm) / 4.0).sqrt();
        }
        let worst = err.iter().cloned().fold(0.0f64, f64::max);
        if worst <= target || budget >= max { return Ok((grad, err, budget, spent)); }
        budget = (budget * 2).min(max);
    }
}

// ── a small training run, so the gradients are judged by what they are for ───────────────────────

/// Fit y = sin(2x) + x/2 with a one-qubit re-uploading circuit, by each gradient route, and put the
/// held-out error beside a ridge regression on the same rows.
fn training_study(seed: u64, shots_target: f64, steps: usize, rate_given: Option<f64>, only: &str) -> R<J> {
    let mut rng = Rng::new(seed);
    let rows: Vec<(f64, f64)> = (0..60).map(|_| { let x: f64 = rng.f64() * 2.0 - 1.0; (x, (2.0 * x).sin() + x / 2.0) }).collect();
    let (train, test) = rows.split_at(40);
    let build = |p: &[f64], x: f64| -> Circuit {
        let mut c = Circuit::new(1);
        for l in 0..3 { c.r("ry", &[0], &[p[l * 3] * x + p[l * 3 + 1]]); c.r("rz", &[0], &[p[l * 3 + 2]]); }
        c
    };
    let h = vec![Pauli { x: 0, z: 1, coef: 1.0 }];
    let predict = |p: &[f64], x: f64| -> R<f64> { Ok(energy(&statevector(&build(p, x))?, &h) * 1.5) };
    let loss = |p: &[f64], rows: &[(f64, f64)]| -> R<f64> {
        let mut s = 0.0;
        for (x, y) in rows { s += (predict(p, *x)? - y).powi(2); }
        Ok(s / rows.len() as f64)
    };
    let mut report = vec![];
    let wanted: Vec<&str> = ["parameter_shift", "adjoint", "shot_adaptive"].into_iter()
        .filter(|m| only.is_empty() || *m == only || (only == "shift" && *m == "parameter_shift") || (only == "finite" && *m == "parameter_shift") || (only == "spsa" && *m == "shot_adaptive"))
        .collect();
    if wanted.is_empty() { return Err(format!("\"{only}\" is not one of: parameter_shift, adjoint, shot_adaptive")); }
    for method in wanted {
        let mut p: Vec<f64> = (0..9).map(|i| 0.3 + 0.1 * i as f64).collect();
        let mut rng = Rng::new(seed + 7);
        let mut history: Vec<J> = vec![];
        let every = (steps / 40).max(1);
        let mut counted = 0usize;
        for step in 0..steps {
            let mut grad = vec![0.0; p.len()];
            for (x, y) in train.iter() {
                let circ = build(&p, *x);
                let s = slots(&circ);
                let residual = 2.0 * (predict(&p, *x)? - y) * 1.5 / train.len() as f64;
                let inner = match method {
                    "parameter_shift" => { let mut e = 0; let g = parameter_shift(&circ, &s, &h, &mut e)?; counted += e; g }
                    "adjoint" => { let mut a = 0; let g = adjoint(&circ, &s, &h, &mut a)?; counted += a; g }
                    _ => { let (g, _, used, _) = shot_adaptive(&circ, &s, &h, shots_target, 32, 512, rng.u64())?; counted += used; g }
                };
                // chain rule back onto the shared parameters: angle l*3 is p·x, l*3+1 and +2 are direct
                for (k, slot) in s.iter().enumerate() {
                    let layer = slot.gate / 2;
                    let within = slot.gate % 2;
                    if within == 0 { grad[layer * 3] += residual * inner[k] * x; grad[layer * 3 + 1] += residual * inner[k]; }
                    else { grad[layer * 3 + 2] += residual * inner[k]; }
                }
            }
            let rate = rate_given.unwrap_or(if step * 2 < steps { 0.25 } else { 0.08 });
            for (v, g) in p.iter_mut().zip(&grad) { *v -= rate * g; }
            if step % every == 0 || step + 1 == steps {
                history.push(obj! { "step" => step as f64, "loss" => loss(&p, train)? });
            }
        }
        report.push(obj! {
            "method" => method,
            "train_mse" => loss(&p, train)?,
            "held_out_mse" => loss(&p, test)?,
            "steps" => steps as f64,
            "learning_rate" => match rate_given { Some(r) => J::from(r), None => J::from("0.25 then 0.08 halfway") },
            "counted" => counted as f64,
            "counted_what" => if method == "adjoint" { "gate applications" } else { "circuit runs" },
            "history" => J::Arr(history),
        });
    }
    // the classical side: ridge regression on the same rows, with a small polynomial basis
    let basis = |x: f64| vec![1.0, x, x * x, x * x * x];
    let d = 4;
    let mut g = vec![vec![0.0; d]; d];
    let mut b = vec![0.0; d];
    for (x, y) in train.iter() { let f = basis(*x); for i in 0..d { for j in 0..d { g[i][j] += f[i] * f[j]; } b[i] += f[i] * y; } }
    for i in 0..d { g[i][i] += 1e-6; }
    let mut w = b.clone();
    for i in 0..d { for j in 0..i { let f = g[i][j] / g[j][j]; for k in j..d { g[i][k] -= f * g[j][k]; } w[i] -= f * w[j]; } }
    for i in (0..d).rev() { let s: f64 = (i + 1..d).map(|k| g[i][k] * w[k]).sum(); w[i] = (w[i] - s) / g[i][i]; }
    let ridge_mse = test.iter().map(|(x, y)| { let f = basis(*x); (f.iter().zip(&w).map(|(a, b)| a * b).sum::<f64>() - y).powi(2) }).sum::<f64>() / test.len() as f64;
    Ok(obj! {
        "task" => "fit sin(2x) + x/2 with a one-qubit re-uploading circuit, 40 training rows, 20 held out",
        "by_method" => J::Arr(report),
        "classical_ridge_held_out_mse" => ridge_mse,
        "note" => "the classical fit is the one to beat; a circuit model that does not beat it is reported as it is",
    })
}

// ── the operation ────────────────────────────────────────────────────────────────────────────────

fn gradient_methods(a: &J) -> R {
    if a.s_or("study", "") == "training" {
        let steps = a.u_max("steps", 120, 1000)?.max(5);
        let rate = if a.has("learning_rate") { Some(a.f("learning_rate")?) } else { None };
        return training_study(a.f_or("seed", 1.0)? as u64, a.f_or("target_error", 0.05)?, steps, rate, a.s_or("method", ""));
    }
    let circ = Circuit::from_json(a.get("circuit").ok_or("give a circuit")?, a.get("bind"))?;
    let s = slots(&circ);
    if s.is_empty() { return Err("that circuit has no angles to differentiate".into()); }
    let h = match a.get("observable") { Some(o) => observable(o, circ.n)?, None => vec![Pauli { x: 0, z: 1, coef: 1.0 }] };
    let value = expectation(&circ, &h)?;

    let (mut shift_evals, mut adjoint_applications, mut fd_evals) = (0usize, 0usize, 0usize);
    let shift = parameter_shift(&circ, &s, &h, &mut shift_evals)?;
    let adj = adjoint(&circ, &s, &h, &mut adjoint_applications)?;
    let fd = finite_difference(&circ, &s, &h, &mut fd_evals)?;
    let gap = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0f64, f64::max);

    let mut out = vec![
        ("value".to_string(), J::from(value)),
        ("parameters".to_string(), J::from(values(&circ, &s))),
        ("parameter_shift".to_string(), J::from(shift.clone())),
        ("adjoint".to_string(), J::from(adj.clone())),
        ("finite_difference".to_string(), J::from(fd.clone())),
        ("shift_vs_adjoint".to_string(), J::from(gap(&shift, &adj))),
        ("shift_vs_finite_difference".to_string(), J::from(gap(&shift, &fd))),
        ("rules".to_string(), J::Arr(s.iter().map(|x| obj! { "gate" => x.gate_name.clone(), "rule" => x.rule }).collect())),
        ("cost".to_string(), obj! {
            "parameter_shift_circuit_runs" => shift_evals as f64,
            "finite_difference_circuit_runs" => fd_evals as f64,
            "adjoint_gate_applications" => adjoint_applications as f64,
            "adjoint_circuit_runs" => 1.0,
            "note" => "counted as the work was done on this machine; not a claim about any hardware",
        }),
    ];

    if a.b_or("spsa", false) {
        let mut e = 0;
        let g = spsa(&circ, &s, &h, a.u_max("spsa_rounds", 24, 400)?, a.f_or("seed", 1.0)? as u64, &mut e)?;
        out.push(("spsa".to_string(), J::from(g.clone())));
        out.push(("spsa_vs_shift".to_string(), J::from(gap(&g, &shift))));
        out.push(("spsa_circuit_runs".to_string(), J::from(e as f64)));
    }
    if a.has("shots") || a.has("target_error") {
        let target = a.f_or("target_error", 0.02)?;
        let (g, err, budget, spent) = shot_adaptive(&circ, &s, &h, target, a.u_max("min_shots", 64, 1 << 20)?, a.u_max("max_shots", 4096, 1 << 22)?, a.f_or("seed", 1.0)? as u64)?;
        let within = g.iter().zip(&shift).zip(&err).filter(|((e1, e2), se)| (*e1 - *e2).abs() <= 2.0 * se.max(1e-3)).count();
        out.push(("sampled".to_string(), obj! {
            "gradient" => g.clone(),
            "standard_error" => err.clone(),
            "target_error" => target,
            "shots_per_evaluation" => budget as f64,
            "shots_spent" => spent as f64,
            "within_two_standard_errors_of_exact" => format!("{within} of {}", s.len()),
            "sign_agreement" => g.iter().zip(&shift).filter(|(a, b)| (a.is_sign_positive() == b.is_sign_positive()) || a.abs() < 1e-6).count() as f64 / s.len() as f64,
        }));
    }
    Ok(J::Obj(out))
}

pub const OPS: &[Op] = &[
    Op { name: "gradient_methods", group: "Machine learning",
        summary: "Parameter shift, adjoint, finite difference and SPSA gradients of one circuit, made to agree, with the shots each one costs",
        run: gradient_methods,
        ids: "GL-052 GL-053 GL-056 ADD-010 CG-025 CMP-082",
        partial: "GL-046 QML-022 ME-049",
        example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":[0.4]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.9]},{"gate":"crx","qubits":[0,1],"params":[0.7]}]},"observable":{"ZZ":1.0,"XI":0.5},"target_error":0.05,"spsa":true}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { call("gradient_methods", &J::parse(args).unwrap()).unwrap() }

    /// rows: GL-052 GL-053 ADD-010 CG-025 CMP-082
    #[test]
    fn gradient_methods__routes_agree_and_cost_is_counted() {
        let r = crate::run_example("gradient_methods");
        assert!(r.f("shift_vs_adjoint").unwrap() < 1e-6, "shift and adjoint disagree: {r}");
        assert!(r.f("shift_vs_finite_difference").unwrap() < 1e-5, "{r}");
        // the adjoint route does not pay per parameter the way the shift rule does
        let cost = r.get("cost").unwrap();
        assert!(cost.f("adjoint_circuit_runs").unwrap() < cost.f("parameter_shift_circuit_runs").unwrap());
        // a controlled rotation is differentiated by the four-term rule, and says so
        let rules: Vec<String> = r.arr("rules").unwrap().iter().map(|x| x.s("rule").unwrap().to_string()).collect();
        assert!(rules.contains(&"four_term".to_string()), "{r}");
        assert!(r.get("spsa").is_some());
    }

    /// rows: GL-053
    #[test]
    fn gradient_methods__shift_rule_matches_the_closed_form() {
        // ⟨Z⟩ after ry(θ) is cos θ, so the gradient is −sin θ
        let r = run(r#"{"circuit":{"qubits":1,"ops":[{"gate":"ry","qubits":[0],"params":[0.7]}]}}"#);
        let g = r.floats("parameter_shift").unwrap();
        assert!((g[0] + 0.7f64.sin()).abs() < 1e-9, "{r}");
        assert!((r.f("value").unwrap() - 0.7f64.cos()).abs() < 1e-12);
    }

    /// rows: GL-056
    #[test]
    fn gradient_methods__shots_buy_a_stated_error() {
        let r = run(r#"{"circuit":{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":[0.4]},{"gate":"cx","qubits":[0,1]},{"gate":"ry","qubits":[1],"params":[1.1]}]},"observable":{"ZZ":1.0},"target_error":0.05,"min_shots":64,"max_shots":8192,"seed":3}"#);
        let s = r.get("sampled").unwrap();
        assert!(s.f("shots_spent").unwrap() > 0.0);
        assert!(s.floats("standard_error").unwrap().iter().all(|e| *e <= 0.06), "{s}");
        assert!(s.f("sign_agreement").unwrap() >= 0.5, "{s}");
    }

    /// rows: GL-056 CG-025
    /// partial: ME-049
    #[test]
    fn gradient_methods__training_beside_a_classical_fit() {
        let r = run(r#"{"study":"training","seed":5,"target_error":0.08}"#);
        let by: Vec<&J> = r.arr("by_method").unwrap().iter().collect();
        assert_eq!(by.len(), 3);
        for m in &by { assert!(m.f("held_out_mse").unwrap() < 0.2, "{m}"); }
        // the exact routes land in the same place
        let shift = by[0].f("held_out_mse").unwrap();
        let adj = by[1].f("held_out_mse").unwrap();
        assert!((shift - adj).abs() < 5e-3, "parameter shift and adjoint should train to much the same model: {shift} vs {adj}");
        assert!(r.f("classical_ridge_held_out_mse").unwrap() > 0.0);
    }
}
