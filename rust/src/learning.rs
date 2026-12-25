//! Variational learning models on small registers, ansatz analysis and state characterisation.
//! Every model reports a held-out or baseline figure; none of this claims a quantum advantage.
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::{c, dot, eigh, solve, Mat, Rng, C, ZERO};
use crate::{obj, Op};
use std::f64::consts::PI;

fn state(c: &Circuit) -> Vec<C> { crate::sim::statevector(c).unwrap_or_default() }
fn z_exp(psi: &[C], q: usize) -> f64 { psi.iter().enumerate().map(|(i, a)| if i >> q & 1 == 1 { -a.norm2() } else { a.norm2() }).sum() }
/// Gradient descent with Adam on numerical derivatives.
fn train(p: &mut [f64], iters: usize, rate: f64, loss: &dyn Fn(&[f64]) -> f64) -> Vec<f64> {
    let (mut m, mut v) = (vec![0.0; p.len()], vec![0.0; p.len()]);
    let mut trace = vec![];
    for it in 1..=iters {
        trace.push(loss(p));
        let grad: Vec<f64> = (0..p.len()).map(|k| { let mut a = p.to_vec(); let mut b = p.to_vec(); a[k] += 1e-4; b[k] -= 1e-4; (loss(&a) - loss(&b)) / 2e-4 }).collect();
        for k in 0..p.len() {
            m[k] = 0.9 * m[k] + 0.1 * grad[k];
            v[k] = 0.999 * v[k] + 0.001 * grad[k] * grad[k];
            p[k] -= rate * (m[k] / (1.0 - 0.9f64.powi(it as i32))) / ((v[k] / (1.0 - 0.999f64.powi(it as i32))).sqrt() + 1e-8);
        }
    }
    trace.push(loss(p));
    trace
}
fn layered(n: usize, layers: usize, p: &[f64], c: &mut Circuit) {
    for l in 0..layers { for q in 0..n { c.r("ry", &[q], &[p[(l * n + q) * 2]]); c.r("rz", &[q], &[p[(l * n + q) * 2 + 1]]); } for q in 0..n.saturating_sub(1) { c.g("cx", &[q, q + 1]); } }
}
fn init(len: usize, seed: u64) -> Vec<f64> { let mut r = Rng::new(seed); (0..len).map(|_| r.range(-0.6, 0.6)).collect() }
fn rows_and_labels(a: &J) -> R<(Vec<Vec<f64>>, Vec<f64>)> {
    let (x, y) = if a.has("x") { (a.rows("x")?, a.floats("y")?) } else {
        let mut rng = Rng::new(21);
        let x: Vec<Vec<f64>> = (0..32).map(|i| { let s = if i % 2 == 0 { 0.8 } else { -0.8 }; vec![s + 0.35 * rng.normal(), s + 0.35 * rng.normal()] }).collect();
        let y = (0..32).map(|i| if i % 2 == 0 { 1.0 } else { -1.0 }).collect();
        (x, y)
    };
    if x.len() != y.len() || x.len() < 8 || x.len() > 400 || x.iter().any(|r| r.is_empty() || r.len() != x[0].len() || r.len() > 6) || y.iter().any(|&v| v != 1.0 && v != -1.0) { return Err("'x' is 8..400 rows of 1..6 features and 'y' is ±1".into()); }
    Ok((x, y))
}
fn accuracy(pred: &[f64], y: &[f64]) -> f64 { pred.iter().zip(y).filter(|(p, y)| (**p >= 0.0) == (**y > 0.0)).count() as f64 / y.len() as f64 }
/// Nearest-centroid accuracy on the same split, the classical baseline.
fn baseline(x: &[Vec<f64>], y: &[f64], cut: usize) -> f64 {
    let centre = |s: f64| -> Vec<f64> { let m: Vec<&Vec<f64>> = x[..cut].iter().zip(y).filter(|p| *p.1 == s).map(|p| p.0).collect(); (0..x[0].len()).map(|j| m.iter().map(|r| r[j]).sum::<f64>() / m.len().max(1) as f64).collect() };
    let (p, n) = (centre(1.0), centre(-1.0));
    let d = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| (a - b) * (a - b)).sum::<f64>();
    accuracy(&x[cut..].iter().map(|r| d(r, &n) - d(r, &p)).collect::<Vec<_>>(), &y[cut..])
}

/// Convolutional, recurrent, graph, attention, reservoir and transfer classifiers.
fn quantum_model(a: &J) -> R {
    let kind = a.s_or("model", "qcnn");
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let iters = a.u_max("iterations", 40, 300)?.max(1);
    let (x, y) = rows_and_labels(a)?;
    let cut = x.len() * 3 / 4;
    let f = x[0].len();
    let n = a.u_max("qubits", 4, 6)?.max(2);
    let encode = |c: &mut Circuit, row: &[f64]| { for q in 0..n { c.r("ry", &[q], &[row[q % row.len()].clamp(-3.0, 3.0)]); } };
    let (predict, params): (Box<dyn Fn(&[f64], &[f64]) -> f64>, usize) = match kind {
        "qcnn" => (Box::new(move |p: &[f64], row: &[f64]| {
            let mut c = Circuit::new(n);
            encode(&mut c, row);
            let mut active: Vec<usize> = (0..n).collect();
            let mut layer = 0;
            while active.len() > 1 {
                // shared-weight convolution followed by pooling
                for pair in active.windows(2) { let b = layer * 4; c.r("ry", &[pair[0]], &[p[b]]); c.r("ry", &[pair[1]], &[p[b + 1]]); c.g("cx", &[pair[0], pair[1]]); c.r("ry", &[pair[1]], &[p[b + 2]]); }
                for pair in active.chunks(2) { if pair.len() == 2 { c.r("crz", &[pair[0], pair[1]], &[p[layer * 4 + 3]]); c.g("cx", &[pair[0], pair[1]]); } }
                active = active.iter().skip(1).step_by(2).copied().chain((active.len() % 2 == 1).then(|| *active.last().unwrap_or(&0))).collect();
                layer += 1;
            }
            z_exp(&state(&c), active[0])
        }), 12),
        "qrnn" => (Box::new(move |p: &[f64], row: &[f64]| {
            // one input qubit per step and a shared cell acting on a single memory qubit
            let mut c = Circuit::new(row.len() + 1);
            for (t, &v) in row.iter().enumerate() {
                c.r("ry", &[t + 1], &[v + PI / 2.0]);
                c.r("cry", &[t + 1, 0], &[p[0]]);
                c.r("ry", &[0], &[p[1]]);
                c.r("rz", &[0], &[p[2]]);
                c.r("ry", &[0], &[p[3]]);
            }
            z_exp(&state(&c), 0)
        }), 4),
        "qgnn" => {
            // features are node values on a ring; shared weights per message-passing layer
            (Box::new(move |p: &[f64], row: &[f64]| {
                let mut c = Circuit::new(n);
                encode(&mut c, row);
                for l in 0..2 { for q in 0..n { c.r("rzz", &[q, (q + 1) % n], &[p[l * 2]]); } for q in 0..n { c.r("rx", &[q], &[p[l * 2 + 1]]); } }
                let psi = state(&c);
                (p[4] * (0..n).map(|q| z_exp(&psi, q)).sum::<f64>() / n as f64 + p[5]).tanh()
            }), 6)
        }
        "qtransformer" => (Box::new(move |p: &[f64], row: &[f64]| {
            // attention weights are state overlaps between feature tokens
            let token = |v: f64, angle: f64| -> Vec<C> { let mut c = Circuit::new(1); c.r("ry", &[0], &[v]); c.r("rz", &[0], &[angle]); state(&c) };
            let (q, k): (Vec<_>, Vec<_>) = row.iter().map(|&v| (token(v, p[0]), token(v, p[1]))).unzip();
            let mut out = 0.0;
            for i in 0..row.len() {
                let score: Vec<f64> = (0..row.len()).map(|j| (p[2] * dot(&q[i], &k[j]).norm2()).exp()).collect();
                let total: f64 = score.iter().sum();
                out += score.iter().zip(row).map(|(s, v)| s / total * v).sum::<f64>();
            }
            (p[3] * out / row.len() as f64 + p[4]).tanh()
        }), 5),
        "reservoir" | "transfer" => {
            // fixed random circuit; only a linear readout is fitted
            let fixed = init(2 * n * 3, seed + 99);
            let features = move |row: &[f64]| -> Vec<f64> { let mut c = Circuit::new(n); encode(&mut c, row); layered(n, 3, &fixed, &mut c); let psi = state(&c); std::iter::once(1.0).chain((0..n).map(|q| z_exp(&psi, q))).chain((0..n - 1).map(|q| psi.iter().enumerate().map(|(i, a)| if (i >> q ^ i >> (q + 1)) & 1 == 1 { -a.norm2() } else { a.norm2() }).sum())).collect() };
            let phi: Vec<Vec<f64>> = x.iter().map(|r| features(r)).collect();
            let d = phi[0].len();
            let mut g = Mat::zeros(d, d);
            let mut rhs = vec![ZERO; d];
            for (row, &t) in phi[..cut].iter().zip(&y) { for i in 0..d { rhs[i] += c(row[i] * t, 0.0); for j in 0..d { let v = g.at(i, j) + c(row[i] * row[j], 0.0); g.set(i, j, v); } } }
            for i in 0..d { let v = g.at(i, i) + c(1e-2, 0.0); g.set(i, i, v); }
            let w = solve(&g, &rhs).ok_or("the readout system is singular")?;
            let pred: Vec<f64> = phi.iter().map(|r| r.iter().zip(&w).map(|(a, b)| a * b.re).sum()).collect();
            return Ok(obj! {"model" => if kind == "transfer" { "frozen quantum feature extractor with a trained linear head" } else { "quantum reservoir with ridge readout" }, "train_accuracy" => accuracy(&pred[..cut], &y[..cut]), "test_accuracy" => accuracy(&pred[cut..], &y[cut..]), "classical_baseline_accuracy" => baseline(&x, &y, cut), "trained_parameters" => d});
        }
        other => return Err(format!("model is qcnn, qrnn, qgnn, qtransformer, reservoir or transfer, not '{other}'")),
    };
    let _ = f;
    let mut p = init(params, seed);
    let loss = |p: &[f64]| x[..cut].iter().zip(&y).map(|(r, t)| (predict(p, r) - t).powi(2)).sum::<f64>() / cut as f64;
    let trace = train(&mut p, iters, 0.1, &loss);
    let pred: Vec<f64> = x.iter().map(|r| predict(&p, r)).collect();
    let mut out = vec![("model".to_string(), J::from(kind)), ("train_accuracy".into(), J::from(accuracy(&pred[..cut], &y[..cut]))), ("test_accuracy".into(), J::from(accuracy(&pred[cut..], &y[cut..]))), ("classical_baseline_accuracy".into(), J::from(baseline(&x, &y, cut))), ("loss_trace".into(), J::from(trace)), ("parameters".into(), J::from(p.clone()))];
    // pruning: drop the smallest weights and measure what is lost
    if a.has("prune_fraction") {
        let frac = a.f("prune_fraction")?.clamp(0.0, 1.0);
        let mut order: Vec<usize> = (0..p.len()).collect();
        order.sort_by(|&i, &j| p[i].abs().total_cmp(&p[j].abs()));
        let mut q = p.clone();
        for &i in order.iter().take((p.len() as f64 * frac) as usize) { q[i] = 0.0; }
        let pred: Vec<f64> = x[cut..].iter().map(|r| predict(&q, r)).collect();
        out.push(("pruned".into(), obj! {"removed" => (p.len() as f64 * frac) as usize, "test_accuracy" => accuracy(&pred, &y[cut..])}));
    }
    Ok(J::Obj(out))
}

/// Generator, autoencoder and Boltzmann models of small distributions and states.
fn generative(a: &J) -> R {
    let kind = a.s_or("model", "qgan");
    let seed = a.u_max("seed", 2, u32::MAX as usize)? as u64;
    let iters = a.u_max("iterations", 150, 600)?.max(1);
    match kind {
        "qgan" | "boltzmann" => {
            let target = if a.has("target") { a.floats("target")? } else { vec![0.4, 0.1, 0.1, 0.4] };
            if !target.len().is_power_of_two() || target.len() < 2 || target.len() > 16 || target.iter().any(|&v| v < 0.0) { return Err("'target' is a distribution over 2..16 outcomes".into()); }
            let total: f64 = target.iter().sum();
            let target: Vec<f64> = target.iter().map(|v| v / total).collect();
            let n = target.len().trailing_zeros() as usize;
            if kind == "boltzmann" {
                // quantum Boltzmann machine: thermal state of a diagonal field plus transverse term
                let field = a.f_or("transverse_field", 0.5)?;
                let model = |p: &[f64]| -> Vec<f64> {
                    let d = 1 << n;
                    let mut h = Mat::zeros(d, d);
                    for i in 0..d {
                        let s = |q: usize| if i >> q & 1 == 1 { -1.0 } else { 1.0 };
                        let mut e = 0.0;
                        let mut k = 0;
                        for q in 0..n { e += p[k] * s(q); k += 1; for r in q + 1..n { e += p[k] * s(q) * s(r); k += 1; } }
                        h.set(i, i, c(e, 0.0));
                        for q in 0..n { h.set(i ^ 1 << q, i, c(-field, 0.0)); }
                    }
                    let (vals, vecs) = eigh(&h);
                    let w: Vec<f64> = vals.iter().map(|&e| (-(e - vals[0])).exp()).collect();
                    let z: f64 = w.iter().sum();
                    (0..d).map(|i| (0..d).map(|k| w[k] / z * vecs.at(i, k).norm2()).sum()).collect()
                };
                let mut p = init(n + n * (n - 1) / 2, seed);
                let kl = |p: &[f64]| { let q = model(p); target.iter().zip(&q).filter(|x| *x.0 > 0.0).map(|(t, q)| t * (t / q.max(1e-12)).ln()).sum::<f64>() };
                let trace = train(&mut p, iters, 0.1, &kl);
                return Ok(obj! {"model" => "quantum Boltzmann machine", "distribution" => model(&p), "kl_divergence" => kl(&p), "trace" => trace.iter().step_by(10).copied().collect::<Vec<_>>()});
            }
            let gen = |p: &[f64]| -> Vec<f64> { let mut c = Circuit::new(n); layered(n, 2, p, &mut c); state(&c).iter().map(|a| a.norm2()).collect() };
            let mut theta = init(4 * n, seed);
            let mut disc = vec![0.0f64; target.len()];
            let sig = |x: f64| 1.0 / (1.0 + (-x).exp());
            let (mut m, mut v) = (vec![0.0; theta.len()], vec![0.0; theta.len()]);
            let mut trace = vec![];
            for it in 1..=iters {
                let q = gen(&theta);
                // discriminator: a table-valued classifier of real against generated
                for k in 0..disc.len() { disc[k] = 0.9 * disc[k] + 0.8 * (target[k] * (1.0 - sig(disc[k])) - q[k] * sig(disc[k])); }
                // generator: non-saturating loss
                let loss = |p: &[f64]| -gen(p).iter().zip(&disc).map(|(q, d)| q * sig(*d).max(1e-9).ln()).sum::<f64>();
                for k in 0..theta.len() {
                    let (mut x, mut y) = (theta.clone(), theta.clone());
                    x[k] += 1e-4; y[k] -= 1e-4;
                    let g = (loss(&x) - loss(&y)) / 2e-4;
                    m[k] = 0.9 * m[k] + 0.1 * g;
                    v[k] = 0.999 * v[k] + 0.001 * g * g;
                    theta[k] -= 0.1 / (1.0 + it as f64 / 40.0) * (m[k] / (1.0 - 0.9f64.powi(it as i32))) / ((v[k] / (1.0 - 0.999f64.powi(it as i32))).sqrt() + 1e-8);
                }
                if it % 10 == 0 { trace.push(q.iter().zip(&target).map(|(a, b)| (a - b).abs()).sum::<f64>() / 2.0); }
            }
            let q = gen(&theta);
            Ok(obj! {"model" => "quantum generator against a classical discriminator", "distribution" => q.clone(), "total_variation" => q.iter().zip(&target).map(|(a, b)| (a - b).abs()).sum::<f64>() / 2.0, "trace" => trace})
        }
        "autoencoder" => {
            // compress two-qubit states onto one qubit by sending the other to |0>
            let states: Vec<Vec<C>> = [0.2, 0.7, 1.1, 1.6, 2.3].iter().map(|&t| { let mut c = Circuit::new(2); c.r("ry", &[0], &[t]); c.g("cx", &[0, 1]); state(&c) }).collect();
            let encode = |p: &[f64], s: &[C]| -> Vec<C> {
                let mut c = Circuit::new(2);
                layered(2, 2, p, &mut c);
                let mut v = s.to_vec();
                for g in &c.ops { let _ = crate::sim::apply_gate(&mut v, g); }
                v
            };
            let loss = |p: &[f64]| states.iter().map(|s| encode(p, s).iter().enumerate().filter(|(i, _)| i & 2 != 0).map(|(_, a)| a.norm2()).sum::<f64>()).sum::<f64>() / states.len() as f64;
            let mut p = init(8, seed);
            let trace = train(&mut p, iters, 0.1, &loss);
            Ok(obj! {"model" => "quantum autoencoder, 2 qubits to 1", "trash_population" => loss(&p), "reconstruction_fidelity" => 1.0 - loss(&p), "trace" => trace.iter().step_by(10).copied().collect::<Vec<_>>()})
        }
        other => Err(format!("model is qgan, boltzmann or autoencoder, not '{other}'")),
    }
}

/// Policy-gradient learning on a short corridor with a variational policy.
fn reinforcement(a: &J) -> R {
    let length = a.u_max("length", 5, 12)?.max(3);
    let episodes = a.u_max("episodes", 300, 3000)?;
    let mut rng = Rng::new(a.u_max("seed", 4, u32::MAX as usize)? as u64);
    let p_right = |p: &[f64], s: usize| { let mut c = Circuit::new(1); c.r("ry", &[0], &[p[0] * (s as f64 / (length - 1) as f64) * PI + p[1]]); state(&c)[1].norm2() };
    let mut p = [0.1, 0.5 * PI];
    let mut returns = vec![];
    for _ in 0..episodes {
        let mut s = 0;
        let mut path = vec![];
        let mut steps = 0;
        while s + 1 < length && steps < 4 * length {
            let right = rng.f64() < p_right(&p, s);
            path.push((s, right));
            s = if right { s + 1 } else { s.saturating_sub(1) };
            steps += 1;
        }
        let g = if s + 1 == length { 1.0 - steps as f64 / (4 * length) as f64 } else { -0.25 };
        returns.push(g);
        let baseline = returns.iter().rev().take(50).sum::<f64>() / returns.len().min(50) as f64;
        for (s, right) in path {
            for k in 0..2 {
                let (mut x, mut y) = (p, p);
                x[k] += 1e-4; y[k] -= 1e-4;
                let lp = |q: &[f64; 2]| { let r = p_right(q, s).clamp(1e-6, 1.0 - 1e-6); if right { r.ln() } else { (1.0 - r).ln() } };
                p[k] += 0.05 * (g - baseline) * (lp(&x) - lp(&y)) / 2e-4;
            }
        }
    }
    let avg = |v: &[f64]| v.iter().sum::<f64>() / v.len().max(1) as f64;
    let k = (episodes / 10).max(1);
    Ok(obj! {"first_return" => avg(&returns[..k]), "final_return" => avg(&returns[returns.len() - k..]), "right_probability_by_state" => (0..length).map(|s| p_right(&p, s)).collect::<Vec<_>>(), "parameters" => p.to_vec()})
}

type Builder = dyn Fn(&mut Circuit, &[f64]);
fn template(name: &str, n: usize, layers: usize) -> R<(Box<Builder>, usize)> {
    Ok(match name {
        "product" => (Box::new(move |c: &mut Circuit, p: &[f64]| for q in 0..n { c.r("ry", &[q], &[p[q]]); }), n),
        "hardware_efficient" => (Box::new(move |c: &mut Circuit, p: &[f64]| layered(n, layers, p, c)), 2 * n * layers),
        "ring_cz" => (Box::new(move |c: &mut Circuit, p: &[f64]| for l in 0..layers { for q in 0..n { c.r("rx", &[q], &[p[(l * n + q) * 2]]); c.r("rz", &[q], &[p[(l * n + q) * 2 + 1]]); } for q in 0..n { if n > 1 { c.g("cz", &[q, (q + 1) % n]); } } }), 2 * n * layers),
        other => return Err(format!("template is product, hardware_efficient or ring_cz, not '{other}'")),
    })
}
/// Expressibility and entangling capability of circuit templates, with architecture search.
fn ansatz_analysis(a: &J) -> R {
    let n = a.u_max("qubits", 3, 6)?.max(2);
    let samples = a.u_max("samples", 400, 4000)?.max(20);
    let max_layers = a.u_max("layers", 2, 4)?.max(1);
    let mut rng = Rng::new(a.u_max("seed", 8, u32::MAX as usize)? as u64);
    let names = ["product", "hardware_efficient", "ring_cz"];
    let mut rows = vec![];
    for name in names {
        for layers in 1..=max_layers {
            if name == "product" && layers > 1 { continue; }
            let (build, count) = template(name, n, layers)?;
            let draw = |rng: &mut Rng| { let p: Vec<f64> = (0..count).map(|_| rng.range(0.0, 2.0 * PI)).collect(); let mut c = Circuit::new(n); build(&mut c, &p); state(&c) };
            let bins = 20;
            let mut hist = vec![0.0f64; bins];
            let mut q_total = 0.0;
            for _ in 0..samples {
                let (x, y) = (draw(&mut rng), draw(&mut rng));
                hist[((dot(&x, &y).norm2() * bins as f64) as usize).min(bins - 1)] += 1.0 / samples as f64;
                // Meyer–Wallach measure
                let q: f64 = (0..n).map(|k| { let mut r = [[ZERO; 2]; 2]; for i in 0..x.len() { if i >> k & 1 == 0 { let (a0, a1) = (x[i], x[i | 1 << k]); r[0][0] += a0 * a0.conj(); r[0][1] += a0 * a1.conj(); r[1][0] += a1 * a0.conj(); r[1][1] += a1 * a1.conj(); } } 1.0 - (r[0][0].norm2() + r[1][1].norm2() + 2.0 * r[0][1].norm2()) }).sum::<f64>() * 2.0 / n as f64;
                q_total += q / samples as f64;
            }
            let dim = (1usize << n) as f64;
            let kl: f64 = (0..bins).filter(|&b| hist[b] > 0.0).map(|b| { let haar = (1.0 - b as f64 / bins as f64).powf(dim - 1.0) - (1.0 - (b + 1) as f64 / bins as f64).powf(dim - 1.0); hist[b] * (hist[b] / haar.max(1e-12)).ln() }).sum();
            rows.push((kl, obj! {"template" => name, "layers" => layers, "parameters" => count, "expressibility_kl" => kl, "entangling_capability" => q_total}));
        }
    }
    // architecture search: cheapest template within tolerance of the most expressive
    let best = rows.iter().map(|r| r.0).fold(f64::INFINITY, f64::min);
    let tol = a.f_or("tolerance", 0.05)?;
    let pick = rows.iter().filter(|r| r.0 <= best + tol).min_by(|a, b| a.1.f_or("parameters", 0.0).unwrap_or(0.0).total_cmp(&b.1.f_or("parameters", 0.0).unwrap_or(0.0))).map(|r| r.1.clone());
    Ok(obj! {"templates" => J::Arr(rows.into_iter().map(|r| r.1).collect()), "selected_architecture" => pick})
}

/// ADAPT-style growth, shot-adaptive descent and tangent/geometric tensors.
fn variational_study(a: &J) -> R {
    let mode = a.s_or("study", "adapt");
    let n = a.u_max("qubits", 2, 5)?.max(1);
    let h = match a.get("hamiltonian") { Some(j) => crate::sim::observable(j, n)?, None => crate::sim::observable(&J::parse(r#"{"ZZ":1.0,"XI":0.6,"IX":0.6}"#)?, 2)? };
    let n = if a.has("hamiltonian") { n } else { 2 };
    let exact = eigh(&crate::sim::h_matrix(&h, n)).0[0];
    match mode {
        "adapt" => {
            // pool of single and pair Pauli rotations; add the one with the steepest gradient
            let mut pool: Vec<(&str, Vec<usize>)> = vec![];
            for q in 0..n { pool.push(("ry", vec![q])); pool.push(("rx", vec![q])); for r in 0..n { if q != r { pool.push(("cry", vec![q, r])); pool.push(("rzz", vec![q, r])); } } }
            let energy = |ops: &[usize], p: &[f64]| { let mut c = Circuit::new(n); for q in 0..n { c.g("h", &[q]); } for (k, &o) in ops.iter().enumerate() { c.r(pool[o].0, &pool[o].1, &[p[k]]); } crate::sim::energy(&state(&c), &h) };
            let mut ops: Vec<usize> = vec![];
            let mut p: Vec<f64> = vec![];
            let mut history = vec![energy(&ops, &p)];
            for _ in 0..a.u_max("max_operators", 8, 30)? {
                let grad = |o: usize| { let mut ops2 = ops.clone(); ops2.push(o); let mut a2 = p.clone(); a2.push(1e-4); let mut b2 = p.clone(); b2.push(-1e-4); ((energy(&ops2, &a2) - energy(&ops2, &b2)) / 2e-4).abs() };
                let Some((pick, g)) = (0..pool.len()).map(|o| (o, grad(o))).max_by(|a, b| a.1.total_cmp(&b.1)) else { break };
                if g < 1e-4 { break; }
                ops.push(pick);
                p.push(0.01);
                train(&mut p, 60, 0.1, &|q: &[f64]| energy(&ops, q));
                history.push(energy(&ops, &p));
                if history[history.len() - 1] - exact < 1e-4 { break; }
            }
            Ok(obj! {"energy" => *history.last().unwrap_or(&0.0), "exact" => exact, "operators" => J::Arr(ops.iter().zip(&p).map(|(&o, &t)| obj!{"gate" => pool[o].0, "qubits" => pool[o].1.clone(), "angle" => t}).collect()), "history" => history})
        }
        "shot_adaptive" => {
            let mut rng = Rng::new(6);
            let mut p = init(4 * n, 5);
            let energy = |p: &[f64]| { let mut c = Circuit::new(n); layered(n, 2, p, &mut c); crate::sim::energy(&state(&c), &h) };
            let spread: f64 = h.iter().map(|t| t.coef.abs()).sum();
            let (mut shots, mut used) = (32usize, 0usize);
            let mut trace = vec![];
            for it in 0..a.u_max("iterations", 80, 500)? {
                let noisy = |p: &[f64], rng: &mut Rng, s: usize| energy(p) + rng.normal() * spread / (s as f64).sqrt();
                let grad: Vec<f64> = (0..p.len()).map(|k| { let mut x = p.clone(); let mut y = p.clone(); x[k] += PI / 2.0; y[k] -= PI / 2.0; (noisy(&x, &mut rng, shots) - noisy(&y, &mut rng, shots)) / 2.0 }).collect();
                used += 2 * p.len() * shots * h.len();
                let signal = grad.iter().map(|g| g * g).sum::<f64>();
                let noise = p.len() as f64 * spread * spread / (2.0 * shots as f64);
                // spend more shots once noise dominates the gradient
                if signal < 2.0 * noise { shots = (shots * 2).min(8192); }
                for (x, g) in p.iter_mut().zip(&grad) { *x -= 0.15 * g / (1.0 + it as f64 / 60.0); }
                trace.push(energy(&p));
            }
            Ok(obj! {"energy" => energy(&p), "exact" => exact, "total_shots" => used, "final_shots_per_term" => shots, "trace" => trace})
        }
        "tangent_kernel" => {
            let layers = 2;
            let p = init(2 * n * layers, 7);
            let prepare = |x: f64, p: &[f64]| { let mut c = Circuit::new(n); for q in 0..n { c.r("ry", &[q], &[x]); } layered(n, layers, p, &mut c); state(&c) };
            let inputs = if a.has("inputs") { a.floats("inputs")? } else { vec![-1.0, -0.3, 0.4, 1.2] };
            let grads: Vec<Vec<f64>> = inputs.iter().map(|&x| (0..p.len()).map(|k| { let (mut u, mut d) = (p.clone(), p.clone()); u[k] += PI / 2.0; d[k] -= PI / 2.0; (z_exp(&prepare(x, &u), 0) - z_exp(&prepare(x, &d), 0)) / 2.0 }).collect()).collect();
            let kernel: Vec<Vec<f64>> = grads.iter().map(|g| grads.iter().map(|h| g.iter().zip(h).map(|(a, b)| a * b).sum()).collect()).collect();
            // Fubini–Study metric of the ansatz at the first input
            let psi = prepare(inputs[0], &p);
            let d: Vec<Vec<C>> = (0..p.len()).map(|k| { let (mut u, mut l) = (p.clone(), p.clone()); u[k] += 1e-5; l[k] -= 1e-5; prepare(inputs[0], &u).iter().zip(prepare(inputs[0], &l)).map(|(a, b)| (*a - b).scale(5e4)).collect() }).collect();
            let metric: Vec<Vec<f64>> = (0..p.len()).map(|i| (0..p.len()).map(|j| (dot(&d[i], &d[j]) - dot(&d[i], &psi) * dot(&psi, &d[j])).re).collect()).collect();
            let flat = Mat::real(kernel.len(), kernel.len(), &kernel.concat());
            Ok(obj! {"neural_tangent_kernel" => J::Arr(kernel.into_iter().map(J::from).collect()), "kernel_eigenvalues" => eigh(&flat).0, "quantum_geometric_tensor" => J::Arr(metric.into_iter().map(J::from).collect())})
        }
        other => Err(format!("study is adapt, shot_adaptive or tangent_kernel, not '{other}'")),
    }
}

/// Compressed sensing, gate-set, contextuality and direct fidelity estimation.
fn characterize(a: &J) -> R {
    let method = a.s_or("method", "compressed_sensing");
    let mut rng = Rng::new(a.u_max("seed", 5, u32::MAX as usize)? as u64);
    match method {
        "compressed_sensing" | "direct_fidelity" => {
            let circ = crate::ops_sim::circuit_of(a)?;
            if circ.n > 4 { return Err("limit is 4 qubits".into()); }
            let psi = state(&circ);
            let (n, d) = (circ.n, 1usize << circ.n);
            let words: Vec<crate::sim::Pauli> = (0..1u64 << (2 * n)).map(|k| crate::sim::Pauli { x: k & ((1 << n) - 1), z: k >> n, coef: 1.0 }).collect();
            if method == "direct_fidelity" {
                // sample Pauli observables in proportion to the target's weight on them
                let target: Vec<f64> = words.iter().map(|p| p.expect(&psi)).collect();
                let noise = a.f_or("depolarizing", 0.1)?;
                let shots = a.u_max("samples", 2000, 100_000)?.max(10);
                let total: f64 = target.iter().map(|v| v * v).sum();
                let mut sum = 0.0;
                for _ in 0..shots {
                    let mut pick = rng.f64() * total;
                    let k = target.iter().position(|v| { pick -= v * v; pick <= 0.0 }).unwrap_or(0);
                    let actual = if k == 0 { 1.0 } else { (1.0 - noise) * target[k] };
                    let outcome = if rng.f64() < (1.0 + actual) / 2.0 { 1.0 } else { -1.0 };
                    sum += outcome / target[k];
                }
                return Ok(obj! {"estimated_fidelity" => sum / shots as f64, "true_fidelity" => 1.0 - noise * (1.0 - 1.0 / d as f64), "samples" => shots});
            }
            // recover a low-rank density matrix from a random subset of Pauli expectations
            let count = a.u_max("measurements", (d * d * 6 / 10).max(2 * d), d * d)?;
            let mut order: Vec<usize> = (0..d * d).collect();
            for i in (1..order.len()).rev() { order.swap(i, rng.below(i + 1)); }
            let chosen: Vec<crate::sim::Pauli> = order[..count].iter().map(|&k| words[k]).collect();
            let data: Vec<f64> = chosen.iter().map(|p| p.expect(&psi)).collect();
            let mut rho = Mat::zeros(d, d);
            for _ in 0..300 {
                let mut grad = Mat::zeros(d, d);
                for (p, &v) in chosen.iter().zip(&data) {
                    let mut got = ZERO;
                    for i in 0..d { let (j, ph) = p.act(i); got += rho.at(i, j) * ph; }
                    let diff = v - got.re;
                    for i in 0..d { let (j, ph) = p.act(i); grad.d[j * d + i] += ph.scale(diff / d as f64); }
                }
                rho = rho.add(&grad);
                // project on rank one with unit trace, the prior compressed sensing relies on
                let (vals, vecs) = eigh(&rho);
                let top = vals.len() - 1;
                for i in 0..d { for j in 0..d { rho.set(i, j, vecs.at(i, top) * vecs.at(j, top).conj()); } }
            }
            let fid = dot(&psi, &rho.apply(&psi)).re;
            Ok(obj! {"fidelity" => fid, "pauli_expectations_used" => count, "full_tomography_needs" => d * d})
        }
        "gate_set" => {
            // linear-inversion gate set tomography of an over-rotated X gate
            let error = a.f_or("over_rotation", 0.07)?;
            let shots = a.u_max("shots", 100_000, 10_000_000)? as f64;
            let rot = |axis: char, t: f64| -> [[f64; 4]; 4] { let (s, co) = t.sin_cos(); let mut m = [[0.0; 4]; 4]; for i in 0..4 { m[i][i] = 1.0; } let (i, j) = match axis { 'x' => (2, 3), 'y' => (3, 1), _ => (1, 2) }; m[i][i] = co; m[j][j] = co; m[i][j] = -s; m[j][i] = s; m };
            let apply = |m: &[[f64; 4]; 4], v: [f64; 4]| { let mut o = [0.0; 4]; for i in 0..4 { o[i] = (0..4).map(|j| m[i][j] * v[j]).sum(); } o };
            let zero = [1.0, 0.0, 0.0, 1.0];
            let fid = [rot('x', 0.0), rot('x', PI), rot('y', PI / 2.0), rot('x', -PI / 2.0)];
            let gate = rot('x', PI / 2.0 + error);
            let mut measure = |v: [f64; 4]| { let p = (1.0 + v[3]) / 2.0; let sd = (p * (1.0 - p) / shots).sqrt(); p + sd * rng.normal() };
            // gram matrix and gate-sandwiched matrix in the fiducial frame
            let mut gram = Mat::zeros(4, 4);
            let mut mid = Mat::zeros(4, 4);
            for (j, prep) in fid.iter().enumerate() { for (i, meas) in fid.iter().enumerate() {
                let a0 = apply(prep, zero);
                gram.set(i, j, c(measure(apply(meas, a0)), 0.0));
                mid.set(i, j, c(measure(apply(meas, apply(&gate, a0))), 0.0));
            } }
            let mut est = Mat::zeros(4, 4);
            for col in 0..4 { let x = solve(&gram, &(0..4).map(|i| mid.at(i, col)).collect::<Vec<_>>()).ok_or("the fiducials are not informationally complete")?; for i in 0..4 { est.set(i, col, x[i]); } }
            // the estimate is similar to the true transfer matrix; its trace fixes the angle
            let angle = ((est.trace().re - 2.0) / 2.0).clamp(-1.0, 1.0).acos();
            Ok(obj! {"estimated_angle" => angle, "estimated_over_rotation" => angle - PI / 2.0, "true_over_rotation" => error, "note" => "estimated without assuming perfect preparation or measurement, up to gauge"})
        }
        "contextuality" => {
            // Peres–Mermin square: rows multiply to +I, the last column to -I
            let words = [["XI", "IX", "XX"], ["IY", "YI", "YY"], ["XY", "YX", "ZZ"]];
            let m: Vec<Vec<Mat>> = words.iter().map(|r| r.iter().map(|w| crate::sim::Pauli::parse(w, 1.0, 2).map(|p| crate::sim::h_matrix(&[p], 2))).collect::<R<_>>()).collect::<R<_>>()?;
            let id = Mat::id(4);
            let sign = |a: &Mat, b: &Mat, cc: &Mat| { let p = a.mul(b).mul(cc); if p.max_diff(&id) < 1e-9 { 1 } else { -1 } };
            let rows: Vec<i32> = (0..3).map(|i| sign(&m[i][0], &m[i][1], &m[i][2])).collect();
            let cols: Vec<i32> = (0..3).map(|j| sign(&m[0][j], &m[1][j], &m[2][j])).collect();
            // best non-contextual assignment of ±1 to the nine observables
            let classical = (0..512u32).map(|k| { let v = |i: usize, j: usize| if k >> (3 * i + j) & 1 == 1 { -1 } else { 1 }; (0..3).map(|i| usize::from(v(i, 0) * v(i, 1) * v(i, 2) == rows[i])).sum::<usize>() + (0..3).map(|j| usize::from(v(0, j) * v(1, j) * v(2, j) == cols[j])).sum::<usize>() }).max().unwrap_or(0);
            Ok(obj! {"row_products" => rows.clone(), "column_products" => cols.clone(), "quantum_satisfies" => 6usize, "best_noncontextual" => classical, "contextual" => classical < 6})
        }
        other => Err(format!("method is compressed_sensing, direct_fidelity, gate_set or contextuality, not '{other}'")),
    }
}

pub const OPS: &[Op] = &[
    Op { name: "quantum_model", group: "Machine learning", summary: "Convolutional, recurrent, graph, attention, reservoir and transfer models with baselines and pruning", run: quantum_model,
        ids: "AR-224 AR-225 AR-226 AR-227 AR-240 AR-241", partial: "AR-228 AR-295", example: r#"{"model":"qcnn","qubits":4,"iterations":30}"# },
    Op { name: "generative", group: "Machine learning", summary: "Quantum GAN, autoencoder and Boltzmann machine", run: generative,
        ids: "AR-229 AR-231 AR-232", partial: "", example: r#"{"model":"qgan","target":[0.4,0.1,0.1,0.4],"iterations":300}"# },
    Op { name: "reinforcement", group: "Machine learning", summary: "Policy-gradient learning with a variational policy", run: reinforcement,
        ids: "AR-233", partial: "", example: r#"{"length":5,"episodes":400}"# },
    Op { name: "ansatz_analysis", group: "Machine learning", summary: "Expressibility, entangling capability and architecture selection", run: ansatz_analysis,
        ids: "AR-234 AR-236 AR-237", partial: "", example: r#"{"qubits":3,"layers":2,"samples":300}"# },
    Op { name: "variational_study", group: "Machine learning", summary: "Adaptive ansatz growth, shot-adaptive descent, tangent kernel and geometric tensor", run: variational_study,
        ids: "AR-220 AR-223 AR-239 AR-242", partial: "AR-222", example: r#"{"study":"adapt"}"# },
    Op { name: "characterize", group: "Characterisation", summary: "Compressed sensing, direct fidelity, gate-set tomography and contextuality", run: characterize,
        ids: "AR-261 AR-267", partial: "AR-247 AR-249", example: r#"{"method":"compressed_sensing","circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]}}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn quantum_model__every_model_learns() {
        assert!(ex("quantum_model").f("test_accuracy").unwrap() >= 0.75);
        for m in ["qrnn", "qgnn", "qtransformer", "reservoir", "transfer"] {
            let r = call("quantum_model", &format!(r#"{{"model":"{m}","iterations":25,"prune_fraction":0.3}}"#));
            assert!(r.f("test_accuracy").unwrap() >= 0.75, "{m}: {r}");
        }
    }
    #[test]
    fn generative__models_approach_target() {
        let g = ex("generative");
        assert!(g.f("total_variation").unwrap() < 0.12, "{g}");
        let b = call("generative", r#"{"model":"boltzmann","transverse_field":0.2,"iterations":200}"#);
        assert!(b.f("kl_divergence").unwrap() < 0.03, "{b}");
        let a = call("generative", r#"{"model":"autoencoder"}"#);
        assert!(a.f("reconstruction_fidelity").unwrap() > 0.99, "{a}");
    }
    #[test]
    fn reinforcement__policy_improves() {
        let r = ex("reinforcement");
        assert!(r.f("final_return").unwrap() > r.f("first_return").unwrap() + 0.1, "{r}");
    }
    #[test]
    fn ansatz_analysis__product_states_do_not_entangle() {
        let r = ex("ansatz_analysis");
        let t = r.arr("templates").unwrap();
        assert!(t[0].f("entangling_capability").unwrap() < 1e-9);
        assert!(t[2].f("expressibility_kl").unwrap() < t[0].f("expressibility_kl").unwrap(), "{r}");
        assert!(r.has("selected_architecture"));
    }
    #[test]
    fn variational_study__adapt_shots_and_kernel() {
        let r = ex("variational_study");
        assert!(r.f("energy").unwrap() - r.f("exact").unwrap() < 0.01, "{r}");
        let s = call("variational_study", r#"{"study":"shot_adaptive"}"#);
        assert!(s.f("energy").unwrap() - s.f("exact").unwrap() < 0.15 && s.f("final_shots_per_term").unwrap() > 32.0);
        let k = call("variational_study", r#"{"study":"tangent_kernel"}"#);
        assert!(k.floats("kernel_eigenvalues").unwrap().iter().all(|&v| v > -1e-9));
    }
    #[test]
    fn characterize__every_method() {
        assert!(ex("characterize").f("fidelity").unwrap() > 0.99);
        let d = call("characterize", r#"{"method":"direct_fidelity","samples":40000,"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#);
        assert!((d.f("estimated_fidelity").unwrap() - d.f("true_fidelity").unwrap()).abs() < 0.02, "{d}");
        let g = call("characterize", r#"{"method":"gate_set","shots":10000000}"#);
        assert!((g.f("estimated_over_rotation").unwrap() - 0.07).abs() < 0.01, "{g}");
        assert!(call("characterize", r#"{"method":"contextuality"}"#).b_or("contextual", false));
    }
}
