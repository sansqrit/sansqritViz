//! Alternative representations: decision diagrams, matrix-product states, contraction planning,
//! stabilizer decompositions, Pauli propagation, fermionic Gaussian states and circuit cutting.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, svd, Mat, Rng, C, ONE, ZERO};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap, HashSet};

fn pairs(v: &[C]) -> J { J::from(v.iter().flat_map(|a| [a.re, a.im]).collect::<Vec<f64>>()) }
fn unitary_ops(circ: &Circuit) -> R<Vec<&Gate>> {
    let ops: Vec<&Gate> = circ.ops.iter().filter(|g| g.name != "barrier" && g.name != "delay").collect();
    if ops.iter().any(|g| !g.is_unitary() || g.cond.is_some()) { return Err("this representation needs a unitary circuit".into()); }
    Ok(ops)
}

// ── decision diagrams ───────────────────────────────────────────────────────
/// Weighted decision diagram with interned values and shared nodes (QMDD style).
pub struct Dd { nodes: Vec<(u32, [(u32, u32); 2])>, unique: HashMap<(u32, [(u32, u32); 2]), u32>, values: Vec<C>, index: HashMap<(i64, i64, i32), u32> }
type Edge = (u32, u32); // (node, weight id); node 0 is the terminal

impl Dd {
    pub fn new() -> Dd { let mut d = Dd { nodes: vec![(u32::MAX, [(0, 0); 2])], unique: HashMap::new(), values: vec![], index: HashMap::new() }; d.intern(ZERO); d.intern(ONE); d }
    fn intern(&mut self, v: C) -> u32 {
        // ten digits relative to the size of the number, so that tiny amplitudes of wide states keep their precision
        let top = v.re.abs().max(v.im.abs());
        if !(top > 1e-290) { return if self.values.is_empty() { self.values.push(ZERO); self.index.insert((0, 0, 0), 0); 0 } else { 0 }; }
        let e = (top.log2() + 0.3).floor() as i32;
        let u = 1e10 * 2f64.powi(-e);
        let key = ((v.re * u).round() as i64, (v.im * u).round() as i64, e);
        *self.index.entry(key).or_insert_with(|| { self.values.push(v); (self.values.len() - 1) as u32 })
    }
    /// Normalised node: the first non-zero child weight becomes 1 (global phase pulled up).
    fn node(&mut self, level: u32, mut kids: [Edge; 2]) -> Edge {
        // rounding noise next to a much larger sibling is a cancelled amplitude
        let top = kids.iter().map(|k| self.values[k.1 as usize].abs()).fold(0.0, f64::max);
        for k in kids.iter_mut() { if k.1 == 0 || self.values[k.1 as usize].abs() < 1e-12 * top { *k = (0, 0); } }
        let Some(lead) = kids.iter().find(|k| k.1 != 0).map(|k| self.values[k.1 as usize]) else { return (0, 0) };
        for k in kids.iter_mut() { if k.1 != 0 { let v = self.values[k.1 as usize] * lead.inv(); k.1 = self.intern(v); } }
        let id = match self.unique.get(&(level, kids)) { Some(&i) => i, None => { let i = self.nodes.len() as u32; self.nodes.push((level, kids)); self.unique.insert((level, kids), i); i } };
        (id, self.intern(lead))
    }
    /// Build from a vector; `order[level]` is the qubit decided at that level (top first).
    fn build(&mut self, v: &[C], order: &[usize], level: usize, index: usize) -> Edge {
        if level == order.len() { let w = self.intern(v[index]); return (0, w); }
        let lo = self.build(v, order, level + 1, index);
        let hi = self.build(v, order, level + 1, index | 1 << order[level]);
        self.node(level as u32, [lo, hi])
    }
    fn scaled(&mut self, e: Edge, s: C) -> Edge { let w = self.values[e.1 as usize] * s; (e.0, self.intern(w)) }
    fn add(&mut self, a: Edge, b: Edge, memo: &mut HashMap<(Edge, Edge), Edge>) -> Edge {
        if a.1 == 0 { return b; }
        if b.1 == 0 { return a; }
        let (wa, wb) = (self.values[a.1 as usize], self.values[b.1 as usize]);
        // two multiples of one diagram are a multiple of it
        if a.0 == b.0 { let v = wa + wb; return if v.abs() < 1e-12 * wa.abs().max(wb.abs()) { (0, 0) } else { (a.0, self.intern(v)) }; }
        // the memo holds sums whose first weight is 1, so equal sums at other scales are found again
        if a.1 != 1 { let ratio = self.intern(wb * wa.inv()); let r = self.add((a.0, 1), (b.0, ratio), memo); return if r.1 == 0 { r } else { self.scaled(r, wa) }; }
        if let Some(&r) = memo.get(&(a, b)) { return r; }
        let r = {
            let level = self.nodes[a.0 as usize].0;
            let mut kids = [(0, 0); 2];
            for (i, k) in kids.iter_mut().enumerate() {
                let x = { let ch = self.nodes[a.0 as usize].1[i]; let s = self.values[a.1 as usize]; self.scaled(ch, s) };
                let y = { let ch = self.nodes[b.0 as usize].1[i]; let s = self.values[b.1 as usize]; self.scaled(ch, s) };
                *k = self.add(x, y, memo);
            }
            self.node(level, kids)
        };
        memo.insert((a, b), r);
        r
    }
    /// Expectation of Z on one qubit, visiting every node once.
    pub fn z_last(&self, e: Edge, order: &[usize], q: usize) -> f64 {
        fn go(d: &Dd, n: u32, order: &[usize], q: usize, memo: &mut HashMap<u32, (f64, f64)>) -> (f64, f64) {
            if n == 0 { return (1.0, 0.0); }
            if let Some(v) = memo.get(&n) { return *v; }
            let (level, kids) = d.nodes[n as usize];
            let mut out = (0.0, 0.0);
            for (b, k) in kids.iter().enumerate() {
                if k.1 == 0 { continue; }
                let w = d.values[k.1 as usize].norm2();
                let (a, z) = go(d, k.0, order, q, memo);
                out.0 += w * a;
                out.1 += w * if order[level as usize] == q { if b == 1 { -a } else { a } } else { z };
            }
            memo.insert(n, out);
            out
        }
        let (a, z) = go(self, e.0, order, q, &mut HashMap::new());
        z / a
    }
    pub fn amplitude(&self, e: Edge, order: &[usize], index: usize) -> C {
        let mut v = self.values[e.1 as usize];
        let mut node = e.0;
        while node != 0 { let (level, kids) = self.nodes[node as usize]; let k = kids[index >> order[level as usize] & 1]; v = v * self.values[k.1 as usize]; node = k.0; if k.1 == 0 { return ZERO; } }
        v
    }
    fn size(&self, e: Edge) -> usize {
        let mut seen = HashSet::new();
        let mut stack = vec![e.0];
        while let Some(n) = stack.pop() { if n != 0 && seen.insert(n) { let k = self.nodes[n as usize].1; stack.extend([k[0].0, k[1].0]); } }
        seen.len()
    }
    /// Apply a one-qubit matrix with any number of controls, working directly on the diagram.
    fn apply(&mut self, e: Edge, order: &[usize], target: usize, controls: &[usize], m: &Mat) -> Edge {
        let t_level = order.iter().position(|&q| q == target).unwrap_or(0) as u32;
        let ctl: Vec<u32> = controls.iter().map(|c| order.iter().position(|q| q == c).unwrap_or(0) as u32).collect();
        // controls below the target: split into the part where they are all 1
        let below: Vec<u32> = ctl.iter().copied().filter(|&l| l > t_level).collect();
        fn project(d: &mut Dd, e: Edge, levels: &[u32], memo: &mut HashMap<u32, Edge>) -> Edge {
            if e.1 == 0 || e.0 == 0 { return e; }
            let base = if let Some(&r) = memo.get(&e.0) { r } else {
                let (level, kids) = d.nodes[e.0 as usize];
                let mut new = [project(d, kids[0], levels, memo), project(d, kids[1], levels, memo)];
                if levels.contains(&level) { new[0] = (0, 0); }
                let r = d.node(level, new);
                memo.insert(e.0, r);
                r
            };
            let s = d.values[e.1 as usize];
            d.scaled(base, s)
        }
        fn walk(d: &mut Dd, e: Edge, t: u32, ctl: &[u32], below: &[u32], m: &Mat, memo: &mut HashMap<u32, Edge>) -> Edge {
            if e.1 == 0 || e.0 == 0 { return e; }
            let base = if let Some(&r) = memo.get(&e.0) { r } else {
                let (level, kids) = d.nodes[e.0 as usize];
                let r = if level == t {
                    let (p0, p1) = (project(d, kids[0], below, &mut HashMap::new()), project(d, kids[1], below, &mut HashMap::new()));
                    let mut out = [(0, 0); 2];
                    for (i, o) in out.iter_mut().enumerate() {
                        // new_i = old_i + Σ_j (M - I)_ij · P old_j
                        let mut acc = kids[i];
                        for (j, p) in [p0, p1].into_iter().enumerate() {
                            let coef = m.at(i, j) - if i == j { ONE } else { ZERO };
                            if !coef.is_zero(1e-14) { let term = d.scaled(p, coef); acc = d.add(acc, term, &mut HashMap::new()); }
                        }
                        *o = acc;
                    }
                    d.node(level, out)
                } else if ctl.contains(&level) {
                    let hi = walk(d, kids[1], t, ctl, below, m, memo);
                    d.node(level, [kids[0], hi])
                } else {
                    let lo = walk(d, kids[0], t, ctl, below, m, memo);
                    let hi = walk(d, kids[1], t, ctl, below, m, memo);
                    d.node(level, [lo, hi])
                };
                memo.insert(e.0, r);
                r
            };
            let s = d.values[e.1 as usize];
            d.scaled(base, s)
        }
        walk(self, e, t_level, &ctl, &below, m, &mut HashMap::new())
    }
    /// |0…0⟩ as a chain.
    fn zero_state(&mut self, n: usize) -> Edge { let mut e = (0, 1); for level in (0..n).rev() { e = self.node(level as u32, [e, (0, 0)]); } e }
}

/// Simulate a circuit entirely inside a decision diagram.
pub fn dd_run(circ: &Circuit, order: &[usize], limit: usize) -> R<(Dd, (u32, u32), usize)> {
    let mut d = Dd::new();
    let mut e = d.zero_state(circ.n);
    let mut peak = d.size(e);
    for g in unitary_ops(circ)? {
        let (ctl, tgt, m) = resolve(g)?;
        if tgt.len() == 1 { e = d.apply(e, order, tgt[0], &ctl, &m); }
        else {
            // two-target gates become controlled single-qubit gates
            let parts = crate::compile::translate(&Circuit { ops: vec![(*g).clone()], ..Circuit::new(circ.n) }, "zyz")?;
            for p in &parts.ops { let (c2, t2, m2) = resolve(p)?; e = d.apply(e, order, t2[0], &c2, &m2); }
            if parts.phase != 0.0 { e = d.scaled(e, C::expi(parts.phase)); }
        }
        let size = d.size(e);
        peak = peak.max(size);
        if size > limit { return Err(format!("the diagram grew past {limit} nodes; this circuit has too little structure for it")); }
        if d.nodes.len() > 4_000_000 { return Err("diagram node table is full".into()); }
    }
    Ok((d, e, peak))
}

fn decision_diagram(a: &J) -> R {
    if a.has("sets") {
        // zero-suppressed diagram: share a family of sets
        let mut sets: Vec<Vec<u32>> = a.arr("sets")?.iter().map(|s| crate::json::nums(s, "set").map(|v| { let mut v: Vec<u32> = v.into_iter().map(|x| x as u32).collect(); v.sort_unstable(); v.dedup(); v })).collect::<R<_>>()?;
        if sets.len() > 5000 { return Err("limit is 5000 sets".into()); }
        sets.sort();
        sets.dedup();
        fn zdd(sets: &[Vec<u32>], unique: &mut HashMap<(u32, usize, usize), usize>) -> usize {
            if sets.is_empty() { return 0; }
            let Some(var) = sets.iter().filter_map(|s| s.first().copied()).min() else { return 1 };
            let with: Vec<Vec<u32>> = sets.iter().filter(|s| s.first() == Some(&var)).map(|s| s[1..].to_vec()).collect();
            let without: Vec<Vec<u32>> = sets.iter().filter(|s| s.first() != Some(&var)).cloned().collect();
            let (lo, hi) = (zdd(&without, unique), zdd(&with, unique));
            let next = unique.len() + 2;
            *unique.entry((var, lo, hi)).or_insert(next)
        }
        let mut u = HashMap::new();
        zdd(&sets, &mut u);
        let plain: usize = sets.iter().map(Vec::len).sum();
        return Ok(obj! {"kind" => "zero-suppressed", "sets" => sets.len(), "nodes" => u.len(), "elements_listed" => plain});
    }
    let (v, circuit) = if a.has("vector") {
        let raw = a.floats("vector")?;
        let complex = a.b_or("complex", false);
        let v: Vec<C> = if complex { raw.chunks(2).map(|p| c(p[0], p.get(1).copied().unwrap_or(0.0))).collect() } else { raw.iter().map(|&x| c(x, 0.0)).collect() };
        if !v.len().is_power_of_two() || v.len() > 1 << 16 { return Err("the vector length must be a power of two up to 65536".into()); }
        (Some(v), None)
    } else { (None, Some(crate::ops_sim::circuit_of(a)?)) };
    let n = circuit.as_ref().map_or_else(|| v.as_ref().map_or(0, |v| v.len().trailing_zeros() as usize), |c| c.n);
    if n == 0 || n > 200 { return Err("1 to 200 qubits".into()); }
    let mut order: Vec<usize> = if a.has("order") { a.uints("order")? } else { (0..n).rev().collect() };
    if order.len() != n || (0..n).any(|q| !order.contains(&q)) { return Err("'order' must list every qubit once".into()); }
    let (mut d, mut e, peak) = match (&v, &circuit) { (Some(v), _) => { let mut d = Dd::new(); let e = d.build(v, &order, 0, 0); let s = d.size(e); (d, e, s) } (_, Some(c)) => dd_run(c, &order, 200_000)?, _ => unreachable!() };
    let initial = d.size(e);
    let mut reordered = false;
    if a.b_or("reorder", false) && n <= 12 {
        // sifting: keep any adjacent swap that shrinks the diagram
        let dense: Vec<C> = (0..1usize << n).map(|i| d.amplitude(e, &order, i)).collect();
        let mut best = initial;
        loop {
            let mut improved = false;
            for i in 0..n - 1 {
                for j in i + 1..n {
                    let mut trial = order.clone();
                    trial.swap(i, j);
                    let mut t = Dd::new();
                    let te = t.build(&dense, &trial, 0, 0);
                    if t.size(te) < best { best = t.size(te); order = trial; d = t; e = te; improved = true; reordered = true; }
                }
            }
            if !improved { break; }
        }
    }
    let nodes = d.size(e);
    let shown = n.min(10);
    let amps: Vec<C> = (0..1usize << shown).map(|i| d.amplitude(e, &order, i)).collect();
    Ok(obj! {"qubits" => n, "nodes" => nodes, "nodes_before_reordering" => if reordered { Some(initial) } else { None }, "peak_nodes" => peak, "distinct_weights" => d.values.len(), "order" => order.clone(), "dense_amplitudes" => 2f64.powi(n as i32),
        "first_amplitudes" => pairs(&amps), "kind" => "weighted, phase-normalised, hash-consed"})
}

// ── matrix product states and tensor trains ─────────────────────────────────
/// Truncate an SVD: keep at most `chi` values above `cutoff`; returns the discarded weight.
fn truncate(s: &[f64], chi: usize, cutoff: f64) -> (usize, f64) {
    let keep = s.iter().take(chi).take_while(|&&v| v > cutoff).count().max(1);
    let total: f64 = s.iter().map(|v| v * v).sum();
    (keep, if total > 0.0 { s[keep..].iter().map(|v| v * v).sum::<f64>() / total } else { 0.0 })
}
// sites are (left, right, data[l*2*r]); everything left of `center` is left-orthogonal, right of it right-orthogonal
//
// Two numbers are kept about truncation, and they are not the same thing. `discarded` is the sum of
// the weights thrown away, which is the figure everyone quotes; it is an indicator of how hard the
// state was to hold, and it is NOT a bound on the error, because errors from separate truncations
// can add up in the same direction. `discarded_sqrt` is the sum of their square roots, and that one
// does bound the error: the distance between the kept state and the true one is at most this sum, so
// the fidelity is at least 1 - (sum)^2. The bound is weaker, and it is the one that holds.
pub struct Mps { pub sites: Vec<(usize, usize, Vec<C>)>, pub discarded: f64, pub discarded_sqrt: f64, pub center: usize }

impl Mps {
    pub fn new(n: usize) -> Mps { Mps { sites: vec![(1, 1, vec![ONE, ZERO]); n], discarded: 0.0, discarded_sqrt: 0.0, center: 0 } }
    /// The fidelity this run can actually promise: 1 - (sum of sqrt(discarded weight))^2, never below 0.
    pub fn fidelity_at_least(&self) -> f64 { (1.0 - self.discarded_sqrt * self.discarded_sqrt).max(0.0) }
    /// Move the orthogonality centre to site `to` with a sweep of SVDs.
    pub fn canonicalize(&mut self, to: usize) {
        while self.center < to {
            let (l, r, d) = self.sites[self.center].clone();
            let (u, s, v) = svd(&Mat::new(l * 2, r, d));
            let keep = s.iter().take_while(|&&x| x > 1e-13).count().max(1);
            self.sites[self.center] = (l, keep, (0..l * 2).flat_map(|i| (0..keep).map(move |j| (i, j))).map(|(i, j)| u.at(i, j)).collect());
            let (_, rr, next) = self.sites[self.center + 1].clone();
            let data = (0..keep).flat_map(|j| (0..2).flat_map(move |p| (0..rr).map(move |k| (j, p, k)))).map(|(j, p, k)| (0..r).fold(ZERO, |acc, m| acc + v.at(m, j).conj().scale(s[j]) * next[(m * 2 + p) * rr + k])).collect();
            self.sites[self.center + 1] = (keep, rr, data);
            self.center += 1;
        }
        while self.center > to {
            let (l, r, d) = self.sites[self.center].clone();
            let (u, s, v) = svd(&Mat::new(l, 2 * r, d));
            let keep = s.iter().take_while(|&&x| x > 1e-13).count().max(1);
            self.sites[self.center] = (keep, r, (0..keep).flat_map(|j| (0..2 * r).map(move |k| (j, k))).map(|(j, k)| v.at(k, j).conj()).collect());
            let (ll, _, prev) = self.sites[self.center - 1].clone();
            let data = (0..ll).flat_map(|i| (0..2).flat_map(move |p| (0..keep).map(move |j| (i, p, j)))).map(|(i, p, j)| (0..l).fold(ZERO, |acc, m| acc + prev[(i * 2 + p) * l + m] * u.at(m, j).scale(s[j]))).collect();
            self.sites[self.center - 1] = (ll, keep, data);
            self.center -= 1;
        }
    }
    fn one(&mut self, q: usize, m: &Mat) {
        let (l, r, d) = &mut self.sites[q];
        for a in 0..*l { for b in 0..*r { let (x, y) = (d[(a * 2) * *r + b], d[(a * 2 + 1) * *r + b]); d[(a * 2) * *r + b] = m.at(0, 0) * x + m.at(0, 1) * y; d[(a * 2 + 1) * *r + b] = m.at(1, 0) * x + m.at(1, 1) * y; } }
    }
    /// Two-site gate on neighbours (q, q+1); matrix bit 0 is q.
    fn two(&mut self, q: usize, m: &Mat, chi: usize) {
        self.canonicalize(q);
        let (l, mid, a) = self.sites[q].clone();
        let (_, r, b) = self.sites[q + 1].clone();
        let mut theta = Mat::zeros(l * 2, 2 * r);
        for i in 0..l { for x in 0..2 { for y in 0..2 { for k in 0..r {
            let mut v = ZERO;
            for x2 in 0..2 { for y2 in 0..2 { let g = m.at(x | y << 1, x2 | y2 << 1); if !g.is_zero(1e-15) { for j in 0..mid { v += g * a[(i * 2 + x2) * mid + j] * b[(j * 2 + y2) * r + k]; } } } }
            theta.set(i * 2 + x, y * r + k, v);
        } } } }
        let (u, s, v) = svd(&theta);
        let (keep, lost) = truncate(&s, chi, 1e-12);
        self.discarded += lost;
        self.discarded_sqrt += lost.sqrt();   // the part of the accounting that actually bounds the error
        let norm = (s.iter().map(|v| v * v).sum::<f64>() / s[..keep].iter().map(|v| v * v).sum::<f64>().max(1e-300)).sqrt();
        let left: Vec<C> = (0..l * 2).flat_map(|i| (0..keep).map(move |j| (i, j))).map(|(i, j)| u.at(i, j)).collect();
        let right: Vec<C> = (0..keep).flat_map(|j| (0..2 * r).map(move |k| (j, k))).map(|(j, k)| v.at(k, j).conj().scale(s[j] * norm)).collect();
        self.sites[q] = (l, keep, left);
        self.sites[q + 1] = (keep, r, right);
        self.center = q + 1;
    }
    pub fn gate(&mut self, g: &Gate, chi: usize) -> R<()> {
        let (ctl, tgt, m) = resolve(g)?;
        let all: Vec<usize> = ctl.iter().chain(&tgt).copied().collect();
        match all.len() {
            1 => self.one(all[0], &m),
            2 => {
                let (mut x, y) = (all[0], all[1]);
                // full 4×4 with bit 0 = all[0]
                let full = if ctl.is_empty() { m } else { let mut f = Mat::id(4); for i in 0..2 { for j in 0..2 { f.set(1 | i << 1, 1 | j << 1, m.at(i, j)); } } f };
                let swap = Mat::real(4, 4, &[1., 0., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0., 0., 0., 0., 1.]);
                let mut path = vec![];
                while x + 1 < y { self.two(x, &swap, chi); path.push(x); x += 1; }
                while x > y + 1 { self.two(x - 1, &swap, chi); path.push(x - 1); x -= 1; }
                if x < y { self.two(x, &full, chi) } else { self.two(y, &swap.mul(&full).mul(&swap), chi) }
                for &p in path.iter().rev() { self.two(p, &swap, chi); }
            }
            _ => return Err(format!("{} acts on {} qubits; translate it to one- and two-qubit gates first", g.name, all.len())),
        }
        Ok(())
    }
    pub fn amplitude(&self, bits: &[usize]) -> C {
        let mut v = vec![ONE];
        for (q, (l, r, d)) in self.sites.iter().enumerate() { v = (0..*r).map(|b| (0..*l).fold(ZERO, |s, a| s + v[a] * d[(a * 2 + bits[q]) * r + b])).collect(); }
        v[0]
    }
    /// Born-rule sample by contracting right environments once.
    pub fn sample(&self, shots: usize, rng: &mut Rng) -> Vec<Vec<usize>> {
        let n = self.sites.len();
        let mut env: Vec<Mat> = vec![Mat::id(1); n + 1];
        for q in (0..n).rev() {
            let (l, r, d) = &self.sites[q];
            let mut e = Mat::zeros(*l, *l);
            for s in 0..2 { let a = Mat::new(*l, *r, (0..*l).flat_map(|i| (0..*r).map(move |j| d[(i * 2 + s) * r + j])).collect()); e = e.add(&a.mul(&env[q + 1]).mul(&a.dag())); }
            env[q] = e;
        }
        (0..shots).map(|_| {
            let mut v = vec![ONE];
            (0..n).map(|q| {
                let (l, r, d) = &self.sites[q];
                let branch: Vec<Vec<C>> = (0..2).map(|s| (0..*r).map(|b| (0..*l).fold(ZERO, |acc, a| acc + v[a] * d[(a * 2 + s) * r + b])).collect()).collect();
                let p: Vec<f64> = branch.iter().map(|w| { let e = &env[q + 1]; (0..*r).fold(ZERO, |acc, i| acc + (0..*r).fold(ZERO, |a2, j| a2 + w[i] * e.at(i, j) * w[j].conj())).re.max(0.0) }).collect();
                let s = usize::from(rng.f64() * (p[0] + p[1]) >= p[0]);
                let norm = p[s].sqrt().max(1e-150);
                v = branch[s].iter().map(|x| x.scale(1.0 / norm)).collect();
                s
            }).collect()
        }).collect()
    }
}

fn mps_run(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 500 { return Err("limit is 500 qubits".into()); }
    let chi = a.u_max("max_bond", 64, 256)?.max(1);
    let shots = a.u_max("shots", 256, 20_000)?;
    let mut m = Mps::new(circ.n);
    let allowed = a.f_or("max_discarded_weight", f64::MAX)?; // truncation is reported, and refused only on request
    for (i, g) in unitary_ops(&circ)?.into_iter().enumerate() {
        m.gate(g, chi)?;
        if m.discarded > allowed { return Err(format!("stopped at gate {}: {:.2e} of the state was discarded, above max_discarded_weight; raise max_bond (now {chi}) or use another method", i + 1, m.discarded)); }
    }
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    for s in m.sample(shots, &mut rng) { *counts.entry(s.iter().rev().map(|&b| if b == 1 { '1' } else { '0' }).collect()).or_insert(0) += 1; }
    let bonds: Vec<usize> = m.sites.iter().take(circ.n - 1).map(|s| s.1).collect();
    let amps = if circ.n <= 10 { Some(pairs(&(0..1usize << circ.n).map(|i| m.amplitude(&(0..circ.n).map(|q| i >> q & 1).collect::<Vec<_>>())).collect::<Vec<_>>())) } else { None };
    let mut top: Vec<(&String, &usize)> = counts.iter().collect();
    top.sort_by(|a, b| b.1.cmp(a.1));
    Ok(obj! {"qubits" => circ.n, "bond_dimensions" => bonds.clone(), "largest_bond" => bonds.iter().copied().max().unwrap_or(1), "discarded_weight" => m.discarded, "exact" => m.discarded < 1e-10,
        "fidelity_at_least" => m.fidelity_at_least(),
        "what_the_two_numbers_mean" => "discarded_weight is the share of the state thrown away, summed over the truncations: an indicator of how hard this state was to hold, not a bound on the error. fidelity_at_least is the bound that holds, from the sum of the square roots, and it is deliberately pessimistic.",
        "memory_bytes" => m.sites.iter().map(|s| s.2.len() * 16).sum::<usize>(), "counts" => J::Obj(top.iter().take(256).map(|(k, v)| (k.to_string(), J::from(**v))).collect()), "amplitudes" => amps})
}

/// Tensor-train (quantised TT) and Tucker compression of a data vector or array.
fn tensor_compress(a: &J) -> R {
    let data = a.floats("data")?;
    if data.is_empty() || data.len() > 1 << 14 { return Err("1 to 16384 numbers".into()); }
    let shape = if a.has("shape") { a.uints("shape")? } else { if !data.len().is_power_of_two() { return Err("give 'shape', or a power-of-two length for a quantised tensor train".into()); } vec![2; data.len().trailing_zeros() as usize] };
    if shape.iter().product::<usize>() != data.len() || shape.is_empty() { return Err("shape does not match the data".into()); }
    let tol = a.f_or("tolerance", 1e-10)?;
    let chi = a.u_max("max_rank", 64, 512)?.max(1);
    let norm = data.iter().map(|x| x * x).sum::<f64>().sqrt().max(1e-300);
    match a.s_or("format", "tt") {
        "tt" => {
            let mut cores = vec![];
            let mut rest: Vec<C> = data.iter().map(|&x| c(x, 0.0)).collect();
            let mut rank = 1;
            for &dim in &shape[..shape.len() - 1] {
                let rows = rank * dim;
                let cols = rest.len() / rows;
                let m = Mat::new(rows, cols, rest);
                let (u, s, v) = svd(&m);
                let (keep, _) = truncate(&s, chi, tol * norm);
                cores.push((rank, dim, keep, (0..rows).flat_map(|i| (0..keep).map(move |j| (i, j))).map(|(i, j)| u.at(i, j)).collect::<Vec<_>>()));
                rest = (0..keep).flat_map(|j| (0..cols).map(move |k| (j, k))).map(|(j, k)| v.at(k, j).conj().scale(s[j])).collect();
                rank = keep;
            }
            let last = *shape.last().unwrap_or(&1);
            cores.push((rank, last, 1, rest));
            // reconstruct to measure the real error
            let mut cur: Vec<C> = vec![ONE];
            for (l, dim, r, d) in &cores {
                let outer = cur.len() / l;
                let mut next = vec![ZERO; outer * dim * r];
                for p in 0..outer { for x in 0..*dim { for b in 0..*r { let mut v = ZERO; for k in 0..*l { v += cur[p * l + k] * d[(k * dim + x) * r + b]; } next[(p * dim + x) * r + b] = v; } } }
                cur = next;
            }
            let err = data.iter().zip(&cur).map(|(x, y)| (y.re - x).powi(2) + y.im.powi(2)).sum::<f64>().sqrt() / norm;
            let params: usize = cores.iter().map(|c| c.0 * c.1 * c.2).sum();
            Ok(obj! {"format" => "tensor train", "ranks" => cores.iter().map(|c| c.2).collect::<Vec<_>>(), "stored_numbers" => params, "original_numbers" => data.len(), "compression_ratio" => data.len() as f64 / params as f64, "relative_error" => err})
        }
        "tucker" => {
            // higher-order SVD: factor each mode, then project to get the core
            let mut core: Vec<C> = data.iter().map(|&x| c(x, 0.0)).collect();
            let mut dims = shape.clone();
            let mut factors = vec![];
            for mode in 0..shape.len() {
                let before: usize = dims[..mode].iter().product();
                let after: usize = dims[mode + 1..].iter().product();
                let d = dims[mode];
                let unfold = Mat::new(d, before * after, (0..d).flat_map(|i| (0..before).flat_map(move |p| (0..after).map(move |q| (i, p, q)))).map(|(i, p, q)| core[(p * d + i) * after + q]).collect());
                let (u, s, _) = svd(&unfold);
                let (keep, _) = truncate(&s, chi, tol * norm);
                let mut next = vec![ZERO; before * keep * after];
                for p in 0..before { for k in 0..keep { for q in 0..after { let mut v = ZERO; for i in 0..d { v += u.at(i, k).conj() * core[(p * d + i) * after + q]; } next[(p * keep + k) * after + q] = v; } } }
                factors.push((d, keep));
                core = next;
                dims[mode] = keep;
            }
            let kept = core.iter().map(|x| x.norm2()).sum::<f64>();
            let params = core.len() + factors.iter().map(|f| f.0 * f.1).sum::<usize>();
            Ok(obj! {"format" => "Tucker (higher-order SVD)", "core_shape" => dims.clone(), "stored_numbers" => params, "original_numbers" => data.len(), "compression_ratio" => data.len() as f64 / params as f64, "relative_error" => ((norm * norm - kept).max(0.0)).sqrt() / norm})
        }
        other => Err(format!("unknown format '{other}' (tt or tucker)")),
    }
}

// ── contraction planning ────────────────────────────────────────────────────
/// Greedy contraction path for a tensor network given as index lists.
fn contraction_path(a: &J) -> R {
    let (mut tensors, dims): (Vec<Vec<String>>, HashMap<String, f64>) = if a.has("tensors") {
        let t = a.arr("tensors")?.iter().map(|t| t.as_arr().ok_or_else(|| "each tensor is a list of index names".to_string()).map(|v| v.iter().filter_map(J::as_str).map(String::from).collect())).collect::<R<Vec<Vec<String>>>>()?;
        let d = a.get("dimensions").and_then(J::as_obj).map(|o| o.iter().filter_map(|(k, v)| v.as_f64().map(|x| (k.clone(), x))).collect()).unwrap_or_default();
        (t, d)
    } else {
        // one tensor per gate, wires as indices
        let circ = crate::ops_sim::circuit_of(a)?;
        let mut wire = vec![0usize; circ.n];
        let mut t: Vec<Vec<String>> = (0..circ.n).map(|q| vec![format!("w{q}_0")]).collect();
        for g in unitary_ops(&circ)? {
            let mut ix = vec![];
            for &q in &g.qubits { ix.push(format!("w{q}_{}", wire[q])); wire[q] += 1; ix.push(format!("w{q}_{}", wire[q])); }
            t.push(ix);
        }
        (t, HashMap::new())
    };
    if tensors.len() < 2 || tensors.len() > 600 { return Err("2 to 600 tensors".into()); }
    let dim = |i: &str| dims.get(i).copied().unwrap_or(2.0);
    let size = |t: &[String]| t.iter().map(|i| dim(i)).product::<f64>();
    let mut alive: Vec<bool> = vec![true; tensors.len()];
    let (mut flops, mut largest, mut widest) = (0.0, 0.0f64, 0usize);
    let naive_width: HashSet<&String> = tensors.iter().flatten().collect();
    let naive = tensors.len() as f64 * 2f64.powf(naive_width.len() as f64);
    let mut path = vec![];
    let mut uses: HashMap<String, usize> = HashMap::new();
    for t in &tensors { for i in t { *uses.entry(i.clone()).or_insert(0) += 1; } }
    for _ in 1..tensors.len() {
        let live: Vec<usize> = (0..tensors.len()).filter(|&i| alive[i]).collect();
        let mut best: Option<(f64, f64, usize, usize, Vec<String>)> = None;
        for (x, &i) in live.iter().enumerate() {
            for &j in &live[x + 1..] {
                let shared = tensors[i].iter().any(|k| tensors[j].contains(k));
                if !shared && best.is_some() { continue; }
                let mut out: Vec<String> = vec![];
                let mut all = tensors[i].clone();
                for k in &tensors[j] { if !all.contains(k) { all.push(k.clone()); } }
                for k in &all { let here = usize::from(tensors[i].contains(k)) + usize::from(tensors[j].contains(k)); if uses[k] > here { out.push(k.clone()); } }
                let score = size(&out) - size(&tensors[i]) - size(&tensors[j]) + if shared { 0.0 } else { 1e300 };
                if best.as_ref().is_none_or(|b| score < b.0) { best = Some((score, size(&all), i, j, out)); }
            }
        }
        let (_, cost, i, j, out) = best.ok_or("no pair to contract")?;
        flops += cost;
        largest = largest.max(size(&out));
        widest = widest.max(out.len());
        for k in tensors[i].clone().iter().chain(tensors[j].clone().iter()) { *uses.entry(k.clone()).or_insert(1) -= 1; }
        for k in &out { *uses.entry(k.clone()).or_insert(0) += 1; }
        alive[i] = false;
        alive[j] = false;
        path.push(vec![i, j]);
        tensors.push(out);
        alive.push(true);
    }
    Ok(obj! {"path" => J::Arr(path.into_iter().map(J::from).collect()), "scalar_multiplications" => flops, "largest_intermediate" => largest, "contraction_width" => widest, "single_loop_cost" => naive, "method" => "greedy (not proven optimal)"})
}

// ── Pauli propagation, stabilizer decompositions, magic ─────────────────────
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
struct Pauli { x: u128, z: u128 }

/// Heisenberg-picture propagation of an observable through Clifford gates and Pauli rotations.
fn pauli_propagation(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 128 { return Err("limit is 128 qubits".into()); }
    let terms = a.arr("observable")?;
    let limit = a.u_max("max_terms", 20_000, 200_000)?;
    let cutoff = a.f_or("cutoff", 1e-10)?;
    let mut sum: BTreeMap<Pauli, f64> = BTreeMap::new();
    for t in terms {
        let s = t.s("pauli")?;
        if s.len() != circ.n { return Err("each Pauli string needs one letter per qubit".into()); }
        let mut p = Pauli { x: 0, z: 0 };
        for (i, ch) in s.chars().rev().enumerate() { match ch { 'I' => {} 'X' => p.x |= 1 << i, 'Z' => p.z |= 1 << i, 'Y' => { p.x |= 1 << i; p.z |= 1 << i; } _ => return Err("letters are I, X, Y, Z".into()) } }
        *sum.entry(p).or_insert(0.0) += t.f_or("coefficient", 1.0)?;
    }
    let mut dropped = 0.0;
    let mut ops: Vec<Gate> = vec![];
    // express everything as h, s, cx and Z rotations
    for g in unitary_ops(&circ)? {
        match g.name.as_str() {
            "h" | "s" | "cx" | "rz" => ops.push(g.clone()),
            "x" | "y" | "z" => ops.push(g.clone()),
            "t" => ops.push(Gate::p("rz", &g.qubits, &[std::f64::consts::FRAC_PI_4])),
            "tdg" => ops.push(Gate::p("rz", &g.qubits, &[-std::f64::consts::FRAC_PI_4])),
            "p" => ops.push(Gate::p("rz", &g.qubits, &g.params)),
            "sdg" => { ops.push(Gate::new("z", &g.qubits)); ops.push(Gate::new("s", &g.qubits)); }
            "rx" => { ops.push(Gate::new("h", &g.qubits)); ops.push(Gate::p("rz", &g.qubits, &g.params)); ops.push(Gate::new("h", &g.qubits)); }
            "ry" => { for n in ["z", "s", "h"] { ops.push(Gate::new(n, &g.qubits)); } ops.push(Gate::p("rz", &g.qubits, &g.params)); for n in ["h", "s"] { ops.push(Gate::new(n, &g.qubits)); } }
            "cz" => { let t = [g.qubits[1]]; ops.push(Gate::new("h", &t)); ops.push(Gate::new("cx", &g.qubits)); ops.push(Gate::new("h", &t)); }
            "rzz" => { ops.push(Gate::new("cx", &g.qubits)); ops.push(Gate::p("rz", &g.qubits[1..], &g.params)); ops.push(Gate::new("cx", &g.qubits)); }
            other => return Err(format!("Pauli propagation supports h, s, t, x, y, z, cx, cz, rx, ry, rz, p and rzz; translate '{other}' first")),
        }
    }
    let mut peak = sum.len();
    for g in ops.iter().rev() {
        let q = g.qubits[0];
        let bit = 1u128 << q;
        let mut next: BTreeMap<Pauli, f64> = BTreeMap::new();
        for (p, w) in sum {
            let (x, z) = (p.x & bit != 0, p.z & bit != 0);
            let mut put = |p: Pauli, v: f64| { *next.entry(p).or_insert(0.0) += v; };
            match g.name.as_str() {
                "h" => { let mut n = p; if x != z { n.x ^= bit; n.z ^= bit; } put(n, if x && z { -w } else { w }) }
                // S† P S: X → -Y, Y → X
                "s" => { let mut n = p; if x { n.z ^= bit; } put(n, if x && !z { -w } else { w }) }
                "x" => put(p, if z { -w } else { w }),
                "z" => put(p, if x { -w } else { w }),
                "y" => put(p, if x != z { -w } else { w }),
                "cx" => {
                    let (c, t) = (1u128 << g.qubits[0], 1u128 << g.qubits[1]);
                    let (xc, zc, xt, zt) = (p.x & c != 0, p.z & c != 0, p.x & t != 0, p.z & t != 0);
                    let mut n = p;
                    if xc { n.x ^= t; }
                    if zt { n.z ^= c; }
                    put(n, if xc && zt && (xt == zc) { -w } else { w })
                }
                _ => {
                    // rz(θ): commutes with I and Z; X → cos X - sin Y, Y → cos Y + sin X
                    if !x { put(p, w); } else {
                        let (co, si) = (g.params[0].cos(), g.params[0].sin());
                        put(p, w * co);
                        let other = Pauli { x: p.x, z: p.z ^ bit };
                        put(other, if z { w * si } else { -w * si });
                    }
                }
            }
        }
        next.retain(|_, v| { let keep = v.abs() > cutoff; if !keep { dropped += v.abs(); } keep });
        if next.len() > limit { return Err(format!("the observable grew past {limit} terms; raise 'cutoff' or 'max_terms'")); }
        peak = peak.max(next.len());
        sum = next;
    }
    // ⟨0…0|P|0…0⟩ is 1 for strings without X
    let value: f64 = sum.iter().filter(|(p, _)| p.x == 0).map(|(_, v)| v).sum();
    Ok(obj! {"expectation" => value, "final_terms" => sum.len(), "peak_terms" => peak, "dropped_weight" => dropped, "exact" => dropped == 0.0})
}

/// Magic of a state and the stabilizer-rank cost of its T gates.
fn magic_analysis(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let t = unitary_ops(&circ)?.iter().filter(|g| matches!(g.name.as_str(), "t" | "tdg") || (matches!(g.name.as_str(), "rz" | "rx" | "ry" | "p") && g.params.iter().any(|p| (p / std::f64::consts::FRAC_PI_2 - (p / std::f64::consts::FRAC_PI_2).round()).abs() > 1e-9))).count();
    let mut out = vec![("non_clifford_gates".to_string(), J::from(t)), ("stabilizer_terms_to_simulate".into(), J::from(2f64.powi(t as i32))), ("two_t_gadget_bound".into(), J::from(2f64.powf(0.48 * t as f64)))];
    if circ.n <= 8 {
        let psi = crate::sim::statevector(&circ)?;
        let dim = 1usize << circ.n;
        // expectation of every Pauli string
        let mut sum4 = 0.0;
        let mut sum1 = 0.0;
        for x in 0..dim {
            for z in 0..dim {
                let mut v = ZERO;
                for b in 0..dim { let sign = if (z & b).count_ones() % 2 == 1 { -1.0 } else { 1.0 }; v += psi[b ^ x].conj() * psi[b].scale(sign); }
                let e = v.abs();
                sum4 += e.powi(4);
                sum1 += e;
            }
        }
        out.push(("stabilizer_renyi_entropy_m2".into(), J::from(-(sum4 / dim as f64).log2())));
        out.push(("stabilizer_norm".into(), J::from(sum1 / dim as f64)));
        out.push(("robustness_lower_bound".into(), J::from((sum1 / dim as f64).max(1.0))));
    }
    Ok(J::Obj(out))
}

// ── fermionic Gaussian (matchgate) simulation ───────────────────────────────
/// Free-fermion evolution of the correlation matrix; polynomial in the number of modes.
fn fermion_gaussian(a: &J) -> R {
    let n = a.u_max("modes", 0, 200)?;
    if n == 0 { return Err("'modes' is required".into()); }
    let mut cm = Mat::zeros(n, n);
    for q in a.uints("occupied")? { if q >= n { return Err("occupied mode out of range".into()); } cm.set(q, q, ONE); }
    let particles = cm.trace().re;
    for op in a.arr("operations")? {
        let kind = op.s("type")?;
        let mut u = Mat::id(n);
        match kind {
            "hop" => { let (i, j, t) = (op.u_max("i", 0, n - 1)?, op.u_max("j", 0, n - 1)?, op.f("theta")?); if i == j { return Err("hopping needs two modes".into()); } u.set(i, i, c(t.cos(), 0.0)); u.set(j, j, c(t.cos(), 0.0)); u.set(i, j, c(0.0, -t.sin())); u.set(j, i, c(0.0, -t.sin())); }
            "phase" => { let i = op.u_max("i", 0, n - 1)?; u.set(i, i, C::expi(op.f("theta")?)); }
            "swap" => { let (i, j) = (op.u_max("i", 0, n - 1)?, op.u_max("j", 0, n - 1)?); if i != j { u.set(i, i, ZERO); u.set(j, j, ZERO); u.set(i, j, ONE); u.set(j, i, ONE); } }
            other => return Err(format!("unknown operation '{other}' (hop, phase, swap)")),
        }
        cm = u.mul(&cm).mul(&u.dag());
    }
    let occ: Vec<f64> = (0..n).map(|i| cm.at(i, i).re).collect();
    // density-density correlation from Wick's theorem
    let corr = |i: usize, j: usize| occ[i] * occ[j] - cm.at(i, j).norm2() + if i == j { occ[i] } else { 0.0 };
    Ok(obj! {"occupations" => occ.clone(), "particles" => occ.iter().sum::<f64>(), "particle_number_conserved" => (occ.iter().sum::<f64>() - particles).abs() < 1e-9,
        "nearest_neighbour_correlations" => (0..n.saturating_sub(1)).map(|i| corr(i, i + 1)).collect::<Vec<_>>(), "state_memory_bytes" => n * n * 16})
}

// ── circuit cutting ─────────────────────────────────────────────────────────
/// Cut a wire: simulate two smaller fragments and recombine with the Pauli decomposition.
fn circuit_cut(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let ops = unitary_ops(&circ)?;
    if circ.n > 20 { return Err("limit is 20 qubits".into()); }
    let cut_q = a.u_max("cut_qubit", 0, circ.n - 1)?;
    let after = a.u_max("cut_after_operation", 0, ops.len())?;
    let touches = |g: &Gate| g.qubits.clone();
    // connected components once the wire is split into "before" (cut_q) and "after" (n)
    let mut wires: Vec<Vec<usize>> = vec![];
    for (i, g) in ops.iter().enumerate() { wires.push(touches(g).into_iter().map(|q| if q == cut_q && i >= after { circ.n } else { q }).collect()); }
    let mut group = (0..=circ.n).collect::<Vec<usize>>();
    fn find(g: &mut [usize], x: usize) -> usize { let mut r = x; while g[r] != r { r = g[r]; } g[x] = r; r }
    for w in &wires { for k in 1..w.len() { let (x, y) = (find(&mut group, w[0]), find(&mut group, w[k])); group[x] = y; } }
    let up = find(&mut group, cut_q);
    if find(&mut group, circ.n) == up { return Err("this cut does not separate the circuit: the two sides are still connected by other gates".into()); }
    let a_wires: Vec<usize> = (0..circ.n).filter(|&q| find(&mut group, q) == up).collect();
    let b_wires: Vec<usize> = (0..=circ.n).filter(|&q| find(&mut group, q) != up).collect();
    let build = |ws: &[usize], init: Option<usize>| -> R<Circuit> {
        let mut c2 = Circuit::new(ws.len());
        if let Some(state) = init {
            let local = ws.iter().position(|&w| w == circ.n).ok_or("fragment is missing the cut wire")?;
            match state { 1 => { c2.g("x", &[local]); } 2 => { c2.g("h", &[local]); } 3 => { c2.g("h", &[local]).g("s", &[local]); } _ => {} }
        }
        for (i, g) in ops.iter().enumerate() {
            if !wires[i].iter().all(|w| ws.contains(w)) { continue; }
            let map = |q: usize| { let w = if q == cut_q && i >= after { circ.n } else { q }; ws.iter().position(|&x| x == w).unwrap_or(0) };
            let mut ng = (*g).clone();
            ng.qubits = g.qubits.iter().map(|&q| map(q)).collect();
            c2.ops.push(ng);
        }
        Ok(c2)
    };
    let fa = build(&a_wires, None)?;
    let psi_a = crate::sim::statevector(&fa)?;
    let cut_local = a_wires.iter().position(|&w| w == cut_q).ok_or("cut wire missing")?;
    // upstream: probabilities of the other wires, weighted by ⟨P⟩ on the cut wire for each basis P
    let others_a: Vec<usize> = a_wires.iter().enumerate().filter(|x| *x.1 != cut_q).map(|x| x.0).collect();
    let mut up_vec = vec![vec![0.0; 1 << others_a.len()]; 4];
    for o in 0..1usize << others_a.len() {
        let base = others_a.iter().enumerate().map(|(k, &l)| (o >> k & 1) << l).sum::<usize>();
        let (v0, v1) = (psi_a[base], psi_a[base | 1 << cut_local]);
        let cross = v0.conj() * v1;
        up_vec[0][o] = v0.norm2() + v1.norm2();
        up_vec[1][o] = 2.0 * cross.re;
        up_vec[2][o] = 2.0 * cross.im;
        up_vec[3][o] = v0.norm2() - v1.norm2();
    }
    // downstream: prepare |0>,|1>,|+>,|+i>
    let down: Vec<Vec<f64>> = (0..4).map(|s| build(&b_wires, Some(s)).and_then(|c2| crate::sim::statevector(&c2)).map(|v| v.iter().map(|x| x.norm2()).collect())).collect::<R<_>>()?;
    let b_len = down[0].len();
    let mut probs = vec![0.0; 1 << circ.n];
    let a_out: Vec<usize> = others_a.iter().map(|&l| a_wires[l]).collect();
    for o in 0..1usize << others_a.len() {
        for b in 0..b_len {
            let (p0, p1, plus, plus_i) = (down[0][b], down[1][b], down[2][b], down[3][b]);
            // ρ = ½ Σ tr(Pρ) P, with each Pauli expressed through the four preparations
            let v = 0.5 * (up_vec[0][o] * (p0 + p1) + up_vec[1][o] * (2.0 * plus - p0 - p1) + up_vec[2][o] * (2.0 * plus_i - p0 - p1) + up_vec[3][o] * (p0 - p1));
            let mut full = 0;
            for (k, &w) in a_out.iter().enumerate() { full |= (o >> k & 1) << w; }
            for (k, &w) in b_wires.iter().enumerate() { let q = if w == circ.n { cut_q } else { w }; full |= (b >> k & 1) << q; }
            probs[full] += v;
        }
    }
    let exact: Vec<f64> = crate::sim::statevector(&circ)?.iter().map(|x| x.norm2()).collect();
    let err = probs.iter().zip(&exact).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
    Ok(obj! {"fragments" => vec![a_wires.len(), b_wires.len()], "subcircuit_runs" => 5usize, "sampling_overhead" => 16usize, "probabilities" => probs, "largest_error_vs_uncut" => err, "note" => "fragments are computed exactly; on hardware each cut multiplies the required shots"})
}

pub const OPS: &[Op] = &[
    Op { name: "decision_diagram", group: "Representations", summary: "Weighted and zero-suppressed decision diagrams with in-diagram simulation and reordering", run: decision_diagram,
        ids: "AR-008 AR-051 AR-052 AR-053 AR-311", partial: "AR-001 AR-002 AR-004 AR-074",
        example: r#"{"circuit":{"qubits":40,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[2,39]}]}}"# },
    Op { name: "mps_run", group: "Representations", summary: "Matrix-product-state simulation with bond limits and reported truncation error", run: mps_run,
        ids: "CMP-011 V2-076", partial: "AR-243",
        example: r#"{"circuit":{"qubits":30,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[2,29]}]},"shots":200}"# },
    Op { name: "tensor_compress", group: "Representations", summary: "Tensor-train (quantised) and Tucker compression with measured error", run: tensor_compress,
        ids: "AR-056 AR-057", partial: "AR-059 AR-060", example: r#"{"data":[1,2,4,8,2,4,8,16,4,8,16,32,8,16,32,64]}"# },
    Op { name: "contraction_path", group: "Representations", summary: "Contraction order, width and cost for tensor networks or circuits", run: contraction_path,
        ids: "AR-007 AR-308 AR-309", partial: "", example: r#"{"tensors":[["a","b"],["b","c"],["c","d"],["d","e"]],"dimensions":{"a":2,"b":100,"c":2,"d":50,"e":2}}"# },
    Op { name: "pauli_propagation", group: "Representations", summary: "Heisenberg-picture Pauli propagation with truncation accounting", run: pauli_propagation,
        ids: "AR-015", partial: "AR-014",
        example: r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.3]},{"gate":"rx","qubits":[2],"params":[0.7]},{"gate":"cz","qubits":[1,2]}]},"observable":[{"pauli":"IXX","coefficient":1},{"pauli":"ZII","coefficient":0.5}]}"# },
    Op { name: "magic_analysis", group: "Representations", summary: "Magic monotones and stabilizer-rank cost", run: magic_analysis,
        ids: "AR-011", partial: "AR-009 AR-003", example: r#"{"circuit":{"qubits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]}]}}"# },
    Op { name: "fermion_gaussian", group: "Representations", summary: "Free-fermion (matchgate) simulation on hundreds of modes", run: fermion_gaussian,
        ids: "AR-017 AR-192", partial: "AR-018 AR-164",
        example: r#"{"modes":100,"occupied":[0],"operations":[{"type":"hop","i":0,"j":1,"theta":0.7854},{"type":"hop","i":1,"j":2,"theta":0.5},{"type":"swap","i":2,"j":99}]}"# },
    Op { name: "circuit_cut", group: "Representations", summary: "Wire cutting into two fragments with exact recombination", run: circuit_cut,
        ids: "AR-020", partial: "AR-274",
        example: r#"{"cut_qubit":1,"cut_after_operation":2,"circuit":{"qubits":3,"ops":[{"gate":"ry","qubits":[0],"params":[0.7]},{"gate":"cx","qubits":[0,1]},{"gate":"ry","qubits":[1],"params":[0.4]},{"gate":"cx","qubits":[1,2]}]}}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    use crate::circuit::Circuit;
    use crate::num::Rng;
    fn random(n: usize, gates: usize, seed: u64) -> Circuit {
        let mut rng = Rng::new(seed);
        let mut c = Circuit::new(n);
        for _ in 0..gates {
            let q = rng.below(n);
            let r = (q + 1 + rng.below(n - 1)) % n;
            match rng.below(8) { 0 => c.g("h", &[q]), 1 => c.g("t", &[q]), 2 => c.g("cx", &[q, r]), 3 => c.r("ry", &[q], &[rng.range(-3.0, 3.0)]), 4 => c.r("rz", &[q], &[rng.range(-3.0, 3.0)]), 5 => c.g("cz", &[q, r]), 6 => c.g("swap", &[q, r]), _ => c.g("s", &[q]) };
        }
        c
    }
    #[test]
    fn decision_diagram__matches_statevector_and_stays_small() {
        assert!(ex("decision_diagram").f("nodes").unwrap() <= 80.0);
        for seed in 1..8 {
            let c = random(4, 30, seed);
            let order: Vec<usize> = (0..4).rev().collect();
            let (d, e, _) = super::dd_run(&c, &order, 100_000).unwrap();
            let v = crate::sim::statevector(&c).unwrap();
            for i in 0..16 { assert!((d.amplitude(e, &order, i) - v[i]).abs() < 1e-6, "seed {seed} index {i}"); }
        }
        let z = crate::call("decision_diagram", &J::parse(r#"{"sets":[[1,2],[1,3],[2],[3]]}"#).unwrap()).unwrap();
        assert!(z.f("nodes").unwrap() < z.f("elements_listed").unwrap());
        let r = crate::call("decision_diagram", &J::parse(r#"{"vector":[1,0,0,1,0,0,0,0,0,0,0,0,1,0,0,1],"reorder":true}"#).unwrap()).unwrap();
        assert!(r.f("nodes").unwrap() <= 6.0);
    }
    #[test]
    fn mps_run__exact_when_bond_is_large_enough() {
        let r = ex("mps_run");
        assert!(r.b_or("exact", false) && r.f("largest_bond").unwrap() == 2.0);
        assert_eq!(r.get("counts").unwrap().as_obj().unwrap().len(), 2);
        for seed in 1..6 {
            let c = random(5, 30, seed);
            let mut m = super::Mps::new(5);
            for g in &c.ops { m.gate(g, 64).unwrap(); }
            let v = crate::sim::statevector(&c).unwrap();
            for i in 0..32 { let bits: Vec<usize> = (0..5).map(|q| i >> q & 1).collect(); assert!((m.amplitude(&bits) - v[i]).abs() < 1e-7, "seed {seed}"); }
        }
    }
    #[test]
    fn mps_run__canonical_form_reversed_cnot_and_visible_truncation() {
        let c = random(5, 40, 9);
        let mut m = super::Mps::new(5);
        for g in &c.ops { m.gate(g, 64).unwrap(); }
        m.canonicalize(4);
        for (l, r, d) in m.sites.iter().take(4) {
            for a in 0..*r { for b in 0..*r { let v = (0..l * 2).fold(crate::num::ZERO, |s, i| s + d[i * r + a].conj() * d[i * r + b]); assert!((v.re - f64::from(u8::from(a == b))).abs() < 1e-8 && v.im.abs() < 1e-8); } }
        }
        let rev = r#"{"circuit":{"qubits":3,"ops":[{"gate":"x","qubits":[2]},{"gate":"cx","qubits":[2,0]}]},"shots":50}"#;
        let r = crate::call("mps_run", &J::parse(rev).unwrap()).unwrap();
        assert_eq!(r.get("counts").unwrap().f("101").unwrap(), 50.0);
        let tight = crate::call("mps_run", &crate::obj! {"circuit" => c.to_json(), "max_bond" => 1usize}).unwrap();
        assert!(!tight.b_or("exact", true) && tight.f("discarded_weight").unwrap() > 1e-3);
    }
    #[test]
    fn tensor_compress__low_rank_data() {
        let r = ex("tensor_compress");
        assert!(r.f("relative_error").unwrap() < 1e-9 && r.f("compression_ratio").unwrap() > 1.5, "{r}");
        let t = crate::call("tensor_compress", &J::parse(r#"{"data":[1,2,3,2,4,6,3,6,9,4,8,12],"shape":[4,3],"format":"tucker"}"#).unwrap()).unwrap();
        assert!(t.f("relative_error").unwrap() < 1e-6 && t.f("stored_numbers").unwrap() < 12.0, "{t}");
    }
    #[test]
    fn contraction_path__beats_left_to_right() {
        let r = ex("contraction_path");
        assert!(r.f("scalar_multiplications").unwrap() < 20_000.0 + 1.0, "{r}");
        assert_eq!(r.arr("path").unwrap().len(), 3);
    }
    #[test]
    fn pauli_propagation__matches_statevector() {
        for seed in 1..10 {
            let mut c = random(3, 20, seed);
            c.ops.retain(|g| g.name != "ry" && g.name != "swap");
            let v = crate::sim::statevector(&c).unwrap();
            for p in ["XXI", "YZX", "IIZ", "ZYI"] {
                let want = crate::sim::Pauli::parse(p, 1.0, 3).unwrap().expect(&v);
                let got = crate::call("pauli_propagation", &crate::obj! {"circuit" => c.to_json(), "observable" => J::Arr(vec![crate::obj!{"pauli" => p}])}).unwrap().f("expectation").unwrap();
                assert!((got - want).abs() < 1e-8, "seed {seed} {p}: {got} vs {want}");
            }
        }
        assert!(ex("pauli_propagation").b_or("exact", false));
    }
    #[test]
    fn magic_analysis__t_state() {
        let r = ex("magic_analysis");
        assert!((r.f("stabilizer_renyi_entropy_m2").unwrap() - (4.0f64 / 3.0).log2()).abs() < 1e-9, "{r}");
    }
    #[test]
    fn fermion_gaussian__particle_moves_and_number_is_conserved() {
        let r = ex("fermion_gaussian");
        assert!(r.b_or("particle_number_conserved", false));
        assert!(r.floats("occupations").unwrap()[99] > 0.0);
    }
    #[test]
    fn circuit_cut__recombination_is_exact() {
        let r = ex("circuit_cut");
        assert!(r.f("largest_error_vs_uncut").unwrap() < 1e-9, "{r}");
        assert_eq!(r.uints("fragments").unwrap(), vec![2, 2]);
    }
    /// rows: V2-081
    #[test]
    fn magic_analysis__clifford_t_matches_statevector_with_magic_overhead() {
        let cliff_t = r#"{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"h","qubits":[1]},{"gate":"t","qubits":[1]},{"gate":"cx","qubits":[0,1]}]}"#;
        let circ = crate::circuit::Circuit::from_json(&J::parse(cliff_t).unwrap(), None).unwrap();
        let sv = crate::sim::statevector(&circ).unwrap();
        let want = crate::sim::Pauli::parse("ZZ", 1.0, 2).unwrap().expect(&sv);
        let pp = crate::call("pauli_propagation", &J::parse(&format!(r#"{{"circuit":{cliff_t},"observable":[{{"pauli":"ZZ"}}]}}"#)).unwrap()).unwrap();
        assert!((pp.f("expectation").unwrap() - want).abs() < 1e-8);
        let magic_t = crate::call("magic_analysis", &J::parse(&format!(r#"{{"circuit":{cliff_t}}}"#)).unwrap()).unwrap();
        let cliff_only = r#"{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#;
        let magic_c = crate::call("magic_analysis", &J::parse(&format!(r#"{{"circuit":{cliff_only}}}"#)).unwrap()).unwrap();
        assert!(magic_t.f("stabilizer_renyi_entropy_m2").unwrap() > magic_c.f("stabilizer_renyi_entropy_m2").unwrap(), "{magic_t} vs {magic_c}");
        assert!(magic_c.f("stabilizer_renyi_entropy_m2").unwrap() < 1e-9);
    }
    /// rows: MS-019
    #[test]
    fn decision_diagram__ghz_compact_vs_random_adversary() {
        let ghz = r#"{"qubits":6,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[2,3]},{"gate":"cx","qubits":[3,4]},{"gate":"cx","qubits":[4,5]}]}"#;
        let d_ghz = crate::call("decision_diagram", &J::parse(&format!(r#"{{"circuit":{ghz}}}"#)).unwrap()).unwrap();
        let rand_c = random(6, 30, 17).to_json();
        let d_rand = crate::call("decision_diagram", &crate::obj! {"circuit" => rand_c}).unwrap();
        assert!(d_ghz.f("distinct_weights").unwrap() < d_rand.f("distinct_weights").unwrap(), "GHZ weights vs random weights: {} vs {}", d_ghz, d_rand);
        assert!(d_ghz.f("nodes").unwrap() < 64.0, "GHZ must stay much smaller than dense 2^6=64");
    }
}
