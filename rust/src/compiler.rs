//! Compiler research: equality saturation, ZX fusion, path sums, weighted model counting,
//! type and Hoare-logic checks, ancilla pebbling, SSA, certificates, superoptimisation,
//! decompilation and cost models.
use crate::circuit::{Circuit, Gate};
use crate::json::{J, R};
use crate::num::{Mat, C, ONE, ZERO};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::f64::consts::PI;

fn unitary_of(c: &Circuit) -> R<Mat> {
    if c.n > 8 { return Err("this check is limited to 8 qubits".into()); }
    crate::compile::unitary(c)
}
/// Distance between unitaries ignoring global phase.
fn phase_distance(a: &Mat, b: &Mat) -> f64 {
    let tr = a.dag().mul(b).trace();
    let phase = if tr.abs() > 1e-12 { C::expi(tr.arg()) } else { ONE };
    a.scale(phase).max_diff(b)
}

// ── equality saturation ─────────────────────────────────────────────────────
type Term = Vec<(String, Vec<usize>)>;
fn inverse_pair(a: &str, b: &str) -> bool { matches!((a, b), ("h", "h") | ("x", "x") | ("y", "y") | ("z", "z") | ("cx", "cx") | ("cz", "cz") | ("swap", "swap") | ("s", "sdg") | ("sdg", "s") | ("t", "tdg") | ("tdg", "t")) }
/// Every program reachable by one rewrite.
fn rewrites(t: &Term) -> Vec<Term> {
    let mut out = vec![];
    let splice = |i: usize, len: usize, with: &[(&str, &[usize])]| { let mut n: Term = t[..i].to_vec(); n.extend(with.iter().map(|(g, q)| (g.to_string(), q.to_vec()))); n.extend_from_slice(&t[i + len..]); n };
    for i in 0..t.len() {
        let (g, q) = (&t[i].0, &t[i].1);
        if i + 1 < t.len() {
            let (g2, q2) = (&t[i + 1].0, &t[i + 1].1);
            if q == q2 && inverse_pair(g, g2) { out.push(splice(i, 2, &[])); }
            if q == q2 { match (g.as_str(), g2.as_str()) { ("t", "t") => out.push(splice(i, 2, &[("s", q)])), ("s", "s") => out.push(splice(i, 2, &[("z", q)])), ("tdg", "tdg") => out.push(splice(i, 2, &[("sdg", q)])), ("sdg", "sdg") => out.push(splice(i, 2, &[("z", q)])), _ => {} } }
            // commutation: disjoint wires, diagonal gates together, diagonals through a control, x through a target
            let disjoint = q.iter().all(|w| !q2.contains(w));
            let diag = |n: &str| matches!(n, "z" | "s" | "sdg" | "t" | "tdg" | "cz");
            let through = |a: (&str, &[usize]), b: (&str, &[usize])| a.0 == "cx" && ((diag(b.0) && b.1.len() == 1 && b.1[0] == a.1[0]) || (b.0 == "x" && b.1[0] == a.1[1]));
            if disjoint || (diag(g) && diag(g2)) || through((g, q), (g2, q2)) || through((g2, q2), (g, q)) { let mut n = t.clone(); n.swap(i, i + 1); out.push(n); }
        }
        if i + 2 < t.len() && t[i + 1].1 == *q && t[i + 2].1 == *q && g == "h" && t[i + 2].0 == "h" {
            match t[i + 1].0.as_str() { "x" => out.push(splice(i, 3, &[("z", q)])), "z" => out.push(splice(i, 3, &[("x", q)])), _ => {} }
        }
        if i + 4 < t.len() && g == "h" && t[i + 1].0 == "h" && t[i + 2].0 == "cx" && t[i + 3].0 == "h" && t[i + 4].0 == "h" {
            // H⊗H · CX · H⊗H reverses the direction
            let (c, x) = (t[i + 2].1[0], t[i + 2].1[1]);
            let pair = |a: usize, b: usize| (t[i + a].1[0] == c && t[i + b].1[0] == x) || (t[i + a].1[0] == x && t[i + b].1[0] == c);
            if pair(0, 1) && pair(3, 4) { out.push(splice(i, 5, &[("cx", &[x, c])])); }
        }
    }
    out
}
fn cost_of(t: &Term) -> usize { t.iter().map(|g| match g.0.as_str() { "cx" | "cz" | "swap" => 10, "t" | "tdg" => 4, _ => 1 }).sum() }

fn e_graph(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let allowed = ["h", "x", "y", "z", "s", "sdg", "t", "tdg", "cx", "cz", "swap"];
    if circ.ops.len() > 40 || circ.ops.iter().any(|g| !allowed.contains(&g.name.as_str())) { return Err("up to 40 gates from h, x, y, z, s, sdg, t, tdg, cx, cz, swap".into()); }
    let limit = a.u_max("node_limit", 4000, 50_000)?.max(10);
    let start: Term = circ.ops.iter().map(|g| (g.name.clone(), g.qubits.clone())).collect();
    let mut seen: HashSet<Term> = HashSet::from([start.clone()]);
    let mut frontier = vec![start.clone()];
    let mut best = start.clone();
    let mut saturated = true;
    let mut rounds = 0;
    while !frontier.is_empty() {
        rounds += 1;
        let mut next = vec![];
        'outer: for t in &frontier {
            for r in rewrites(t) {
                if seen.len() >= limit { saturated = false; break 'outer; }
                if seen.insert(r.clone()) { if (cost_of(&r), r.len()) < (cost_of(&best), best.len()) { best = r.clone(); } next.push(r); }
            }
        }
        if !saturated { break; }
        next.sort_by_key(cost_of);
        frontier = next;
    }
    let mut out = Circuit::new(circ.n);
    for (g, q) in &best { out.g(g, q); }
    let verified = if circ.n <= 8 { Some(phase_distance(&unitary_of(&circ)?, &unitary_of(&out)?) < 1e-9) } else { None };
    Ok(obj! {"circuit" => out.to_json(), "cost_before" => cost_of(&start), "cost_after" => cost_of(&best), "gates_before" => start.len(), "gates_after" => best.len(), "programs_explored" => seen.len(), "saturated" => saturated, "rounds" => rounds, "unitary_verified" => verified})
}

// ── ZX spiders ──────────────────────────────────────────────────────────────
struct Zx { kind: Vec<u8>, phase: Vec<f64>, edges: BTreeMap<(usize, usize), (usize, usize)> } // (plain, hadamard) counts
impl Zx {
    fn add(&mut self, kind: u8, phase: f64) -> usize { self.kind.push(kind); self.phase.push(phase); self.kind.len() - 1 }
    fn link(&mut self, a: usize, b: usize, hadamard: bool) { let e = self.edges.entry((a.min(b), a.max(b))).or_insert((0, 0)); if hadamard { e.1 += 1; } else { e.0 += 1; } }
}
/// Translate to a ZX diagram and apply spider fusion, identity removal and Hopf cancellation.
fn zx_simplify(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 100 || circ.ops.len() > 2000 { return Err("limit is 100 qubits and 2000 gates".into()); }
    // kinds: 0 boundary, 1 Z spider, 2 removed
    let mut g = Zx { kind: vec![], phase: vec![], edges: BTreeMap::new() };
    let mut wire: Vec<(usize, bool)> = (0..circ.n).map(|_| (g.add(0, 0.0), false)).collect();
    let spider = |g: &mut Zx, wire: &mut Vec<(usize, bool)>, q: usize, phase: f64| -> usize { let v = g.add(1, phase); let (prev, h) = wire[q]; g.link(prev, v, h); wire[q] = (v, false); v };
    for op in &circ.ops {
        let q = &op.qubits;
        match op.name.as_str() {
            "h" => wire[q[0]].1 ^= true,
            "z" => { spider(&mut g, &mut wire, q[0], PI); }
            "s" => { spider(&mut g, &mut wire, q[0], PI / 2.0); }
            "sdg" => { spider(&mut g, &mut wire, q[0], -PI / 2.0); }
            "t" => { spider(&mut g, &mut wire, q[0], PI / 4.0); }
            "tdg" => { spider(&mut g, &mut wire, q[0], -PI / 4.0); }
            "rz" | "p" => { spider(&mut g, &mut wire, q[0], op.params[0]); }
            // X spiders are Z spiders between Hadamards
            "x" => { wire[q[0]].1 ^= true; spider(&mut g, &mut wire, q[0], PI); wire[q[0]].1 ^= true; }
            "rx" => { wire[q[0]].1 ^= true; spider(&mut g, &mut wire, q[0], op.params[0]); wire[q[0]].1 ^= true; }
            "cz" => { let (x, y) = (spider(&mut g, &mut wire, q[0], 0.0), spider(&mut g, &mut wire, q[1], 0.0)); g.link(x, y, true); }
            "cx" => { let c = spider(&mut g, &mut wire, q[0], 0.0); wire[q[1]].1 ^= true; let t = spider(&mut g, &mut wire, q[1], 0.0); wire[q[1]].1 ^= true; g.link(c, t, true); }
            "barrier" => {}
            other => return Err(format!("ZX translation supports h, x, z, s, t, rz, rx, p, cx and cz; not '{other}'")),
        }
    }
    for q in 0..circ.n { let v = g.add(0, 0.0); let (prev, h) = wire[q]; g.link(prev, v, h); }
    let spiders_before = g.kind.iter().filter(|&&k| k == 1).count();
    let (mut fused, mut identities, mut hopf) = (0, 0, 0);
    loop {
        let mut changed = false;
        // Hopf law: parallel Hadamard edges between Z spiders cancel in pairs
        for e in g.edges.values_mut() { if e.1 >= 2 { hopf += e.1 / 2; e.1 %= 2; changed = true; } }
        g.edges.retain(|_, e| e.0 + e.1 > 0);
        let fuse = g.edges.iter().find(|(&(a, b), e)| e.0 > 0 && g.kind[a] == 1 && g.kind[b] == 1 && a != b).map(|(&k, &e)| (k, e));
        if let Some(((a, b), (plain, had))) = fuse {
            g.edges.remove(&(a, b));
            g.phase[a] += g.phase[b];
            // extra plain edges become harmless self-loops; a Hadamard self-loop adds π
            let _ = plain;
            g.phase[a] += PI * had as f64;
            g.kind[b] = 2;
            let moved: Vec<((usize, usize), (usize, usize))> = g.edges.iter().filter(|(k, _)| k.0 == b || k.1 == b).map(|(k, v)| (*k, *v)).collect();
            for (k, v) in moved {
                g.edges.remove(&k);
                let other = if k.0 == b { k.1 } else { k.0 };
                if other == a || other == b { g.phase[a] += PI * v.1 as f64; continue; }
                for _ in 0..v.0 { g.link(a, other, false); }
                for _ in 0..v.1 { g.link(a, other, true); }
            }
            fused += 1;
            changed = true;
        } else {
            // a phase-free spider of degree two is just a wire
            for v in 0..g.kind.len() {
                if g.kind[v] != 1 || (g.phase[v] / (2.0 * PI) - (g.phase[v] / (2.0 * PI)).round()).abs() > 1e-9 { continue; }
                let around: Vec<(usize, bool)> = g.edges.iter().filter(|(k, _)| k.0 == v || k.1 == v).flat_map(|(k, e)| { let o = if k.0 == v { k.1 } else { k.0 }; std::iter::repeat_n((o, false), e.0).chain(std::iter::repeat_n((o, true), e.1)) }).collect();
                if around.len() == 2 && around[0].0 != v && around[0].0 != around[1].0 {
                    g.edges.retain(|k, _| k.0 != v && k.1 != v);
                    g.link(around[0].0, around[1].0, around[0].1 ^ around[1].1);
                    g.kind[v] = 2;
                    identities += 1;
                    changed = true;
                    break;
                }
            }
        }
        if !changed { break; }
    }
    let norm = |p: f64| { let v = p.rem_euclid(2.0 * PI); if (v - 2.0 * PI).abs() < 1e-9 { 0.0 } else { v } };
    let spiders: Vec<J> = (0..g.kind.len()).filter(|&v| g.kind[v] != 2).map(|v| obj! {"id" => v, "type" => if g.kind[v] == 0 { "boundary" } else { "Z" }, "phase" => norm(g.phase[v])}).collect();
    let edges: Vec<J> = g.edges.iter().flat_map(|(k, e)| std::iter::repeat_n(obj! {"from" => k.0, "to" => k.1, "hadamard" => false}, e.0).chain(std::iter::repeat_n(obj! {"from" => k.0, "to" => k.1, "hadamard" => true}, e.1))).collect();
    let after = g.kind.iter().filter(|&&k| k == 1).count();
    let t_count = (0..g.kind.len()).filter(|&v| g.kind[v] == 1 && { let x = g.phase[v] / (PI / 2.0); (x - x.round()).abs() > 1e-9 }).count();
    Ok(obj! {"spiders_before" => spiders_before, "spiders_after" => after, "fused" => fused, "identities_removed" => identities, "hopf_cancellations" => hopf, "non_clifford_spiders" => t_count, "spiders" => J::Arr(spiders), "edges" => J::Arr(edges), "note" => "scalar factors are not tracked; the diagram is equal up to a constant"})
}

// ── path sums, symbolic execution, model counting ───────────────────────────
type Poly = BTreeMap<u64, u8>; // XOR of monomials; each monomial is a variable mask
fn xor_into(a: &mut Poly, b: &Poly) { for (&m, &v) in b { if a.remove(&m).is_none() { a.insert(m, v); } } }
fn and(a: &Poly, b: &Poly) -> Poly { let mut out = Poly::new(); for &x in a.keys() { for &y in b.keys() { if out.remove(&(x | y)).is_none() { out.insert(x | y, 1); } } } out }
fn show(p: &Poly, names: &[String]) -> String { if p.is_empty() { return "0".into(); } p.keys().map(|&m| if m == 0 { "1".to_string() } else { (0..names.len()).filter(|i| m >> i & 1 == 1).map(|i| names[i].clone()).collect::<Vec<_>>().join("·") }).collect::<Vec<_>>().join(" ⊕ ") }

/// Sum-over-paths form: output wires as Boolean polynomials and an eighth-turn phase polynomial.
fn path_sum(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 32 { return Err("limit is 32 qubits".into()); }
    let mut names: Vec<String> = (0..circ.n).map(|q| format!("x{q}")).collect();
    let mut wire: Vec<Poly> = (0..circ.n).map(|q| Poly::from([(1u64 << q, 1)])).collect();
    let mut phase: Vec<(u8, Poly)> = vec![]; // (eighth turns, boolean function)
    let mut paths = 0;
    for g in &circ.ops {
        let q = &g.qubits;
        match g.name.as_str() {
            "x" => xor_into(&mut wire[q[0]], &Poly::from([(0, 1)])),
            "cx" => { let c = wire[q[0]].clone(); xor_into(&mut wire[q[1]], &c); }
            "ccx" => { let p = and(&wire[q[0]], &wire[q[1]]); xor_into(&mut wire[q[2]], &p); }
            "swap" => wire.swap(q[0], q[1]),
            "z" => phase.push((4, wire[q[0]].clone())),
            "s" => phase.push((2, wire[q[0]].clone())),
            "sdg" => phase.push((6, wire[q[0]].clone())),
            "t" => phase.push((1, wire[q[0]].clone())),
            "tdg" => phase.push((7, wire[q[0]].clone())),
            "cz" => phase.push((4, and(&wire[q[0]], &wire[q[1]]))),
            "h" => {
                if names.len() >= 60 { return Err("too many Hadamards for this representation".into()); }
                let v = 1u64 << names.len();
                names.push(format!("y{paths}"));
                paths += 1;
                let new = Poly::from([(v, 1)]);
                phase.push((4, and(&wire[q[0]], &new)));
                wire[q[0]] = new;
            }
            "barrier" => {}
            other => return Err(format!("path sums support x, cx, ccx, swap, z, s, t, cz and h; not '{other}'")),
        }
        if phase.len() > 4000 || wire.iter().any(|p| p.len() > 2000) { return Err("the symbolic form grew too large".into()); }
    }
    // merge terms over the same function
    let mut merged: BTreeMap<Vec<u64>, u8> = BTreeMap::new();
    for (k, p) in &phase { if !p.is_empty() { let e = merged.entry(p.keys().copied().collect()).or_insert(0); *e = (*e + k) % 8; } }
    merged.retain(|_, k| *k != 0);
    let terms: Vec<J> = merged.iter().map(|(m, &k)| obj! {"eighth_turns" => usize::from(k), "function" => show(&m.iter().map(|&x| (x, 1)).collect(), &names)}).collect();
    // evaluate amplitudes by summing over path variables when small enough
    let mut checked = None;
    if paths <= 16 && circ.n <= 8 {
        let u = unitary_of(&circ)?;
        let eval = |p: &[u64], a: u64| p.iter().fold(0u8, |acc, &m| acc ^ u8::from(a & m == m));
        let norm = 2f64.powf(-(paths as f64) / 2.0);
        let mut worst: f64 = 0.0;
        for input in 0..1u64 << circ.n {
            let mut out = vec![ZERO; 1 << circ.n];
            for y in 0..1u64 << paths {
                let assign = input | y << circ.n;
                let total: u32 = merged.iter().map(|(m, &k)| u32::from(eval(m, assign)) * u32::from(k)).sum();
                let index: usize = (0..circ.n).map(|q| (eval(&wire[q].keys().copied().collect::<Vec<_>>(), assign) as usize) << q).sum();
                out[index] += C::expi(PI / 4.0 * f64::from(total)).scale(norm);
            }
            for (i, &v) in out.iter().enumerate() { worst = worst.max((v - u.at(i, input as usize)).abs()); }
        }
        checked = Some(worst);
    }
    Ok(obj! {"outputs" => wire.iter().map(|p| show(p, &names)).collect::<Vec<_>>(), "phase_terms" => J::Arr(terms), "path_variables" => paths, "amplitude_error_vs_matrix" => checked})
}

/// Exact weighted model counting of a CNF formula with component caching.
fn model_count(a: &J) -> R {
    let n = a.u_max("variables", 0, 200)?;
    let clauses: Vec<Vec<i64>> = a.arr("clauses")?.iter().map(|c| crate::json::nums(c, "clause").map(|v| v.into_iter().map(|x| x as i64).collect())).collect::<R<_>>()?;
    if n == 0 || clauses.iter().flatten().any(|&l| l == 0 || l.unsigned_abs() as usize > n) { return Err("literals are ±1..±variables".into()); }
    let weight = if a.has("weights") { a.floats("weights")? } else { vec![0.5; n] };
    if weight.len() != n { return Err("give one weight (probability of true) per variable".into()); }
    let mut cache: HashMap<String, f64> = HashMap::new();
    let mut calls = 0usize;
    fn solve(cl: Vec<Vec<i64>>, w: &[f64], cache: &mut HashMap<String, f64>, calls: &mut usize) -> R<f64> {
        if cl.is_empty() { return Ok(1.0); }
        if cl.iter().any(Vec::is_empty) { return Ok(0.0); }
        let key = format!("{cl:?}");
        if let Some(&v) = cache.get(&key) { return Ok(v); }
        *calls += 1;
        if *calls > 200_000 { return Err("the formula is too hard for exact counting here".into()); }
        let lit = cl.iter().find(|c| c.len() == 1).map_or_else(|| cl.iter().min_by_key(|c| c.len()).map_or(1, |c| c[0]), |c| c[0]);
        let v = lit.unsigned_abs() as usize - 1;
        let mut total = 0.0;
        for value in [true, false] {
            let t = if value { v as i64 + 1 } else { -(v as i64 + 1) };
            let reduced: Vec<Vec<i64>> = cl.iter().filter(|c| !c.contains(&t)).map(|c| c.iter().copied().filter(|&l| l != -t).collect()).collect();
            total += if value { w[v] } else { 1.0 - w[v] } * solve(reduced, w, cache, calls)?;
        }
        cache.insert(key, total);
        Ok(total)
    }
    let p = solve(clauses, &weight, &mut cache, &mut calls)?;
    let unweighted = !a.has("weights") && n <= 52;
    Ok(obj! {"weighted_count" => p, "models" => unweighted.then(|| (p * 2f64.powi(n as i32)).round()), "branch_calls" => calls})
}

// ── types, Hoare logic, SSA ─────────────────────────────────────────────────
/// Linear (no-cloning) and ancilla-discipline checks on a circuit.
fn type_check(a: &J) -> R {
    let n = a.u_max("qubits", 0, 10_000)?;
    let ops = a.arr("operations")?;
    let ancillas = a.uints("ancillas").unwrap_or_default();
    let mut state: Vec<&str> = (0..n).map(|q| if ancillas.contains(&q) { "clean" } else { "live" }).collect();
    let mut errors = vec![];
    for (i, o) in ops.iter().enumerate() {
        let gate = o.s("gate")?;
        let qs = o.uints("qubits")?;
        if qs.iter().any(|&q| q >= n) { errors.push(format!("operation {i}: unknown qubit")); continue; }
        let mut seen = HashSet::new();
        if !qs.iter().all(|q| seen.insert(*q)) { errors.push(format!("operation {i}: '{gate}' uses a qubit twice, which would clone it")); }
        for &q in &qs {
            if state[q] == "consumed" && gate != "reset" { errors.push(format!("operation {i}: qubit {q} was already measured")); }
            match gate { "measure" => state[q] = "consumed", "reset" => state[q] = if ancillas.contains(&q) { "clean" } else { "live" }, "uncompute" => state[q] = "clean", _ => if ancillas.contains(&q) { state[q] = "dirty" } }
        }
    }
    for &q in &ancillas { if q < n && state[q] == "dirty" { errors.push(format!("ancilla {q} is released while still entangled; uncompute it first")); } }
    Ok(obj! {"well_typed" => errors.is_empty(), "errors" => errors, "final_states" => state.iter().map(|s| s.to_string()).collect::<Vec<_>>(), "rules" => "each qubit is used linearly: no duplication, no use after measurement, ancillas returned clean"})
}

/// Check {P} C {Q} where P and Q are projectors given as Pauli stabilisers.
fn hoare_check(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 8 { return Err("limit is 8 qubits".into()); }
    let dim = 1usize << circ.n;
    let projector = |key: &str| -> R<Mat> {
        let mut p = Mat::id(dim);
        if a.has(key) {
            for s in a.arr(key)? {
                let text = s.as_str().ok_or("stabilisers are strings such as +ZZ or -XI")?;
                let (sign, word) = match text.strip_prefix('-') { Some(w) => (-1.0, w), None => (1.0, text.strip_prefix('+').unwrap_or(text)) };
                let op = crate::sim::h_matrix(&[crate::sim::Pauli::parse(word, sign, circ.n)?], circ.n);
                p = p.mul(&Mat::id(dim).add(&op).scale(crate::num::c(0.5, 0.0)));
            }
        }
        Ok(p)
    };
    let (pre, post) = (projector("precondition")?, projector("postcondition")?);
    if pre.frob() < 1e-9 { return Err("the precondition is contradictory".into()); }
    let u = unitary_of(&circ)?;
    // holds when C maps the range of P inside the range of Q: (I - Q) U P = 0
    let leak = Mat::id(dim).sub(&post).mul(&u).mul(&pre).frob() / pre.frob();
    Ok(obj! {"holds" => leak < 1e-9, "violation" => leak, "weakest_precondition_dimension" => u.dag().mul(&post).mul(&u).trace().re.round()})
}

/// Quantum SSA: every gate consumes wire versions and defines new ones.
fn quantum_ssa(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.ops.len() > 5000 { return Err("limit is 5000 operations".into()); }
    let mut version = vec![0usize; circ.n];
    let mut lines = vec![];
    let mut producer: HashMap<(usize, usize), usize> = HashMap::new();
    let mut deps = vec![];
    for (i, g) in circ.ops.iter().enumerate() {
        let uses: Vec<String> = g.qubits.iter().map(|&q| format!("%q{q}.{}", version[q])).collect();
        deps.push(g.qubits.iter().filter_map(|&q| producer.get(&(q, version[q])).copied()).collect::<HashSet<_>>().into_iter().collect::<Vec<_>>());
        let defs: Vec<String> = g.qubits.iter().map(|&q| { version[q] += 1; producer.insert((q, version[q]), i); format!("%q{q}.{}", version[q]) }).collect();
        let params = if g.params.is_empty() { String::new() } else { format!("({})", g.params.iter().map(|p| format!("{p}")).collect::<Vec<_>>().join(", ")) };
        lines.push(format!("{} = {}{params} {}", defs.join(", "), g.name, uses.join(", ")));
    }
    Ok(obj! {"ssa" => lines, "dependencies" => J::Arr(deps.into_iter().map(|mut d| { d.sort_unstable(); J::from(d) }).collect()), "final_versions" => version})
}

/// Reversible pebble game on a dependency chain or DAG: ancillas against recomputation.
fn pebbling(a: &J) -> R {
    let n = a.u_max("nodes", 8, 20)?.max(1);
    let deps: Vec<Vec<usize>> = if a.has("dependencies") { a.arr("dependencies")?.iter().map(|d| crate::json::nums(d, "deps").map(|v| v.into_iter().map(|x| x as usize).collect())).collect::<R<_>>()? } else { (0..n).map(|i| if i == 0 { vec![] } else { vec![i - 1] }).collect() };
    if deps.len() != n || deps.iter().enumerate().any(|(i, d)| d.iter().any(|&j| j >= i)) { return Err("give one dependency list per node, referring to earlier nodes".into()); }
    let budget = a.u_max("max_pebbles", n, 20)?;
    let outputs: Vec<usize> = if a.has("outputs") { a.uints("outputs")? } else { vec![n - 1] };
    let goal: u32 = outputs.iter().fold(0, |m, &o| m | 1 << o.min(n - 1));
    // shortest move sequence: compute or uncompute a node whose inputs are present
    let mut from = vec![u32::MAX; 1 << n];
    from[0] = 0;
    let mut queue = std::collections::VecDeque::from([0u32]);
    while let Some(s) = queue.pop_front() {
        if s == goal { break; }
        for v in 0..n {
            if !deps[v].iter().all(|&d| s >> d & 1 == 1) { continue; }
            let t = s ^ 1 << v;
            if t.count_ones() as usize > budget || from[t as usize] != u32::MAX { continue; }
            from[t as usize] = s;
            queue.push_back(t);
        }
    }
    if from[goal as usize] == u32::MAX { return Err(format!("{budget} pebbles are not enough for this graph")); }
    let mut moves = vec![];
    let mut s = goal;
    while s != 0 { let p = from[s as usize]; let v = (s ^ p).trailing_zeros() as usize; moves.push(obj! {"node" => v, "action" => if s >> v & 1 == 1 { "compute" } else { "uncompute" }, "pebbles" => s.count_ones() as usize}); s = p; }
    moves.reverse();
    let peak = moves.iter().map(|m| m.f_or("pebbles", 0.0).unwrap_or(0.0) as usize).max().unwrap_or(0);
    Ok(obj! {"steps" => moves.len(), "peak_ancillas" => peak, "clean_at_end" => true, "moves" => J::Arr(moves)})
}

/// Optimise, then emit a certificate that can be re-checked without trusting the optimiser.
fn certified_compile(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let hash = |c: &Circuit| crate::num::sha256(crate::platform::canonical(&c.to_json()).as_bytes());
    if let Some(cert) = a.get("certificate") {
        let out = Circuit::from_json(cert.get("compiled").ok_or("certificate has no compiled circuit")?, None)?;
        let ok = hash(&circ) == cert.s("source_sha256")? && hash(&out) == cert.s("compiled_sha256")? && out.n == circ.n && phase_distance(&unitary_of(&circ)?, &unitary_of(&out)?) < 1e-8;
        return Ok(obj! {"valid" => ok});
    }
    let basis = a.s_or("basis", "ibm");
    let out = crate::compile::translate(&circ, basis)?;
    let err = phase_distance(&unitary_of(&circ)?, &unitary_of(&out)?);
    if err > 1e-8 { return Err("the compiled circuit failed verification and was withheld".into()); }
    Ok(obj! {"certificate" => obj!{"source_sha256" => hash(&circ), "compiled_sha256" => hash(&out), "compiled" => out.to_json(), "basis" => basis, "claim" => "equal unitaries up to global phase", "error" => err}})
}

/// Exhaustive search for the shortest Clifford+T circuit with the same unitary.
fn superoptimize(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 2 { return Err("superoptimisation is exhaustive and limited to 2 qubits".into()); }
    let target = unitary_of(&circ)?;
    let max_len = a.u_max("max_gates", 4, 6)?;
    let mut alphabet: Vec<(&str, Vec<usize>)> = vec![];
    for q in 0..circ.n { for g in ["h", "x", "y", "z", "s", "sdg", "t", "tdg"] { alphabet.push((g, vec![q])); } }
    if circ.n == 2 { alphabet.extend([("cx", vec![0, 1]), ("cx", vec![1, 0]), ("cz", vec![0, 1]), ("swap", vec![0, 1])]); }
    let mats: Vec<Mat> = alphabet.iter().map(|(g, q)| { let mut c = Circuit::new(circ.n); c.g(g, q); crate::compile::unitary(&c) }).collect::<R<_>>()?;
    let key = |m: &Mat| { let lead = m.d.iter().find(|x| x.abs() > 1e-6).copied().unwrap_or(ONE); let ph = C::expi(-lead.arg()); m.d.iter().map(|&x| { let v = x * ph; ((v.re * 1e6).round() as i64, (v.im * 1e6).round() as i64) }).collect::<Vec<_>>() };
    let want = key(&target);
    let id = Mat::id(1 << circ.n);
    let mut seen = HashSet::from([key(&id)]);
    let mut frontier = vec![(id, Vec::<usize>::new())];
    let mut found = (key(&Mat::id(1 << circ.n)) == want).then(Vec::new);
    for _ in 0..max_len {
        if found.is_some() { break; }
        let mut next = vec![];
        'level: for (m, word) in &frontier {
            for (k, g) in mats.iter().enumerate() {
                let p = g.mul(m);
                let pk = key(&p);
                if seen.insert(pk.clone()) {
                    let mut w = word.clone();
                    w.push(k);
                    if pk == want { found = Some(w); break 'level; }
                    next.push((p, w));
                }
            }
            if seen.len() > 400_000 { break; }
        }
        frontier = next;
    }
    let out = found.map(|w| { let mut c = Circuit::new(circ.n); for k in w { c.g(alphabet[k].0, &alphabet[k].1); } c });
    Ok(obj! {"found" => out.is_some(), "gates_before" => circ.ops.len(), "gates_after" => out.as_ref().map(|c| c.ops.len()), "circuit" => out.as_ref().map(Circuit::to_json), "distinct_unitaries_explored" => seen.len(), "optimal_up_to_length" => max_len})
}

/// Recognise named blocks in a flat gate list.
fn decompile(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let ops = &circ.ops;
    let mut found = vec![];
    let mut used = vec![false; ops.len()];
    let is = |g: &Gate, name: &str, q: &[usize]| g.name == name && g.qubits == q;
    for i in 0..ops.len() {
        if used[i] { continue; }
        let g = &ops[i];
        let mut take = |len: usize, name: String, used: &mut Vec<bool>| { for k in 0..len { used[i + k] = true; } found.push(obj! {"block" => name, "start" => i, "length" => len}); };
        if g.name == "cx" && i + 2 < ops.len() {
            let (c, t) = (g.qubits[0], g.qubits[1]);
            if is(&ops[i + 1], "cx", &[t, c]) && is(&ops[i + 2], "cx", &[c, t]) { take(3, format!("swap q{c} q{t}"), &mut used); continue; }
            if ops[i + 1].name == "rz" && ops[i + 1].qubits == [t] && is(&ops[i + 2], "cx", &[c, t]) { take(3, format!("rzz({}) q{c} q{t}", ops[i + 1].params[0]), &mut used); continue; }
        }
        if g.name == "h" {
            if i + 2 < ops.len() && ops[i + 2].name == "h" && ops[i + 2].qubits == g.qubits && ops[i + 1].qubits == g.qubits && matches!(ops[i + 1].name.as_str(), "x" | "z" | "rz") {
                let new = match ops[i + 1].name.as_str() { "x" => "z", "z" => "x", _ => "rx" };
                take(3, format!("{new} q{}", g.qubits[0]), &mut used);
                continue;
            }
            // GHZ preparation: h then a chain of cx from the same or previous qubit
            let mut len = 1;
            let mut last = g.qubits[0];
            let mut reached = HashSet::from([last]);
            while i + len < ops.len() && ops[i + len].name == "cx" && (ops[i + len].qubits[0] == last || ops[i + len].qubits[0] == g.qubits[0]) && reached.insert(ops[i + len].qubits[1]) { last = ops[i + len].qubits[1]; len += 1; }
            if len > 1 { take(len, if len == 2 { format!("Bell pair q{} q{last}", g.qubits[0]) } else { format!("GHZ state on {len} qubits") }, &mut used); continue; }
            // QFT: h followed by controlled phases with halving angles
            let mut len = 1;
            let mut angle = PI / 2.0;
            while i + len < ops.len() && ops[i + len].name == "cp" && ops[i + len].qubits.contains(&g.qubits[0]) && (ops[i + len].params[0] - angle).abs() < 1e-9 { len += 1; angle /= 2.0; }
            if len > 1 { take(len, format!("QFT stage on q{}", g.qubits[0]), &mut used); }
        }
    }
    Ok(obj! {"blocks" => J::Arr(found), "gates_recognised" => used.iter().filter(|&&u| u).count(), "gates_total" => ops.len()})
}

/// Cost of one circuit under a hardware cost model.
fn cost_model(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let model = a.get("model");
    let get = |k: &str, d: f64| model.and_then(|m| m.get(k)).and_then(J::as_f64).unwrap_or(d);
    let (t1q, t2q, tm) = (get("single_qubit_ns", 35.0), get("two_qubit_ns", 300.0), get("measure_ns", 1000.0));
    let (e1, e2, em) = (get("single_qubit_error", 3e-4), get("two_qubit_error", 8e-3), get("readout_error", 1.5e-2));
    let coherence = get("coherence_us", 100.0) * 1000.0;
    let mut free = vec![0.0f64; circ.n];
    let mut ok = 1.0;
    let mut counts = (0, 0, 0);
    for g in &circ.ops {
        if g.name == "barrier" { continue; }
        let (dur, err) = if g.name == "measure" { counts.2 += 1; (tm, em) } else if g.qubits.len() == 1 { counts.0 += 1; (t1q, e1) } else { counts.1 += 1; (t2q * (g.qubits.len() - 1) as f64, e2 * (g.qubits.len() - 1) as f64) };
        let start = g.qubits.iter().map(|&q| free[q]).fold(0.0, f64::max);
        for &q in &g.qubits { free[q] = start + dur; }
        ok *= 1.0 - err.min(1.0);
    }
    let duration = free.iter().copied().fold(0.0, f64::max);
    let idle = (-duration / coherence).exp();
    Ok(obj! {"single_qubit_gates" => counts.0, "two_qubit_gates" => counts.1, "measurements" => counts.2, "duration_ns" => duration, "gate_success_estimate" => ok, "coherence_factor" => idle, "estimated_success" => ok * idle, "exact" => false})
}

pub const OPS: &[Op] = &[
    Op { name: "e_graph", group: "Compiler research", summary: "Equality saturation over circuit rewrite rules with cost extraction", run: e_graph,
        ids: "AR-005 AR-194 AR-195", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[1]},{"gate":"cx","qubits":[0,1]},{"gate":"h","qubits":[0]},{"gate":"h","qubits":[1]},{"gate":"cx","qubits":[1,0]},{"gate":"t","qubits":[0]},{"gate":"t","qubits":[0]}]}}"# },
    Op { name: "zx_simplify", group: "Compiler research", summary: "ZX diagram translation with fusion, identity and Hopf rules", run: zx_simplify,
        ids: "", partial: "AR-012", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"h","qubits":[1]},{"gate":"h","qubits":[1]}]}}"# },
    Op { name: "path_sum", group: "Compiler research", summary: "Symbolic sum-over-paths execution, checked against the matrix", run: path_sum,
        ids: "AR-014 AR-199", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"h","qubits":[1]},{"gate":"ccx","qubits":[0,1,2]},{"gate":"s","qubits":[2]}]}}"# },
    Op { name: "model_count", group: "Compiler research", summary: "Exact weighted model counting", run: model_count,
        ids: "AR-198", partial: "", example: r#"{"variables":3,"clauses":[[1,2],[-2,3]]}"# },
    Op { name: "type_check", group: "Compiler research", summary: "Linear types: no cloning, no use after measurement, clean ancillas", run: type_check,
        ids: "AR-202", partial: "AR-201 AR-205", example: r#"{"qubits":3,"ancillas":[2],"operations":[{"gate":"ccx","qubits":[0,1,2]},{"gate":"cx","qubits":[0,0]},{"gate":"measure","qubits":[0]}]}"# },
    Op { name: "hoare_check", group: "Compiler research", summary: "Hoare triples over stabiliser projectors", run: hoare_check,
        ids: "AR-200", partial: "", example: r#"{"precondition":["ZI","IZ"],"postcondition":["XX","ZZ"],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "quantum_ssa", group: "Compiler research", summary: "Static single assignment form with dependencies", run: quantum_ssa,
        ids: "AR-213", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.5]}]}}"# },
    Op { name: "pebbling", group: "Compiler research", summary: "Reversible pebble game: fewest moves within an ancilla budget", run: pebbling,
        ids: "AR-206", partial: "AR-205", example: r#"{"nodes":4,"max_pebbles":3}"# },
    Op { name: "certified_compile", group: "Compiler research", summary: "Compile with a re-checkable equivalence certificate", run: certified_compile,
        ids: "AR-214", partial: "", example: r#"{"basis":"ibm","circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"swap","qubits":[0,1]}]}}"# },
    Op { name: "superoptimize", group: "Compiler research", summary: "Exhaustive shortest-circuit search on one or two qubits", run: superoptimize,
        ids: "AR-215", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,0]},{"gate":"cx","qubits":[0,1]},{"gate":"h","qubits":[0]},{"gate":"z","qubits":[0]},{"gate":"h","qubits":[0]}]}}"# },
    Op { name: "decompile", group: "Compiler research", summary: "Recognise swaps, rotations, Bell and GHZ preparations and QFT stages", run: decompile,
        ids: "AR-217", partial: "", example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[0,2]},{"gate":"cx","qubits":[2,0]},{"gate":"cx","qubits":[0,2]}]}}"# },
    Op { name: "cost_model", group: "Compiler research", summary: "Duration and success estimate under a hardware cost model", run: cost_model,
        ids: "AR-218", partial: "AR-216", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"measure","qubits":[0],"clbits":[0]}],"clbits":1}}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn e_graph__finds_cheaper_equivalent() {
        let r = ex("e_graph");
        assert!(r.b_or("unitary_verified", false), "{r}");
        assert!(r.f("cost_after").unwrap() < r.f("cost_before").unwrap() / 2.0, "{r}");
    }
    #[test]
    fn zx_simplify__fuses_spiders() {
        let r = ex("zx_simplify");
        assert!(r.f("spiders_after").unwrap() < r.f("spiders_before").unwrap(), "{r}");
        let t = call("zx_simplify", r#"{"circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]},{"gate":"t","qubits":[0]}]}}"#);
        assert_eq!(t.f("spiders_after").unwrap(), 1.0);
        assert_eq!(t.f("non_clifford_spiders").unwrap(), 0.0);
    }
    #[test]
    fn path_sum__amplitudes_match_matrix() { let r = ex("path_sum"); assert!(r.f("amplitude_error_vs_matrix").unwrap() < 1e-9, "{r}"); }
    #[test]
    fn model_count__counts_models() {
        let r = ex("model_count");
        assert_eq!(r.f("models").unwrap(), 4.0);
    }
    #[test]
    fn type_check__reports_violations() {
        let r = ex("type_check");
        assert!(!r.b_or("well_typed", true));
        assert_eq!(r.arr("errors").unwrap().len(), 2);
    }
    #[test]
    fn hoare_check__bell_preparation() {
        assert!(ex("hoare_check").b_or("holds", false));
        let bad = call("hoare_check", r#"{"precondition":["ZI","IZ"],"postcondition":["-ZZ"],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#);
        assert!(!bad.b_or("holds", true));
    }
    #[test]
    fn quantum_ssa__versions_and_dependencies() {
        let r = ex("quantum_ssa");
        assert_eq!(r.arr("ssa").unwrap()[1].as_str().unwrap(), "%q0.2, %q1.1 = cx %q0.1, %q1.0");
    }
    #[test]
    fn pebbling__fewer_ancillas_cost_more_steps() {
        let tight = ex("pebbling");
        let loose = call("pebbling", r#"{"nodes":4,"max_pebbles":4}"#);
        assert!(tight.f("steps").unwrap() > loose.f("steps").unwrap() - 1.0 && tight.f("peak_ancillas").unwrap() <= 3.0, "{tight} {loose}");
    }
    #[test]
    fn certified_compile__certificate_rechecks() {
        let r = ex("certified_compile");
        let cert = r.get("certificate").unwrap().clone();
        let src = J::parse(super::OPS[8].example).unwrap().get("circuit").unwrap().clone();
        assert!(crate::call("certified_compile", &crate::obj! {"circuit" => src, "certificate" => cert.clone()}).unwrap().b_or("valid", false));
        let other = J::parse(r#"{"qubits":2,"ops":[{"gate":"x","qubits":[0]}]}"#).unwrap();
        assert!(!crate::call("certified_compile", &crate::obj! {"circuit" => other, "certificate" => cert}).unwrap().b_or("valid", true));
    }
    #[test]
    fn superoptimize__finds_shortest() {
        let r = ex("superoptimize");
        assert_eq!(r.f("gates_after").unwrap(), 2.0, "{r}");
    }
    #[test]
    fn decompile__recognises_blocks() {
        let r = ex("decompile");
        assert_eq!(r.f("gates_recognised").unwrap(), 6.0, "{r}");
        assert_eq!(r.arr("blocks").unwrap().len(), 2);
    }
    #[test]
    fn cost_model__estimates() {
        let r = ex("cost_model");
        assert_eq!(r.f("duration_ns").unwrap(), 1335.0);
        assert!(r.f("estimated_success").unwrap() < 1.0);
    }
}
