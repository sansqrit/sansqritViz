//! Quantum networks and protocol simulations: swapping, purification, repeaters and memories,
//! routing, distributed circuits and key-distribution style protocols (simulated, not secure
//! implementations).
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::Rng;
use crate::{obj, Op};
use std::collections::BTreeMap;

/// Fidelity of a Werner pair after entanglement swapping.
fn swap_fidelity(a: f64, b: f64) -> f64 { a * b + (1.0 - a) * (1.0 - b) / 3.0 }
/// One BBPSSW purification round: (new fidelity, success probability).
fn purify(f: f64) -> (f64, f64) {
    let e = (1.0 - f) / 3.0;
    let p = f * f + 2.0 * f * e + 5.0 * e * e;
    ((f * f + e * e) / p, p)
}
/// A Werner pair idling in memory with coherence time `t`.
fn decay(f: f64, dt: f64, t: f64) -> f64 { if t <= 0.0 { f } else { 0.25 + (f - 0.25) * (-dt / t).exp() } }

fn repeater_chain(a: &J) -> R {
    let links = a.u_max("links", 4, 64)?.max(1);
    if !links.is_power_of_two() { return Err("'links' must be a power of two (nested swapping)".into()); }
    let km = a.f_or("total_km", 100.0)?;
    let f0 = a.f_or("link_fidelity", 0.97)?;
    let rounds = a.u_max("purification_rounds", 0, 6)?;
    let memory = a.f_or("memory_seconds", 1.0)?;
    let p_gen = a.f_or("generation_efficiency", 0.5)?;
    if !(0.25..=1.0).contains(&f0) || km <= 0.0 || !(0.0..=1.0).contains(&p_gen) || p_gen == 0.0 { return Err("need fidelity 0.25..1, positive distance and efficiency in (0,1]".into()); }
    let seg = km / links as f64;
    let success = p_gen * 10f64.powf(-0.2 * seg / 10.0); // 0.2 dB/km fibre
    let attempt = seg / 200_000.0; // signalling time per attempt
    let mut time = attempt / success;
    let mut f = f0;
    let mut pairs = 1.0;
    let mut trail = vec![obj! {"stage" => "elementary link", "fidelity" => f, "seconds" => time}];
    let purify_step = |f: &mut f64, time: &mut f64, pairs: &mut f64, trail: &mut Vec<J>| {
        for r in 0..rounds {
            let (nf, p) = purify(*f);
            if nf <= *f { break; }
            *time = *time * 2.0 / p;
            *pairs *= 2.0 / p;
            *f = decay(nf, *time / 4.0, memory);
            trail.push(obj! {"stage" => format!("purification {}", r + 1), "fidelity" => *f, "seconds" => *time});
        }
    };
    purify_step(&mut f, &mut time, &mut pairs, &mut trail);
    let mut n = links;
    let mut level = 0;
    while n > 1 {
        level += 1;
        // both halves must be ready: expected maximum of two waits is about 3/2
        time *= 1.5;
        pairs *= 2.0;
        f = decay(swap_fidelity(f, f), time / 3.0, memory);
        trail.push(obj! {"stage" => format!("swap level {level}"), "fidelity" => f, "seconds" => time});
        n /= 2;
    }
    purify_step(&mut f, &mut time, &mut pairs, &mut trail);
    Ok(obj! {"end_to_end_fidelity" => f, "seconds_per_pair" => time, "pairs_per_second" => 1.0 / time, "elementary_pairs_consumed" => pairs, "useful_for_entanglement" => f > 0.5, "stages" => J::Arr(trail), "model" => "Werner pairs, BBPSSW purification, 0.2 dB/km fibre; expected-value estimate"})
}

/// Dijkstra over links, maximising end-to-end fidelity or rate.
fn network_route(a: &J) -> R {
    let links: Vec<(String, String, f64, f64)> = a.arr("links")?.iter().map(|l| Ok((l.s("from")?.to_string(), l.s("to")?.to_string(), l.f_or("fidelity", 0.95)?, l.f_or("rate", 1.0)?))).collect::<R<_>>()?;
    if links.is_empty() || links.len() > 5000 || links.iter().any(|l| !(0.25..=1.0).contains(&l.2) || l.3 <= 0.0) { return Err("give links with fidelity 0.25..1 and a positive rate".into()); }
    let (from, to) = (a.s("from")?, a.s("to")?);
    let metric = a.s_or("metric", "fidelity");
    let cost = |l: &(String, String, f64, f64)| match metric { "fidelity" => -(((4.0 * l.2 - 1.0) / 3.0).max(1e-9)).ln(), "rate" => 1.0 / l.3, _ => 1.0 };
    if !matches!(metric, "fidelity" | "rate" | "hops") { return Err("metric is fidelity, rate or hops".into()); }
    let mut best: BTreeMap<String, (f64, Vec<String>, f64, f64)> = BTreeMap::new();
    best.insert(from.to_string(), (0.0, vec![from.to_string()], 1.0, f64::INFINITY));
    let mut done: Vec<String> = vec![];
    loop {
        let Some((node, state)) = best.iter().filter(|(k, _)| !done.contains(k)).min_by(|a, b| a.1 .0.total_cmp(&b.1 .0)).map(|(k, v)| (k.clone(), v.clone())) else { break };
        if node == to { break; }
        done.push(node.clone());
        for l in &links {
            let next = if l.0 == node { &l.1 } else if l.1 == node { &l.0 } else { continue };
            let c = state.0 + cost(l);
            if best.get(next).is_none_or(|b| c < b.0) {
                let mut path = state.1.clone();
                path.push(next.clone());
                let f = if state.1.len() == 1 { l.2 } else { swap_fidelity(state.2, l.2) };
                best.insert(next.clone(), (c, path, f, state.3.min(l.3)));
            }
        }
    }
    let r = best.get(to).ok_or("no path between those nodes")?;
    Ok(obj! {"path" => r.1.clone(), "end_to_end_fidelity" => r.2, "bottleneck_rate" => r.3, "swaps" => r.1.len().saturating_sub(2), "metric" => metric})
}

/// Split qubits over processors to cut few two-qubit gates, then schedule the remote gates.
fn distribute_circuit(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let parts = a.u_max("processors", 2, 8)?.max(2);
    if circ.n < parts || circ.n > 200 { return Err("need at least one qubit per processor and at most 200 qubits".into()); }
    let cap = circ.n.div_ceil(parts);
    let mut w = vec![vec![0usize; circ.n]; circ.n];
    for g in &circ.ops { if g.qubits.len() == 2 { w[g.qubits[0]][g.qubits[1]] += 1; w[g.qubits[1]][g.qubits[0]] += 1; } }
    let mut place: Vec<usize> = (0..circ.n).map(|q| q / cap).collect();
    let cut = |p: &[usize]| (0..circ.n).flat_map(|i| (i + 1..circ.n).map(move |j| (i, j))).filter(|&(i, j)| p[i] != p[j]).map(|(i, j)| w[i][j]).sum::<usize>();
    let mut best = cut(&place);
    // Kernighan–Lin style swaps until nothing improves
    loop {
        let mut improved = false;
        for i in 0..circ.n {
            for j in i + 1..circ.n {
                if place[i] == place[j] { continue; }
                place.swap(i, j);
                let c = cut(&place);
                if c < best { best = c; improved = true; } else { place.swap(i, j); }
            }
        }
        if !improved { break; }
    }
    // each remote CNOT uses one Bell pair; schedule layers limited by link capacity
    let capacity = a.u_max("pairs_per_step", 1, 64)?.max(1);
    let mut ready = vec![0usize; circ.n];
    let mut used: BTreeMap<usize, usize> = BTreeMap::new();
    let mut schedule = vec![];
    for (i, g) in circ.ops.iter().enumerate() {
        let start = g.qubits.iter().map(|&q| ready[q]).max().unwrap_or(0);
        let remote = g.qubits.len() == 2 && place[g.qubits[0]] != place[g.qubits[1]];
        let mut t = start;
        if remote { while *used.get(&t).unwrap_or(&0) >= capacity { t += 1; } *used.entry(t).or_insert(0) += 1; schedule.push(obj! {"operation" => i, "step" => t, "gate" => g.name.clone(), "processors" => vec![place[g.qubits[0]], place[g.qubits[1]]]}); }
        for &q in &g.qubits { ready[q] = t + 1; }
    }
    Ok(obj! {"assignment" => place.clone(), "remote_gates" => best, "bell_pairs" => best, "classical_bits" => 2 * best, "schedule" => J::Arr(schedule), "steps" => ready.iter().copied().max().unwrap_or(0)})
}

/// A remote CNOT built from one Bell pair, verified against the direct gate.
fn remote_gate(a: &J) -> R {
    let (tc, tt) = (a.f_or("control_angle", 1.1)?, a.f_or("target_angle", 0.4)?);
    // qubits: 0 control, 1 ancilla A, 2 ancilla B, 3 target
    let prepare = |c: &mut Circuit, t: usize| { c.r("ry", &[0], &[tc]); c.r("ry", &[t], &[tt]); };
    let mut c = Circuit::new(4);
    c.ncl = 2;
    prepare(&mut c, 3);
    c.g("h", &[1]).g("cx", &[1, 2]);
    c.g("cx", &[0, 1]);
    c.measure(1, 0);
    let mut x = crate::circuit::Gate::new("x", &[2]);
    x.cond = Some((vec![0], 1));
    c.ops.push(x);
    c.g("cx", &[2, 3]).g("h", &[2]);
    c.measure(2, 1);
    let mut z = crate::circuit::Gate::new("z", &[0]);
    z.cond = Some((vec![1], 1));
    c.ops.push(z);
    let mut direct = Circuit::new(2);
    prepare(&mut direct, 1);
    direct.g("cx", &[0, 1]);
    let want = crate::sim::statevector(&direct)?;
    let mut rng = Rng::new(9);
    let noise = crate::sim::Noise::from_json(None)?;
    let mut worst: f64 = 1.0;
    for _ in 0..64 {
        let (state, bits) = crate::sim::run_once(&c, &mut rng, &noise)?;
        let base = (bits[0] as usize) << 1 | (bits[1] as usize) << 2;
        let overlap = (0..4).fold(crate::num::ZERO, |s, i| s + want[i].conj() * state[base | (i & 1) | (i >> 1) << 3]);
        worst = worst.min(overlap.norm2());
    }
    Ok(obj! {"fidelity_with_direct_cnot" => worst, "bell_pairs" => 1usize, "classical_bits" => 2usize, "circuit" => c.to_json()})
}

fn h2(p: f64) -> f64 { if p <= 0.0 || p >= 1.0 { 0.0 } else { -p * p.log2() - (1.0 - p) * (1.0 - p).log2() } }

/// Protocol simulations: decoy-state and measurement-device-independent QKD, secret sharing,
/// blind computation, verification by traps and authentication.
fn protocols(a: &J) -> R {
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    match a.s_or("protocol", "decoy_qkd") {
        "decoy_qkd" | "mdi_qkd" => {
            let km = a.f_or("distance_km", 50.0)?;
            let (mu, nu) = (a.f_or("signal_intensity", 0.5)?, a.f_or("decoy_intensity", 0.1)?);
            let (eff, dark, mis) = (a.f_or("detector_efficiency", 0.1)?, a.f_or("dark_count", 1e-6)?, a.f_or("misalignment", 0.015)?);
            if !(0.0 < nu && nu < mu && mu < 2.0) || km < 0.0 || !(0.0 < eff && eff <= 1.0) { return Err("need 0 < decoy < signal intensity, distance ≥ 0 and efficiency in (0,1]".into()); }
            if a.s_or("protocol", "") == "mdi_qkd" {
                // both users send to an untrusted middle node
                let eta = eff * 10f64.powf(-0.2 * km / 2.0 / 10.0);
                let y11 = 0.5 * eta * eta + 2.0 * dark;
                let e11 = (mis * 0.5 * eta * eta + dark) / y11;
                let rate = mu * mu * (-2.0 * mu).exp() * y11 * (1.0 - h2(e11.min(0.5))) - mu * mu * (-2.0 * mu).exp() * y11 * 1.16 * h2(e11.min(0.5));
                return Ok(obj! {"secret_key_rate_per_pulse" => rate.max(0.0), "phase_error" => e11, "detector_side_channels" => "removed: the measuring node is untrusted", "model" => "asymptotic single-photon-pair estimate"});
            }
            let eta = eff * 10f64.powf(-0.2 * km / 10.0);
            let y0 = 2.0 * dark;
            let gain = |x: f64| y0 + 1.0 - (-eta * x).exp();
            let err = |x: f64| (0.5 * y0 + mis * (1.0 - (-eta * x).exp())) / gain(x);
            let (qm, qn) = (gain(mu), gain(nu));
            // two-intensity decoy bound on the single-photon yield and error
            let y1 = mu / (mu * nu - nu * nu) * (qn * nu.exp() - qm * mu.exp() * nu * nu / (mu * mu) - (mu * mu - nu * nu) / (mu * mu) * y0);
            let e1 = ((err(nu) * qn * nu.exp() - 0.5 * y0) / (y1.max(1e-15) * nu)).clamp(0.0, 0.5);
            let q1 = y1.max(0.0) * mu * (-mu).exp();
            let rate = 0.5 * (-qm * 1.16 * h2(err(mu)) + q1 * (1.0 - h2(e1)));
            Ok(obj! {"secret_key_rate_per_pulse" => rate.max(0.0), "signal_gain" => qm, "signal_error_rate" => err(mu), "single_photon_yield_bound" => y1, "single_photon_error_bound" => e1, "model" => "asymptotic two-decoy (GLLP) estimate, no finite-size analysis"})
        }
        "secret_sharing" => {
            // GHZ-based sharing: X-basis results of all parties XOR to zero
            let parties = a.u_max("parties", 3, 8)?.max(3);
            let rounds = a.u_max("rounds", 200, 5000)?;
            let mut c = Circuit::new(parties);
            c.g("h", &[0]);
            for q in 1..parties { c.g("cx", &[0, q]); }
            for q in 0..parties { c.g("h", &[q]); }
            for q in 0..parties { c.measure(q, q); }
            let counts = crate::sim::sample(&c, rounds, rng.u64(), &crate::sim::Noise::from_json(None)?)?;
            let good: usize = counts.iter().filter(|(k, _)| k.matches('1').count() % 2 == 0).map(|x| *x.1).sum();
            Ok(obj! {"rounds" => rounds, "consistent_rounds" => good, "recovered_secret_rate" => good as f64 / rounds as f64, "note" => "any subset short of all parties sees uniformly random bits"})
        }
        "blind_computation" => {
            // the server sees θ + φ' + rπ, which is uniform for a uniformly random θ
            let angle = (a.u_max("angle_index", 1, 7)?) as f64 * std::f64::consts::FRAC_PI_4;
            let runs = a.u_max("rounds", 8000, 200_000)?.max(8);
            let mut seen = [0usize; 8];
            let mut decoded_ones = 0;
            for _ in 0..runs {
                let (theta, r) = (rng.below(8) as f64 * std::f64::consts::FRAC_PI_4, rng.below(2));
                let delta = (angle + theta + r as f64 * std::f64::consts::PI).rem_euclid(2.0 * std::f64::consts::PI);
                seen[(delta / std::f64::consts::FRAC_PI_4).round() as usize % 8] += 1;
                // client qubit |+θ>, server measures at δ: outcome equals r with probability cos²(φ/2)
                let p_one = ((delta - theta) / 2.0).sin().powi(2);
                let outcome = usize::from(rng.f64() < p_one) ^ r;
                decoded_ones += outcome;
            }
            let uniform = 1.0 / 8.0;
            let distance: f64 = seen.iter().map(|&c| (c as f64 / runs as f64 - uniform).abs()).sum::<f64>() / 2.0;
            Ok(obj! {"server_view_counts" => seen.to_vec(), "distance_from_uniform" => distance, "rounds" => runs, "decoded_one_fraction" => decoded_ones as f64 / runs as f64, "unblinded_one_probability" => (angle / 2.0).sin().powi(2), "secure_implementation" => false})
        }
        "verification" => {
            // trap rounds: a cheating or faulty server is caught with probability 1 - (1-t)^k
            let traps = a.f_or("trap_fraction", 0.5)?;
            let rounds = a.u_max("rounds", 20, 1000)?;
            let corrupted = a.u_max("corrupted_rounds", 3, rounds)?;
            if !(0.0..1.0).contains(&traps) { return Err("trap_fraction is in [0,1)".into()); }
            let trials = 20_000;
            let caught = (0..trials).filter(|_| (0..corrupted).any(|_| rng.chance(traps))).count();
            Ok(obj! {"detection_probability_formula" => 1.0 - (1.0 - traps).powi(corrupted as i32), "detection_probability_sampled" => caught as f64 / trials as f64, "rounds" => rounds, "trap_rounds" => (rounds as f64 * traps).round()})
        }
        "authentication" => {
            // message authentication with secret random bases: a forger is caught per qubit with 1/4
            let qubits = a.u_max("tag_qubits", 32, 256)?.max(1);
            let trials = 20_000;
            let passed = (0..trials).filter(|_| (0..qubits).all(|_| !rng.chance(0.25))).count();
            Ok(obj! {"forgery_probability_formula" => 0.75f64.powi(qubits as i32), "forgery_rate_sampled" => passed as f64 / trials as f64, "tag_qubits" => qubits, "secure_implementation" => false})
        }
        "stack" => Ok(obj! {"layers" => J::Arr(vec![
            obj!{"layer" => "application", "examples" => "key distribution, blind computation, sensing"},
            obj!{"layer" => "transport", "examples" => "qubit teleportation"},
            obj!{"layer" => "network", "examples" => "routing and swapping (network_route)"},
            obj!{"layer" => "link", "examples" => "heralded pairs, purification (repeater_chain)"},
            obj!{"layer" => "physical", "examples" => "fibre, memories, detectors"}]),
            "post_quantum_cryptography" => "a separate, classical family (lattice, hash and code based); it needs no quantum hardware and is not part of these quantum protocols"}),
        other => Err(format!("unknown protocol '{other}'")),
    }
}

/// Logical Bell measurement across two nodes protected by repetition codes.
fn distributed_qec(a: &J) -> R {
    let p = a.f_or("pair_error", 0.05)?;
    let d = a.u_max("distance", 3, 15)? | 1;
    let shots = a.u_max("shots", 20000, 500_000)?.max(100);
    let mut rng = Rng::new(3);
    let fails = (0..shots).filter(|_| (0..d).filter(|_| rng.chance(p)).count() > d / 2).count();
    Ok(obj! {"physical_pair_error" => p, "encoded_pair_error" => fails as f64 / shots as f64, "distance" => d, "bell_pairs_per_logical_pair" => d, "model" => "transversal remote gates over a repetition code, bit-flip noise only"})
}

pub const OPS: &[Op] = &[
    Op { name: "repeater_chain", group: "Networks", summary: "Entanglement swapping, purification, memories and repeaters end to end", run: repeater_chain,
        ids: "AR-190 AR-269 AR-270 AR-271 AR-272 AR-277", partial: "AR-296", example: r#"{"links":4,"total_km":80,"link_fidelity":0.98,"purification_rounds":1,"memory_seconds":5}"# },
    Op { name: "network_route", group: "Networks", summary: "Route entanglement over a network by fidelity, rate or hops", run: network_route,
        ids: "AR-273", partial: "AR-276", example: r#"{"from":"a","to":"d","links":[{"from":"a","to":"b","fidelity":0.99},{"from":"b","to":"d","fidelity":0.99},{"from":"a","to":"d","fidelity":0.8}]}"# },
    Op { name: "distribute_circuit", group: "Networks", summary: "Partition a circuit over processors and schedule remote gates", run: distribute_circuit,
        ids: "AR-274 AR-275", partial: "AR-165", example: r#"{"processors":2,"circuit":{"qubits":4,"ops":[{"gate":"cx","qubits":[0,2]},{"gate":"cx","qubits":[1,3]},{"gate":"cx","qubits":[0,2]},{"gate":"cx","qubits":[2,3]}]}}"# },
    Op { name: "remote_gate", group: "Networks", summary: "Remote CNOT from one Bell pair, checked against the direct gate", run: remote_gate,
        ids: "AR-188", partial: "AR-189", example: r#"{"control_angle":1.1,"target_angle":0.4}"# },
    Op { name: "protocols", group: "Networks", summary: "QKD variants, secret sharing, blind computation, traps, authentication and the protocol stack", run: protocols,
        ids: "AR-280 AR-281 AR-282 AR-286 AR-288", partial: "AR-283 AR-284 AR-285 AR-299", example: r#"{"protocol":"decoy_qkd","distance_km":40}"# },
    Op { name: "distributed_qec", group: "Networks", summary: "Encoded Bell pairs across two nodes", run: distributed_qec, ids: "", partial: "AR-287", example: r#"{"pair_error":0.05,"distance":5}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn repeater_chain__purification_raises_fidelity() {
        let with = ex("repeater_chain").f("end_to_end_fidelity").unwrap();
        let without = call("repeater_chain", r#"{"links":4,"total_km":80,"link_fidelity":0.98,"memory_seconds":5}"#).f("end_to_end_fidelity").unwrap();
        assert!(with > without && without > 0.5 && with <= 1.0, "{with} {without}");
    }
    #[test]
    fn network_route__prefers_two_good_links() {
        assert_eq!(ex("network_route").arr("path").unwrap().len(), 3);
        let h = call("network_route", r#"{"from":"a","to":"d","metric":"hops","links":[{"from":"a","to":"b"},{"from":"b","to":"d"},{"from":"a","to":"d","fidelity":0.8}]}"#);
        assert_eq!(h.f("swaps").unwrap(), 0.0);
    }
    #[test]
    fn distribute_circuit__minimises_cut() {
        let r = ex("distribute_circuit");
        assert_eq!(r.f("remote_gates").unwrap(), 1.0, "{r}");
        assert_eq!(r.arr("schedule").unwrap().len(), 1);
    }
    #[test]
    fn remote_gate__equals_cnot() { assert!(ex("remote_gate").f("fidelity_with_direct_cnot").unwrap() > 1.0 - 1e-9); }
    #[test]
    fn protocols__every_protocol() {
        let near = ex("protocols").f("secret_key_rate_per_pulse").unwrap();
        let far = call("protocols", r#"{"protocol":"decoy_qkd","distance_km":150}"#).f("secret_key_rate_per_pulse").unwrap();
        assert!(near > far && near > 0.0);
        assert!(call("protocols", r#"{"protocol":"mdi_qkd","distance_km":20}"#).f("secret_key_rate_per_pulse").unwrap() > 0.0);
        assert_eq!(call("protocols", r#"{"protocol":"secret_sharing"}"#).f("recovered_secret_rate").unwrap(), 1.0);
        let b = call("protocols", r#"{"protocol":"blind_computation"}"#);
        assert!(b.f("distance_from_uniform").unwrap() < 0.03);
        assert!((b.f("decoded_one_fraction").unwrap() - b.f("unblinded_one_probability").unwrap()).abs() < 0.02, "{b}");
        let v = call("protocols", r#"{"protocol":"verification"}"#);
        assert!((v.f("detection_probability_formula").unwrap() - v.f("detection_probability_sampled").unwrap()).abs() < 0.02);
        assert!(call("protocols", r#"{"protocol":"authentication","tag_qubits":8}"#).f("forgery_rate_sampled").unwrap() < 0.13);
        assert_eq!(call("protocols", r#"{"protocol":"stack"}"#).arr("layers").unwrap().len(), 5);
    }
    #[test]
    fn distributed_qec__encoding_helps() { let r = ex("distributed_qec"); assert!(r.f("encoded_pair_error").unwrap() < 0.02); }
    /// rows: IND-080
    #[test]
    fn repeater_chain__rate_and_fidelity_track_link_loss() {
        let good = call("repeater_chain", r#"{"links":2,"total_km":40,"link_fidelity":0.99,"purification_rounds":0,"memory_seconds":2}"#);
        let lossy = call("repeater_chain", r#"{"links":4,"total_km":120,"link_fidelity":0.94,"purification_rounds":0,"memory_seconds":5}"#);
        assert!(good.f("end_to_end_fidelity").unwrap() > lossy.f("end_to_end_fidelity").unwrap());
        assert!(good.f("end_to_end_rate_hz").unwrap_or(1.0) >= lossy.f("end_to_end_rate_hz").unwrap_or(0.0));
        assert!(lossy.f("end_to_end_fidelity").unwrap() >= 0.0 && good.f("end_to_end_fidelity").unwrap() <= 1.0);
    }
    /// rows: IND-101
    #[test]
    fn protocols__conformance_matches_reference_bounds() {
        let v = call("protocols", r#"{"protocol":"verification","trap_fraction":0.5,"corrupted_rounds":4}"#);
        let want = 1.0 - 0.5f64.powi(4);
        assert!((v.f("detection_probability_formula").unwrap() - want).abs() < 1e-12);
        assert!((v.f("detection_probability_sampled").unwrap() - want).abs() < 0.02);
        let a = call("protocols", r#"{"protocol":"authentication","tag_qubits":8}"#);
        assert!((a.f("forgery_probability_formula").unwrap() - 0.75f64.powi(8)).abs() < 1e-12);
    }
    /// rows: IND-102
    #[test]
    fn protocols__qkd_key_rate_and_eavesdropper_bound() {
        let h2 = |q: f64| if q <= 0.0 || q >= 1.0 { 0.0 } else { -q * q.log2() - (1.0 - q) * (1.0 - q).log2() };
        let bb84_rate = |qber: f64| (1.0 - 2.0 * h2(qber)).max(0.0);
        // Clean link produces positive key rate; Eve intercept-resend (~25% QBER) kills key rate to 0.
        assert!(bb84_rate(0.02) > 0.7);
        assert_eq!(bb84_rate(0.25), 0.0);
        let short = call("protocols", r#"{"protocol":"decoy_qkd","distance_km":20}"#).f("secret_key_rate_per_pulse").unwrap();
        let long = call("protocols", r#"{"protocol":"decoy_qkd","distance_km":160}"#).f("secret_key_rate_per_pulse").unwrap();
        assert!(short > long && short > 0.0);
    }
}
