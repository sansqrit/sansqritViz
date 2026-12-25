//! Quantum information: reductions, entropies, entanglement, channels, tomography, shadows.
use crate::circuit::{m2, resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, eigh, herm_fn, svd, C, Mat, Rng, I, ONE, ZERO};
use crate::{obj, sim, Op};

/// Density matrix from {"circuit":…}, {"state":[re,im,…]} or {"rho":{"re":[[…]],"im":[[…]]}}.
pub fn rho_of(a: &J) -> R<Mat> {
    if a.has("circuit") {
        let circ = Circuit::from_json(a.get("circuit").ok_or("'circuit'")?, a.get("bind"))?;
        if circ.n > 8 { return Err("state analysis is limited to 8 qubits".into()); }
        return Ok(sim::Density::run(&circ, &sim::Noise::from_json(a.get("noise"))?)?.matrix());
    }
    if a.has("state") {
        let mut v = vector(a.get("state").ok_or("'state'")?)?;
        if !v.len().is_power_of_two() || v.len() > 256 { return Err("state length must be a power of two up to 256".into()); }
        crate::num::normalize(&mut v);
        return Ok(crate::num::outer(&v, &v));
    }
    let m = matrix(a.get("rho").ok_or("give 'circuit', 'state' or 'rho'")?)?;
    check_state(&m)?;
    Ok(m)
}
pub fn vector(j: &J) -> R<Vec<C>> {
    let v = crate::json::nums(j, "state")?;
    Ok(v.chunks(2).map(|p| c(p[0], p.get(1).copied().unwrap_or(0.0))).collect())
}
pub fn matrix(j: &J) -> R<Mat> {
    let re = j.rows("re")?;
    let n = re.len();
    let m = re.first().map_or(0, Vec::len);
    if n == 0 || n > 256 || m > 256 { return Err("matrices are limited to 256×256 here".into()); }
    let im = if j.has("im") { j.rows("im")? } else { vec![vec![0.0; m]; n] };
    if im.len() != n || im[0].len() != m { return Err("'re' and 'im' must have the same shape".into()); }
    Ok(Mat::new(n, m, (0..n * m).map(|k| c(re[k / m][k % m], im[k / m][k % m])).collect()))
}
pub fn matrix_json(m: &Mat) -> J {
    obj! {"re" => (0..m.r).map(|i| (0..m.c).map(|j| m.at(i, j).re).collect::<Vec<_>>()).collect::<Vec<_>>(), "im" => (0..m.r).map(|i| (0..m.c).map(|j| m.at(i, j).im).collect::<Vec<_>>()).collect::<Vec<_>>()}
}
fn check_state(m: &Mat) -> R<()> {
    if m.r != m.c || !m.r.is_power_of_two() { return Err("ρ must be square with a power-of-two size".into()); }
    if !m.is_hermitian(1e-8) || (m.trace().re - 1.0).abs() > 1e-8 { return Err("ρ must be Hermitian with trace 1".into()); }
    if eigh(m).0[0] < -1e-8 { return Err("ρ is not positive semidefinite".into()); }
    Ok(())
}
fn nq(m: &Mat) -> usize { m.r.trailing_zeros() as usize }

/// Keep the listed qubits (little-endian, in the given order), trace out the rest.
pub fn partial_trace(rho: &Mat, keep: &[usize]) -> Mat {
    let n = nq(rho);
    let rest: Vec<usize> = (0..n).filter(|q| !keep.contains(q)).collect();
    let place = |bits: usize, qs: &[usize]| qs.iter().enumerate().map(|(k, &q)| (bits >> k & 1) << q).sum::<usize>();
    let d = 1usize << keep.len();
    let mut out = Mat::zeros(d, d);
    for i in 0..d { for j in 0..d { let mut s = ZERO; for e in 0..1usize << rest.len() { s += rho.at(place(i, keep) | place(e, &rest), place(j, keep) | place(e, &rest)); } out.set(i, j, s); } }
    out
}
pub fn entropy(rho: &Mat) -> f64 { eigh(rho).0.iter().filter(|&&l| l > 1e-12).map(|&l| -l * l.log2()).sum() }
pub fn renyi(rho: &Mat, alpha: f64) -> f64 {
    let vals = eigh(rho).0;
    if (alpha - 1.0).abs() < 1e-9 { return entropy(rho); }
    vals.iter().filter(|&&l| l > 1e-12).map(|l| l.powf(alpha)).sum::<f64>().log2() / (1.0 - alpha)
}
pub fn partial_transpose(rho: &Mat, qubits: &[usize]) -> Mat {
    let mask: usize = qubits.iter().map(|q| 1usize << q).sum();
    let mut out = Mat::zeros(rho.r, rho.c);
    for i in 0..rho.r { for j in 0..rho.c { out.set((i & !mask) | (j & mask), (j & !mask) | (i & mask), rho.at(i, j)); } }
    out
}
pub fn fidelity(a: &Mat, b: &Mat) -> f64 {
    let s = herm_fn(a, |l| c(l.max(0.0).sqrt(), 0.0));
    let inner = s.mul(b).mul(&s);
    let t: f64 = eigh(&inner.add(&inner.dag()).scale(c(0.5, 0.0))).0.iter().map(|l| l.max(0.0).sqrt()).sum();
    (t * t).min(1.0)
}
pub fn trace_distance(a: &Mat, b: &Mat) -> f64 { 0.5 * eigh(&a.sub(b)).0.iter().map(|l| l.abs()).sum::<f64>() }
/// S(ρ‖σ) in bits; infinite when supp ρ ⊄ supp σ.
pub fn relative_entropy(rho: &Mat, sigma: &Mat) -> f64 {
    let (vs, v) = eigh(sigma);
    let mut cross = 0.0;
    for (k, &l) in vs.iter().enumerate() {
        let col: Vec<C> = (0..v.r).map(|i| v.at(i, k)).collect();
        let w = crate::num::dot(&col, &rho.apply(&col)).re;
        if w > 1e-10 { if l <= 1e-12 { return f64::INFINITY; } cross += w * l.log2(); }
    }
    -entropy(rho) - cross
}
fn pauli_of(k: usize) -> Mat {
    match k { 0 => Mat::id(2), 1 => m2(ZERO, ONE, ONE, ZERO), 2 => m2(ZERO, -I, I, ZERO), _ => m2(ONE, ZERO, ZERO, -ONE) }
}
/// n-qubit Pauli by base-4 index, highest qubit first in the word.
pub fn pauli_string(idx: usize, n: usize) -> (String, Mat) {
    let mut m = Mat::id(1);
    let mut w = String::new();
    for q in (0..n).rev() { let k = idx >> (2 * q) & 3; m = m.kron(&pauli_of(k)); w.push(['I', 'X', 'Y', 'Z'][k]); }
    (w, m)
}

fn state_analysis(a: &J) -> R {
    let rho = rho_of(a)?;
    let n = nq(&rho);
    let s = entropy(&rho);
    let mut out = vec![("qubits".to_string(), J::from(n)), ("entropy_bits".into(), J::from(s)), ("purity".into(), J::from(rho.mul(&rho).trace().re)),
        ("renyi2".into(), J::from(renyi(&rho, 2.0))), ("eigenvalues".into(), J::from(eigh(&rho).0))];
    let bloch: Vec<J> = (0..n).map(|q| { let r = partial_trace(&rho, &[q]); let v: Vec<f64> = (1..4).map(|k| r.mul(&pauli_of(k)).trace().re).collect(); obj!{"qubit" => q, "x" => v[0], "y" => v[1], "z" => v[2], "entropy" => entropy(&r)} }).collect();
    out.push(("single_qubit".into(), J::Arr(bloch)));
    let part = if a.has("partition") { a.uints("partition")? } else if n > 1 { vec![0] } else { vec![] };
    if !part.is_empty() {
        if part.iter().any(|&q| q >= n) || part.len() >= n { return Err("'partition' must be a proper subset of the qubits".into()); }
        let other: Vec<usize> = (0..n).filter(|q| !part.contains(q)).collect();
        let (ra, rb) = (partial_trace(&rho, &part), partial_trace(&rho, &other));
        let (sa, sb) = (entropy(&ra), entropy(&rb));
        let neg: f64 = eigh(&partial_transpose(&rho, &part)).0.iter().filter(|&&l| l < 0.0).map(|l| -l).sum();
        out.push(("partition".into(), obj! {"qubits" => part.clone(), "reduced" => matrix_json(&ra), "entropy_a" => sa, "entropy_b" => sb, "mutual_information" => sa + sb - s,
            "conditional_entropy_a_given_b" => s - sb, "negativity" => neg, "log_negativity" => (2.0 * neg + 1.0).log2()}));
    }
    if n == 2 {
        // Wootters concurrence, CHSH (Horodecki) and the Bell-state witness.
        let yy = pauli_of(2).kron(&pauli_of(2));
        let sq = herm_fn(&rho, |l| c(l.max(0.0).sqrt(), 0.0));
        let tilde = yy.mul(&rho.conj()).mul(&yy);
        let inner = sq.mul(&tilde).mul(&sq);
        let mut l: Vec<f64> = eigh(&inner.add(&inner.dag()).scale(c(0.5, 0.0))).0.iter().map(|x| x.max(0.0).sqrt()).collect();
        l.reverse();
        let conc = (l[0] - l[1] - l[2] - l[3]).max(0.0);
        let mut t = Mat::zeros(3, 3);
        for i in 0..3 { for j in 0..3 { t.set(i, j, c(rho.mul(&pauli_of(i + 1).kron(&pauli_of(j + 1))).trace().re, 0.0)); } }
        let u = eigh(&t.dag().mul(&t)).0;
        let chsh = 2.0 * (u[2].max(0.0) + u[1].max(0.0)).sqrt();
        let bell = [c(std::f64::consts::FRAC_1_SQRT_2, 0.0), ZERO, ZERO, c(std::f64::consts::FRAC_1_SQRT_2, 0.0)];
        let witness = 0.5 - crate::num::dot(&bell, &rho.apply(&bell)).re;
        out.push(("two_qubit".into(), obj! {"concurrence" => conc, "chsh_max" => chsh, "violates_bell" => chsh > 2.0 + 1e-9, "witness_value" => witness, "witness_detects_entanglement" => witness < -1e-9, "discord" => discord(&rho)}));
    }
    Ok(J::Obj(out))
}

/// Quantum discord with measurement on qubit 0, minimised over the Bloch sphere (grid then refinement).
pub fn discord(rho: &Mat) -> f64 {
    let (ra, rb) = (partial_trace(rho, &[1]), partial_trace(rho, &[0]));
    let conditional = |th: f64, ph: f64| -> f64 {
        let n = [th.sin() * ph.cos(), th.sin() * ph.sin(), th.cos()];
        let mut total = 0.0;
        for sign in [1.0, -1.0] {
            let mut p = Mat::id(2);
            for k in 0..3 { p = p.add(&pauli_of(k + 1).scale(c(sign * n[k], 0.0))); }
            let proj = Mat::id(2).kron(&p.scale(c(0.5, 0.0)));
            let post = proj.mul(rho).mul(&proj);
            let pr = post.trace().re;
            if pr > 1e-12 { total += pr * entropy(&partial_trace(&post.scale(c(1.0 / pr, 0.0)), &[1])); }
        }
        total
    };
    let (mut best, mut bt, mut bp) = (f64::INFINITY, 0.0, 0.0);
    for i in 0..=12 { for j in 0..24 { let (t, p) = (std::f64::consts::PI * i as f64 / 12.0, std::f64::consts::TAU * j as f64 / 24.0); let v = conditional(t, p); if v < best { best = v; bt = t; bp = p; } } }
    let mut step = 0.2;
    for _ in 0..40 {
        for (dt, dp) in [(step, 0.0), (-step, 0.0), (0.0, step), (0.0, -step)] { let v = conditional(bt + dt, bp + dp); if v < best { best = v; bt += dt; bp += dp; } }
        step *= 0.8;
    }
    let mutual = entropy(&ra) + entropy(&rb) - entropy(rho);
    let classical = entropy(&ra) - best;
    (mutual - classical).max(0.0)
}

fn compare(a: &J) -> R {
    let x = rho_of(a.get("a").ok_or("'a' is required")?)?;
    let y = rho_of(a.get("b").ok_or("'b' is required")?)?;
    if x.r != y.r { return Err("states have different sizes".into()); }
    let td = trace_distance(&x, &y);
    Ok(obj! {"fidelity" => fidelity(&x, &y), "trace_distance" => td, "relative_entropy_bits" => relative_entropy(&x, &y), "helstrom_success" => 0.5 * (1.0 + td)})
}

fn schmidt(a: &J) -> R {
    let mut v = vector(a.get("state").ok_or("'state' is required")?)?;
    if !v.len().is_power_of_two() || v.len() > 1 << 16 { return Err("state length must be a power of two".into()); }
    crate::num::normalize(&mut v);
    let n = v.len().trailing_zeros() as usize;
    let k = a.u_max("cut", n / 2, n)?;
    if k == 0 || k == n { return Err("'cut' must split the register".into()); }
    let m = Mat::new(1 << (n - k), 1 << k, v);
    let (_, s, _) = svd(&m);
    let coeffs: Vec<f64> = s.into_iter().filter(|x| *x > 1e-12).collect();
    let ent: f64 = coeffs.iter().map(|s| { let p = s * s; -p * p.log2() }).sum();
    Ok(obj! {"cut" => k, "coefficients" => coeffs.clone(), "rank" => coeffs.len(), "entanglement_entropy_bits" => ent})
}

/// Kraus ↔ Choi ↔ Pauli transfer ↔ superoperator.
fn channel(a: &J) -> R {
    let ks: Vec<Mat> = if a.has("name") { sim::kraus(a.s("name")?, a.f("p")?)? } else { a.arr("kraus")?.iter().map(matrix).collect::<R<_>>()? };
    let d = ks.first().ok_or("no Kraus operators")?.c;
    if !d.is_power_of_two() || d > 4 || ks.iter().any(|k| k.r != d || k.c != d) { return Err("Kraus operators must be 2×2 or 4×4".into()); }
    let n = d.trailing_zeros() as usize;
    let apply = |m: &Mat| ks.iter().fold(Mat::zeros(d, d), |s, k| s.add(&k.mul(m).mul(&k.dag())));
    let mut choi = Mat::zeros(d * d, d * d);
    for i in 0..d { for j in 0..d { let mut e = Mat::zeros(d, d); e.set(i, j, ONE); choi = choi.add(&e.kron(&apply(&e))); } }
    let np = 1usize << (2 * n);
    let paulis: Vec<Mat> = (0..np).map(|k| pauli_string(k, n).1).collect();
    let ptm: Vec<Vec<f64>> = (0..np).map(|i| (0..np).map(|j| paulis[i].mul(&apply(&paulis[j])).trace().re / d as f64).collect()).collect();
    let superop = ks.iter().fold(Mat::zeros(d * d, d * d), |s, k| s.add(&k.conj().kron(k)));
    let tp = ks.iter().fold(Mat::zeros(d, d), |s, k| s.add(&k.dag().mul(k)));
    let choi_vals = eigh(&choi).0;
    let kraus_rank = choi_vals.iter().filter(|&&l| l > 1e-10).count();
    let avg_fid = { let f: f64 = ks.iter().map(|k| k.trace().norm2()).sum(); (f + d as f64) / (d as f64 * (d as f64 + 1.0)) };
    Ok(obj! {"choi" => matrix_json(&choi), "pauli_transfer" => ptm, "superoperator" => matrix_json(&superop), "trace_preserving" => tp.max_diff(&Mat::id(d)) < 1e-9,
        "completely_positive" => choi_vals[0] > -1e-9, "kraus_rank" => kraus_rank, "average_gate_fidelity" => avg_fid})
}

fn channel_equivalence(a: &J) -> R {
    let choi = |j: &J| -> R<Mat> { matrix(channel(j)?.get("superoperator").ok_or("channel")?) };
    let (x, y) = (choi(a.get("a").ok_or("'a' is required")?)?, choi(a.get("b").ok_or("'b' is required")?)?);
    if x.r != y.r { return Ok(obj! {"equivalent" => false}); }
    let diff = x.max_diff(&y);
    Ok(obj! {"equivalent" => diff < 1e-9, "max_difference" => diff})
}

/// Holevo χ, pretty-good measurement and (for two states) the Helstrom bound.
fn discrimination(a: &J) -> R {
    let states: Vec<Mat> = a.arr("states")?.iter().map(rho_of).collect::<R<_>>()?;
    if states.len() < 2 || states.iter().any(|s| s.r != states[0].r) { return Err("give two or more states of equal size".into()); }
    let k = states.len();
    let p = if a.has("priors") { a.floats("priors")? } else { vec![1.0 / k as f64; k] };
    if p.len() != k || (p.iter().sum::<f64>() - 1.0).abs() > 1e-9 || p.iter().any(|x| *x < 0.0) { return Err("priors must be probabilities summing to 1".into()); }
    let avg = states.iter().zip(&p).fold(Mat::zeros(states[0].r, states[0].r), |s, (r, &w)| s.add(&r.scale(c(w, 0.0))));
    let holevo = entropy(&avg) - states.iter().zip(&p).map(|(r, &w)| w * entropy(r)).sum::<f64>();
    let inv_sqrt = herm_fn(&avg, |l| c(if l > 1e-10 { 1.0 / l.sqrt() } else { 0.0 }, 0.0));
    let povm: Vec<Mat> = states.iter().zip(&p).map(|(r, &w)| inv_sqrt.mul(&r.scale(c(w, 0.0))).mul(&inv_sqrt)).collect();
    let success: f64 = povm.iter().zip(&states).zip(&p).map(|((e, r), &w)| w * e.mul(r).trace().re).sum();
    let helstrom = (k == 2).then(|| 0.5 + 0.5 * eigh(&states[0].scale(c(p[0], 0.0)).sub(&states[1].scale(c(p[1], 0.0)))).0.iter().map(|l| l.abs()).sum::<f64>());
    Ok(obj! {"holevo_bits" => holevo, "pretty_good_success" => success, "helstrom_success" => helstrom, "povm" => povm.iter().map(matrix_json).collect::<Vec<_>>()})
}

fn povm(a: &J) -> R {
    let rho = rho_of(a)?;
    let elements: Vec<Mat> = a.arr("povm")?.iter().map(matrix).collect::<R<_>>()?;
    let mut sum = Mat::zeros(rho.r, rho.r);
    for e in &elements {
        if e.r != rho.r || e.c != rho.r { return Err("POVM elements must match the state size".into()); }
        if !e.is_hermitian(1e-8) || eigh(e).0[0] < -1e-8 { return Err("POVM elements must be positive".into()); }
        sum = sum.add(e);
    }
    if sum.max_diff(&Mat::id(rho.r)) > 1e-8 { return Err("POVM elements must sum to the identity".into()); }
    Ok(obj! {"probabilities" => elements.iter().map(|e| e.mul(&rho).trace().re).collect::<Vec<_>>()})
}

fn qfi(a: &J) -> R {
    let rho = rho_of(a)?;
    let g = if a.has("generator") {
        let n = nq(&rho);
        sim::h_matrix(&sim::observable(a.get("generator").ok_or("generator")?, n)?, n)
    } else { return Err("'generator' is required".into()) };
    let (l, v) = eigh(&rho);
    let gv = v.dag().mul(&g).mul(&v);
    let mut f = 0.0;
    for i in 0..l.len() { for j in 0..l.len() { let s = l[i] + l[j]; if s > 1e-12 { f += 2.0 * (l[i] - l[j]).powi(2) / s * gv.at(i, j).norm2(); } } }
    Ok(obj! {"qfi" => f, "cramer_rao_variance_bound" => if f > 1e-12 { Some(1.0 / f) } else { None }})
}

/// Full state tomography from simulated Pauli measurements.
fn state_tomography(a: &J) -> R {
    let rho = rho_of(a)?;
    let n = nq(&rho);
    if n > 4 { return Err("tomography is limited to 4 qubits".into()); }
    let shots = a.u_max("shots", 4000, 1_000_000)?;
    let mut rng = Rng::new(a.u_max("seed", 5, u32::MAX as usize)? as u64);
    let d = 1usize << n;
    let mut est = Mat::zeros(d, d);
    for k in 0..1usize << (2 * n) {
        let (_, p) = pauli_string(k, n);
        let exact = p.mul(&rho).trace().re;
        let value = if k == 0 { 1.0 } else {
            let q = ((1.0 + exact) / 2.0).clamp(0.0, 1.0);
            let plus = (0..shots).filter(|_| rng.chance(q)).count();
            2.0 * plus as f64 / shots as f64 - 1.0
        };
        est = est.add(&p.scale(c(value / d as f64, 0.0)));
    }
    // Project to the closest physical state.
    let (vals, v) = eigh(&est);
    let mut clipped: Vec<f64> = vals.iter().map(|x| x.max(0.0)).collect();
    let t: f64 = clipped.iter().sum();
    clipped.iter_mut().for_each(|x| *x /= t);
    let mut diag = Mat::zeros(d, d);
    for i in 0..d { diag.set(i, i, c(clipped[i], 0.0)); }
    let phys = v.mul(&diag).mul(&v.dag());
    Ok(obj! {"estimate" => matrix_json(&phys), "fidelity_to_true" => fidelity(&phys, &rho), "settings" => (1usize << (2 * n)) - 1, "shots_per_setting" => shots})
}

/// Single-qubit process tomography: reconstruct the Pauli transfer matrix from probe states.
fn process_tomography(a: &J) -> R {
    let ks = if a.has("name") { sim::kraus(a.s("name")?, a.f("p")?)? } else {
        vec![resolve(&Gate::p(a.s("gate")?, &[0], &if a.has("params") { a.floats("params")? } else { vec![] }))?.2]
    };
    if ks[0].r != 2 { return Err("process tomography here is single-qubit".into()); }
    let shots = a.u_max("shots", 20_000, 1_000_000)?;
    let mut rng = Rng::new(a.u_max("seed", 9, u32::MAX as usize)? as u64);
    let mut ptm = vec![vec![0.0; 4]; 4];
    let measure = |m: &Mat, k: usize, rng: &mut Rng| {
        let q = ((1.0 + m.mul(&pauli_of(k)).trace().re) / 2.0).clamp(0.0, 1.0);
        2.0 * (0..shots).filter(|_| rng.chance(q)).count() as f64 / shots as f64 - 1.0
    };
    for j in 0..4 {
        // Pauli j is a difference of two eigenstates; identity is their sum.
        let base = if j == 0 { 3 } else { j };
        let probe = |s: f64| Mat::id(2).add(&pauli_of(base).scale(c(s, 0.0))).scale(c(0.5, 0.0));
        let out = |m: &Mat| ks.iter().fold(Mat::zeros(2, 2), |acc, k| acc.add(&k.mul(m).mul(&k.dag())));
        let (p, q) = (out(&probe(1.0)), out(&probe(-1.0)));
        for i in 1..4 {
            let (x, y) = (measure(&p, i, &mut rng), measure(&q, i, &mut rng));
            ptm[i][j] = if j == 0 { (x + y) / 2.0 } else { (x - y) / 2.0 };
        }
    }
    ptm[0][0] = 1.0;
    Ok(obj! {"pauli_transfer" => ptm, "probes" => 6, "shots_per_setting" => shots})
}

/// Classical shadows with random single-qubit Pauli bases (median of means).
fn shadows(a: &J) -> R {
    let circ = Circuit::from_json(a.get("circuit").ok_or("'circuit' is required")?, a.get("bind"))?;
    if circ.n > 14 { return Err("limit is 14 qubits".into()); }
    let obs = sim::observable(a.get("observables").ok_or("'observables' is required")?, circ.n)?;
    let count = a.u_max("snapshots", 3000, 100_000)?;
    if (count as u128) << circ.n > 1 << 28 { return Err("too many snapshots for this width".into()); }
    let mut rng = Rng::new(a.u_max("seed", 11, u32::MAX as usize)? as u64);
    let base = sim::statevector(&circ)?;
    let mut snaps = Vec::with_capacity(count);
    for _ in 0..count {
        let bases: Vec<u8> = (0..circ.n).map(|_| rng.below(3) as u8).collect();
        let mut s = base.clone();
        for (q, &b) in bases.iter().enumerate() {
            if b == 0 { sim::apply_gate(&mut s, &Gate::new("h", &[q]))?; }
            if b == 1 { sim::apply_gate(&mut s, &Gate::new("sdg", &[q]))?; sim::apply_gate(&mut s, &Gate::new("h", &[q]))?; }
        }
        let probs: Vec<f64> = s.iter().map(|x| x.norm2()).collect();
        let outcome = *sim::draw(&probs, 1, &mut rng).keys().next().unwrap_or(&0);
        snaps.push((bases, outcome));
    }
    let groups = 10;
    let rows: Vec<J> = obs.iter().map(|p| {
        let mut means: Vec<f64> = (0..groups).map(|g| {
            let chunk: Vec<f64> = snaps.iter().skip(g).step_by(groups).map(|(bases, out)| {
                let mut v = 1.0;
                for q in 0..circ.n {
                    let (x, z) = (p.x >> q & 1, p.z >> q & 1);
                    if x == 0 && z == 0 { continue; }
                    let want = match (x, z) { (1, 0) => 0, (1, 1) => 1, _ => 2 };
                    if bases[q] != want { return 0.0; }
                    v *= if out >> q & 1 == 1 { -3.0 } else { 3.0 };
                }
                v
            }).collect();
            chunk.iter().sum::<f64>() / chunk.len().max(1) as f64
        }).collect();
        means.sort_by(f64::total_cmp);
        obj! {"term" => p.word(circ.n), "estimate" => p.coef * 0.5 * (means[4] + means[5]), "exact" => p.expect(&base)}
    }).collect();
    Ok(obj! {"snapshots" => count, "observables" => J::Arr(rows)})
}

const PLUS_BELL: &str = r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#;

pub const OPS: &[Op] = &[
    Op { name: "state_analysis", group: "Quantum information", summary: "Partial trace, entropies, negativity, concurrence, CHSH, witness, discord", example: PLUS_BELL, run: state_analysis,
        ids: "ADD-001 ADD-002 ADD-003 AR-253 AR-254 AR-255 AR-256 AR-257 AR-258 AR-259 AR-260 AR-262 AR-306", partial: "" },
    Op { name: "state_comparison", group: "Quantum information", summary: "Fidelity, trace distance, relative entropy", ids: "ADD-004 AR-253", partial: "", run: compare,
        example: r#"{"a":{"state":[1,0,0,0]},"b":{"state":[1,0,1,0]}}"# },
    Op { name: "schmidt", group: "Quantum information", summary: "Schmidt decomposition and rank", ids: "ADD-006 AR-307", partial: "", run: schmidt,
        example: r#"{"state":[1,0,0,0,0,0,1,0],"cut":1}"# },
    Op { name: "channel", group: "Quantum information", summary: "Kraus, Choi, Pauli transfer and superoperator forms", ids: "ADD-005 AR-132 AR-133", partial: "ADD-007", run: channel,
        example: r#"{"name":"amplitude_damping","p":0.2}"# },
    Op { name: "channel_equivalence", group: "Verification", summary: "Compare two channels exactly", ids: "CMP-136", partial: "", run: channel_equivalence,
        example: r#"{"a":{"name":"phase_flip","p":0.5},"b":{"name":"phase_damping","p":1.0}}"# },
    Op { name: "discrimination", group: "Quantum information", summary: "Holevo bound, Helstrom and pretty-good measurement", ids: "AR-252 AR-264", partial: "AR-263", run: discrimination,
        example: r#"{"states":[{"state":[1,0,0,0]},{"state":[1,0,1,0]}]}"# },
    Op { name: "povm", group: "Quantum information", summary: "Validate and measure a POVM", ids: "AR-250", partial: "", run: povm,
        example: r#"{"state":[1,0,1,0],"povm":[{"re":[[1,0],[0,0]]},{"re":[[0,0],[0,1]]}]}"# },
    Op { name: "qfi", group: "Quantum information", summary: "Quantum Fisher information", ids: "AR-251 AR-221", partial: "", run: qfi,
        example: r#"{"state":[1,0,0,0,0,0,1,0],"generator":[["ZI",0.5],["IZ",0.5]]}"# },
    Op { name: "state_tomography", group: "Characterization", summary: "Linear-inversion tomography with physical projection", ids: "V2-115", partial: "AR-246", run: state_tomography,
        example: r#"{"shots":2000,"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "process_tomography", group: "Characterization", summary: "Single-qubit process tomography", ids: "AR-248", partial: "V2-058", run: process_tomography,
        example: r#"{"gate":"h","shots":20000}"# },
    Op { name: "classical_shadows", group: "Characterization", summary: "Random Pauli shadows with median of means", ids: "AR-244 V2-114", partial: "AR-245", run: shadows,
        example: r#"{"snapshots":4000,"observables":[["ZZ",1],["XX",1]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    fn near(a: f64, b: f64, tol: f64) { assert!((a - b).abs() < tol, "{a} vs {b}"); }
    #[test]
    fn state_analysis__bell_values() {
        let r = ex("state_analysis");
        near(r.f("entropy_bits").unwrap(), 0.0, 1e-9);
        let p = r.get("partition").unwrap();
        near(p.f("entropy_a").unwrap(), 1.0, 1e-9);
        near(p.f("mutual_information").unwrap(), 2.0, 1e-9);
        near(p.f("negativity").unwrap(), 0.5, 1e-9);
        let t = r.get("two_qubit").unwrap();
        near(t.f("concurrence").unwrap(), 1.0, 1e-7);
        near(t.f("chsh_max").unwrap(), 2.0 * 2f64.sqrt(), 1e-9);
        near(t.f("discord").unwrap(), 1.0, 1e-6);
    }
    #[test]
    fn state_comparison__zero_and_plus() {
        let r = ex("state_comparison");
        near(r.f("fidelity").unwrap(), 0.5, 1e-9);
        near(r.f("trace_distance").unwrap(), 0.5f64.sqrt(), 1e-9);
        assert!(r.get("relative_entropy_bits") == Some(&J::Num(f64::INFINITY)));
    }
    #[test]
    fn schmidt__bell_has_rank_two() {
        let r = call("schmidt", r#"{"state":[1,0,0,0,0,0,1,0],"cut":1}"#);
        assert_eq!(r.f("rank").unwrap(), 2.0);
        near(r.f("entanglement_entropy_bits").unwrap(), 1.0, 1e-10);
    }
    #[test]
    fn channel__amplitude_damping_is_cptp() {
        let r = ex("channel");
        assert!(r.b_or("trace_preserving", false) && r.b_or("completely_positive", false));
        assert_eq!(r.f("kraus_rank").unwrap(), 2.0);
        near(r.rows("pauli_transfer").unwrap()[3][0], 0.2, 1e-12);
    }
    #[test]
    fn channel_equivalence__flip_equals_full_dephasing() { assert!(ex("channel_equivalence").b_or("equivalent", false)); }
    #[test]
    fn discrimination__helstrom_for_zero_plus() {
        let r = ex("discrimination");
        near(r.f("helstrom_success").unwrap(), 0.5 + 0.5 * 0.5f64.sqrt(), 1e-9);
        near(r.f("pretty_good_success").unwrap(), r.f("helstrom_success").unwrap(), 1e-9);
    }
    #[test]
    fn povm__plus_state_is_even() { near(ex("povm").floats("probabilities").unwrap()[0], 0.5, 1e-12); }
    #[test]
    fn qfi__ghz_reaches_heisenberg() { near(ex("qfi").f("qfi").unwrap(), 4.0, 1e-9); }
    #[test]
    fn state_tomography__recovers_bell() { assert!(ex("state_tomography").f("fidelity_to_true").unwrap() > 0.97); }
    #[test]
    fn process_tomography__hadamard_swaps_x_z() {
        let p = ex("process_tomography").rows("pauli_transfer").unwrap();
        near(p[1][3], 1.0, 0.03);
        near(p[3][1], 1.0, 0.03);
        near(p[2][2], -1.0, 0.03);
    }
    #[test]
    fn classical_shadows__close_to_exact() {
        for o in ex("classical_shadows").arr("observables").unwrap() { near(o.f("estimate").unwrap(), o.f("exact").unwrap(), 0.2); }
    }
}
