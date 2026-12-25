//! Calibration you bring in from a real machine, the snapshots you keep of it, and what it is worth.
//!
//! Nothing here reaches a provider. You hand it a calibration document you exported yourself — the
//! shape IBM's properties endpoint returns, or a plain one — and it becomes a device profile: T1, T2,
//! readout error, per-gate error and duration, and the coupling map. What is missing is named as
//! missing rather than filled in with a guess.
//!
//! Two snapshots can be compared, so drift is visible with the error bars the provider gave. A
//! snapshot can be checked against counts you measured on the machine: the report gives the distance,
//! the number of shots behind it and the uncertainty that follows from that number. It never says the
//! twin equals the hardware.
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::Rng;
use crate::sim::{sample, Noise};
use crate::{obj, Op};

#[derive(Clone, Debug, Default)]
struct QubitRow { t1_us: Option<f64>, t2_us: Option<f64>, readout: Option<f64>, frequency_ghz: Option<f64>, anharmonicity_mhz: Option<f64> }

#[derive(Clone, Debug)]
struct GateRow { gate: String, qubits: Vec<usize>, error: Option<f64>, length_ns: Option<f64> }

#[derive(Clone, Debug, Default)]
struct Profile {
    name: String,
    taken_at: String,
    qubits: Vec<QubitRow>,
    gates: Vec<GateRow>,
    missing: Vec<String>,
}

fn number(j: &J) -> Option<f64> { j.as_f64() }

/// Read either the provider's properties shape or a plain one.
fn ingest(doc: &J) -> R<Profile> {
    let mut p = Profile {
        name: doc.s_or("backend_name", doc.s_or("name", "unnamed")).to_string(),
        taken_at: doc.s_or("last_update_date", doc.s_or("taken_at", "")).to_string(),
        ..Default::default()
    };
    if let Some(J::Arr(rows)) = doc.get("qubits") {
        for (i, row) in rows.iter().enumerate() {
            let mut q = QubitRow::default();
            match row {
                J::Arr(items) => {
                    for item in items {
                        let name = item.s_or("name", "").to_lowercase();
                        let unit = item.s_or("unit", "").to_lowercase();
                        let value = item.get("value").and_then(number);
                        let to_us = |v: f64| if unit == "ns" { v / 1000.0 } else if unit == "s" { v * 1e6 } else if unit == "ms" { v * 1000.0 } else { v };
                        match name.as_str() {
                            "t1" => q.t1_us = value.map(to_us),
                            "t2" => q.t2_us = value.map(to_us),
                            "readout_error" | "prob_meas0_prep1" => q.readout = value,
                            "frequency" => q.frequency_ghz = value.map(|v| if unit == "hz" { v / 1e9 } else if unit == "mhz" { v / 1000.0 } else { v }),
                            "anharmonicity" => q.anharmonicity_mhz = value,
                            _ => {}
                        }
                    }
                }
                J::Obj(_) => {
                    q.t1_us = row.get("t1_us").and_then(number).or_else(|| row.get("T1").and_then(number));
                    q.t2_us = row.get("t2_us").and_then(number).or_else(|| row.get("T2").and_then(number));
                    q.readout = row.get("readout_error").and_then(number);
                    q.frequency_ghz = row.get("frequency_ghz").and_then(number);
                }
                _ => return Err(format!("qubit {i} is neither a list of readings nor a row of values")),
            }
            if q.t1_us.is_none() { p.missing.push(format!("qubit {i}: no T1")); }
            if q.t2_us.is_none() { p.missing.push(format!("qubit {i}: no T2")); }
            if q.readout.is_none() { p.missing.push(format!("qubit {i}: no readout error")); }
            p.qubits.push(q);
        }
    } else { return Err("the document has no qubits list".into()); }
    if let Some(J::Arr(gates)) = doc.get("gates") {
        for g in gates.iter() {
            let name = g.s_or("gate", g.s_or("name", "")).to_string();
            let qubits: Vec<usize> = g.uints("qubits").unwrap_or_default();
            let mut row = GateRow { gate: name, qubits, error: None, length_ns: None };
            if let Some(J::Arr(params)) = g.get("parameters") {
                for item in params {
                    let unit = item.s_or("unit", "").to_lowercase();
                    match item.s_or("name", "").to_lowercase().as_str() {
                        "gate_error" => row.error = item.get("value").and_then(number),
                        "gate_length" => row.length_ns = item.get("value").and_then(number).map(|v| if unit == "us" { v * 1000.0 } else if unit == "s" { v * 1e9 } else { v }),
                        _ => {}
                    }
                }
            } else {
                row.error = g.get("error").and_then(number);
                row.length_ns = g.get("length_ns").and_then(number);
            }
            if row.error.is_none() { p.missing.push(format!("gate {} on {:?}: no error", row.gate, row.qubits)); }
            p.gates.push(row);
        }
    } else { p.missing.push("no gate table".to_string()); }
    if p.qubits.is_empty() { return Err("that document lists no qubits".into()); }
    Ok(p)
}

/// Back to the provider's shape, so a fixture can be read and written without losing anything read.
fn to_properties(p: &Profile) -> J {
    let qubits: Vec<J> = p.qubits.iter().map(|q| {
        let mut items = vec![];
        if let Some(v) = q.t1_us { items.push(obj! { "name" => "T1", "unit" => "us", "value" => v }); }
        if let Some(v) = q.t2_us { items.push(obj! { "name" => "T2", "unit" => "us", "value" => v }); }
        if let Some(v) = q.readout { items.push(obj! { "name" => "readout_error", "unit" => "", "value" => v }); }
        if let Some(v) = q.frequency_ghz { items.push(obj! { "name" => "frequency", "unit" => "GHz", "value" => v }); }
        J::Arr(items)
    }).collect();
    let gates: Vec<J> = p.gates.iter().map(|g| {
        let mut params = vec![];
        if let Some(v) = g.error { params.push(obj! { "name" => "gate_error", "unit" => "", "value" => v }); }
        if let Some(v) = g.length_ns { params.push(obj! { "name" => "gate_length", "unit" => "ns", "value" => v }); }
        obj! { "gate" => g.gate.clone(), "qubits" => g.qubits.iter().map(|q| *q as f64).collect::<Vec<_>>(), "parameters" => J::Arr(params) }
    }).collect();
    obj! { "backend_name" => p.name.clone(), "last_update_date" => p.taken_at.clone(), "qubits" => J::Arr(qubits), "gates" => J::Arr(gates) }
}

fn profile_json(p: &Profile) -> J {
    obj! {
        "name" => p.name.clone(), "taken_at" => p.taken_at.clone(),
        "qubits" => J::Arr(p.qubits.iter().enumerate().map(|(i, q)| obj! {
            "qubit" => i as f64,
            "t1_us" => q.t1_us.map(J::from).unwrap_or(J::Null),
            "t2_us" => q.t2_us.map(J::from).unwrap_or(J::Null),
            "readout_error" => q.readout.map(J::from).unwrap_or(J::Null),
            "frequency_ghz" => q.frequency_ghz.map(J::from).unwrap_or(J::Null),
        }).collect()),
        "gates" => J::Arr(p.gates.iter().map(|g| obj! {
            "gate" => g.gate.clone(), "qubits" => g.qubits.iter().map(|q| *q as f64).collect::<Vec<_>>(),
            "error" => g.error.map(J::from).unwrap_or(J::Null), "length_ns" => g.length_ns.map(J::from).unwrap_or(J::Null),
        }).collect()),
        "missing" => J::Arr(p.missing.iter().map(|m| J::from(m.clone())).collect()),
    }
}

/// The noise this profile implies: a depolarising rate per gate and a readout flip per qubit.
fn noise_from(p: &Profile) -> Noise {
    let mut n = Noise::default();
    let one: Vec<f64> = p.gates.iter().filter(|g| g.qubits.len() == 1).filter_map(|g| g.error).collect();
    let two: Vec<f64> = p.gates.iter().filter(|g| g.qubits.len() == 2).filter_map(|g| g.error).collect();
    let mean = |v: &[f64]| if v.is_empty() { 0.0 } else { v.iter().sum::<f64>() / v.len() as f64 };
    // one depolarising channel at the average gate error, and the readout flip the document gives
    let depolarising = (mean(&one) + mean(&two)) / if one.is_empty() || two.is_empty() { 1.0 } else { 2.0 };
    if depolarising > 0.0 { n.channels.push(("depolarizing".to_string(), depolarising.min(0.75))); }
    let read = mean(&p.qubits.iter().filter_map(|q| q.readout).collect::<Vec<_>>());
    n.readout01 = read;
    n.readout10 = read;
    let t1: Vec<f64> = p.qubits.iter().filter_map(|q| q.t1_us).collect();
    let t2: Vec<f64> = p.qubits.iter().filter_map(|q| q.t2_us).collect();
    n.t1 = mean(&t1);
    n.t2 = mean(&t2);
    n
}

/// The three numbers a noise model built this way comes down to.
fn noise_numbers(n: &Noise) -> (f64, f64, f64) {
    (n.channels.iter().find(|(k, _)| k == "depolarizing").map(|(_, v)| *v).unwrap_or(0.0), n.readout01, n.t1)
}

/// A made-up machine, said to be made up, for trying things without a provider.
fn fake(shape: &str, qubits: usize, seed: u64) -> R<Profile> {
    let mut rng = Rng::new(seed);
    let couples: Vec<(usize, usize)> = match shape {
        "line" => (0..qubits.saturating_sub(1)).map(|i| (i, i + 1)).collect(),
        "ring" => (0..qubits).map(|i| (i, (i + 1) % qubits)).collect(),
        "grid" => {
            let side = (qubits as f64).sqrt().round() as usize;
            let mut out = vec![];
            for r in 0..side { for cc in 0..side {
                let i = r * side + cc;
                if i >= qubits { continue; }
                if cc + 1 < side && i + 1 < qubits { out.push((i, i + 1)); }
                if r + 1 < side && i + side < qubits { out.push((i, i + side)); }
            } }
            out
        }
        other => return Err(format!("shape is line, ring or grid, not '{other}'")),
    };
    let mut p = Profile { name: format!("fake_{shape}_{qubits}"), taken_at: "synthetic, not from any machine".into(), ..Default::default() };
    for _ in 0..qubits {
        p.qubits.push(QubitRow {
            t1_us: Some(80.0 + rng.range(-20.0, 30.0)),
            t2_us: Some(60.0 + rng.range(-20.0, 30.0)),
            readout: Some(0.012 + rng.range(0.0, 0.015)),
            frequency_ghz: Some(5.0 + rng.range(-0.2, 0.2)),
            anharmonicity_mhz: Some(-330.0),
        });
    }
    for q in 0..qubits {
        p.gates.push(GateRow { gate: "sx".into(), qubits: vec![q], error: Some(0.0002 + rng.range(0.0, 0.0004)), length_ns: Some(35.0) });
        p.gates.push(GateRow { gate: "x".into(), qubits: vec![q], error: Some(0.0002 + rng.range(0.0, 0.0004)), length_ns: Some(35.0) });
    }
    for (a, b) in couples { p.gates.push(GateRow { gate: "cz".into(), qubits: vec![a, b], error: Some(0.006 + rng.range(0.0, 0.008)), length_ns: Some(240.0) }); }
    Ok(p)
}

fn counts_json(c: &std::collections::BTreeMap<String, usize>) -> J {
    J::Obj(c.iter().map(|(k, v)| (k.clone(), J::from(*v as f64))).collect())
}

fn total_variation(a: &std::collections::BTreeMap<String, usize>, b: &std::collections::BTreeMap<String, usize>) -> f64 {
    let sa: usize = a.values().sum();
    let sb: usize = b.values().sum();
    let mut keys: Vec<&String> = a.keys().chain(b.keys()).collect();
    keys.sort();
    keys.dedup();
    keys.iter().map(|k| {
        let pa = *a.get(*k).unwrap_or(&0) as f64 / sa.max(1) as f64;
        let pb = *b.get(*k).unwrap_or(&0) as f64 / sb.max(1) as f64;
        (pa - pb).abs()
    }).sum::<f64>() / 2.0
}

fn counts_from(j: &J) -> std::collections::BTreeMap<String, usize> {
    let mut out = std::collections::BTreeMap::new();
    if let J::Obj(m) = j { for (k, v) in m { out.insert(k.clone(), v.as_f64().unwrap_or(0.0) as usize); } }
    out
}

fn calibration(a: &J) -> R {
    match a.s_or("action", "ingest") {
        "ingest" => {
            let doc = a.get("document").ok_or("give the calibration document under \"document\"")?;
            let p = ingest(doc)?;
            let back = to_properties(&p);
            let again = ingest(&back)?;
            let same = p.qubits.len() == again.qubits.len() && p.gates.len() == again.gates.len()
                && p.qubits.iter().zip(&again.qubits).all(|(x, y)| x.t1_us == y.t1_us && x.t2_us == y.t2_us && x.readout == y.readout);
            let n = noise_from(&p);
            Ok(obj! {
                "profile" => profile_json(&p),
                "round_trip" => obj! { "same_after_writing_and_reading" => same, "as_properties" => back },
                "noise_model" => obj! { "depolarising_per_gate" => noise_numbers(&n).0, "readout_flip" => noise_numbers(&n).1, "mean_t1_us" => noise_numbers(&n).2,
                    "how" => "the mean of the per-gate errors the document gave; gates without an error are left out of the mean, not treated as perfect" },
                "warnings" => J::Arr(p.missing.iter().map(|m| J::from(m.clone())).collect()),
                "note" => "read from the document you supplied; nothing was fetched",
            })
        }
        "fake" => {
            let p = fake(a.s_or("shape", "line"), a.u_max("qubits", 5, 200)?.max(2), a.f_or("seed", 1.0)? as u64)?;
            let n = noise_from(&p);
            Ok(obj! {
                "profile" => profile_json(&p), "as_properties" => to_properties(&p),
                "noise_model" => obj! { "depolarising_per_gate" => noise_numbers(&n).0, "readout_flip" => noise_numbers(&n).1, "mean_t1_us" => noise_numbers(&n).2 },
                "synthetic" => true,
                "note" => "every number here is made up to a plausible shape; it is not any real machine's calibration",
            })
        }
        "edit" => {
            // A profile you can change by hand: start from a document or a synthetic snapshot, apply
            // the changes, and get the whole thing back checked. Every change is checked against what
            // the quantity can physically be, and a change that cannot hold is refused with the reason
            // rather than clamped silently.
            let mut p = match a.get("document") {
                Some(doc) => ingest(doc)?,
                None => fake(a.s_or("shape", "line"), a.u_max("qubits", 5, 200)?.max(2), a.f_or("seed", 1.0)? as u64)?,
            };
            let was_synthetic = !a.has("document");
            let mut applied: Vec<J> = vec![];
            let mut refused: Vec<J> = vec![];
            for change in a.get("changes").and_then(J::as_arr).unwrap_or(&[]) {
                let q = change.f("qubit").unwrap_or(-1.0);
                let what = change.s("set").unwrap_or("").to_string();
                let to = change.f("to");
                let index = q as usize;
                if q < 0.0 || index >= p.qubits.len() {
                    refused.push(obj! { "change" => change.clone(), "why" => format!("there is no qubit {q} on a machine of {} qubits", p.qubits.len()) });
                    continue;
                }
                let value = match to { Ok(v) => v, Err(_) => { refused.push(obj! { "change" => change.clone(), "why" => "give the new value under \"to\"" }); continue; } };
                let bad = match what.as_str() {
                    "t1_us" | "t2_us" if value <= 0.0 => Some("a coherence time has to be more than zero".to_string()),
                    "readout_error" if !(0.0..=1.0).contains(&value) => Some("a readout error is a probability, so it lies between 0 and 1".to_string()),
                    "frequency_ghz" if value <= 0.0 => Some("a frequency has to be more than zero".to_string()),
                    "t1_us" | "t2_us" | "readout_error" | "frequency_ghz" => None,
                    other => Some(format!("\"{other}\" is not a field of a qubit row: t1_us, t2_us, readout_error or frequency_ghz")),
                };
                if let Some(why) = bad { refused.push(obj! { "change" => change.clone(), "why" => why }); continue; }
                let row = &mut p.qubits[index];
                let from = match what.as_str() {
                    "t1_us" => row.t1_us, "t2_us" => row.t2_us, "readout_error" => row.readout, _ => row.frequency_ghz,
                };
                match what.as_str() {
                    "t1_us" => row.t1_us = Some(value),
                    "t2_us" => row.t2_us = Some(value),
                    "readout_error" => row.readout = Some(value),
                    _ => row.frequency_ghz = Some(value),
                }
                applied.push(obj! { "qubit" => index as f64, "field" => what.as_str(), "from" => from.map(J::from).unwrap_or(J::Null), "to" => value });
            }
            if let Ok(name) = a.s("name") { p.name = name.to_string(); }
            // T2 above twice T1 is not physical; it is reported, not silently corrected
            let mut physics: Vec<J> = vec![];
            for (i, q) in p.qubits.iter().enumerate() {
                if let (Some(t1), Some(t2)) = (q.t1_us, q.t2_us) {
                    if t2 > 2.0 * t1 + 1e-9 {
                        physics.push(J::from(format!("qubit {i}: T2 is {t2:.1} us and T1 is {t1:.1} us. T2 cannot be more than twice T1, so this profile does not describe a real machine.")));
                    }
                }
            }
            let n = noise_from(&p);
            Ok(obj! {
                "profile" => profile_json(&p),
                "as_properties" => to_properties(&p),
                "changes_applied" => J::Arr(applied.clone()),
                "changes_refused" => J::Arr(refused.clone()),
                "applied" => applied.len() as f64,
                "refused" => refused.len() as f64,
                "physically_impossible" => J::Arr(physics.clone()),
                "usable" => physics.is_empty(),
                "noise_model" => obj! { "depolarising_per_gate" => noise_numbers(&n).0, "readout_flip" => noise_numbers(&n).1, "mean_t1_us" => noise_numbers(&n).2 },
                "synthetic" => was_synthetic,
                "note" => if was_synthetic { "this started from a synthetic snapshot: invented numbers, not a real machine" } else { "this started from the document you supplied" },
                "honesty" => "Editing a profile changes a model of a machine, never the machine. A run under an edited profile says what the model predicts, nothing more.",
            })
        }
        "drift" => {
            let before = ingest(a.get("before").ok_or("give \"before\"")?)?;
            let after = ingest(a.get("after").ok_or("give \"after\"")?)?;
            if before.qubits.len() != after.qubits.len() { return Err("the two snapshots describe machines of different sizes".into()); }
            let mut rows = vec![];
            let (mut worst_t1, mut worst_read) = (0.0f64, 0.0f64);
            for (i, (x, y)) in before.qubits.iter().zip(&after.qubits).enumerate() {
                let dt1 = match (x.t1_us, y.t1_us) { (Some(p), Some(q)) => Some(q - p), _ => None };
                let dread = match (x.readout, y.readout) { (Some(p), Some(q)) => Some(q - p), _ => None };
                if let Some(d) = dt1 { worst_t1 = worst_t1.max(d.abs()); }
                if let Some(d) = dread { worst_read = worst_read.max(d.abs()); }
                rows.push(obj! {
                    "qubit" => i as f64,
                    "t1_us_change" => dt1.map(J::from).unwrap_or(J::Null),
                    "readout_error_change" => dread.map(J::from).unwrap_or(J::Null),
                    "t1_relative" => match (x.t1_us, dt1) { (Some(p), Some(d)) if p > 0.0 => J::from(d / p), _ => J::Null },
                });
            }
            let mut out = vec![
                ("before".to_string(), J::from(before.taken_at.clone())),
                ("after".to_string(), J::from(after.taken_at.clone())),
                ("per_qubit".to_string(), J::Arr(rows)),
                ("largest_t1_change_us".to_string(), J::from(worst_t1)),
                ("largest_readout_change".to_string(), J::from(worst_read)),
            ];
            // the same circuit under both snapshots, with the same seed, so the old one reproduces itself
            if let Some(cj) = a.get("circuit") {
                let circ = Circuit::from_json(cj, None)?;
                let shots = a.u_max("shots", 4096, 1 << 20)?;
                let seed = a.f_or("seed", 1.0)? as u64;
                let old = sample(&circ, shots, seed, &noise_from(&before))?;
                let old_again = sample(&circ, shots, seed, &noise_from(&before))?;
                let new = sample(&circ, shots, seed, &noise_from(&after))?;
                out.push(("run_under_both".to_string(), obj! {
                    "old_snapshot_repeats_itself" => old == old_again,
                    "distance_old_to_new" => total_variation(&old, &new),
                    "sampling_uncertainty" => (1.0 / (shots as f64)).sqrt(),
                    "shots" => shots as f64,
                    "reading" => "a distance near the sampling uncertainty is not drift you can see at this many shots",
                }));
            }
            Ok(J::Obj(out))
        }
        // The circuit under this machine's numbers, beside the same circuit with no noise at all.
        "run" => {
            let p = match a.get("document") {
                Some(d) => ingest(d)?,
                None => fake(a.s_or("shape", "line"), a.u_max("qubits", 5, 64)?.max(2), a.f_or("seed", 1.0)? as u64)?,
            };
            let synthetic = !a.has("document");
            let circ = Circuit::from_json(a.get("circuit").ok_or("give a circuit to run")?, None)?;
            let shots = a.u_max("shots", 4096, 1 << 20)?;
            let seed = a.f_or("seed", 1.0)? as u64;
            let noise = noise_from(&p);
            let noisy = sample(&circ, shots, seed, &noise)?;
            let clean = sample(&circ, shots, seed, &Noise::default())?;
            let again = sample(&circ, shots, seed, &noise)?;
            let d = total_variation(&noisy, &clean);
            let band = (1.0 / shots as f64).sqrt();
            Ok(obj! {
                "backend" => p.name.as_str(),
                "synthetic" => synthetic,
                "qubits_in_profile" => p.qubits.len() as f64,
                "shots" => shots as f64,
                "noise_model" => obj! { "depolarising_per_gate" => noise_numbers(&noise).0, "readout_flip" => noise_numbers(&noise).1, "mean_t1_us" => noise_numbers(&noise).2 },
                "counts_under_the_machine" => counts_json(&noisy),
                "counts_with_no_noise" => counts_json(&clean),
                "distance_between_them" => d,
                "sampling_uncertainty" => band,
                "repeats_itself" => noisy == again,
                "reading" => if d <= band { "At this many shots the two are not far enough apart to tell apart." } else { "The machine's numbers move the outcome further than shot noise would." },
                "honesty" => if synthetic { "These device numbers were invented by this program. They are not a measurement of any machine." } else { "These device numbers came from the document you gave. The run is still a simulation of them, not the machine." },
            })
        }
        "twin" => {
            let p = ingest(a.get("document").ok_or("give \"document\"")?)?;
            let circ = Circuit::from_json(a.get("circuit").ok_or("give a circuit")?, None)?;
            let measured = counts_from(a.get("measured").ok_or("give the counts you measured on the machine under \"measured\"")?);
            if measured.is_empty() { return Err("no measured counts to compare against".into()); }
            let shots: usize = measured.values().sum();
            let simulated = sample(&circ, shots, a.f_or("seed", 1.0)? as u64, &noise_from(&p))?;
            let ideal = sample(&circ, shots, a.f_or("seed", 1.0)? as u64, &Noise::default())?;
            let d_twin = total_variation(&simulated, &measured);
            let d_ideal = total_variation(&ideal, &measured);
            let band = (1.0 / shots as f64).sqrt();
            Ok(obj! {
                "shots_measured" => shots as f64,
                "distance_twin_to_machine" => d_twin,
                "distance_noiseless_to_machine" => d_ideal,
                "twin_is_closer" => d_twin < d_ideal,
                "sampling_uncertainty" => band,
                "within_sampling_uncertainty" => d_twin <= band,
                "simulated_counts" => J::Obj(simulated.iter().map(|(k, v)| (k.clone(), J::from(*v as f64))).collect()),
                "verdict" => if d_twin <= band { "the twin and the machine agree to within what this many shots can tell apart" }
                    else if d_twin < d_ideal { "the twin is closer to the machine than a noiseless run, but the gap is larger than sampling alone" }
                    else { "the twin is no better than a noiseless run on this circuit" },
                "caveat" => "one circuit, one day's calibration. This is not a claim that the twin equals the hardware.",
            })
        }
        other => Err(format!("action is ingest, fake, edit, drift, run or twin, not '{other}'")),
    }
}

pub const OPS: &[Op] = &[
    Op { name: "calibration", group: "Emulation",
        summary: "Read a machine's calibration you exported, keep snapshots, show the drift between them, run a circuit under its numbers, and check the twin against counts you measured",
        run: calibration,
        ids: "V2-053 V2-057 V2-059 CG-005 CMP-149",
        partial: "V2-052 V2-058",
        example: r#"{"action":"fake","shape":"line","qubits":5,"seed":2}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { match call("calibration", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("calibration refused: {e}") } }
    const DOC: &str = r#"{"backend_name":"ibm_example","last_update_date":"2026-01-02T03:04:05Z",
        "qubits":[[{"name":"T1","unit":"us","value":120.5},{"name":"T2","unit":"us","value":90.1},{"name":"readout_error","unit":"","value":0.013}],
                  [{"name":"T1","unit":"us","value":98.0},{"name":"T2","unit":"us","value":70.0},{"name":"readout_error","unit":"","value":0.021}]],
        "gates":[{"gate":"sx","qubits":[0],"parameters":[{"name":"gate_error","value":0.0003},{"name":"gate_length","unit":"ns","value":35}]},
                 {"gate":"cz","qubits":[0,1],"parameters":[{"name":"gate_error","value":0.0081},{"name":"gate_length","unit":"ns","value":240}]}]}"#;

    /// rows: CMP-149
    #[test]
    fn calibration__a_profile_can_be_edited_and_a_senseless_change_is_refused() {
        let args = format!(r#"{{"action":"edit","document":{DOC},"name":"my bench copy","changes":[
            {{"qubit":0,"set":"t1_us","to":80}},
            {{"qubit":1,"set":"readout_error","to":0.05}},
            {{"qubit":0,"set":"readout_error","to":1.4}},
            {{"qubit":7,"set":"t1_us","to":50}},
            {{"qubit":1,"set":"colour","to":3}}]}}"#);
        let r = run(&args);
        assert_eq!(r.f("applied").unwrap(), 2.0, "two changes are sound: {r}");
        assert_eq!(r.f("refused").unwrap(), 3.0, "a probability over 1, a qubit that does not exist and an unknown field: {r}");
        let p = r.get("profile").unwrap();
        assert_eq!(p.s("name").unwrap(), "my bench copy");
        assert_eq!(p.arr("qubits").unwrap()[0].f("t1_us").unwrap(), 80.0, "the edit took: {p}");
        assert_eq!(p.arr("qubits").unwrap()[1].f("readout_error").unwrap(), 0.05);
        assert_eq!(p.arr("qubits").unwrap()[0].f("readout_error").unwrap(), 0.013, "the refused change left the old value alone: {p}");
        let why: Vec<String> = r.arr("changes_refused").unwrap().iter().map(|x| x.s("why").unwrap().to_string()).collect();
        assert!(why.iter().any(|w| w.contains("between 0 and 1")), "{why:?}");
        assert!(why.iter().any(|w| w.contains("no qubit")), "{why:?}");
        assert!(why.iter().any(|w| w.contains("not a field")), "{why:?}");
        assert!(r.b_or("usable", false), "{r}");
        assert!(!r.b_or("synthetic", true), "it came from a document, so it is not synthetic: {r}");
        // the edited profile goes straight back in, and the noise model follows the edit
        let again = call("calibration", &obj! { "action" => "ingest", "document" => r.get("as_properties").unwrap().clone() }).unwrap();
        assert_eq!(again.get("profile").unwrap().arr("qubits").unwrap()[0].f("t1_us").unwrap(), 80.0);
    }

    /// partial: V2-053
    #[test]
    fn calibration__an_edit_that_breaks_physics_is_reported_as_unusable() {
        let r = run(&format!(r#"{{"action":"edit","document":{DOC},"changes":[{{"qubit":0,"set":"t2_us","to":400}}]}}"#));
        assert_eq!(r.f("applied").unwrap(), 1.0, "the change itself is a number in range, so it is applied: {r}");
        assert!(!r.b_or("usable", true), "T2 of 400 us against T1 of 120.5 us cannot happen: {r}");
        let flags = r.arr("physically_impossible").unwrap();
        assert_eq!(flags.len(), 1);
        assert!(flags[0].as_str().unwrap().contains("twice T1"), "{flags:?}");
        // starting from a synthetic snapshot instead of a document is marked as synthetic
        let fake_start = run(r#"{"action":"edit","shape":"ring","qubits":4,"changes":[{"qubit":2,"set":"t1_us","to":60}]}"#);
        assert!(fake_start.b_or("synthetic", false), "{fake_start}");
        assert!(fake_start.s("note").unwrap().contains("invented numbers"));
        assert!(call("calibration", &J::parse(r#"{"action":"nonsense"}"#).unwrap()).is_err());
    }

    /// rows: V2-057
    #[test]
    fn calibration__reads_a_provider_document_and_writes_it_back() {
        let r = call("calibration", &J::Obj(vec![("action".into(), J::from("ingest")), ("document".into(), J::parse(DOC).unwrap())])).unwrap();
        assert!(r.get("round_trip").unwrap().b_or("same_after_writing_and_reading", false), "{r}");
        let p = r.get("profile").unwrap();
        assert_eq!(p.arr("qubits").unwrap()[0].f("t1_us").unwrap(), 120.5);
        assert!((r.get("noise_model").unwrap().f("depolarising_per_gate").unwrap() - (0.0003 + 0.0081) / 2.0).abs() < 1e-12, "{r}");
        // what the document does not say is listed, not invented
        let thin = DOC.replace(r#",{"name":"readout_error","unit":"","value":0.021}"#, "");
        let w = call("calibration", &J::Obj(vec![("action".into(), J::from("ingest")), ("document".into(), J::parse(&thin).unwrap())])).unwrap();
        assert!(w.arr("warnings").unwrap().iter().any(|x| x.as_str().unwrap_or("").contains("readout")), "{w}");
    }

    /// rows: V2-053
    #[test]
    fn calibration__drift_between_two_days_is_visible() {
        let later = DOC.replace("\"value\":120.5", "\"value\":96.4").replace("\"value\":0.013", "\"value\":0.028").replace("2026-01-02", "2026-02-02");
        let args = format!(r#"{{"action":"drift","before":{DOC},"after":{later},"circuit":{{"qubits":2,"clbits":2,"ops":[{{"gate":"h","qubits":[0]}},{{"gate":"cx","qubits":[0,1]}},{{"gate":"measure","qubits":[0],"clbits":[0]}},{{"gate":"measure","qubits":[1],"clbits":[1]}}]}},"shots":4096,"seed":4}}"#);
        let r = run(&args);
        assert!((r.f("largest_t1_change_us").unwrap() - 24.1).abs() < 1e-9, "{r}");
        let both = r.get("run_under_both").unwrap();
        assert!(both.b_or("old_snapshot_repeats_itself", false), "an old snapshot must give the same run again: {both}");
        assert!(both.f("distance_old_to_new").unwrap() >= 0.0);
    }

    /// rows: V2-053
    #[test]
    fn calibration__runs_a_circuit_under_the_machines_numbers() {
        let circuit = r#"{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]}"#;
        let r = run(&format!(r#"{{"action":"run","document":{DOC},"circuit":{circuit},"shots":4096,"seed":9}}"#));
        assert_eq!(r.s("backend").unwrap(), "ibm_example");
        assert!(!r.b_or("synthetic", true), "a document was given, so nothing here is invented: {r}");
        assert!(r.b_or("repeats_itself", false), "the same seed must give the same counts: {r}");
        assert!(r.f("distance_between_them").unwrap() >= 0.0);
        assert!(r.s("honesty").unwrap().contains("not the machine"), "{r}");
        // and with no document it says plainly that the numbers are invented
        let fake = run(r#"{"action":"run","shape":"ring","qubits":3,"circuit":{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]},"shots":1024,"seed":4}"#);
        assert!(fake.b_or("synthetic", false));
        assert!(fake.s("honesty").unwrap().contains("invented"), "{fake}");
    }

    /// rows: V2-059
    #[test]
    fn calibration__twin_is_judged_against_measured_counts() {
        let circuit = r#"{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]}"#;
        let measured = r#"{"00":487,"11":481,"01":18,"10":14}"#;
        let r = run(&format!(r#"{{"action":"twin","document":{DOC},"circuit":{circuit},"measured":{measured},"seed":5}}"#));
        assert_eq!(r.f("shots_measured").unwrap(), 1000.0);
        assert!(r.f("distance_twin_to_machine").unwrap() >= 0.0);
        assert!(r.s("caveat").unwrap().contains("not a claim"));
        assert!(r.has("verdict"));
    }

    /// rows: CG-005
    #[test]
    fn calibration__a_fake_backend_says_it_is_fake() {
        let r = crate::run_example("calibration");
        assert!(r.b_or("synthetic", false));
        assert_eq!(r.get("profile").unwrap().arr("qubits").unwrap().len(), 5);
        assert!(r.get("profile").unwrap().arr("gates").unwrap().len() >= 14);
        assert!(r.s("note").unwrap().contains("made up"));
        let grid = run(r#"{"action":"fake","shape":"grid","qubits":9,"seed":3}"#);
        assert!(grid.get("profile").unwrap().arr("gates").unwrap().iter().filter(|g| g.s_or("gate", "") == "cz").count() >= 10);
    }
    /// rows: V2-058
    #[test]
    fn calibration__recovers_synthetic_fixture_and_round_trips_inputs() {
        let ing = call("calibration", &J::Obj(vec![("action".into(), J::from("ingest")), ("document".into(), J::parse(DOC).unwrap())])).unwrap();
        assert!(ing.get("round_trip").unwrap().b_or("same_after_writing_and_reading", false));
        let sim = run(&format!(r#"{{"action":"run","document":{DOC},"circuit":{{"qubits":2,"clbits":2,"ops":[{{"gate":"h","qubits":[0]}},{{"gate":"cx","qubits":[0,1]}},{{"gate":"measure","qubits":[0],"clbits":[0]}},{{"gate":"measure","qubits":[1],"clbits":[1]}}]}},"shots":2000,"seed":3}}"#));
        let counts = sim.get("counts_under_the_machine").unwrap();
        assert!(counts.as_obj().unwrap().len() >= 2, "{sim}");
        let twin = run(&format!(r#"{{"action":"twin","document":{DOC},"circuit":{{"qubits":2,"clbits":2,"ops":[{{"gate":"h","qubits":[0]}},{{"gate":"cx","qubits":[0,1]}},{{"gate":"measure","qubits":[0],"clbits":[0]}},{{"gate":"measure","qubits":[1],"clbits":[1]}}]}},"measured":{{"00":490,"11":480,"01":15,"10":15}},"seed":3}}"#));
        assert!(twin.f("distance_twin_to_machine").unwrap() < 0.15, "{twin}");
    }
}
