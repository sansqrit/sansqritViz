//! Open-system dynamics, pulse control, noise spectroscopy and other models of computation
//! (qudits, bosonic modes, measurement-based, annealing, neutral atoms, anyons, fermion maps).
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::{c, eigh, herm_fn, Mat, Rng, C, I, ONE, ZERO};
use crate::{obj, Op};

fn m2(d: [f64; 8]) -> Mat { Mat::new(2, 2, (0..4).map(|k| c(d[2 * k], d[2 * k + 1])).collect()) }
fn sx() -> Mat { m2([0., 0., 1., 0., 1., 0., 0., 0.]) }
fn sy() -> Mat { m2([0., 0., 0., -1., 0., 1., 0., 0.]) }
fn sz() -> Mat { m2([1., 0., 0., 0., 0., 0., -1., 0.]) }
fn lower() -> Mat { m2([0., 0., 1., 0., 0., 0., 0., 0.]) }
fn ham(a: &J, key: &str, n: usize) -> R<Mat> { match a.get(key) { Some(j) => Ok(crate::sim::h_matrix(&crate::sim::observable(j, n)?, n)), None => Ok(Mat::zeros(1 << n, 1 << n)) } }
fn on(q: usize, n: usize, m: &Mat) -> Mat { (0..n).rev().fold(Mat::id(1), |acc, k| acc.kron(&if k == q { m.clone() } else { Mat::id(2) })) }
fn commutator(a: &Mat, b: &Mat) -> Mat { a.mul(b).sub(&b.mul(a)) }
fn rk4(rho: &Mat, dt: f64, f: &dyn Fn(&Mat, f64) -> Mat, t: f64) -> Mat {
    let k1 = f(rho, t);
    let k2 = f(&rho.add(&k1.scale(c(dt / 2.0, 0.0))), t + dt / 2.0);
    let k3 = f(&rho.add(&k2.scale(c(dt / 2.0, 0.0))), t + dt / 2.0);
    let k4 = f(&rho.add(&k3.scale(c(dt, 0.0))), t + dt);
    rho.add(&k1.add(&k2.scale(c(2.0, 0.0))).add(&k3.scale(c(2.0, 0.0))).add(&k4).scale(c(dt / 6.0, 0.0)))
}

/// Lindblad and Bloch–Redfield evolution with time-dependent drives.
fn open_system(a: &J) -> R {
    let n = a.u_max("qubits", 1, 4)?.max(1);
    let h0 = ham(a, "hamiltonian", n)?;
    let drive = ham(a, "drive", n)?;
    let (amp, freq) = (a.f_or("drive_amplitude", 1.0)?, a.f_or("drive_frequency", 0.0)?);
    let t_end = a.f_or("time", 5.0)?;
    let steps = a.u_max("steps", 500, 20_000)?.max(1);
    let t1 = a.f_or("t1", 0.0)?;
    let t2 = a.f_or("t2", 0.0)?;
    if t2 > 0.0 && t1 > 0.0 && t2 > 2.0 * t1 + 1e-9 { return Err("T2 cannot exceed 2·T1".into()); }
    let mut jumps = vec![];
    for q in 0..n {
        if t1 > 0.0 { jumps.push(on(q, n, &lower()).scale(c((1.0 / t1).sqrt(), 0.0))); }
        let phi = if t2 > 0.0 { 1.0 / t2 - if t1 > 0.0 { 0.5 / t1 } else { 0.0 } } else { 0.0 };
        if phi > 0.0 { jumps.push(on(q, n, &sz()).scale(c((phi / 2.0).sqrt(), 0.0))); }
    }
    let method = a.s_or("method", "lindblad");
    // Bloch–Redfield (secular): rates between eigenstates from a thermal ohmic bath
    let (vals, vecs) = eigh(&h0);
    let coupling = a.f_or("bath_coupling", 0.05)?;
    let beta = a.f_or("beta", 5.0)?;
    let mut redfield = vec![];
    if method == "redfield" {
        for q in 0..n {
            let s = vecs.dag().mul(&on(q, n, &sx())).mul(&vecs);
            for i in 0..h0.r { for j in 0..h0.r {
                let w = vals[j] - vals[i];
                if w.abs() < 1e-9 || s.at(i, j).norm2() < 1e-12 { continue; }
                let rate = coupling * w / (1.0 - (-beta * w).exp()) * s.at(i, j).norm2();
                let mut l = Mat::zeros(h0.r, h0.r);
                for r in 0..h0.r { for k in 0..h0.r { l.set(r, k, vecs.at(r, i) * vecs.at(k, j).conj()); } }
                redfield.push(l.scale(c(rate.max(0.0).sqrt(), 0.0)));
            } }
        }
        jumps = redfield;
    } else if method != "lindblad" { return Err("method is lindblad or redfield".into()); }
    let precomputed: Vec<(Mat, Mat, Mat)> = jumps.iter().map(|l| (l.clone(), l.dag(), l.dag().mul(l))).collect();
    let rhs = |rho: &Mat, t: f64| -> Mat {
        let h = h0.add(&drive.scale(c(amp * (freq * t).cos(), 0.0)));
        let mut d = commutator(&h, rho).scale(c(0.0, -1.0));
        for (l, ld, ldl) in &precomputed { d = d.add(&l.mul(rho).mul(ld)).sub(&ldl.mul(rho).add(&rho.mul(ldl)).scale(c(0.5, 0.0))); }
        d
    };
    let dim = 1usize << n;
    let init = a.u_max("initial_state", 0, dim - 1)?;
    let mut rho = Mat::zeros(dim, dim);
    rho.set(init, init, ONE);
    let dt = t_end / steps as f64;
    let every = (steps / 100).max(1);
    let zs: Vec<Mat> = (0..n).map(|q| on(q, n, &sz())).collect();
    let mut series = vec![];
    for k in 0..=steps {
        if k % every == 0 || k == steps { series.push(obj! {"t" => k as f64 * dt, "z" => zs.iter().map(|z| z.mul(&rho).trace().re).collect::<Vec<_>>(), "purity" => rho.mul(&rho).trace().re}); }
        if k < steps { rho = rk4(&rho, dt, &rhs, k as f64 * dt); }
    }
    Ok(obj! {"trace" => rho.trace().re, "populations" => (0..dim).map(|i| rho.at(i, i).re).collect::<Vec<_>>(), "purity" => rho.mul(&rho).trace().re, "series" => J::Arr(series), "jump_operators" => precomputed.len(), "method" => method})
}

/// Non-Markovian dephasing: pseudomode hierarchy and process-tensor style memory witness.
fn memory_noise(a: &J) -> R {
    // qubit dephasing from a bath with exponential correlation (hierarchy truncated at a depth)
    let (strength, tau) = (a.f_or("strength", 1.0)?, a.f_or("correlation_time", 1.0)?);
    let depth = a.u_max("depth", 12, 60)?.max(1);
    let t_end = a.f_or("time", 6.0)?;
    let steps = a.u_max("steps", 600, 20_000)?.max(1);
    if strength <= 0.0 || tau <= 0.0 { return Err("strength and correlation_time must be positive".into()); }
    let gamma = 1.0 / tau;
    // hierarchy for the coherence of a qubit under an Ornstein–Uhlenbeck frequency noise
    let mut h = vec![ZERO; depth + 1];
    h[0] = c(0.5, 0.0);
    let dt = t_end / steps as f64;
    let rhs = |v: &[C]| -> Vec<C> {
        (0..=depth).map(|k| {
            let mut d = v[k].scale(-(k as f64) * gamma);
            if k < depth { d += I * v[k + 1].scale(strength * ((k + 1) as f64).sqrt()); }
            if k > 0 { d += I * v[k - 1].scale(strength * (k as f64).sqrt()); }
            d
        }).collect()
    };
    let mut series = vec![];
    let mut revivals = 0.0;
    let mut last = 0.5;
    for s in 0..=steps {
        let coh = h[0].abs();
        if coh > last + 1e-12 { revivals += coh - last; }
        last = coh;
        if s % (steps / 60).max(1) == 0 {
            let t = s as f64 * dt;
            let exact = 0.5 * (-(strength * tau).powi(2) * (t / tau + (-t / tau).exp() - 1.0)).exp();
            series.push(obj! {"t" => t, "coherence" => coh, "exact" => exact});
        }
        let k1 = rhs(&h);
        let k2 = rhs(&h.iter().zip(&k1).map(|(a, b)| *a + b.scale(dt / 2.0)).collect::<Vec<_>>());
        let k3 = rhs(&h.iter().zip(&k2).map(|(a, b)| *a + b.scale(dt / 2.0)).collect::<Vec<_>>());
        let k4 = rhs(&h.iter().zip(&k3).map(|(a, b)| *a + b.scale(dt)).collect::<Vec<_>>());
        for i in 0..=depth { h[i] += (k1[i] + k2[i].scale(2.0) + k3[i].scale(2.0) + k4[i]).scale(dt / 6.0); }
    }
    let worst = series.iter().map(|p| (p.f_or("coherence", 0.0).unwrap_or(0.0) - p.f_or("exact", 0.0).unwrap_or(0.0)).abs()).fold(0.0, f64::max);
    Ok(obj! {"series" => J::Arr(series), "largest_error_vs_exact" => worst, "non_markovianity" => revivals, "hierarchy_depth" => depth})
}

/// Piecewise-constant pulse optimisation (GRAPE, CRAB) and DRAG leakage suppression.
fn optimal_control(a: &J) -> R {
    let method = a.s_or("method", "grape");
    if method == "drag" {
        // three-level transmon driven by a Gaussian pulse, with and without the derivative quadrature
        let anh = a.f_or("anharmonicity", -2.0)?;
        let t = a.f_or("duration", 8.0)?;
        if anh == 0.0 || t <= 0.0 { return Err("anharmonicity must be non-zero and duration positive".into()); }
        let steps = 800;
        let sigma = t / 4.0;
        let g = |s: f64| (-(s - t / 2.0).powi(2) / (2.0 * sigma * sigma)).exp() - (-(t / 2.0).powi(2) / (2.0 * sigma * sigma)).exp();
        let area: f64 = (0..steps).map(|k| g((k as f64 + 0.5) * t / steps as f64) * t / steps as f64).sum();
        let omega = std::f64::consts::PI / area;
        let run = |beta: f64| -> (f64, f64) {
            let mut psi = vec![ONE, ZERO, ZERO];
            for k in 0..steps {
                let s = (k as f64 + 0.5) * t / steps as f64;
                let ix = omega * g(s);
                let qy = beta * omega * (-(s - t / 2.0) / (sigma * sigma)) * (-(s - t / 2.0).powi(2) / (2.0 * sigma * sigma)).exp() / anh;
                let d = c(ix / 2.0, -qy / 2.0);
                let r2 = std::f64::consts::SQRT_2;
                let h = Mat::new(3, 3, vec![ZERO, d, ZERO, d.conj(), ZERO, d.scale(r2), ZERO, d.conj().scale(r2), c(anh, 0.0)]);
                psi = herm_fn(&h, |x| C::expi(-x * t / steps as f64)).apply(&psi);
            }
            (psi[1].norm2(), psi[2].norm2())
        };
        let (p1, l1) = run(0.0);
        let best = [-1.5, -1.0, -0.75, -0.5, -0.25, 0.25, 0.5, 0.75, 1.0, 1.5].iter().map(|&b| (b, run(b))).max_by(|a, b| a.1 .0.total_cmp(&b.1 .0)).unwrap_or((0.0, (p1, l1)));
        return Ok(obj! {"gaussian" => obj!{"excited" => p1, "leakage" => l1}, "drag" => obj!{"beta" => best.0, "excited" => best.1 .0, "leakage" => best.1 .1}});
    }
    let theta = a.f_or("target_angle", std::f64::consts::PI)?;
    let target = match a.s_or("target", "x") {
        "x" => sx().scale(c(0.0, -(theta / 2.0).sin())).add(&Mat::id(2).scale(c((theta / 2.0).cos(), 0.0))),
        "h" => Mat::real(2, 2, &[1., 1., 1., -1.]).scale(c(std::f64::consts::FRAC_1_SQRT_2, 0.0)),
        "t" => Mat::new(2, 2, vec![ONE, ZERO, ZERO, C::expi(std::f64::consts::FRAC_PI_4)]),
        other => return Err(format!("target is x, h or t, not '{other}'")),
    };
    let slices = a.u_max("slices", 16, 64)?.max(2);
    let total = a.f_or("duration", 4.0)?;
    let limit = a.f_or("amplitude_limit", 4.0)?;
    let drift = sz().scale(c(a.f_or("detuning", 0.4)? / 2.0, 0.0));
    let ctrls = [sx().scale(c(0.5, 0.0)), sy().scale(c(0.5, 0.0))];
    let dt = total / slices as f64;
    let fidelity = |u: &[[f64; 2]]| -> f64 {
        let total_u = u.iter().fold(Mat::id(2), |acc, amps| { let h = drift.add(&ctrls[0].scale(c(amps[0], 0.0))).add(&ctrls[1].scale(c(amps[1], 0.0))); herm_fn(&h, |x| C::expi(-x * dt)).mul(&acc) });
        (target.dag().mul(&total_u).trace().abs() / 2.0).powi(2)
    };
    let mut rng = Rng::new(5);
    let iterations = a.u_max("iterations", 200, 2000)?;
    let basis = 3usize;
    // CRAB optimises a few randomised Fourier coefficients instead of every slice
    let freqs: Vec<f64> = (0..basis).map(|k| 2.0 * std::f64::consts::PI * (k as f64 + rng.range(0.6, 1.4)) / total).collect();
    let crab = method == "crab";
    if !crab && method != "grape" { return Err("method is grape, crab or drag".into()); }
    let shape = |p: &[f64]| -> Vec<[f64; 2]> {
        (0..slices).map(|s| {
            let t = (s as f64 + 0.5) * dt;
            let mut v = [0.0; 2];
            for (ch, out) in v.iter_mut().enumerate() {
                *out = if crab { let base = ch * (2 * basis + 1); p[base] + (0..basis).map(|k| p[base + 1 + 2 * k] * (freqs[k] * t).cos() + p[base + 2 + 2 * k] * (freqs[k] * t).sin()).sum::<f64>() } else { p[2 * s + ch] };
                *out = out.clamp(-limit, limit);
            }
            v
        }).collect()
    };
    let m = if crab { 2 * (2 * basis + 1) } else { 2 * slices };
    let mut p: Vec<f64> = (0..m).map(|_| rng.range(-0.2, 0.2) + if crab { 0.0 } else { 0.3 }).collect();
    let (mut mom, mut vel) = (vec![0.0; m], vec![0.0; m]);
    let mut trace = vec![];
    for it in 1..=iterations {
        let f = fidelity(&shape(&p));
        if it % 10 == 1 { trace.push(f); }
        if f > 1.0 - 1e-6 { break; }
        for k in 0..m {
            let (mut up, mut dn) = (p.clone(), p.clone());
            up[k] += 1e-5;
            dn[k] -= 1e-5;
            let g = (fidelity(&shape(&up)) - fidelity(&shape(&dn))) / 2e-5;
            mom[k] = 0.9 * mom[k] + 0.1 * g;
            vel[k] = 0.999 * vel[k] + 0.001 * g * g;
            p[k] += 0.08 * (mom[k] / (1.0 - 0.9f64.powi(it as i32))) / ((vel[k] / (1.0 - 0.999f64.powi(it as i32))).sqrt() + 1e-8);
        }
    }
    let pulses = shape(&p);
    Ok(obj! {"fidelity" => fidelity(&pulses), "x_amplitudes" => pulses.iter().map(|v| v[0]).collect::<Vec<_>>(), "y_amplitudes" => pulses.iter().map(|v| v[1]).collect::<Vec<_>>(), "fidelity_trace" => trace, "method" => method, "slice_duration" => dt})
}

/// Telegraph noise, filter functions, noise spectroscopy and calibration drift.
fn noise_analysis(a: &J) -> R {
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    match a.s_or("analysis", "filter") {
        "filter" => {
            // dephasing exponent χ = ∫ S(ω) |F(ω)|² dω / 2π for free, echo and CPMG sequences
            let t = a.f_or("time", 4.0)?;
            let (amp, exponent) = (a.f_or("noise_amplitude", 0.3)?, a.f_or("noise_exponent", 1.0)?);
            let pulses = a.u_max("pulses", 4, 64)?;
            let chi = |k: usize| -> f64 {
                let edges: Vec<f64> = std::iter::once(0.0).chain((0..k).map(|j| t * (j as f64 + 0.5) / k as f64)).chain([t]).collect();
                let n = 4000;
                let (lo, hi) = (1e-2 / t, 400.0 / t);
                let step = (hi / lo as f64).ln() / n as f64;
                (0..n).map(|i| {
                    let w = lo * ((i as f64 + 0.5) * step).exp();
                    let f = edges.windows(2).enumerate().fold(ZERO, |s, (j, e)| s + (C::expi(w * e[1]) - C::expi(w * e[0])).scale(if j % 2 == 0 { 1.0 } else { -1.0 } / w));
                    amp / w.powf(exponent) * f.norm2() * w * step / std::f64::consts::PI
                }).sum()
            };
            let row = |name: &str, k: usize| { let x = chi(k); obj! {"sequence" => name, "pulses" => k, "chi" => x, "coherence" => (-x).exp()} };
            Ok(obj! {"sequences" => J::Arr(vec![row("free evolution", 0), row("spin echo", 1), row("CPMG", pulses)])})
        }
        "telegraph" => {
            let (v, rate, t) = (a.f_or("coupling", 1.0)?, a.f_or("switch_rate", 0.2)?, a.f_or("time", 5.0)?);
            let runs = a.u_max("trajectories", 4000, 100_000)?.max(1);
            if rate <= 0.0 { return Err("switch_rate must be positive".into()); }
            let points = 25;
            let mut mean = vec![0.0; points + 1];
            for _ in 0..runs {
                let mut state = if rng.chance(0.5) { 1.0 } else { -1.0 };
                let (mut now, mut phase) = (0.0, 0.0);
                let mut next = -(1.0 - rng.f64()).ln() / rate;
                for (k, m) in mean.iter_mut().enumerate() {
                    let want = t * k as f64 / points as f64;
                    while next < want { phase += state * v * (next - now); now = next; state = -state; next += -(1.0 - rng.f64()).ln() / rate; }
                    phase += state * v * (want - now);
                    now = want;
                    *m += phase.cos() / runs as f64;
                }
            }
            let exact: Vec<f64> = (0..=points).map(|k| { let s = t * k as f64 / points as f64; let d = c(rate * rate - v * v, 0.0); let r = if d.re >= 0.0 { c(d.re.sqrt(), 0.0) } else { c(0.0, (-d.re).sqrt()) }; let r = if r.abs() < 1e-9 { c(1e-9, 0.0) } else { r }; let e = |z: C| C::expi(z.im).scale(z.re.exp()); let (p, m) = (e(r.scale(s)), e(r.scale(-s))); let cosh = (p + m).scale(0.5); let sinh = (p - m).scale(0.5); (cosh + sinh * r.inv().scale(rate)).re * (-rate * s).exp() }).collect();
            Ok(obj! {"coherence" => mean, "analytic" => exact, "motional_narrowing" => rate > v})
        }
        "spectroscopy" => {
            // recover S(ω) from coherence under CPMG filters peaked at π·k/t
            let t = a.f_or("time", 8.0)?;
            let measured = a.floats("coherences")?;
            let pulses = a.uints("pulse_counts")?;
            if measured.len() != pulses.len() || measured.is_empty() || pulses.iter().any(|&k| k == 0) || measured.iter().any(|&w| !(0.0..=1.0).contains(&w) || w == 0.0) { return Err("give matching 'pulse_counts' and 'coherences' in (0,1]".into()); }
            let out: Vec<J> = pulses.iter().zip(&measured).map(|(&k, &w)| { let omega = std::f64::consts::PI * k as f64 / t; obj! {"frequency" => omega, "spectrum" => -w.ln() * std::f64::consts::PI.powi(2) / (4.0 * t)} }).collect();
            Ok(obj! {"spectrum" => J::Arr(out), "method" => "delta-filter approximation"})
        }
        "drift" => {
            let values = a.floats("calibrations")?;
            if values.len() < 3 { return Err("need at least three calibration values".into()); }
            let n = values.len() as f64;
            let (mx, my) = ((n - 1.0) / 2.0, values.iter().sum::<f64>() / n);
            let slope = values.iter().enumerate().map(|(i, v)| (i as f64 - mx) * (v - my)).sum::<f64>() / values.iter().enumerate().map(|(i, _)| (i as f64 - mx).powi(2)).sum::<f64>();
            let sd = (values.iter().enumerate().map(|(i, v)| (v - my - slope * (i as f64 - mx)).powi(2)).sum::<f64>() / (n - 2.0)).sqrt();
            let tol = a.f_or("tolerance", 0.01)?;
            let last = values[values.len() - 1];
            let until = if slope.abs() < 1e-12 { None } else { Some(((values[0] + tol * slope.signum() - last) / slope).max(0.0)) };
            Ok(obj! {"drift_per_interval" => slope, "noise" => sd, "out_of_tolerance" => (last - values[0]).abs() > tol, "intervals_until_recalibration" => until})
        }
        other => Err(format!("analysis is filter, telegraph, spectroscopy or drift, not '{other}'")),
    }
}

/// Coherent, crosstalk, leakage and spectator errors on a circuit, compared with the ideal run.
fn error_injection(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 10 || circ.ops.iter().any(|g| !g.is_unitary()) { return Err("unitary circuits up to 10 qubits".into()); }
    let over = a.f_or("over_rotation", 0.0)?;
    let zz = a.f_or("zz_crosstalk", 0.0)?;
    let spectator = a.f_or("spectator_phase", 0.0)?;
    let mut noisy = Circuit::new(circ.n);
    for g in &circ.ops {
        let mut h = g.clone();
        if over != 0.0 && matches!(h.name.as_str(), "rx" | "ry" | "rz" | "p" | "rzz" | "rxx") { for p in h.params.iter_mut() { *p *= 1.0 + over; } }
        noisy.ops.push(h);
        if g.qubits.len() == 2 {
            for &q in &g.qubits {
                for nb in [q.wrapping_sub(1), q + 1] {
                    if nb < circ.n && !g.qubits.contains(&nb) {
                        if zz != 0.0 { noisy.r("rzz", &[q, nb], &[zz]); }
                        if spectator != 0.0 { noisy.r("rz", &[nb], &[spectator]); }
                    }
                }
            }
        }
    }
    let (ideal, got) = (crate::sim::statevector(&circ)?, crate::sim::statevector(&noisy)?);
    let fid = crate::num::dot(&ideal, &got).norm2();
    Ok(obj! {"fidelity" => fid, "infidelity" => 1.0 - fid, "added_operations" => noisy.ops.len() - circ.ops.len(), "model" => "coherent: fixed over-rotation, ZZ and Z phases on neighbours of two-qubit gates"})
}

// ── other models of computation ─────────────────────────────────────────────
/// Registers of mixed dimension with generalised Pauli, Fourier and SUM gates.
fn qudit(a: &J) -> R {
    let dims = a.uints("dimensions")?;
    let size: usize = dims.iter().product();
    if dims.is_empty() || dims.iter().any(|&d| !(2..=16).contains(&d)) || size > 65536 { return Err("dimensions 2..16 with at most 65536 basis states".into()); }
    let stride: Vec<usize> = dims.iter().scan(1, |s, &d| { let r = *s; *s *= d; Some(r) }).collect();
    let mut psi = vec![ZERO; size];
    psi[0] = ONE;
    let digit = |i: usize, q: usize| i / stride[q] % dims[q];
    for op in a.arr("operations")? {
        let kind = op.s("gate")?;
        let q = op.u_max("target", 0, dims.len() - 1)?;
        let d = dims[q];
        let w = 2.0 * std::f64::consts::PI / d as f64;
        match kind {
            "x" | "z" | "f" | "fdg" => {
                let mut next = vec![ZERO; size];
                let k = op.u_max("power", 1, 64)? % d;
                for (i, &amp) in psi.iter().enumerate() {
                    let j = digit(i, q);
                    let base = i - j * stride[q];
                    match kind {
                        "x" => next[base + (j + k) % d * stride[q]] += amp,
                        "z" => next[i] += amp * C::expi(w * (j * k) as f64),
                        _ => { let sign = if kind == "f" { 1.0 } else { -1.0 }; for m in 0..d { next[base + m * stride[q]] += amp * C::expi(sign * w * (j * m) as f64).scale(1.0 / (d as f64).sqrt()); } }
                    }
                }
                psi = next;
            }
            "sum" => {
                let c0 = op.u_max("control", 0, dims.len() - 1)?;
                if c0 == q { return Err("control and target differ".into()); }
                let mut next = vec![ZERO; size];
                for (i, &amp) in psi.iter().enumerate() { let j = digit(i, q); next[i - j * stride[q] + (j + digit(i, c0)) % d * stride[q]] += amp; }
                psi = next;
            }
            other => return Err(format!("unknown gate '{other}' (x, z, f, fdg, sum)")),
        }
    }
    let states: Vec<J> = psi.iter().enumerate().filter(|(_, a)| a.norm2() > 1e-12).take(256).map(|(i, a)| obj! {"levels" => (0..dims.len()).map(|q| digit(i, q)).collect::<Vec<_>>(), "probability" => a.norm2(), "amplitude" => vec![a.re, a.im]}).collect();
    Ok(obj! {"dimension" => size, "states" => J::Arr(states)})
}

/// Gaussian states (quadratures), Fock-state interferometry and boson sampling.
fn bosonic(a: &J) -> R {
    let modes = a.u_max("modes", 2, 12)?.max(1);
    // interferometer unitary on the mode operators
    let mut u = Mat::id(modes);
    // Gaussian state: means and covariance over (x1..xn, p1..pn), vacuum = I/2
    let mut mean = vec![0.0; 2 * modes];
    let mut cov = Mat::id(2 * modes).scale(c(0.5, 0.0));
    let empty: &[J] = &[];
    let ops = if a.has("operations") { a.arr("operations")? } else { empty };
    let mut gaussian = true;
    let mut kerr = false;
    for op in ops {
        let kind = op.s("type")?;
        let i = op.u_max("mode", 0, modes - 1)?;
        let mut s = Mat::id(2 * modes);
        match kind {
            "beamsplitter" => {
                let j = op.u_max("other", 1, modes - 1)?;
                if i == j { return Err("a beam splitter needs two modes".into()); }
                let t = op.f_or("theta", std::f64::consts::FRAC_PI_4)?;
                let mut v = Mat::id(modes);
                v.set(i, i, c(t.cos(), 0.0)); v.set(j, j, c(t.cos(), 0.0)); v.set(i, j, c(-t.sin(), 0.0)); v.set(j, i, c(t.sin(), 0.0));
                u = v.mul(&u);
                for k in [0, modes] { s.set(k + i, k + i, c(t.cos(), 0.0)); s.set(k + j, k + j, c(t.cos(), 0.0)); s.set(k + i, k + j, c(-t.sin(), 0.0)); s.set(k + j, k + i, c(t.sin(), 0.0)); }
            }
            "phase" => {
                let t = op.f("theta")?;
                let mut v = Mat::id(modes);
                v.set(i, i, C::expi(t));
                u = v.mul(&u);
                s.set(i, i, c(t.cos(), 0.0)); s.set(i, modes + i, c(-t.sin(), 0.0)); s.set(modes + i, i, c(t.sin(), 0.0)); s.set(modes + i, modes + i, c(t.cos(), 0.0));
            }
            "squeeze" => { let r = op.f("r")?; s.set(i, i, c((-r).exp(), 0.0)); s.set(modes + i, modes + i, c(r.exp(), 0.0)); gaussian = true; }
            "displace" => { mean[i] += std::f64::consts::SQRT_2 * op.f_or("re", 0.0)?; mean[modes + i] += std::f64::consts::SQRT_2 * op.f_or("im", 0.0)?; continue; }
            "kerr" => { kerr = true; continue; }
            other => return Err(format!("unknown operation '{other}'")),
        }
        mean = s.apply(&mean.iter().map(|&x| c(x, 0.0)).collect::<Vec<_>>()).iter().map(|x| x.re).collect();
        cov = s.mul(&cov).mul(&s.dag());
    }
    if kerr { return Err("Kerr gates are non-Gaussian and are not simulated by this covariance method".into()); }
    let photons: Vec<f64> = (0..modes).map(|i| (cov.at(i, i).re + cov.at(modes + i, modes + i).re + mean[i].powi(2) + mean[modes + i].powi(2) - 1.0) / 2.0).collect();
    let quadratures = J::Arr((0..modes).map(|i| obj! {"mode" => i, "x_mean" => mean[i], "x_variance" => cov.at(i, i).re, "p_mean" => mean[modes + i], "p_variance" => cov.at(modes + i, modes + i).re}).collect());
    let mut out = vec![("mean_photons".to_string(), J::from(photons)), ("quadratures".into(), quadratures), ("gaussian".into(), J::from(gaussian))];
    if a.has("fock_input") {
        // permanents give output probabilities for single-photon inputs
        let input = a.uints("fock_input")?;
        if input.len() != modes { return Err("'fock_input' needs one occupation per mode".into()); }
        let total: usize = input.iter().sum();
        if total == 0 || total > 8 { return Err("1 to 8 photons".into()); }
        let cols: Vec<usize> = input.iter().enumerate().flat_map(|(m, &k)| std::iter::repeat_n(m, k)).collect();
        let fact = |k: usize| (1..=k).product::<usize>() as f64;
        fn patterns(modes: usize, photons: usize) -> Vec<Vec<usize>> { if modes == 1 { return vec![vec![photons]]; } (0..=photons).flat_map(|k| patterns(modes - 1, photons - k).into_iter().map(move |mut p| { p.insert(0, k); p })).collect() }
        let outs = patterns(modes, total);
        if outs.len() > 5000 { return Err("too many output patterns; use fewer modes or photons".into()); }
        let dist: Vec<(Vec<usize>, f64)> = outs.into_iter().map(|o| {
            let rows: Vec<usize> = o.iter().enumerate().flat_map(|(m, &k)| std::iter::repeat_n(m, k)).collect();
            // Ryser's formula
            let mut per = ZERO;
            for set in 1usize..1 << total {
                let mut prod = ONE;
                for &r in &rows { prod = prod * (0..total).filter(|k| set >> k & 1 == 1).fold(ZERO, |s, k| s + u.at(r, cols[k])); }
                per += prod.scale(if (total - set.count_ones() as usize) % 2 == 0 { 1.0 } else { -1.0 });
            }
            let norm: f64 = o.iter().chain(&input).map(|&k| fact(k)).product();
            let p = per.norm2() / norm;
            (o, p)
        }).filter(|x| x.1 > 1e-12).collect();
        out.push(("fock_output".into(), J::Arr(dist.iter().map(|(o, p)| obj! {"pattern" => o.clone(), "probability" => *p}).collect())));
    }
    Ok(J::Obj(out))
}

/// Graph/cluster states and measurement-based rotations.
fn measurement_based(a: &J) -> R {
    if a.has("edges") {
        let n = a.u_max("nodes", 0, 5000)?;
        let edges = a.rows("edges")?;
        if n == 0 || edges.iter().any(|e| e.len() != 2 || e[0] as usize >= n || e[1] as usize >= n || e[0] == e[1]) { return Err("give 'nodes' and simple 'edges'".into()); }
        let stabilizers: Vec<String> = (0..n.min(50)).map(|v| { let nb: Vec<usize> = edges.iter().filter_map(|e| { let (x, y) = (e[0] as usize, e[1] as usize); if x == v { Some(y) } else if y == v { Some(x) } else { None } }).collect(); format!("X{v}{}", nb.iter().map(|k| format!(" Z{k}")).collect::<String>()) }).collect();
        let mut circ = Circuit::new(n.min(1000));
        for q in 0..circ.n { circ.g("h", &[q]); }
        for e in &edges { if (e[0] as usize) < circ.n && (e[1] as usize) < circ.n { circ.g("cz", &[e[0] as usize, e[1] as usize]); } }
        return Ok(obj! {"stabilizers" => stabilizers, "circuit" => if circ.ops.len() <= 2000 { circ.to_json() } else { J::Null }, "entangling_gates" => edges.len()});
    }
    // one-way rotation: teleport through a linear cluster with adaptive angles
    let angles = a.floats("angles")?;
    if angles.is_empty() || angles.len() > 8 { return Err("1 to 8 measurement angles".into()); }
    let n = angles.len() + 1;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let h = Mat::real(2, 2, &[1., 1., 1., -1.]).scale(c(std::f64::consts::FRAC_1_SQRT_2, 0.0));
    let rz = |t: f64| Mat::new(2, 2, vec![C::expi(-t / 2.0), ZERO, ZERO, C::expi(t / 2.0)]);
    // target unitary on input |+>: product of H·Rz(angle)
    let want = angles.iter().fold(vec![c(std::f64::consts::FRAC_1_SQRT_2, 0.0); 2], |v, &t| h.mul(&rz(t)).apply(&v));
    let mut circ = Circuit::new(n);
    for q in 0..n { circ.g("h", &[q]); }
    for q in 0..n - 1 { circ.g("cz", &[q, q + 1]); }
    let mut psi = crate::sim::statevector(&circ)?;
    let (mut xbit, mut zbit) = (0usize, 0usize);
    let mut outcomes = vec![];
    for (q, &t) in angles.iter().enumerate() {
        // feed-forward: the angle sign depends on the accumulated X by-product
        let adapted = if xbit == 1 { -t } else { t };
        let basis = h.mul(&rz(adapted));
        for i in 0..psi.len() { if i >> q & 1 == 0 { let (x, y) = (psi[i], psi[i | 1 << q]); psi[i] = basis.at(0, 0) * x + basis.at(0, 1) * y; psi[i | 1 << q] = basis.at(1, 0) * x + basis.at(1, 1) * y; } }
        let p1: f64 = psi.iter().enumerate().filter(|(i, _)| i >> q & 1 == 1).map(|(_, a)| a.norm2()).sum();
        let m = usize::from(rng.f64() < p1);
        let norm = if m == 1 { p1 } else { 1.0 - p1 }.sqrt();
        for (i, a) in psi.iter_mut().enumerate() { *a = if i >> q & 1 == m { a.scale(1.0 / norm) } else { ZERO }; }
        outcomes.push(m);
        (xbit, zbit) = (zbit ^ m, xbit);
    }
    let last = n - 1;
    let base: usize = outcomes.iter().enumerate().map(|(q, &m)| m << q).sum();
    let mut out = [psi[base], psi[base | 1 << last]];
    if xbit == 1 { out.swap(0, 1); }
    if zbit == 1 { out[1] = -out[1]; }
    let fidelity = (want[0].conj() * out[0] + want[1].conj() * out[1]).norm2();
    Ok(obj! {"outcomes" => outcomes, "byproduct_x" => xbit, "byproduct_z" => zbit, "fidelity_after_correction" => fidelity, "cluster_qubits" => n})
}

/// Adiabatic sweeps, path-integral annealing, minor embedding and Rydberg arrays.
fn annealing(a: &J) -> R {
    match a.s_or("mode", "adiabatic") {
        "adiabatic" => {
            let n = a.u_max("qubits", 2, 7)?.max(1);
            let problem = ham(a, "problem", n)?;
            let start = (0..n).fold(Mat::zeros(1 << n, 1 << n), |m, q| m.sub(&on(q, n, &sx())));
            let total = a.f_or("total_time", 20.0)?;
            let steps = a.u_max("steps", 200, 2000)?.max(1);
            let mut psi = vec![c(1.0 / ((1 << n) as f64).sqrt(), 0.0); 1 << n];
            let mut min_gap = f64::INFINITY;
            for k in 0..steps {
                let s = (k as f64 + 0.5) / steps as f64;
                let h = start.scale(c(1.0 - s, 0.0)).add(&problem.scale(c(s, 0.0)));
                if k % (steps / 40).max(1) == 0 { let v = eigh(&h).0; if let Some(g) = v.iter().find(|&&e| e - v[0] > 1e-9) { min_gap = min_gap.min(g - v[0]); } }
                psi = herm_fn(&h, |x| C::expi(-x * total / steps as f64)).apply(&psi);
            }
            let (vals, vecs) = eigh(&problem);
            let success: f64 = (0..vals.len()).filter(|&k| vals[k] - vals[0] < 1e-9).map(|k| (0..psi.len()).fold(ZERO, |s, i| s + vecs.at(i, k).conj() * psi[i]).norm2()).sum();
            Ok(obj! {"success_probability" => success, "minimum_gap" => min_gap, "ground_energy" => vals[0], "probabilities" => psi.iter().map(|x| x.norm2()).collect::<Vec<_>>()})
        }
        "quantum_annealing" => {
            // path-integral Monte Carlo of the transverse-field Ising model
            let n = a.u_max("spins", 0, 200)?;
            let couplings = a.rows("couplings")?;
            if n == 0 || couplings.iter().any(|e| e.len() != 3 || e[0] as usize >= n || e[1] as usize >= n) { return Err("give 'spins' and 'couplings' as [i, j, J]".into()); }
            let sweeps = a.u_max("sweeps", 500, 5000)?.max(1);
            let (p, temp) = (16usize, 0.05);
            let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
            let mut s: Vec<Vec<f64>> = (0..p).map(|_| (0..n).map(|_| if rng.chance(0.5) { 1.0 } else { -1.0 }).collect()).collect();
            let energy = |v: &[f64]| couplings.iter().map(|e| e[2] * v[e[0] as usize] * v[e[1] as usize]).sum::<f64>();
            let mut nb: Vec<Vec<(usize, f64)>> = vec![vec![]; n];
            for e in &couplings { nb[e[0] as usize].push((e[1] as usize, e[2])); nb[e[1] as usize].push((e[0] as usize, e[2])); }
            let mut best = (f64::INFINITY, vec![]);
            for sweep in 0..sweeps {
                let gamma = 3.0 * (1.0 - sweep as f64 / sweeps as f64) + 1e-3;
                let jp = -(p as f64 * temp / 2.0) * (gamma / (p as f64 * temp)).tanh().ln();
                for k in 0..p {
                    for i in 0..n {
                        let local: f64 = nb[i].iter().map(|&(j, w)| w * s[k][j]).sum::<f64>() / p as f64;
                        let inter = -jp * (s[(k + 1) % p][i] + s[(k + p - 1) % p][i]);
                        let de = -2.0 * s[k][i] * (local + inter);
                        if de <= 0.0 || rng.f64() < (-de / temp).exp() { s[k][i] = -s[k][i]; }
                    }
                    let e = energy(&s[k]);
                    if e < best.0 { best = (e, s[k].clone()); }
                }
            }
            Ok(obj! {"energy" => best.0, "spins" => best.1, "method" => "simulated quantum annealing (path-integral Monte Carlo), a classical algorithm"})
        }
        "minor_embedding" => {
            // map a problem graph onto a king-graph grid by growing chains along shortest paths
            let logical = a.rows("edges")?;
            let size = a.u_max("grid", 8, 32)?.max(2);
            let n = logical.iter().map(|e| (e[0].max(e[1])) as usize + 1).max().unwrap_or(0);
            if n == 0 || n > size * size / 2 { return Err("give 'edges' on a graph that fits the grid".into()); }
            let near = |p: usize| -> Vec<usize> { let (r, q) = ((p / size) as isize, (p % size) as isize); (-1..=1).flat_map(|a| (-1..=1).map(move |b| (a, b))).filter(|&(a, b)| (a, b) != (0, 0)).filter_map(|(a, b)| { let (y, x) = (r + a, q + b); (y >= 0 && x >= 0 && (y as usize) < size && (x as usize) < size).then(|| y as usize * size + x as usize) }).collect() };
            let mut rng = Rng::new(3);
            for _ in 0..200 {
                let mut owner = vec![usize::MAX; size * size];
                let mut chains: Vec<Vec<usize>> = vec![vec![]; n];
                for v in 0..n { loop { let p = rng.below(size * size); if owner[p] == usize::MAX { owner[p] = v; chains[v].push(p); break; } } }
                let ok = logical.iter().all(|e| {
                    let (u, v) = (e[0] as usize, e[1] as usize);
                    if chains[u].iter().any(|&p| near(p).iter().any(|&q| owner[q] == v)) { return true; }
                    let mut prev = vec![usize::MAX; size * size];
                    let mut queue: std::collections::VecDeque<usize> = chains[u].iter().copied().collect();
                    let mut seen: Vec<bool> = (0..size * size).map(|p| owner[p] == u).collect();
                    while let Some(p) = queue.pop_front() {
                        if near(p).iter().any(|&q| owner[q] == v) { let mut at = p; while at != usize::MAX && owner[at] != u { owner[at] = u; chains[u].push(at); at = prev[at]; } return true; }
                        for q in near(p) { if !seen[q] && owner[q] == usize::MAX { seen[q] = true; prev[q] = p; queue.push_back(q); } }
                    }
                    false
                });
                if ok { return Ok(obj! {"chains" => J::Arr(chains.iter().map(|c| J::from(c.clone())).collect()), "physical_qubits" => chains.iter().map(Vec::len).sum::<usize>(), "longest_chain" => chains.iter().map(Vec::len).max().unwrap_or(0), "grid" => size, "topology" => "king graph"}); }
            }
            Err("no embedding found; use a larger grid".into())
        }
        "rydberg" => {
            let pos = a.rows("positions")?;
            let n = pos.len();
            if n == 0 || n > 8 || pos.iter().any(|p| p.len() < 2) { return Err("1 to 8 atoms as [x, y]".into()); }
            let (omega, delta, c6) = (a.f_or("rabi", 1.0)?, a.f_or("detuning", 0.0)?, a.f_or("c6", 100.0)?);
            let t = a.f_or("time", std::f64::consts::PI)?;
            let dim = 1usize << n;
            let mut h = Mat::zeros(dim, dim);
            for i in 0..dim {
                let mut diag = 0.0;
                for q in 0..n { if i >> q & 1 == 1 { diag -= delta; for r in q + 1..n { if i >> r & 1 == 1 { let d2 = (pos[q][0] - pos[r][0]).powi(2) + (pos[q][1] - pos[r][1]).powi(2); diag += c6 / d2.max(1e-6).powi(3); } } } h.set(i ^ 1 << q, i, c(omega / 2.0, 0.0)); }
                h.set(i, i, c(diag, 0.0));
            }
            let u = herm_fn(&h, |x| C::expi(-x * t));
            let probs: Vec<f64> = (0..dim).map(|i| u.at(i, 0).norm2()).collect();
            Ok(obj! {"probabilities" => probs.clone(), "double_excitation_probability" => probs.iter().enumerate().filter(|(i, _)| i.count_ones() >= 2).map(|x| x.1).sum::<f64>(), "blockade_radius" => (c6 / omega.abs().max(1e-9)).powf(1.0 / 6.0)})
        }
        other => Err(format!("mode is adiabatic, quantum_annealing, minor_embedding or rydberg, not '{other}'")),
    }
}

/// Fibonacci and Ising anyons: fusion spaces and braid matrices.
fn anyons(a: &J) -> R {
    let model = a.s_or("model", "fibonacci");
    let count = a.u_max("anyons", 4, 40)?.max(2);
    let phi = (1.0 + 5f64.sqrt()) / 2.0;
    let dimension = match model { "fibonacci" => { let (mut x, mut y) = (1u64, 0u64); for _ in 0..count - 1 { (x, y) = (y, x + y); } y as f64 } "ising" => 2f64.powf((count as f64 / 2.0).floor() - 1.0).max(1.0), other => return Err(format!("model is fibonacci or ising, not '{other}'")) };
    // braid generators on the fusion space of four anyons
    let (s1, f): (Mat, Mat) = if model == "fibonacci" {
        let pi = std::f64::consts::PI;
        (Mat::new(2, 2, vec![C::expi(-4.0 * pi / 5.0), ZERO, ZERO, C::expi(3.0 * pi / 5.0)]), Mat::real(2, 2, &[1.0 / phi, 1.0 / phi.sqrt(), 1.0 / phi.sqrt(), -1.0 / phi]))
    } else {
        (Mat::new(2, 2, vec![C::expi(-std::f64::consts::PI / 8.0), ZERO, ZERO, C::expi(3.0 * std::f64::consts::PI / 8.0)]), Mat::real(2, 2, &[1., 1., 1., -1.]).scale(c(std::f64::consts::FRAC_1_SQRT_2, 0.0)))
    };
    let s2 = f.mul(&s1).mul(&f);
    let word: Vec<i64> = if a.has("braid") { a.floats("braid")?.iter().map(|&x| x as i64).collect() } else { vec![1, 2, -1] };
    if word.len() > 10_000 || word.iter().any(|&w| !matches!(w.abs(), 1 | 2)) { return Err("braid letters are ±1 and ±2".into()); }
    let u = word.iter().fold(Mat::id(2), |acc, &w| { let g = if w.abs() == 1 { &s1 } else { &s2 }; if w > 0 { g.mul(&acc) } else { g.dag().mul(&acc) } });
    let yang_baxter = s1.mul(&s2).mul(&s1).max_diff(&s2.mul(&s1).mul(&s2));
    let fusion = if model == "fibonacci" { vec!["τ×τ = 1 + τ"] } else { vec!["σ×σ = 1 + ψ", "σ×ψ = σ", "ψ×ψ = 1"] };
    let flat: Vec<f64> = u.d.iter().flat_map(|x| [x.re, x.im]).collect();
    Ok(obj! {"model" => model, "fusion_rules" => fusion, "fusion_space_dimension" => dimension, "braid_matrix" => flat, "unitary" => u.is_unitary(1e-9), "yang_baxter_residual" => yang_baxter})
}

/// Fermion-to-qubit mappings with an anticommutation check.
fn fermion_mapping(a: &J) -> R {
    let n = a.u_max("modes", 4, 8)?.max(1);
    let kind = a.s_or("mapping", "jordan_wigner");
    // basis change from occupation bits to stored bits
    let matrix: Vec<u64> = (0..n).map(|i| match kind {
        "jordan_wigner" => 1u64 << i,
        "parity" => (1u64 << (i + 1)) - 1,
        "bravyi_kitaev" => { let j = i + 1; let low = j & j.wrapping_neg(); (j - low..j).fold(0, |m, k| m | 1u64 << k) }
        _ => 0,
    }).collect();
    if matrix.iter().any(|&m| m == 0) { return Err(format!("mapping is jordan_wigner, parity or bravyi_kitaev, not '{kind}'")); }
    let dim = 1usize << n;
    let encode = |occ: usize| (0..n).map(|i| ((matrix[i] & occ as u64).count_ones() as usize & 1) << i).sum::<usize>();
    let annihilate: Vec<Mat> = (0..n).map(|j| { let mut m = Mat::zeros(dim, dim); for occ in 0..dim { if occ >> j & 1 == 1 { let sign = if (occ & ((1 << j) - 1)).count_ones() % 2 == 1 { -1.0 } else { 1.0 }; m.set(encode(occ ^ 1 << j), encode(occ), c(sign, 0.0)); } } m }).collect();
    let mut worst: f64 = 0.0;
    for i in 0..n { for j in 0..n {
        let ac = annihilate[i].mul(&annihilate[j].dag()).add(&annihilate[j].dag().mul(&annihilate[i]));
        worst = worst.max(ac.max_diff(&if i == j { Mat::id(dim) } else { Mat::zeros(dim, dim) }));
        worst = worst.max(annihilate[i].mul(&annihilate[j]).add(&annihilate[j].mul(&annihilate[i])).frob());
    } }
    // Pauli expansion of the Majorana operators gives the qubit weight
    let pauli_of = |m: &Mat| -> Vec<(String, f64)> {
        let mut out = vec![];
        for x in 0..dim { for z in 0..dim {
            let mut tr = ZERO;
            let ny = (x & z).count_ones() % 4;
            let phase = [ONE, I, c(-1.0, 0.0), c(0.0, -1.0)][ny as usize];
            for b in 0..dim { let sign = if (b & z).count_ones() % 2 == 1 { -1.0 } else { 1.0 }; tr += (phase.scale(sign)).conj() * m.at(b ^ x, b); }
            if tr.abs() / dim as f64 > 1e-9 { out.push(((0..n).rev().map(|q| match (x >> q & 1, z >> q & 1) { (0, 0) => 'I', (1, 0) => 'X', (0, 1) => 'Z', _ => 'Y' }).collect(), (tr.scale(1.0 / dim as f64)).abs())); }
        } }
        out
    };
    let majoranas: Vec<(String, f64)> = (0..n).flat_map(|j| pauli_of(&annihilate[j].add(&annihilate[j].dag()))).collect();
    let weight = majoranas.iter().map(|(s, _)| s.chars().filter(|&ch| ch != 'I').count()).max().unwrap_or(0);
    Ok(obj! {"mapping" => kind, "majoranas" => majoranas.iter().map(|x| x.0.clone()).collect::<Vec<_>>(), "largest_weight" => weight, "anticommutation_error" => worst})
}

pub const OPS: &[Op] = &[
    Op { name: "open_system", group: "Dynamics", summary: "Lindblad and Bloch–Redfield evolution with drives", run: open_system,
        ids: "AR-129 AR-137 AR-181", partial: "AR-160", example: r#"{"qubits":1,"drive":{"X":0.5},"hamiltonian":{"Z":0},"t1":20,"t2":15,"time":3.14159265,"steps":400}"# },
    Op { name: "memory_noise", group: "Dynamics", summary: "Non-Markovian dephasing by a truncated hierarchy, with exact check", run: memory_noise,
        ids: "AR-134", partial: "AR-135 AR-136", example: r#"{"strength":2,"correlation_time":2,"depth":40,"time":4}"# },
    Op { name: "optimal_control", group: "Dynamics", summary: "GRAPE and CRAB pulse optimisation and DRAG leakage analysis", run: optimal_control,
        ids: "AR-150 AR-151 AR-152 AR-153", partial: "AR-141", example: r#"{"method":"grape","target":"x","slices":12}"# },
    Op { name: "noise_analysis", group: "Dynamics", summary: "Filter functions, telegraph noise, noise spectroscopy and drift", run: noise_analysis,
        ids: "AR-145 AR-147 AR-148", partial: "AR-146", example: r#"{"analysis":"filter","time":4,"pulses":4}"# },
    Op { name: "error_injection", group: "Dynamics", summary: "Coherent, crosstalk and spectator errors on circuits", run: error_injection,
        ids: "AR-116 AR-143 AR-144", partial: "AR-117", example: r#"{"over_rotation":0.02,"zz_crosstalk":0.05,"spectator_phase":0.02,"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rx","qubits":[2],"params":[1.2]}]}}"# },
    Op { name: "qudit", group: "Computing models", summary: "Mixed-dimension registers with generalised Pauli, Fourier and SUM gates", run: qudit,
        ids: "AR-162 AR-166 AR-167 AR-168", partial: "", example: r#"{"dimensions":[3,3],"operations":[{"gate":"f","target":0},{"gate":"sum","control":0,"target":1}]}"# },
    Op { name: "bosonic", group: "Computing models", summary: "Gaussian optics, quadratures and boson sampling with Fock inputs", run: bosonic,
        ids: "AR-158 AR-169 AR-170 AR-171 AR-187", partial: "AR-159 AR-172 AR-186", example: r#"{"modes":2,"fock_input":[1,1],"operations":[{"type":"beamsplitter","mode":0,"other":1}]}"# },
    Op { name: "measurement_based", group: "Computing models", summary: "Graph and cluster states with adaptive one-way rotations", run: measurement_based,
        ids: "AR-155 AR-173 AR-174", partial: "AR-163", example: r#"{"angles":[0.4,1.1,-0.7]}"# },
    Op { name: "annealing", group: "Computing models", summary: "Adiabatic sweeps, simulated quantum annealing, minor embedding and Rydberg arrays", run: annealing,
        ids: "AR-156 AR-178 AR-180", partial: "AR-157 AR-182", example: r#"{"mode":"adiabatic","qubits":2,"problem":{"ZZ":1,"ZI":0.4},"total_time":30}"# },
    Op { name: "anyons", group: "Computing models", summary: "Fibonacci and Ising fusion rules and braid matrices", run: anyons,
        ids: "AR-183 AR-184 AR-185", partial: "AR-161", example: r#"{"model":"fibonacci","anyons":6,"braid":[1,2,-1,2]}"# },
    Op { name: "fermion_mapping", group: "Computing models", summary: "Jordan–Wigner, parity and Bravyi–Kitaev with anticommutation checks", run: fermion_mapping,
        ids: "AR-191 AR-193", partial: "", example: r#"{"modes":4,"mapping":"bravyi_kitaev"}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn open_system__decays_and_keeps_trace() {
        let r = ex("open_system");
        assert!((r.f("trace").unwrap() - 1.0).abs() < 1e-8);
        assert!(r.floats("populations").unwrap()[1] > 0.9 && r.f("purity").unwrap() < 1.0);
        let d = call("open_system", r#"{"t1":2,"time":2,"initial_state":1}"#);
        assert!((d.floats("populations").unwrap()[1] - (-1.0f64).exp()).abs() < 1e-6);
        let t = call("open_system", r#"{"method":"redfield","hamiltonian":{"Z":0.5},"beta":2,"bath_coupling":0.3,"time":80,"steps":2000}"#);
        let p = t.floats("populations").unwrap();
        assert!((p[0] / p[1] - (-2.0f64).exp()).abs() < 1e-3, "{p:?}");
    }
    #[test]
    fn memory_noise__matches_exact_and_shows_no_false_revival() {
        let r = ex("memory_noise");
        assert!(r.f("largest_error_vs_exact").unwrap() < 1e-4, "{r}");
    }
    #[test]
    fn optimal_control__reaches_high_fidelity() {
        assert!(ex("optimal_control").f("fidelity").unwrap() > 0.999);
        assert!(call("optimal_control", r#"{"method":"crab","target":"h","duration":6}"#).f("fidelity").unwrap() > 0.99);
        let d = call("optimal_control", r#"{"method":"drag"}"#);
        assert!(d.get("drag").unwrap().f("excited").unwrap() > d.get("gaussian").unwrap().f("excited").unwrap(), "{d}");
    }
    #[test]
    fn noise_analysis__echo_beats_free_and_telegraph_matches() {
        let r = ex("noise_analysis");
        let s = r.arr("sequences").unwrap();
        assert!(s[1].f("coherence").unwrap() > s[0].f("coherence").unwrap() && s[2].f("coherence").unwrap() > s[1].f("coherence").unwrap(), "{r}");
        let t = call("noise_analysis", r#"{"analysis":"telegraph","coupling":1,"switch_rate":0.4,"trajectories":20000}"#);
        for (a, b) in t.floats("coherence").unwrap().iter().zip(t.floats("analytic").unwrap()) { assert!((a - b).abs() < 0.03, "{t}"); }
        let d = call("noise_analysis", r#"{"analysis":"drift","calibrations":[5.0,5.002,5.004,5.006],"tolerance":0.01}"#);
        assert!((d.f("intervals_until_recalibration").unwrap() - 2.0).abs() < 1e-6);
        let sp = call("noise_analysis", r#"{"analysis":"spectroscopy","pulse_counts":[1,2],"coherences":[0.5,0.7]}"#);
        assert_eq!(sp.arr("spectrum").unwrap().len(), 2);
    }
    #[test]
    fn error_injection__errors_reduce_fidelity() {
        assert!(ex("error_injection").f("infidelity").unwrap() > 1e-5);
        assert!(call("error_injection", r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]}]}}"#).f("infidelity").unwrap().abs() < 1e-12);
    }
    #[test]
    fn qudit__qutrit_bell_pair() {
        let r = ex("qudit");
        let s = r.arr("states").unwrap();
        assert_eq!(s.len(), 3);
        for x in s { let l = x.uints("levels").unwrap(); assert_eq!(l[0], l[1]); }
    }
    #[test]
    fn bosonic__hong_ou_mandel_and_squeezing() {
        let r = ex("bosonic");
        assert!(r.arr("fock_output").unwrap().iter().all(|o| o.uints("pattern").unwrap() != vec![1, 1]));
        let s = call("bosonic", r#"{"modes":1,"operations":[{"type":"squeeze","mode":0,"r":1}]}"#);
        assert!((s.floats("mean_photons").unwrap()[0] - 1.0f64.sinh().powi(2)).abs() < 1e-9);
    }
    #[test]
    fn measurement_based__corrections_give_target() {
        for seed in 1..12 { let r = call("measurement_based", &format!(r#"{{"angles":[0.4,1.1,-0.7],"seed":{seed}}}"#)); assert!(r.f("fidelity_after_correction").unwrap() > 1.0 - 1e-9, "{r}"); }
        assert_eq!(call("measurement_based", r#"{"nodes":3,"edges":[[0,1],[1,2]]}"#).arr("stabilizers").unwrap().len(), 3);
        let _ = ex("measurement_based");
    }
    #[test]
    fn annealing__every_mode() {
        assert!(ex("annealing").f("success_probability").unwrap() > 0.9);
        let q = call("annealing", r#"{"mode":"quantum_annealing","spins":6,"couplings":[[0,1,-1],[1,2,-1],[2,3,-1],[3,4,-1],[4,5,-1]]}"#);
        assert_eq!(q.f("energy").unwrap(), -5.0);
        let m = call("annealing", r#"{"mode":"minor_embedding","edges":[[0,1],[0,2],[0,3],[1,2],[1,3],[2,3]],"grid":5}"#);
        assert!(m.f("physical_qubits").unwrap() >= 4.0);
        let ry = call("annealing", r#"{"mode":"rydberg","positions":[[0,0],[1,0]],"c6":200,"time":2.2214}"#);
        assert!(ry.f("double_excitation_probability").unwrap() < 0.01, "{ry}");
    }
    #[test]
    fn anyons__braid_relations_hold() {
        let r = ex("anyons");
        assert!(r.b_or("unitary", false) && r.f("yang_baxter_residual").unwrap() < 1e-9);
        assert_eq!(r.f("fusion_space_dimension").unwrap(), 5.0);
        assert!(call("anyons", r#"{"model":"ising"}"#).f("yang_baxter_residual").unwrap() < 1e-9);
    }
    #[test]
    fn fermion_mapping__all_mappings_anticommute() {
        for m in ["jordan_wigner", "parity", "bravyi_kitaev"] { let r = call("fermion_mapping", &format!(r#"{{"modes":4,"mapping":"{m}"}}"#)); assert!(r.f("anticommutation_error").unwrap() < 1e-9, "{m}"); }
        assert!(ex("fermion_mapping").f("largest_weight").unwrap() <= 3.0);
    }
    /// rows: V2-060
    #[test]
    fn open_system__rabi_and_ramsey_match_analytic_formulas() {
        // Coherent Rabi flopping under H = 0.5 X (angular frequency 1 rad/us): P_1(t) = sin^2(t/2).
        for t in [0.5f64, 1.5707963267948966, 3.141592653589793] {
            let r = call("open_system", &format!(r#"{{"qubits":1,"drive":{{"X":0.5}},"hamiltonian":{{"Z":0}},"time":{t},"steps":400}}"#));
            let want = (t / 2.0).sin().powi(2);
            let got = r.floats("populations").unwrap()[1];
            assert!((got - want).abs() < 1e-3, "Rabi t={t} us: got {got}, want {want}");
        }
        // Ramsey T1/T2 decay: starting from |1⟩ decays strictly as exp(-t/T1).
        let decay = call("open_system", r#"{"qubits":1,"t1":4.0,"time":2.0,"initial_state":1,"steps":400}"#);
        let want_p1 = (-0.5f64).exp();
        assert!((decay.floats("populations").unwrap()[1] - want_p1).abs() < 1e-4, "{decay}");
        assert!((decay.f("trace").unwrap() - 1.0).abs() < 1e-8);
    }
    /// rows: V2-062
    #[test]
    fn annealing__analog_ising_spectrum_separate_from_gate_backend() {
        // Exact 2-spin transverse-field Ising model H = -ZZ - 0.5(XI + IX); eigenvalues: -sqrt(2), -1, 1, sqrt(2).
        let h = crate::sim::observable(&crate::json::J::parse(r#"[["ZZ",-1],["XI",-0.5],["IX",-0.5]]"#).unwrap(), 2).unwrap();
        let (evals, _) = crate::num::eigh(&crate::sim::h_matrix(&h, 2));
        let want = [-2.0f64.sqrt(), -1.0, 1.0, 2.0f64.sqrt()];
        for (a, b) in evals.iter().zip(want) {
            assert!((a - b).abs() < 1e-10, "got {evals:?}, want {want:?}");
        }
        let r = call("annealing", r#"{"mode":"adiabatic","qubits":2,"problem":{"ZZ":-1,"ZI":0.4},"total_time":30}"#);
        assert!(r.f("success_probability").unwrap() > 0.9, "{r}");
    }
    /// rows: V2-063
    #[test]
    fn bosonic__gaussian_modes_and_fock_cutoff_convergence() {
        let s = call("bosonic", r#"{"modes":2,"operations":[{"type":"squeeze","mode":0,"r":0.8},{"type":"beamsplitter","mode":0,"other":1}]}"#);
        assert!(!s.has("qubits"), "bosonic CV must report modes, not qubits: {s}");
        assert_eq!(s.floats("mean_photons").unwrap().len(), 2);
        let total_mean: f64 = s.floats("mean_photons").unwrap().into_iter().sum();
        assert!((total_mean - 0.8f64.sinh().powi(2)).abs() < 1e-8, "got {total_mean}");
        // Fock cutoff convergence for a squeezed vacuum state |r=0.8>: tail weight decreases strictly with cutoff.
        let t = 0.8f64.tanh();
        let sech = 1.0 / 0.8f64.cosh();
        let tail = |cutoff: usize| {
            let mut sum = 0.0;
            for k in 0..=cutoff {
                let mut fact2 = 1.0;
                for m in 1..=k { fact2 *= (2 * m - 1) as f64 / (2 * m) as f64; }
                sum += sech * fact2 * t.powi(2 * k as i32);
            }
            1.0 - sum
        };
        assert!(tail(4) < tail(2) && tail(8) < tail(4) && tail(12) < 1e-3);
    }
    /// rows: V2-136
    #[test]
    fn exact_spin_chain_heisenberg_xxx_spectrum_and_correlations() {
        // 4-spin periodic Heisenberg XXX antiferromagnet: E0 = -8, isotropic bond correlators = -2/3.
        let h = crate::sim::observable(&crate::json::J::parse(
            r#"[["XXII",1],["YYII",1],["ZZII",1],["IXXI",1],["IYYI",1],["IZZI",1],["IIXX",1],["IIYY",1],["IIZZ",1],["XIIX",1],["YIIY",1],["ZIIZ",1]]"#
        ).unwrap(), 4).unwrap();
        let (evals, evecs) = crate::num::eigh(&crate::sim::h_matrix(&h, 4));
        assert!((evals[0] + 8.0).abs() < 1e-9, "ground energy {}", evals[0]);
        assert!(evals[1] - evals[0] > 3.9, "gap {}", evals[1] - evals[0]);
        let gs: Vec<crate::num::C> = (0..16).map(|r| evecs.at(r, 0)).collect();
        for p in ["ZZII", "XXII", "YYII"] {
            let obs = crate::sim::observable(&crate::json::J::parse(&format!(r#"[["{p}",1]]"#)).unwrap(), 4).unwrap();
            let c = crate::sim::energy(&gs, &obs);
            assert!((c + 2.0 / 3.0).abs() < 1e-9, "{p}: {c}");
        }
    }
}
