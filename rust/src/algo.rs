//! Variational methods, gradients, quantum machine learning and textbook algorithms,
//! each run as real circuits on the exact simulator and checked against a classical answer.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, dot, eigh, normalize, Mat, Rng, C, ONE, ZERO};
use crate::sim::{self, energy, h_apply, observable, statevector, Noise, Pauli};
use crate::{obj, Op};
use std::f64::consts::{FRAC_PI_2, PI, TAU};

// ── optimisers ──────────────────────────────────────────────────────────────
pub struct Trace { pub x: Vec<f64>, pub value: f64, pub history: Vec<f64>, pub evaluations: usize }

/// Minimise f. `grad` supplies exact gradients when available, else central differences are used.
pub fn minimize(f: &dyn Fn(&[f64]) -> f64, grad: Option<&dyn Fn(&[f64]) -> Vec<f64>>, x0: &[f64], method: &str, iters: usize, rate: f64, seed: u64) -> R<Trace> {
    let evals = std::cell::Cell::new(0usize);
    let eval = |x: &[f64]| { evals.set(evals.get() + 1); f(x) };
    let slope = |x: &[f64]| -> Vec<f64> {
        if let Some(g) = grad { return g(x); }
        (0..x.len()).map(|k| { let mut p = x.to_vec(); let mut m = x.to_vec(); p[k] += 1e-5; m[k] -= 1e-5; (eval(&p) - eval(&m)) / 2e-5 }).collect()
    };
    let mut x = x0.to_vec();
    let mut best = (eval(&x), x.clone());
    let mut history = vec![best.0];
    let n = x.len();
    let mut rng = Rng::new(seed);
    match method {
        "gradient" | "adam" => {
            let (mut m, mut v) = (vec![0.0; n], vec![0.0; n]);
            for t in 1..=iters {
                let g = slope(&x);
                for k in 0..n {
                    if method == "adam" {
                        m[k] = 0.9 * m[k] + 0.1 * g[k];
                        v[k] = 0.999 * v[k] + 0.001 * g[k] * g[k];
                        x[k] -= rate * (m[k] / (1.0 - 0.9f64.powi(t as i32))) / ((v[k] / (1.0 - 0.999f64.powi(t as i32))).sqrt() + 1e-8);
                    } else { x[k] -= rate * g[k]; }
                }
                let e = eval(&x);
                if e < best.0 { best = (e, x.clone()); }
                history.push(e);
            }
        }
        "spsa" => {
            for t in 0..iters {
                let a = rate / (t as f64 + 1.0 + iters as f64 * 0.1).powf(0.602);
                let cc = 0.2 / (t as f64 + 1.0).powf(0.101);
                let d: Vec<f64> = (0..n).map(|_| if rng.chance(0.5) { 1.0 } else { -1.0 }).collect();
                let step = |s: f64| x.iter().zip(&d).map(|(v, d)| v + s * cc * d).collect::<Vec<f64>>();
                let diff = (eval(&step(1.0)) - eval(&step(-1.0))) / (2.0 * cc);
                for k in 0..n { x[k] -= a * diff * d[k] * 4.0; }
                let e = eval(&x);
                if e < best.0 { best = (e, x.clone()); }
                history.push(e);
            }
        }
        "nelder_mead" => {
            let mut s: Vec<(f64, Vec<f64>)> = vec![best.clone()];
            for k in 0..n { let mut p = x.clone(); p[k] += 0.5; s.push((eval(&p), p)); }
            for _ in 0..iters {
                s.sort_by(|a, b| a.0.total_cmp(&b.0));
                history.push(s[0].0);
                if s[n].0 - s[0].0 < 1e-12 { break; }
                let cen: Vec<f64> = (0..n).map(|k| s[..n].iter().map(|p| p.1[k]).sum::<f64>() / n as f64).collect();
                let along = |t: f64, worst: &[f64]| cen.iter().zip(worst).map(|(c, w)| c + t * (c - w)).collect::<Vec<f64>>();
                let r = along(1.0, &s[n].1);
                let er = eval(&r);
                if er < s[0].0 { let e = along(2.0, &s[n].1); let ee = eval(&e); s[n] = if ee < er { (ee, e) } else { (er, r) }; }
                else if er < s[n - 1].0 { s[n] = (er, r); }
                else {
                    let cp = along(-0.5, &s[n].1);
                    let ec = eval(&cp);
                    if ec < s[n].0 { s[n] = (ec, cp); }
                    else { let lo = s[0].1.clone(); for p in s.iter_mut().skip(1) { p.1 = p.1.iter().zip(&lo).map(|(a, b)| b + 0.5 * (a - b)).collect(); p.0 = eval(&p.1); } }
                }
            }
            s.sort_by(|a, b| a.0.total_cmp(&b.0));
            best = s[0].clone();
        }
        other => return Err(format!("optimiser '{other}' is not one of gradient, adam, spsa, nelder_mead")),
    }
    Ok(Trace { value: best.0, x: best.1, history, evaluations: evals.get() })
}

// ── ansätze ─────────────────────────────────────────────────────────────────
pub const ANSATZE: [(&str, &str); 4] = [("hardware_efficient", "RY and RZ on every qubit, CX chain, repeated"), ("real_amplitudes", "RY on every qubit, CX chain, repeated"), ("brickwork", "RY rotations with alternating nearest-neighbour CZ"), ("excitation", "particle-conserving XX+YY style rotations on neighbours")];

pub fn param_len(kind: &str, n: usize, layers: usize) -> R<usize> {
    Ok(match kind { "hardware_efficient" => 2 * n * (layers + 1), "real_amplitudes" | "brickwork" => n * (layers + 1), "excitation" => n.saturating_sub(1) * layers.max(1), _ => return Err(format!("unknown ansatz '{kind}'")) })
}

pub fn ansatz(kind: &str, n: usize, layers: usize, p: &[f64]) -> R<Circuit> {
    if p.len() != param_len(kind, n, layers)? { return Err("wrong number of parameters for this ansatz".into()); }
    let mut circ = Circuit::new(n);
    let mut k = 0;
    let mut next = || { k += 1; p[k - 1] };
    if kind == "excitation" {
        // start half filled; each block mixes |01⟩ and |10⟩ only
        for q in (0..n).step_by(2) { circ.g("x", &[q]); }
        for _ in 0..layers.max(1) { for q in 0..n.saturating_sub(1) { let t = next(); circ.r("rxx", &[q, q + 1], &[t]); circ.r("ryy", &[q, q + 1], &[t]); } }
        return Ok(circ);
    }
    for l in 0..=layers {
        for q in 0..n { circ.r("ry", &[q], &[next()]); if kind == "hardware_efficient" { circ.r("rz", &[q], &[next()]); } }
        if l < layers {
            if kind == "brickwork" { for q in (l % 2..n.saturating_sub(1)).step_by(2) { circ.g("cz", &[q, q + 1]); } }
            else { for q in 0..n.saturating_sub(1) { circ.g("cx", &[q, q + 1]); } }
        }
    }
    Ok(circ)
}

fn state_of(circ: &Circuit) -> Vec<C> { statevector(circ).unwrap_or_default() }

// ── gradients ───────────────────────────────────────────────────────────────
/// Gates with one rotation angle per parameter; two-frequency gates need the four-term rule.
fn four_term(name: &str) -> bool { matches!(name, "crx" | "cry" | "crz" | "cu") }

/// dE/dφ for every angle of every gate, by the exact shift rules.
pub fn shift_gradient(circ: &Circuit, h: &[Pauli]) -> R<(Vec<(usize, usize, f64)>, usize)> {
    let mut out = vec![];
    let mut runs = 0;
    for (i, g) in circ.ops.iter().enumerate() {
        for k in 0..g.params.len() {
            if g.name == "delay" { continue; }
            let mut at = |shift: f64| -> R<f64> { let mut t = circ.clone(); t.ops[i].params[k] += shift; runs += 1; Ok(energy(&statevector(&t)?, h)) };
            let two = (at(FRAC_PI_2)? - at(-FRAC_PI_2)?) / 2.0;
            let d = if four_term(&g.name) && !(g.name == "cu" && k > 0) {
                let r2 = 2f64.sqrt();
                let (a, b) = ((r2 + 1.0) / (4.0 * r2), (r2 - 1.0) / (4.0 * r2));
                a * 2.0 * two - b * (at(3.0 * FRAC_PI_2)? - at(-3.0 * FRAC_PI_2)?)
            } else { two };
            out.push((i, k, d));
        }
    }
    Ok((out, runs))
}

/// Reverse-mode gradient: one forward and one backward pass for all angles.
pub fn adjoint_gradient(circ: &Circuit, h: &[Pauli]) -> R<Vec<(usize, usize, f64)>> {
    let mut ket = statevector(circ)?;
    let mut lam = h_apply(h, &ket);
    let mut out = vec![];
    for (i, g) in circ.ops.iter().enumerate().rev() {
        if g.name == "barrier" || g.name == "delay" { continue; }
        let (ctl, tg, m) = resolve(g)?;
        let dag = m.dag();
        sim::apply(&mut ket, &ctl, &tg, &dag);
        for k in (0..g.params.len()).rev() {
            let shifted = |d: f64| -> R<Mat> { let mut x = g.clone(); x.params[k] += d; Ok(resolve(&x)?.2) };
            let dm = shifted(1e-6)?.sub(&shifted(-1e-6)?).scale(c(5e5, 0.0));
            let mut t = ket.clone();
            sim::apply(&mut t, &[], &tg, &dm);
            for (b, a) in t.iter_mut().enumerate() { if ctl.iter().any(|&q| b >> q & 1 == 0) { *a = ZERO; } }
            out.push((i, k, 2.0 * dot(&lam, &t).re));
        }
        sim::apply(&mut lam, &ctl, &tg, &dag);
    }
    out.reverse();
    Ok(out)
}

fn variables(j: &J) -> R<Vec<(String, f64)>> {
    let env = crate::circuit::bindings(j.get("bind"))?;
    let mut v: Vec<(String, f64)> = env.into_iter().collect();
    v.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(v)
}
fn bind_json(vars: &[(String, f64)]) -> J {
    let mut scalars = vec![];
    let mut vecs: std::collections::BTreeMap<String, Vec<(usize, f64)>> = Default::default();
    for (k, v) in vars {
        match k.split_once('[') { Some((name, rest)) => vecs.entry(name.into()).or_default().push((rest.trim_end_matches(']').parse().unwrap_or(0), *v)), None => scalars.push((k.clone(), J::from(*v))) }
    }
    for (k, mut items) in vecs { items.sort_by_key(|x| x.0); scalars.push((k, J::from(items.into_iter().map(|x| x.1).collect::<Vec<f64>>()))); }
    J::Obj(scalars)
}

/// Gradient with respect to named circuit parameters, several ways, with the cost of each.
fn differentiate(a: &J) -> R {
    let template = a.get("circuit").ok_or("'circuit' is required")?;
    let vars = variables(a)?;
    if vars.is_empty() || vars.len() > 200 { return Err("'bind' must give 1 to 200 parameter values".into()); }
    let circ = Circuit::from_json(template, Some(&bind_json(&vars)))?;
    let h = observable(a.get("observable").ok_or("'observable' is required")?, circ.n)?;
    // dφ/dθ for every gate angle, from the expressions themselves.
    let step = 1e-6;
    let mut jac = vec![];
    for k in 0..vars.len() {
        let at = |d: f64| { let mut v = vars.clone(); v[k].1 += d; Circuit::from_json(template, Some(&bind_json(&v))) };
        jac.push((at(step)?, at(-step)?));
    }
    let chain = |g: &[(usize, usize, f64)]| -> Vec<f64> { jac.iter().map(|(p, m)| g.iter().map(|&(i, q, d)| d * (p.ops[i].params[q] - m.ops[i].params[q]) / (2.0 * step)).sum()).collect() };
    let (ps, runs) = shift_gradient(&circ, &h)?;
    let parameter_shift = chain(&ps);
    let adjoint = chain(&adjoint_gradient(&circ, &h)?);
    let value = |v: &[(String, f64)]| -> R<f64> { Ok(energy(&statevector(&Circuit::from_json(template, Some(&bind_json(v)))?)?, &h)) };
    let finite: Vec<f64> = (0..vars.len()).map(|k| { let mut p = vars.clone(); let mut m = vars.clone(); p[k].1 += 1e-5; m[k].1 -= 1e-5; Ok((value(&p)? - value(&m)?) / 2e-5) }).collect::<R<_>>()?;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let samples = a.u_max("spsa_samples", 200, 5000)?.max(1);
    let mut spsa = vec![0.0; vars.len()];
    for _ in 0..samples {
        let d: Vec<f64> = vars.iter().map(|_| if rng.chance(0.5) { 1.0 } else { -1.0 }).collect();
        let shifted = |s: f64| vars.iter().zip(&d).map(|(v, d)| (v.0.clone(), v.1 + s * 0.01 * d)).collect::<Vec<_>>();
        let diff = (value(&shifted(1.0))? - value(&shifted(-1.0))?) / 0.02;
        for k in 0..vars.len() { spsa[k] += diff * d[k] / samples as f64; }
    }
    let spread = parameter_shift.iter().zip(&adjoint).chain(parameter_shift.iter().zip(&finite)).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max);
    let shots = a.u_max("shots", 0, 10_000_000)?;
    let method = if shots > 0 { "parameter_shift" } else { "adjoint" };
    let mut fields = vec![
        ("parameters".to_string(), J::from(vars.iter().map(|v| v.0.clone()).collect::<Vec<_>>())),
        ("value".into(), J::from(value(&vars)?)),
        ("parameter_shift".into(), J::from(parameter_shift.clone())), ("adjoint".into(), J::from(adjoint.clone())), ("finite_difference".into(), J::from(finite)), ("spsa_estimate".into(), J::from(spsa)),
        ("max_disagreement".into(), J::from(spread)),
        ("cost".into(), obj! {"parameter_shift_circuits" => runs, "adjoint_passes" => 2usize, "finite_difference_circuits" => 2 * vars.len(), "spsa_circuits" => 2 * samples}),
        ("recommended".into(), obj! {"method" => method, "reason" => if shots > 0 { "sampling hardware only allows shift rules" } else { "exact state is available, so reverse mode is cheapest" }}),
    ];
    if a.b_or("hessian", false) {
        if vars.len() > 20 { return Err("the Hessian is limited to 20 parameters".into()); }
        let v0 = value(&vars)?;
        let s = 1e-4;
        let mut hess = vec![];
        for i in 0..vars.len() {
            let mut row = vec![];
            for j in 0..vars.len() {
                let at = |a: f64, b: f64| { let mut v = vars.clone(); v[i].1 += a; v[j].1 += b; value(&v) };
                row.push(if i == j { (at(s, 0.0)? - 2.0 * v0 + at(-s, 0.0)?) / (s * s) } else { (at(s, s)? - at(s, -s)? - at(-s, s)? + at(-s, -s)?) / (4.0 * s * s) });
            }
            hess.push(J::from(row));
        }
        fields.push(("hessian".into(), J::Arr(hess)));
    }
    Ok(J::Obj(fields))
}

// ── variational eigensolvers ────────────────────────────────────────────────
/// Fubini–Study metric of an ansatz at p, from state derivatives.
fn metric(build: &dyn Fn(&[f64]) -> Vec<C>, p: &[f64]) -> Mat {
    let psi = build(p);
    let d: Vec<Vec<C>> = (0..p.len()).map(|k| { let mut a = p.to_vec(); let mut b = p.to_vec(); a[k] += 1e-5; b[k] -= 1e-5; build(&a).iter().zip(build(&b)).map(|(&x, y)| (x - y).scale(5e4)).collect() }).collect();
    let mut g = Mat::zeros(p.len(), p.len());
    for i in 0..p.len() { for j in 0..p.len() { g.set(i, j, c((dot(&d[i], &d[j]) - dot(&d[i], &psi) * dot(&psi, &d[j])).re, 0.0)); } }
    g
}

fn vqe(a: &J) -> R {
    let n = a.u_max("qubits", 2, 12)?.max(1);
    let layers = a.u_max("layers", 1, 8)?;
    let kind = a.s_or("ansatz", "hardware_efficient");
    let h = observable(a.get("hamiltonian").ok_or("'hamiltonian' is required")?, n)?;
    let count = param_len(kind, n, layers)?;
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let mut rng = Rng::new(seed);
    let resume = a.get("resume");
    let start: Vec<f64> = if let Some(r) = resume {
        r.floats("parameters")?
    } else if a.has("initial") {
        a.floats("initial")?
    } else {
        (0..count).map(|_| rng.range(-0.4, 0.4)).collect()
    };
    if start.len() != count { return Err(format!("'initial' needs {count} values")); }
    let prior_history: Vec<f64> = resume.and_then(|r| r.floats("history").ok()).unwrap_or_default();
    let prior_evals: usize = resume.and_then(|r| r.get("evaluations").and_then(J::as_f64)).map(|x| x as usize).unwrap_or(0);
    let build = |p: &[f64]| ansatz(kind, n, layers, p).map(|c| state_of(&c)).unwrap_or_default();
    let f = |p: &[f64]| energy(&build(p), &h);
    let method = a.s_or("optimizer", "adam");
    let iters = a.u_max("iterations", 150, 2000)?;
    let rate = a.f_or("learning_rate", 0.1)?;
    // shared angle in two gates (excitation ansatz) needs the sum of both shift terms
    let exact_grad = |p: &[f64]| -> Vec<f64> {
        let circ = ansatz(kind, n, layers, p).unwrap_or_else(|_| Circuit::new(n));
        let g: Vec<f64> = adjoint_gradient(&circ, &h).unwrap_or_default().into_iter().map(|x| x.2).collect();
        if kind == "excitation" { g.chunks(2).map(|c| c.iter().sum()).collect() } else { g }
    };
    let mut trace = if method == "natural_gradient" {
        if count > 40 { return Err("natural gradient is limited to 40 parameters here".into()); }
        let mut x = start.clone();
        let mut history = vec![f(&x)];
        for _ in 0..iters {
            let mut g = metric(&build, &x);
            for i in 0..count { let v = g.at(i, i) + c(1e-3, 0.0); g.set(i, i, v); }
            let grad: Vec<C> = exact_grad(&x).iter().map(|&v| c(v, 0.0)).collect();
            let dir = crate::num::solve(&g, &grad).ok_or("the metric is singular")?;
            for i in 0..count { x[i] -= rate * 0.25 * dir[i].re; }
            history.push(f(&x));
        }
        Trace { value: f(&x), x, evaluations: history.len(), history }
    } else {
        minimize(&f, Some(&exact_grad), &start, method, iters, rate, seed)?
    };
    if !prior_history.is_empty() {
        let mut merged = prior_history;
        merged.extend(trace.history.iter().skip(1).copied());
        trace.history = merged;
        trace.evaluations += prior_evals.saturating_sub(1);
    }
    let exact = (n <= 8).then(|| eigh(&sim::h_matrix(&h, n)).0[0]);
    let checkpoint = obj! {
        "parameters" => trace.x.clone(),
        "history" => trace.history.clone(),
        "evaluations" => trace.evaluations,
        "optimizer" => method,
        "seed" => seed as usize,
        "ansatz" => kind,
        "layers" => layers,
    };
    Ok(obj! {"energy" => trace.value, "exact_ground_energy" => exact, "error" => exact.map(|e| trace.value - e), "ansatz" => kind, "optimizer" => method, "parameters" => trace.x, "history" => trace.history, "evaluations" => trace.evaluations,
        "checkpoint" => checkpoint, "resumed" => resume.is_some(),
        "note" => "simulated exactly; the exact value comes from diagonalising the Hamiltonian"})
}

fn ansatz_registry(a: &J) -> R {
    let n = a.u_max("qubits", 3, 26)?.max(1);
    let layers = a.u_max("layers", 1, 50)?;
    let list: Vec<J> = ANSATZE.iter().map(|(name, about)| obj! {"name" => *name, "about" => *about, "parameters" => param_len(name, n, layers).unwrap_or(0)}).collect();
    let mut fields = vec![("ansatze".to_string(), J::Arr(list))];
    if a.has("build") {
        let kind = a.s("build")?;
        let p = if a.has("values") { a.floats("values")? } else { vec![0.1; param_len(kind, n, layers)?] };
        let circ = ansatz(kind, n, layers, &p)?;
        fields.push(("circuit".into(), circ.to_json()));
        fields.push(("depth".into(), J::from(circ.depth())));
    }
    Ok(J::Obj(fields))
}

/// QAOA for any diagonal Hamiltonian given as Z-strings, with independent angles per layer and qubit.
fn qaoa_hamiltonian(a: &J) -> R {
    let n = a.u_max("qubits", 2, 16)?.max(1);
    let h = observable(a.get("hamiltonian").ok_or("'hamiltonian' is required")?, n)?;
    if h.iter().any(|p| p.x != 0) { return Err("the cost Hamiltonian may contain only I and Z".into()); }
    let layers = a.u_max("layers", 1, 6)?.max(1);
    let multi = a.b_or("per_term_angles", false);
    let per_layer = if multi { h.len() + n } else { 2 };
    let cost: Vec<f64> = (0..1usize << n).map(|i| h.iter().map(|p| if (i as u64 & p.z).count_ones() % 2 == 0 { p.coef } else { -p.coef }).sum()).collect();
    let build = |p: &[f64]| -> Vec<C> {
        let mut s = vec![c(1.0 / ((1usize << n) as f64).sqrt(), 0.0); 1 << n];
        for layer in p.chunks(per_layer) {
            for (i, amp) in s.iter_mut().enumerate() {
                let phase: f64 = if multi { h.iter().zip(layer).map(|(t, g)| g * if (i as u64 & t.z).count_ones() % 2 == 0 { t.coef } else { -t.coef }).sum() } else { layer[0] * cost[i] };
                *amp = *amp * C::expi(-phase);
            }
            for q in 0..n {
                let beta = if multi { layer[h.len() + q] } else { layer[1] };
                let m = Mat::new(2, 2, vec![c(beta.cos(), 0.0), c(0.0, -beta.sin()), c(0.0, -beta.sin()), c(beta.cos(), 0.0)]);
                sim::apply(&mut s, &[], &[q], &m);
            }
        }
        s
    };
    let f = |p: &[f64]| build(p).iter().zip(&cost).map(|(a, c)| a.norm2() * c).sum::<f64>();
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let mut best = (f64::INFINITY, vec![]);
    for _ in 0..a.u_max("restarts", 3, 10)?.max(1) {
        let start: Vec<f64> = (0..layers * per_layer).map(|_| rng.range(0.0, 0.6)).collect();
        let t = minimize(&f, None, &start, "adam", a.u_max("iterations", 60, 500)?, 0.08, 1)?;
        if t.value < best.0 { best = (t.value, t.x); }
    }
    let probs: Vec<f64> = build(&best.1).iter().map(|x| x.norm2()).collect();
    let min = cost.iter().cloned().fold(f64::INFINITY, f64::min);
    let max = cost.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let top = (0..probs.len()).max_by(|&a, &b| probs[a].total_cmp(&probs[b])).unwrap_or(0);
    let optimal: f64 = probs.iter().zip(&cost).filter(|(_, &c)| (c - min).abs() < 1e-9).map(|(p, _)| p).sum();
    Ok(obj! {"expected_cost" => best.0, "exact_minimum" => min, "approximation_ratio" => if max > min { (max - best.0) / (max - min) } else { 1.0 }, "probability_of_optimum" => optimal, "uniform_guess_probability" => cost.iter().filter(|&&c| (c - min).abs() < 1e-9).count() as f64 / cost.len() as f64,
        "most_likely" => sim::bits_str(top, n), "angles" => best.1, "angles_per_layer" => per_layer})
}

/// Gradient variance over random parameters as width grows.
fn barren_plateau(a: &J) -> R {
    let widths = if a.has("qubits") { a.uints("qubits")? } else { vec![2, 4, 6] };
    if widths.len() > 8 || widths.iter().any(|&n| !(1..=12).contains(&n)) { return Err("give up to 8 widths between 1 and 12".into()); }
    let layers = a.u_max("layers", 4, 20)?;
    let samples = a.u_max("samples", 50, 500)?.max(2);
    let global = a.b_or("global_cost", true);
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let mut rows = vec![];
    for &n in &widths {
        let obs = if global { vec![Pauli { x: 0, z: (1u64 << n) - 1, coef: 1.0 }] } else { vec![Pauli { x: 0, z: 1, coef: 1.0 }] };
        let count = param_len("hardware_efficient", n, layers)?;
        let grads: Vec<f64> = (0..samples).map(|_| {
            let mut p: Vec<f64> = (0..count).map(|_| rng.range(0.0, TAU)).collect();
            let base = p[0];
            let mut at = |s: f64| -> R<f64> { p[0] = base + s; Ok(energy(&statevector(&ansatz("hardware_efficient", n, layers, &p)?)?, &obs)) };
            Ok((at(FRAC_PI_2)? - at(-FRAC_PI_2)?) / 2.0)
        }).collect::<R<_>>()?;
        let mean = grads.iter().sum::<f64>() / samples as f64;
        rows.push(obj! {"qubits" => n, "mean" => mean, "variance" => grads.iter().map(|g| (g - mean).powi(2)).sum::<f64>() / (samples - 1) as f64});
    }
    let v: Vec<f64> = rows.iter().filter_map(|r| r.f("variance").ok()).collect();
    let vanishing = v.len() > 1 && v[v.len() - 1] < 0.5 * v[0];
    Ok(obj! {"observable" => if global { "Z on every qubit" } else { "Z on one qubit" }, "results" => J::Arr(rows), "variance_is_vanishing" => vanishing, "advice" => if vanishing { "gradients shrink with width: prefer local costs, shallow layers or structured initialisation" } else { "no strong decay over these widths" }})
}

// ── quantum machine learning ────────────────────────────────────────────────
struct Data { x: Vec<Vec<f64>>, y: Vec<f64>, train: Vec<usize>, test: Vec<usize> }

fn dataset(a: &J) -> R<Data> {
    let x = a.rows("x")?;
    let y = a.floats("y")?;
    if x.len() != y.len() || x.len() < 4 || x.len() > 200 { return Err("give 4 to 200 rows with one label each".into()); }
    let d = x[0].len();
    if d == 0 || d > 8 || x.iter().any(|r| r.len() != d || r.iter().any(|v| !v.is_finite())) { return Err("every row needs the same 1 to 8 finite features".into()); }
    let frac = a.f_or("test_fraction", 0.25)?;
    if !(0.0..0.9).contains(&frac) { return Err("test_fraction is between 0 and 0.9".into()); }
    let mut idx: Vec<usize> = (0..x.len()).collect();
    let mut rng = Rng::new(a.u_max("split_seed", 7, u32::MAX as usize)? as u64);
    for i in (1..idx.len()).rev() { let j = rng.below(i + 1); idx.swap(i, j); }
    let n_test = (x.len() as f64 * frac).round() as usize;
    let test = idx[..n_test].to_vec();
    let train = idx[n_test..].to_vec();
    // scaling is fitted on the training rows only, so the test rows do not leak into it
    let mut scaled = x.clone();
    for k in 0..d {
        let lo = train.iter().map(|&i| x[i][k]).fold(f64::INFINITY, f64::min);
        let hi = train.iter().map(|&i| x[i][k]).fold(f64::NEG_INFINITY, f64::max);
        for r in &mut scaled { r[k] = if hi > lo { (r[k] - lo) / (hi - lo) * PI } else { 0.0 }; }
    }
    Ok(Data { x: scaled, y, train, test })
}

pub fn feature_map(kind: &str, x: &[f64], reps: usize, circ: &mut Circuit) -> R<()> {
    let n = circ.n;
    for _ in 0..reps.max(1) {
        match kind {
            "angle" => { for (i, v) in x.iter().enumerate() { circ.r("ry", &[i % n], &[*v]); } for q in 0..n.saturating_sub(1) { circ.g("cz", &[q, q + 1]); } }
            "basis" => { for (i, v) in x.iter().enumerate() { if *v > FRAC_PI_2 { circ.g("x", &[i % n]); } } }
            "iqp" | "zz" => {
                for q in 0..n { circ.g("h", &[q]); circ.r("rz", &[q], &[2.0 * x[q % x.len()]]); }
                for q in 0..n.saturating_sub(1) { let (a, b) = (x[q % x.len()], x[(q + 1) % x.len()]); circ.r("rzz", &[q, q + 1], &[2.0 * (PI - a) * (PI - b) / PI]); }
            }
            other => return Err(format!("feature map '{other}' is not one of angle, basis, iqp, zz")),
        }
    }
    Ok(())
}

/// L2-regularised logistic regression, the classical baseline.
fn logistic(x: &[Vec<f64>], y: &[f64], train: &[usize]) -> Vec<f64> {
    let d = x[0].len();
    let mut w = vec![0.0; d + 1];
    for _ in 0..2000 {
        let mut g = vec![0.0; d + 1];
        for &i in train {
            let z = w[d] + (0..d).map(|k| w[k] * x[i][k]).sum::<f64>();
            let e = 1.0 / (1.0 + (-z).exp()) - y[i];
            for k in 0..d { g[k] += e * x[i][k]; }
            g[d] += e;
        }
        for k in 0..=d { w[k] -= 0.3 * (g[k] / train.len() as f64 + if k < d { 0.001 * w[k] } else { 0.0 }); }
    }
    x.iter().map(|r| w[d] + (0..d).map(|k| w[k] * r[k]).sum::<f64>()).collect()
}

fn accuracy(pred: &[f64], y: &[f64], idx: &[usize]) -> Option<f64> {
    (!idx.is_empty()).then(|| idx.iter().filter(|&&i| (pred[i] > 0.0) == (y[i] > 0.5)).count() as f64 / idx.len() as f64)
}

/// Variational classifier or regressor with optional data re-uploading.
fn vqc(a: &J) -> R {
    let data = dataset(a)?;
    let n = a.u_max("qubits", data.x[0].len(), 8)?.max(1); // one qubit per feature
    let layers = a.u_max("layers", 2, 6)?.max(1);
    let map = a.s_or("feature_map", "angle");
    let reupload = a.b_or("reupload", true);
    let regression = a.s_or("task", "classification") == "regression";
    if !regression && data.y.iter().any(|&v| v != 0.0 && v != 1.0) { return Err("classification labels are 0 or 1".into()); }
    let (ylo, yhi) = data.train.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), &i| (l.min(data.y[i]), h.max(data.y[i])));
    let target = |i: usize| if regression { if yhi > ylo { 2.0 * (data.y[i] - ylo) / (yhi - ylo) - 1.0 } else { 0.0 } } else { 2.0 * data.y[i] - 1.0 };
    let count = n * layers * 2 + 1;
    // re-uploading adds the data angle once per layer, so divide it to keep one period over the range
    let share = if reupload && map == "angle" { 1.0 / layers as f64 } else { 1.0 };
    let out = |p: &[f64], i: usize| -> f64 {
        let mut circ = Circuit::new(n);
        let x: Vec<f64> = data.x[i].iter().map(|v| v * share).collect();
        for l in 0..layers {
            if l == 0 || reupload { let _ = feature_map(map, &x, 1, &mut circ); }
            for q in 0..n { circ.r("ry", &[q], &[p[2 * (l * n + q)]]); circ.r("rz", &[q], &[p[2 * (l * n + q) + 1]]); }
            for q in 0..n.saturating_sub(1) { circ.g("cx", &[q, q + 1]); }
        }
        energy(&state_of(&circ), &[Pauli { x: 0, z: 1, coef: 1.0 }]) + p[count - 1]
    };
    let mut probe = Circuit::new(n);
    feature_map(map, &data.x[0], 1, &mut probe)?;
    let loss = |p: &[f64]| data.train.iter().map(|&i| (out(p, i) - target(i)).powi(2)).sum::<f64>() / data.train.len() as f64;
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let mut rng = Rng::new(seed);
    let start: Vec<f64> = (0..count).map(|k| if k == count - 1 { 0.0 } else { rng.range(-0.5, 0.5) }).collect();
    let trace = minimize(&loss, None, &start, a.s_or("optimizer", "adam"), a.u_max("iterations", 60, 400)?, a.f_or("learning_rate", 0.1)?, seed)?;
    let pred: Vec<f64> = (0..data.x.len()).map(|i| out(&trace.x, i)).collect();
    let mut fields = vec![("parameters".to_string(), J::from(trace.x.clone())), ("loss_history".into(), J::from(trace.history.clone())), ("train_rows".into(), J::from(data.train.clone())), ("test_rows".into(), J::from(data.test.clone()))];
    if regression {
        let back: Vec<f64> = pred.iter().map(|v| (v + 1.0) / 2.0 * (yhi - ylo) + ylo).collect();
        let mse = |idx: &[usize], p: &[f64]| (!idx.is_empty()).then(|| idx.iter().map(|&i| (p[i] - data.y[i]).powi(2)).sum::<f64>() / idx.len() as f64);
        let mean = data.train.iter().map(|&i| data.y[i]).sum::<f64>() / data.train.len() as f64;
        fields.push(("predictions".into(), J::from(back.clone())));
        fields.push(("train_mse".into(), J::from(mse(&data.train, &back))));
        fields.push(("test_mse".into(), J::from(mse(&data.test, &back))));
        fields.push(("baseline_mean_test_mse".into(), J::from(mse(&data.test, &vec![mean; data.x.len()]))));
    } else {
        let base = logistic(&data.x, &data.y, &data.train);
        fields.push(("predictions".into(), J::from(pred.iter().map(|&v| usize::from(v > 0.0)).collect::<Vec<_>>())));
        let (q, b) = (accuracy(&pred, &data.y, &data.test), accuracy(&base, &data.y, &data.test));
        fields.push(("train_accuracy".into(), J::from(accuracy(&pred, &data.y, &data.train))));
        fields.push(("test_accuracy".into(), J::from(q)));
        fields.push(("baseline_logistic_test_accuracy".into(), J::from(b)));
        fields.push(("verdict".into(), J::from(if q > b { "the quantum model scored higher on this small split; not evidence of advantage" } else { "the classical baseline is at least as good; use it" })));
    }
    Ok(J::Obj(fields))
}

/// Soft-margin SVM by sequential minimal optimisation on a precomputed kernel.
fn smo(k: &[Vec<f64>], y: &[f64], train: &[usize], cap: f64, seed: u64) -> (Vec<f64>, f64) {
    let n = train.len();
    let mut alpha = vec![0.0; n];
    let mut b = 0.0;
    let mut rng = Rng::new(seed);
    let s: Vec<f64> = train.iter().map(|&i| 2.0 * y[i] - 1.0).collect();
    let f = |alpha: &[f64], b: f64, i: usize| (0..n).map(|j| alpha[j] * s[j] * k[train[i]][train[j]]).sum::<f64>() + b;
    let mut quiet = 0;
    let mut rounds = 0;
    while quiet < 8 && rounds < 400 {
        rounds += 1;
        let mut changed = 0;
        for i in 0..n {
            let ei = f(&alpha, b, i) - s[i];
            if !((s[i] * ei < -1e-4 && alpha[i] < cap) || (s[i] * ei > 1e-4 && alpha[i] > 0.0)) || n < 2 { continue; }
            let j = (i + 1 + rng.below(n - 1)) % n;
            let ej = f(&alpha, b, j) - s[j];
            let (ai, aj) = (alpha[i], alpha[j]);
            let (lo, hi) = if s[i] != s[j] { ((aj - ai).max(0.0), (cap + aj - ai).min(cap)) } else { ((ai + aj - cap).max(0.0), (ai + aj).min(cap)) };
            let eta = 2.0 * k[train[i]][train[j]] - k[train[i]][train[i]] - k[train[j]][train[j]];
            if hi - lo < 1e-12 || eta >= 0.0 { continue; }
            alpha[j] = (aj - s[j] * (ei - ej) / eta).clamp(lo, hi);
            if (alpha[j] - aj).abs() < 1e-6 { continue; }
            alpha[i] = ai + s[i] * s[j] * (aj - alpha[j]);
            let b1 = b - ei - s[i] * (alpha[i] - ai) * k[train[i]][train[i]] - s[j] * (alpha[j] - aj) * k[train[i]][train[j]];
            let b2 = b - ej - s[i] * (alpha[i] - ai) * k[train[i]][train[j]] - s[j] * (alpha[j] - aj) * k[train[j]][train[j]];
            b = if alpha[i] > 0.0 && alpha[i] < cap { b1 } else if alpha[j] > 0.0 && alpha[j] < cap { b2 } else { (b1 + b2) / 2.0 };
            changed += 1;
        }
        quiet = if changed == 0 { quiet + 1 } else { 0 };
    }
    let pred = (0..k.len()).map(|r| (0..n).map(|j| alpha[j] * s[j] * k[r][train[j]]).sum::<f64>() + b).collect();
    (pred, alpha.iter().filter(|&&a| a > 1e-8).count() as f64)
}

fn alignment(k: &[Vec<f64>], y: &[f64], idx: &[usize]) -> f64 {
    let (mut num, mut a, mut b) = (0.0, 0.0, 0.0);
    for &i in idx { for &j in idx { let t = (2.0 * y[i] - 1.0) * (2.0 * y[j] - 1.0); num += k[i][j] * t; a += k[i][j] * k[i][j]; b += t * t; } }
    num / (a * b).sqrt().max(1e-12)
}

/// Fidelity or projected quantum kernel, PSD repair, Nyström, SVM, anomaly scores and clustering.
fn quantum_kernel(a: &J) -> R {
    let data = dataset(a)?;
    let m = data.x.len();
    let n = a.u_max("qubits", data.x[0].len().max(2), 8)?.max(1);
    let map = a.s_or("feature_map", "zz");
    let reps = a.u_max("repetitions", 1, 4)?.max(1);
    if data.y.iter().any(|&v| v != 0.0 && v != 1.0) { return Err("labels are 0 or 1".into()); }
    let projected = a.s_or("kernel", "fidelity") == "projected";
    let states = |scale: f64| -> R<Vec<Vec<C>>> { data.x.iter().map(|x| { let mut circ = Circuit::new(n); let v: Vec<f64> = x.iter().map(|v| v * scale).collect(); feature_map(map, &v, reps, &mut circ)?; statevector(&circ) }).collect() };
    let gram = |st: &[Vec<C>]| -> Vec<Vec<f64>> {
        if projected {
            // one-qubit reduced Bloch vectors followed by a Gaussian
            let f: Vec<Vec<f64>> = st.iter().map(|s| (0..n).flat_map(|q| [Pauli { x: 1 << q, z: 0, coef: 1.0 }, Pauli { x: 1 << q, z: 1 << q, coef: 1.0 }, Pauli { x: 0, z: 1 << q, coef: 1.0 }].map(|p| p.expect(s))).collect()).collect();
            (0..m).map(|i| (0..m).map(|j| (-0.5 * f[i].iter().zip(&f[j]).map(|(a, b)| (a - b).powi(2)).sum::<f64>()).exp()).collect()).collect()
        } else { (0..m).map(|i| (0..m).map(|j| dot(&st[i], &st[j]).norm2()).collect()).collect() }
    };
    // bandwidth chosen by kernel-target alignment on training rows only
    let scales = if a.has("scales") { a.floats("scales")? } else { vec![0.25, 0.5, 1.0] };
    let mut best: Option<(f64, f64, Vec<Vec<f64>>)> = None;
    for &s in scales.iter().take(8) { let k = gram(&states(s)?); let al = alignment(&k, &data.y, &data.train); if best.as_ref().is_none_or(|b| al > b.0) { best = Some((al, s, k)); } }
    let (align, scale, mut k) = best.ok_or("no bandwidth to try")?;
    // on hardware each entry is estimated from shots, which can make the matrix indefinite
    let shots = a.u_max("shots", 0, 1_000_000)?;
    let mut sampling_error = None;
    if shots > 0 {
        let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
        let mut worst: f64 = 0.0;
        for i in 0..m { for j in 0..i { let p = k[i][j].clamp(0.0, 1.0); let e = (p + (p * (1.0 - p) / shots as f64).sqrt() * rng.normal()).clamp(0.0, 1.0); worst = worst.max((e - p).abs()); k[i][j] = e; k[j][i] = e; } }
        sampling_error = Some(worst);
    }
    let mat = |k: &[Vec<f64>]| Mat::new(k.len(), k.len(), k.iter().flatten().map(|&v| c(v, 0.0)).collect());
    let min_eig = eigh(&mat(&k)).0[0];
    if min_eig < -1e-10 {
        let fixed = crate::num::herm_fn(&mat(&k), |v| c(v.max(0.0), 0.0));
        for i in 0..m { for j in 0..m { k[i][j] = fixed.at(i, j).re; } }
    }
    let landmarks = a.u_max("landmarks", 0, m)?;
    let mut nystrom_error = None;
    if landmarks > 0 {
        let l: Vec<usize> = data.train.iter().copied().take(landmarks).collect();
        let w = Mat::new(l.len(), l.len(), l.iter().flat_map(|&i| l.iter().map(|&j| c(k[i][j], 0.0)).collect::<Vec<_>>()).collect());
        let inv = crate::num::herm_fn(&w, |v| c(if v > 1e-8 { 1.0 / v } else { 0.0 }, 0.0));
        let e = Mat::new(m, l.len(), (0..m).flat_map(|i| l.iter().map(|&j| c(k[i][j], 0.0)).collect::<Vec<_>>()).collect());
        let approx = e.mul(&inv).mul(&e.dag());
        let full = mat(&k);
        nystrom_error = Some(approx.sub(&full).frob() / full.frob());
        for i in 0..m { for j in 0..m { k[i][j] = approx.at(i, j).re; } }
    }
    let (pred, support) = smo(&k, &data.y, &data.train, a.f_or("c", 5.0)?, 3);
    let rbf: Vec<Vec<f64>> = (0..m).map(|i| (0..m).map(|j| (-data.x[i].iter().zip(&data.x[j]).map(|(a, b)| (a - b).powi(2)).sum::<f64>()).exp()).collect()).collect();
    let (base, _) = smo(&rbf, &data.y, &data.train, a.f_or("c", 5.0)?, 3);
    // anomaly score: squared distance from the training mean in feature space
    let mean_all = data.train.iter().map(|&i| data.train.iter().map(|&j| k[i][j]).sum::<f64>()).sum::<f64>() / (data.train.len() * data.train.len()) as f64;
    let anomaly: Vec<f64> = (0..m).map(|i| k[i][i] - 2.0 * data.train.iter().map(|&j| k[i][j]).sum::<f64>() / data.train.len() as f64 + mean_all).collect();
    // kernel k-means with two clusters, seeded by the two most distant rows
    let dist = |i: usize, j: usize| k[i][i] + k[j][j] - 2.0 * k[i][j];
    let (mut p, mut q) = (0, 0);
    for i in 0..m { for j in 0..m { if dist(i, j) > dist(p, q) { p = i; q = j; } } }
    let mut cluster: Vec<usize> = (0..m).map(|i| usize::from(dist(i, q) < dist(i, p))).collect();
    for _ in 0..20 {
        let next: Vec<usize> = (0..m).map(|i| {
            let d = |g: usize| { let mem: Vec<usize> = (0..m).filter(|&j| cluster[j] == g).collect(); if mem.is_empty() { return f64::INFINITY; } let s = mem.len() as f64; k[i][i] - 2.0 * mem.iter().map(|&j| k[i][j]).sum::<f64>() / s + mem.iter().map(|&x| mem.iter().map(|&y| k[x][y]).sum::<f64>()).sum::<f64>() / (s * s) };
            usize::from(d(1) < d(0))
        }).collect();
        if next == cluster { break; }
        cluster = next;
    }
    let (qa, ba) = (accuracy(&pred, &data.y, &data.test), accuracy(&base, &data.y, &data.test));
    Ok(obj! {"kernel" => if projected { "projected" } else { "fidelity" }, "matrix" => J::Arr(k.iter().take(60).map(|r| J::from(r.clone())).collect()), "bandwidth" => scale, "target_alignment" => align, "smallest_eigenvalue" => min_eig, "psd_repaired" => min_eig < -1e-10,
        "nystrom_relative_error" => nystrom_error, "circuit_evaluations" => m * (m - 1) / 2, "shots_per_entry" => shots, "sampling_error" => sampling_error, "encoding" => map, "support_vectors" => support, "train_accuracy" => accuracy(&pred, &data.y, &data.train), "test_accuracy" => qa, "baseline_rbf_test_accuracy" => ba,
        "anomaly_scores" => anomaly, "clusters" => cluster, "verdict" => if qa > ba { "the quantum kernel scored higher on this small split; not evidence of advantage" } else { "the classical RBF kernel is at least as good; use it" }})
}

/// Born machine: learn a distribution by gradient descent on the squared MMD.
fn born_machine(a: &J) -> R {
    let target = a.floats("target")?;
    let n = target.len().trailing_zeros() as usize;
    if !target.len().is_power_of_two() || n == 0 || n > 6 || target.iter().any(|&p| p < 0.0) { return Err("target is a distribution over 2 to 64 outcomes".into()); }
    let total: f64 = target.iter().sum();
    if total <= 0.0 { return Err("target has no mass".into()); }
    let t: Vec<f64> = target.iter().map(|p| p / total).collect();
    let layers = a.u_max("layers", 2, 6)?;
    let count = param_len("real_amplitudes", n, layers)?;
    let probs = |p: &[f64]| -> Vec<f64> { ansatz("real_amplitudes", n, layers, p).map(|c| state_of(&c)).unwrap_or_default().iter().map(|a| a.norm2()).collect() };
    let kern = |i: usize, j: usize| (-((i ^ j).count_ones() as f64) / 0.5).exp() + 0.0;
    let loss = |p: &[f64]| { let q = probs(p); let d: Vec<f64> = q.iter().zip(&t).map(|(a, b)| a - b).collect(); (0..d.len()).map(|i| (0..d.len()).map(|j| d[i] * d[j] * kern(i, j)).sum::<f64>()).sum::<f64>() };
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let mut rng = Rng::new(seed);
    let start: Vec<f64> = (0..count).map(|_| rng.range(0.0, PI)).collect();
    let trace = minimize(&loss, None, &start, "adam", a.u_max("iterations", 200, 1000)?, 0.1, seed)?;
    let q = probs(&trace.x);
    let shots = a.u_max("samples", 100, 100_000)?;
    let drawn = sim::draw(&q, shots, &mut rng);
    Ok(obj! {"learned" => q.clone(), "target" => t.clone(), "total_variation" => q.iter().zip(&t).map(|(a, b)| (a - b).abs()).sum::<f64>() / 2.0, "mmd_squared" => trace.value, "parameters" => trace.x, "samples" => J::Obj(drawn.iter().map(|(k, v)| (sim::bits_str(*k, n), J::from(*v))).collect())})
}

// ── textbook algorithms as circuits ─────────────────────────────────────────
fn bitstring(s: &str) -> R<usize> {
    if s.is_empty() || s.len() > 20 || !s.bytes().all(|b| b == b'0' || b == b'1') { return Err("bit strings use 0 and 1, up to 20 bits".into()); }
    usize::from_str_radix(s, 2).map_err(|_| "bad bit string".into())
}

/// Phase-flip the basis states whose qubits match `value`.
fn flip_if(circ: &mut Circuit, qubits: &[usize], value: usize) {
    let zeros: Vec<usize> = qubits.iter().enumerate().filter(|(i, _)| value >> i & 1 == 0).map(|(_, &q)| q).collect();
    for &q in &zeros { circ.g("x", &[q]); }
    if qubits.len() == 1 { circ.g("z", qubits); } else { circ.g("mcz", qubits); }
    for &q in &zeros { circ.g("x", &[q]); }
}

/// Grover search with a circuit oracle from marked strings or a CNF formula.
fn grover(a: &J) -> R {
    let (n, total, mut oracle, marked): (usize, usize, Circuit, Vec<usize>) = if a.has("clauses") {
        let n = a.u_max("variables", 3, 10)?.max(1);
        let clauses: Vec<Vec<i64>> = a.rows("clauses")?.iter().map(|c| c.iter().map(|&v| v as i64).collect()).collect();
        if clauses.is_empty() || clauses.len() > 8 || clauses.iter().any(|c| c.is_empty() || c.iter().any(|&l| l == 0 || l.unsigned_abs() as usize > n)) { return Err("clauses are lists of ±variable numbers (1..variables), at most 8".into()); }
        let mut circ = Circuit::new(n + clauses.len());
        let compute = |circ: &mut Circuit| {
            for (k, cl) in clauses.iter().enumerate() {
                // ancilla = OR of literals = NOT(all literals false)
                let mut vars: Vec<(usize, bool)> = cl.iter().map(|&l| (l.unsigned_abs() as usize - 1, l > 0)).collect();
                vars.sort_unstable();
                vars.dedup();
                if vars.windows(2).any(|w| w[0].0 == w[1].0) { circ.g("x", &[n + k]); continue; }
                for &(v, positive) in &vars { if positive { circ.g("x", &[v]); } }
                let mut q: Vec<usize> = vars.iter().map(|v| v.0).collect();
                q.push(n + k);
                circ.g("mcx", &q);
                circ.g("x", &[n + k]);
                for &(v, positive) in &vars { if positive { circ.g("x", &[v]); } }
            }
        };
        compute(&mut circ);
        let anc: Vec<usize> = (n..n + clauses.len()).collect();
        flip_if(&mut circ, &anc, (1 << clauses.len()) - 1);
        let mut undo = Circuit::new(circ.n);
        compute(&mut undo);
        circ.ops.extend(undo.inverse()?.ops);
        let marked = (0..1usize << n).filter(|x| clauses.iter().all(|c| c.iter().any(|&l| (x >> (l.unsigned_abs() - 1) & 1 == 1) == (l > 0)))).collect();
        (n, n + clauses.len(), circ, marked)
    } else {
        let strings: Vec<&str> = a.arr("marked")?.iter().map(|s| s.as_str().ok_or("marked states are bit strings")).collect::<Result<_, _>>()?;
        let n = strings.first().map_or(0, |s| s.len());
        if strings.is_empty() || strings.len() > 64 || n > 14 || strings.iter().any(|s| s.len() != n) { return Err("give 1 to 64 marked strings of equal length up to 14".into()); }
        let mut marked: Vec<usize> = strings.iter().map(|s| bitstring(s)).collect::<R<_>>()?;
        marked.sort_unstable();
        marked.dedup();
        let mut circ = Circuit::new(n);
        let q: Vec<usize> = (0..n).collect();
        for &m in &marked { flip_if(&mut circ, &q, m); }
        (n, n, circ, marked)
    };
    let space = 1usize << n;
    let iterations = if a.has("iterations") { a.u_max("iterations", 1, 200)? } else if marked.is_empty() { 0 } else { ((PI / 4.0) / (marked.len() as f64 / space as f64).sqrt().asin() - 0.5).round().max(0.0) as usize };
    let mut circ = Circuit::new(total);
    let search: Vec<usize> = (0..n).collect();
    for &q in &search { circ.g("h", &[q]); }
    for _ in 0..iterations {
        circ.ops.append(&mut oracle.ops.clone());
        for &q in &search { circ.g("h", &[q]); }
        flip_if(&mut circ, &search, 0);
        for &q in &search { circ.g("h", &[q]); }
    }
    oracle.ops.shrink_to_fit();
    let state = statevector(&circ)?;
    let mut probs = vec![0.0; space];
    for (i, amp) in state.iter().enumerate() { probs[i & (space - 1)] += amp.norm2(); }
    let success: f64 = marked.iter().map(|&m| probs[m]).sum();
    let top = (0..space).max_by(|&a, &b| probs[a].total_cmp(&probs[b])).unwrap_or(0);
    Ok(obj! {"iterations" => iterations, "success_probability" => success, "random_guess_probability" => marked.len() as f64 / space as f64, "most_likely" => sim::bits_str(top, n), "most_likely_is_marked" => marked.contains(&top), "solutions" => marked.iter().map(|&m| sim::bits_str(m, n)).collect::<Vec<_>>(),
        "ancillas" => total - n, "gates" => circ.ops.len(), "circuit" => if circ.ops.len() <= 400 { circ.to_json() } else { J::Null }, "note" => if marked.is_empty() { "the formula has no solution" } else { "solutions are listed by brute force to check the circuit" }})
}

/// XOR `mask` into the output register, controlled on input bit `ctl`.
fn xor_into(circ: &mut Circuit, ctl: usize, out: usize, n: usize, mask: usize) { for b in 0..n { if mask >> b & 1 == 1 { circ.g("cx", &[ctl, out + b]); } } }

fn input_distribution(circ: &Circuit, n: usize) -> R<Vec<f64>> {
    let state = statevector(circ)?;
    let mut p = vec![0.0; 1 << n];
    for (i, a) in state.iter().enumerate() { p[i & ((1 << n) - 1)] += a.norm2(); }
    Ok(p)
}

/// Solve y·s = 0 over GF(2) for the unique non-zero s, if the samples determine it.
pub fn gf2_solve(samples: &[usize], n: usize) -> Option<usize> {
    let mut pivots = vec![0usize; n];
    for &s in samples {
        let mut v = s;
        for b in (0..n).rev() { if v >> b & 1 == 1 { if pivots[b] == 0 { pivots[b] = v; break; } v ^= pivots[b]; } }
    }
    let rank = pivots.iter().filter(|&&p| p != 0).count();
    if rank + 1 != n { return None; }
    let free = (0..n).find(|&b| pivots[b] == 0)?;
    let mut s = 1usize << free;
    for b in 0..n { if pivots[b] != 0 && (pivots[b] & s).count_ones() % 2 == 1 { s |= 1 << b; } }
    Some(s)
}

/// Bernstein–Vazirani, Deutsch–Jozsa and Simon with circuit oracles and real measurement samples.
fn query_algorithm(a: &J) -> R {
    let kind = a.s("algorithm")?;
    let shots = a.u_max("shots", 64, 100_000)?.max(1);
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let sample = |p: &[f64], rng: &mut Rng| sim::draw(p, shots, rng);
    match kind {
        "bernstein_vazirani" | "deutsch_jozsa" => {
            let (n, secret, table) = if kind == "deutsch_jozsa" && a.has("truth_table") {
                let t = a.uints("truth_table")?;
                if !t.len().is_power_of_two() || t.len() < 2 || t.len() > 256 || t.iter().any(|&v| v > 1) { return Err("truth_table lists f(x) as 0/1 for 2 to 256 inputs".into()); }
                (t.len().trailing_zeros() as usize, 0, Some(t))
            } else {
                let s = a.s("secret")?;
                (s.len(), bitstring(s)?, None)
            };
            let mut circ = Circuit::new(n + 1);
            circ.g("x", &[n]);
            for q in 0..=n { circ.g("h", &[q]); }
            match &table {
                Some(t) => for (x, &v) in t.iter().enumerate() {
                    if v == 0 { continue; }
                    for q in 0..n { if x >> q & 1 == 0 { circ.g("x", &[q]); } }
                    circ.g("mcx", &(0..=n).collect::<Vec<_>>());
                    for q in 0..n { if x >> q & 1 == 0 { circ.g("x", &[q]); } }
                },
                None => for q in 0..n { if secret >> q & 1 == 1 { circ.g("cx", &[q, n]); } },
            }
            for q in 0..n { circ.g("h", &[q]); }
            let p = input_distribution(&circ, n)?;
            let counts = sample(&p, &mut rng);
            let top = counts.iter().max_by_key(|c| c.1).map_or(0, |c| *c.0);
            let j = J::Obj(counts.iter().map(|(k, v)| (sim::bits_str(*k, n), J::from(*v))).collect());
            if kind == "bernstein_vazirani" {
                Ok(obj! {"recovered" => sim::bits_str(top, n), "correct" => top == secret, "counts" => j, "quantum_queries" => 1usize, "classical_queries" => n, "circuit" => circ.to_json()})
            } else {
                let promise = table.as_ref().is_none_or(|t| { let ones: usize = t.iter().sum(); ones == 0 || ones == t.len() || ones * 2 == t.len() });
                Ok(obj! {"decision" => if p[0] > 0.999 { "constant" } else if p[0] < 0.001 { "balanced" } else { "promise violated" }, "probability_all_zero" => p[0], "promise_holds" => promise, "counts" => j, "circuit" => circ.to_json()})
            }
        }
        "simon" => {
            let s = a.s("secret")?;
            let (n, secret) = (s.len(), bitstring(s)?);
            if n < 2 || n > 8 || secret == 0 { return Err("Simon needs a non-zero secret of 2 to 8 bits".into()); }
            let j = secret.trailing_zeros() as usize;
            let mut circ = Circuit::new(2 * n);
            for q in 0..n { circ.g("h", &[q]); }
            for q in 0..n { circ.g("cx", &[q, n + q]); }
            xor_into(&mut circ, j, n, n, secret); // f(x) = f(x ⊕ s)
            for q in 0..n { circ.g("h", &[q]); }
            let p = input_distribution(&circ, n)?;
            let mut samples = vec![];
            let mut found = None;
            while found.is_none() && samples.len() < 20 * n {
                samples.push(*sim::draw(&p, 1, &mut rng).keys().next().unwrap_or(&0));
                found = gf2_solve(&samples, n);
            }
            Ok(obj! {"recovered" => found.map(|v| sim::bits_str(v, n)), "correct" => found == Some(secret), "queries_used" => samples.len(), "equations" => samples.iter().map(|&v| sim::bits_str(v, n)).collect::<Vec<_>>(), "all_orthogonal" => samples.iter().all(|y| (y & secret).count_ones() % 2 == 0), "circuit" => circ.to_json()})
        }
        other => Err(format!("unknown algorithm '{other}'")),
    }
}

/// Controlled-U as one unitary gate; the control is the highest qubit of the list.
fn controlled_gate(u: &Mat, targets: &[usize], control: usize) -> Gate {
    let d = u.r;
    let mut m = Mat::id(2 * d);
    for i in 0..d { for j in 0..d { m.set(d + i, d + j, u.at(i, j)); } }
    let mut q = targets.to_vec();
    q.push(control);
    let mut g = Gate::new("unitary", &q);
    g.matrix = Some(m.d);
    g
}

fn inverse_qft(circ: &mut Circuit, q: &[usize]) {
    let t = q.len();
    for i in 0..t / 2 { circ.g("swap", &[q[i], q[t - 1 - i]]); }
    for i in 0..t { for j in 0..i { circ.r("cp", &[q[j], q[i]], &[-PI / (1 << (i - j)) as f64]); } circ.g("h", &[q[i]]); }
}

/// QPE circuit: counting qubits on top of a prepared system register.
fn qpe_distribution(u: &Mat, prep: &Circuit, t: usize) -> R<Vec<f64>> {
    let m = prep.n;
    let mut circ = Circuit::new(m + t);
    circ.ops.extend(prep.ops.clone());
    let targets: Vec<usize> = (0..m).collect();
    let count: Vec<usize> = (m..m + t).collect();
    for &q in &count { circ.g("h", &[q]); }
    let mut power = u.clone();
    for &q in &count { circ.ops.push(controlled_gate(&power, &targets, q)); power = power.mul(&power); }
    inverse_qft(&mut circ, &count);
    let state = statevector(&circ)?;
    let mut p = vec![0.0; 1 << t];
    for (i, a) in state.iter().enumerate() { p[i >> m] += a.norm2(); }
    Ok(p)
}

fn unitary_and_prep(a: &J) -> R<(Mat, Circuit)> {
    let u = if a.has("unitary") { crate::qinfo::matrix(a.get("unitary").ok_or("unitary")?)? } else {
        let phase = a.f("phase")?;
        Mat::new(2, 2, vec![ONE, ZERO, ZERO, C::expi(TAU * phase)])
    };
    if !u.r.is_power_of_two() || u.r < 2 || u.r > 16 || !u.is_unitary(1e-8) { return Err("'unitary' must be a unitary of size 2, 4, 8 or 16".into()); }
    let m = u.r.trailing_zeros() as usize;
    let prep = if a.has("state_circuit") { Circuit::from_json(a.get("state_circuit").ok_or("state_circuit")?, None)? } else { let mut p = Circuit::new(m); if !a.has("unitary") { p.g("x", &[0]); } p };
    if prep.n != m { return Err("the state circuit must match the unitary's width".into()); }
    Ok((u, prep))
}

fn phase_estimation(a: &J) -> R {
    let (u, prep) = unitary_and_prep(a)?;
    let t = a.u_max("counting_qubits", 4, 10)?.max(1);
    let p = qpe_distribution(&u, &prep, t)?;
    let top = (0..p.len()).max_by(|&x, &y| p[x].total_cmp(&p[y])).unwrap_or(0);
    // Iterative variant: one ancilla, least significant bit first, feeding back earlier bits.
    let m = prep.n;
    let mut measured = 0.0f64; // 0.b_k … b_t accumulated
    let mut bits = vec![];
    let mut system = statevector(&prep)?;
    for k in (0..t).rev() {
        let mut full = vec![ZERO; system.len() * 2];
        full[..system.len()].copy_from_slice(&system);
        let mut power = u.clone();
        for _ in 0..k { power = power.mul(&power); }
        let h = Gate::new("h", &[m]);
        sim::apply_gate(&mut full, &h)?;
        sim::apply_gate(&mut full, &controlled_gate(&power, &(0..m).collect::<Vec<_>>(), m))?;
        sim::apply_gate(&mut full, &Gate::p("p", &[m], &[-TAU * measured / 2.0]))?;
        sim::apply_gate(&mut full, &h)?;
        let one = sim::prob_one(&full, m);
        let bit = u8::from(one > 0.5);
        sim::project(&mut full, m, bit);
        system = full[if bit == 1 { system.len() } else { 0 }..][..system.len()].to_vec();
        normalize(&mut system);
        measured = measured / 2.0 + bit as f64 / 2.0;
        bits.push(obj! {"power" => 1usize << k, "probability_one" => one, "bit" => bit as usize});
    }
    let top_outcomes: Vec<J> = { let mut o: Vec<usize> = (0..p.len()).collect(); o.sort_by(|&x, &y| p[y].total_cmp(&p[x])); o.iter().take(5).map(|&k| obj!{"phase" => k as f64 / p.len() as f64, "probability" => p[k]}).collect() };
    Ok(obj! {"phase" => top as f64 / p.len() as f64, "probability" => p[top], "resolution" => 1.0 / p.len() as f64, "outcomes" => J::Arr(top_outcomes), "iterative" => obj!{"phase" => measured, "steps" => J::Arr(bits)}})
}

/// Amplitude estimation (and counting) by phase estimation on the Grover operator.
fn amplitude_estimation(a: &J) -> R {
    let counting = a.has("marked");
    let prep = if counting {
        let n = a.u_max("qubits", 3, 8)?.max(1);
        let mut p = Circuit::new(n);
        for q in 0..n { p.g("h", &[q]); }
        p
    } else { Circuit::from_json(a.get("circuit").ok_or("'circuit' or 'marked' is required")?, None)? };
    if prep.n > 8 { return Err("limited to 8 system qubits".into()); }
    let good = a.uints(if counting { "marked" } else { "good_states" })?;
    let dim = 1usize << prep.n;
    if good.iter().any(|&g| g >= dim) { return Err("a state index is out of range".into()); }
    let mat = crate::compile::unitary(&prep)?;
    let mut sf = Mat::id(dim);
    for &g in &good { sf.set(g, g, c(-1.0, 0.0)); }
    let mut s0 = Mat::id(dim).scale(c(-1.0, 0.0));
    s0.set(0, 0, ONE);
    let q = mat.mul(&s0).mul(&mat.dag()).mul(&sf);
    let t = a.u_max("counting_qubits", 5, 9)?.max(1);
    let p = qpe_distribution(&q, &prep, t)?;
    let top = (0..p.len()).max_by(|&x, &y| p[x].total_cmp(&p[y])).unwrap_or(0);
    let estimate = (PI * top as f64 / p.len() as f64).sin().powi(2);
    let psi = statevector(&prep)?;
    let truth: f64 = psi.iter().enumerate().filter(|(i, _)| good.contains(i)).map(|(_, a)| a.norm2()).sum();
    let grid = TAU / p.len() as f64 * (truth * (1.0 - truth)).sqrt() + (PI / p.len() as f64).powi(2);
    let mut fields = vec![("estimate".to_string(), J::from(estimate)), ("exact".into(), J::from(truth)), ("error".into(), J::from((estimate - truth).abs())), ("error_bound".into(), J::from(grid)), ("grover_applications".into(), J::from((1usize << t) - 1)),
        ("encoding".into(), J::from(if counting { "uniform superposition over all states" } else { "the supplied preparation circuit" })),
        // each Grover step prepares, unprepares, flips the marked states and reflects about zero
        ("gate_estimate".into(), J::from(((1usize << t) - 1) * (2 * prep.ops.len() + 2 * prep.n + 1 + good.len() * (2 * prep.n + 1)) + prep.ops.len() + t + t * (t + 1) / 2)), ("qubits".into(), J::from(prep.n + t))];
    if counting {
        let mut distinct = good.clone();
        distinct.sort_unstable();
        distinct.dedup();
        fields.push(("estimated_count".into(), J::from((estimate * dim as f64).round() as usize)));
        fields.push(("true_count".into(), J::from(distinct.len())));
    }
    Ok(J::Obj(fields))
}

/// Swap test for overlap and Hadamard test for ⟨ψ|U|ψ⟩, both as circuits.
fn interference_test(a: &J) -> R {
    let x = Circuit::from_json(a.get("a").ok_or("'a' is required")?, None)?;
    if x.n > 8 { return Err("limited to 8 qubits".into()); }
    let shots = a.u_max("shots", 4000, 1_000_000)?.max(1);
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let psi = statevector(&x)?;
    let mut fields = vec![];
    let shift = |c: &Circuit, by: usize| c.ops.iter().map(|g| { let mut g = g.clone(); g.qubits.iter_mut().for_each(|q| *q += by); g }).collect::<Vec<_>>();
    if a.has("b") {
        let y = Circuit::from_json(a.get("b").ok_or("b")?, None)?;
        if y.n != x.n { return Err("both states need the same width".into()); }
        let anc = 2 * x.n;
        let mut circ = Circuit::new(anc + 1);
        circ.ops.extend(x.ops.clone());
        circ.ops.extend(shift(&y, x.n));
        circ.g("h", &[anc]);
        for q in 0..x.n { circ.g("cswap", &[anc, q, x.n + q]); }
        circ.g("h", &[anc]);
        let p0 = 1.0 - sim::prob_one(&statevector(&circ)?, anc);
        let hits = (0..shots).filter(|_| rng.chance(p0)).count() as f64 / shots as f64;
        fields.push(("swap_test".to_string(), obj! {"probability_zero" => p0, "overlap_squared" => 2.0 * p0 - 1.0, "sampled_overlap_squared" => 2.0 * hits - 1.0, "exact_overlap_squared" => dot(&psi, &statevector(&y)?).norm2(), "shots" => shots, "standard_error" => 2.0 * (hits * (1.0 - hits) / shots as f64).sqrt(), "shots_for_error_0_01" => (4.0 * hits * (1.0 - hits) / 1e-4).ceil()}));
    }
    if a.has("unitary") {
        let u = crate::qinfo::matrix(a.get("unitary").ok_or("unitary")?)?;
        if u.r != psi.len() || !u.is_unitary(1e-8) { return Err("'unitary' must act on the state's qubits".into()); }
        let part = |imag: bool| -> R<f64> {
            let anc = x.n;
            let mut circ = Circuit::new(x.n + 1);
            circ.ops.extend(x.ops.clone());
            circ.g("h", &[anc]);
            if imag { circ.g("sdg", &[anc]); }
            circ.ops.push(controlled_gate(&u, &(0..x.n).collect::<Vec<_>>(), anc));
            circ.g("h", &[anc]);
            Ok(1.0 - 2.0 * sim::prob_one(&statevector(&circ)?, anc))
        };
        let exact = dot(&psi, &u.apply(&psi));
        fields.push(("hadamard_test".to_string(), obj! {"real" => part(false)?, "imaginary" => part(true)?, "exact_real" => exact.re, "exact_imaginary" => exact.im}));
    }
    if fields.is_empty() { return Err("give 'b' for a swap test or 'unitary' for a Hadamard test".into()); }
    Ok(J::Obj(fields))
}

/// Teleportation, superdense coding and key distribution teaching runs.
/// Every protocol result states its link assumptions, latency and what it consumed.
fn communication(a: &J) -> R {
    let mut r = communicate(a)?;
    let km = a.f_or("link_km", 50.0)?;
    if !(0.0..=1e6).contains(&km) { return Err("link_km is 0 to 1e6".into()); }
    let (pairs, qubits, bits) = match a.s("protocol")? { "teleport" => (1, 0, 2), "superdense" => (1, 1, 0), "bb84" => (0, a.u_max("bits", 512, 100_000)?.max(8), 2 * a.u_max("bits", 512, 100_000)?.max(8)), _ => (a.u_max("pairs", 4000, 200_000)?, 0, 2 * a.u_max("pairs", 4000, 200_000)?) };
    if let J::Obj(m) = &mut r { m.push(("link".into(), obj! {"distance_km" => km, "one_way_latency_ms" => km / 200.0, "entangled_pairs" => pairs, "qubits_sent" => qubits, "classical_bits" => bits, "assumption" => "lossless fibre at 200 000 km/s and ideal devices apart from the stated channel error; a teaching model, not a security certification"})); }
    Ok(r)
}
fn communicate(a: &J) -> R {
    let kind = a.s("protocol")?;
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let mut rng = Rng::new(seed);
    let noise = Noise::from_json(None)?;
    match kind {
        "teleport" => {
            let (theta, phi) = (a.f_or("theta", 1.1)?, a.f_or("phi", 0.7)?);
            let mut circ = Circuit::new(3);
            circ.ncl = 2;
            circ.r("ry", &[0], &[theta]).r("rz", &[0], &[phi]).g("h", &[1]).g("cx", &[1, 2]).g("cx", &[0, 1]).g("h", &[0]);
            circ.measure(0, 0).measure(1, 1);
            for (gate, bit) in [("x", 1), ("z", 0)] { let mut g = Gate::new(gate, &[2]); g.cond = Some((vec![bit], 1)); circ.ops.push(g); }
            let want = { let mut c1 = Circuit::new(1); c1.r("ry", &[0], &[theta]).r("rz", &[0], &[phi]); statevector(&c1)? };
            let mut seen = std::collections::BTreeMap::new();
            for _ in 0..64 {
                let (state, bits) = sim::run_once(&circ, &mut rng, &noise)?;
                let base = bits[0] as usize | (bits[1] as usize) << 1;
                let got = [state[base], state[base | 4]];
                seen.insert(format!("{}{}", bits[1], bits[0]), dot(&want, &got).norm2());
            }
            Ok(obj! {"fidelity_by_outcome" => J::Obj(seen.iter().map(|(k, v)| (k.clone(), J::from(*v))).collect()), "minimum_fidelity" => seen.values().cloned().fold(1.0, f64::min), "circuit" => circ.to_json()})
        }
        "superdense" => {
            let rows: Vec<J> = (0..4usize).map(|m| {
                let mut circ = Circuit::new(2);
                circ.g("h", &[0]).g("cx", &[0, 1]);
                if m & 1 == 1 { circ.g("x", &[0]); }
                if m & 2 == 2 { circ.g("z", &[0]); }
                circ.g("cx", &[0, 1]).g("h", &[0]);
                let s = statevector(&circ)?;
                let got = (0..4).max_by(|&x, &y| s[x].norm2().total_cmp(&s[y].norm2())).unwrap_or(0);
                let decoded = (got >> 1) | (got & 1) << 1; // qubit 0 carries the Z bit
                Ok(obj! {"sent" => sim::bits_str(m, 2), "decoded" => sim::bits_str(decoded, 2), "probability" => s[got].norm2(), "correct" => decoded == m})
            }).collect::<R<_>>()?;
            Ok(obj! {"messages" => J::Arr(rows)})
        }
        "bb84" => {
            let n = a.u_max("bits", 512, 100_000)?.max(8);
            let eve = a.b_or("eavesdropper", false);
            let flip = a.f_or("channel_error", 0.0)?;
            let (mut sifted, mut errors) = (0, 0);
            for _ in 0..n {
                let (bit, basis, bob) = (rng.chance(0.5), rng.chance(0.5), rng.chance(0.5));
                let (mut v, mut b) = (bit, basis);
                if eve { let e = rng.chance(0.5); if e != b { v = rng.chance(0.5); } b = e; }
                if rng.chance(flip) { v = !v; }
                let got = if bob == b { v } else { rng.chance(0.5) };
                if bob == basis { sifted += 1; errors += usize::from(got != bit); }
            }
            let qber = errors as f64 / sifted.max(1) as f64;
            Ok(obj! {"sent" => n, "sifted_key_bits" => sifted, "qber" => qber, "eavesdropper_detected" => qber > 0.11, "note" => "teaching model of the protocol, not a secure key system"})
        }
        "e91" => {
            let n = a.u_max("pairs", 4000, 200_000)?.max(100);
            let eve = a.b_or("eavesdropper", false);
            let flip = a.f_or("channel_error", 0.0)?;
            let angles = [(0.0, PI / 4.0), (0.0, 3.0 * PI / 4.0), (FRAC_PI_2, PI / 4.0), (FRAC_PI_2, 3.0 * PI / 4.0)];
            let mut e = [0.0; 4];
            for (k, (x, y)) in angles.iter().enumerate() {
                let per = n / 4;
                let mut sum = 0i64;
                for _ in 0..per {
                    // Φ+ pairs: ⟨A B⟩ = cos(x − y); an intercepting measurement leaves a product state
                    let (p, q) = if eve {
                        let z = rng.range(0.0, PI);
                        let s = if rng.chance(0.5) { 0.0 } else { PI };
                        let one = |angle: f64, rng: &mut Rng| rng.chance(((angle - z - s) / 2.0).cos().powi(2));
                        (one(*x, &mut rng), one(*y, &mut rng))
                    } else {
                        let first = rng.chance(0.5);
                        let same = rng.chance((1.0 + (x - y).cos()) / 2.0);
                        (first, if same { first } else { !first })
                    };
                    let q = q != rng.chance(flip);
                    sum += if p == q { 1 } else { -1 };
                }
                e[k] = sum as f64 / per as f64;
            }
            let s = e[0] - e[1] + e[2] + e[3];
            Ok(obj! {"correlations" => e.to_vec(), "chsh" => s, "classical_limit" => 2.0, "quantum_limit" => 2.0 * 2f64.sqrt(), "secure" => s.abs() > 2.0, "note" => "teaching model of the protocol"})
        }
        other => Err(format!("unknown protocol '{other}'")),
    }
}

const XOR: &str = r#"{"x":[[0,0],[0,1],[1,0],[1,1],[0.1,0.1],[0.1,0.9],[0.9,0.1],[0.9,0.9],[0.05,0.2],[0.2,0.95],[0.95,0.15],[0.8,0.85]],"y":[0,1,1,0,0,1,1,0,0,1,1,0]}"#;

pub const OPS: &[Op] = &[
    Op { name: "differentiate", group: "Variational", summary: "Parameter-shift, adjoint, finite-difference and SPSA gradients, Hessian, cost comparison", run: differentiate,
        ids: "V2-022 V2-023 V2-024 V2-025 V2-026 QML-018 QML-019 QML-020 CMP-140", partial: "QML-021 CMP-078 V2-017",
        example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":["a"]},{"gate":"crx","qubits":[0,1],"params":["b*2"]},{"gate":"rz","qubits":[1],"params":["a+b"]},{"gate":"ry","qubits":[1],"params":["a"]}]},"bind":{"a":0.4,"b":0.9},"observable":[["ZI",1],["IX",0.5]],"hessian":true}"# },
    Op { name: "vqe", group: "Variational", summary: "Variational eigensolver with ansatz registry, classical optimisers and exact reference", run: vqe,
        ids: "V2-029 V2-030 V2-036 V2-038 QML-023", partial: "QML-024",
        example: r#"{"qubits":2,"hamiltonian":[["ZZ",1],["XI",0.5],["IX",0.5]],"layers":1,"iterations":150}"# },
    Op { name: "ansatz_registry", group: "Variational", summary: "Named ansätze with parameter counts and built circuits", ids: "V2-027", partial: "QML-012", run: ansatz_registry,
        example: r#"{"qubits":3,"layers":2,"build":"hardware_efficient"}"# },
    Op { name: "qaoa_hamiltonian", group: "Variational", summary: "QAOA for any Z Hamiltonian with shared or independent angles", ids: "V2-039", partial: "", run: qaoa_hamiltonian,
        example: r#"{"qubits":4,"hamiltonian":[["IIZZ",1],["IZZI",1],["ZZII",1],["ZIIZ",1]],"layers":2,"per_term_angles":true}"# },
    Op { name: "barren_plateau", group: "Variational", summary: "Gradient variance against width", ids: "V2-035 QML-025", partial: "", run: barren_plateau,
        example: r#"{"qubits":[2,4,6],"layers":4,"samples":60}"# },
    Op { name: "vqc", group: "Machine learning", summary: "Variational classifier or regressor with re-uploading and a classical baseline", run: vqc,
        ids: "V2-028 V2-040 QML-008 QML-010 QML-035 QML-036", partial: "QML-002 QML-003 QML-013", example: XOR },
    Op { name: "quantum_kernel", group: "Machine learning", summary: "Fidelity or projected kernel, PSD repair, Nyström, SVM, anomaly and clustering", run: quantum_kernel,
        ids: "V2-041 QML-030 QML-031 QML-032 QML-033 QML-034", partial: "QML-037 QML-038 V2-142", example: XOR },
    Op { name: "born_machine", group: "Machine learning", summary: "Generative circuit trained on a target distribution", ids: "QML-041", partial: "V2-042", run: born_machine,
        example: r#"{"target":[0.5,0,0,0.5],"layers":2}"# },
    Op { name: "grover", group: "Algorithms", summary: "Grover search with circuit oracles from marked states or CNF", ids: "V2-090", partial: "", run: grover,
        example: r#"{"variables":3,"clauses":[[1,2],[-1,3],[-2,-3],[1,3]]}"# },
    Op { name: "query_algorithm", group: "Algorithms", summary: "Bernstein-Vazirani, Deutsch-Jozsa and Simon with real samples", ids: "V2-091 V2-092 V2-093", partial: "", run: query_algorithm,
        example: r#"{"algorithm":"simon","secret":"1011"}"# },
    Op { name: "phase_estimation", group: "Algorithms", summary: "Standard and iterative quantum phase estimation", ids: "V2-094", partial: "", run: phase_estimation,
        example: r#"{"phase":0.3125,"counting_qubits":4}"# },
    Op { name: "amplitude_estimation", group: "Algorithms", summary: "Amplitude estimation and quantum counting circuits", ids: "V2-095 V2-096", partial: "", run: amplitude_estimation,
        example: r#"{"qubits":4,"marked":[3,5,9],"counting_qubits":6}"# },
    Op { name: "interference_test", group: "Algorithms", summary: "Swap test and Hadamard test", ids: "V2-097", partial: "", run: interference_test,
        example: r#"{"a":{"qubits":1,"ops":[{"gate":"h","qubits":[0]}]},"b":{"qubits":1,"ops":[{"gate":"ry","qubits":[0],"params":[0.8]}]},"unitary":{"re":[[1,0],[0,-1]]}}"# },
    Op { name: "communication", group: "Algorithms", summary: "Teleportation, superdense coding, BB84 and E91", ids: "V2-098 V2-099 V2-100", partial: "", run: communication,
        example: r#"{"protocol":"teleport","theta":1.1,"phi":0.7}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    fn near(a: f64, b: f64, eps: f64) { assert!((a - b).abs() < eps, "{a} vs {b}"); }
    #[test]
    fn differentiate__all_methods_agree() {
        let r = ex("differentiate");
        assert!(r.f("max_disagreement").unwrap() < 1e-5, "{r}");
        let (s, p) = (r.floats("parameter_shift").unwrap(), r.floats("spsa_estimate").unwrap());
        for (a, b) in s.iter().zip(&p) { near(*a, *b, 0.25); }
        assert_eq!(r.arr("hessian").unwrap().len(), 2);
    }
    #[test]
    fn differentiate__analytic_single_qubit() {
        let r = call("differentiate", r#"{"circuit":{"qubits":1,"ops":[{"gate":"ry","qubits":[0],"params":["t"]}]},"bind":{"t":0.6},"observable":[["Z",1]]}"#);
        near(r.floats("adjoint").unwrap()[0], -(0.6f64).sin(), 1e-7);
    }
    /// rows: V2-022 QML-018
    #[test]
    fn differentiate__rx_parameter_shift_and_tied_parameters() {
        let single = call("differentiate", r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":["t"]}]},"bind":{"t":0.7},"observable":[["Z",1]]}"#);
        near(single.floats("parameter_shift").unwrap()[0], -(0.7f64).sin(), 1e-7);
        near(single.floats("adjoint").unwrap()[0], -(0.7f64).sin(), 1e-7);
        // Shared/tied parameter across two qubits: d/dt (<Z0> + <Z1>) = -2 sin(t).
        let tied = call("differentiate", r#"{"circuit":{"qubits":2,"ops":[{"gate":"rx","qubits":[0],"params":["t"]},{"gate":"rx","qubits":[1],"params":["2*t"]}]},"bind":{"t":0.4},"observable":[["ZI",1],["IZ",1]]}"#);
        let want = -(0.4f64).sin() - 2.0 * (0.8f64).sin();
        near(tied.floats("parameter_shift").unwrap()[0], want, 1e-5);
        near(tied.floats("adjoint").unwrap()[0], want, 1e-5);
    }
    /// rows: QML-029
    #[test]
    fn differentiate__compiled_qml_circuit_preserves_semantics_and_gradients() {
        let circ = r#"{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":["a"]},{"gate":"rx","qubits":[0],"params":["0.0"]},{"gate":"cx","qubits":[0,1]},{"gate":"ry","qubits":[1],"params":["b"]},{"gate":"rz","qubits":[1],"params":["0.2"]},{"gate":"rz","qubits":[1],"params":["-0.2"]}]}"#;
        let bind = r#"{"a":0.5,"b":0.9}"#;
        let t0 = std::time::Instant::now();
        let opt = call("compile_optimize", &format!(r#"{{"level":3,"circuit":{circ},"bind":{bind}}}"#));
        let _compile_ms = t0.elapsed().as_secs_f64() * 1e3;
        let g_orig = call("differentiate", &format!(r#"{{"circuit":{circ},"bind":{bind},"observable":[["ZZ",1]]}}"#));
        let obs = r#"[["ZZ",1]]"#;
        let e_opt = call("expectation", &format!(r#"{{"circuit":{},"observable":{obs}}}"#, opt.get("circuit").unwrap())).f("value").unwrap();
        near(e_opt, g_orig.f("value").unwrap(), 1e-9);
        assert!(opt.get("after").unwrap().f("operations").unwrap() < opt.get("before").unwrap().f("operations").unwrap());
        assert!(g_orig.f("max_disagreement").unwrap() < 1e-5);
    }
    #[test]
    fn vqe__reaches_ground_energy() {
        let r = ex("vqe");
        assert!(r.f("error").unwrap() < 0.02 && r.f("error").unwrap() > -1e-9, "{r}");
        for m in ["spsa", "nelder_mead", "natural_gradient", "gradient"] {
            let r = call("vqe", &format!(r#"{{"qubits":1,"hamiltonian":[["Z",1]],"ansatz":"real_amplitudes","layers":0,"optimizer":"{m}","initial":[0.5],"iterations":200}}"#));
            near(r.f("energy").unwrap(), -1.0, 0.02);
        }
    }
    /// rows: V2-030
    #[test]
    fn vqe__resume_matches_unbroken_seeded_run() {
        let full = call("vqe", r#"{"qubits":2,"hamiltonian":[["ZZ",1],["XX",0.5]],"ansatz":"real_amplitudes","layers":1,"optimizer":"natural_gradient","seed":7,"iterations":40}"#);
        let part1 = call("vqe", r#"{"qubits":2,"hamiltonian":[["ZZ",1],["XX",0.5]],"ansatz":"real_amplitudes","layers":1,"optimizer":"natural_gradient","seed":7,"iterations":20}"#);
        let ckpt = part1.get("checkpoint").unwrap().to_string();
        let part2 = call("vqe", &format!(r#"{{"qubits":2,"hamiltonian":[["ZZ",1],["XX",0.5]],"ansatz":"real_amplitudes","layers":1,"optimizer":"natural_gradient","seed":7,"iterations":20,"resume":{ckpt}}}"#));
        assert!(part2.b_or("resumed", false));
        near(part2.f("energy").unwrap(), full.f("energy").unwrap(), 1e-12);
        assert_eq!(part2.floats("history").unwrap().len(), full.floats("history").unwrap().len());
        for (a, b) in part2.floats("parameters").unwrap().iter().zip(full.floats("parameters").unwrap()) {
            near(*a, b, 1e-12);
        }
    }
    /// rows: V2-038
    #[test]
    fn vqe__h2_matches_exact_diagonalization() {
        let h2 = r#"[["II",-1.0523732],["IZ",0.3979374],["ZI",-0.3979374],["ZZ",-0.0112801],["XX",0.1809312]]"#;
        let r = call("vqe", &format!(r#"{{"qubits":2,"hamiltonian":{h2},"ansatz":"real_amplitudes","layers":2,"optimizer":"gradient","seed":3,"iterations":300,"learning_rate":0.25}}"#));
        assert!(r.f("error").unwrap() < 0.02, "{r}");
        near(r.f("exact_ground_energy").unwrap(), -1.857275, 1e-4);
    }
    #[test]
    fn ansatz_registry__counts_match_circuit() {
        let r = ex("ansatz_registry");
        assert_eq!(r.arr("ansatze").unwrap()[0].f("parameters").unwrap(), 18.0);
        assert!(r.get("circuit").is_some());
    }
    #[test]
    fn qaoa_hamiltonian__ring_beats_uniform() {
        let r = ex("qaoa_hamiltonian");
        near(r.f("exact_minimum").unwrap(), -4.0, 1e-9);
        assert!(r.f("probability_of_optimum").unwrap() > 3.0 * r.f("uniform_guess_probability").unwrap());
    }
    #[test]
    fn barren_plateau__global_cost_variance_shrinks() { assert!(ex("barren_plateau").b_or("variance_is_vanishing", false)); }
    #[test]
    fn vqc__learns_xor_better_than_linear() {
        let r = ex("vqc");
        assert!(r.f("train_accuracy").unwrap() >= 0.88, "{r}");
    }
    #[test]
    fn vqc__regression_beats_mean() {
        let r = call("vqc", r#"{"task":"regression","x":[[0],[1],[2],[3],[4],[5],[6],[7]],"y":[0,1,2,3,4,5,6,7],"iterations":80}"#);
        assert!(r.f("test_mse").unwrap() < r.f("baseline_mean_test_mse").unwrap(), "{r}");
    }
    #[test]
    fn quantum_kernel__valid_kernel_and_scores() {
        let r = ex("quantum_kernel");
        assert!(r.f("train_accuracy").unwrap() >= 0.75, "{r}");
        let m = r.arr("matrix").unwrap();
        near(m[0].as_arr().unwrap()[0].as_f64().unwrap(), 1.0, 1e-9);
        let p = call("quantum_kernel", r#"{"kernel":"projected","landmarks":6,"x":[[0],[0.1],[0.9],[1],[0.05],[0.95]],"y":[0,0,1,1,0,1],"test_fraction":0}"#);
        assert!(p.f("nystrom_relative_error").unwrap() < 0.05);
        assert_eq!(p.f("train_accuracy").unwrap(), 1.0, "{p}");
    }
    #[test]
    fn born_machine__learns_bell_distribution() { assert!(ex("born_machine").f("total_variation").unwrap() < 0.05); }
    #[test]
    fn grover__cnf_and_marked() {
        let r = ex("grover");
        assert!(r.b_or("most_likely_is_marked", false), "{r}");
        assert!(r.f("success_probability").unwrap() > 0.7);
        let m = call("grover", r#"{"marked":["101"]}"#);
        near(m.f("success_probability").unwrap(), 0.9453125, 1e-9);
    }
    /// rows: V2-090
    #[test]
    fn grover__n2_to_n6_match_exact_amplitude_amplification() {
        for n in 2..=6usize {
            let target = format!("{:0width$b}", 1usize, width = n);
            let r = call("grover", &format!(r#"{{"marked":["{target}"]}}"#));
            let k = ((std::f64::consts::FRAC_PI_4) * ((1usize << n) as f64).sqrt()).floor().max(1.0);
            let theta = (1.0 / ((1usize << n) as f64).sqrt()).asin();
            let want = ((2.0 * k + 1.0) * theta).sin().powi(2);
            assert!(r.b_or("most_likely_is_marked", false), "n={n}: {r}");
            near(r.f("success_probability").unwrap(), want, 1e-2);
        }
    }
    #[test]
    fn query_algorithm__recovers_secrets() {
        assert!(ex("query_algorithm").b_or("correct", false));
        assert!(call("query_algorithm", r#"{"algorithm":"bernstein_vazirani","secret":"110101"}"#).b_or("correct", false));
        assert_eq!(call("query_algorithm", r#"{"algorithm":"deutsch_jozsa","truth_table":[0,1,1,0]}"#).s("decision").unwrap(), "balanced");
        assert_eq!(call("query_algorithm", r#"{"algorithm":"deutsch_jozsa","truth_table":[1,1,1,1]}"#).s("decision").unwrap(), "constant");
    }
    #[test]
    fn phase_estimation__exact_phase() {
        let r = ex("phase_estimation");
        near(r.f("phase").unwrap(), 0.3125, 1e-12);
        near(r.get("iterative").unwrap().f("phase").unwrap(), 0.3125, 1e-12);
    }
    #[test]
    fn amplitude_estimation__counts_solutions() {
        let r = ex("amplitude_estimation");
        assert_eq!(r.f("estimated_count").unwrap(), 3.0, "{r}");
        let one = call("amplitude_estimation", r#"{"circuit":{"qubits":1,"ops":[{"gate":"ry","qubits":[0],"params":[1.5707963267948966]}]},"good_states":[1],"counting_qubits":4}"#);
        near(one.f("estimate").unwrap(), 0.5, 1e-9);
    }
    #[test]
    fn interference_test__matches_exact() {
        let r = ex("interference_test");
        let s = r.get("swap_test").unwrap();
        near(s.f("overlap_squared").unwrap(), s.f("exact_overlap_squared").unwrap(), 1e-9);
        let h = r.get("hadamard_test").unwrap();
        near(h.f("real").unwrap(), h.f("exact_real").unwrap(), 1e-9);
        near(h.f("imaginary").unwrap(), h.f("exact_imaginary").unwrap(), 1e-9);
    }
    #[test]
    fn communication__protocols_behave() {
        near(ex("communication").f("minimum_fidelity").unwrap(), 1.0, 1e-9);
        assert!(call("communication", r#"{"protocol":"superdense"}"#).arr("messages").unwrap().iter().all(|m| m.b_or("correct", false)));
        assert!(call("communication", r#"{"protocol":"bb84","bits":4000,"eavesdropper":true}"#).b_or("eavesdropper_detected", false));
        assert!(!call("communication", r#"{"protocol":"bb84"}"#).b_or("eavesdropper_detected", true));
        assert!(call("communication", r#"{"protocol":"e91","pairs":40000}"#).f("chsh").unwrap() > 2.6);
        assert!(call("communication", r#"{"protocol":"e91","pairs":40000,"eavesdropper":true}"#).f("chsh").unwrap().abs() <= 2.0);
    }
}
