//! Optimisation: exact and heuristic classical solvers, QUBO/Ising mapping, verification,
//! verdicts against a classical baseline, and business templates built on one declarative model.
use crate::json::{J, R};
use crate::num::Rng;
use crate::{obj, Op};
use std::collections::BTreeMap;

// ── declarative 0/1 and continuous model ────────────────────────────────────
#[derive(Debug, Clone)]
pub struct Con { pub name: String, pub a: Vec<(usize, f64)>, pub sense: u8, pub rhs: f64, pub soft: Option<f64> }
const LE: u8 = 0;
const GE: u8 = 1;
const EQ: u8 = 2;

#[derive(Debug, Clone, Default)]
pub struct Model { pub names: Vec<String>, pub linear: Vec<f64>, pub quad: BTreeMap<(usize, usize), f64>, pub cons: Vec<Con>, pub maximize: bool, pub units: String }

impl Model {
    pub fn var(&mut self, name: impl Into<String>, cost: f64) -> usize { self.names.push(name.into()); self.linear.push(cost); self.names.len() - 1 }
    pub fn pair(&mut self, i: usize, j: usize, w: f64) { if i == j { self.linear[i] += w; } else { *self.quad.entry((i.min(j), i.max(j))).or_insert(0.0) += w; } }
    pub fn con(&mut self, name: impl Into<String>, a: Vec<(usize, f64)>, sense: u8, rhs: f64) { self.cons.push(Con { name: name.into(), a, sense, rhs, soft: None }); }
    pub fn value(&self, x: &[u8]) -> f64 {
        let mut v: f64 = self.linear.iter().zip(x).map(|(c, &b)| c * b as f64).sum();
        for (&(i, j), &w) in &self.quad { if x[i] == 1 && x[j] == 1 { v += w; } }
        v
    }
    pub fn violation(c: &Con, x: &[u8]) -> f64 {
        let lhs: f64 = c.a.iter().map(|&(i, w)| w * x[i] as f64).sum();
        match c.sense { LE => (lhs - c.rhs).max(0.0), GE => (c.rhs - lhs).max(0.0), _ => (lhs - c.rhs).abs() }
    }
    pub fn feasible(&self, x: &[u8]) -> bool { self.cons.iter().all(|c| c.soft.is_some() || Self::violation(c, x) < 1e-9) }
    /// Minimisation score with soft-constraint penalties.
    pub fn score(&self, x: &[u8]) -> f64 {
        let v = self.value(x);
        let soft: f64 = self.cons.iter().filter_map(|c| c.soft.map(|w| w * Self::violation(c, x))).sum();
        if self.maximize { -v + soft } else { v + soft }
    }
    fn hard_violation(&self, x: &[u8]) -> f64 { self.cons.iter().filter(|c| c.soft.is_none()).map(|c| Self::violation(c, x)).sum() }

    /// {"variables":[..],"objective":{"linear":[..],"quadratic":[[i,j,w]]},"sense":"min","constraints":[{"name","terms":[[i,w]],"op":"<=","rhs",("soft":w)}]}
    pub fn from_json(j: &J) -> R<Model> {
        let mut m = Model { maximize: j.s_or("sense", "min") == "max", units: j.s_or("units", "").into(), ..Model::default() };
        let obj_ = j.get("objective").ok_or("'objective' is required")?;
        let lin = obj_.floats("linear")?;
        if lin.is_empty() || lin.len() > 2000 { return Err("models need 1 to 2000 variables".into()); }
        for (i, c) in lin.iter().enumerate() {
            let name = j.get("variables").and_then(J::as_arr).and_then(|a| a.get(i)).and_then(J::as_str).map(String::from).unwrap_or_else(|| format!("x{i}"));
            m.var(name, *c);
        }
        let n = m.names.len();
        if obj_.has("quadratic") {
            for q in obj_.rows("quadratic")? { if q.len() != 3 || q[0] as usize >= n || q[1] as usize >= n { return Err("quadratic terms are [i, j, weight]".into()); } m.pair(q[0] as usize, q[1] as usize, q[2]); }
        }
        if let Some(cons) = j.get("constraints").and_then(J::as_arr) {
            for (k, c) in cons.iter().enumerate() {
                let terms = c.rows("terms")?;
                if terms.iter().any(|t| t.len() != 2 || t[0] < 0.0 || t[0] as usize >= n) { return Err("constraint terms are [variable index, coefficient]".into()); }
                let sense = match c.s("op")? { "<=" => LE, ">=" => GE, "==" | "=" => EQ, o => return Err(format!("unknown constraint operator '{o}'")) };
                m.cons.push(Con { name: c.s_or("name", &format!("c{k}")).into(), a: terms.iter().map(|t| (t[0] as usize, t[1])).collect(), sense, rhs: c.f("rhs")?, soft: if c.has("soft") { Some(c.f("soft")?) } else { None } });
            }
        }
        Ok(m)
    }
}

pub struct Solution { pub x: Vec<u8>, pub value: f64, pub feasible: bool, pub optimal: bool, pub method: &'static str, pub bound: Option<f64>, pub ms: f64, pub evaluations: u64 }

/// Depth-first branch and bound with constraint-interval pruning. Proves optimality or reports the gap.
pub fn exact(m: &Model, node_limit: u64) -> Solution {
    let t = std::time::Instant::now();
    let n = m.names.len();
    let sign = if m.maximize { -1.0 } else { 1.0 };
    // Optimistic contribution of the undecided suffix.
    let mut tail = vec![0.0; n + 1];
    for i in (0..n).rev() {
        let mut best = (sign * m.linear[i]).min(0.0);
        for (&(a, b), &w) in &m.quad { if a.max(b) == i { best += (sign * w).min(0.0); } }
        tail[i] = tail[i + 1] + best;
    }
    let mut incident: Vec<Vec<(usize, f64)>> = vec![vec![]; n];
    for (&(i, j), &w) in &m.quad { incident[j].push((i, w)); }
    struct S<'a> { m: &'a Model, x: Vec<u8>, best: Option<(f64, Vec<u8>)>, tail: Vec<f64>, incident: Vec<Vec<(usize, f64)>>, lhs: Vec<f64>, slack: Vec<Vec<(f64, f64)>>, col: Vec<Vec<(usize, f64)>>, nodes: u64, limit: u64, sign: f64 }
    impl S<'_> {
        fn go(&mut self, i: usize, partial: f64) {
            self.nodes += 1;
            if self.nodes > self.limit { return; }
            for (k, c) in self.m.cons.iter().enumerate() {
                if c.soft.is_some() { continue; }
                let (lo, hi) = self.slack[k][i];
                let (min, max) = (self.lhs[k] + lo, self.lhs[k] + hi);
                if (c.sense != GE && min > c.rhs + 1e-9) || (c.sense != LE && max < c.rhs - 1e-9) { return; }
            }
            if let Some((b, _)) = &self.best { if partial + self.tail[i] >= *b - 1e-12 { return; } }
            if i == self.x.len() {
                let score = self.m.score(&self.x);
                if self.best.as_ref().is_none_or(|(b, _)| score < *b - 1e-12) { self.best = Some((score, self.x.clone())); }
                return;
            }
            let add = self.sign * (self.m.linear[i] + self.incident[i].iter().map(|&(j, w)| w * self.x[j] as f64).sum::<f64>());
            let order = if add < 0.0 { [1u8, 0] } else { [0, 1] };
            for b in order {
                self.x[i] = b;
                if b == 1 { for &(k, w) in &self.col[i] { self.lhs[k] += w; } }
                self.go(i + 1, partial + if b == 1 { add } else { 0.0 });
                if b == 1 { for &(k, w) in &self.col[i] { self.lhs[k] -= w; } }
            }
            self.x[i] = 0;
        }
    }
    let mut col = vec![vec![]; n];
    let slack = m.cons.iter().enumerate().map(|(k, c)| {
        let mut w = vec![0.0; n];
        for &(i, a) in &c.a { w[i] += a; }
        for i in 0..n { if w[i] != 0.0 { col[i].push((k, w[i])); } }
        let mut s = vec![(0.0, 0.0); n + 1];
        for i in (0..n).rev() { s[i] = (s[i + 1].0 + w[i].min(0.0), s[i + 1].1 + w[i].max(0.0)); }
        s
    }).collect();
    let mut s = S { m, x: vec![0; n], best: None, tail: tail.clone(), incident, lhs: vec![0.0; m.cons.len()], slack, col, nodes: 0, limit: node_limit, sign };
    s.go(0, 0.0);
    let complete = s.nodes <= node_limit;
    let (x, feasible) = match s.best { Some((_, x)) => (x, true), None => (vec![0; n], false) };
    Solution { value: m.value(&x), feasible, optimal: complete && feasible, method: "branch and bound", bound: (!complete).then(|| sign * tail[0]), ms: t.elapsed().as_secs_f64() * 1e3, evaluations: s.nodes, x }
}

/// Simulated annealing on the model itself (violations penalised).
pub fn anneal(m: &Model, sweeps: usize, seed: u64, start: Option<&[u8]>) -> Solution {
    let t = std::time::Instant::now();
    let n = m.names.len();
    let scale = m.linear.iter().map(|x| x.abs()).chain(m.quad.values().map(|x| x.abs())).fold(1.0, f64::max);
    let pen = 4.0 * scale;
    let energy = |x: &[u8]| m.score(x) + pen * m.hard_violation(x);
    let mut rng = Rng::new(seed);
    let mut best: Vec<u8> = start.map(<[u8]>::to_vec).unwrap_or_else(|| vec![0; n]);
    let mut best_e = energy(&best);
    let mut evals = 0u64;
    for restart in 0..4 {
        let mut x: Vec<u8> = if restart == 0 { best.clone() } else { (0..n).map(|_| (rng.u64() & 1) as u8).collect() };
        let mut e = energy(&x);
        for s in 0..sweeps {
            let temp = scale * 2.0 * (0.005f64).powf(s as f64 / sweeps.max(1) as f64);
            for _ in 0..n {
                // single flips, and swaps so that one-hot constraints can move
                let i = rng.below(n);
                let j = rng.below(n);
                let swap = rng.chance(0.3) && x[i] != x[j];
                x[i] ^= 1;
                if swap { x[j] ^= 1; }
                let ne = energy(&x);
                evals += 1;
                if ne <= e || rng.f64() < ((e - ne) / temp).exp() {
                    e = ne;
                    if e < best_e - 1e-12 { best_e = e; best = x.clone(); }
                } else { x[i] ^= 1; if swap { x[j] ^= 1; } }
            }
        }
    }
    Solution { value: m.value(&best), feasible: m.feasible(&best), optimal: false, method: "simulated annealing", bound: None, ms: t.elapsed().as_secs_f64() * 1e3, evaluations: evals, x: best }
}

pub struct Qubo { pub n: usize, pub q: BTreeMap<(usize, usize), f64>, pub offset: f64, pub slack: usize, pub penalty: f64 }
impl Qubo {
    pub fn value(&self, x: &[u8]) -> f64 { self.offset + self.q.iter().map(|(&(i, j), &w)| if x[i] == 1 && x[j] == 1 { w } else { 0.0 }).sum::<f64>() }
    fn add(&mut self, i: usize, j: usize, w: f64) { *self.q.entry((i.min(j), i.max(j))).or_insert(0.0) += w; }
}

/// Constraints become quadratic penalties; inequalities get binary slack. Integer coefficients required.
pub fn to_qubo(m: &Model, penalty: Option<f64>) -> R<Qubo> {
    let sign = if m.maximize { -1.0 } else { 1.0 };
    let p = penalty.unwrap_or_else(|| 1.0 + m.linear.iter().map(|x| x.abs()).sum::<f64>() + m.quad.values().map(|x| x.abs()).sum::<f64>());
    let mut q = Qubo { n: m.names.len(), q: BTreeMap::new(), offset: 0.0, slack: 0, penalty: p };
    for (i, c) in m.linear.iter().enumerate() { if *c != 0.0 { q.add(i, i, sign * c); } }
    for (&(i, j), &w) in &m.quad { q.add(i, j, sign * w); }
    for c in &m.cons {
        let whole = |x: f64| (x - x.round()).abs() < 1e-9;
        let mut terms = c.a.clone();
        if c.sense != EQ {
            if !c.a.iter().all(|t| whole(t.1)) || !whole(c.rhs) { return Err(format!("constraint '{}' needs integer coefficients to add slack bits", c.name)); }
            let lo: f64 = c.a.iter().map(|t| t.1.min(0.0)).sum();
            let hi: f64 = c.a.iter().map(|t| t.1.max(0.0)).sum();
            let (range, dir) = if c.sense == LE { (c.rhs - lo, 1.0) } else { (hi - c.rhs, -1.0) };
            if range < 0.0 { return Err(format!("constraint '{}' can never be satisfied", c.name)); }
            let mut left = range.round() as u64;
            let mut unit = 1u64;
            while left > 0 {
                let w = unit.min(left);
                terms.push((q.n, dir * w as f64));
                q.n += 1;
                q.slack += 1;
                left -= w;
                unit *= 2;
                if q.n > 4000 { return Err("the QUBO would exceed 4000 bits".into()); }
            }
        }
        let mut merged: BTreeMap<usize, f64> = BTreeMap::new();
        for (i, a) in terms { *merged.entry(i).or_insert(0.0) += a; }
        let terms: Vec<(usize, f64)> = merged.into_iter().collect();
        let weight = c.soft.unwrap_or(p);
        q.offset += weight * c.rhs * c.rhs;
        for &(i, a) in &terms {
            q.add(i, i, weight * (a * a - 2.0 * c.rhs * a));
            for &(j, b) in &terms { if j > i { q.add(i, j, weight * 2.0 * a * b); } }
        }
    }
    Ok(q)
}

/// h, J and offset of the equivalent Ising model (x = (1 − s)/2).
pub fn to_ising(q: &Qubo) -> (Vec<f64>, BTreeMap<(usize, usize), f64>, f64) {
    let mut h = vec![0.0; q.n];
    let mut jj = BTreeMap::new();
    let mut off = q.offset;
    for (&(i, j), &w) in &q.q {
        if i == j { h[i] -= w / 2.0; off += w / 2.0; }
        else { h[i] -= w / 4.0; h[j] -= w / 4.0; *jj.entry((i, j)).or_insert(0.0) += w / 4.0; off += w / 4.0; }
    }
    (h, jj, off)
}

/// QAOA on the QUBO's diagonal cost, grid-then-refine over 2p angles.
pub fn qaoa(q: &Qubo, layers: usize, seed: u64, shots: usize) -> R<(Vec<u8>, f64, f64, Vec<f64>)> {
    use crate::num::{c, C};
    if q.n > 18 { return Err(format!("QAOA simulation is limited to 18 bits; this QUBO has {} (including {} slack bits)", q.n, q.slack)); }
    let dim = 1usize << q.n;
    let cost: Vec<f64> = (0..dim).map(|i| q.value(&(0..q.n).map(|b| (i >> b & 1) as u8).collect::<Vec<_>>())).collect();
    let (lo, hi) = cost.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &x| (a.min(x), b.max(x)));
    let norm = (hi - lo).max(1e-9);
    let state = |p: &[f64]| -> Vec<C> {
        let mut s = vec![c(1.0 / (dim as f64).sqrt(), 0.0); dim];
        for l in 0..p.len() / 2 {
            for (i, a) in s.iter_mut().enumerate() { *a = *a * C::expi(-p[2 * l] * (cost[i] - lo) / norm * std::f64::consts::TAU); }
            let (cs, sn) = (p[2 * l + 1].cos(), p[2 * l + 1].sin());
            let m = crate::num::Mat::new(2, 2, vec![c(cs, 0.0), c(0.0, -sn), c(0.0, -sn), c(cs, 0.0)]);
            for b in 0..q.n { crate::sim::apply(&mut s, &[], &[b], &m); }
        }
        s
    };
    let expect = |p: &[f64]| state(p).iter().zip(&cost).map(|(a, c)| a.norm2() * c).sum::<f64>();
    let mut rng = Rng::new(seed);
    let mut params: Vec<f64> = (0..layers).flat_map(|l| { let f = (l as f64 + 0.5) / layers as f64; [0.3 * f, 0.4 * (1.0 - f)] }).collect();
    let mut best = expect(&params);
    for _ in 0..30 { let trial: Vec<f64> = (0..2 * layers).map(|_| rng.range(0.0, 1.2)).collect(); let e = expect(&trial); if e < best { best = e; params = trial; } }
    let mut step = 0.2;
    while step > 0.005 {
        let mut improved = false;
        for k in 0..params.len() { for d in [step, -step] { let mut t = params.clone(); t[k] += d; let e = expect(&t); if e < best { best = e; params = t; improved = true; } } }
        if !improved { step *= 0.5; }
    }
    let probs: Vec<f64> = state(&params).iter().map(|a| a.norm2()).collect();
    let samples = crate::sim::draw(&probs, shots, &mut rng);
    let pick = samples.keys().copied().min_by(|&a, &b| cost[a].total_cmp(&cost[b])).unwrap_or(0);
    Ok(((0..q.n).map(|b| (pick >> b & 1) as u8).collect(), best, cost[pick], params))
}

fn solution_json(m: &Model, s: &Solution) -> J {
    let chosen: Vec<String> = s.x.iter().zip(&m.names).filter(|p| *p.0 == 1).map(|p| p.1.clone()).collect();
    let soft: Vec<J> = m.cons.iter().filter(|c| c.soft.is_some()).map(|c| obj! {"name" => c.name.clone(), "violation" => Model::violation(c, &s.x), "penalty" => c.soft.unwrap_or(0.0) * Model::violation(c, &s.x)}).collect();
    let binding: Vec<String> = m.cons.iter().filter(|c| c.soft.is_none() && c.sense != EQ && (c.a.iter().map(|&(i, w)| w * s.x[i] as f64).sum::<f64>() - c.rhs).abs() < 1e-9).map(|c| c.name.clone()).collect();
    obj! {"method" => s.method, "objective" => s.value, "feasible" => s.feasible, "proven_optimal" => s.optimal, "bound" => s.bound, "chosen" => chosen, "assignment" => s.x.iter().map(|&b| b as usize).collect::<Vec<_>>(), "ms" => s.ms, "evaluations" => s.evaluations as usize, "binding_constraints" => binding, "soft_constraints" => J::Arr(soft)}
}

/// Smallest set of hard constraints that cannot hold together (deletion filter).
pub fn conflict(m: &Model, nodes: u64) -> Option<Vec<String>> {
    let feasible = |keep: &[usize]| { let mut t = m.clone(); t.cons = keep.iter().map(|&i| m.cons[i].clone()).collect(); t.linear.iter_mut().for_each(|x| *x = 0.0); t.quad.clear(); let s = exact(&t, nodes); s.feasible || s.evaluations > nodes };
    let mut keep: Vec<usize> = (0..m.cons.len()).filter(|&i| m.cons[i].soft.is_none()).collect();
    if feasible(&keep) { return None; }
    for i in keep.clone() { let trial: Vec<usize> = keep.iter().copied().filter(|&k| k != i).collect(); if !feasible(&trial) { keep = trial; } }
    Some(keep.iter().map(|&i| m.cons[i].name.clone()).collect())
}

/// Classical first; QAOA only when it fits; an honest verdict either way.
pub fn solve_model(m: &Model, a: &J) -> R {
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let limit = a.u_max("node_limit", 2_000_000, 20_000_000)? as u64;
    let classical = exact(m, limit);
    let classical = if classical.optimal { classical } else {
        let heur = anneal(m, 200, seed, classical.feasible.then_some(classical.x.as_slice()));
        if heur.feasible && (!classical.feasible || m.score(&heur.x) < m.score(&classical.x)) { Solution { bound: classical.bound, ..heur } } else { classical }
    };
    let mut fields = vec![("classical".to_string(), solution_json(m, &classical))];
    if !classical.feasible {
        let why = conflict(m, limit.min(200_000));
        fields.push(("conflicting_constraints".into(), J::from(why.clone())));
        fields.push(("verdict".into(), J::from(if why.is_some() { "infeasible: the listed constraints cannot all hold" } else { "no feasible solution found within the search limit" })));
        return Ok(J::Obj(fields));
    }
    if let Some(b) = classical.bound { fields.push(("optimality_gap".into(), J::from(((classical.value - b).abs() / classical.value.abs().max(1e-9)).abs()))); }
    let mut verdict = "use the classical solution".to_string();
    if a.b_or("qaoa", true) {
        match to_qubo(m, if a.has("penalty") { Some(a.f("penalty")?) } else { None }) {
            Ok(q) if q.n <= 16 => {
                let t = std::time::Instant::now();
                let (bits, expected, _, angles) = qaoa(&q, a.u_max("layers", 2, 4)?.max(1), seed, a.u_max("shots", 1024, 100_000)?)?;
                let x = &bits[..m.names.len()];
                let feasible = m.feasible(x);
                fields.push(("quantum_simulation".into(), obj! {"method" => "QAOA on an exact simulator", "bits" => q.n, "slack_bits" => q.slack, "penalty" => q.penalty, "objective" => m.value(x), "feasible" => feasible, "expected_qubo_value" => expected, "angles" => angles, "ms" => t.elapsed().as_secs_f64() * 1e3, "exact" => false}));
                if feasible && (m.score(x) - m.score(&classical.x)).abs() < 1e-9 { verdict = "QAOA matched the classical answer but was slower; no quantum advantage".into(); }
                else { verdict = "QAOA did not match the classical answer; use the classical solution".into(); }
            }
            Ok(q) => fields.push(("quantum_skipped".into(), J::from(format!("{} QUBO bits exceed the 16-bit simulation limit used here", q.n)))),
            Err(e) => fields.push(("quantum_skipped".into(), J::from(e))),
        }
    }
    fields.push(("verdict".into(), J::from(verdict)));
    fields.push(("decision_check".into(), obj! {"feasible_against_original_model" => m.feasible(&classical.x), "objective_recomputed" => m.value(&classical.x)}));
    Ok(J::Obj(fields))
}

fn optimize_model(a: &J) -> R { solve_model(&Model::from_json(a.get("model").ok_or("'model' is required")?)?, a) }

fn qubo_convert(a: &J) -> R {
    let m = Model::from_json(a.get("model").ok_or("'model' is required")?)?;
    let q = to_qubo(&m, if a.has("penalty") { Some(a.f("penalty")?) } else { None })?;
    let (h, jj, off) = to_ising(&q);
    let mut calibration = vec![];
    if q.n <= 18 {
        // Smallest tested penalty whose QUBO minimum is feasible and optimal.
        let best = exact(&m, 2_000_000);
        for factor in [0.05, 0.1, 0.25, 0.5, 1.0] {
            let t = to_qubo(&m, Some(q.penalty * factor))?;
            if t.n > 18 { break; }
            let arg = (0..1usize << t.n).min_by(|&a, &b| t.value(&bits(a, t.n)).total_cmp(&t.value(&bits(b, t.n)))).unwrap_or(0);
            let x = bits(arg, t.n);
            let ok = m.feasible(&x[..m.names.len()]) && (!best.feasible || (m.score(&x[..m.names.len()]) - m.score(&best.x)).abs() < 1e-9);
            calibration.push(obj! {"penalty" => q.penalty * factor, "minimum_is_correct" => ok});
        }
    }
    Ok(obj! {"bits" => q.n, "slack_bits" => q.slack, "penalty" => q.penalty, "offset" => q.offset,
        "qubo" => J::Arr(q.q.iter().map(|(&(i, j), &w)| J::from(vec![i as f64, j as f64, w])).collect()),
        "ising" => obj!{"h" => h, "j" => J::Arr(jj.iter().map(|(&(i, j), &w)| J::from(vec![i as f64, j as f64, w])).collect()), "offset" => off},
        "penalty_calibration" => J::Arr(calibration)})
}
fn bits(i: usize, n: usize) -> Vec<u8> { (0..n).map(|b| (i >> b & 1) as u8).collect() }

/// Dense two-phase simplex for  min c·x  s.t. rows, x ≥ 0.  Returns (x, value) or a reason.
pub fn simplex(c: &[f64], rows: &[(Vec<f64>, u8, f64)]) -> R<(Vec<f64>, f64)> {
    let (n, m) = (c.len(), rows.len());
    let slacks = rows.iter().filter(|r| r.1 != EQ).count();
    let total = n + slacks + m;
    let mut t = vec![vec![0.0; total + 1]; m];
    let mut basis = vec![0; m];
    let mut s = n;
    for (i, (a, sense, b)) in rows.iter().enumerate() {
        t[i][..n].copy_from_slice(a);
        t[i][total] = *b;
        if *sense != EQ { t[i][s] = if *sense == LE { 1.0 } else { -1.0 }; s += 1; }
        if t[i][total] < 0.0 { t[i].iter_mut().for_each(|x| *x = -*x); }
        t[i][n + slacks + i] = 1.0;
        basis[i] = n + slacks + i;
    }
    let run = |t: &mut Vec<Vec<f64>>, basis: &mut Vec<usize>, cost: &[f64], allowed: usize| -> R<f64> {
        for _ in 0..20_000 {
            let reduced = |j: usize, t: &Vec<Vec<f64>>, basis: &Vec<usize>| cost[j] - (0..m).map(|i| cost[basis[i]] * t[i][j]).sum::<f64>();
            let Some(enter) = (0..allowed).find(|&j| reduced(j, t, basis) < -1e-9) else { return Ok((0..m).map(|i| cost[basis[i]] * t[i][total]).sum()) };
            let leave = (0..m).filter(|&i| t[i][enter] > 1e-9).min_by(|&a, &b| (t[a][total] / t[a][enter]).total_cmp(&(t[b][total] / t[b][enter])).then(basis[a].cmp(&basis[b]))).ok_or("the problem is unbounded")?;
            let piv = t[leave][enter];
            t[leave].iter_mut().for_each(|x| *x /= piv);
            let row = t[leave].clone();
            for i in 0..m { if i != leave { let f = t[i][enter]; if f != 0.0 { for j in 0..=total { t[i][j] -= f * row[j]; } } } }
            basis[leave] = enter;
        }
        Err("simplex did not converge".into())
    };
    let phase1: Vec<f64> = (0..total).map(|j| if j >= n + slacks { 1.0 } else { 0.0 }).collect();
    if run(&mut t, &mut basis, &phase1, total)? > 1e-7 { return Err("the linear program is infeasible".into()); }
    let mut cost = vec![0.0; total];
    cost[..n].copy_from_slice(c);
    for i in 0..m {
        if basis[i] >= n + slacks {
            if let Some(j) = (0..n + slacks).find(|&j| t[i][j].abs() > 1e-9) {
                let piv = t[i][j];
                t[i].iter_mut().for_each(|x| *x /= piv);
                let row = t[i].clone();
                for k in 0..m { if k != i { let f = t[k][j]; for l in 0..=total { t[k][l] -= f * row[l]; } } }
                basis[i] = j;
            }
        }
    }
    let value = run(&mut t, &mut basis, &cost, n + slacks)?;
    let mut x = vec![0.0; n];
    for i in 0..m { if basis[i] < n { x[basis[i]] = t[i][total]; } }
    Ok((x, value))
}

/// Mixed-integer linear programme by branch and bound over the simplex relaxation.
fn linear_program(a: &J) -> R {
    let c = a.floats("objective")?;
    let n = c.len();
    if n == 0 || n > 200 { return Err("1 to 200 variables".into()); }
    let sign = if a.s_or("sense", "min") == "max" { -1.0 } else { 1.0 };
    let cost: Vec<f64> = c.iter().map(|x| x * sign).collect();
    let mut rows = vec![];
    for r in a.arr("constraints")? {
        let coeffs = r.floats("a")?;
        if coeffs.len() != n { return Err("every constraint needs one coefficient per variable".into()); }
        let sense = match r.s("op")? { "<=" => LE, ">=" => GE, "==" | "=" => EQ, o => return Err(format!("unknown operator '{o}'")) };
        rows.push((coeffs, sense, r.f("rhs")?));
    }
    if rows.len() > 200 { return Err("limit is 200 constraints".into()); }
    let ints: Vec<usize> = if a.has("integers") { a.uints("integers")? } else { vec![] };
    if ints.iter().any(|&i| i >= n) { return Err("integer indices out of range".into()); }
    let relax = simplex(&cost, &rows)?;
    let mut best: Option<(Vec<f64>, f64)> = None;
    let mut stack = vec![rows.clone()];
    let mut nodes = 0;
    while let Some(node) = stack.pop() {
        nodes += 1;
        if nodes > 5000 { break; }
        let Ok((x, v)) = simplex(&cost, &node) else { continue };
        if best.as_ref().is_some_and(|b| v >= b.1 - 1e-9) { continue; }
        match ints.iter().find(|&&i| (x[i] - x[i].round()).abs() > 1e-6) {
            None => best = Some((x, v)),
            Some(&i) => {
                for (sense, rhs) in [(LE, x[i].floor()), (GE, x[i].ceil())] {
                    let mut child = node.clone();
                    let mut row = vec![0.0; n];
                    row[i] = 1.0;
                    child.push((row, sense, rhs));
                    stack.push(child);
                }
            }
        }
    }
    let (x, v) = best.ok_or("no integer solution found")?;
    Ok(obj! {"solution" => x, "objective" => v * sign, "relaxation" => relax.1 * sign, "nodes" => nodes, "proven_optimal" => stack.is_empty()})
}

/// Pareto frontier of two or more linear objectives over the feasible set.
fn pareto(a: &J) -> R {
    let m = Model::from_json(a.get("model").ok_or("'model' is required")?)?;
    let n = m.names.len();
    if n > 20 { return Err("the exact frontier is limited to 20 variables".into()); }
    let objs = a.rows("objectives")?;
    if objs.len() < 2 || objs.len() > 5 || objs.iter().any(|o| o.len() != n) { return Err("give 2 to 5 objective vectors to maximise".into()); }
    let mut front: Vec<(Vec<f64>, usize)> = vec![];
    for i in 0..1usize << n {
        let x = bits(i, n);
        if !m.feasible(&x) { continue; }
        let v: Vec<f64> = objs.iter().map(|o| o.iter().zip(&x).map(|(c, &b)| c * b as f64).sum()).collect();
        let dominates = |a: &[f64], b: &[f64]| a.iter().zip(b).all(|(x, y)| x >= y) && a.iter().zip(b).any(|(x, y)| x > y);
        if front.iter().any(|f| dominates(&f.0, &v) || f.0 == v) { continue; }
        front.retain(|f| !dominates(&v, &f.0));
        front.push((v, i));
    }
    front.sort_by(|a, b| a.0[0].total_cmp(&b.0[0]));
    Ok(obj! {"points" => J::Arr(front.iter().map(|(v, i)| obj!{"objectives" => v.clone(), "chosen" => m.names.iter().enumerate().filter(|(k, _)| i >> k & 1 == 1).map(|x| x.1.clone()).collect::<Vec<_>>()}).collect())})
}

/// Robust (worst case) and stochastic (expected) choice across cost scenarios, plus a comparison table.
fn scenarios(a: &J) -> R {
    let base = Model::from_json(a.get("model").ok_or("'model' is required")?)?;
    let list = a.arr("scenarios")?;
    let n = base.names.len();
    if n > 20 || list.is_empty() || list.len() > 50 { return Err("limits: 20 variables, 1 to 50 scenarios".into()); }
    let models: Vec<(String, f64, Model)> = list.iter().enumerate().map(|(k, s)| {
        let mut m = base.clone();
        let lin = s.floats("linear")?;
        if lin.len() != n { return Err("each scenario needs one coefficient per variable".to_string()); }
        m.linear = lin;
        Ok((s.s_or("name", &format!("scenario {}", k + 1)).to_string(), s.f_or("probability", 1.0 / list.len() as f64)?, m))
    }).collect::<R<_>>()?;
    if (models.iter().map(|m| m.1).sum::<f64>() - 1.0).abs() > 1e-6 { return Err("probabilities must sum to 1".into()); }
    let pick = |score: &dyn Fn(&[u8]) -> f64| (0..1usize << n).map(|i| bits(i, n)).filter(|x| base.feasible(x)).min_by(|a, b| score(a).total_cmp(&score(b)));
    let expected = |x: &[u8]| models.iter().map(|m| m.1 * m.2.score(x)).sum::<f64>();
    let worst = |x: &[u8]| models.iter().map(|m| m.2.score(x)).fold(f64::NEG_INFINITY, f64::max);
    let stoch = pick(&expected).ok_or("no feasible solution")?;
    let robust = pick(&worst).ok_or("no feasible solution")?;
    let sign = if base.maximize { -1.0 } else { 1.0 };
    let table: Vec<J> = models.iter().map(|(name, p, m)| { let own = exact(m, 2_000_000); obj!{"scenario" => name.clone(), "probability" => *p, "optimum" => own.value, "stochastic_choice" => m.value(&stoch), "robust_choice" => m.value(&robust)} }).collect();
    Ok(obj! {"stochastic" => obj!{"assignment" => stoch.iter().map(|&b| b as usize).collect::<Vec<_>>(), "expected" => sign * expected(&stoch)}, "robust" => obj!{"assignment" => robust.iter().map(|&b| b as usize).collect::<Vec<_>>(), "worst_case" => sign * worst(&robust)}, "comparison" => J::Arr(table)})
}

/// Rolling-horizon production lot sizing with warm starts and human overrides.
fn rolling_horizon(a: &J) -> R {
    let demand = a.floats("demand")?;
    if demand.is_empty() || demand.len() > 200 || demand.iter().any(|d| *d < 0.0) { return Err("1 to 200 non-negative demands".into()); }
    let (setup, hold) = (a.f("setup_cost")?, a.f("holding_cost")?);
    let window = a.u_max("window", 4, 50)?.max(1);
    let forced: Vec<usize> = if a.has("force_production") { a.uints("force_production")? } else { vec![] };
    let banned: Vec<usize> = if a.has("forbid_production") { a.uints("forbid_production")? } else { vec![] };
    let mut plan = vec![0.0; demand.len()];
    let mut stock = 0.0;
    let mut t = 0;
    while t < demand.len() {
        // Silver–Meal inside the window: extend cover while average cost per period falls.
        let net = (demand[t] - stock).max(0.0);
        if (net > 0.0 || forced.contains(&t)) && !banned.contains(&t) {
            let mut cover = 1;
            let mut best = setup;
            let mut acc = setup;
            for k in 1..window.min(demand.len() - t) {
                acc += hold * k as f64 * demand[t + k];
                let avg = acc / (k + 1) as f64;
                if avg <= best || banned.contains(&(t + k)) { best = avg; cover = k + 1; } else { break; }
            }
            plan[t] = (demand[t..t + cover].iter().sum::<f64>() - stock).max(0.0);
        }
        stock += plan[t] - demand[t];
        if stock < -1e-9 { return Err(format!("period {t} cannot be met: production there is forbidden and stock is short")); }
        t += 1;
    }
    let mut s = 0.0;
    let mut cost = 0.0;
    let rows: Vec<J> = (0..demand.len()).map(|i| { s += plan[i] - demand[i]; if plan[i] > 0.0 { cost += setup; } cost += hold * s; obj!{"period" => i, "demand" => demand[i], "produce" => plan[i], "stock" => s, "overridden" => forced.contains(&i) || banned.contains(&i)} }).collect();
    // Exact reference (Wagner–Whitin dynamic programme).
    let n = demand.len();
    let mut best = vec![f64::INFINITY; n + 1];
    best[0] = 0.0;
    for j in 1..=n { for i in 0..j { let mut c = if demand[i..j].iter().any(|d| *d > 0.0) { setup } else { 0.0 }; for k in i..j { c += hold * (k - i) as f64 * demand[k]; } best[j] = best[j].min(best[i] + c); } }
    Ok(obj! {"plan" => J::Arr(rows), "cost" => cost, "optimal_cost_without_overrides" => best[n], "gap" => (cost - best[n]) / best[n].max(1e-9)})
}

// ── graph, routing and scheduling solvers ───────────────────────────────────
fn tour_len(d: &[Vec<f64>], t: &[usize]) -> f64 { (0..t.len()).map(|i| d[t[i]][t[(i + 1) % t.len()]]).sum() }
fn two_opt(d: &[Vec<f64>], t: &mut [usize]) {
    let n = t.len();
    loop {
        let mut better = false;
        for i in 1..n.saturating_sub(1) { for j in i + 1..n {
            let delta = d[t[i - 1]][t[j]] + d[t[i]][t[(j + 1) % n]] - d[t[i - 1]][t[i]] - d[t[j]][t[(j + 1) % n]];
            if delta < -1e-9 { t[i..=j].reverse(); better = true; }
        } }
        if !better { break; }
    }
}
/// Held–Karp for one vehicle's customers (depot = 0).
fn held_karp(d: &[Vec<f64>], cust: &[usize]) -> (f64, Vec<usize>) {
    let k = cust.len();
    if k == 0 { return (0.0, vec![0]); }
    let mut dp = vec![vec![(f64::INFINITY, usize::MAX); k]; 1 << k];
    for i in 0..k { dp[1 << i][i] = (d[0][cust[i]], usize::MAX); }
    for mask in 1..1usize << k { for last in 0..k { let (v, _) = dp[mask][last]; if !v.is_finite() { continue; } for next in 0..k { if mask >> next & 1 == 0 { let m2 = mask | 1 << next; let nv = v + d[cust[last]][cust[next]]; if nv < dp[m2][next].0 { dp[m2][next] = (nv, last); } } } } }
    let full = (1 << k) - 1;
    let (mut last, len) = (0..k).map(|i| (i, dp[full][i].0 + d[cust[i]][0])).min_by(|a, b| a.1.total_cmp(&b.1)).unwrap_or((0, 0.0));
    let mut mask = full;
    let mut path = vec![];
    while last != usize::MAX { path.push(cust[last]); let p = dp[mask][last].1; mask &= !(1 << last); last = p; }
    path.push(0);
    path.reverse();
    (len, path)
}

fn vehicle_routing(a: &J) -> R {
    let pts = a.rows("locations")?;
    if pts.len() < 2 || pts.len() > 200 || pts.iter().any(|p| p.len() != 2) { return Err("give 2 to 200 [x, y] locations, depot first".into()); }
    let n = pts.len();
    let d: Vec<Vec<f64>> = (0..n).map(|i| (0..n).map(|j| (pts[i][0] - pts[j][0]).hypot(pts[i][1] - pts[j][1])).collect()).collect();
    let demand = if a.has("demands") { a.floats("demands")? } else { std::iter::once(0.0).chain(std::iter::repeat(1.0)).take(n).collect() };
    if demand.len() != n { return Err("one demand per location".into()); }
    let cap = a.f_or("capacity", f64::INFINITY)?;
    if demand.iter().any(|&q| q > cap) { return Err("a single demand exceeds the vehicle capacity".into()); }
    let vehicles = a.u_max("vehicles", n, n)?.max(1);
    let t0 = std::time::Instant::now();
    let (routes, exactness): (Vec<Vec<usize>>, &str) = if n <= 11 {
        // Exact: best tour for every customer subset, then partition the customers.
        let k = n - 1;
        let tours: Vec<Option<(f64, Vec<usize>)>> = (0..1usize << k).map(|m| { let cust: Vec<usize> = (0..k).filter(|i| m >> i & 1 == 1).map(|i| i + 1).collect(); (cust.iter().map(|&c| demand[c]).sum::<f64>() <= cap).then(|| held_karp(&d, &cust)) }).collect();
        let mut best = vec![vec![(f64::INFINITY, 0usize); 1 << k]; vehicles.min(k) + 1];
        best[0][0] = (0.0, 0);
        for v in 1..best.len() {
            for mask in 0..1usize << k {
                let mut cur = best[v - 1][mask];
                cur.1 = 0;
                let mut sub = mask;
                while sub > 0 { if let Some((len, _)) = &tours[sub] { let c = best[v - 1][mask ^ sub].0 + len; if c < cur.0 { cur = (c, sub); } } sub = (sub - 1) & mask; }
                best[v][mask] = cur;
            }
        }
        let mut mask = (1 << k) - 1;
        let top = best.len() - 1;
        if !best[top][mask].0.is_finite() { return Err("the fleet cannot serve all demand".into()); }
        let mut routes = vec![];
        for v in (1..=top).rev() { let sub = best[v][mask].1; if sub != 0 { routes.push(tours[sub].as_ref().map(|t| t.1.clone()).unwrap_or_default()); mask ^= sub; } }
        (routes, "exact dynamic programme")
    } else {
        // Clarke–Wright savings followed by 2-opt.
        let mut routes: Vec<Vec<usize>> = (1..n).map(|i| vec![i]).collect();
        let mut savings: Vec<(f64, usize, usize)> = (1..n).flat_map(|i| (i + 1..n).map(move |j| (i, j))).map(|(i, j)| (d[0][i] + d[0][j] - d[i][j], i, j)).collect();
        savings.sort_by(|a, b| b.0.total_cmp(&a.0));
        for (_, i, j) in savings {
            let ri = routes.iter().position(|r| r.first() == Some(&i) || r.last() == Some(&i));
            let rj = routes.iter().position(|r| r.first() == Some(&j) || r.last() == Some(&j));
            if let (Some(x), Some(y)) = (ri, rj) {
                if x == y || routes[x].iter().chain(&routes[y]).map(|&c| demand[c]).sum::<f64>() > cap { continue; }
                let mut left = routes[x].clone();
                if left.first() == Some(&i) { left.reverse(); }
                let mut right = routes[y].clone();
                if right.last() == Some(&j) { right.reverse(); }
                left.extend(right);
                let (hi, lo) = (x.max(y), x.min(y));
                routes.remove(hi);
                routes[lo] = left;
            }
        }
        if routes.len() > vehicles { return Err(format!("the heuristic needs {} vehicles but only {vehicles} are available", routes.len())); }
        (routes.into_iter().map(|r| { let mut t = vec![0]; t.extend(r); two_opt(&d, &mut t); t }).collect(), "savings heuristic with 2-opt (not proven optimal)")
    };
    let rows: Vec<J> = routes.iter().enumerate().map(|(v, r)| obj!{"vehicle" => v, "stops" => r.clone(), "load" => r.iter().map(|&c| demand[c]).sum::<f64>(), "length" => tour_len(&d, r)}).collect();
    Ok(obj! {"routes" => J::Arr(rows), "total_length" => routes.iter().map(|r| tour_len(&d, r)).sum::<f64>(), "method" => exactness, "ms" => t0.elapsed().as_secs_f64() * 1e3, "all_served" => routes.iter().map(|r| r.len() - 1).sum::<usize>() == n - 1})
}

/// Job shop: each job is [[machine, duration], …]. Branch and bound on operation order.
fn job_shop(a: &J) -> R {
    let jobs: Vec<Vec<(usize, f64)>> = a.arr("jobs")?.iter().map(|j| j.as_arr().ok_or("each job is a list of [machine, duration]")?.iter().map(|o| { let v = crate::json::nums(o, "jobs")?; if v.len() != 2 || v[0] < 0.0 || v[0] >= 64.0 || v[1] <= 0.0 { return Err("operations are [machine, duration]".to_string()); } Ok((v[0] as usize, v[1])) }).collect()).collect::<R<_>>()?;
    let total: usize = jobs.iter().map(Vec::len).sum();
    if jobs.is_empty() || total > 100 { return Err("limit is 100 operations".into()); }
    struct S<'a> { jobs: &'a [Vec<(usize, f64)>], best: f64, plan: Vec<(usize, usize, f64)>, cur: Vec<(usize, usize, f64)>, nodes: u64 }
    impl S<'_> {
        fn go(&mut self, next: &mut [usize], jt: &mut [f64], mt: &mut [f64; 64], span: f64) {
            self.nodes += 1;
            if self.nodes > 400_000 { return; }
            // Bound: every job still needs its remaining work.
            let lb = (0..self.jobs.len()).map(|j| jt[j] + self.jobs[j][next[j]..].iter().map(|o| o.1).sum::<f64>()).fold(span, f64::max);
            if lb >= self.best { return; }
            let mut ready: Vec<(usize, f64)> = (0..self.jobs.len()).filter(|&j| next[j] < self.jobs[j].len()).map(|j| (j, jt[j].max(mt[self.jobs[j][next[j]].0]))).collect();
            if ready.is_empty() { self.best = span; self.plan = self.cur.clone(); return; }
            ready.sort_by(|a, b| a.1.total_cmp(&b.1));
            // Giffler–Thompson: only jobs competing on the earliest-finishing machine.
            let (fin, m) = ready.iter().map(|&(j, s)| (s + self.jobs[j][next[j]].1, self.jobs[j][next[j]].0)).min_by(|a, b| a.0.total_cmp(&b.0)).unwrap_or((0.0, 0));
            let competing: Vec<(usize, f64)> = ready.iter().copied().filter(|&(j, s)| self.jobs[j][next[j]].0 == m && s < fin).collect();
            for (j, start) in competing {
                let d = self.jobs[j][next[j]].1;
                let (oj, om) = (jt[j], mt[m]);
                jt[j] = start + d;
                mt[m] = start + d;
                self.cur.push((j, next[j], start));
                next[j] += 1;
                self.go(next, jt, mt, span.max(start + d));
                next[j] -= 1;
                self.cur.pop();
                jt[j] = oj;
                mt[m] = om;
            }
        }
    }
    let mut s = S { jobs: &jobs, best: f64::INFINITY, plan: vec![], cur: vec![], nodes: 0 };
    s.go(&mut vec![0; jobs.len()], &mut vec![0.0; jobs.len()], &mut [0.0; 64], 0.0);
    Ok(obj! {"makespan" => s.best, "proven_optimal" => s.nodes <= 400_000, "nodes" => s.nodes as usize,
        "schedule" => J::Arr(s.plan.iter().map(|&(j, k, start)| obj!{"job" => j, "operation" => k, "machine" => jobs[j][k].0, "start" => start, "end" => start + jobs[j][k].1}).collect())})
}

// ── business templates ──────────────────────────────────────────────────────
/// A template maps named business data onto the declarative model.
pub fn build_template(kind: &str, d: &J) -> R<Model> {
    let mut m = Model::default();
    let names = |k: &str| -> R<Vec<String>> { let v: Vec<String> = d.arr(k)?.iter().map(|x| x.as_str().map(String::from).ok_or_else(|| format!("'{k}' must be names"))).collect::<R<_>>()?; if v.is_empty() || v.len() > 200 { return Err(format!("'{k}' needs 1 to 200 names")); } Ok(v) };
    let vecn = |k: &str, n: usize| -> R<Vec<f64>> { let v = d.floats(k)?; if v.len() != n { return Err(format!("'{k}' needs {n} values")); } Ok(v) };
    let matn = |k: &str, r: usize, c: usize| -> R<Vec<Vec<f64>>> { let v = d.rows(k)?; if v.len() != r || v.first().map_or(0, Vec::len) != c { return Err(format!("'{k}' must be {r}×{c}")); } Ok(v) };
    match kind {
        // choose items to maximise value under one or more resource limits
        "selection" => {
            let items = names("items")?;
            let n = items.len();
            let value = vecn("value", n)?;
            m.maximize = true;
            for (i, it) in items.iter().enumerate() { m.var(it.clone(), value[i]); }
            for r in d.arr("resources")? {
                let use_ = r.floats("use")?;
                if use_.len() != n { return Err("each resource needs one usage per item".into()); }
                m.con(r.s_or("name", "resource"), use_.iter().enumerate().map(|(i, &u)| (i, u)).collect(), LE, r.f("limit")?);
            }
            if d.has("pick_exactly") { m.con("pick count", (0..n).map(|i| (i, 1.0)).collect(), EQ, d.f("pick_exactly")?); }
            if d.has("synergy") { for p in d.rows("synergy")? { if p.len() != 3 || p[0] as usize >= n || p[1] as usize >= n { return Err("synergy entries are [i, j, value]".into()); } m.pair(p[0] as usize, p[1] as usize, p[2]); } }
        }
        // mean–variance selection of a fixed number of assets
        "portfolio" => {
            let assets = names("assets")?;
            let n = assets.len();
            let ret = vecn("returns", n)?;
            let cov = matn("covariance", n, n)?;
            let risk = d.f_or("risk_aversion", 1.0)?;
            m.maximize = true;
            for (i, a) in assets.iter().enumerate() { m.var(a.clone(), ret[i] - risk * cov[i][i]); }
            for i in 0..n { for j in i + 1..n { m.pair(i, j, -2.0 * risk * cov[i][j]); } }
            m.con("number of assets", (0..n).map(|i| (i, 1.0)).collect(), EQ, d.f("budget")?);
        }
        // assign every task to exactly one resource with capacities
        "assignment" => {
            let tasks = names("tasks")?;
            let res = names("resources")?;
            let cost = matn("cost", tasks.len(), res.len())?;
            let cap = vecn("capacity", res.len())?;
            let load = if d.has("load") { vecn("load", tasks.len())? } else { vec![1.0; tasks.len()] };
            for (t, tn) in tasks.iter().enumerate() { for (r, rn) in res.iter().enumerate() { m.var(format!("{tn} → {rn}"), cost[t][r]); } }
            let k = res.len();
            for t in 0..tasks.len() { m.con(format!("{} assigned once", tasks[t]), (0..k).map(|r| (t * k + r, 1.0)).collect(), EQ, 1.0); }
            for r in 0..k { m.con(format!("{} capacity", res[r]), (0..tasks.len()).map(|t| (t * k + r, load[t])).collect(), LE, cap[r]); }
        }
        // staff shifts: cover demand, respect availability and limits, no double shift per day
        "rostering" => {
            let staff = names("staff")?;
            let shifts = names("shifts")?;
            let cover = vecn("required", shifts.len())?;
            let cost = matn("cost", staff.len(), shifts.len())?;
            let avail = if d.has("available") { matn("available", staff.len(), shifts.len())? } else { vec![vec![1.0; shifts.len()]; staff.len()] };
            let max = d.f_or("max_shifts", shifts.len() as f64)?;
            let per_day = d.u_max("shifts_per_day", 1, 24)?.max(1);
            let k = shifts.len();
            for (p, pn) in staff.iter().enumerate() { for (s, sn) in shifts.iter().enumerate() { m.var(format!("{pn} @ {sn}"), cost[p][s]); if avail[p][s] == 0.0 { m.con(format!("{pn} unavailable {sn}"), vec![(p * k + s, 1.0)], EQ, 0.0); } } }
            for s in 0..k { m.con(format!("cover {}", shifts[s]), (0..staff.len()).map(|p| (p * k + s, 1.0)).collect(), GE, cover[s]); }
            for p in 0..staff.len() {
                m.con(format!("{} workload", staff[p]), (0..k).map(|s| (p * k + s, 1.0)).collect(), LE, max);
                if per_day > 1 { for day in 0..k / per_day { m.con(format!("{} one shift on day {}", staff[p], day + 1), (0..per_day).map(|x| (p * k + day * per_day + x, 1.0)).collect(), LE, 1.0); } }
            }
        }
        // open facilities and serve every customer from an open one
        "facility" => {
            let sites = names("sites")?;
            let cust = names("customers")?;
            let open = vecn("open_cost", sites.len())?;
            let serve = matn("serve_cost", cust.len(), sites.len())?;
            let ns = sites.len();
            for (s, sn) in sites.iter().enumerate() { m.var(format!("open {sn}"), open[s]); }
            for (c, cn) in cust.iter().enumerate() { for (s, sn) in sites.iter().enumerate() { let v = m.var(format!("{cn} ← {sn}"), serve[c][s]); m.con(format!("{cn} needs {sn} open"), vec![(v, 1.0), (s, -1.0)], LE, 0.0); } }
            for c in 0..cust.len() { m.con(format!("{} served", cust[c]), (0..ns).map(|s| (ns + c * ns + s, 1.0)).collect(), EQ, 1.0); }
            if d.has("max_open") { m.con("facility count", (0..ns).map(|s| (s, 1.0)).collect(), LE, d.f("max_open")?); }
        }
        // place a limited number of devices to cover the most demand
        "coverage" => {
            let sites = names("sites")?;
            let areas = names("areas")?;
            let weight = vecn("weight", areas.len())?;
            let covers = matn("covers", areas.len(), sites.len())?;
            m.maximize = true;
            for s in &sites { m.var(format!("place {s}"), 0.0); }
            for (a, an) in areas.iter().enumerate() {
                let y = m.var(format!("covered {an}"), weight[a]);
                let mut row = vec![(y, 1.0)];
                row.extend((0..sites.len()).filter(|&s| covers[a][s] != 0.0).map(|s| (s, -1.0)));
                m.con(format!("{an} coverage link"), row, LE, 0.0);
            }
            m.con("device budget", (0..sites.len()).map(|s| (s, 1.0)).collect(), LE, d.f("max_sites")?);
        }
        // colour a conflict graph (frequencies, exam slots, registers)
        "coloring" => {
            let nodes = names("nodes")?;
            let k = d.u_max("colors", 3, 16)?.max(1);
            for n in &nodes { for c in 0..k { m.var(format!("{n}={c}"), c as f64 * 0.001); } }
            for i in 0..nodes.len() { m.con(format!("{} has one colour", nodes[i]), (0..k).map(|c| (i * k + c, 1.0)).collect(), EQ, 1.0); }
            for e in d.rows("conflicts")? { if e.len() != 2 || e[0] as usize >= nodes.len() || e[1] as usize >= nodes.len() { return Err("conflicts are node index pairs".into()); } for c in 0..k { m.con(format!("conflict {}-{} colour {c}", e[0], e[1]), vec![(e[0] as usize * k + c, 1.0), (e[1] as usize * k + c, 1.0)], LE, 1.0); } }
        }
        // timetable tasks into slots with precedence and slot capacity
        "scheduling" => {
            let tasks = names("tasks")?;
            let slots = d.u_max("slots", 4, 48)?.max(1);
            let cap = d.f_or("slot_capacity", 1.0)?;
            let load = if d.has("load") { vecn("load", tasks.len())? } else { vec![1.0; tasks.len()] };
            let weight = if d.has("priority") { vecn("priority", tasks.len())? } else { vec![1.0; tasks.len()] };
            let price = if d.has("slot_cost") { vecn("slot_cost", slots)? } else { (0..slots).map(|s| s as f64).collect() };
            for (t, tn) in tasks.iter().enumerate() { for s in 0..slots { m.var(format!("{tn} in slot {s}"), weight[t] * price[s]); } }
            for t in 0..tasks.len() { m.con(format!("{} scheduled once", tasks[t]), (0..slots).map(|s| (t * slots + s, 1.0)).collect(), EQ, 1.0); }
            for s in 0..slots { m.con(format!("slot {s} capacity"), (0..tasks.len()).map(|t| (t * slots + s, load[t])).collect(), LE, cap); }
            if d.has("precedence") {
                for e in d.rows("precedence")? {
                    if e.len() != 2 || e[0] as usize >= tasks.len() || e[1] as usize >= tasks.len() { return Err("precedence entries are [before, after] task indices".into()); }
                    let (a, b) = (e[0] as usize, e[1] as usize);
                    for sa in 0..slots { for sb in 0..=sa { m.con(format!("{} before {}", tasks[a], tasks[b]), vec![(a * slots + sa, 1.0), (b * slots + sb, 1.0)], LE, 1.0); } }
                }
            }
        }
        _ => return Err("template is selection, portfolio, assignment, rostering, facility, coverage, coloring or scheduling".into()),
    }
    if m.names.len() > 2000 { return Err("the model has more than 2000 decisions".into()); }
    Ok(m)
}

fn business_template(a: &J) -> R {
    let kind = a.s("template")?;
    let data = a.get("data").ok_or("'data' is required")?;
    let m = build_template(kind, data)?;
    let out = solve_model(&m, a)?;
    let mut fields = vec![("template".to_string(), J::from(kind)), ("decisions".into(), J::from(m.names.len())), ("constraints".into(), J::from(m.cons.len()))];
    if let J::Obj(o) = out { fields.extend(o); }
    Ok(J::Obj(fields))
}

/// Value of a decision against a current baseline, with stated assumptions.
fn business_kpi(a: &J) -> R {
    let (base, new) = (a.f("baseline_cost")?, a.f("optimised_cost")?);
    let (runs, price) = (a.f("runs_per_year")?, a.f_or("annual_solution_cost", 0.0)?);
    let adoption = a.f_or("adoption_rate", 1.0)?;
    if !(0.0..=1.0).contains(&adoption) || runs < 0.0 { return Err("adoption_rate is 0..1 and runs_per_year ≥ 0".into()); }
    let saving = (base - new) * runs * adoption;
    Ok(obj! {"saving_per_run" => base - new, "annual_saving" => saving, "net_annual_value" => saving - price, "roi" => if price > 0.0 { Some((saving - price) / price) } else { None }, "payback_months" => if saving > 0.0 { Some(12.0 * price / saving) } else { None }, "assumptions" => "inputs are yours; nothing here is a measured result"})
}

const KNAP: &str = r#"{"model":{"sense":"max","variables":["a","b","c","d"],"objective":{"linear":[10,7,6,4]},"constraints":[{"name":"budget","terms":[[0,5],[1,4],[2,3],[3,2]],"op":"<=","rhs":8}]}}"#;

pub const OPS: &[Op] = &[
    Op { name: "optimize_model", group: "Optimisation", summary: "Exact classical baseline first, QAOA only as comparison, feasibility check and verdict", example: KNAP, run: optimize_model,
        ids: "COM-001 COM-002 COM-006 COM-027 COM-031 COM-032 DATA-028 DATA-034 DATA-035 GL-011 GL-014 GL-021 G-03 G-04 G-05 REV-008 REV-020 V2-139 GL-015 GL-002 AR-176 AR-292", partial: "API-030 DATA-031" },
    Op { name: "qubo_convert", group: "Optimisation", summary: "QUBO and Ising mapping with slack bits and penalty calibration", ids: "COM-003 DATA-029 GL-012 GL-013 AR-177", partial: "AR-179", run: qubo_convert, example: KNAP },
    Op { name: "linear_program", group: "Optimisation", summary: "LP and mixed-integer solver (simplex with branch and bound)", ids: "COM-004", partial: "NEW-007", run: linear_program,
        example: r#"{"sense":"max","objective":[3,5],"integers":[0,1],"constraints":[{"a":[1,0],"op":"<=","rhs":4},{"a":[0,2],"op":"<=","rhs":12},{"a":[3,2],"op":"<=","rhs":18}]}"# },
    Op { name: "pareto_front", group: "Optimisation", summary: "Exact multi-objective frontier", ids: "GL-016 REV-018 ADD-015", partial: "CMP-077", run: pareto,
        example: r#"{"model":{"objective":{"linear":[0,0,0]},"constraints":[{"terms":[[0,1],[1,1],[2,1]],"op":"<=","rhs":2}]},"objectives":[[5,3,1],[1,3,5]]}"# },
    Op { name: "scenario_optimize", group: "Optimisation", summary: "Robust and stochastic choice with scenario comparison", ids: "GL-005 GL-017 GL-018 REV-009 REV-017", partial: "COM-017", run: scenarios,
        example: r#"{"model":{"sense":"max","objective":{"linear":[0,0]},"constraints":[{"terms":[[0,1],[1,1]],"op":"==","rhs":1}]},"scenarios":[{"name":"good","linear":[10,6],"probability":0.7},{"name":"bad","linear":[0,5],"probability":0.3}]}"# },
    Op { name: "rolling_horizon", group: "Optimisation", summary: "Lot sizing with rolling window, overrides and exact reference", ids: "GL-019 REV-016 GL-020", partial: "IND-061 REV-015", run: rolling_horizon,
        example: r#"{"demand":[20,50,10,50,50,10,20],"setup_cost":100,"holding_cost":1,"window":4}"# },
    Op { name: "vehicle_routing", group: "Optimisation", summary: "Capacitated routing: exact when small, savings heuristic beyond", ids: "IND-065", partial: "IND-051 IND-070 IND-088 IND-093 NEW-008", run: vehicle_routing,
        example: r#"{"locations":[[0,0],[2,1],[3,4],[-1,3],[-3,-2],[1,-3]],"demands":[0,2,3,2,4,1],"capacity":6}"# },
    Op { name: "job_shop", group: "Optimisation", summary: "Job-shop makespan by branch and bound", ids: "IND-059", partial: "IND-050 IND-095", run: job_shop,
        example: r#"{"jobs":[[[0,3],[1,2],[2,2]],[[0,2],[2,1],[1,4]],[[1,4],[2,3]]]}"# },
    Op { name: "business_template", group: "Industry", summary: "Selection, portfolio, assignment, rostering, facility, coverage, colouring and scheduling templates", run: business_template,
        ids: "IND-001 IND-021 COM-033 GL-004 GL-010 GL-091 V2-140 V2-141 REV-002", partial: "IND-005 IND-006 IND-022 IND-025 IND-035 IND-037 IND-040 IND-044 IND-046 IND-052 IND-054 IND-058 IND-062 IND-066 IND-068 IND-071 IND-072 IND-074 IND-075 IND-076 IND-078 IND-086 IND-089 IND-090 IND-091 IND-092 IND-097 IND-098 IND-100 IND-105 IND-106 IND-107 IND-110 IND-008 IND-011 IND-057 IND-064 IND-077 IND-081",
        example: r#"{"template":"assignment","data":{"tasks":["pick","pack","ship"],"resources":["r1","r2"],"cost":[[4,2],[3,5],[6,1]],"capacity":[2,2]},"qaoa":false}"# },
    Op { name: "business_kpi", group: "Industry", summary: "Value and payback from your own baseline numbers", ids: "COM-029", partial: "REV-025", run: business_kpi,
        example: r#"{"baseline_cost":12000,"optimised_cost":10800,"runs_per_year":250,"annual_solution_cost":60000,"adoption_rate":0.8}"# },
    Op { name: "large_neighbourhood_search", group: "Optimisation", summary: "Annealing with restarts from a warm start on larger models", ids: "GL-022", partial: "REV-015 REV-011", run: lns, example: KNAP },
];

/// Destroy-and-repair: free a random block of variables and solve it exactly.
fn lns(a: &J) -> R {
    let m = Model::from_json(a.get("model").ok_or("'model' is required")?)?;
    let n = m.names.len();
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let warm = if a.has("warm_start") { Some(a.uints("warm_start")?.into_iter().map(|x| x.min(1) as u8).collect::<Vec<_>>()) } else { None };
    if warm.as_ref().is_some_and(|w| w.len() != n) { return Err("warm_start needs one bit per variable".into()); }
    let mut cur = anneal(&m, 50, 1, warm.as_deref()).x;
    let penalised = |x: &[u8]| m.score(x) + 1e6 * m.hard_violation(x);
    let start = penalised(&cur);
    let free = a.u_max("neighbourhood", 10.min(n), 16.min(n))?.max(1);
    for _ in 0..a.u_max("iterations", 100, 2000)? {
        let mut pick: Vec<usize> = (0..n).collect();
        for i in 0..free.min(n) { let j = i + rng.below(n - i); pick.swap(i, j); }
        let mut best = (penalised(&cur), cur.clone());
        for mask in 0..1usize << free.min(n) {
            let mut x = cur.clone();
            for (b, &v) in pick[..free.min(n)].iter().enumerate() { x[v] = (mask >> b & 1) as u8; }
            let e = penalised(&x);
            if e < best.0 - 1e-12 { best = (e, x); }
        }
        cur = best.1;
    }
    Ok(obj! {"objective" => m.value(&cur), "feasible" => m.feasible(&cur), "assignment" => cur.iter().map(|&b| b as usize).collect::<Vec<_>>(), "improvement_over_start" => start - penalised(&cur), "proven_optimal" => false})
}

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    fn near(a: f64, b: f64) { assert!((a - b).abs() < 1e-6, "{a} vs {b}"); }
    #[test]
    fn optimize_model__knapsack_optimum_and_verdict() {
        let r = ex("optimize_model");
        let c = r.get("classical").unwrap();
        // best: a + c = 16 within weight 8
        near(c.f("objective").unwrap(), 16.0);
        assert!(c.b_or("proven_optimal", false));
        assert!(r.s("verdict").unwrap().len() > 10);
    }
    /// rows: COM-032
    #[test]
    fn optimize_model__reports_classical_baseline_verdict_without_advantage_claim() {
        let r = ex("optimize_model");
        let verdict = r.s("verdict").unwrap().to_lowercase();
        assert!(r.get("classical").unwrap().b_or("proven_optimal", false));
        assert!(!verdict.contains("quantum advantage") && !verdict.contains("exponential speedup"), "{verdict}");
    }
    #[test]
    fn optimize_model__explains_infeasibility() {
        let r = call("optimize_model", r#"{"model":{"objective":{"linear":[1,1]},"constraints":[{"name":"need two","terms":[[0,1],[1,1]],"op":">=","rhs":2},{"name":"at most one","terms":[[0,1],[1,1]],"op":"<=","rhs":1},{"name":"irrelevant","terms":[[0,1]],"op":"<=","rhs":1}]}}"#);
        let why: Vec<&str> = r.arr("conflicting_constraints").unwrap().iter().filter_map(J::as_str).collect();
        assert_eq!(why, vec!["need two", "at most one"]);
    }
    #[test]
    fn qubo_convert__minimum_matches_optimum() {
        let r = ex("qubo_convert");
        let cal = r.arr("penalty_calibration").unwrap();
        assert!(cal.last().unwrap().b_or("minimum_is_correct", false));
        assert!(r.f("slack_bits").unwrap() >= 3.0);
    }
    #[test]
    fn linear_program__integer_optimum() {
        let r = ex("linear_program");
        near(r.f("objective").unwrap(), 36.0);
        assert!(r.b_or("proven_optimal", false));
    }
    /// rows: NEW-007
    #[test]
    fn linear_program__reports_proven_optimality_and_handles_infeasible() {
        let r = ex("linear_program");
        assert!(r.b_or("proven_optimal", false));
        near(r.f("objective").unwrap(), 36.0);
        let inf = crate::call("linear_program", &J::parse(r#"{"sense":"max","objective":[1,1],"constraints":[{"a":[1,1],"op":"<=","rhs":1},{"a":[1,1],"op":">=","rhs":2}]}"#).unwrap()).unwrap_err();
        assert!(inf.contains("infeasible"), "{inf}");
    }
    #[test]
    fn pareto_front__three_trade_offs() { assert_eq!(ex("pareto_front").arr("points").unwrap().len(), 3); }
    #[test]
    fn scenario_optimize__robust_differs_from_expected() {
        let r = ex("scenario_optimize");
        assert_eq!(r.get("stochastic").unwrap().floats("assignment").unwrap(), vec![1.0, 0.0]);
        assert_eq!(r.get("robust").unwrap().floats("assignment").unwrap(), vec![0.0, 1.0]);
    }
    #[test]
    fn rolling_horizon__meets_demand_near_optimal() {
        let r = ex("rolling_horizon");
        assert!(r.arr("plan").unwrap().iter().all(|p| p.f("stock").unwrap() >= -1e-9));
        assert!(r.f("cost").unwrap() >= r.f("optimal_cost_without_overrides").unwrap() - 1e-9);
        assert!(r.f("gap").unwrap() < 0.25);
    }
    #[test]
    fn vehicle_routing__exact_serves_all_within_capacity() {
        let r = ex("vehicle_routing");
        assert!(r.b_or("all_served", false));
        assert!(r.arr("routes").unwrap().iter().all(|v| v.f("load").unwrap() <= 6.0));
        let square = call("vehicle_routing", r#"{"locations":[[0,0],[0,1],[1,1],[1,0]],"vehicles":1}"#);
        near(square.f("total_length").unwrap(), 4.0);
    }
    #[test]
    fn job_shop__optimal_and_conflict_free() {
        let r = ex("job_shop");
        assert!(r.b_or("proven_optimal", false));
        near(r.f("makespan").unwrap(), 11.0);
        let s = r.arr("schedule").unwrap();
        for a in s { for b in s { if a != b && a.f("machine").unwrap() == b.f("machine").unwrap() { assert!(a.f("end").unwrap() <= b.f("start").unwrap() || b.f("end").unwrap() <= a.f("start").unwrap()); } } }
    }
    #[test]
    fn business_template__assignment_optimum() { near(ex("business_template").get("classical").unwrap().f("objective").unwrap(), 6.0); }
    #[test]
    fn business_template__every_kind_solves() {
        for (kind, data) in [
            ("selection", r#"{"items":["a","b"],"value":[3,4],"resources":[{"limit":1,"use":[1,1]}]}"#),
            ("portfolio", r#"{"assets":["a","b","c"],"returns":[0.1,0.2,0.15],"covariance":[[0.05,0,0],[0,0.2,0],[0,0,0.05]],"budget":2}"#),
            ("rostering", r#"{"staff":["a","b","c"],"shifts":["d","n"],"required":[1,1],"cost":[[1,2],[2,1],[3,3]],"shifts_per_day":2}"#),
            ("facility", r#"{"sites":["s","t"],"customers":["c","d"],"open_cost":[3,4],"serve_cost":[[1,5],[5,1]]}"#),
            ("coverage", r#"{"sites":["s","t"],"areas":["x","y"],"weight":[2,3],"covers":[[1,0],[0,1]],"max_sites":1}"#),
            ("coloring", r#"{"nodes":["a","b","c"],"colors":3,"conflicts":[[0,1],[1,2],[0,2]]}"#),
            ("scheduling", r#"{"tasks":["a","b","c"],"slots":3,"precedence":[[0,1],[1,2]]}"#),
        ] {
            let r = call("business_template", &format!(r#"{{"template":"{kind}","data":{data},"qaoa":false}}"#));
            assert!(r.get("classical").unwrap().b_or("proven_optimal", false), "{kind}: {r}");
        }
    }
    #[test]
    fn business_kpi__payback() { near(ex("business_kpi").f("annual_saving").unwrap(), 240000.0); }
    #[test]
    fn large_neighbourhood_search__finds_knapsack_optimum() { near(ex("large_neighbourhood_search").f("objective").unwrap(), 16.0); }
    /// rows: REV-011 REV-015
    #[test]
    fn large_neighbourhood_search__cold_vs_warm_and_solver_tournament() {
        let model = r#"{"sense":"max","variables":["a","b","c","d","e","f"],"objective":{"linear":[10,7,6,4,9,3]},"constraints":[{"name":"budget","terms":[[0,5],[1,4],[2,3],[3,2],[4,6],[5,1]],"op":"<=","rhs":12}]}"#;
        let exact = call("optimize_model", &format!(r#"{{"model":{model},"qaoa":false}}"#));
        let opt_val = exact.get("classical").unwrap().f("objective").unwrap();
        let cold = call("large_neighbourhood_search", &format!(r#"{{"model":{model},"iterations":120,"seed":2}}"#));
        let warm = call("large_neighbourhood_search", &format!(r#"{{"model":{model},"iterations":120,"seed":2,"warm_start":[1,0,0,0,1,1]}}"#));
        assert!(cold.b_or("feasible", false) && warm.b_or("feasible", false));
        assert!(warm.f("objective").unwrap() >= cold.f("objective").unwrap() - 1e-9);
        assert!(warm.f("objective").unwrap() <= opt_val + 1e-9);
        assert!(exact.get("classical").unwrap().f("ms").unwrap() >= 0.0);
    }
}
