//! Compiler passes with their checks: Cartan decomposition, Clifford and linear synthesis, layouts,
//! configurable pipelines with rewrite plugins, dynamic circuits, SAT, a small reversible language and
//! compiled parameter sweeps.
use crate::circuit::{resolve, Circuit, Gate};
use crate::compile::{self, equivalent, unitary};
use crate::json::{J, R};
use crate::num::{c, eigh, sha256, Mat, Rng, C, I, ONE, ZERO};
use crate::sim;
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI};
use std::time::Instant;

fn u1(q: usize, m: Mat) -> Gate { let mut g = Gate::new("unitary", &[q]); g.matrix = Some(m.d); g }
fn cx_count(c: &Circuit) -> usize { c.ops.iter().filter(|g| g.is_unitary() && g.qubits.len() > 1).map(|g| match g.name.as_str() { "swap" => 3, "ccx" => 6, _ => 1 }).sum() }
fn t_count(c: &Circuit) -> usize { c.ops.iter().filter(|g| g.name == "t" || g.name == "tdg").count() }
fn shape(c: &Circuit) -> J { obj! {"gates" => c.ops.iter().filter(|g| g.is_unitary()).count(), "two_qubit_cost" => cx_count(c), "depth" => c.depth(), "t_count" => t_count(c)} }

// ── two-qubit Cartan decomposition ──────────────────────────────────────────
pub struct Kak { pub coords: [f64; 3], pub circuit: Circuit, pub entanglers: usize }
fn magic() -> Mat { let s = 0.5f64.sqrt(); Mat::new(4, 4, vec![c(s, 0.0), ZERO, ZERO, c(0.0, s), ZERO, c(0.0, s), c(s, 0.0), ZERO, ZERO, c(0.0, s), c(-s, 0.0), ZERO, c(s, 0.0), ZERO, ZERO, c(0.0, -s)]) }
fn trans(m: &Mat) -> Mat { m.dag().conj() }
fn det4(m: &Mat) -> C { let mut a = m.clone(); let mut d = ONE; for k in 0..4 { let p = (k..4).max_by(|x, y| a.at(*x, k).norm2().total_cmp(&a.at(*y, k).norm2())).unwrap_or(k); if a.at(p, k).norm2() < 1e-300 { return ZERO; } if p != k { for j in 0..4 { let t = a.at(k, j); a.set(k, j, a.at(p, j)); a.set(p, j, t); } d = d.scale(-1.0); } d = d * a.at(k, k); for i in k + 1..4 { let f = a.at(i, k) * a.at(k, k).inv(); for j in k..4 { a.set(i, j, a.at(i, j) - f * a.at(k, j)); } } } d }
/// Split a product operator B⊗A (qubit 0 is the low bit) into its factors.
fn split(m: &Mat) -> (Mat, Mat) {
    let (mut bi, mut bv) = ((0, 0), -1.0);
    for i in 0..4 { for j in 0..4 { let v = m.at(i, j).norm2(); if v > bv { bv = v; bi = (i, j); } } }
    let a = Mat::new(2, 2, (0..4).map(|k| m.at(bi.0 & 2 | k >> 1, bi.1 & 2 | k & 1)).collect());
    let b = Mat::new(2, 2, (0..4).map(|k| m.at((k >> 1) << 1 | bi.0 & 1, (k & 1) << 1 | bi.1 & 1)).collect());
    let norm = |x: &Mat| { let f = (2.0 / x.d.iter().map(|z| z.norm2()).sum::<f64>()).sqrt(); x.scale(c(f, 0.0)) };
    let (a, b) = (norm(&a), norm(&b));
    let ph = b.kron(&a).d.iter().zip(&m.d).fold(ZERO, |s, (x, y)| s + x.conj() * *y);
    (a, b.scale(C::expi(ph.arg())))
}
/// U = (L1⊗L0)·exp(i(aXX+bYY+cZZ))·(R1⊗R0), then the fewest CX for those coordinates.
pub fn kak(u: &Mat, max_cx: usize) -> R<Kak> {
    if u.r != 4 || !u.is_unitary(1e-9) { return Err("a 4×4 unitary is required; the input is not unitary".into()); }
    let ph = det4(u).arg() / 4.0;
    let m = magic();
    let v = m.dag().mul(&u.scale(C::expi(-ph))).mul(&m);
    let w = trans(&v).mul(&v);
    let (re, im) = (Mat::new(4, 4, w.d.iter().map(|z| c(z.re, 0.0)).collect()), Mat::new(4, 4, w.d.iter().map(|z| c(z.im, 0.0)).collect()));
    // the real and imaginary parts commute; a generic mixture separates shared eigenvalues
    let mut p = Mat::id(4);
    let mut rng = Rng::new(7);
    let mut best = f64::INFINITY;
    for _ in 0..12 {
        let (x, y) = (rng.normal(), rng.normal());
        let (_, q) = eigh(&re.scale(c(x, 0.0)).add(&im.scale(c(y, 0.0))));
        // real symmetric input: make the eigenvectors real
        let mut q2 = q.clone();
        for j in 0..4 { let k = (0..4).max_by(|a, b| q.at(*a, j).norm2().total_cmp(&q.at(*b, j).norm2())).unwrap_or(0); let f = C::expi(-q.at(k, j).arg()); for i in 0..4 { q2.set(i, j, c((q.at(i, j) * f).re, 0.0)); } }
        let d = trans(&q2).mul(&w).mul(&q2);
        let off: f64 = (0..16).filter(|k| k / 4 != k % 4).map(|k| d.d[k].norm2()).sum();
        if off < best { best = off; p = q2; }
        if best < 1e-22 { break; }
    }
    if best > 1e-12 { return Err("the decomposition did not converge".into()); }
    if det4(&p).re < 0.0 { for i in 0..4 { p.set(i, 0, p.at(i, 0).scale(-1.0)); } }
    let d = trans(&p).mul(&w).mul(&p);
    let mut th: Vec<f64> = (0..4).map(|k| d.at(k, k).arg() / 2.0).collect();
    let left = |th: &[f64]| { let mut e = v.mul(&p); for i in 0..4 { for j in 0..4 { e.set(i, j, e.at(i, j) * C::expi(-th[j])); } } e };
    if det4(&left(&th)).re < 0.0 { th[0] += PI; }
    let k1 = left(&th);
    // eigenphases of aXX+bYY+cZZ on the magic basis columns
    let sign = |w: &str| -> Vec<f64> { let h = sim::h_matrix(&[sim::Pauli::parse(w, 1.0, 2).expect("fixed word")], 2); let x = m.dag().mul(&h).mul(&m); (0..4).map(|k| x.at(k, k).re).collect() };
    let s = [sign("XX"), sign("YY"), sign("ZZ")];
    let mut co: Vec<f64> = s.iter().map(|v| v.iter().zip(&th).map(|(a, b)| a * b).sum::<f64>() / 4.0).collect();
    let shift = th.iter().sum::<f64>() / 4.0;
    let mut lm = m.mul(&k1).mul(&m.dag()).scale(C::expi(ph + shift));
    let rm = m.mul(&trans(&p)).mul(&m.dag());
    let mut ops = Circuit::new(2);
    // multiples of π/2 are local: exp(iπ/2·PP) = i·PP
    for (k, w) in ["XX", "YY", "ZZ"].iter().enumerate() { let n = (co[k] / FRAC_PI_2 - 1e-12).round(); co[k] -= n * FRAC_PI_2; if n.rem_euclid(2.0) == 1.0 { lm = lm.mul(&sim::h_matrix(&[sim::Pauli::parse(w, 1.0, 2)?], 2)); } lm = lm.scale(C::expi(n * FRAC_PI_2)); }
    let mut by: Vec<usize> = (0..3).collect();
    by.sort_by(|x, y| co[*y].abs().total_cmp(&co[*x].abs()));
    let zero = |x: f64| x.abs() < 1e-8;
    let mut used = co.iter().filter(|x| !zero(**x)).count();
    if used == 1 && !zero(co[by[0]].abs() - FRAC_PI_4) { used = 2; }
    if used > max_cx { for k in by.iter().skip(if max_cx == 0 { 0 } else { max_cx }) { co[*k] = 0.0; } if max_cx == 1 { co[by[0]] = FRAC_PI_4 * co[by[0]].signum(); } used = max_cx; }
    let (r0, r1) = split(&rm);
    let (l0, l1) = split(&lm);
    let g = |n: &str| -> Mat { resolve(&Gate::new(n, &[0])).expect("known gate").2 };
    let conj_by = |w: &str| -> (Mat, Mat) { let m = if w == "id" { Mat::id(2) } else { g(w) }; (m.clone(), m.dag()) };
    ops.ops.push(u1(0, r0)); ops.ops.push(u1(1, r1));
    match used {
        0 => {}
        1 | 2 => {
            // bring the zero coordinate to YY, then CX turns XX into X⊗1 and ZZ into 1⊗Z
            let z = by[2];
            let (a, cc, (pre, post)) = if used == 1 { let big = by[0]; if big == 2 { (0.0, co[2], conj_by("id")) } else if big == 0 { (0.0, co[0], conj_by("h")) } else { (co[1], 0.0, conj_by("s")) } } else if z == 1 { (co[0], co[2], conj_by("id")) } else if z == 0 { (co[1], co[2], conj_by("s")) } else { let hs = g("sx"); (co[0], co[1], (hs.dag(), hs)) };
            for q in 0..2 { ops.ops.push(u1(q, post.clone())); }
            if used == 1 {
                // one CX: exp(±iπ/4·PP) with PP rotated to ZZ
                let (ang, rot) = if cc == 0.0 { (a, Some(g("h"))) } else { (cc, None) };
                if let Some(h) = &rot { for q in 0..2 { ops.ops.push(u1(q, h.clone())); } }
                ops.g("h", &[1]).g("cx", &[0, 1]).g("h", &[1]);
                let sgn = ang.signum();
                for q in 0..2 { ops.r("p", &[q], &[-sgn * FRAC_PI_2]); }
                ops.phase += sgn * FRAC_PI_4;
                if sgn < 0.0 { /* CZ is its own inverse, so only the local phases change */ }
                if let Some(h) = &rot { for q in 0..2 { ops.ops.push(u1(q, h.clone())); } }
            } else { ops.g("cx", &[0, 1]).r("rx", &[0], &[-2.0 * a]).r("rz", &[1], &[-2.0 * cc]).g("cx", &[0, 1]); }
            for q in 0..2 { ops.ops.push(u1(q, pre.clone())); }
        }
        _ => { let (a, b, cc) = (co[0], co[1], co[2]); ops.r("rz", &[1], &[-FRAC_PI_2]).g("cx", &[1, 0]).r("rz", &[0], &[FRAC_PI_2 - 2.0 * cc]).r("ry", &[1], &[2.0 * a - FRAC_PI_2]).g("cx", &[0, 1]).r("ry", &[1], &[FRAC_PI_2 - 2.0 * b]).g("cx", &[1, 0]).r("rz", &[0], &[FRAC_PI_2]); ops.phase += FRAC_PI_4; }
    }
    ops.ops.push(u1(0, l0)); ops.ops.push(u1(1, l1));
    let mut q = compile::fuse_1q(&ops)?;
    // remove any remaining global phase difference when the result is exact
    let (dp, _) = compile::phase_diff(&unitary(&q)?, u);
    q.phase += dp;
    Ok(Kak { coords: [co[0], co[1], co[2]], entanglers: cx_count(&q), circuit: q })
}
fn fidelity(a: &Mat, b: &Mat) -> f64 { let d = a.r as f64; let t = a.dag().mul(b).trace().norm2(); (t + d) / (d * d + d) }
fn op_kak(a: &J) -> R {
    let u = if a.has("random_seed") { random_unitary(4, &mut Rng::new(a.u_max("random_seed", 1, u32::MAX as usize)? as u64)) } else if a.has("circuit") { let q = crate::ops_sim::circuit_of(a)?; if q.n != 2 { return Err("the circuit needs exactly two qubits".into()); } unitary(&q)? } else { crate::qinfo::matrix(a.get("matrix").ok_or("'matrix', 'circuit' or 'random_seed' is required")?)? };
    let k = kak(&u, a.u_max("max_cx", 3, 3)?)?;
    let v = unitary(&k.circuit)?;
    let exact = compile::phase_diff(&v, &u).1;
    Ok(obj! {"coordinates" => k.coords.to_vec(), "entangling_gates" => k.entanglers, "circuit" => k.circuit.to_json(), "error" => exact, "average_gate_fidelity" => fidelity(&u, &v), "exact" => exact < 1e-7, "after" => shape(&k.circuit)})
}
pub fn random_unitary(n: usize, rng: &mut Rng) -> Mat { let mut cols: Vec<Vec<C>> = vec![]; while cols.len() < n { let mut v: Vec<C> = (0..n).map(|_| c(rng.normal(), rng.normal())).collect(); for _ in 0..2 { for u in &cols { let d = crate::num::dot(u, &v); for (x, y) in v.iter_mut().zip(u) { *x = *x - d * *y; } } } crate::num::normalize(&mut v); cols.push(v); } let mut m = Mat::zeros(n, n); for (j, v) in cols.iter().enumerate() { for (i, x) in v.iter().enumerate() { m.set(i, j, *x); } } m }

// ── Clifford and linear reversible synthesis ────────────────────────────────
#[derive(Clone, PartialEq)]
struct Pl { x: Vec<bool>, z: Vec<bool>, neg: bool }
fn conj_gate(p: &mut Pl, g: &Gate) -> R<()> {
    let q = g.qubits[0];
    match g.name.as_str() {
        "id" | "barrier" => {}
        "h" => { p.neg ^= p.x[q] && p.z[q]; let t = p.x[q]; p.x[q] = p.z[q]; p.z[q] = t; }
        "s" => { p.neg ^= p.x[q] && p.z[q]; p.z[q] ^= p.x[q]; }
        "sdg" => { p.neg ^= p.x[q] && !p.z[q]; p.z[q] ^= p.x[q]; }
        "x" => p.neg ^= p.z[q], "z" => p.neg ^= p.x[q], "y" => p.neg ^= p.x[q] ^ p.z[q],
        "sx" => { for n in ["h", "s", "h"] { conj_gate(p, &Gate::new(n, &[q]))?; } }
        "sxdg" => { for n in ["h", "sdg", "h"] { conj_gate(p, &Gate::new(n, &[q]))?; } }
        "cx" => { let t = g.qubits[1]; p.neg ^= p.x[q] && p.z[t] && (p.x[t] == p.z[q]); p.x[t] ^= p.x[q]; p.z[q] ^= p.z[t]; }
        "cz" => { let t = g.qubits[1]; for h in [Gate::new("h", &[t]), Gate::new("cx", &[q, t]), Gate::new("h", &[t])] { conj_gate(p, &h)?; } }
        "cy" => { let t = g.qubits[1]; for h in [Gate::new("sdg", &[t]), Gate::new("cx", &[q, t]), Gate::new("s", &[t])] { conj_gate(p, &h)?; } }
        "swap" => { let t = g.qubits[1]; p.x.swap(q, t); p.z.swap(q, t); }
        o => return Err(format!("'{o}' is not a Clifford gate this pass accepts")),
    }
    Ok(())
}
/// Images of X_q and Z_q under U·P·U†.
fn tableau(circ: &Circuit) -> R<Vec<Pl>> { let n = circ.n; let mut t = vec![]; for z in [false, true] { for q in 0..n { let mut p = Pl { x: vec![false; n], z: vec![false; n], neg: false }; if z { p.z[q] = true; } else { p.x[q] = true; } for g in &circ.ops { conj_gate(&mut p, g)?; } t.push(p); } } Ok(t) }
fn synth_clifford(circ: &Circuit) -> R<Circuit> {
    let n = circ.n;
    let mut t = tableau(circ)?;
    let mut done: Vec<Gate> = vec![];
    fn step(t: &mut [Pl], done: &mut Vec<Gate>, g: Gate) -> R<()> { for p in t.iter_mut() { conj_gate(p, &g)?; } done.push(g); Ok(()) }
    for q in 0..n {
        // reduce the image of X_q to X_q
        for k in q..n { match (t[q].x[k], t[q].z[k]) { (true, true) => step(&mut t, &mut done, Gate::new("s", &[k]))?, (false, true) => step(&mut t, &mut done, Gate::new("h", &[k]))?, _ => {} } }
        if !t[q].x[q] { let k = (q + 1..n).find(|k| t[q].x[*k]).ok_or("the tableau is not invertible")?; step(&mut t, &mut done, Gate::new("cx", &[k, q]))?; }
        for k in q + 1..n { if t[q].x[k] { step(&mut t, &mut done, Gate::new("cx", &[q, k]))?; } }
        // now the image of Z_q, which anticommutes with X_q, to Z_q
        if t[n + q].x[q] { step(&mut t, &mut done, Gate::new("h", &[q]))?; for (a, b) in [("s", q)] { step(&mut t, &mut done, Gate::new(a, &[b]))?; } step(&mut t, &mut done, Gate::new("h", &[q]))?; }
        for k in q + 1..n { match (t[n + q].x[k], t[n + q].z[k]) { (true, true) => { step(&mut t, &mut done, Gate::new("s", &[k]))?; step(&mut t, &mut done, Gate::new("h", &[k]))?; } (true, false) => step(&mut t, &mut done, Gate::new("h", &[k]))?, _ => {} } }
        for k in q + 1..n { if t[n + q].z[k] { step(&mut t, &mut done, Gate::new("cx", &[k, q]))?; } }
        if t[q].neg { step(&mut t, &mut done, Gate::new("z", &[q]))?; }
        if t[n + q].neg { step(&mut t, &mut done, Gate::new("x", &[q]))?; }
    }
    let g = Circuit { n, ncl: 0, phase: 0.0, ops: done };
    Ok(compile::cancel(&g.inverse()?))
}
fn op_clifford(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 200 { return Err("up to 200 qubits".into()); }
    let t = Instant::now();
    let s = synth_clifford(&q)?;
    let ms = t.elapsed().as_secs_f64() * 1e3;
    let same = tableau(&q)?.iter().zip(&tableau(&s)?).all(|(x, y)| x == y);
    if !same { return Err("the emitted circuit has a different tableau".into()); }
    let keep = cx_count(&s) < cx_count(&q) || cx_count(&s) == cx_count(&q) && s.ops.len() < q.ops.len();
    Ok(obj! {"tableau_equal" => same, "before" => shape(&q), "after" => shape(&s), "circuit" => if keep { s.to_json() } else { q.to_json() }, "used" => if keep { "synthesised circuit" } else { "original circuit; it was already cheaper" }, "ms" => ms, "note" => "equal up to a global phase"})
}
/// CX-only circuits as binary matrices, resynthesised in blocks (Patel, Markov and Hayes).
fn linear_map(q: &Circuit) -> R<Vec<u128>> { let mut m: Vec<u128> = (0..q.n).map(|i| 1 << i).collect(); for g in &q.ops { match g.name.as_str() { "cx" => m[g.qubits[1]] ^= m[g.qubits[0]], "swap" => m.swap(g.qubits[0], g.qubits[1]), "id" | "barrier" => {} o => return Err(format!("'{o}' is not a linear reversible gate")) } } Ok(m) }
fn pmh(m: &[u128], n: usize, w: usize) -> Vec<(usize, usize)> {
    let lower = |m: &mut Vec<u128>| -> Vec<(usize, usize)> { let mut out = vec![]; for s in (0..n).step_by(w) { let mask = ((1u128 << w.min(n - s)) - 1) << s; let mut seen: HashMap<u128, usize> = HashMap::new(); for r in s..n { let p = m[r] & mask; if p == 0 { continue; } if let Some(&f) = seen.get(&p) { m[r] ^= m[f]; out.push((f, r)); } else { seen.insert(p, r); } } for k in s..(s + w).min(n) { if m[k] >> k & 1 == 0 { if let Some(r) = (k + 1..n).find(|r| m[*r] >> k & 1 == 1) { m[k] ^= m[r]; out.push((r, k)); } } for r in k + 1..n { if m[r] >> k & 1 == 1 { m[r] ^= m[k]; out.push((k, r)); } } } } out };
    let mut a = m.to_vec();
    let l = lower(&mut a);
    let mut t: Vec<u128> = (0..n).map(|i| (0..n).filter(|j| a[*j] >> i & 1 == 1).map(|j| 1u128 << j).sum()).collect();
    let u = lower(&mut t);
    // m = L⁻¹·Uᵀ: transposed steps swap control and target
    let mut seq: Vec<(usize, usize)> = u.into_iter().map(|(c, t)| (t, c)).collect();
    seq.extend(l.into_iter().rev());
    seq
}
fn op_linear(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 100 { return Err("up to 100 qubits".into()); }
    let m = linear_map(&q)?;
    let mut best: Option<(usize, Circuit)> = None;
    for w in 1..=5 { let mut s = Circuit::new(q.n); for (x, y) in pmh(&m, q.n, w) { s.g("cx", &[x, y]); } if linear_map(&s)? == m && best.as_ref().is_none_or(|b| s.ops.len() < b.1.ops.len()) { best = Some((w, s)); } }
    let (w, s) = best.ok_or("synthesis failed its check")?;
    let keep = cx_count(&s) < cx_count(&q);
    Ok(obj! {"map_equal" => true, "block_size" => w, "cx_before" => cx_count(&q), "cx_synthesised" => cx_count(&s), "circuit" => if keep { s.to_json() } else { q.to_json() }, "used" => if keep { "synthesised" } else { "original" }})
}

// ── exact outcomes of circuits with measurement and feedback ────────────────
/// Probability of every classical register value, by following each measurement branch.
pub fn outcomes(circ: &Circuit) -> R<BTreeMap<u64, f64>> {
    if circ.n > 14 || circ.ncl > 60 { return Err("exact branching covers 14 qubits".into()); }
    let mut st: Vec<(Vec<C>, u64)> = vec![(sim::zero_state(circ.n)?, 0)];
    for g in &circ.ops {
        if g.name == "barrier" || g.name == "delay" { continue; }
        let mut next: Vec<(Vec<C>, u64)> = vec![];
        for (mut s, b) in st {
            if let Some((bits, v)) = &g.cond { if bits.iter().enumerate().fold(0u64, |x, (i, k)| x | (b >> k & 1) << i) != *v { next.push((s, b)); continue; } }
            match g.name.as_str() {
                "measure" | "reset" => { let q = g.qubits[0]; for o in 0..2u8 { let mut t: Vec<C> = s.iter().enumerate().map(|(i, z)| if (i >> q & 1) as u8 == o { *z } else { ZERO }).collect(); if t.iter().map(|z| z.norm2()).sum::<f64>() < 1e-14 { continue; } if g.name == "reset" { if o == 1 { sim::apply_gate(&mut t, &Gate::new("x", &[q]))?; } next.push((t, b)); } else { let k = *g.clbits.first().ok_or("a measurement needs a classical bit")?; next.push((t, b & !(1 << k) | u64::from(o) << k)); } } }
                _ => { sim::apply_gate(&mut s, g)?; next.push((s, b)); }
            }
        }
        if next.len() > 4096 { return Err("more than 4096 branches".into()); }
        st = next;
    }
    let mut out = BTreeMap::new();
    for (s, b) in st { *out.entry(b).or_insert(0.0) += s.iter().map(|z| z.norm2()).sum::<f64>(); }
    Ok(out)
}
fn distance(a: &BTreeMap<u64, f64>, b: &BTreeMap<u64, f64>) -> f64 { a.keys().chain(b.keys()).collect::<std::collections::BTreeSet<_>>().iter().map(|k| (a.get(k).unwrap_or(&0.0) - b.get(k).unwrap_or(&0.0)).abs()).sum::<f64>() / 2.0 }
fn dynamic(q: &Circuit) -> bool { q.ops.iter().enumerate().any(|(i, g)| g.cond.is_some() || g.name == "reset" || g.name == "measure" && q.ops[i + 1..].iter().any(|h| h.name != "barrier" && h.qubits.contains(&g.qubits[0]))) }
/// Remove work that no recorded bit can notice. Refused when the final quantum state is an output.
fn measurement_aware(q: &Circuit) -> Circuit {
    let mut out = q.clone();
    loop {
        let before = out.ops.len();
        let mut i = out.ops.len();
        while i > 0 {
            i -= 1;
            let g = out.ops[i].clone();
            if !g.is_unitary() { continue; }
            let later = |x: usize| out.ops[i + 1..].iter().find(|h| h.name != "barrier" && h.qubits.contains(&x));
            let unread = g.qubits.iter().all(|x| later(*x).is_none());
            // a diagonal gate directly before measurements of all its qubits changes no probability
            let diag = matches!(g.name.as_str(), "z" | "s" | "sdg" | "t" | "tdg" | "rz" | "p" | "cz" | "cp" | "crz" | "rzz") && g.qubits.iter().all(|x| later(*x).is_some_and(|h| h.name == "measure" && h.cond.is_none()));
            if unread || diag { out.ops.remove(i); }
        }
        if out.ops.len() == before { return out; }
    }
}

// ── pass pipelines, rewrite plugins and protected regions ───────────────────
struct Rule { name: String, from: Vec<Gate>, to: Vec<Gate>, n: usize }
fn builtin_rules() -> Vec<Rule> {
    let g = |v: &[(&str, &[usize])]| v.iter().map(|(n, q)| Gate::new(n, q)).collect::<Vec<_>>();
    [("h-x-h", 1, g(&[("h", &[0]), ("x", &[0]), ("h", &[0])]), g(&[("z", &[0])])), ("h-z-h", 1, g(&[("h", &[0]), ("z", &[0]), ("h", &[0])]), g(&[("x", &[0])])), ("t-t", 1, g(&[("t", &[0]), ("t", &[0])]), g(&[("s", &[0])])), ("s-s", 1, g(&[("s", &[0]), ("s", &[0])]), g(&[("z", &[0])])),
        ("cx-reverse", 2, g(&[("h", &[0]), ("h", &[1]), ("cx", &[0, 1]), ("h", &[0]), ("h", &[1])]), g(&[("cx", &[1, 0])])), ("swap", 2, g(&[("cx", &[0, 1]), ("cx", &[1, 0]), ("cx", &[0, 1])]), g(&[("swap", &[0, 1])])), ("cz", 2, g(&[("h", &[1]), ("cx", &[0, 1]), ("h", &[1])]), g(&[("cz", &[0, 1])])), ("cx-cx", 2, g(&[("cx", &[0, 1]), ("cx", &[0, 1])]), vec![]),
        ("cx-fan", 3, g(&[("cx", &[0, 1]), ("cx", &[1, 2]), ("cx", &[0, 1])]), g(&[("cx", &[0, 2]), ("cx", &[1, 2])]))].into_iter().map(|(n, k, a, b)| Rule { name: n.into(), n: k, from: a, to: b }).collect()
}
/// A rule is accepted only when both sides are the same operator; the phase difference is kept.
fn check_rule(r: &Rule) -> R<f64> {
    if r.n == 0 || r.n > 4 || r.from.is_empty() || r.from.len() > 12 { return Err(format!("rule '{}' covers 1 to 4 qubits and 1 to 12 gates", r.name)); }
    let u = |v: &[Gate]| unitary(&Circuit { n: r.n, ncl: 0, phase: 0.0, ops: v.to_vec() });
    let (p, e) = compile::phase_diff(&u(&r.to)?, &u(&r.from)?);
    if e > 1e-9 { return Err(format!("rule '{}' changes the operator (error {e:.1e}); it was not installed", r.name)); }
    Ok(p)
}
fn apply_rule(q: &mut Circuit, r: &Rule, phase: f64) -> usize {
    let mut hits = 0;
    let mut i = 0;
    'next: while i < q.ops.len() {
        let mut map: Vec<Option<usize>> = vec![None; r.n];
        let mut at = vec![];
        let mut j = i;
        for want in &r.from {
            loop {
                let Some(g) = q.ops.get(j) else { i += 1; continue 'next; };
                if g.name == want.name && g.cond.is_none() && g.matrix.is_none() && g.params.len() == want.params.len() && g.params.iter().zip(&want.params).all(|(a, b)| (a - b).abs() < 1e-12) && g.qubits.len() == want.qubits.len() && g.qubits.iter().zip(&want.qubits).all(|(a, b)| map[*b].map_or(!map.contains(&Some(*a)), |m| m == *a)) {
                    for (a, b) in g.qubits.iter().zip(&want.qubits) { map[*b] = Some(*a); }
                    at.push(j); j += 1; break;
                }
                // unrelated gates may sit in between, but only on qubits the pattern never uses
                if at.is_empty() || g.name == "barrier" || g.qubits.iter().any(|x| map.contains(&Some(*x))) || j > i + 60 { i += 1; continue 'next; }
                j += 1;
            }
        }
        // skipped gates must not touch any qubit of the finished match
        let used: Vec<usize> = map.iter().flatten().copied().collect();
        if (at[0]..=at[at.len() - 1]).any(|k| !at.contains(&k) && q.ops[k].qubits.iter().any(|x| used.contains(x))) { i += 1; continue; }
        let new: Vec<Gate> = r.to.iter().map(|g| { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|x| map[*x].unwrap_or(0)).collect(); h }).collect();
        for k in at.iter().rev() { q.ops.remove(*k); }
        for (k, g) in new.into_iter().enumerate() { q.ops.insert(at[0] + k, g); }
        q.phase += phase;
        hits += 1;
        i = i.saturating_sub(4);
    }
    hits
}
/// Merge runs of gates on one pair of qubits and rebuild them with the fewest CX.
fn resynth_2q(q: &Circuit) -> R<Circuit> {
    let mut out = Circuit { ops: vec![], ..q.clone() };
    let mut open: Vec<(Vec<usize>, Vec<Gate>)> = vec![];
    fn flush(b: (Vec<usize>, Vec<Gate>), out: &mut Circuit) -> R<()> {
        let two = b.1.iter().filter(|g| g.qubits.len() == 2).count();
        if two < 2 { out.ops.extend(b.1); return Ok(()); }
        let small = Circuit { n: 2, ncl: 0, phase: 0.0, ops: b.1.iter().map(|g| { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|x| usize::from(*x == b.0[1])).collect(); h }).collect() };
        let k = kak(&unitary(&small)?, 3)?;
        if k.entanglers < cx_count(&small) { out.phase += k.circuit.phase; out.ops.extend(k.circuit.ops.into_iter().map(|mut g| { g.qubits = g.qubits.iter().map(|x| b.0[*x]).collect(); g })); } else { out.ops.extend(b.1); }
        Ok(())
    }
    for g in &q.ops {
        let plain = g.is_unitary() && g.cond.is_none() && g.qubits.len() <= 2;
        let hit: Vec<usize> = (0..open.len()).filter(|i| open[*i].0.iter().any(|x| g.qubits.contains(x))).collect();
        if plain && hit.len() == 1 && g.qubits.iter().all(|x| open[hit[0]].0.contains(x)) { open[hit[0]].1.push(g.clone()); continue; }
        if plain && g.qubits.len() == 2 && hit.iter().all(|i| open[*i].0.len() == 1) { let mut v = vec![]; for i in hit.iter().rev() { v.splice(0..0, open.remove(*i).1); } v.push(g.clone()); open.push((g.qubits.clone(), v)); continue; }
        if plain && g.qubits.len() == 1 && hit.is_empty() { open.push((g.qubits.clone(), vec![g.clone()])); continue; }
        for i in hit.iter().rev() { flush(open.remove(*i), &mut out)?; }
        if g.name == "barrier" || !plain && g.qubits.is_empty() { for b in std::mem::take(&mut open) { flush(b, &mut out)?; } }
        if plain { open.push((g.qubits.clone(), vec![g.clone()])); if g.qubits.len() > 2 { let b = open.pop().ok_or("block")?; out.ops.extend(b.1); } } else { out.ops.push(g.clone()); }
    }
    for b in open { flush(b, &mut out)?; }
    Ok(out)
}
const PASSES: &[(&str, &[&str])] = &[("cancel", &[]), ("fuse_1q", &[]), ("phase_fold", &[]), ("resynthesize_2q", &[]), ("templates", &["rules"]), ("linear", &[]), ("optimize", &["level"]), ("translate", &["basis"]), ("measurement_aware", &["keeps_state"])];
fn gates_of(j: &J, n: usize) -> R<Vec<Gate>> { Ok(Circuit::from_json(&obj! {"qubits" => n, "ops" => j.clone()}, None)?.ops) }
fn run_pass(q: &Circuit, name: &str, p: &J, plugins: &[(Rule, f64)]) -> R<(Circuit, String)> {
    Ok(match name {
        "cancel" => (compile::cancel(q), String::new()), "fuse_1q" => (compile::fuse_1q(q)?, String::new()), "phase_fold" => (compile::phase_fold(q)?, String::new()), "resynthesize_2q" => (resynth_2q(q)?, String::new()),
        "optimize" => (compile::optimize(q, p.u_max("level", 2, 3)?, &mut vec![])?, String::new()), "translate" => (compile::translate(q, p.s_or("basis", "ibm"))?, String::new()),
        "linear" => {
            // maximal runs of CX gates become binary matrices
            let mut out = Circuit { ops: vec![], ..q.clone() };
            let mut run: Vec<Gate> = vec![];
            let end = |run: &mut Vec<Gate>, out: &mut Circuit| -> R<()> { if run.len() > 2 { let c = Circuit { n: q.n, ncl: 0, phase: 0.0, ops: run.clone() }; if q.n <= 100 { let m = linear_map(&c)?; let best = (1..=4).map(|w| pmh(&m, q.n, w)).min_by_key(Vec::len).unwrap_or_default(); if best.len() < run.len() { let mut s = Circuit::new(q.n); for (x, y) in best { s.g("cx", &[x, y]); } if linear_map(&s)? == m { *run = s.ops; } } } } out.ops.append(run); Ok(()) };
            for g in &q.ops { if g.name == "cx" && g.cond.is_none() { run.push(g.clone()); } else { end(&mut run, &mut out)?; out.ops.push(g.clone()); } }
            end(&mut run, &mut out)?;
            (out, String::new())
        }
        "templates" => { let mut out = q.clone(); let mut note = vec![]; let b: Vec<(Rule, f64)> = builtin_rules().into_iter().map(|r| check_rule(&r).map(|p| (r, p))).collect::<R<_>>()?; let want = p.get("rules").and_then(J::as_arr).map(|v| v.iter().filter_map(J::as_str).map(String::from).collect::<Vec<_>>()); if let Some(w) = &want { if let Some(x) = w.iter().find(|x| !b.iter().chain(plugins).any(|r| r.0.name == **x)) { return Err(format!("unknown rule '{x}'")); } } for (r, ph) in b.iter().chain(plugins) { if want.as_ref().is_none_or(|w| w.contains(&r.name)) { let h = apply_rule(&mut out, r, *ph); if h > 0 { note.push(format!("{} ×{h}", r.name)); } } } (out, note.join(", ")) }
        "measurement_aware" => { if p.b_or("keeps_state", false) { return Err("measurement-aware removal is refused while the final quantum state is an output".into()); } if !q.ops.iter().any(|g| g.name == "measure") { return Err("measurement-aware removal needs measurements; without them the state is the output".into()); } (measurement_aware(q), String::new()) }
        _ => { let (r, ph) = plugins.iter().find(|r| r.0.name == name).ok_or_else(|| format!("unknown pass '{name}'; passes: {}", PASSES.iter().map(|x| x.0).collect::<Vec<_>>().join(", ")))?; let mut out = q.clone(); let h = apply_rule(&mut out, r, *ph); (out, format!("{h} hit(s)")) }
    })
}
fn same_result(a: &Circuit, b: &Circuit) -> R<(bool, &'static str)> {
    if a.ops.iter().any(|g| !g.is_unitary() && g.name != "barrier" || g.cond.is_some()) { if a.n > 12 { return Ok((true, "not checked: too wide for exact branching")); } return Ok((distance(&outcomes(a)?, &outcomes(b)?) < 1e-9, "exact outcome distribution")); }
    if a.n <= 9 { let e = equivalent(a, b)?; return Ok((e.0, "operator up to global phase")); }
    Ok((true, "not checked: too wide"))
}
fn pass_pipeline(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let mut plugins = vec![];
    for r in a.get("plugins").and_then(J::as_arr).unwrap_or(&[]) { let name = r.s("name")?.to_string(); if PASSES.iter().any(|p| p.0 == name) || builtin_rules().iter().any(|p| p.name == name) { return Err(format!("plugin '{name}' would replace a built-in pass")); } let n = r.u_max("qubits", 1, 4)?; let r = Rule { from: gates_of(r.get("pattern").ok_or("'pattern' is required")?, n)?, to: gates_of(r.get("replace").ok_or("'replace' is required")?, n)?, name, n }; let p = check_rule(&r)?; plugins.push((r, p)); }
    let mut steps = vec![];
    for s in a.arr("passes")? {
        let (name, p) = match s { J::Str(n) => (n.clone(), J::Obj(vec![])), J::Obj(_) => (s.s("name")?.to_string(), s.clone()), _ => return Err("a pass is a name or an object with 'name'".into()) };
        let known = PASSES.iter().find(|x| x.0 == name);
        if known.is_none() && !plugins.iter().any(|r| r.0.name == name) { return Err(format!("unknown pass '{name}'; passes: {}", PASSES.iter().map(|x| x.0).collect::<Vec<_>>().join(", "))); }
        for (k, _) in p.as_obj().unwrap_or(&[]) { if k != "name" && !known.is_some_and(|x| x.1.contains(&k.as_str())) { return Err(format!("pass '{name}' has no parameter '{k}'")); } }
        steps.push((name, p));
    }
    // a protected region is copied gate for gate; passes work on either side of it
    let protect: Vec<(usize, usize)> = a.get("protect").and_then(J::as_arr).unwrap_or(&[]).iter().map(|r| { let v: Vec<f64> = r.as_arr().unwrap_or(&[]).iter().filter_map(J::as_f64).collect(); if v.len() == 2 && v[0] >= 0.0 && v[0] < v[1] && v[1] as usize <= q.ops.len() { Ok((v[0] as usize, v[1] as usize)) } else { Err("a protected region is [first, end) within the circuit".to_string()) } }).collect::<R<_>>()?;
    if protect.windows(2).any(|w| w[0].1 > w[1].0) { return Err("protected regions must be ordered and separate".into()); }
    if let Some(n) = a.get("native_gates").and_then(J::as_arr) { for (s, e) in &protect { if let Some(g) = q.ops[*s..*e].iter().find(|g| g.is_unitary() && !n.iter().any(|x| x.as_str() == Some(&g.name))) { return Err(format!("the protected region uses '{}', which the target does not have", g.name)); } } }
    let mut parts: Vec<(bool, Vec<Gate>)> = vec![];
    let mut at = 0;
    for (s, e) in &protect { parts.push((false, q.ops[at..*s].to_vec())); parts.push((true, q.ops[*s..*e].to_vec())); at = *e; }
    parts.push((false, q.ops[at..].to_vec()));
    let mut phase = q.phase;
    let mut trace = vec![];
    let whole = |parts: &[(bool, Vec<Gate>)], phase: f64| Circuit { n: q.n, ncl: q.ncl, phase, ops: parts.iter().flat_map(|p| p.1.clone()).collect() };
    let mut cur = q.clone();
    for (name, p) in &steps {
        let t = Instant::now();
        let mut notes = vec![];
        let last = parts.len() - 1;
        for (i, part) in parts.iter_mut().enumerate() { if part.0 || part.1.is_empty() || name == "measurement_aware" && i != last { continue; } let (o, n) = run_pass(&Circuit { n: q.n, ncl: q.ncl, phase: 0.0, ops: std::mem::take(&mut part.1) }, name, p, &plugins)?; phase += o.phase; part.1 = o.ops; if !n.is_empty() { notes.push(n); } }
        let next = whole(&parts, phase);
        let (ok, how) = same_result(&cur, &next)?;
        if !ok { return Err(format!("pass '{name}' changed the result ({how}); the pipeline was stopped")); }
        trace.push(obj! {"pass" => name.as_str(), "after" => shape(&next), "check" => how, "note" => notes.join("; "), "ms" => t.elapsed().as_secs_f64() * 1e3});
        cur = next;
    }
    Ok(obj! {"circuit" => cur.to_json(), "before" => shape(&q), "after" => shape(&cur), "passes" => J::Arr(trace), "protected_gates" => protect.iter().map(|x| x.1 - x.0).sum::<usize>(), "plugins_verified" => plugins.len()})
}

// ── layouts ─────────────────────────────────────────────────────────────────
struct Device { n: usize, edges: Vec<(usize, usize)>, err: Vec<Option<f64>>, read: Vec<Option<f64>> }
fn device(a: &J, n: usize) -> R<Device> {
    let m = a.u_max("device_qubits", n, 64)?.max(n);
    let edges: Vec<(usize, usize)> = if a.has("edges") { a.rows("edges")?.iter().map(|r| if r.len() == 2 && r.iter().all(|x| *x >= 0.0 && (*x as usize) < m) { Ok((r[0] as usize, r[1] as usize)) } else { Err("edges are pairs of device qubits".to_string()) }).collect::<R<_>>()? } else { compile::topology(a.s_or("topology", "line"), m)? };
    let prob = |v: &J| v.as_f64().filter(|x| (0.0..1.0).contains(x)).ok_or("calibration errors lie between 0 and 1".to_string());
    let mut err = vec![None; edges.len()];
    let mut read = vec![None; m];
    for e in a.get("edge_errors").and_then(J::as_arr).unwrap_or(&[]) { let v = e.as_arr().filter(|v| v.len() == 3).ok_or("an edge error is [a, b, error]")?; let (x, y) = (v[0].as_f64().unwrap_or(-1.0), v[1].as_f64().unwrap_or(-1.0)); let k = edges.iter().position(|(p, q)| (*p as f64, *q as f64) == (x, y) || (*q as f64, *p as f64) == (x, y)).ok_or_else(|| format!("no link between {x} and {y}"))?; err[k] = Some(prob(&v[2])?); }
    for (i, e) in a.get("readout_errors").and_then(J::as_arr).unwrap_or(&[]).iter().enumerate() { if i < m { read[i] = Some(prob(e)?); } }
    Ok(Device { n: m, edges, err, read })
}
fn log_cost(d: &Device, c: &Circuit, measured: &[usize], default: f64) -> f64 { let e = |a: usize, b: usize| d.edges.iter().position(|x| *x == (a, b) || *x == (b, a)).and_then(|k| d.err[k]).unwrap_or(default); c.ops.iter().filter(|g| g.is_unitary() && g.qubits.len() == 2).map(|g| -(1.0 - e(g.qubits[0], g.qubits[1])).ln() * if g.name == "swap" { 3.0 } else { 1.0 }).sum::<f64>() + measured.iter().map(|q| -(1.0 - d.read[*q].unwrap_or(0.0)).ln()).sum::<f64>() }
fn layout_study(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let d = device(a, q.n)?;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let known: Vec<f64> = d.err.iter().flatten().copied().collect();
    let default = if known.is_empty() { 0.01 } else { known.iter().sum::<f64>() / known.len() as f64 };
    let fwd = |l: Option<Vec<usize>>| compile::route(&q, d.n, &d.edges, l, 8, false);
    let mut back = Circuit { ops: q.ops.iter().filter(|g| g.is_unitary()).rev().cloned().collect(), ..q.clone() };
    back.ncl = 0;
    let sabre = |mut l: Vec<usize>| -> R<compile::Routed> { let mut best = fwd(Some(l.clone()))?; for _ in 0..3 { let f = fwd(Some(l.clone()))?; let b = compile::route(&back, d.n, &d.edges, Some(f.final_layout.clone()), 8, false)?; if f.swaps < best.swaps { best = f; } l = b.final_layout; } let f = fwd(Some(l))?; Ok(if f.swaps < best.swaps { f } else { best }) };
    let trivial: Vec<usize> = (0..q.n).collect();
    let mut rows = vec![("trivial", fwd(Some(trivial.clone()))?), ("interaction_graph", fwd(None)?)];
    let mut starts = vec![trivial, rows[1].1.initial.clone()];
    for _ in 0..6 { let mut p: Vec<usize> = (0..d.n).collect(); for i in (1..p.len()).rev() { p.swap(i, rng.below(i + 1)); } starts.push(p[..q.n].to_vec()); }
    let runs: Vec<compile::Routed> = starts.iter().cloned().map(&sabre).collect::<R<_>>()?;
    let best = (0..runs.len()).min_by_key(|i| runs[*i].swaps).unwrap_or(0);
    // calibration-aware: hill climbing over placements by estimated success
    let cost = |r: &compile::Routed| log_cost(&d, &r.circuit, &r.final_layout, default);
    let mut cal = runs[best].initial.clone();
    let mut cc = cost(&fwd(Some(cal.clone()))?);
    for (_, r) in &rows { let x = cost(r); if x < cc { cc = x; cal = r.initial.clone(); } }
    // placements grown from every device qubit, with distance measured in link error
    let mut far = vec![vec![f64::INFINITY; d.n]; d.n];
    for (k, (x, y)) in d.edges.iter().enumerate() { let w = -(1.0 - d.err[k].unwrap_or(default)).ln() + 1e-6; far[*x][*y] = w; far[*y][*x] = w; }
    for k in 0..d.n { far[k][k] = 0.0; for i in 0..d.n { for j in 0..d.n { let v = far[i][k] + far[k][j]; if v < far[i][j] { far[i][j] = v; } } } }
    let mut pull = vec![vec![0.0; q.n]; q.n];
    for g in &q.ops { if g.is_unitary() && g.qubits.len() == 2 { pull[g.qubits[0]][g.qubits[1]] += 1.0; pull[g.qubits[1]][g.qubits[0]] += 1.0; } }
    for p in 0..d.n {
        let mut l = vec![usize::MAX; q.n];
        let first = (0..q.n).max_by(|x, y| pull[*x].iter().sum::<f64>().total_cmp(&pull[*y].iter().sum::<f64>())).unwrap_or(0);
        l[first] = p;
        for _ in 1..q.n {
            let near = |x: usize, l: &[usize]| (0..q.n).filter(|o| l[*o] != usize::MAX).map(|o| pull[x][o]).sum::<f64>();
            let Some(x) = (0..q.n).filter(|x| l[*x] == usize::MAX).max_by(|x, y| near(*x, &l).total_cmp(&near(*y, &l))) else { break };
            let price = |t: usize| (0..q.n).filter(|o| l[*o] != usize::MAX).map(|o| (pull[x][o] + 1e-3) * far[t][l[o]]).sum::<f64>();
            l[x] = (0..d.n).filter(|t| !l.contains(t)).min_by(|s, t| price(*s).total_cmp(&price(*t))).ok_or("no free device qubit")?;
        }
        let x = cost(&fwd(Some(l.clone()))?);
        if x < cc { cc = x; cal = l; }
    }
    for _ in 0..a.u_max("search_steps", 300, 3000)? { let mut l = cal.clone(); let i = rng.below(q.n); let t = rng.below(d.n); if let Some(j) = l.iter().position(|x| *x == t) { l.swap(i, j); } else { l[i] = t; } let x = cost(&fwd(Some(l.clone()))?); if x < cc { cc = x; cal = l; } }
    rows.push(("bidirectional", runs.into_iter().nth(best).ok_or("no layout")?));
    rows.push(("calibration_aware", fwd(Some(cal))?));
    let mut adj = vec![vec![]; d.n];
    for (x, y) in &d.edges { adj[*x].push(*y); adj[*y].push(*x); }
    let dist = compile::distances(d.n, &adj);
    let apart = |l: &[usize]| q.ops.iter().filter(|g| g.is_unitary() && g.qubits.len() == 2).map(|g| dist[l[g.qubits[0]]][l[g.qubits[1]]]).sum::<usize>();
    let small = d.n <= 8 && !dynamic(&q) && !q.ops.iter().any(|g| g.name == "measure");
    let mut out = vec![];
    for (n, r) in &rows { let ok = if small { Some(compile::routed_equivalent(&q, r)?) } else { None }; if ok == Some(false) { return Err(format!("layout '{n}' failed its check")); } let legal = r.circuit.ops.iter().all(|g| !g.is_unitary() || g.qubits.len() < 2 || d.edges.contains(&(g.qubits[0], g.qubits[1])) || d.edges.contains(&(g.qubits[1], g.qubits[0]))); out.push(obj! {"method" => *n, "swaps" => r.swaps, "distance_cost" => apart(&r.initial), "depth" => r.circuit.depth(), "estimated_success" => (-cost(r)).exp(), "initial_layout" => r.initial.clone(), "final_layout" => r.final_layout.clone(), "obeys_links" => legal, "verified" => ok}); }
    let pick = rows.iter().min_by(|x, y| cost(&x.1).total_cmp(&cost(&y.1))).ok_or("no layout")?;
    let missing = d.err.iter().filter(|e| e.is_none()).count();
    Ok(obj! {"methods" => J::Arr(out), "chosen" => pick.0, "circuit" => pick.1.circuit.to_json(), "links_without_calibration" => missing, "calibration_note" => if missing == 0 { "every link has a measured error".to_string() } else { format!("{missing} of {} links have no measured error; {default} was assumed for them", d.edges.len()) }, "regressions" => rows.iter().filter(|r| r.1.swaps > rows[0].1.swaps).map(|r| r.0).collect::<Vec<_>>(), "note" => "estimated success multiplies independent gate errors; it is a ranking aid, not a prediction"})
}
/// CX between qubits two links apart: swap and return, or a bridge through the middle.
fn remote_cx(a: &J) -> R {
    let dist = a.u_max("distance", 2, 6)?.max(2);
    let n = dist + 1;
    let mut want = Circuit::new(n);
    want.g("cx", &[0, dist]);
    let mut bridge = Circuit::new(n);
    // recursive ladder: 4(d−1) CX and no change of placement
    for _ in 0..2 { for i in (1..dist).rev() { bridge.g("cx", &[i, i + 1]); } bridge.g("cx", &[0, 1]); for i in 1..dist { bridge.g("cx", &[i, i + 1]); } bridge.g("cx", &[0, 1]); }
    let mut ladder = Circuit::new(n);
    for r in 0..2 { for i in r..dist - 1 { ladder.g("cx", &[i, i + 1]); } ladder.g("cx", &[dist - 1, dist]); for i in (r..dist - 1).rev() { ladder.g("cx", &[i, i + 1]); } }
    let mut back = Circuit::new(n);
    for i in 0..dist - 1 { back.g("swap", &[i, i + 1]); }
    back.g("cx", &[dist - 1, dist]);
    for i in (0..dist - 1).rev() { back.g("swap", &[i, i + 1]); }
    let mut rows = vec![];
    for (k, q) in [("bridge", &ladder), ("bridge_two_sided", &bridge), ("swap_and_return", &back)] { if equivalent(q, &want)?.0 { rows.push((k, cx_count(q), q.depth(), q.to_json())); } }
    let best = rows.iter().min_by_key(|r| (r.1, r.2)).ok_or("no verified construction")?;
    Ok(obj! {"distance" => dist, "options" => J::Arr(rows.iter().map(|r| obj! {"kind" => r.0, "cx" => r.1, "depth" => r.2, "keeps_placement" => true}).collect()), "swap_and_stay_cx" => 3 * (dist - 1) + 1, "best_without_moving" => best.0, "circuit" => best.3.clone(), "advice" => "a one-off remote CX is cheaper as a bridge when nearby gates do not profit from moving the qubits"})
}
/// Odd-even transposition: every round uses disjoint links.
fn parallel_swaps(a: &J) -> R {
    let p = a.uints("permutation")?;
    let n = p.len();
    if n < 2 || n > 200 || { let mut s = p.clone(); s.sort_unstable(); s != (0..n).collect::<Vec<_>>() } { return Err("'permutation' lists each position 0…n−1 once: item i moves to position p[i]".into()); }
    let ns = a.f_or("swap_ns", 900.0)?;
    let mut cur = p.clone();
    let mut layers: Vec<Vec<(usize, usize)>> = vec![];
    for r in 0..n + 1 { if cur.windows(2).all(|w| w[0] < w[1]) { break; } let l: Vec<(usize, usize)> = (r % 2..n - 1).step_by(2).filter(|i| cur[*i] > cur[i + 1]).map(|i| (i, i + 1)).collect(); for (x, y) in &l { cur.swap(*x, *y); } if !l.is_empty() { layers.push(l); } }
    let total: usize = layers.iter().map(Vec::len).sum();
    let ok = cur.windows(2).all(|w| w[0] < w[1]);
    let clash = layers.iter().any(|l| { let mut v: Vec<usize> = l.iter().flat_map(|x| [x.0, x.1]).collect(); let k = v.len(); v.sort_unstable(); v.dedup(); v.len() != k });
    Ok(obj! {"sorted" => ok, "layers" => J::Arr(layers.iter().map(|l| J::Arr(l.iter().map(|x| J::from(vec![x.0, x.1])).collect())).collect()), "swaps" => total, "depth" => layers.len(), "conflicts" => clash, "elapsed_ns" => layers.len() as f64 * ns, "sequential_ns" => total as f64 * ns})
}
/// Lower for a target profile and check the exact outcome distribution.
fn profile_lowering(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let profile = a.s_or("profile", "base");
    if !["base", "adaptive"].contains(&profile) { return Err("'profile' is base or adaptive".into()); }
    let uses = dynamic(&q);
    if profile == "base" && uses && !a.b_or("defer", false) { return Err("the base profile measures once at the end; this circuit measures or resets in the middle or uses feedback. Use the adaptive profile, or set defer to replace feedback with controlled gates.".into()); }
    let mut cur = q.clone();
    let mut how = "none".to_string();
    if profile == "base" && uses { let r = crate::call("defer_measurement", &obj! {"circuit" => q.to_json()})?; cur = Circuit::from_json(r.get("circuit").ok_or("defer returned no circuit")?, None)?; how = "feedback became controlled gates".into(); if dynamic(&cur) { return Err("the circuit still needs mid-circuit operations after deferral".into()); } }
    let low = compile::translate(&cur, a.s_or("basis", "ibm"))?;
    let mut routed = low.clone();
    let mut swaps = 0;
    if a.has("topology") || a.has("edges") { let d = device(a, q.n)?; let r = compile::route(&low, d.n, &d.edges, None, 8, false)?; swaps = r.swaps; routed = r.circuit; }
    let tv = distance(&outcomes(&q)?, &outcomes(&routed)?);
    if tv > 1e-9 { return Err(format!("lowering changed the outcome distribution by {tv:.2e}")); }
    Ok(obj! {"profile" => profile, "circuit" => routed.to_json(), "uses_mid_circuit" => dynamic(&routed), "change" => how, "swaps" => swaps, "outcome_distance" => tv, "outcomes" => J::Obj(outcomes(&routed)?.into_iter().map(|(k, v)| ((0..q.ncl).rev().map(|i| if k >> i & 1 == 1 { '1' } else { '0' }).collect::<String>(), J::from(v))).collect())})
}
/// Compile the same circuit several ways and rank by different goals.
fn rank_objectives(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let d = device(a, q.n)?;
    let known = d.err.iter().flatten().count();
    let mut cand: Vec<(String, Circuit)> = vec![];
    for level in 0..=3 { for look in [0, 8] { let o = compile::optimize(&q, level, &mut vec![])?; let r = compile::route(&o, d.n, &d.edges, None, look, false)?; let mut t = compile::translate(&r.circuit, a.s_or("basis", "ibm"))?; if level == 3 { t = compile::translate(&resynth_2q(&t)?, a.s_or("basis", "ibm"))?; } cand.push((format!("level {level}, lookahead {look}"), t)); } }
    let m: Vec<[f64; 5]> = cand.iter().map(|x| Ok([cx_count(&x.1) as f64, x.1.depth() as f64, t_count(&x.1) as f64, compile::schedule(&x.1, 35.0, 300.0, 700.0, 1.0, false, &[])?.1, log_cost(&d, &x.1, &[], 0.01)])).collect::<R<_>>()?;
    let names = ["two_qubit_gates", "depth", "t_count", "duration_ns", "estimated_log_error"];
    let w: Vec<f64> = names.iter().map(|n| a.get("weights").map_or(Ok(1.0), |v| v.f_or(n, 0.0))).collect::<R<_>>()?;
    let top: Vec<f64> = (0..5).map(|k| m.iter().map(|r| r[k]).fold(1e-12, f64::max)).collect();
    let score = |r: &[f64; 5]| (0..5).map(|k| w[k] * r[k] / top[k]).sum::<f64>();
    let best = |k: usize| (0..m.len()).min_by(|x, y| m[*x][k].total_cmp(&m[*y][k])).map(|i| cand[i].0.clone());
    let pareto: Vec<String> = (0..m.len()).filter(|i| !(0..m.len()).any(|j| (0..5).all(|k| m[j][k] <= m[*i][k]) && (0..5).any(|k| m[j][k] < m[*i][k]))).map(|i| cand[i].0.clone()).collect();
    let pick = (0..m.len()).min_by(|x, y| score(&m[*x]).total_cmp(&score(&m[*y]))).unwrap_or(0);
    Ok(obj! {"candidates" => J::Arr(cand.iter().zip(&m).map(|(c, r)| { let mut o = vec![("name".to_string(), J::from(c.0.as_str())), ("score".into(), J::from(score(r)))]; for (n, v) in names.iter().zip(r) { o.push((n.to_string(), J::from(*v))); } J::Obj(o) }).collect()), "best_by" => J::Obj(names.iter().enumerate().map(|(k, n)| (n.to_string(), J::from(best(k)))).collect()), "not_dominated" => pareto, "chosen" => cand[pick].0.clone(), "circuit" => cand[pick].1.to_json(), "measured_links" => known, "note" => if known == 0 { "no calibration was given; the error column assumes 1% per two-qubit gate and is not a fidelity" } else { "the error column multiplies independent gate errors and is not a measured fidelity" }})
}

// ── SAT ─────────────────────────────────────────────────────────────────────
#[derive(Default, Clone)]
struct Cnf { n: usize, c: Vec<Vec<i32>>, seen: HashMap<Vec<i32>, i32> }
impl Cnf {
    fn var(&mut self) -> i32 { self.n += 1; self.n as i32 }
    fn add(&mut self, v: &[i32]) { self.c.push(v.to_vec()); }
    fn xor(&mut self, a: i32, b: i32) -> i32 { let flip = (a < 0) != (b < 0); let (a, b) = (a.abs().min(b.abs()), a.abs().max(b.abs())); let key = vec![0, a, b]; if let Some(z) = self.seen.get(&key) { return if flip { -z } else { *z }; } let z = self.var(); self.seen.insert(key, z); self.add(&[-a, -b, -z]); self.add(&[a, b, -z]); self.add(&[a, -b, z]); self.add(&[-a, b, z]); if flip { -z } else { z } }
    fn and(&mut self, v: &[i32]) -> i32 { let mut v = v.to_vec(); v.sort_unstable(); v.dedup(); let mut key = vec![1]; key.extend(&v); if let Some(z) = self.seen.get(&key) { return *z; } let z = self.var(); self.seen.insert(key, z); for x in &v { self.add(&[*x, -z]); } let mut l: Vec<i32> = v.iter().map(|x| -x).collect(); l.push(z); self.add(&l); z }
    /// Unit propagation with watched clauses and backtracking; None means the step limit was reached.
    fn solve(&self, limit: usize) -> Option<Option<Vec<bool>>> {
        let mut val: Vec<i8> = vec![0; self.n + 1];
        let mut occ: Vec<Vec<usize>> = vec![vec![]; 2 * self.n + 2];
        let ix = |l: i32| (l.unsigned_abs() as usize) * 2 + usize::from(l < 0);
        let mut score = vec![0usize; self.n + 1];
        for (i, k) in self.c.iter().enumerate() { if k.is_empty() { return Some(None); } for l in k { occ[ix(*l)].push(i); score[l.unsigned_abs() as usize] += 1; } }
        let holds = |val: &[i8], l: i32| { let v = val[l.unsigned_abs() as usize]; if v == 0 { 0 } else if (v > 0) == (l > 0) { 1 } else { -1 } };
        let mut trail: Vec<i32> = vec![];
        let mut marks: Vec<(usize, i32, bool)> = vec![];
        let mut order: Vec<usize> = (1..=self.n).collect();
        order.sort_by_key(|v| std::cmp::Reverse(score[*v]));
        let mut head = 0;
        let mut steps = 0;
        for k in &self.c { if k.len() == 1 { match holds(&val, k[0]) { -1 => return Some(None), 0 => { val[k[0].unsigned_abs() as usize] = k[0].signum() as i8; trail.push(k[0]); } _ => {} } } }
        loop {
            let mut bad = false;
            'prop: while head < trail.len() { let l = trail[head]; head += 1; for &i in &occ[ix(-l)] { steps += 1; let mut free = 0; let mut last = 0; let mut sat = false; for &x in &self.c[i] { match holds(&val, x) { 1 => { sat = true; break; } 0 => { free += 1; last = x; if free > 1 { break; } } _ => {} } } if sat || free > 1 { continue; } if free == 0 { bad = true; break 'prop; } val[last.unsigned_abs() as usize] = last.signum() as i8; trail.push(last); } }
            if steps > limit { return None; }
            if bad {
                loop { let Some((m, l, flipped)) = marks.pop() else { return Some(None) }; for x in trail.drain(m..) { val[x.unsigned_abs() as usize] = 0; } head = m; if !flipped { marks.push((m, -l, true)); val[l.unsigned_abs() as usize] = (-l).signum() as i8; trail.push(-l); break; } }
            } else { match order.iter().find(|v| val[**v] == 0) { None => return Some(Some(val.iter().map(|v| *v > 0).collect())), Some(v) => { let l = *v as i32; marks.push((trail.len(), l, false)); val[*v] = 1; trail.push(l); } } }
        }
    }
}
/// Fewest CX gates for a linear map, proven by showing that one gate less is impossible.
fn sat_synthesis(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let n = q.n;
    if n > 4 { return Err("optimal search covers up to 4 qubits".into()); }
    let goal = linear_map(&q)?;
    let t = Instant::now();
    let budget = a.u_max("step_limit", 20_000_000, 200_000_000)?;
    let pairs: Vec<(usize, usize)> = (0..n).flat_map(|i| (0..n).filter(move |j| *j != i).map(move |j| (i, j))).collect();
    let mut tried = vec![];
    for k in 0..=a.u_max("max_gates", 9, 12)? {
        let mut f = Cnf::default();
        let mut state: Vec<Vec<i32>> = (0..n).map(|_| (0..n).map(|_| f.var()).collect()).collect();
        for (r, row) in state.clone().iter().enumerate() { for (j, v) in row.iter().enumerate() { f.add(&[if r == j { *v } else { -*v }]); } }
        let mut sel = vec![];
        for _ in 0..k {
            let s: Vec<i32> = pairs.iter().map(|_| f.var()).collect();
            f.add(&s);
            for i in 0..s.len() { for j in 0..i { f.add(&[-s[i], -s[j]]); } }
            let next: Vec<Vec<i32>> = (0..n).map(|_| (0..n).map(|_| f.var()).collect()).collect();
            for (p, (ct, tg)) in pairs.iter().enumerate() { for r in 0..n { for j in 0..n { let (o, m) = (state[r][j], next[r][j]); if r == *tg { let x = state[*ct][j]; f.add(&[-s[p], -o, -x, -m]); f.add(&[-s[p], o, x, -m]); f.add(&[-s[p], o, -x, m]); f.add(&[-s[p], -o, x, m]); } else { f.add(&[-s[p], -o, m]); f.add(&[-s[p], o, -m]); } } } }
            state = next; sel.push(s);
        }
        for (r, row) in state.iter().enumerate() { for (j, v) in row.iter().enumerate() { f.add(&[if goal[r] >> j & 1 == 1 { *v } else { -*v }]); } }
        match f.solve(budget) {
            None => return Ok(obj! {"status" => "step limit reached", "proven_lower_bound" => k, "ms" => t.elapsed().as_secs_f64() * 1e3}),
            Some(None) => tried.push(k),
            Some(Some(m)) => { let mut s = Circuit::new(n); for l in &sel { let p = l.iter().position(|v| m[*v as usize]).ok_or("the model names no gate")?; s.g("cx", &[pairs[p].0, pairs[p].1]); } if linear_map(&s)? != goal { return Err("the model failed its check".into()); } return Ok(obj! {"status" => "optimal", "cx_before" => cx_count(&q), "cx_optimal" => k, "impossible_with" => tried, "circuit" => s.to_json(), "variables" => f.n, "clauses" => f.c.len(), "ms" => t.elapsed().as_secs_f64() * 1e3}); }
        }
    }
    Ok(obj! {"status" => "needs more gates than allowed", "impossible_with" => tried})
}
/// Two reversible circuits are joined into one formula that is satisfiable exactly when they differ.
fn sat_equivalence(a: &J) -> R {
    let (x, y) = (Circuit::from_json(a.get("a").ok_or("'a' is required")?, None)?, Circuit::from_json(a.get("b").ok_or("'b' is required")?, None)?);
    if x.n != y.n || x.n > 64 { return Err("both circuits need the same width, up to 64 qubits".into()); }
    let mut f = Cnf::default();
    let inp: Vec<i32> = (0..x.n).map(|_| f.var()).collect();
    let mut run = |q: &Circuit| -> R<Vec<i32>> { let mut w = inp.clone(); for g in &q.ops { let k = g.qubits.len(); match g.name.as_str() { "id" | "barrier" => {} "x" => w[g.qubits[0]] = -w[g.qubits[0]], "cx" => w[g.qubits[1]] = f.xor(w[g.qubits[1]], w[g.qubits[0]]), "ccx" | "mcx" => { let c: Vec<i32> = g.qubits[..k - 1].iter().map(|i| w[*i]).collect(); let z = f.and(&c); w[g.qubits[k - 1]] = f.xor(w[g.qubits[k - 1]], z); } "swap" => w.swap(g.qubits[0], g.qubits[1]), o => return Err(format!("'{o}' is not a classical reversible gate; use 'equivalence' for it")) } } Ok(w) };
    let (p, q) = (run(&x)?, run(&y)?);
    let d: Vec<i32> = p.iter().zip(&q).filter(|(a, b)| a != b).map(|(a, b)| (*a, *b)).collect::<Vec<_>>().into_iter().map(|(a, b)| f.xor(a, b)).collect();
    let t = Instant::now();
    f.add(&d);
    let v = f.solve(a.u_max("step_limit", 20_000_000, 200_000_000)?);
    let ms = t.elapsed().as_secs_f64() * 1e3;
    Ok(match v { None => obj! {"status" => "undecided", "equivalent" => J::Null, "ms" => ms}, Some(None) => obj! {"status" => "equivalent", "equivalent" => true, "variables" => f.n, "clauses" => f.c.len(), "ms" => ms}, Some(Some(m)) => { let bits: Vec<bool> = inp.iter().map(|v| m[*v as usize]).collect(); let go = |q: &Circuit| { let mut s = bits.clone(); for g in &q.ops { let k = g.qubits.len(); match g.name.as_str() { "x" | "cx" | "ccx" | "mcx" => { if g.qubits[..k - 1].iter().all(|i| s[*i]) { s[g.qubits[k - 1]] ^= true; } } "swap" => s.swap(g.qubits[0], g.qubits[1]), _ => {} } } s.iter().rev().map(|b| if *b { '1' } else { '0' }).collect::<String>() }; let (ra, rb) = (go(&x), go(&y)); if ra == rb { return Err("the counterexample failed its check".into()); } obj! {"status" => "different", "equivalent" => false, "counterexample" => bits.iter().rev().map(|b| if *b { '1' } else { '0' }).collect::<String>(), "a_gives" => ra, "b_gives" => rb, "ms" => ms} } })
}

// ── reversible language ─────────────────────────────────────────────────────
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Ex { V(usize), K(bool), Not(Box<Ex>), And(Box<Ex>, Box<Ex>), Xor(Box<Ex>, Box<Ex>), Or(Box<Ex>, Box<Ex>) }
fn parse_ex(s: &str, env: &HashMap<String, Ex>) -> R<Ex> {
    let t: Vec<String> = { let mut v = vec![]; let mut w = String::new(); for ch in s.chars() { if ch.is_alphanumeric() || ch == '_' { w.push(ch); } else { if !w.is_empty() { v.push(std::mem::take(&mut w)); } if !ch.is_whitespace() { v.push(ch.to_string()); } } } if !w.is_empty() { v.push(w); } v };
    fn level(t: &[String], i: &mut usize, l: usize, env: &HashMap<String, Ex>, d: usize) -> R<Ex> {
        if d > 60 { return Err("the expression is nested too deeply".into()); }
        if l == 3 { let w = t.get(*i).ok_or("the expression ends early")?.clone(); *i += 1; return match w.as_str() { "!" => Ok(Ex::Not(Box::new(level(t, i, 3, env, d + 1)?))), "(" => { let e = level(t, i, 0, env, d + 1)?; if t.get(*i).map(String::as_str) != Some(")") { return Err("a ')' is missing".into()); } *i += 1; Ok(e) } "0" => Ok(Ex::K(false)), "1" => Ok(Ex::K(true)), _ => env.get(&w).cloned().ok_or_else(|| format!("'{w}' is not defined")) }; }
        let mut e = level(t, i, l + 1, env, d + 1)?;
        while t.get(*i).map(String::as_str) == Some(["|", "^", "&"][l]) { *i += 1; let r = level(t, i, l + 1, env, d + 1)?; e = match l { 0 => Ex::Or(Box::new(e), Box::new(r)), 1 => Ex::Xor(Box::new(e), Box::new(r)), _ => Ex::And(Box::new(e), Box::new(r)) }; }
        Ok(e)
    }
    let mut i = 0;
    let e = level(&t, &mut i, 0, env, 0)?;
    if i != t.len() { return Err(format!("unexpected '{}'", t[i])); }
    Ok(e)
}
fn eval_ex(e: &Ex, x: usize) -> bool { match e { Ex::V(i) => x >> i & 1 == 1, Ex::K(b) => *b, Ex::Not(a) => !eval_ex(a, x), Ex::And(a, b) => eval_ex(a, x) && eval_ex(b, x), Ex::Xor(a, b) => eval_ex(a, x) ^ eval_ex(b, x), Ex::Or(a, b) => eval_ex(a, x) || eval_ex(b, x) } }
struct Emit { ops: Vec<Gate>, free: Vec<usize>, top: usize, recycle: bool }
impl Emit {
    fn get(&mut self) -> usize { if self.recycle { if let Some(q) = self.free.pop() { return q; } } self.top += 1; self.top - 1 }
    /// XOR the value of e into qubit t; every helper qubit is returned to zero.
    fn put(&mut self, e: &Ex, t: usize) { match e {
        Ex::K(b) => if *b { self.ops.push(Gate::new("x", &[t])); }, Ex::V(q) => self.ops.push(Gate::new("cx", &[*q, t])), Ex::Not(a) => { self.put(a, t); self.ops.push(Gate::new("x", &[t])); }
        Ex::Xor(a, b) => { self.put(a, t); self.put(b, t); } Ex::Or(a, b) => { self.put(&Ex::And(Box::new(Ex::Not(a.clone())), Box::new(Ex::Not(b.clone()))), t); self.ops.push(Gate::new("x", &[t])); }
        Ex::And(a, b) => { let mark = self.ops.len(); let (qa, na, fa) = self.value(a); let (qb, nb, fb) = self.value(b); let pre: Vec<Gate> = self.ops[mark..].to_vec(); if qa == qb { if na == nb { self.ops.push(Gate::new("cx", &[qa, t])); if na { self.ops.push(Gate::new("x", &[t])); } } } else { for (q, n) in [(qa, na), (qb, nb)] { if n { self.ops.push(Gate::new("x", &[q])); } } self.ops.push(Gate::new("ccx", &[qa, qb, t])); for (q, n) in [(qa, na), (qb, nb)] { if n { self.ops.push(Gate::new("x", &[q])); } } } self.ops.extend(pre.into_iter().rev()); for f in [fb, fa].into_iter().flatten() { self.free.push(f); } }
    } }
    fn value(&mut self, e: &Ex) -> (usize, bool, Option<usize>) { match e { Ex::V(q) => (*q, false, None), Ex::Not(a) => { let (q, n, f) = self.value(a); (q, !n, f) } _ => { let q = self.get(); self.put(e, q); (q, false, Some(q)) } } }
}
/// `in a b c; let t = a & b; out f = t ^ c; use up t;` — values used up cannot be read again.
fn reversible_compile(a: &J) -> R {
    let src = a.s("source")?;
    let (mut inputs, mut env, mut outs, mut dead): (Vec<String>, HashMap<String, Ex>, Vec<(String, Ex)>, Vec<String>) = (vec![], HashMap::new(), vec![], vec![]);
    let name_ok = |n: &str| !n.is_empty() && n.starts_with(|c: char| c.is_alphabetic()) && n.chars().all(|c| c.is_alphanumeric() || c == '_');
    for (k, st) in src.split([';', '\n']).map(str::trim).filter(|s| !s.is_empty()).enumerate() {
        let bad = |m: String| format!("statement {}: {m}", k + 1);
        if let Some(r) = st.strip_prefix("in ") { for w in r.split_whitespace() { if !name_ok(w) || env.contains_key(w) { return Err(bad(format!("'{w}' cannot be an input"))); } env.insert(w.into(), Ex::V(inputs.len())); inputs.push(w.into()); } }
        else if let Some(r) = st.strip_prefix("consume ") { for w in r.split_whitespace() { if env.remove(w).is_none() { return Err(bad(format!("'{w}' is not available"))); } dead.push(w.into()); } }
        else if let Some((out, r)) = st.strip_prefix("let ").map(|r| (false, r)).or_else(|| st.strip_prefix("out ").map(|r| (true, r))) { let (n, e) = r.split_once('=').ok_or_else(|| bad("'=' is missing".into()))?; let n = n.trim(); if !name_ok(n) || env.contains_key(n) || outs.iter().any(|x| x.0 == n) { return Err(bad(format!("'{n}' cannot be defined here"))); } if let Some(d) = dead.iter().find(|d| e.split(|c: char| !(c.is_alphanumeric() || c == '_')).any(|w| w == **d)) { return Err(bad(format!("'{d}' was consumed and cannot be read again"))); } let x = parse_ex(e, &env).map_err(bad)?; if out { outs.push((n.into(), x)); } else { env.insert(n.into(), x); } }
        else { return Err(bad("a statement starts with in, let, out or consume".into())); }
    }
    if inputs.is_empty() || outs.is_empty() || inputs.len() > 10 { return Err("1 to 10 inputs and at least one output are needed".into()); }
    let t = Instant::now();
    let base = inputs.len() + outs.len();
    let build = |recycle: bool| { let mut e = Emit { ops: vec![], free: vec![], top: base, recycle }; for (i, o) in outs.iter().enumerate() { e.put(&o.1, inputs.len() + i); } let n = e.top; (compile::cancel(&Circuit { n, ncl: 0, phase: 0.0, ops: e.ops }), n - base) };
    let ((q, anc), (_, naive)) = (build(true), build(false));
    let ms = t.elapsed().as_secs_f64() * 1e3;
    // every input, with outputs started at 0 and at 1: result, untouched inputs and clean helpers
    let mut table = vec![];
    for x in 0..1usize << inputs.len() { for y in [0, (1usize << outs.len()) - 1] { let mut s: u128 = (x | y << inputs.len()) as u128; for g in &q.ops { let (ct, tg) = g.qubits.split_at(g.qubits.len() - 1); if ct.iter().all(|i| s >> i & 1 == 1) { s ^= 1 << tg[0]; } } let want: usize = outs.iter().enumerate().map(|(i, o)| usize::from(eval_ex(&o.1, x)) << i).sum(); if s != (x | (y ^ want) << inputs.len()) as u128 { return Err("the compiled circuit failed its truth table".into()); } if y == 0 { table.push(want); } } }
    let mut circuit = q.clone();
    let mut phase_ok = J::Null;
    if a.b_or("phase_oracle", false) {
        if outs.len() != 1 { return Err("a phase oracle has exactly one output".into()); }
        let o = inputs.len();
        let mut p = Circuit::new(q.n); p.g("x", &[o]).g("h", &[o]); p.ops.extend(q.ops.clone()); p.g("h", &[o]).g("x", &[o]);
        if q.n <= 14 { let mut s = Circuit::new(q.n); for i in 0..o { s.g("h", &[i]); } s.ops.extend(p.ops.clone()); let v = sim::statevector(&s)?; let amp = (1.0 / (1usize << o) as f64).sqrt(); phase_ok = J::from((0..v.len()).all(|i| if i < 1 << o { (v[i] - c(if table[i] == 1 { -amp } else { amp }, 0.0)).abs() < 1e-9 } else { v[i].abs() < 1e-9 })); }
        circuit = p;
    }
    Ok(obj! {"circuit" => circuit.to_json(), "inputs" => inputs, "outputs" => outs.iter().map(|o| o.0.clone()).collect::<Vec<_>>(), "truth_table" => table, "helpers_returned_to_zero" => true, "helper_qubits" => anc, "helper_qubits_without_recycling" => naive, "toffoli" => q.ops.iter().filter(|g| g.name == "ccx").count(), "after" => shape(&circuit), "phase_oracle_verified" => phase_ok, "compile_ms" => ms})
}
/// Replace every rotation by a Clifford+T word within the error budget, or refuse.
fn clifford_t_lower(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 8 { return Err("up to 8 qubits, so that the whole error can be measured".into()); }
    let eps = a.f_or("epsilon", 0.5)?;
    let low = compile::fuse_1q(&compile::translate(&q, "u")?)?;
    let max_t = a.u_max("max_t", 8, 12)?;
    let mut out = Circuit { ops: vec![], ..q.clone() };
    let mut sum = 0.0;
    let mut n = 0;
    let mut seen: HashMap<String, (Vec<&'static str>, f64)> = HashMap::new();
    for g in &low.ops { if g.is_unitary() && g.qubits.len() == 1 { let m = resolve(g)?.2; let key = format!("{:?}", m.d.iter().map(|z| ((z.re * 1e10) as i64, (z.im * 1e10) as i64)).collect::<Vec<_>>()); let w = seen.entry(key).or_insert_with(|| compile::approximate_t(&m, max_t)).clone(); sum += w.1; n += 1; for x in w.0 { out.g(x, &g.qubits); } } else { out.ops.push(g.clone()); } }
    if sum > eps { return Err(format!("the rotations add up to an error of {sum:.3}, above epsilon {eps}; raise max_t (now {max_t}) or epsilon")); }
    let measured = compile::phase_diff(&unitary(&out)?, &unitary(&q)?).1;
    let clifford_t = out.ops.iter().all(|g| ["h", "s", "sdg", "t", "tdg", "x", "y", "z", "cx", "id", "barrier"].contains(&g.name.as_str()));
    let mut at = vec![0; q.n];
    for g in &out.ops { let m = g.qubits.iter().map(|x| at[*x]).max().unwrap_or(0) + usize::from(g.name == "t" || g.name == "tdg"); for x in &g.qubits { at[*x] = m; } }
    Ok(obj! {"circuit" => out.to_json(), "epsilon" => eps, "error_bound" => sum, "measured_error" => measured, "rotations" => n, "t_count" => t_count(&out), "t_depth" => at.iter().max().copied(), "only_clifford_t" => clifford_t})
}

// ── compiled sweeps ─────────────────────────────────────────────────────────
/// Which gates act together, independent of angles; the matrices are filled in per binding.
pub(crate) struct Compiled { pub(crate) blocks: Vec<(Vec<usize>, Vec<usize>)>, n: usize }
struct Shelf { plans: HashMap<String, std::sync::Arc<Compiled>>, hits: usize, misses: usize }
static SHELF: std::sync::Mutex<Option<Shelf>> = std::sync::Mutex::new(None);
pub(crate) fn group(q: &Circuit, width: usize) -> Compiled {
    let mut b: Vec<(Vec<usize>, Vec<usize>)> = vec![];
    for (i, g) in q.ops.iter().enumerate() {
        if g.name == "barrier" { continue; }
        // join the last block this gate touches when no later block shares its qubits
        let last = (0..b.len()).rev().find(|k| b[*k].0.iter().any(|x| g.qubits.contains(x)));
        if let Some(k) = last { let mut u = b[k].0.clone(); for x in &g.qubits { if !u.contains(x) { u.push(*x); } } if u.len() <= width { let grown: Vec<usize> = u.iter().filter(|x| !b[k].0.contains(x)).copied().collect(); if !(k + 1..b.len()).any(|j| b[j].0.iter().any(|x| grown.contains(x))) { b[k].0 = u; b[k].1.push(i); continue; } } }
        b.push((g.qubits.clone(), vec![i]));
    }
    Compiled { blocks: b, n: q.n }
}
fn structure(q: &Circuit, tenant: &str, width: usize, basis: &str) -> String { sha256(format!("{tenant}|{}|c128|w{width}|{basis}|{}|{}", crate::platform::VERSION, q.n, q.ops.iter().map(|g| format!("{}{:?}{}", g.name, g.qubits, g.params.len())).collect::<Vec<_>>().join(";")).as_bytes()) }
fn lookup(q: &Circuit, tenant: &str, width: usize, basis: &str) -> (std::sync::Arc<Compiled>, bool) {
    let k = structure(q, tenant, width, basis);
    let mut s = SHELF.lock().unwrap_or_else(|e| e.into_inner());
    let s = s.get_or_insert_with(|| Shelf { plans: HashMap::new(), hits: 0, misses: 0 });
    if let Some(p) = s.plans.get(&k) { s.hits += 1; return (p.clone(), true); }
    s.misses += 1;
    if s.plans.len() > 500 { s.plans.clear(); }
    let p = std::sync::Arc::new(group(q, width));
    s.plans.insert(k, p.clone());
    (p, false)
}
pub(crate) fn run_compiled(p: &Compiled, q: &Circuit) -> R<Vec<C>> {
    let mut s = sim::zero_state(p.n)?;
    for (qs, gs) in &p.blocks {
        if gs.len() == 1 { sim::apply_gate(&mut s, &q.ops[gs[0]])?; continue; }
        let mut m = Mat::id(1 << qs.len());
        let d = m.r;
        // columns of the block matrix, evolved together as a small register
        for col in 0..d { let mut v = vec![ZERO; d]; v[col] = ONE; for i in gs { let mut g = q.ops[*i].clone(); g.qubits = g.qubits.iter().map(|x| qs.iter().position(|y| y == x).unwrap_or(0)).collect(); sim::apply_gate(&mut v, &g)?; } for (r, z) in v.into_iter().enumerate() { m.set(r, col, z); } }
        sim::apply(&mut s, &[], qs, &m);
    }
    Ok(s)
}
fn compiled_sweep(a: &J) -> R {
    let vals = a.arr("values")?;
    if vals.is_empty() || vals.len() > 2000 { return Err("1 to 2000 bindings".into()); }
    let cj = a.get("circuit").ok_or("'circuit' is required")?;
    let width = a.u_max("block_qubits", 3, 5)?.max(1);
    let tenant = a.s_or("tenant", "default");
    let basis = a.s_or("basis", "none");
    let mut lat = vec![];
    let (mut hits, mut worst) = (0, 0.0f64);
    let mut out = vec![];
    let obs = if a.has("observable") { Some(a.get("observable").ok_or("observable")?) } else { None };
    let (mut fused, mut plain) = (0.0, 0.0);
    let mut blocks = 0;
    for v in vals {
        let q = Circuit::from_json(cj, Some(v))?;
        if q.n > 18 || q.ops.iter().any(|g| !g.is_unitary() && g.name != "barrier" || g.cond.is_some()) { return Err("sweeps run unitary circuits up to 18 qubits".into()); }
        let t = Instant::now();
        let (p, hit) = lookup(&q, tenant, width, basis);
        lat.push((hit, t.elapsed().as_secs_f64() * 1e6));
        hits += usize::from(hit);
        blocks = p.blocks.len();
        let t = Instant::now();
        let s = run_compiled(&p, &q)?;
        fused += t.elapsed().as_secs_f64() * 1e3;
        let t = Instant::now();
        let r = sim::statevector(&Circuit { phase: 0.0, ..q.clone() })?;
        plain += t.elapsed().as_secs_f64() * 1e3;
        worst = worst.max(s.iter().zip(&r).map(|(x, y)| (*x - *y).abs()).fold(0.0, f64::max));
        if let Some(o) = obs { let h = sim::observable(o, q.n)?; out.push(J::from(sim::energy(&s, &h))); }
    }
    let mean = |h: bool| { let v: Vec<f64> = lat.iter().filter(|x| x.0 == h).map(|x| x.1).collect(); (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64) };
    Ok(obj! {"bindings" => vals.len(), "structure_hits" => hits, "structure_misses" => vals.len() - hits, "blocks" => blocks, "planning_us_cold" => mean(false), "planning_us_warm" => mean(true), "run_ms_blocks" => fused, "run_ms_gate_by_gate" => plain, "faster" => if fused < plain { "blocks" } else { "gate by gate" }, "largest_state_difference" => worst, "energies" => J::Arr(out), "key" => "tenant, engine version, number type, block width, basis, gate names, qubits and parameter counts; never the angles"})
}
/// Equivalence with an honest third answer when the limits are reached.
fn check_equivalence(a: &J) -> R {
    let (x, y) = (Circuit::from_json(a.get("a").ok_or("'a' is required")?, None)?, Circuit::from_json(a.get("b").ok_or("'b' is required")?, None)?);
    if x.n != y.n { return Ok(obj! {"verdict" => "different", "reason" => "the circuits have different widths"}); }
    let limit = a.u_max("node_limit", 20_000, 1_000_000)?;
    let mut miter = x.clone();
    miter.ops.extend(y.inverse()?.ops);
    let miter = compile::cancel(&miter);
    let t = Instant::now();
    let ms = |t: Instant| t.elapsed().as_secs_f64() * 1e3;
    if miter.ops.iter().all(|g| !g.is_unitary() || g.name == "id") { return Ok(obj! {"verdict" => "equivalent", "method" => "all gates cancel", "ms" => ms(t)}); }
    if let (Ok(p), Ok(q)) = (tableau(&x), tableau(&y)) { return Ok(obj! {"verdict" => if p == q { "equivalent" } else { "different" }, "method" => "Clifford tableau", "ms" => ms(t)}); }
    // random product inputs on decision diagrams: one difference is a proof, agreement is only evidence
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let order: Vec<usize> = (0..x.n).collect();
    let mut agree = 0;
    let mut stopped = false;
    for k in 0..a.u_max("inputs", 8, 64)?.max(1) {
        let mut c0 = Circuit::new(x.n);
        for q in 0..x.n { if k % 2 == 0 { if rng.chance(0.5) { c0.g("x", &[q]); } } else { c0.g(["id", "h", "x"][rng.below(3)], &[q]); if rng.chance(0.3) { c0.g("s", &[q]); } } }
        let mut full = c0.clone(); full.ops.extend(miter.ops.clone()); full.ops.extend(c0.inverse()?.ops);
        match crate::repr::dd_run(&full, &order, limit) { Err(_) => { stopped = true; break; } Ok((d, root, _)) => { let z = d.amplitude(root, &order, 0); if (z.abs() - 1.0).abs() > 1e-7 { return Ok(obj! {"verdict" => "different", "method" => "decision diagram", "input" => c0.to_json(), "overlap" => z.abs(), "ms" => ms(t)}); } agree += 1; } }
    }
    if x.n <= 10 && !a.b_or("skip_dense", false) { let e = equivalent(&x, &y)?; return Ok(obj! {"verdict" => if e.0 { "equivalent" } else { "different" }, "method" => "full operator", "ms" => ms(t)}); }
    Ok(obj! {"verdict" => if stopped { "timeout" } else { "probably equivalent" }, "method" => "decision diagram", "inputs_that_agree" => agree, "ms" => ms(t), "note" => if stopped { "the node limit was reached; nothing is claimed" } else { "agreement on sampled inputs is evidence, not a proof" }})
}

const TOY: &str = r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[1]},{"gate":"t","qubits":[1]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"rz","qubits":[2],"params":[0.4]},{"gate":"cx","qubits":[1,2]}]},"passes":["templates","resynthesize_2q",{"name":"translate","basis":"ibm"}]}"#;
pub const OPS: &[Op] = &[
    Op { name: "kak", group: "Synthesis", summary: "Two-qubit Cartan decomposition with the fewest CX, exact or with a stated fidelity", run: op_kak, ids: "CMP-036 CMP-068 AR-209 V2-007", partial: "", example: r#"{"random_seed":3}"# },
    Op { name: "clifford_synthesis", group: "Synthesis", summary: "Rebuild a Clifford circuit from its tableau", run: op_clifford, ids: "CMP-041", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"s","qubits":[1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[0,2]}]}}"# },
    Op { name: "linear_synthesis", group: "Synthesis", summary: "Reduce CX-only circuits through their binary matrix", run: op_linear, ids: "CMP-070", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[0,2]}]}}"# },
    Op { name: "clifford_t_lower", group: "Synthesis", summary: "Whole-circuit Clifford+T lowering within an error budget", run: clifford_t_lower, ids: "CMP-061", partial: "", example: r#"{"epsilon":0.6,"max_t":6,"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"rz","qubits":[0],"params":[0.7853981633974483]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.3]}]}}"# },
    Op { name: "pass_pipeline", group: "Compiler", summary: "Configured passes, verified rewrite plugins and protected regions, checked after every step", run: pass_pipeline, ids: "CMP-026 CMP-031 CMP-063 CMP-069 CMP-072 LUT-07 CG-003 CG-032", partial: "", example: TOY },
    Op { name: "layout_study", group: "Compiler", summary: "Trivial, graph, bidirectional and calibration-aware placement compared", run: layout_study, ids: "CMP-045 CMP-046 CMP-047 V2-012 GL-104 AR-216", partial: "", example: r#"{"topology":"line","device_qubits":5,"edge_errors":[[0,1,0.05],[1,2,0.01],[2,3,0.01]],"search_steps":60,"circuit":{"qubits":4,"ops":[{"gate":"cx","qubits":[0,3]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[2,3]},{"gate":"cx","qubits":[0,3]}]}}"# },
    Op { name: "remote_cx", group: "Compiler", summary: "Bridge or swap for a CX between distant qubits", run: remote_cx, ids: "CMP-051", partial: "", example: r#"{"distance":2}"# },
    Op { name: "parallel_swaps", group: "Compiler", summary: "Permute a line with conflict-free swap layers", run: parallel_swaps, ids: "CMP-053", partial: "", example: r#"{"permutation":[3,2,1,0]}"# },
    Op { name: "profile_lowering", group: "Compiler", summary: "Lower measurement and feedback for a base or adaptive target", run: profile_lowering, ids: "CMP-062 CMP-054 ADD-009", partial: "", example: r#"{"profile":"adaptive","topology":"line","circuit":{"qubits":3,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[2],"cond":{"bits":[0],"value":1}},{"gate":"cx","qubits":[0,2]},{"gate":"measure","qubits":[2],"clbits":[1]}]}}"# },
    Op { name: "rank_objectives", group: "Compiler", summary: "Rank compiled candidates by gates, depth, T count, time or error", run: rank_objectives, ids: "CMP-076", partial: "", example: r#"{"topology":"line","weights":{"depth":1},"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,2]},{"gate":"cx","qubits":[0,2]},{"gate":"t","qubits":[2]}]}}"# },
    Op { name: "sat_synthesis", group: "Compiler research", summary: "Provably fewest CX for a small linear circuit", run: sat_synthesis, ids: "AR-196", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "sat_equivalence", group: "Compiler research", summary: "Decide equivalence of reversible circuits, with a counterexample", run: sat_equivalence, ids: "AR-197", partial: "", example: r#"{"a":{"qubits":3,"ops":[{"gate":"ccx","qubits":[0,1,2]}]},"b":{"qubits":3,"ops":[{"gate":"ccx","qubits":[1,0,2]}]}}"# },
    Op { name: "reversible_compile", group: "Compiler research", summary: "Boolean programs to circuits with automatic uncomputation and recycled helpers", run: reversible_compile, ids: "AR-201 AR-203 AR-204 AR-205 V2-113", partial: "", example: r#"{"source":"in a b c; let t = a & b; out f = (t | c) ^ (a & c)","phase_oracle":true}"# },
    Op { name: "compiled_sweep", group: "Compiler", summary: "Reuse one circuit structure across many bindings, checked against plain runs", run: compiled_sweep, ids: "V2-014 V2-070 CMP-032 COM-009 API-027 API-028 GL-039 GL-041 LUT-06", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"rx","qubits":[0],"params":["t"]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":["2*t"]}]},"values":[{"t":0.1},{"t":0.2},{"t":0.3}],"observable":[["ZZ",1]]}"# },
    Op { name: "check_equivalence", group: "Verification", summary: "Equivalent, different or timeout, by tableau, decision diagram or operator", run: check_equivalence, ids: "CMP-138", partial: "", example: r#"{"a":{"qubits":2,"ops":[{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]}]},"b":{"qubits":2,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[0]}]}}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn call(o: &str, a: &J) -> J { crate::call(o, a).unwrap_or_else(|e| panic!("{o}: {e}")) }
    fn text(o: &str, a: &str) -> J { call(o, &J::parse(a).unwrap()) }
    fn err(o: &str, a: &str) -> String { crate::call(o, &J::parse(a).unwrap()).err().unwrap_or_else(|| panic!("{o} accepted {a}")) }
    fn back(j: &J) -> Circuit { Circuit::from_json(j.get("circuit").unwrap(), None).unwrap() }
    fn random(n: usize, k: usize, names: &[&str], rng: &mut Rng) -> Circuit { let mut q = Circuit::new(n); for _ in 0..k { let g = names[rng.below(names.len())]; let a = rng.below(n); let b = (a + 1 + rng.below(n - 1)) % n; if ["cx", "cz", "swap", "cy"].contains(&g) { q.g(g, &[a, b]); } else if ["rx", "ry", "rz"].contains(&g) { q.r(g, &[a], &[rng.range(-3.0, 3.0)]); } else { q.g(g, &[a]); } } q }
    #[test]
    fn kak__random_and_special_unitaries() {
        let mut rng = Rng::new(11);
        for _ in 0..60 { let u = random_unitary(4, &mut rng); let k = kak(&u, 3).unwrap(); assert!(unitary(&k.circuit).unwrap().max_diff(&u) < 1e-7 && k.entanglers == 3); }
        for (g, want) in [(vec![], 0), (vec!["cx"], 1), (vec!["cz"], 1), (vec!["iswap"], 2), (vec!["swap"], 3), (vec!["ecr"], 1)] {
            for _ in 0..4 { let mut q = Circuit::new(2); for x in 0..2 { q.ops.push(u1(x, random_unitary(2, &mut rng))); } for n in &g { q.g(n, &[0, 1]); } for x in 0..2 { q.ops.push(u1(x, random_unitary(2, &mut rng))); } let u = unitary(&q).unwrap(); let k = kak(&u, 3).unwrap(); assert!(unitary(&k.circuit).unwrap().max_diff(&u) < 1e-6, "{g:?} {:?}", k.coords); assert_eq!(k.entanglers, want, "{g:?} {:?}", k.coords); }
        }
        for t in [0.3, 1.1, -0.7] { for g in ["rxx", "ryy", "rzz"] { let mut q = Circuit::new(2); q.r(g, &[0, 1], &[t]); let u = unitary(&q).unwrap(); let k = kak(&u, 3).unwrap(); assert!(unitary(&k.circuit).unwrap().max_diff(&u) < 1e-7 && k.entanglers == 2); } }
        // fewer CX than needed: allowed, with the loss stated
        let f = |m: usize| text("kak", &format!(r#"{{"random_seed":5,"max_cx":{m}}}"#)).f("average_gate_fidelity").unwrap();
        assert!(f(3) > 1.0 - 1e-9 && f(2) < f(3) && f(1) < f(2) + 1e-9 && f(0) < f(2));
        assert!(err("kak", r#"{"matrix":{"re":[[1,0,0,0],[0,2,0,0],[0,0,1,0],[0,0,0,1]]}}"#).contains("not unitary"));
    }
    #[test]
    fn clifford_synthesis__tableau_and_operator_match() {
        let mut rng = Rng::new(4);
        for n in [1usize, 2, 4, 6] { for _ in 0..6 { let q = if n == 1 { let mut q = Circuit::new(1); for _ in 0..12 { q.g(["h", "s", "x", "sx", "sdg"][rng.below(5)], &[0]); } q } else { random(n, 60, &["h", "s", "sdg", "cx", "cz", "swap", "x", "y", "z", "sx", "cy"], &mut rng) }; let s = synth_clifford(&q).unwrap(); assert!(equivalent(&q, &s).unwrap().0, "{n}"); } }
        let q = random(40, 3000, &["h", "s", "cx", "cz"], &mut rng);
        let r = call("clifford_synthesis", &obj! {"circuit" => q.to_json()});
        assert!(r.b_or("tableau_equal", false) && r.get("after").unwrap().f("gates").unwrap() < 3000.0);
        assert!(err("clifford_synthesis", r#"{"circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]}]}}"#).contains("not a Clifford"));
    }
    #[test]
    fn linear_synthesis__same_map_fewer_cx() {
        let mut rng = Rng::new(3);
        for n in [3usize, 8, 40] { let q = random(n, n * n, &["cx"], &mut rng); let r = call("linear_synthesis", &obj! {"circuit" => q.to_json()}); assert_eq!(linear_map(&back(&r)).unwrap(), linear_map(&q).unwrap()); assert!(cx_count(&back(&r)) <= cx_count(&q)); }
        assert_eq!(ex("linear_synthesis").f("cx_synthesised").unwrap(), 1.0);
    }
    #[test]
    fn clifford_t_lower__error_is_measured_and_bounded() {
        let r = ex("clifford_t_lower");
        assert!(r.b_or("only_clifford_t", false) && r.f("t_count").unwrap() >= r.f("t_depth").unwrap() && r.f("t_depth").unwrap() > 0.0);
        assert!(r.f("measured_error").unwrap() <= r.f("error_bound").unwrap() * 2.0 + 1e-9, "{r}");
        let exact = text("clifford_t_lower", r#"{"epsilon":1e-6,"circuit":{"qubits":1,"ops":[{"gate":"rz","qubits":[0],"params":[0.7853981633974483]},{"gate":"h","qubits":[0]}]}}"#);
        assert!(exact.f("measured_error").unwrap() < 1e-7);
        assert!(err("clifford_t_lower", r#"{"epsilon":1e-6,"circuit":{"qubits":1,"ops":[{"gate":"rz","qubits":[0],"params":[0.3]}]}}"#).contains("above epsilon"));
    }
    #[test]
    fn pass_pipeline__configuration_plugins_and_protection() {
        let mut rng = Rng::new(8);
        for _ in 0..12 { let q = random(4, 40, &["h", "t", "s", "cx", "cz", "rz", "rx", "x", "z"], &mut rng); let r = call("pass_pipeline", &obj! {"circuit" => q.to_json(), "passes" => vec!["cancel", "templates", "resynthesize_2q", "linear", "phase_fold", "fuse_1q"]}); assert!(equivalent(&q, &back(&r)).unwrap().0 && r.get("after").unwrap().f("two_qubit_cost").unwrap() <= r.get("before").unwrap().f("two_qubit_cost").unwrap()); }
        let c1 = r#""circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[0,1]},{"gate":"x","qubits":[1]}]}"#;
        let go = |x: &str| crate::call("pass_pipeline", &J::parse(&format!("{{{c1},{x}}}")).unwrap());
        assert!(go(r#""passes":["nope"]"#).unwrap_err().contains("unknown pass") && go(r#""passes":[{"name":"cancel","speed":9}]"#).unwrap_err().contains("no parameter"));
        // protected gates survive although they cancel
        let r = go(r#""passes":["cancel"],"protect":[[2,4]]"#).unwrap();
        assert_eq!(back(&r).ops.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(), ["cx", "cx", "x"]);
        assert!(go(r#""passes":[],"protect":[[2,4]],"native_gates":["rz"]"#).unwrap_err().contains("does not have"));
        // a plugin is data: right rules run, wrong rules are refused
        let good = r#""plugins":[{"name":"vendor.xx","qubits":1,"pattern":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[0]}],"replace":[]}],"passes":["vendor.xx"]"#;
        assert_eq!(back(&go(good).unwrap()).ops.len(), 3);
        assert!(go(&good.replace(r#""replace":[]"#, r#""replace":[{"gate":"x","qubits":[0]}]"#)).unwrap_err().contains("changes the operator"));
        assert!(go(&good.replace("vendor.xx", "cancel")).unwrap_err().contains("built-in"));
    }
    #[test]
    fn pass_pipeline__templates_match_only_true_patterns() {
        let run = |ops: &str| back(&text("pass_pipeline", &format!(r#"{{"circuit":{{"qubits":3,"ops":[{ops}]}},"passes":["templates"]}}"#)));
        let g = |n: &str, q: &str| format!(r#"{{"gate":"{n}","qubits":[{q}]}}"#);
        let (cx01, cx12, h2, t0) = (g("cx", "0,1"), g("cx", "1,2"), g("h", "2"), g("t", "0"));
        assert_eq!(run(&[cx01.clone(), cx12.clone(), cx01.clone()].join(",")).ops.len(), 2);
        assert_eq!(run(&[cx01.clone(), g("x", "2"), cx01.clone()].join(",")).ops.len(), 1);
        for keep in [vec![cx01.clone(), t0.clone(), cx01.clone()], vec![cx01.clone(), h2.clone(), cx12.clone()], vec![t0.clone(), g("h", "0"), t0.clone()]] { assert_eq!(run(&keep.join(",")).ops.len(), 3); }
        // the phase of h·x·h → z and of every built-in rule is exact
        for r in builtin_rules() { check_rule(&r).unwrap(); }
    }
    #[test]
    fn pass_pipeline__measurement_aware() {
        let base = r#""circuit":{"qubits":3,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[0]},{"gate":"rx","qubits":[2],"params":[0.4]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[1],"cond":{"bits":[0],"value":1}},{"gate":"measure","qubits":[1],"clbits":[1]}]}"#;
        let r = text("pass_pipeline", &format!(r#"{{{base},"passes":["measurement_aware"]}}"#));
        let q = back(&r);
        assert!(!q.ops.iter().any(|g| g.name == "t" || g.name == "rx") && q.ops.iter().any(|g| g.cond.is_some()));
        assert!(err("pass_pipeline", &format!(r#"{{{base},"passes":[{{"name":"measurement_aware","keeps_state":true}}]}}"#)).contains("output"));
        assert!(err("pass_pipeline", r#"{"circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]}]},"passes":["measurement_aware"]}"#).contains("state is the output"));
    }
    #[test]
    fn layout_study__fewer_swaps_and_better_links() {
        let mut rng = Rng::new(2);
        let (mut triv, mut bi) = (0.0, 0.0);
        for k in 0..5 { let q = random(6, 24, &["cx", "h"], &mut rng); let r = call("layout_study", &obj! {"circuit" => q.to_json(), "topology" => "line", "device_qubits" => 7usize, "seed" => k as usize, "search_steps" => 20usize}); let m = r.arr("methods").unwrap(); assert!(m.iter().all(|x| x.b_or("obeys_links", false) && x.b_or("verified", false))); triv += m[0].f("swaps").unwrap(); bi += m[2].f("swaps").unwrap(); let worse = m.iter().filter(|x| x.f("swaps").unwrap() > m[0].f("swaps").unwrap()).count(); assert_eq!(r.arr("regressions").unwrap().len(), worse); assert!(r.s("calibration_note").unwrap().contains("no measured error")); }
        assert!(bi < triv, "{triv} {bi}");
        // chains with shuffled labels, the case an interaction graph is made for
        let (mut plain, mut graph) = (0.0, 0.0);
        for k in 0..6 { let mut p: Vec<usize> = (0..7).collect(); for i in (1..7).rev() { p.swap(i, rng.below(i + 1)); } let mut q = Circuit::new(7); for _ in 0..2 { for w in p.windows(2) { q.g("cx", &[w[0], w[1]]); } } let r = call("layout_study", &obj! {"circuit" => q.to_json(), "topology" => "line", "seed" => k as usize, "search_steps" => 0usize}); let m = r.arr("methods").unwrap(); plain += m[0].f("distance_cost").unwrap(); graph += m[1].f("distance_cost").unwrap(); }
        assert!(graph < plain, "{plain} {graph}");
        // two equal routes, one with bad links
        let r = text("layout_study", r#"{"device_qubits":6,"edges":[[0,1],[1,2],[2,3],[3,4],[4,5]],"edge_errors":[[0,1,0.2],[1,2,0.2],[2,3,0.2],[3,4,0.01],[4,5,0.01]],"circuit":{"qubits":3,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]}}"#);
        let m = r.arr("methods").unwrap(); assert!(r.f("links_without_calibration").unwrap() == 0.0 && m[3].f("estimated_success").unwrap() > m[0].f("estimated_success").unwrap() + 0.2 && m.iter().all(|x| m[3].f("estimated_success").unwrap() >= x.f("estimated_success").unwrap() - 1e-12));
        let l = r.arr("methods").unwrap()[3].uints("initial_layout").unwrap();
        assert!(l.iter().all(|x| *x >= 3), "{l:?}");
    }
    #[test]
    fn remote_cx__verified_constructions() { let r = ex("remote_cx"); assert_eq!(r.arr("options").unwrap()[0].f("cx").unwrap(), 4.0); for d in 2..=6 { let r = text("remote_cx", &format!(r#"{{"distance":{d}}}"#)); assert!(r.arr("options").unwrap().iter().any(|x| x.s("kind").unwrap() == "bridge" && x.f("cx").unwrap() == 4.0 * (d as f64 - 1.0)) && r.arr("options").unwrap().iter().any(|x| x.s("kind").unwrap() == "swap_and_return")); } }
    #[test]
    fn parallel_swaps__no_conflicts() { let mut rng = Rng::new(1); for n in [2usize, 5, 20] { let mut p: Vec<usize> = (0..n).collect(); for i in (1..n).rev() { p.swap(i, rng.below(i + 1)); } let r = call("parallel_swaps", &obj! {"permutation" => p}); assert!(r.b_or("sorted", false) && !r.b_or("conflicts", true) && r.f("depth").unwrap() <= n as f64 && r.f("elapsed_ns").unwrap() <= r.f("sequential_ns").unwrap()); } }
    #[test]
    fn profile_lowering__branches_keep_their_meaning() {
        let r = ex("profile_lowering");
        assert!(r.f("outcome_distance").unwrap() < 1e-9 && r.b_or("uses_mid_circuit", false));
        let j = J::parse(crate::registry().iter().find(|o| o.name == "profile_lowering").unwrap().example).unwrap().get("circuit").unwrap().clone();
        assert!(crate::call("profile_lowering", &obj! {"circuit" => j.clone(), "profile" => "base"}).unwrap_err().contains("adaptive"));
        let plain = J::parse(r#"{"qubits":3,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[2],"cond":{"bits":[0],"value":1}},{"gate":"measure","qubits":[2],"clbits":[1]}]}"#).unwrap();
        let d = call("profile_lowering", &obj! {"circuit" => plain, "profile" => "base", "defer" => true});
        assert!(!d.b_or("uses_mid_circuit", true) && d.f("outcome_distance").unwrap() < 1e-9);
        // sampling the interpreter agrees with exact branching
        let q = Circuit::from_json(&j, None).unwrap();
        let s = sim::sample(&q, 20_000, 3, &sim::Noise::from_json(None).unwrap()).unwrap();
        for (k, p) in outcomes(&q).unwrap() { let key = format!("{}{}", k >> 1 & 1, k & 1); assert!((*s.get(&key).unwrap_or(&0) as f64 / 20_000.0 - p).abs() < 0.02); }
    }
    #[test]
    fn profile_lowering__every_pass_keeps_conditions() {
        let mut rng = Rng::new(17);
        for round in 0..25 {
            let mut q = Circuit::new(4);
            q.ncl = 3;
            for _ in 0..22 { let a = rng.below(4); let b = (a + 1 + rng.below(3)) % 4; let c0 = (0..4).find(|x| *x != a && *x != b).unwrap(); let mut g = match rng.below(8) { 0 => Gate::new("h", &[a]), 1 => Gate::p("ry", &[a], &[rng.range(-3.0, 3.0)]), 2 => Gate::new("x", &[a]), 3 => Gate::new("cx", &[a, b]), 4 => Gate::new("ccx", &[a, b, c0]), 5 => Gate::new("t", &[a]), 6 => Gate::new("swap", &[a, b]), _ => Gate { clbits: vec![rng.below(3)], ..Gate::new("measure", &[a]) } }; if g.is_unitary() && rng.chance(0.4) { g.cond = Some((vec![rng.below(3)], rng.below(2) as u64)); } q.ops.push(g); }
            for k in 0..3 { q.ops.push(Gate { clbits: vec![k], ..Gate::new("measure", &[k]) }); }
            let want = outcomes(&q).unwrap();
            let mut all: Vec<(String, Circuit)> = vec![];
            for b in ["ibm", "zyz", "u", "rigetti", "ion", "neutral_atom"] { all.push((b.into(), compile::translate(&q, b).unwrap())); }
            for l in 0..=3 { all.push((format!("level {l}"), compile::optimize(&q, l, &mut vec![]).unwrap())); }
            all.push(("cancel".into(), compile::cancel(&q))); all.push(("fuse".into(), compile::fuse_1q(&q).unwrap())); all.push(("fold".into(), compile::phase_fold(&q).unwrap())); all.push(("pairs".into(), resynth_2q(&q).unwrap())); all.push(("measured".into(), measurement_aware(&q)));
            for d in [false, true] { all.push((format!("route {d}"), compile::route(&q, 5, &compile::topology("line", 5).unwrap(), None, 4, d).unwrap().circuit)); }
            for (n, c) in all { let e = distance(&want, &outcomes(&c).unwrap()); assert!(e < 1e-9, "round {round}, {n}: {e}"); }
        }
    }
    #[test]
    fn rank_objectives__goals_pick_different_candidates_from_one_list() {
        let r = ex("rank_objectives");
        assert!(r.arr("candidates").unwrap().len() == 8 && !r.arr("not_dominated").unwrap().is_empty() && r.s("note").unwrap().contains("not a fidelity"));
        let c = r.arr("candidates").unwrap();
        let low = c.iter().map(|x| x.f("depth").unwrap()).fold(f64::INFINITY, f64::min);
        assert_eq!(c.iter().find(|x| x.s("name").unwrap() == r.s("chosen").unwrap()).unwrap().f("depth").unwrap(), low);
    }
    #[test]
    fn sat_synthesis__optimal_with_proof() {
        assert_eq!(ex("sat_synthesis").f("cx_optimal").unwrap(), 2.0);
        let r = text("sat_synthesis", r#"{"circuit":{"qubits":2,"ops":[{"gate":"swap","qubits":[0,1]}]}}"#);
        assert!(r.f("cx_optimal").unwrap() == 3.0 && r.get("impossible_with").unwrap().to_string() == "[0,1,2]");
        // breadth-first search over all 168 maps on three wires agrees
        let mut seen: HashMap<Vec<u128>, usize> = HashMap::from([(vec![1, 2, 4], 0)]);
        let mut q = std::collections::VecDeque::from([vec![1u128, 2, 4]]);
        while let Some(m) = q.pop_front() { let d = seen[&m]; for a in 0..3 { for b in 0..3 { if a != b { let mut x = m.clone(); x[b] ^= x[a]; if !seen.contains_key(&x) { seen.insert(x.clone(), d + 1); q.push_back(x); } } } } }
        assert_eq!(seen.len(), 168);
        let mut rng = Rng::new(5);
        for _ in 0..4 { let c = random(3, 5, &["cx"], &mut rng); let r = call("sat_synthesis", &obj! {"circuit" => c.to_json()}); assert_eq!(r.f("cx_optimal").unwrap() as usize, seen[&linear_map(&c).unwrap()]); }
    }
    #[test]
    fn sat_equivalence__decides_and_shows_counterexamples() {
        assert!(ex("sat_equivalence").b_or("equivalent", false));
        let r = text("sat_equivalence", r#"{"a":{"qubits":3,"ops":[{"gate":"ccx","qubits":[0,1,2]}]},"b":{"qubits":3,"ops":[{"gate":"cx","qubits":[0,2]}]}}"#);
        assert!(!r.b_or("equivalent", true) && r.s("a_gives").unwrap() != r.s("b_gives").unwrap());
        let mut a = Circuit::new(30); for i in 0..28 { a.g("ccx", &[i, i + 1, i + 2]); }
        let mut b = a.clone(); b.g("x", &[3]).g("x", &[3]);
        assert!(call("sat_equivalence", &obj! {"a" => a.to_json(), "b" => b.to_json()}).b_or("equivalent", false));
    }
    #[test]
    fn reversible_compile__clean_helpers_recycling_and_linear_types() {
        let r = ex("reversible_compile");
        assert!(r.get("phase_oracle_verified") == Some(&J::from(true)) && r.get("truth_table").unwrap().to_string() == "[0,0,0,1,1,0,1,0]", "{r}");
        let deep = text("reversible_compile", r#"{"source":"in a b c d e; out f = ((a & b) | (c & d)) & ((b ^ e) & (a | d)); out g = (a & c) & (b & e)"}"#);
        assert!(deep.f("helper_qubits").unwrap() < deep.f("helper_qubits_without_recycling").unwrap(), "{deep}");
        assert!(err("reversible_compile", r#"{"source":"in a b; let t = a & b; consume t; out f = t ^ a"}"#).contains("cannot be read again"));
        assert!(err("reversible_compile", r#"{"source":"in a; out f = a & zz"}"#).contains("not defined"));
    }
    #[test]
    fn compiled_sweep__structure_reused_state_never() {
        let mut ops = vec![];
        for l in 0..6 { for q in 0..8 { ops.push(format!(r#"{{"gate":"ry","qubits":[{q}],"params":["a*{}"]}}"#, l + q + 1)); } for q in 0..7 { ops.push(format!(r#"{{"gate":"cx","qubits":[{q},{}]}}"#, q + 1)); } }
        let t = format!("sweep-{}", std::process::id());
        let go = |x: &str| text("compiled_sweep", &format!(r#"{{"tenant":"{t}","circuit":{{"qubits":8,"ops":[{}]}},"values":[{{"a":0.1}},{{"a":0.2}},{{"a":0.3}}],"observable":[["ZIIIIIII",1]]{x}}}"#, ops.join(",")));
        let r = go("");
        assert!(r.f("structure_hits").unwrap() == 2.0 && r.f("largest_state_difference").unwrap() < 1e-10 && r.f("blocks").unwrap() < ops.len() as f64);
        let e = r.floats("energies").unwrap();
        assert!((e[0] - e[1]).abs() > 1e-3 && (e[1] - e[2]).abs() > 1e-3);
        assert_eq!(go("").f("structure_hits").unwrap(), 3.0);
        // another basis, block width or tenant never shares a plan
        assert_eq!(go(r#","basis":"ibm""#).f("structure_misses").unwrap(), 1.0);
        assert_eq!(go(r#","block_qubits":2"#).f("structure_misses").unwrap(), 1.0);
        let q = Circuit::new(1); assert_ne!(structure(&q, "a", 3, "x"), structure(&q, "b", 3, "x"));
    }
    #[test]
    fn check_equivalence__three_honest_answers() {
        assert_eq!(ex("check_equivalence").s("verdict").unwrap(), "equivalent");
        let mut rng = Rng::new(6);
        let q = random(14, 60, &["h", "t", "cx", "rx"], &mut rng);
        let mut p = q.clone(); p.g("t", &[3]).g("h", &[5]).g("h", &[5]).g("tdg", &[3]);
        let go = |a: &Circuit, b: &Circuit, x: usize| call("check_equivalence", &obj! {"a" => a.to_json(), "b" => b.to_json(), "node_limit" => x}).s("verdict").unwrap().to_string();
        assert!(["equivalent", "probably equivalent"].contains(&go(&q, &p, 20_000).as_str()));
        let mut d = Circuit::new(14); d.g("t", &[0]); d.ops.extend(q.ops.clone()); d.g("x", &[2]);
        let v = go(&q, &d, 100_000);
        assert!(v == "different" || v == "timeout", "{v}");
        let mut wide = Circuit::new(12); for i in 0..12 { wide.r("ry", &[i], &[0.3 + i as f64]); } for i in 0..11 { wide.g("cx", &[i, i + 1]); }
        let mut other = wide.clone(); other.g("x", &[0]);
        assert_eq!(go(&wide, &other, 50_000), "different");
        let w = random(16, 200, &["h", "t", "cx", "ry"], &mut rng); let w2 = random(16, 200, &["h", "t", "cx", "ry"], &mut rng);
        assert_eq!(go(&w, &w2, 40), "timeout");
        let cl = random(30, 200, &["h", "s", "cx"], &mut rng); let mut cl2 = cl.clone(); cl2.g("z", &[4]);
        assert_eq!((go(&cl, &cl, 10).as_str(), go(&cl, &cl2, 10).as_str()), ("equivalent", "different"));
        let _ = I;
    }
}
