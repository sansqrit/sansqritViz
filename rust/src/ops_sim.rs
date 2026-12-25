//! Simulation operations.
use crate::circuit::{Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, C, Rng, ZERO};
use crate::sim::{self, Noise, Pauli};
use crate::stab::{self, Tableau};
use crate::{obj, Op};

pub fn circuit_of(a: &J) -> R<Circuit> { Circuit::from_json(a.get("circuit").ok_or("'circuit' is required")?, a.get("bind")) }

fn top_probs(p: &[f64], n: usize, k: usize) -> J {
    let mut idx: Vec<usize> = (0..p.len()).filter(|&i| p[i] > 1e-12).collect();
    idx.sort_by(|&a, &b| p[b].total_cmp(&p[a]).then(a.cmp(&b)));
    J::Arr(idx.iter().take(k).map(|&i| obj! {"state" => sim::bits_str(i, n), "p" => p[i]}).collect())
}
fn counts_json(m: std::collections::BTreeMap<String, usize>) -> J { J::Obj(m.into_iter().map(|(k, v)| (k, J::from(v))).collect()) }

fn statevector(a: &J) -> R {
    let circ = circuit_of(a)?;
    let t = std::time::Instant::now();
    let mut body = circ.clone();
    // Terminal measurements do not change the amplitudes being reported.
    while body.ops.last().is_some_and(|g| g.name == "measure" || g.name == "barrier") { body.ops.pop(); }
    let s = sim::statevector(&body)?;
    let ms = t.elapsed().as_secs_f64() * 1e3;
    let probs: Vec<f64> = s.iter().map(|x| x.norm2()).collect();
    let mut out = vec![
        ("qubits".to_string(), J::from(circ.n)),
        ("top".into(), top_probs(&probs, circ.n, a.u_max("top", 32, 4096)?)),
        ("norm".into(), J::from(probs.iter().sum::<f64>())),
        ("ms".into(), J::from(ms)),
        ("backend".into(), J::from(format!("rust dense state vector, {} threads", sim::threads()))),
        ("exact".into(), J::from(true)),
    ];
    if let Some(J::Arr(sel)) = a.get("amplitudes") {
        let rows = sel.iter().map(|x| {
            let w = x.as_str().filter(|w| w.len() == circ.n).ok_or("amplitudes are bit strings of the circuit width")?;
            let i = usize::from_str_radix(w, 2).map_err(|_| "amplitudes are bit strings")?;
            Ok(obj! {"state" => w, "re" => s[i].re, "im" => s[i].im})
        }).collect::<R<Vec<_>>>()?;
        out.push(("selected".into(), J::Arr(rows)));
    }
    if circ.n <= 8 { out.push(("amplitudes".into(), J::from(s.iter().flat_map(|z| [z.re, z.im]).collect::<Vec<f64>>()))); }
    Ok(J::Obj(out))
}

fn sample(a: &J) -> R {
    let circ = circuit_of(a)?;
    let shots = a.u_max("shots", 1024, 1_000_000)?;
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let noise = Noise::from_json(a.get("noise"))?;
    Ok(obj! {"shots" => shots, "seed" => seed as usize, "noisy" => noise.any(), "counts" => counts_json(sim::sample(&circ, shots, seed, &noise)?), "backend" => "rust state vector"})
}

fn expectation(a: &J) -> R {
    let circ = circuit_of(a)?;
    let h = sim::observable(a.get("observable").ok_or("'observable' is required")?, circ.n)?;
    let s = sim::statevector(&circ)?;
    let terms: Vec<J> = h.iter().map(|p| obj! {"term" => p.word(circ.n), "coef" => p.coef, "value" => p.expect(&s)}).collect();
    let value = sim::energy(&s, &h);
    let hv = sim::h_apply(&h, &s);
    let second: f64 = hv.iter().map(|x| x.norm2()).sum();
    Ok(obj! {"value" => value, "variance" => (second - value * value).max(0.0), "terms" => J::Arr(terms), "exact" => true})
}

fn grouping(a: &J) -> R {
    let n = a.u_max("qubits", 0, 63)?;
    let h = sim::observable(a.get("observable").ok_or("'observable' is required")?, n)?;
    let mut order: Vec<usize> = (0..h.len()).collect();
    order.sort_by(|&x, &y| h[y].coef.abs().total_cmp(&h[x].coef.abs()));
    let mut groups: Vec<Vec<Pauli>> = vec![];
    for i in order {
        match groups.iter_mut().find(|g| g.iter().all(|p| p.commutes_qubitwise(&h[i]))) {
            Some(g) => g.push(h[i]),
            None => groups.push(vec![h[i]]),
        }
    }
    let shots = a.u_max("shots", 10_000, 100_000_000)?;
    // Neyman allocation on the worst-case standard deviation of each group.
    let weight: Vec<f64> = groups.iter().map(|g| g.iter().map(|p| p.coef * p.coef).sum::<f64>().sqrt()).collect();
    let total: f64 = weight.iter().sum::<f64>().max(1e-300);
    let rows = groups.iter().zip(&weight).map(|(g, w)| obj! {
        "terms" => g.iter().map(|p| p.word(n)).collect::<Vec<_>>(),
        "shots" => (shots as f64 * w / total).round()
    }).collect::<Vec<_>>();
    Ok(obj! {"terms" => h.len(), "groups" => J::Arr(rows), "measurement_settings" => groups.len()})
}

fn density(a: &J) -> R {
    let circ = circuit_of(a)?;
    let noise = Noise::from_json(a.get("noise"))?;
    let d = sim::Density::run(&circ, &noise)?;
    let ideal = sim::Density::run(&circ, &Noise::default())?;
    let mut probs = d.probs();
    sim::confuse(&mut probs, circ.n, noise.readout01, noise.readout10);
    let m = d.matrix();
    let purity = m.mul(&m).trace().re;
    let fidelity = ideal.matrix().mul(&m).trace().re;
    Ok(obj! {"qubits" => circ.n, "top" => top_probs(&probs, circ.n, 32), "purity" => purity, "fidelity_to_ideal" => fidelity, "trace" => m.trace().re, "backend" => "rust density matrix"})
}

fn trajectories(a: &J) -> R {
    let circ = circuit_of(a)?;
    let noise = Noise::from_json(a.get("noise"))?;
    let h = sim::observable(a.get("observable").ok_or("'observable' is required")?, circ.n)?;
    let count = a.u_max("trajectories", 500, 100_000)?;
    if ((count as u128) << circ.n) > 1u128 << 32 { return Err("too many trajectories for this width".into()); }
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let (mut sum, mut sq) = (0.0, 0.0);
    for _ in 0..count {
        let (s, _) = sim::run_once(&circ, &mut rng, &noise)?;
        let e = sim::energy(&s, &h);
        sum += e;
        sq += e * e;
    }
    let mean = sum / count as f64;
    let se = ((sq / count as f64 - mean * mean).max(0.0) / count as f64).sqrt();
    Ok(obj! {"mean" => mean, "standard_error" => se, "ci95" => vec![mean - 1.96 * se, mean + 1.96 * se], "trajectories" => count, "exact" => false})
}

fn readout_mitigation(a: &J) -> R {
    let counts = a.get("counts").and_then(J::as_obj).ok_or("'counts' is required")?;
    let n = counts.first().map(|c| c.0.len()).ok_or("'counts' is empty")?;
    if n > 16 { return Err("readout inversion is limited to 16 bits".into()); }
    let mut p = vec![0.0; 1 << n];
    for (k, v) in counts {
        if k.len() != n { return Err("all count keys need the same width".into()); }
        p[usize::from_str_radix(k, 2).map_err(|_| "count keys are bit strings")?] += v.as_f64().ok_or("counts must be numbers")?;
    }
    let total: f64 = p.iter().sum();
    if total <= 0.0 { return Err("counts sum to zero".into()); }
    p.iter_mut().for_each(|x| *x /= total);
    let raw = top_probs(&p, n, 64);
    sim::unconfuse(&mut p, n, a.f("p01")?, a.f("p10")?)?;
    Ok(obj! {"raw" => raw, "mitigated" => top_probs(&p, n, 64), "note" => "Matrix inversion of an independent-qubit readout model; it amplifies shot noise."})
}

fn noisy_value(circ: &Circuit, noise: &Noise, h: &[Pauli]) -> R<f64> {
    let m = sim::Density::run(circ, noise)?.matrix();
    Ok(m.mul(&sim::h_matrix(h, circ.n)).trace().re)
}

/// Zero-noise extrapolation by unitary folding.
fn zne(a: &J) -> R {
    let circ = circuit_of(a)?;
    let noise = Noise::from_json(a.get("noise"))?;
    let h = sim::observable(a.get("observable").ok_or("'observable' is required")?, circ.n)?;
    if circ.n > 8 { return Err("this demonstration uses the density matrix; limit is 8 qubits".into()); }
    let inv = circ.inverse()?;
    let mut points = vec![];
    for scale in [1usize, 3, 5] {
        let mut folded = circ.clone();
        for _ in 0..(scale - 1) / 2 { folded.ops.extend(inv.ops.clone()); folded.ops.extend(circ.ops.clone()); }
        points.push((scale as f64, noisy_value(&folded, &noise, &h)?));
    }
    // Richardson extrapolation through the three points to scale 0.
    let mut zero = 0.0;
    for (i, &(xi, yi)) in points.iter().enumerate() {
        let w: f64 = points.iter().enumerate().filter(|(j, _)| *j != i).map(|(_, &(xj, _))| xj / (xj - xi)).product();
        zero += w * yi;
    }
    let ideal = noisy_value(&circ, &Noise::default(), &h)?;
    Ok(obj! {"points" => J::Arr(points.iter().map(|&(s, v)| obj!{"scale" => s, "value" => v}).collect()), "extrapolated" => zero, "raw" => points[0].1, "ideal" => ideal, "raw_error" => (points[0].1 - ideal).abs(), "mitigated_error" => (zero - ideal).abs()})
}

/// Probabilistic error cancellation for single-qubit depolarizing noise (quasi-probability sampling).
fn pec(a: &J) -> R {
    let circ = circuit_of(a)?;
    let p = a.f("depolarizing")?;
    if !(0.0..0.7).contains(&p) { return Err("'depolarizing' must be in [0, 0.7)".into()); }
    let h = sim::observable(a.get("observable").ok_or("'observable' is required")?, circ.n)?;
    if circ.n > 5 { return Err("limit is 5 qubits".into()); }
    let samples = a.u_max("samples", 2000, 20_000)?;
    // Depolarizing shrinks Bloch components by f = 1 - p; its inverse is a signed mixture of I, X, Y, Z.
    let f = 1.0 - p;
    let other = (1.0 - 1.0 / f) / 4.0;
    let ident = 1.0 - 3.0 * other;
    let gamma = ident.abs() + 3.0 * other.abs();
    let mut rng = Rng::new(a.u_max("seed", 7, u32::MAX as usize)? as u64);
    let kraus = sim::kraus("depolarizing", p)?;
    let locations: usize = circ.ops.iter().filter(|g| g.is_unitary()).map(|g| g.qubits.len()).sum();
    let hm = sim::h_matrix(&h, circ.n);
    let (mut sum, mut sq) = (0.0, 0.0);
    for _ in 0..samples {
        let mut d = sim::Density::new(circ.n)?;
        let mut sign = 1.0;
        for g in circ.ops.iter().filter(|g| g.is_unitary()) {
            let (ctl, tg, m) = crate::circuit::resolve(g)?;
            d.unitary(&ctl, &tg, &m);
            for &q in &g.qubits {
                d.channel(q, &kraus);
                let x = rng.f64() * gamma;
                if x >= ident.abs() {
                    let k = (((x - ident.abs()) / other.abs()) as usize).min(2);
                    let m = crate::circuit::resolve(&Gate::new(["x", "y", "z"][k], &[q]))?.2;
                    d.unitary(&[], &[q], &m);
                    sign *= other.signum();
                }
            }
        }
        let v = d.matrix().mul(&hm).trace().re * sign * gamma.powi(locations as i32);
        sum += v;
        sq += v * v;
    }
    let mean = sum / samples as f64;
    let se = ((sq / samples as f64 - mean * mean).max(0.0) / samples as f64).sqrt();
    let raw = noisy_value(&circ, &Noise { channels: vec![("depolarizing".into(), p)], ..Noise::default() }, &h)?;
    let ideal = noisy_value(&circ, &Noise::default(), &h)?;
    Ok(obj! {"mitigated" => mean, "standard_error" => se, "raw" => raw, "ideal" => ideal, "sampling_overhead" => gamma.powi(2 * locations as i32), "locations" => locations})
}

/// Post-select on a Z-parity symmetry and renormalise.
fn symmetry_verify(a: &J) -> R {
    let circ = circuit_of(a)?;
    let noise = Noise::from_json(a.get("noise"))?;
    let d = sim::Density::run(&circ, &noise)?;
    let parity = a.u_max("parity", 0, 1)?;
    let probs = d.probs();
    let kept: f64 = probs.iter().enumerate().filter(|(i, _)| i.count_ones() as usize % 2 == parity).map(|(_, p)| p).sum();
    if kept <= 1e-12 { return Err("no probability mass satisfies the symmetry".into()); }
    let filtered: Vec<f64> = probs.iter().enumerate().map(|(i, p)| if i.count_ones() as usize % 2 == parity { p / kept } else { 0.0 }).collect();
    Ok(obj! {"accepted_fraction" => kept, "raw" => top_probs(&probs, circ.n, 16), "verified" => top_probs(&filtered, circ.n, 16)})
}

fn stabilizer(a: &J) -> R {
    let circ = circuit_of(a)?;
    let shots = a.u_max("shots", 256, 100_000)?;
    if (shots as u64) * (circ.ops.len() as u64 + circ.n as u64 * circ.n as u64 / 64) > 2_000_000_000 { return Err("shots × circuit size is too large".into()); }
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let t0 = std::time::Instant::now();
    // The unitary prefix is simulated once; only the measured tail is repeated per shot.
    let split = circ.ops.iter().position(|g| g.name == "measure" || g.name == "reset" || g.cond.is_some()).unwrap_or(circ.ops.len());
    let mut base = Tableau::new(circ.n);
    for g in &circ.ops[..split] { base.apply(g)?; }
    let mut counts = std::collections::BTreeMap::new();
    for _ in 0..shots {
        let mut t = base.clone();
        let mut bits = vec![0u8; circ.ncl];
        for g in &circ.ops[split..] {
            if let Some((bs, v)) = &g.cond { if bs.iter().enumerate().fold(0u64, |x, (i, &b)| x | (bits[b] as u64) << i) != *v { continue; } }
            match g.name.as_str() {
                "measure" => bits[g.clbits[0]] = t.measure(g.qubits[0], &mut rng).0,
                "reset" => { if t.measure(g.qubits[0], &mut rng).0 == 1 { t.pauli(g.qubits[0], true, false); } }
                _ => t.apply(g)?,
            }
        }
        if split == circ.ops.len() || circ.ncl == 0 { bits = (0..circ.n).map(|q| t.measure(q, &mut rng).0).collect(); }
        *counts.entry(bits.iter().rev().map(|&b| char::from(b'0' + b)).collect::<String>()).or_insert(0usize) += 1;
    }
    let mut out = vec![("qubits".to_string(), J::from(circ.n)), ("counts".into(), counts_json(counts)), ("ms".into(), J::from(t0.elapsed().as_secs_f64() * 1e3)), ("backend".into(), J::from("rust stabilizer tableau (Clifford only)")), ("exact".into(), J::from(true))];
    if circ.n <= 64 { out.push(("stabilizers".into(), J::from((circ.n..2 * circ.n).map(|i| Tableau::word(&base.rows[i], circ.n)).collect::<Vec<_>>()))); }
    if a.has("cut") { out.push(("entropy_bits".into(), J::from(base.entropy(a.u_max("cut", 0, circ.n)?)))); }
    if let Some(J::Arr(ws)) = a.get("paulis") {
        let v = ws.iter().map(|w| { let w = w.as_str().ok_or("Pauli words are text")?; Ok(obj!{"word" => w, "value" => base.expect(&Tableau::parse_pauli(circ.n, w)?) as i64}) }).collect::<R<Vec<_>>>()?;
        out.push(("expectations".into(), J::Arr(v)));
    }
    Ok(J::Obj(out))
}

fn clifford_equivalent(a: &J) -> R {
    let l = Circuit::from_json(a.get("a").ok_or("'a' is required")?, None)?;
    let r = Circuit::from_json(a.get("b").ok_or("'b' is required")?, None)?;
    if l.n != r.n { return Ok(obj! {"equivalent" => false, "reason" => "different widths"}); }
    let run = |c: &Circuit| -> R<Tableau> { let mut t = Tableau::new(c.n); for g in &c.ops { t.apply(g)?; } Ok(t) };
    let (x, y) = (run(&l)?, run(&r)?);
    let differ: Vec<String> = (0..2 * l.n).filter(|&i| x.rows[i] != y.rows[i]).take(8).map(|i| format!("{}{}", if i < l.n { "X" } else { "Z" }, i % l.n)).collect();
    Ok(obj! {"equivalent" => differ.is_empty(), "differing_generators" => differ, "method" => "stabilizer tableau, exact up to global phase"})
}

/// Time the dense kernels on this machine.
fn benchmark(a: &J) -> R {
    let max = a.u_max("max_qubits", 20, 24)?;
    let layers = a.u_max("layers", 4, 64)?;
    let mut rows = vec![];
    let mut n = 8;
    while n <= max {
        let mut circ = Circuit::new(n);
        for l in 0..layers {
            for q in 0..n { circ.r("ry", &[q], &[0.1 * (q + l) as f64]); }
            for q in 0..n - 1 { circ.g("cx", &[q, q + 1]); }
        }
        let t = std::time::Instant::now();
        let s = sim::statevector(&circ)?;
        let ms = t.elapsed().as_secs_f64() * 1e3;
        rows.push(obj! {"qubits" => n, "gates" => circ.ops.len(), "ms" => ms, "amplitude_updates_per_second" => (circ.ops.len() as f64 * s.len() as f64) / (ms / 1e3).max(1e-9), "norm" => s.iter().fold(ZERO, |acc: C, x| acc + c(x.norm2(), 0.0)).re});
        n += 4;
    }
    Ok(obj! {"threads" => sim::threads(), "profile" => if cfg!(debug_assertions) { "debug" } else { "release" }, "results" => J::Arr(rows)})
}

fn run_clifford(a: &J) -> R {
    let circ = circuit_of(a)?;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let (_, bits) = stab::run(&circ, &mut rng)?;
    Ok(obj! {"classical_bits" => bits.iter().map(|&b| b as usize).collect::<Vec<_>>()})
}

const BELL: &str = r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#;

pub const OPS: &[Op] = &[
    Op { name: "statevector", group: "Simulation", summary: "Exact dense state vector with selected amplitudes", example: BELL, run: statevector,
        ids: "V2-046 V2-072 V2-073 V2-067 CG-012 ME-019 ME-037 ME-038 ME-062 LUT-08 CMP-009 CMP-094 G-33 MR-011", partial: "ME-039 ME-031 V2-005" },
    Op { name: "sample", group: "Simulation", summary: "Shots with seeds, mid-circuit measurement, reset and classical control, optional noise", ids: "V2-008 V2-056 V2-021 CG-004 CG-021", partial: "ADD-009", run: sample,
        example: r#"{"shots":500,"seed":3,"circuit":{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[1],"cond":{"bits":[0],"value":1}},{"gate":"measure","qubits":[1],"clbits":[1]}]}}"# },
    Op { name: "expectation", group: "Simulation", summary: "Exact expectation and variance of a Pauli observable", ids: "V2-015 ME-050 COM-011", partial: "CG-007", run: expectation,
        example: r#"{"observable":[["ZZ",1.0],["XX",0.5]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "observable_grouping", group: "Simulation", summary: "Qubit-wise commuting groups and shot allocation", ids: "AR-265 V2-037", partial: "", run: grouping,
        example: r#"{"qubits":2,"shots":1000,"observable":[["ZZ",1.0],["ZI",0.5],["XX",0.25],["IX",0.1]]}"# },
    Op { name: "density", group: "Noise", summary: "Density-matrix run with noise channels, readout error and fidelity", ids: "V2-047 V2-048 V2-050 AR-131 AR-138 AR-139 AR-140 AR-142 V2-049 ME-044", partial: "CMP-096", run: density,
        example: r#"{"noise":{"depolarizing":0.02,"amplitude_damping":0.01,"readout":0.01},"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "trajectories", group: "Noise", summary: "Monte Carlo wavefunction with confidence interval", ids: "V2-051 AR-130", partial: "CG-029", run: trajectories,
        example: r#"{"trajectories":300,"noise":{"depolarizing":0.05},"observable":[["ZZ",1]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "readout_mitigation", group: "Noise", summary: "Invert a per-qubit readout confusion model", ids: "V2-125", partial: "", run: readout_mitigation,
        example: r#"{"p01":0.02,"p10":0.05,"counts":{"00":480,"11":450,"01":40,"10":30}}"# },
    Op { name: "zne", group: "Noise", summary: "Zero-noise extrapolation by unitary folding", ids: "V2-126", partial: "GL-110", run: zne,
        example: r#"{"noise":{"depolarizing":0.01},"observable":[["ZZ",1]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "pec", group: "Noise", summary: "Probabilistic error cancellation with sampling overhead", ids: "V2-127 AR-010", partial: "", run: pec,
        example: r#"{"depolarizing":0.05,"samples":1500,"observable":[["Z",1]],"circuit":{"qubits":1,"ops":[{"gate":"x","qubits":[0]}]}}"# },
    Op { name: "symmetry_verification", group: "Noise", summary: "Post-select on a parity symmetry", ids: "V2-128", partial: "", run: symmetry_verify,
        example: r#"{"noise":{"bit_flip":0.05},"parity":0,"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "stabilizer", group: "Simulation", summary: "Clifford simulation up to 4096 qubits, stabilizers, entropy", ids: "ME-043 ME-061 MR-022 MR-024 LUT-17 AR-084", partial: "AR-305 V2-065", run: stabilizer,
        example: r#"{"shots":100,"cut":1,"paulis":["ZZI","IZZ","XXX"],"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]}}"# },
    Op { name: "clifford_equivalence", group: "Verification", summary: "Exact Clifford circuit equivalence at any width", ids: "CMP-137", partial: "V2-165", run: clifford_equivalent,
        example: r#"{"a":{"qubits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"z","qubits":[0]},{"gate":"h","qubits":[0]}]},"b":{"qubits":1,"ops":[{"gate":"x","qubits":[0]}]}}"# },
    Op { name: "clifford_run", group: "Simulation", summary: "One Clifford execution with feed-forward", ids: "", partial: "AR-175", run: run_clifford,
        example: r#"{"circuit":{"qubits":1,"clbits":1,"ops":[{"gate":"x","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]}]}}"# },
    Op { name: "benchmark", group: "Verification", summary: "Time the native kernels on this machine", ids: "V2-167 LUT-16", partial: "V2-089 API-043", run: benchmark,
        example: r#"{"max_qubits":12,"layers":2}"# },
];

#[cfg(test)]
mod tests {
    use crate::run_example as ex;
    use crate::json::J;
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    fn near(a: f64, b: f64, tol: f64) { assert!((a - b).abs() < tol, "{a} vs {b}"); }

    #[test]
    fn statevector__bell_amplitudes() {
        let r = call("statevector", r#"{"amplitudes":["11","01"],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#);
        near(r.arr("selected").unwrap()[0].f("re").unwrap(), std::f64::consts::FRAC_1_SQRT_2, 1e-12);
        near(r.arr("selected").unwrap()[1].f("re").unwrap(), 0.0, 1e-12);
    }
    #[test]
    fn statevector__refuses_dense_beyond_limit() {
        let e = crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":60,"ops":[]}}"#).unwrap()).unwrap_err();
        assert!(e.contains("limited"));
    }
    /// rows: CMP-094
    #[test]
    fn statevector__bell_ghz_qft_and_reset_fixtures_across_engines() {
        let bell = r#"{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#;
        let ghz = r#"{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]}"#;
        let qft = r#"{"qubits":3,"ops":[{"gate":"x","qubits":[0]},{"gate":"x","qubits":[2]},{"gate":"h","qubits":[2]},{"gate":"cp","qubits":[1,2],"params":[1.5707963267948966]},{"gate":"cp","qubits":[0,2],"params":[0.7853981633974483]},{"gate":"h","qubits":[1]},{"gate":"cp","qubits":[0,1],"params":[1.5707963267948966]},{"gate":"h","qubits":[0]},{"gate":"swap","qubits":[0,2]}]}"#;
        let reset = r#"{"qubits":2,"clbits":2,"ops":[{"gate":"x","qubits":[0]},{"gate":"h","qubits":[1]},{"gate":"reset","qubits":[0]},{"gate":"reset","qubits":[1]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]}"#;

        // 1. Bell across statevector, density, sample, stabilizer.
        let bs = call("statevector", &format!(r#"{{"amplitudes":["00","01","10","11"],"circuit":{bell}}}"#));
        let bs_sel = bs.arr("selected").unwrap();
        near(bs_sel[0].f("re").unwrap(), std::f64::consts::FRAC_1_SQRT_2, 1e-12);
        near(bs_sel[1].f("re").unwrap(), 0.0, 1e-12);
        near(bs_sel[2].f("re").unwrap(), 0.0, 1e-12);
        near(bs_sel[3].f("re").unwrap(), std::f64::consts::FRAC_1_SQRT_2, 1e-12);
        let bd = call("density", &format!(r#"{{"circuit":{bell}}}"#));
        near(bd.f("purity").unwrap(), 1.0, 1e-10);
        assert_eq!(bd.arr("top").unwrap().len(), 2);
        let bsam = call("sample", &format!(r#"{{"shots":200,"seed":7,"circuit":{bell}}}"#));
        assert!(bsam.get("counts").unwrap().as_obj().unwrap().iter().all(|(k, _)| k == "00" || k == "11"));
        let bstab = call("stabilizer", &format!(r#"{{"shots":100,"paulis":["ZZ","XX"],"circuit":{bell}}}"#));
        assert!(bstab.arr("expectations").unwrap().iter().all(|e| e.f("value").unwrap() == 1.0));

        // 2. GHZ across statevector, density, sample, stabilizer.
        let gs = call("statevector", &format!(r#"{{"amplitudes":["000","111"],"circuit":{ghz}}}"#));
        near(gs.arr("selected").unwrap()[0].f("re").unwrap(), std::f64::consts::FRAC_1_SQRT_2, 1e-12);
        near(gs.arr("selected").unwrap()[1].f("re").unwrap(), std::f64::consts::FRAC_1_SQRT_2, 1e-12);
        let gd = call("density", &format!(r#"{{"circuit":{ghz}}}"#));
        near(gd.f("purity").unwrap(), 1.0, 1e-10);
        assert_eq!(gd.arr("top").unwrap().len(), 2);
        let gsam = call("sample", &format!(r#"{{"shots":200,"seed":7,"circuit":{ghz}}}"#));
        assert!(gsam.get("counts").unwrap().as_obj().unwrap().iter().all(|(k, _)| k == "000" || k == "111"));
        let gstab = call("stabilizer", &format!(r#"{{"shots":100,"paulis":["ZZI","IZZ","XXX"],"circuit":{ghz}}}"#));
        assert!(gstab.arr("expectations").unwrap().iter().all(|e| e.f("value").unwrap() == 1.0));

        // 3. QFT(|101⟩): uniform magnitude 1/√8 and exact phase e^{2πi·5k/8}; stabilizer must refuse non-Clifford cp.
        let qs = call("statevector", &format!(r#"{{"circuit":{qft}}}"#));
        let amps = qs.floats("amplitudes").unwrap();
        let inv_sqrt8 = 1.0 / (8.0f64).sqrt();
        for k in 0..8usize {
            let phase = std::f64::consts::TAU * (5 * k) as f64 / 8.0;
            near(amps[2 * k], inv_sqrt8 * phase.cos(), 1e-10);
            near(amps[2 * k + 1], inv_sqrt8 * phase.sin(), 1e-10);
        }
        let qd = call("density", &format!(r#"{{"circuit":{qft}}}"#));
        near(qd.f("purity").unwrap(), 1.0, 1e-10);
        assert_eq!(qd.arr("top").unwrap().len(), 8);
        let qsam = call("sample", &format!(r#"{{"shots":200,"seed":7,"circuit":{qft}}}"#));
        assert_eq!(qsam.get("counts").unwrap().as_obj().unwrap().iter().map(|(_, v)| v.as_f64().unwrap()).sum::<f64>(), 200.0);
        assert!(crate::call("stabilizer", &J::parse(&format!(r#"{{"shots":10,"circuit":{qft}}}"#)).unwrap()).is_err());

        // 4. Reset: deterministic |00⟩ on sample, clifford_run, and density; statevector must refuse reset.
        let rsam = call("sample", &format!(r#"{{"shots":200,"seed":7,"circuit":{reset}}}"#));
        assert_eq!(rsam.get("counts").unwrap().f("00").unwrap(), 200.0);
        let rstab = call("clifford_run", &format!(r#"{{"seed":7,"circuit":{reset}}}"#));
        assert_eq!(rstab.floats("classical_bits").unwrap(), vec![0.0, 0.0]);
        let rd = call("density", &format!(r#"{{"circuit":{reset}}}"#));
        near(rd.f("purity").unwrap(), 1.0, 1e-10);
        assert_eq!(rd.arr("top").unwrap()[0].s("state").unwrap(), "00");
        near(rd.arr("top").unwrap()[0].f("p").unwrap(), 1.0, 1e-10);
        assert!(crate::call("statevector", &J::parse(&format!(r#"{{"circuit":{reset}}}"#)).unwrap()).is_err());
    }
    #[test]
    fn statevector__parallel_path_matches_stabilizer() {
        let mut ops = vec![r#"{"gate":"h","qubits":[0]}"#.to_string()];
        for q in 0..17 { ops.push(format!(r#"{{"gate":"cx","qubits":[{q},{}]}}"#, q + 1)); }
        let r = call("statevector", &format!(r#"{{"circuit":{{"qubits":18,"ops":[{}]}}}}"#, ops.join(",")));
        let top = r.arr("top").unwrap();
        assert_eq!(top.len(), 2);
        near(top[0].f("p").unwrap(), 0.5, 1e-12);
    }
    #[test]
    fn sample__feed_forward_correlates_bits() {
        let counts = ex("sample");
        let m = counts.get("counts").unwrap().as_obj().unwrap();
        assert!(m.iter().all(|(k, _)| k == "00" || k == "11"));
        assert_eq!(m.iter().map(|x| x.1.as_f64().unwrap()).sum::<f64>(), 500.0);
    }
    #[test]
    fn expectation__bell_is_two_body_correlated() {
        let r = ex("expectation");
        near(r.f("value").unwrap(), 1.5, 1e-12);
        near(r.f("variance").unwrap(), 0.0, 1e-12);
    }
    /// rows: V2-015
    #[test]
    fn expectation__bell_zz_xx_and_rejects_non_hermitian() {
        let zz = call("expectation", r#"{"observable":[["ZZ",1.0]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#);
        let xx = call("expectation", r#"{"observable":[["XX",1.0]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#);
        near(zz.f("value").unwrap(), 1.0, 1e-12);
        near(xx.f("value").unwrap(), 1.0, 1e-12);
        let non_herm = r#"{"observable":[["ZZ",{"re":1.0,"im":0.5}]],"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"#;
        let err = crate::call("expectation", &J::parse(non_herm).unwrap()).unwrap_err();
        assert!(err.contains("Hermitian"), "{err}");
    }
    #[test]
    fn observable_grouping__qubitwise() { assert_eq!(ex("observable_grouping").f("measurement_settings").unwrap(), 2.0); }
    #[test]
    fn density__noise_lowers_purity() {
        let r = ex("density");
        near(r.f("trace").unwrap(), 1.0, 1e-10);
        assert!(r.f("purity").unwrap() < 0.99 && r.f("fidelity_to_ideal").unwrap() > 0.8);
    }
    #[test]
    fn trajectories__matches_density_within_error() {
        let t = call("trajectories", r#"{"trajectories":4000,"noise":{"depolarizing":0.1},"observable":[["Z",1]],"circuit":{"qubits":1,"ops":[{"gate":"x","qubits":[0]}]}}"#);
        near(t.f("mean").unwrap(), -0.9, 4.0 * t.f("standard_error").unwrap() + 1e-3);
    }
    #[test]
    fn readout_mitigation__recovers_exact_model() {
        // |0> measured through p01=0.1 gives 90/10; inversion must return 100/0.
        let r = call("readout_mitigation", r#"{"p01":0.1,"p10":0.2,"counts":{"0":90,"1":10}}"#);
        near(r.arr("mitigated").unwrap()[0].f("p").unwrap(), 1.0, 1e-12);
    }
    #[test]
    fn zne__reduces_error() {
        let r = ex("zne");
        // Noise after H cannot affect ZZ, so the event count is 2, 5, 8 and the fit lands on 0.99^0.5.
        near(r.f("extrapolated").unwrap(), 0.99f64.sqrt(), 1e-4);
        assert!(r.f("mitigated_error").unwrap() < r.f("raw_error").unwrap() / 3.0);
    }
    #[test]
    fn pec__unbiased_within_error() {
        let r = ex("pec");
        near(r.f("mitigated").unwrap(), r.f("ideal").unwrap(), 5.0 * r.f("standard_error").unwrap() + 1e-6);
        assert!((r.f("raw").unwrap() + 0.95).abs() < 1e-9);
    }
    #[test]
    fn symmetry_verification__removes_odd_parity() {
        let r = ex("symmetry_verification");
        assert!(r.f("accepted_fraction").unwrap() < 1.0);
        assert!(r.arr("verified").unwrap().iter().all(|x| x.s("state").unwrap().matches('1').count() % 2 == 0));
    }
    #[test]
    fn stabilizer__ghz_500_qubits() {
        let mut ops = vec![r#"{"gate":"h","qubits":[0]}"#.to_string()];
        for q in 0..499 { ops.push(format!(r#"{{"gate":"cx","qubits":[{q},{}]}}"#, q + 1)); }
        let r = call("stabilizer", &format!(r#"{{"shots":20,"cut":250,"circuit":{{"qubits":500,"ops":[{}]}}}}"#, ops.join(",")));
        assert!(r.get("counts").unwrap().as_obj().unwrap().iter().all(|(k, _)| k.len() == 500 && (k.matches('1').count() == 0 || k.matches('1').count() == 500)));
        assert_eq!(r.f("entropy_bits").unwrap(), 1.0);
    }
    #[test]
    fn stabilizer__expectations_of_ghz() {
        let r = ex("stabilizer");
        assert!(r.arr("expectations").unwrap().iter().all(|e| e.f("value").unwrap() == 1.0));
    }
    #[test]
    fn clifford_equivalence__hzh_is_x() { assert!(ex("clifford_equivalence").b_or("equivalent", false)); }
    #[test]
    fn clifford_run__measures_one() { assert_eq!(ex("clifford_run").arr("classical_bits").unwrap()[0].as_f64(), Some(1.0)); }
    #[test]
    fn benchmark__reports_unit_norm() { near(ex("benchmark").arr("results").unwrap()[0].f("norm").unwrap(), 1.0, 1e-9); }
    /// rows: V2-167
    #[test]
    fn benchmark__emits_machine_readable_schema_without_marketing_claims() {
        let r = ex("benchmark");
        assert!(r.f("threads").unwrap() >= 1.0);
        assert!(matches!(r.s("profile").unwrap(), "debug" | "release"));
        let row = &r.arr("results").unwrap()[0];
        for k in ["qubits", "gates", "ms", "amplitude_updates_per_second", "norm"] {
            assert!(row.has(k), "missing {k}: {row}");
        }
        assert!(row.f("ms").unwrap() >= 0.0);
        near(row.f("norm").unwrap(), 1.0, 1e-9);
        assert!(!r.to_string().to_lowercase().contains("speedup"));
    }
}
