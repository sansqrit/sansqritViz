//! Operator algorithms, computed exactly on small operators: block encodings, QSP/QSVT,
//! eigenvalue filtering, imaginary time, subspace methods, walks, sampling, linear systems.
use crate::json::{J, R};
use crate::num::{c, dot, eigh, expm, herm_fn, svd, Mat, Rng, C, ONE, ZERO};
use crate::{obj, Op};

/// A Hermitian operator from Pauli terms or a matrix, at most 2^8.
fn operator(a: &J) -> R<Mat> {
    let h = if a.has("hamiltonian") {
        let j = a.get("hamiltonian").ok_or("missing")?;
        let n = match j { J::Obj(o) => o.first().map_or(0, |x| x.0.len()), J::Arr(v) => v.first().and_then(|t| t.as_arr()).and_then(|t| t.first()).and_then(J::as_str).map_or(0, str::len), _ => 0 };
        if n == 0 || n > 8 { return Err("Hamiltonians are limited to 8 qubits here".into()); }
        crate::sim::h_matrix(&crate::sim::observable(j, n)?, n)
    } else {
        let rows = a.rows("matrix")?;
        let n = rows.len();
        if n == 0 || n > 256 || rows.iter().any(|r| r.len() != n) { return Err("'matrix' must be square and at most 256".into()); }
        Mat::real(n, n, &rows.concat())
    };
    if !h.is_hermitian(1e-9) { return Err("the operator must be Hermitian".into()); }
    Ok(h)
}
fn start_vector(a: &J, n: usize) -> R<Vec<C>> {
    let v: Vec<C> = if a.has("state") { a.floats("state")?.iter().map(|&x| c(x, 0.0)).collect() } else { let mut rng = Rng::new(11); (0..n).map(|_| c(rng.range(0.2, 1.0), 0.0)).collect() };
    if v.len() != n { return Err(format!("'state' needs {n} entries")); }
    unit(v).ok_or_else(|| "the state is zero".to_string())
}
fn unit(v: Vec<C>) -> Option<Vec<C>> { let n = v.iter().map(|x| x.norm2()).sum::<f64>().sqrt(); (n > 1e-12).then(|| v.iter().map(|x| x.scale(1.0 / n)).collect()) }
fn reals(v: &[C]) -> Vec<f64> { v.iter().map(|x| x.re).collect() }
fn expect(h: &Mat, v: &[C]) -> f64 { dot(v, &h.apply(v)).re }
fn spectral_norm(h: &Mat) -> f64 { eigh(h).0.iter().fold(0.0f64, |m, x| m.max(x.abs())) }

fn block(m: &[[&Mat; 2]; 2]) -> Mat {
    let n = m[0][0].r;
    let mut out = Mat::zeros(2 * n, 2 * n);
    for a in 0..2 { for b in 0..2 { for i in 0..n { for j in 0..n { out.set(a * n + i, b * n + j, m[a][b].at(i, j)); } } } }
    out
}
/// Unitary with A/α in its top-left block, for Hermitian A.
fn block_encode(h: &Mat, alpha: f64) -> Mat {
    let a = h.scale(c(1.0 / alpha, 0.0));
    let root = herm_fn(&a, |x| c((1.0 - x * x).max(0.0).sqrt(), 0.0));
    let minus = a.scale(c(-1.0, 0.0));
    block(&[[&a, &root], [&root, &minus]])
}

fn block_encoding(a: &J) -> R {
    let h = operator(a)?;
    let norm = spectral_norm(&h).max(1e-12);
    let alpha = a.f_or("alpha", norm)?;
    if alpha < norm - 1e-9 { return Err(format!("alpha must be at least the spectral norm {norm}")); }
    let u = block_encode(&h, alpha);
    let n = h.r;
    let err = (0..n).flat_map(|i| (0..n).map(move |j| (i, j))).map(|(i, j)| (u.at(i, j).scale(alpha) - h.at(i, j)).abs()).fold(0.0, f64::max);
    // qubitisation: the walk (Z⊗I)·U has eigenphases ±arccos(λ/α)
    let mut z = Mat::id(2 * n);
    for i in n..2 * n { z.set(i, i, c(-1.0, 0.0)); }
    let walk = z.mul(&u);
    let (vals, vecs) = eigh(&h);
    let mut checks = vec![];
    for (k, &l) in vals.iter().enumerate().take(8) {
        // on span{|0,v>, |1,v>} the walk is a rotation by arccos(l/alpha)
        let v0: Vec<C> = (0..2 * n).map(|i| if i < n { vecs.at(i, k) } else { ZERO }).collect();
        let m00 = dot(&v0, &walk.apply(&v0)).re;
        checks.push(obj! {"eigenvalue" => l, "walk_angle" => (l / alpha).clamp(-1.0, 1.0).acos(), "cosine_seen" => m00});
    }
    let mut out = vec![("alpha".to_string(), J::from(alpha)), ("is_unitary".into(), J::from(u.is_unitary(1e-8))), ("block_error".into(), J::from(err)), ("qubitization".into(), J::Arr(checks)), ("ancilla_qubits".into(), J::from(1usize))];
    if a.has("hamiltonian") {
        // linear combination of unitaries: prepare/select cost
        if let Some(J::Obj(terms)) = a.get("hamiltonian") {
            let one: f64 = terms.iter().filter_map(|t| t.1.as_f64()).map(f64::abs).sum();
            out.push(("lcu".into(), obj! {"terms" => terms.len(), "one_norm" => one, "select_ancillas" => terms.len().next_power_of_two().trailing_zeros() as usize, "success_probability_on_uniform_state" => { let v = vec![c(1.0 / (n as f64).sqrt(), 0.0); n]; h.apply(&v).iter().map(|x| x.norm2()).sum::<f64>() / (one * one) }}));
        }
    }
    Ok(J::Obj(out))
}

fn chebyshev_t(k: usize, x: f64) -> f64 { if x.abs() <= 1.0 { (k as f64 * x.acos()).cos() } else { x.signum().powi(k as i32) * (k as f64 * x.abs().acosh()).cosh() } }
/// Chebyshev coefficients of f on [-1, 1].
fn chebyshev(f: impl Fn(f64) -> f64, degree: usize) -> Vec<f64> {
    let m = 4 * (degree + 1);
    (0..=degree).map(|k| (0..m).map(|j| { let t = std::f64::consts::PI * (j as f64 + 0.5) / m as f64; f(t.cos()) * (k as f64 * t).cos() }).sum::<f64>() * if k == 0 { 1.0 } else { 2.0 } / m as f64).collect()
}
/// QSP unitary for one signal value x with the given phase sequence (reflection convention).
fn qsp_response(x: f64, phases: &[f64]) -> C {
    let s = (1.0 - x * x).max(0.0).sqrt();
    let w = Mat::new(2, 2, vec![c(x, 0.0), c(0.0, s), c(0.0, s), c(x, 0.0)]);
    let z = |p: f64| Mat::new(2, 2, vec![C::expi(p), ZERO, ZERO, C::expi(-p)]);
    let mut u = z(phases[0]);
    for &p in &phases[1..] { u = u.mul(&w).mul(&z(p)); }
    u.at(0, 0)
}
/// Fit QSP phases so that Re⟨0|U(x)|0⟩ matches a target of definite parity.
fn qsp_phases(target: &dyn Fn(f64) -> f64, degree: usize, rng: &mut Rng) -> (Vec<f64>, f64) {
    let nodes: Vec<f64> = (0..degree + 2).map(|j| (std::f64::consts::PI * (j as f64 + 0.5) / (2 * degree + 4) as f64).cos()).collect();
    let want: Vec<f64> = nodes.iter().map(|&x| target(x)).collect();
    let free = degree / 2 + 1;
    let full = |half: &[f64]| -> Vec<f64> { (0..=degree).map(|i| half[i.min(degree - i)] + if i == 0 || i == degree { std::f64::consts::FRAC_PI_4 } else { 0.0 }).collect() };
    // the symmetric sequence with zero free angles gives Re = 0, the natural starting point
    let res = |h: &[f64]| -> Vec<f64> { let p = full(h); nodes.iter().zip(&want).map(|(&x, &w)| qsp_response(x, &p).re - w).collect() };
    let mut best = (vec![0.0; free], f64::INFINITY);
    for attempt in 0..6 {
        let mut h: Vec<f64> = (0..free).map(|_| if attempt == 0 { 0.0 } else { rng.range(-0.4, 0.4) }).collect();
        let mut lambda = 1e-3;
        for _ in 0..80 {
            let r = res(&h);
            let cost: f64 = r.iter().map(|x| x * x).sum();
            if cost < 1e-22 { break; }
            let jac: Vec<Vec<f64>> = (0..free).map(|k| { let mut p = h.clone(); p[k] += 1e-7; res(&p).iter().zip(&r).map(|(a, b)| (a - b) / 1e-7).collect() }).collect();
            let mut jtj = Mat::zeros(free, free);
            let jtr: Vec<C> = (0..free).map(|a| c(-jac[a].iter().zip(&r).map(|(x, y)| x * y).sum::<f64>(), 0.0)).collect();
            for a in 0..free { for b in 0..free { jtj.set(a, b, c(jac[a].iter().zip(&jac[b]).map(|(x, y)| x * y).sum::<f64>() + if a == b { lambda } else { 0.0 }, 0.0)); } }
            let Some(step) = crate::num::solve(&jtj, &jtr) else { break };
            let trial: Vec<f64> = h.iter().zip(&step).map(|(a, s)| a + s.re).collect();
            if res(&trial).iter().map(|x| x * x).sum::<f64>() < cost { h = trial; lambda = (lambda * 0.3).max(1e-12); } else { lambda *= 8.0; if lambda > 1e8 { break; } }
        }
        let e = res(&h).iter().fold(0.0f64, |m, x| m.max(x.abs()));
        if e < best.1 { best = (h, e); }
        if best.1 < 1e-8 { break; }
    }
    (full(&best.0), best.1)
}

/// Polynomial transforms of an operator: QSP phases, then the singular value transform.
fn qsvt(a: &J) -> R {
    let degree = a.u_max("degree", 7, 21)?.max(1);
    let kind = a.s_or("function", "polynomial");
    let kappa = a.f_or("kappa", 4.0)?;
    let t = a.f_or("time", 1.0)?;
    let target: Box<dyn Fn(f64) -> f64> = match kind {
        "polynomial" => { let co = a.floats("coefficients")?; if co.is_empty() { return Err("'coefficients' are Chebyshev coefficients of one parity".into()); } Box::new(move |x| co.iter().enumerate().map(|(k, &v)| v * chebyshev_t(k, x)).sum()) }
        "sign" => Box::new(move |x: f64| 0.9 * (8.0 * x).tanh()),
        "inverse" => Box::new(move |x: f64| 0.9 / (2.0 * kappa) * (1.0 - (-(kappa * x).powi(2) * 4.0).exp()) / if x.abs() < 1e-9 { 1e-9 } else { x }),
        "cos" => Box::new(move |x: f64| 0.9 * (t * x).cos()),
        "sin" => Box::new(move |x: f64| 0.9 * (t * x).sin()),
        other => return Err(format!("function is polynomial, sign, inverse, cos or sin, not '{other}'")),
    };
    let parity = usize::from(matches!(kind, "sign" | "inverse" | "sin") || (kind == "polynomial" && a.floats("coefficients")?.iter().enumerate().any(|(k, v)| k % 2 == 1 && v.abs() > 0.0)));
    let degree = if kind == "polynomial" { a.floats("coefficients")?.len().saturating_sub(1).max(parity) } else { degree + usize::from(degree % 2 != parity) };
    if degree > 21 { return Err("degree is limited to 21".into()); }
    let co = chebyshev(&target, degree);
    if co.iter().enumerate().any(|(k, v)| k % 2 != degree % 2 && v.abs() > 1e-8) { return Err("the polynomial must be purely even or purely odd".into()); }
    let poly = |x: f64| co.iter().enumerate().map(|(k, &v)| v * chebyshev_t(k, x)).sum::<f64>();
    let peak = (0..=200).map(|i| poly(-1.0 + i as f64 / 100.0).abs()).fold(0.0, f64::max);
    if peak > 1.0 + 1e-6 { return Err(format!("the polynomial reaches {peak:.3} on [-1,1]; it must stay within 1")); }
    let (phases, fit) = qsp_phases(&poly, degree, &mut Rng::new(2));
    let grid = (0..=100).map(|i| { let x = -1.0 + i as f64 / 50.0; (x, poly(x)) });
    let approx = grid.clone().map(|(x, p)| if kind == "inverse" && x.abs() < 1.0 / kappa { 0.0 } else { (p - target(x)).abs() }).fold(0.0, f64::max);
    let mut out = vec![("degree".to_string(), J::from(degree)), ("chebyshev_coefficients".into(), J::from(co.clone())), ("phases".into(), J::from(phases.clone())), ("phase_fit_error".into(), J::from(fit)), ("approximation_error".into(), J::from(approx)), ("oracle_queries".into(), J::from(degree))];
    if a.has("matrix") || a.has("hamiltonian") {
        let h = operator(a)?;
        let alpha = spectral_norm(&h).max(1e-12);
        let (vals, vecs) = eigh(&h);
        // eigenvalue transformation by the fitted sequence
        let mut d = Mat::zeros(h.r, h.r);
        for (k, &l) in vals.iter().enumerate() { d.set(k, k, c(qsp_response((l / alpha).clamp(-1.0, 1.0), &phases).re, 0.0)); }
        let transformed = vecs.mul(&d).mul(&vecs.dag());
        let v = start_vector(a, h.r)?;
        let w = transformed.apply(&v);
        out.push(("alpha".into(), J::from(alpha)));
        out.push(("transformed_state".into(), J::from(reals(&w))));
        out.push(("success_probability".into(), J::from(w.iter().map(|x| x.norm2()).sum::<f64>())));
    }
    Ok(J::Obj(out))
}

/// Ground states by imaginary-time evolution (exact and variational).
fn imaginary_time(a: &J) -> R {
    let h = operator(a)?;
    let steps = a.u_max("steps", 60, 2000)?.max(1);
    let tau = a.f_or("step", 0.1)?;
    let mut v = start_vector(a, h.r)?;
    let prop = herm_fn(&h, |x| c((-tau * x).exp(), 0.0));
    let mut trace = vec![expect(&h, &v)];
    for _ in 0..steps { v = unit(prop.apply(&v)).ok_or("the state vanished")?; trace.push(expect(&h, &v)); }
    let exact = eigh(&h).0[0];
    let mut out = vec![("ground_energy_exact".to_string(), J::from(exact)), ("energy".into(), J::from(*trace.last().unwrap_or(&0.0))), ("energy_trace".into(), J::from(trace.iter().step_by((steps / 50).max(1)).copied().collect::<Vec<_>>())), ("state".into(), J::from(reals(&v)))];
    if h.r <= 16 {
        // McLachlan's principle on a real Ry ladder
        let n = h.r.trailing_zeros() as usize;
        if 1 << n == h.r {
            let layers = 3;
            let prepare = |p: &[f64]| -> Vec<C> {
                let mut circ = crate::circuit::Circuit::new(n.max(1));
                let mut k = 0;
                for l in 0..layers { for q in 0..n { circ.r("ry", &[q], &[p[k]]); k += 1; } if l + 1 < layers { for q in 0..n.saturating_sub(1) { circ.g("cx", &[q, q + 1]); } } }
                crate::sim::statevector(&circ).unwrap_or_default()
            };
            let m = n * layers;
            let mut p: Vec<f64> = (0..m).map(|k| if k < n { std::f64::consts::FRAC_PI_2 } else { 0.02 * k as f64 }).collect();
            for _ in 0..steps * 2 {
                let psi = prepare(&p);
                let d: Vec<Vec<C>> = (0..m).map(|k| { let (mut a, mut b) = (p.clone(), p.clone()); a[k] += std::f64::consts::FRAC_PI_2; b[k] -= std::f64::consts::FRAC_PI_2; let (x, y) = (prepare(&a), prepare(&b)); x.iter().zip(&y).map(|(x, y)| (*x - *y).scale(1.0 / (2.0 * std::f64::consts::SQRT_2))).collect() }).collect();
                let hpsi = h.apply(&psi);
                let mut am = Mat::zeros(m, m);
                for i in 0..m { for j in 0..m { am.set(i, j, c(dot(&d[i], &d[j]).re + if i == j { 1e-6 } else { 0.0 }, 0.0)); } }
                let rhs: Vec<C> = (0..m).map(|i| c(-dot(&d[i], &hpsi).re, 0.0)).collect();
                let Some(dp) = crate::num::solve(&am, &rhs) else { break };
                for (x, s) in p.iter_mut().zip(&dp) { *x += tau * s.re.clamp(-5.0, 5.0); }
            }
            out.push(("variational_energy".into(), J::from(expect(&h, &prepare(&p)))));
        }
    }
    Ok(J::Obj(out))
}

/// Krylov, Lanczos, subspace expansion and power-iteration style eigenvalue estimates.
fn krylov(a: &J) -> R {
    let h = operator(a)?;
    let dim = a.u_max("dimension", 8, 64)?.max(1).min(h.r);
    let mut basis: Vec<Vec<C>> = vec![start_vector(a, h.r)?];
    let (mut alpha, mut beta) = (vec![], vec![]);
    for k in 0..dim {
        let mut w = h.apply(&basis[k]);
        alpha.push(dot(&basis[k], &w).re);
        // full reorthogonalisation keeps the basis clean
        for _ in 0..2 { for v in &basis { let o = dot(v, &w); for (x, y) in w.iter_mut().zip(v) { *x = *x - o * *y; } } }
        let norm = w.iter().map(|x| x.norm2()).sum::<f64>().sqrt();
        if norm < 1e-10 || k + 1 == dim { break; }
        beta.push(norm);
        basis.push(w.iter().map(|x| x.scale(1.0 / norm)).collect());
    }
    let m = alpha.len();
    let mut t = Mat::zeros(m, m);
    for i in 0..m { t.set(i, i, c(alpha[i], 0.0)); if i + 1 < m && i < beta.len() { t.set(i, i + 1, c(beta[i], 0.0)); t.set(i + 1, i, c(beta[i], 0.0)); } }
    let ritz = eigh(&t).0;
    let exact = eigh(&h).0;
    Ok(obj! {"subspace_dimension" => m, "ritz_values" => ritz.clone(), "lanczos_alpha" => alpha, "lanczos_beta" => beta, "ground_estimate" => ritz[0], "ground_exact" => exact[0], "error" => (ritz[0] - exact[0]).abs()})
}

/// Keep only the part of a state inside an eigenvalue window, with a polynomial filter.
fn eigen_filter(a: &J) -> R {
    let h = operator(a)?;
    let alpha = spectral_norm(&h).max(1e-12);
    let target = a.f("target")? / alpha;
    let degree = a.u_max("degree", 30, 200)?.max(2);
    let width = a.f_or("width", 0.1)? / alpha;
    let v = start_vector(a, h.r)?;
    let (vals, vecs) = eigh(&h);
    // Lin–Tong style Chebyshev filter peaked at the target
    let gap = |x: f64| -1.0 + 2.0 * ((x - target).powi(2) - width * width) / ((1.0 + target.abs()).powi(2) - width * width);
    let filt = |x: f64| chebyshev_t(degree / 2, gap(x)) / chebyshev_t(degree / 2, gap(target));
    let coeff: Vec<C> = (0..h.r).map(|k| (0..h.r).fold(ZERO, |s, i| s + vecs.at(i, k).conj() * v[i])).collect();
    let w: Vec<C> = (0..h.r).map(|i| (0..h.r).fold(ZERO, |s, k| s + vecs.at(i, k) * coeff[k].scale(filt(vals[k] / alpha)))).collect();
    let p = w.iter().map(|x| x.norm2()).sum::<f64>();
    let out = unit(w).ok_or("the state has no weight near the target")?;
    Ok(obj! {"filtered_energy" => expect(&h, &out), "state" => reals(&out), "success_probability" => p, "degree" => degree,
        "fidelity_with_target_eigenspace" => { let t = a.f("target")?; (0..h.r).filter(|&k| (vals[k] - t).abs() <= a.f_or("width", 0.1).unwrap_or(0.1)).map(|k| (0..h.r).fold(ZERO, |s, i| s + vecs.at(i, k).conj() * out[i]).norm2()).sum::<f64>() }})
}

/// Discrete coined walks on a line or cycle and continuous-time walks on a graph.
fn quantum_walk(a: &J) -> R {
    let steps = a.u_max("steps", 30, 500)?;
    match a.s_or("kind", "coined") {
        "coined" => {
            let n = a.u_max("positions", 0, 2001)?;
            let n = if n == 0 { 2 * steps + 1 } else { n };
            let mut amp = vec![[ZERO; 2]; n];
            let s = std::f64::consts::FRAC_1_SQRT_2;
            amp[n / 2] = [c(s, 0.0), c(0.0, s)];
            for _ in 0..steps {
                let mut next = vec![[ZERO; 2]; n];
                for (x, a) in amp.iter().enumerate() {
                    let (l, r) = ((a[0] + a[1]).scale(s), (a[0] - a[1]).scale(s));
                    next[(x + n - 1) % n][0] += l;
                    next[(x + 1) % n][1] += r;
                }
                amp = next;
            }
            let p: Vec<f64> = amp.iter().map(|a| a[0].norm2() + a[1].norm2()).collect();
            let mean: f64 = p.iter().enumerate().map(|(x, p)| (x as f64 - (n / 2) as f64) * p).sum();
            let var: f64 = p.iter().enumerate().map(|(x, p)| (x as f64 - (n / 2) as f64 - mean).powi(2) * p).sum();
            Ok(obj! {"probabilities" => p.clone(), "standard_deviation" => var.sqrt(), "classical_standard_deviation" => (steps as f64).sqrt(), "total" => p.iter().sum::<f64>()})
        }
        "continuous" => {
            let h = operator(a)?;
            let time = a.f_or("time", 1.0)?;
            let start = a.u_max("start", 0, h.r - 1)?;
            let u = herm_fn(&h, |x| C::expi(-x * time));
            let p: Vec<f64> = (0..h.r).map(|i| u.at(i, start).norm2()).collect();
            // Chebyshev (fast-forwarding style) approximation of the same evolution
            let alpha = spectral_norm(&h).max(1e-12);
            let degree = (alpha * time.abs() * 1.4 + 12.0) as usize;
            let cos = chebyshev(|x| (x * alpha * time).cos(), degree.min(120));
            let sin = chebyshev(|x| (x * alpha * time).sin(), degree.min(120));
            let scaled = h.scale(c(1.0 / alpha, 0.0));
            let mut prev: Vec<C> = (0..h.r).map(|i| if i == start { ONE } else { ZERO }).collect();
            let mut cur = scaled.apply(&prev);
            let mut sum: Vec<C> = prev.iter().map(|&x| x * c(cos[0], -sin[0])).collect();
            for k in 1..cos.len() {
                for (s, &x) in sum.iter_mut().zip(&cur) { *s += x * c(cos[k], -sin[k]); }
                let next: Vec<C> = scaled.apply(&cur).iter().zip(&prev).map(|(&x, &y)| x.scale(2.0) - y).collect();
                prev = cur;
                cur = next;
            }
            let err = sum.iter().enumerate().map(|(i, &x)| (x - u.at(i, start)).abs()).fold(0.0, f64::max);
            Ok(obj! {"probabilities" => p, "series_terms" => cos.len(), "series_error" => err})
        }
        other => Err(format!("kind is coined or continuous, not '{other}'")),
    }
}

/// Thermal states, Metropolis sampling over eigenstates, rejection sampling and estimation.
fn quantum_sampling(a: &J) -> R {
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let shots = a.u_max("shots", 4000, 1_000_000)?.max(1);
    match a.s_or("method", "gibbs") {
        "gibbs" | "metropolis" => {
            let h = operator(a)?;
            let beta = a.f_or("beta", 1.0)?;
            let (vals, _) = eigh(&h);
            let weights: Vec<f64> = vals.iter().map(|&e| (-beta * (e - vals[0])).exp()).collect();
            let z: f64 = weights.iter().sum();
            let exact: f64 = vals.iter().zip(&weights).map(|(e, w)| e * w / z).sum();
            let mut state = 0;
            let mut total = 0.0;
            for _ in 0..shots { let j = rng.below(vals.len()); if rng.f64() < (-beta * (vals[j] - vals[state])).exp() { state = j; } total += vals[state]; }
            Ok(obj! {"thermal_energy_exact" => exact, "thermal_energy_sampled" => total / shots as f64, "populations" => weights.iter().map(|w| w / z).collect::<Vec<_>>(), "free_energy" => if beta > 0.0 { Some(vals[0] - z.ln() / beta) } else { None }})
        }
        "rejection" => {
            let (from, to) = (a.floats("source")?, a.floats("target")?);
            if from.len() != to.len() || from.iter().chain(&to).any(|&x| x < 0.0) { return Err("'source' and 'target' are probability lists of equal length".into()); }
            let (fs, ts): (f64, f64) = (from.iter().sum(), to.iter().sum());
            let gamma = from.iter().zip(&to).map(|(f, t)| if *t > 0.0 { (f / fs) / (t / ts) } else { f64::INFINITY }).fold(f64::INFINITY, f64::min);
            if gamma <= 0.0 { return Err("the target has support the source does not".into()); }
            Ok(obj! {"acceptance_probability" => gamma, "classical_rounds" => 1.0 / gamma, "amplified_rounds" => (1.0 / gamma.sqrt()).ceil()})
        }
        "mean" => {
            // amplitude estimation of a bounded mean: Heisenberg against shot-noise error
            let values = a.floats("values")?;
            if values.is_empty() || values.iter().any(|v| !(0.0..=1.0).contains(v)) { return Err("'values' lie in [0,1]".into()); }
            let mean = values.iter().sum::<f64>() / values.len() as f64;
            let theta = mean.sqrt().asin();
            // maximum-likelihood amplitude estimation over an exponential schedule
            let depths = [0usize, 1, 2, 4, 8, 16];
            let per = (shots / 100).clamp(20, 2000);
            let data: Vec<(usize, usize)> = depths.iter().map(|&m| { let p = ((2 * m + 1) as f64 * theta).sin().powi(2); (m, (0..per).filter(|_| rng.chance(p.clamp(0.0, 1.0))).count()) }).collect();
            let loglik = |t: f64| data.iter().map(|&(m, h)| { let p = ((2 * m + 1) as f64 * t).sin().powi(2).clamp(1e-12, 1.0 - 1e-12); h as f64 * p.ln() + (per - h) as f64 * (1.0 - p).ln() }).sum::<f64>();
            let best = (0..20000).map(|i| i as f64 / 19999.0 * std::f64::consts::FRAC_PI_2).max_by(|a, b| loglik(*a).total_cmp(&loglik(*b))).unwrap_or(0.0);
            let oracle: usize = depths.iter().map(|m| (2 * m + 1) * per).sum();
            let classical = (0..oracle).filter(|_| rng.chance(mean)).count() as f64 / oracle as f64;
            Ok(obj! {"true_mean" => mean, "quantum_estimate" => best.sin().powi(2), "classical_estimate_same_queries" => classical, "oracle_calls" => oracle, "schedule" => J::Arr(data.iter().map(|&(m, h)| obj!{"grover_power" => m, "hits" => h, "shots" => per}).collect())})
        }
        other => Err(format!("method is gibbs, metropolis, rejection or mean, not '{other}'")),
    }
}

/// HHL-style solve, SVD-based recommendation, PCA, semidefinite (max-cut) and differential equations.
fn linear_solver(a: &J) -> R {
    match a.s_or("problem", "solve") {
        "solve" => {
            let h = operator(a)?;
            let b: Vec<C> = a.floats("b")?.iter().map(|&x| c(x, 0.0)).collect();
            if b.len() != h.r { return Err("'b' has the wrong length".into()); }
            let (vals, vecs) = eigh(&h);
            let (lo, hi) = vals.iter().fold((f64::INFINITY, 0.0f64), |m, x| (m.0.min(x.abs()), m.1.max(x.abs())));
            if lo < 1e-9 { return Err("the matrix is singular".into()); }
            let coef: Vec<C> = (0..h.r).map(|k| (0..h.r).fold(ZERO, |s, i| s + vecs.at(i, k).conj() * b[i])).collect();
            let x: Vec<C> = (0..h.r).map(|i| (0..h.r).fold(ZERO, |s, k| s + vecs.at(i, k) * coef[k].scale(1.0 / vals[k]))).collect();
            let back = h.apply(&x);
            let residual = back.iter().zip(&b).map(|(a, b)| (*a - *b).norm2()).sum::<f64>().sqrt();
            Ok(obj! {"solution" => reals(&x), "condition_number" => hi / lo, "residual" => residual, "normalized_state" => unit(x).map(|v| reals(&v)), "note" => "computed classically by eigendecomposition; a quantum solver returns the normalised state, not the entries"})
        }
        "pca" | "recommend" => {
            let rows = a.rows("data")?;
            let (m, n) = (rows.len(), rows.first().map_or(0, Vec::len));
            if m == 0 || n == 0 || m > 256 || n > 256 || rows.iter().any(|r| r.len() != n) { return Err("'data' is a rectangular table up to 256×256".into()); }
            let pca = a.s("problem")? == "pca";
            let means: Vec<f64> = (0..n).map(|j| if pca { rows.iter().map(|r| r[j]).sum::<f64>() / m as f64 } else { 0.0 }).collect();
            let x = Mat::real(m, n, &rows.iter().flat_map(|r| r.iter().zip(&means).map(|(v, mu)| v - mu).collect::<Vec<_>>()).collect::<Vec<_>>());
            let (u, s, v) = svd(&x);
            let k = a.u_max("rank", 2, s.len())?.max(1);
            let total: f64 = s.iter().map(|x| x * x).sum::<f64>().max(1e-300);
            if pca {
                Ok(obj! {"singular_values" => s.clone(), "explained_variance" => s.iter().take(k).map(|x| x * x / total).collect::<Vec<_>>(), "components" => J::Arr((0..k).map(|j| J::from((0..n).map(|i| v.at(i, j).re).collect::<Vec<_>>())).collect())})
            } else {
                let row = a.u_max("user", 0, m - 1)?;
                let score: Vec<f64> = (0..n).map(|j| (0..k).map(|t| (u.at(row, t) * v.at(j, t).conj()).re * s[t]).sum()).collect();
                let mut order: Vec<usize> = (0..n).filter(|&j| rows[row][j] == 0.0).collect();
                order.sort_by(|&i, &j| score[j].total_cmp(&score[i]));
                Ok(obj! {"scores" => score, "recommended_items" => order, "rank" => k, "singular_values" => s})
            }
        }
        "maxcut_sdp" => {
            // low-rank semidefinite relaxation solved by coordinate updates, then hyperplane rounding
            let n = a.u_max("nodes", 0, 200)?;
            let edges = a.rows("edges")?;
            if n < 2 || edges.iter().any(|e| e.len() < 2 || e[0] as usize >= n || e[1] as usize >= n) { return Err("give 'nodes' and 'edges' as [i, j, weight]".into()); }
            let mut rng = Rng::new(7);
            let r = (((2 * n) as f64).sqrt().ceil() as usize).clamp(2, 20);
            let norm = |v: &mut Vec<f64>| { let l = v.iter().map(|x| x * x).sum::<f64>().sqrt().max(1e-12); v.iter_mut().for_each(|x| *x /= l); };
            let mut vs: Vec<Vec<f64>> = (0..n).map(|_| { let mut v: Vec<f64> = (0..r).map(|_| rng.normal()).collect(); norm(&mut v); v }).collect();
            let weight = |e: &[f64]| e.get(2).copied().unwrap_or(1.0);
            for _ in 0..300 {
                for i in 0..n {
                    let mut g = vec![0.0; r];
                    for e in &edges { let (x, y) = (e[0] as usize, e[1] as usize); let other = if x == i { y } else if y == i { x } else { continue }; for k in 0..r { g[k] -= weight(e) * vs[other][k]; } }
                    if g.iter().any(|x| x.abs() > 1e-12) { norm(&mut g); vs[i] = g; }
                }
            }
            let bound: f64 = edges.iter().map(|e| weight(e) * (1.0 - vs[e[0] as usize].iter().zip(&vs[e[1] as usize]).map(|(a, b)| a * b).sum::<f64>()) / 2.0).sum();
            let mut best = (0.0, vec![0usize; n]);
            for _ in 0..200 {
                let plane: Vec<f64> = (0..r).map(|_| rng.normal()).collect();
                let side: Vec<usize> = vs.iter().map(|v| usize::from(v.iter().zip(&plane).map(|(a, b)| a * b).sum::<f64>() > 0.0)).collect();
                let cut: f64 = edges.iter().filter(|e| side[e[0] as usize] != side[e[1] as usize]).map(|e| weight(e)).sum();
                if cut > best.0 { best = (cut, side); }
            }
            Ok(obj! {"relaxation_value" => bound, "cut_value" => best.0, "partition" => best.1, "note" => "the relaxation value is from a low-rank iteration, an upper bound only once converged"})
        }
        "ode" => {
            // dx/dt = M x + f, solved exactly through an augmented exponential and by multigrid-free Euler for comparison
            let rows = a.rows("matrix")?;
            let n = rows.len();
            if n == 0 || n > 64 || rows.iter().any(|r| r.len() != n) { return Err("'matrix' is square, at most 64".into()); }
            let x0 = a.floats("x0")?;
            let f = if a.has("forcing") { a.floats("forcing")? } else { vec![0.0; n] };
            if x0.len() != n || f.len() != n { return Err("'x0' and 'forcing' need one value per row".into()); }
            let t = a.f_or("time", 1.0)?;
            let mut big = Mat::zeros(n + 1, n + 1);
            for i in 0..n { for j in 0..n { big.set(i, j, c(rows[i][j] * t, 0.0)); } big.set(i, n, c(f[i] * t, 0.0)); }
            let e = expm(&big);
            let x: Vec<f64> = (0..n).map(|i| (0..n).map(|j| e.at(i, j).re * x0[j]).sum::<f64>() + e.at(i, n).re).collect();
            let steps = 2000;
            let mut y = x0.clone();
            for _ in 0..steps { let d: Vec<f64> = (0..n).map(|i| rows[i].iter().zip(&y).map(|(a, b)| a * b).sum::<f64>() + f[i]).collect(); for i in 0..n { y[i] += d[i] * t / steps as f64; } }
            Ok(obj! {"solution" => x, "euler_check" => y})
        }
        "multigrid" => {
            // 1-D Poisson V-cycles, the classical baseline for quantum multigrid proposals
            let f = a.floats("rhs")?;
            let n = f.len();
            if !(n + 1).is_power_of_two() || !(3..=4095).contains(&n) { return Err("'rhs' needs 2^k - 1 points".into()); }
            fn residual(u: &[f64], f: &[f64], h2: f64) -> Vec<f64> { (0..u.len()).map(|i| f[i] - (2.0 * u[i] - if i > 0 { u[i - 1] } else { 0.0 } - if i + 1 < u.len() { u[i + 1] } else { 0.0 }) / h2).collect() }
            fn smooth(u: &mut [f64], f: &[f64], h2: f64, k: usize) { for _ in 0..k { for i in 0..u.len() { let l = if i > 0 { u[i - 1] } else { 0.0 }; let r = if i + 1 < u.len() { u[i + 1] } else { 0.0 }; u[i] = (h2 * f[i] + l + r) / 2.0; } } }
            fn cycle(u: &mut [f64], f: &[f64], h2: f64) {
                if u.len() <= 1 { u[0] = h2 * f[0] / 2.0; return; }
                smooth(u, f, h2, 2);
                let r = residual(u, f, h2);
                let coarse: Vec<f64> = (0..u.len() / 2).map(|i| 0.25 * r[2 * i] + 0.5 * r[2 * i + 1] + 0.25 * r[2 * i + 2]).collect();
                let mut e = vec![0.0; coarse.len()];
                cycle(&mut e, &coarse, 4.0 * h2);
                for (i, &v) in e.iter().enumerate() { u[2 * i] += 0.5 * v; u[2 * i + 1] += v; u[2 * i + 2] += 0.5 * v; }
                smooth(u, f, h2, 2);
            }
            let h2 = (1.0 / (n as f64 + 1.0)).powi(2);
            let mut u = vec![0.0; n];
            let mut history = vec![];
            for _ in 0..20 { cycle(&mut u, &f, h2); let r = residual(&u, &f, h2).iter().map(|x| x * x).sum::<f64>().sqrt(); history.push(r); if r < 1e-9 { break; } }
            Ok(obj! {"solution" => u, "residual_history" => history})
        }
        other => Err(format!("unknown problem '{other}'")),
    }
}

pub const OPS: &[Op] = &[
    Op { name: "block_encoding", group: "Operator algorithms", summary: "Block encodings, qubitisation walk and LCU cost for a Hermitian operator", run: block_encoding,
        ids: "AR-024 AR-025", partial: "AR-026", example: r#"{"hamiltonian":{"ZI":0.5,"XX":0.25}}"# },
    Op { name: "qsvt", group: "Operator algorithms", summary: "QSP phase finding and polynomial eigenvalue transformation", run: qsvt,
        ids: "AR-021 AR-027", partial: "AR-022 AR-023", example: r#"{"function":"cos","time":1.5,"degree":8,"hamiltonian":{"Z":0.6,"X":0.3}}"# },
    Op { name: "imaginary_time", group: "Operator algorithms", summary: "Exact and variational imaginary-time evolution", run: imaginary_time,
        ids: "AR-029 AR-030", partial: "", example: r#"{"hamiltonian":{"ZZ":1,"XI":0.5,"IX":0.5},"steps":150,"step":0.1}"# },
    Op { name: "krylov", group: "Operator algorithms", summary: "Lanczos and Krylov subspace eigenvalue estimates", run: krylov,
        ids: "AR-033", partial: "AR-031 AR-032", example: r#"{"hamiltonian":{"ZZI":1,"IZZ":1,"XII":0.7,"IXI":0.7,"IIX":0.7},"dimension":6}"# },
    Op { name: "eigen_filter", group: "Operator algorithms", summary: "Chebyshev eigenvalue filtering", run: eigen_filter,
        ids: "AR-028", partial: "", example: r#"{"matrix":[[0,1,0,0],[1,0,1,0],[0,1,0,1],[0,0,1,0]],"target":1.618,"width":0.2,"degree":120,"state":[1,0,0,0]}"# },
    Op { name: "quantum_walk", group: "Operator algorithms", summary: "Coined and continuous-time walks with series fast-forwarding check", run: quantum_walk,
        ids: "AR-034", partial: "AR-035", example: r#"{"kind":"coined","steps":60}"# },
    Op { name: "quantum_sampling", group: "Operator algorithms", summary: "Gibbs and Metropolis sampling, rejection sampling and mean estimation", run: quantum_sampling,
        ids: "AR-037 AR-040 AR-049", partial: "AR-036 AR-039 AR-041", example: r#"{"method":"gibbs","hamiltonian":{"Z":1,"X":0.4},"beta":1.2,"shots":20000}"# },
    Op { name: "linear_solver", group: "Operator algorithms", summary: "Linear systems, PCA, recommendation, max-cut relaxation, differential equations and multigrid", run: linear_solver,
        ids: "", partial: "AR-042 AR-043 AR-044 AR-045 AR-046 AR-050", example: r#"{"problem":"solve","matrix":[[2,1],[1,3]],"b":[1,0]}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn block_encoding__unitary_with_operator_in_corner() {
        let r = ex("block_encoding");
        assert!(r.b_or("is_unitary", false) && r.f("block_error").unwrap() < 1e-9);
        for q in r.arr("qubitization").unwrap() { assert!((q.f("cosine_seen").unwrap() * r.f("alpha").unwrap() - q.f("eigenvalue").unwrap()).abs() < 1e-8); }
    }
    #[test]
    fn qsvt__phases_reproduce_the_polynomial() {
        let r = ex("qsvt");
        assert!(r.f("phase_fit_error").unwrap() < 1e-6 && r.f("approximation_error").unwrap() < 1e-4, "{r}");
        let p = call("qsvt", r#"{"coefficients":[0,0,0,1]}"#);
        assert!(p.f("phase_fit_error").unwrap() < 1e-6, "{p}");
    }
    #[test]
    fn imaginary_time__reaches_ground_state() {
        let r = ex("imaginary_time");
        assert!((r.f("energy").unwrap() - r.f("ground_energy_exact").unwrap()).abs() < 1e-4, "{r}");
        assert!(r.f("variational_energy").unwrap() - r.f("ground_energy_exact").unwrap() < 0.05, "{r}");
    }
    #[test]
    fn krylov__converges() { assert!(ex("krylov").f("error").unwrap() < 1e-2); }
    #[test]
    fn eigen_filter__isolates_eigenvector() { let r = ex("eigen_filter"); assert!(r.f("fidelity_with_target_eigenspace").unwrap() > 0.999, "{r}"); }
    #[test]
    fn quantum_walk__spreads_ballistically() {
        let r = ex("quantum_walk");
        assert!(r.f("standard_deviation").unwrap() > 3.0 * r.f("classical_standard_deviation").unwrap());
        let c = call("quantum_walk", r#"{"kind":"continuous","matrix":[[0,1,0],[1,0,1],[0,1,0]],"time":2.0}"#);
        assert!(c.f("series_error").unwrap() < 1e-6, "{c}");
    }
    #[test]
    fn quantum_sampling__matches_exact_values() {
        let r = ex("quantum_sampling");
        assert!((r.f("thermal_energy_exact").unwrap() - r.f("thermal_energy_sampled").unwrap()).abs() < 0.05);
        let m = call("quantum_sampling", r#"{"method":"mean","values":[0.1,0.3,0.5,0.3],"shots":100000}"#);
        assert!((m.f("quantum_estimate").unwrap() - 0.3).abs() < 0.01, "{m}");
        let rej = call("quantum_sampling", r#"{"method":"rejection","source":[0.5,0.5],"target":[0.9,0.1]}"#);
        assert!((rej.f("acceptance_probability").unwrap() - 0.5 / 0.9).abs() < 1e-9);
    }
    #[test]
    fn linear_solver__every_problem() {
        let s = ex("linear_solver");
        assert!(s.f("residual").unwrap() < 1e-9 && (s.floats("solution").unwrap()[0] - 0.6).abs() < 1e-9);
        let p = call("linear_solver", r#"{"problem":"pca","data":[[1,1],[2,2],[3,3]],"rank":1}"#);
        assert!((p.floats("explained_variance").unwrap()[0] - 1.0).abs() < 1e-9);
        let rec = call("linear_solver", r#"{"problem":"recommend","data":[[5,5,0],[5,5,5],[0,0,1]],"user":0,"rank":2}"#);
        assert_eq!(rec.uints("recommended_items").unwrap(), vec![2]);
        let cut = call("linear_solver", r#"{"problem":"maxcut_sdp","nodes":4,"edges":[[0,1],[1,2],[2,3],[3,0]]}"#);
        assert_eq!(cut.f("cut_value").unwrap(), 4.0);
        let ode = call("linear_solver", r#"{"problem":"ode","matrix":[[-1]],"x0":[1],"time":1}"#);
        assert!((ode.floats("solution").unwrap()[0] - (-1.0f64).exp()).abs() < 1e-9);
        let mg = call("linear_solver", r#"{"problem":"multigrid","rhs":[1,1,1,1,1,1,1]}"#);
        assert!(mg.floats("residual_history").unwrap().last().unwrap() < &1e-6);
    }
    /// rows: V2-108
    #[test]
    fn linear_solver__small_system_residual_fidelity_and_block_encoding_resources() {
        let s = call("linear_solver", r#"{"problem":"solve","matrix":[[3,1],[1,2]],"b":[1,0]}"#);
        let x = s.floats("solution").unwrap();
        assert!(s.f("residual").unwrap() < 1e-9);
        // Exact solution of [[3,1],[1,2]] x = [1,0] is [2/5, -1/5].
        let exact = [0.4f64, -0.2f64];
        let dot: f64 = x.iter().zip(exact).map(|(a, b)| a * b).sum();
        let nx: f64 = x.iter().map(|a| a * a).sum::<f64>().sqrt();
        let ne: f64 = exact.iter().map(|b| b * b).sum::<f64>().sqrt();
        let fidelity = (dot / (nx * ne)).powi(2);
        assert!(fidelity > 1.0 - 1e-12, "fidelity {fidelity}");
        // Resource estimate via LCU block encoding of the Hermitian matrix A = 2.5 II + 0.5 ZI + 1.0 XI.
        let be = call("block_encoding", r#"{"hamiltonian":{"I":2.5,"Z":0.5,"X":1.0}}"#);
        assert!(be.b_or("is_unitary", false));
        // Spectral norm of 2.5 I + 0.5 Z + 1.0 X is 2.5 + sqrt(1.25) ≈ 3.618.
        assert!(be.f("alpha").unwrap() >= 3.6 && be.f("block_error").unwrap() < 1e-9);
    }
}
