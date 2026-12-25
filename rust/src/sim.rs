//! State-vector, density-matrix and trajectory simulation.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::R;
use crate::num::{c, C, Mat, Rng, ONE, ZERO};
use std::collections::BTreeMap;

pub const MAX_SV: usize = 26;
pub const MAX_DM: usize = 12;

struct Ptr(*mut C);
unsafe impl Send for Ptr {}
unsafe impl Sync for Ptr {}

pub fn threads() -> usize { std::thread::available_parallelism().map_or(1, |n| n.get()).min(16) }

/// Apply a k-target matrix with control qubits to `state` (length 2^n). Parallel for large states.
pub fn apply(state: &mut [C], controls: &[usize], targets: &[usize], m: &Mat) {
    let k = targets.len();
    let dim = 1usize << k;
    let mut skip: Vec<usize> = targets.iter().chain(controls).copied().collect();
    skip.sort_unstable();
    let count = state.len() >> skip.len();
    let cmask: usize = controls.iter().map(|&q| 1usize << q).sum();
    let offs: Vec<usize> = (0..dim).map(|i| (0..k).filter(|b| i >> b & 1 == 1).map(|b| 1usize << targets[b]).sum()).collect();
    let diagonal = (0..dim).all(|i| (0..dim).all(|j| i == j || m.at(i, j) == ZERO));
    let ptr = Ptr(state.as_mut_ptr());
    let run = |from: usize, to: usize| {
        let p = &ptr;
        let mut buf = vec![ZERO; dim];
        for base_index in from..to {
            let mut base = base_index;
            for &q in &skip { base = ((base >> q) << (q + 1)) | (base & ((1 << q) - 1)); }
            base |= cmask;
            // SAFETY: distinct base_index values address disjoint amplitude groups, all inside `state`.
            unsafe {
                if diagonal {
                    for i in 0..dim { let a = p.0.add(base | offs[i]); *a = m.at(i, i) * *a; }
                } else if dim == 2 {
                    let (a, b) = (p.0.add(base), p.0.add(base | offs[1]));
                    let (x, y) = (*a, *b);
                    *a = m.d[0] * x + m.d[1] * y;
                    *b = m.d[2] * x + m.d[3] * y;
                } else {
                    for i in 0..dim { buf[i] = *p.0.add(base | offs[i]); }
                    for i in 0..dim {
                        let mut s = ZERO;
                        for j in 0..dim { s += m.d[i * dim + j] * buf[j]; }
                        *p.0.add(base | offs[i]) = s;
                    }
                }
            }
        }
    };
    let t = threads();
    if state.len() < (1 << 17) || t == 1 {
        run(0, count);
    } else {
        let chunk = count.div_ceil(t);
        std::thread::scope(|s| {
            for w in 0..t {
                let run = &run;
                s.spawn(move || run((w * chunk).min(count), ((w + 1) * chunk).min(count)));
            }
        });
    }
}

pub fn apply_gate(state: &mut [C], g: &Gate) -> R<()> {
    let (ctl, tg, m) = resolve(g)?;
    apply(state, &ctl, &tg, &m);
    Ok(())
}

pub fn zero_state(n: usize) -> R<Vec<C>> {
    if n > MAX_SV { return Err(format!("dense state-vector simulation is limited to {MAX_SV} qubits; {n} requested. Use the stabilizer, MPS or decision-diagram method if the circuit has that structure.")); }
    let mut s = Vec::new();
    s.try_reserve_exact(1 << n).map_err(|_| "not enough memory for the state vector".to_string())?;
    s.resize(1 << n, ZERO);
    s[0] = ONE;
    Ok(s)
}

pub fn prob_one(state: &[C], q: usize) -> f64 { state.iter().enumerate().filter(|(i, _)| i >> q & 1 == 1).map(|(_, a)| a.norm2()).sum() }

/// Projective Z measurement with collapse.
pub fn measure(state: &mut [C], q: usize, rng: &mut Rng) -> u8 {
    let p1 = prob_one(state, q);
    let out = u8::from(rng.f64() < p1);
    project(state, q, out);
    out
}
pub fn project(state: &mut [C], q: usize, out: u8) {
    let p1 = prob_one(state, q);
    let p = if out == 1 { p1 } else { 1.0 - p1 };
    let s = if p > 0.0 { 1.0 / p.sqrt() } else { 0.0 };
    for (i, a) in state.iter_mut().enumerate() { *a = if (i >> q & 1) as u8 == out { a.scale(s) } else { ZERO }; }
}

fn cond_holds(g: &Gate, bits: &[u8]) -> bool {
    g.cond.as_ref().is_none_or(|(bs, v)| bs.iter().enumerate().fold(0u64, |acc, (i, &b)| acc | (bits[b] as u64) << i) == *v)
}

/// One execution including measurement, reset and classical control. Returns (state, classical bits).
pub fn run_once(circ: &Circuit, rng: &mut Rng, noise: &Noise) -> R<(Vec<C>, Vec<u8>)> {
    let mut s = zero_state(circ.n)?;
    let mut bits = vec![0u8; circ.ncl];
    for g in &circ.ops {
        if !cond_holds(g, &bits) { continue; }
        match g.name.as_str() {
            "barrier" => {}
            "delay" => noise.idle(&mut s, g.qubits[0], g.params[0], rng),
            "measure" => {
                let mut v = measure(&mut s, g.qubits[0], rng);
                if rng.chance(if v == 0 { noise.readout01 } else { noise.readout10 }) { v ^= 1; }
                bits[g.clbits[0]] = v;
            }
            "reset" => {
                if measure(&mut s, g.qubits[0], rng) == 1 {
                    apply_gate(&mut s, &Gate::new("x", &g.qubits))?;
                }
            }
            _ => {
                apply_gate(&mut s, g)?;
                noise.after_gate(&mut s, &g.qubits, rng)?;
            }
        }
    }
    if circ.phase != 0.0 { let ph = C::expi(circ.phase); s.iter_mut().for_each(|a| *a = *a * ph); }
    Ok((s, bits))
}

pub fn statevector(circ: &Circuit) -> R<Vec<C>> {
    let mut s = zero_state(circ.n)?;
    for g in &circ.ops {
        if g.cond.is_some() || matches!(g.name.as_str(), "measure" | "reset") {
            return Err("this circuit measures mid-way or branches, so it has no single state vector; sample it instead".into());
        }
        if g.is_unitary() { apply_gate(&mut s, g)?; }
    }
    if circ.phase != 0.0 { let ph = C::expi(circ.phase); s.iter_mut().for_each(|a| *a = *a * ph); }
    Ok(s)
}

/// Draw `shots` indices from a probability vector.
pub fn draw(probs: &[f64], shots: usize, rng: &mut Rng) -> BTreeMap<usize, usize> {
    let mut cum = Vec::with_capacity(probs.len());
    let mut total = 0.0;
    for p in probs { total += p.max(0.0); cum.push(total); }
    let mut out = BTreeMap::new();
    for _ in 0..shots {
        let x = rng.f64() * total;
        let i = cum.partition_point(|&v| v <= x).min(probs.len() - 1);
        *out.entry(i).or_insert(0) += 1;
    }
    out
}

pub fn bits_str(i: usize, n: usize) -> String { (0..n).rev().map(|q| if i >> q & 1 == 1 { '1' } else { '0' }).collect() }

/// Counts keyed by the classical register (or all qubits when nothing is measured).
pub fn sample(circ: &Circuit, shots: usize, seed: u64, noise: &Noise) -> R<BTreeMap<String, usize>> {
    let mut rng = Rng::new(seed);
    let mut out = BTreeMap::new();
    let first_measure = circ.ops.iter().position(|g| g.name == "measure");
    let terminal_only = !noise.any() && circ.ops.iter().enumerate().all(|(i, g)| g.cond.is_none() && g.name != "reset" && (first_measure.is_none_or(|f| i < f) || matches!(g.name.as_str(), "measure" | "barrier")));
    if terminal_only {
        let mut body = circ.clone();
        let measures: Vec<(usize, usize)> = circ.ops.iter().filter(|g| g.name == "measure").map(|g| (g.qubits[0], g.clbits[0])).collect();
        body.ops.retain(|g| g.name != "measure");
        let probs: Vec<f64> = statevector(&body)?.iter().map(|a| a.norm2()).collect();
        for (i, k) in draw(&probs, shots, &mut rng) {
            let key = if measures.is_empty() { bits_str(i, circ.n) } else {
                let mut v = vec![b'0'; circ.ncl];
                for &(q, b) in &measures { v[circ.ncl - 1 - b] = if i >> q & 1 == 1 { b'1' } else { b'0' }; }
                String::from_utf8(v).unwrap_or_default()
            };
            *out.entry(key).or_insert(0) += k;
        }
    } else {
        let cost = (shots as u128) << circ.n;
        if cost > 1u128 << 34 { return Err("shots × state size is too large for per-shot simulation; reduce shots or qubits".into()); }
        for _ in 0..shots {
            let (s, bits) = run_once(circ, &mut rng, noise)?;
            let key: String = if first_measure.is_some() { bits.iter().rev().map(|&b| char::from(b'0' + b)).collect() } else {
                let probs: Vec<f64> = s.iter().map(|a| a.norm2()).collect();
                let i = *draw(&probs, 1, &mut rng).keys().next().unwrap_or(&0);
                bits_str(i, circ.n)
            };
            *out.entry(key).or_insert(0) += 1;
        }
    }
    Ok(out)
}

// ── Pauli observables ───────────────────────────────────────────────────────
/// Pauli word as masks; the leftmost letter acts on the highest qubit.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pauli { pub x: u64, pub z: u64, pub coef: f64 }

impl Pauli {
    pub fn parse(s: &str, coef: f64, n: usize) -> R<Pauli> {
        if s.chars().count() != n || n > 63 { return Err(format!("Pauli word '{s}' must have length {n}")); }
        let (mut x, mut z) = (0u64, 0u64);
        for (i, ch) in s.chars().enumerate() {
            let bit = 1u64 << (n - 1 - i);
            match ch.to_ascii_uppercase() { 'I' => {} 'X' => x |= bit, 'Z' => z |= bit, 'Y' => { x |= bit; z |= bit; } _ => return Err(format!("'{ch}' is not a Pauli letter")) }
        }
        Ok(Pauli { x, z, coef })
    }
    pub fn word(&self, n: usize) -> String {
        (0..n).rev().map(|q| match (self.x >> q & 1, self.z >> q & 1) { (0, 0) => 'I', (1, 0) => 'X', (0, 1) => 'Z', _ => 'Y' }).collect()
    }
    /// P|i⟩ = phase · |i ^ x⟩
    #[inline]
    pub fn act(&self, i: usize) -> (usize, C) {
        let ny = (self.x & self.z).count_ones() % 4;
        let base = [ONE, c(0.0, 1.0), c(-1.0, 0.0), c(0.0, -1.0)][ny as usize];
        let sign = if (i as u64 & self.z).count_ones() % 2 == 1 { -1.0 } else { 1.0 };
        (i ^ self.x as usize, base.scale(sign))
    }
    pub fn expect(&self, state: &[C]) -> f64 {
        state.iter().enumerate().fold(ZERO, |acc, (i, &a)| { let (j, ph) = self.act(i); acc + state[j].conj() * ph * a }).re * self.coef
    }
    pub fn commutes_qubitwise(&self, o: &Pauli) -> bool {
        let both = (self.x | self.z) & (o.x | o.z);
        (self.x ^ o.x) & both == 0 && (self.z ^ o.z) & both == 0
    }
    pub fn commutes(&self, o: &Pauli) -> bool { ((self.x & o.z).count_ones() + (self.z & o.x).count_ones()) % 2 == 0 }
}

/// [["ZZ", 0.5], ["XI", -1]] or {"ZZ": 0.5}
pub fn observable(j: &crate::json::J, n: usize) -> R<Vec<Pauli>> {
    use crate::json::J;
    let real_coef = |v: &J| -> R<f64> {
        if let Some(x) = v.as_f64() {
            if !x.is_finite() { return Err("observable coefficient must be finite".into()); }
            return Ok(x);
        }
        if let Some(im) = v.get("im").and_then(J::as_f64) {
            if im.abs() > 1e-12 {
                return Err("observable is not Hermitian: Pauli coefficients must be real".into());
            }
            return v.get("re").and_then(J::as_f64).ok_or_else(|| "coefficient must be a number".into());
        }
        Err("observable coefficient must be a real number (Hermitian Pauli expansion)".into())
    };
    match j {
        J::Arr(a) => a.iter().map(|t| {
            let t = t.as_arr().filter(|t| t.len() == 2).ok_or("each term is [word, coefficient]")?;
            Pauli::parse(t[0].as_str().ok_or("term word must be text")?, real_coef(&t[1])?, n)
        }).collect(),
        J::Obj(m) => m.iter().map(|(k, v)| Pauli::parse(k, real_coef(v)?, n)).collect(),
        _ => Err("observable must be a list of [word, coefficient]".into()),
    }
}

pub fn energy(state: &[C], h: &[Pauli]) -> f64 { h.iter().map(|p| p.expect(state)).sum() }
pub fn h_apply(h: &[Pauli], v: &[C]) -> Vec<C> {
    let mut out = vec![ZERO; v.len()];
    for p in h { for (i, &a) in v.iter().enumerate() { let (j, ph) = p.act(i); out[j] += (ph * a).scale(p.coef); } }
    out
}
pub fn h_matrix(h: &[Pauli], n: usize) -> Mat {
    let d = 1usize << n;
    let mut m = Mat::zeros(d, d);
    for p in h { for i in 0..d { let (j, ph) = p.act(i); m.d[j * d + i] += ph.scale(p.coef); } }
    m
}

// ── noise ───────────────────────────────────────────────────────────────────
pub fn kraus(kind: &str, p: f64) -> R<Vec<Mat>> {
    if !(0.0..=1.0).contains(&p) { return Err(format!("noise strength {p} is outside [0, 1]")); }
    let z = ZERO;
    let r = |x: f64| c(x, 0.0);
    let pauli = |g: &str| resolve(&Gate::new(g, &[0])).map(|x| x.2);
    let flip = |g: &str| -> R<Vec<Mat>> { Ok(vec![Mat::id(2).scale(r((1.0 - p).sqrt())), pauli(g)?.scale(r(p.sqrt()))]) };
    Ok(match kind {
        "bit_flip" => flip("x")?,
        "phase_flip" => flip("z")?,
        "bit_phase_flip" => flip("y")?,
        "depolarizing" => {
            let mut v = vec![Mat::id(2).scale(r((1.0 - 0.75 * p).sqrt()))];
            for g in ["x", "y", "z"] { v.push(pauli(g)?.scale(r((p / 4.0).sqrt()))); }
            v
        }
        "amplitude_damping" => vec![Mat::new(2, 2, vec![ONE, z, z, r((1.0 - p).sqrt())]), Mat::new(2, 2, vec![z, r(p.sqrt()), z, z])],
        "phase_damping" => vec![Mat::new(2, 2, vec![ONE, z, z, r((1.0 - p).sqrt())]), Mat::new(2, 2, vec![z, z, z, r(p.sqrt())])],
        _ => return Err(format!("unknown noise channel '{kind}'")),
    })
}

/// Thermal relaxation over `time` with T1, T2 (T2 ≤ 2·T1), as amplitude then pure phase damping.
pub fn thermal(t1: f64, t2: f64, time: f64) -> R<(f64, f64)> {
    if t1 <= 0.0 || t2 <= 0.0 || t2 > 2.0 * t1 || time < 0.0 { return Err("need T1 > 0, 0 < T2 ≤ 2·T1 and time ≥ 0".into()); }
    let gamma = 1.0 - (-time / t1).exp();
    let phi_rate = 1.0 / t2 - 0.5 / t1;
    let lambda = 1.0 - (-2.0 * time * phi_rate).exp();
    Ok((gamma, lambda.clamp(0.0, 1.0)))
}

#[derive(Debug, Clone, Default)]
pub struct Noise {
    pub channels: Vec<(String, f64)>,
    pub over_rotation: f64,
    pub readout01: f64,
    pub readout10: f64,
    pub t1: f64,
    pub t2: f64,
}

impl Noise {
    pub fn from_json(j: Option<&crate::json::J>) -> R<Noise> {
        let mut n = Noise::default();
        let Some(j) = j else { return Ok(n) };
        for k in ["bit_flip", "phase_flip", "bit_phase_flip", "depolarizing", "amplitude_damping", "phase_damping"] {
            let p = j.f_or(k, 0.0)?;
            if p > 0.0 { kraus(k, p)?; n.channels.push((k.to_string(), p)); }
        }
        n.over_rotation = j.f_or("over_rotation", 0.0)?;
        n.readout01 = j.f_or("readout01", j.f_or("readout", 0.0)?)?;
        n.readout10 = j.f_or("readout10", j.f_or("readout", 0.0)?)?;
        n.t1 = j.f_or("t1", 0.0)?;
        n.t2 = j.f_or("t2", 0.0)?;
        if n.t1 > 0.0 { thermal(n.t1, n.t2, 0.0)?; }
        Ok(n)
    }
    pub fn any(&self) -> bool { !self.channels.is_empty() || self.over_rotation != 0.0 || self.readout01 > 0.0 || self.readout10 > 0.0 || self.t1 > 0.0 }
    fn trajectory_step(state: &mut Vec<C>, q: usize, ks: &[Mat], rng: &mut Rng) {
        let x = rng.f64();
        let mut acc = 0.0;
        for (i, k) in ks.iter().enumerate() {
            let mut t = state.clone();
            apply(&mut t, &[], &[q], k);
            let p: f64 = t.iter().map(|a| a.norm2()).sum();
            acc += p;
            if (x < acc || i + 1 == ks.len()) && p > 0.0 {
                let s = 1.0 / p.sqrt();
                t.iter_mut().for_each(|a| *a = a.scale(s));
                *state = t;
                return;
            }
        }
    }
    fn after_gate(&self, state: &mut Vec<C>, qubits: &[usize], rng: &mut Rng) -> R<()> {
        for &q in qubits {
            if self.over_rotation != 0.0 { apply_gate(state, &Gate::p("rx", &[q], &[self.over_rotation]))?; }
            for (k, p) in &self.channels { Self::trajectory_step(state, q, &kraus(k, *p)?, rng); }
        }
        Ok(())
    }
    fn idle(&self, state: &mut Vec<C>, q: usize, time: f64, rng: &mut Rng) {
        if self.t1 <= 0.0 { return; }
        if let Ok((g, l)) = thermal(self.t1, self.t2, time) {
            for (k, p) in [("amplitude_damping", g), ("phase_damping", l)] { if let Ok(ks) = kraus(k, p) { Self::trajectory_step(state, q, &ks, rng); } }
        }
    }
}

/// Density matrix stored as a 2n-qubit vector: index = row | col << n.
pub struct Density { pub n: usize, pub v: Vec<C> }

impl Density {
    pub fn new(n: usize) -> R<Density> {
        if n > MAX_DM { return Err(format!("density-matrix simulation is limited to {MAX_DM} qubits")); }
        let mut v = vec![ZERO; 1 << (2 * n)];
        v[0] = ONE;
        Ok(Density { n, v })
    }
    pub fn unitary(&mut self, ctl: &[usize], tg: &[usize], m: &Mat) {
        apply(&mut self.v, ctl, tg, m);
        let n = self.n;
        apply(&mut self.v, &ctl.iter().map(|q| q + n).collect::<Vec<_>>(), &tg.iter().map(|q| q + n).collect::<Vec<_>>(), &m.conj());
    }
    pub fn channel(&mut self, q: usize, ks: &[Mat]) {
        let mut s = Mat::zeros(4, 4);
        for k in ks { s = s.add(&k.conj().kron(k)); }
        apply(&mut self.v, &[], &[q, q + self.n], &s);
    }
    pub fn matrix(&self) -> Mat {
        let d = 1usize << self.n;
        let mut m = Mat::zeros(d, d);
        for r in 0..d { for col in 0..d { m.set(r, col, self.v[r | col << self.n]); } }
        m
    }
    pub fn probs(&self) -> Vec<f64> { (0..1usize << self.n).map(|i| self.v[i | i << self.n].re).collect() }

    /// Run a circuit with per-gate noise. Measurements are deferred (must be terminal).
    pub fn run(circ: &Circuit, noise: &Noise) -> R<Density> {
        let mut d = Density::new(circ.n)?;
        let mut measured = vec![false; circ.n];
        for g in &circ.ops {
            if g.cond.is_some() || g.name == "reset" && measured[g.qubits[0]] { return Err("classical control is not supported by the density-matrix method; use sampling".into()); }
            match g.name.as_str() {
                "barrier" => {}
                "measure" => measured[g.qubits[0]] = true,
                "reset" => {
                    let k = vec![Mat::real(2, 2, &[1., 0., 0., 0.]), Mat::real(2, 2, &[0., 1., 0., 0.])];
                    d.channel(g.qubits[0], &k);
                }
                "delay" => {
                    if noise.t1 > 0.0 {
                        let (ga, la) = thermal(noise.t1, noise.t2, g.params[0])?;
                        d.channel(g.qubits[0], &kraus("amplitude_damping", ga)?);
                        d.channel(g.qubits[0], &kraus("phase_damping", la)?);
                    }
                }
                _ => {
                    if g.qubits.iter().any(|&q| measured[q]) { return Err("gates after measurement need the sampling method".into()); }
                    let (ctl, tg, m) = resolve(g)?;
                    d.unitary(&ctl, &tg, &m);
                    for &q in &g.qubits {
                        if noise.over_rotation != 0.0 { let r = resolve(&Gate::p("rx", &[q], &[noise.over_rotation]))?; d.unitary(&[], &[q], &r.2); }
                        for (k, p) in &noise.channels { d.channel(q, &kraus(k, *p)?); }
                    }
                }
            }
        }
        Ok(d)
    }
}

/// Apply a readout confusion on each qubit of a probability vector.
pub fn confuse(probs: &mut [f64], n: usize, p01: f64, p10: f64) {
    for q in 0..n {
        for i in 0..probs.len() {
            if i >> q & 1 == 0 {
                let j = i | 1 << q;
                let (a, b) = (probs[i], probs[j]);
                probs[i] = (1.0 - p01) * a + p10 * b;
                probs[j] = p01 * a + (1.0 - p10) * b;
            }
        }
    }
}
/// Invert the confusion (readout error mitigation); negative quasi-probabilities are clipped and renormalised.
pub fn unconfuse(probs: &mut [f64], n: usize, p01: f64, p10: f64) -> R<()> {
    let det = 1.0 - p01 - p10;
    if det.abs() < 1e-9 { return Err("readout errors of 50% cannot be inverted".into()); }
    for q in 0..n {
        for i in 0..probs.len() {
            if i >> q & 1 == 0 {
                let j = i | 1 << q;
                let (a, b) = (probs[i], probs[j]);
                probs[i] = ((1.0 - p10) * a - p10 * b) / det;
                probs[j] = ((1.0 - p01) * b - p01 * a) / det;
            }
        }
    }
    let mut t = 0.0;
    for p in probs.iter_mut() { *p = p.max(0.0); t += *p; }
    probs.iter_mut().for_each(|p| *p /= t);
    Ok(())
}
