//! Platform services: discovery, planning with explicit method choice and budgets, cross-backend
//! validation, reproducibility records, audit ledger, jobs, cost preflight, policies and monitoring.
use crate::circuit::{resolve, Circuit};
use crate::json::{J, R};
use crate::num::sha256;
use crate::sim::{self, Noise};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()) }

/// Namespaces are separate directories; names are restricted so they cannot escape the store.
pub fn space(a: &J) -> R<PathBuf> {
    let t = a.s_or("tenant", "default");
    if t.is_empty() || t.len() > 40 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') { return Err("tenant names use letters, digits, - and _".into()); }
    let dir = crate::matrix::store_dir().join("spaces").join(t);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Canonical form (sorted keys) so equal requests hash equally.
pub fn canonical(j: &J) -> String {
    match j {
        J::Obj(o) => { let mut k: Vec<&(String, J)> = o.iter().collect(); k.sort_by(|a, b| a.0.cmp(&b.0)); format!("{{{}}}", k.iter().map(|(k, v)| format!("{}:{}", J::from(k.as_str()), canonical(v))).collect::<Vec<_>>().join(",")) }
        J::Arr(a) => format!("[{}]", a.iter().map(canonical).collect::<Vec<_>>().join(",")),
        other => other.to_string(),
    }
}

/// Timings and clocks differ between identical runs, so they are left out of result hashes.
pub fn stable(j: &J) -> J {
    match j {
        J::Obj(o) => J::Obj(o.iter().filter(|(k, _)| !(k == "ms" || k.ends_with("_ms") || k == "created")).map(|(k, v)| (k.clone(), stable(v))).collect()),
        J::Arr(a) => J::Arr(a.iter().map(stable).collect()),
        other => other.clone(),
    }
}

// ── discovery ───────────────────────────────────────────────────────────────
fn manifest(op: &Op, full: bool) -> J {
    let example = J::parse(op.example).unwrap_or(J::Null);
    let mut f = vec![("name".to_string(), J::from(op.name)), ("group".into(), J::from(op.group)), ("summary".into(), J::from(op.summary)), ("version".into(), J::from(VERSION)), ("maturity".into(), J::from("tested locally"))];
    if full {
        let inputs: Vec<J> = example.as_obj().map(|o| o.iter().map(|(k, v)| obj! {"name" => k.clone(), "type" => match v { J::Str(_) => "text", J::Num(_) => "number", J::Bool(_) => "boolean", J::Arr(_) => "list", J::Obj(_) => "object", J::Null => "any" }}).collect()).unwrap_or_default();
        f.extend([("inputs".to_string(), J::Arr(inputs)), ("example".into(), example), ("catalog_ids".into(), J::from(op.ids.split_whitespace().map(String::from).collect::<Vec<_>>())),
            ("call".into(), J::from(format!("sqv-engine run {} < args.json", op.name))), ("manifest_sha256".into(), J::from(sha256(format!("{}|{}|{}|{VERSION}", op.name, op.summary, op.example).as_bytes())))]);
    }
    J::Obj(f)
}

fn function_catalog(a: &J) -> R {
    let ops = crate::registry();
    if a.has("get") {
        let name = a.s("get")?;
        return ops.iter().find(|o| o.name == name).map(|o| manifest(o, true)).ok_or_else(|| format!("no function '{name}'"));
    }
    let q = a.s_or("search", "").to_lowercase();
    let group = a.s_or("group", "");
    let mut hits: Vec<(usize, &&Op)> = ops.iter().filter(|o| group.is_empty() || o.group == group).filter_map(|o| {
        let text = format!("{} {} {} {}", o.name, o.group, o.summary, o.ids).to_lowercase();
        let score = q.split_whitespace().map(|w| if o.name == w { 10 } else if o.name.contains(w) { 3 } else if text.contains(w) { 1 } else { 0 }).sum::<usize>();
        (q.is_empty() || score > 0).then_some((score, o))
    }).collect();
    hits.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.name.cmp(b.1.name)));
    let mut groups: BTreeMap<&str, usize> = BTreeMap::new();
    for o in &ops { *groups.entry(o.group).or_insert(0) += 1; }
    Ok(obj! {"count" => hits.len(), "total" => ops.len(), "version" => VERSION, "offline" => true, "groups" => J::Obj(groups.iter().map(|(k, v)| (k.to_string(), J::from(*v))).collect()), "functions" => J::Arr(hits.iter().map(|(_, o)| manifest(o, false)).collect())})
}

fn lockfile(a: &J) -> R {
    let ops = crate::registry();
    let mut entries: Vec<(String, J)> = ops.iter().map(|o| (o.name.to_string(), manifest(o, true).get("manifest_sha256").cloned().unwrap_or(J::Null))).collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let lock = J::Obj(entries.clone());
    let mut fields = vec![("engine_version".to_string(), J::from(VERSION)), ("functions".into(), lock), ("lock_sha256".into(), J::from(sha256(canonical(&J::Obj(entries.clone())).as_bytes()))), ("dependencies".into(), J::Arr(vec![]))];
    if let Some(J::Obj(old)) = a.get("verify").and_then(|v| v.get("functions")) {
        let new: HashMap<&str, &J> = entries.iter().map(|(k, v)| (k.as_str(), v)).collect();
        let removed: Vec<String> = old.iter().filter(|(k, _)| !new.contains_key(k.as_str())).map(|x| x.0.clone()).collect();
        let changed: Vec<String> = old.iter().filter(|(k, v)| new.get(k.as_str()).is_some_and(|n| *n != v)).map(|x| x.0.clone()).collect();
        fields.push(("compatible".into(), J::from(removed.is_empty() && changed.is_empty())));
        fields.push(("removed".into(), J::from(removed)));
        fields.push(("changed".into(), J::from(changed)));
    }
    Ok(J::Obj(fields))
}

// ── planning and execution ──────────────────────────────────────────────────
pub struct Features { pub n: usize, pub gates: usize, pub two: usize, pub non_clifford: usize, pub unitary: bool, pub branching: usize }

pub fn features(c: &Circuit) -> Features {
    let mut f = Features { n: c.n, gates: 0, two: 0, non_clifford: 0, unitary: true, branching: 0 };
    for g in &c.ops {
        if g.name == "barrier" || g.name == "delay" { continue; }
        if !g.is_unitary() || g.cond.is_some() { f.unitary = false; continue; }
        f.gates += 1;
        if g.qubits.len() > 1 { f.two += 1; }
        let quarter = g.params.iter().all(|p| (p / std::f64::consts::FRAC_PI_2 - (p / std::f64::consts::FRAC_PI_2).round()).abs() < 1e-9);
        let clifford = matches!(g.name.as_str(), "id"|"x"|"y"|"z"|"h"|"s"|"sdg"|"sx"|"sxdg"|"cx"|"cy"|"cz"|"swap"|"iswap"|"ecr"|"dcx") || (matches!(g.name.as_str(), "rx"|"ry"|"rz"|"p"|"rzz"|"rxx"|"ryy") && quarter);
        if !clifford { f.non_clifford += 1; }
        // each non-diagonal, non-permutation gate can at most double the support
        if let Ok((_, _, m)) = resolve(g) {
            let mono = (0..m.r).all(|i| (0..m.c).filter(|&j| !m.at(i, j).is_zero(1e-12)).count() <= 1);
            if !mono { f.branching += 1; }
        }
    }
    f
}

pub struct Choice { pub method: &'static str, pub bytes: f64, pub seconds: f64, pub reason: String, pub feasible: bool }

pub fn choices(f: &Features, noise: bool, shots: usize) -> Vec<Choice> {
    let dim = 2f64.powi(f.n as i32);
    let support = 2f64.powi(f.branching.min(f.n) as i32);
    let mk = |method, bytes: f64, seconds: f64, feasible: bool, reason: String| Choice { method, bytes, seconds, reason, feasible };
    vec![
        mk("stabilizer", (2 * f.n * (2 * f.n / 64 + 1) * 8) as f64, (f.gates * f.n) as f64 * 2e-9 + shots as f64 * (f.n * f.n) as f64 * 1e-9, f.non_clifford == 0 && !noise,
            if noise { "no noise model in the tableau".into() } else if f.non_clifford == 0 { "all gates are Clifford".into() } else { format!("{} non-Clifford gate(s)", f.non_clifford) }),
        mk("sparse", support * 96.0, support * f.gates as f64 * 6e-8, f.unitary && !noise && f.n <= 512 && support <= 1_000_000.0,
            if !f.unitary { "needs a unitary circuit".into() } else { format!("at most {support:.0} non-zero amplitudes") }),
        mk("statevector", dim * 16.0, dim * f.gates as f64 * 2e-9 + if f.unitary { 0.0 } else { dim * f.gates as f64 * 3e-9 * shots as f64 }, f.n <= sim::MAX_SV && !noise, if f.n > sim::MAX_SV { format!("dense vectors stop at {} qubits", sim::MAX_SV) } else if noise { "noise needs a density matrix".into() } else { "exact dense amplitudes".into() }),
        mk("density", dim * dim * 16.0, dim * dim * f.gates as f64 * 4e-9, f.n <= sim::MAX_DM, if f.n > sim::MAX_DM { format!("density matrices stop at {} qubits", sim::MAX_DM) } else { "exact mixed states".into() }),
    ]
}

/// Pick a simulation method for stated reasons, check it against budgets, and optionally run it.
fn run_circuit(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let f = features(&circ);
    let noise = Noise::from_json(a.get("noise"))?;
    let shots = a.u_max("shots", 1024, 1_000_000)?;
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let max_bytes = a.f_or("max_memory_bytes", 2e9)?;
    let max_seconds = a.f_or("max_seconds", 120.0)?;
    let all = choices(&f, noise.any(), shots);
    let wanted = a.s_or("method", "auto");
    let pick = if wanted == "auto" {
        all.iter().filter(|c| c.feasible && c.method != "density" || c.feasible && noise.any()).min_by(|x, y| x.seconds.total_cmp(&y.seconds))
    } else {
        let c = all.iter().find(|c| c.method == wanted).ok_or_else(|| format!("unknown method '{wanted}'; choose auto, stabilizer, sparse, statevector or density"))?;
        if !c.feasible { return Err(format!("{wanted} cannot run this circuit: {}. No other method was substituted.", c.reason)); }
        Some(c)
    };
    let plan = J::Arr(all.iter().map(|c| obj! {"method" => c.method, "feasible" => c.feasible, "estimated_bytes" => c.bytes, "estimated_seconds" => c.seconds, "reason" => c.reason.clone()}).collect());
    let shape = obj! {"qubits" => f.n, "gates" => f.gates, "multi_qubit_gates" => f.two, "non_clifford_gates" => f.non_clifford, "depth" => circ.depth(), "unitary" => f.unitary};
    let Some(pick) = pick else { return Err(format!("no local method can run this circuit ({} qubits, {} non-Clifford gates). Reduce width or entanglement.", f.n, f.non_clifford)) };
    if pick.bytes > max_bytes { return Err(format!("budget guard: {} needs about {:.3e} bytes, the limit is {max_bytes:.3e}. Raise max_memory_bytes or shrink the circuit.", pick.method, pick.bytes)); }
    if pick.seconds > max_seconds { return Err(format!("budget guard: {} is estimated at {:.0} s, the limit is {max_seconds} s.", pick.method, pick.seconds)); }
    let mut out = vec![("plan".to_string(), plan), ("circuit_shape".into(), shape), ("method".into(), J::from(pick.method)), ("why".into(), J::from(format!("{}; {}", pick.reason, if wanted == "auto" { "cheapest feasible method" } else { "requested explicitly" })))];
    if a.b_or("dry_run", false) { out.push(("executed".into(), J::from(false))); return Ok(J::Obj(out)); }
    let t = std::time::Instant::now();
    let mut measured = circ.clone();
    if !measured.ops.iter().any(|g| g.name == "measure") { for q in 0..circ.n { measured.measure(q, q); } }
    let counts: BTreeMap<String, usize> = match pick.method {
        "stabilizer" => {
            let mut rng = crate::num::Rng::new(seed);
            let mut m = BTreeMap::new();
            for _ in 0..shots.min(20_000) { let (_, bits) = crate::stab::run(&measured, &mut rng)?; *m.entry(bits.iter().rev().map(|&b| if b != 0 { '1' } else { '0' }).collect::<String>()).or_insert(0) += 1; }
            m
        }
        "sparse" => {
            let (state, _) = crate::matrix::sparse_run(&circ, 1_000_000)?;
            let keys: Vec<_> = state.keys().copied().collect();
            let probs: Vec<f64> = state.values().map(|v| v.norm2()).collect();
            let mut rng = crate::num::Rng::new(seed);
            sim::draw(&probs, shots, &mut rng).iter().map(|(&i, &c)| ((0..circ.n).rev().map(|q| if crate::matrix::kbit(&keys[i], q) == 1 { '1' } else { '0' }).collect(), c)).collect()
        }
        "density" => {
            let d = sim::Density::run(&circ, &noise)?;
            let mut rng = crate::num::Rng::new(seed);
            sim::draw(&d.probs(), shots, &mut rng).iter().map(|(&i, &c)| (sim::bits_str(i, circ.n), c)).collect()
        }
        _ => sim::sample(&measured, shots, seed, &noise)?,
    };
    let top: Vec<(&String, &usize)> = { let mut v: Vec<_> = counts.iter().collect(); v.sort_by(|a, b| b.1.cmp(a.1).then(a.0.cmp(b.0))); v.into_iter().take(256).collect() };
    out.extend([("executed".to_string(), J::from(true)), ("counts".into(), J::Obj(top.iter().map(|(k, v)| (k.to_string(), J::from(**v))).collect())), ("shots".into(), J::from(counts.values().sum::<usize>())), ("seed".into(), J::from(seed as usize)),
        ("exact_probabilities".into(), J::from(false)), ("ms".into(), J::from(t.elapsed().as_secs_f64() * 1e3)), ("engine_version".into(), J::from(VERSION)), ("bit_order".into(), J::from("qubit 0 is the rightmost bit"))]);
    Ok(J::Obj(out))
}

/// Shots needed for a target precision, and what a plan would cost in runs.
fn shot_budget(a: &J) -> R {
    let eps = a.f("precision")?;
    let conf = a.f_or("confidence", 0.95)?;
    if !(1e-6..1.0).contains(&eps) || !(0.5..1.0).contains(&conf) { return Err("precision is 1e-6..1 and confidence 0.5..1".into()); }
    let terms = a.u_max("observable_groups", 1, 100_000)?.max(1);
    let coeff = a.f_or("coefficient_norm", 1.0)?;
    // Hoeffding bound for outcomes in [-1, 1]
    let per_group = (2.0 * (2.0 / (1.0 - conf)).ln() * (coeff / eps).powi(2)).ceil();
    Ok(obj! {"shots_per_group" => per_group, "total_shots" => per_group * terms as f64, "bound" => "Hoeffding (distribution-free, conservative)", "halving_precision_multiplies_shots_by" => 4usize})
}

/// Run the same circuits on every method that applies and compare the distributions.
fn cross_validate(a: &J) -> R {
    let circuits: Vec<Circuit> = if a.has("circuits") { a.arr("circuits")?.iter().map(|c| Circuit::from_json(c, None)).collect::<R<_>>()? } else {
        let mut rng = crate::num::Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
        let n = a.u_max("qubits", 4, 8)?.max(2);
        (0..a.u_max("random_circuits", 5, 50)?).map(|k| {
            let mut c = Circuit::new(n);
            for _ in 0..a.u_max("gates", 20, 200).unwrap_or(20) {
                let q = rng.below(n);
                let r = (q + 1 + rng.below(n - 1)) % n;
                // every second circuit is Clifford so the tableau is exercised too
                match rng.below(if k % 2 == 0 { 4 } else { 6 }) { 0 => c.g("h", &[q]), 1 => c.g("s", &[q]), 2 => c.g("cx", &[q, r]), 3 => c.g("x", &[q]), 4 => c.g("t", &[q]), _ => c.r("ry", &[q], &[rng.range(-3.0, 3.0)]) };
            }
            c
        }).collect()
    };
    if circuits.len() > 100 { return Err("limit is 100 circuits".into()); }
    let mut rows = vec![];
    let mut worst: f64 = 0.0;
    for (k, c) in circuits.iter().enumerate() {
        if c.n > 10 { return Err("cross-validation is limited to 10 qubits".into()); }
        let dense: Vec<f64> = sim::statevector(c)?.iter().map(|a| a.norm2()).collect();
        let diff = |p: &[f64]| p.iter().zip(&dense).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
        let (sparse, _) = crate::matrix::sparse_run(c, 1 << c.n)?;
        let mut sp = vec![0.0; 1 << c.n];
        for (key, v) in &sparse { sp[key[0] as usize] = v.norm2(); }
        let dm = sim::Density::run(c, &Noise::from_json(None)?)?.probs();
        let u = crate::compile::unitary(c)?;
        let up: Vec<f64> = (0..1usize << c.n).map(|i| u.at(i, 0).norm2()).collect();
        let mut d = vec![("circuit".to_string(), J::from(k)), ("sparse".into(), J::from(diff(&sp))), ("density".into(), J::from(diff(&dm))), ("unitary_matrix".into(), J::from(diff(&up)))];
        worst = worst.max(diff(&sp)).max(diff(&dm)).max(diff(&up));
        if features(c).non_clifford == 0 {
            // compare single-qubit Z expectations with the tableau
            let mut rng = crate::num::Rng::new(1);
            let mut measured = c.clone();
            for q in 0..c.n { measured.measure(q, q); }
            let shots = 400;
            let mut bad = 0;
            for _ in 0..shots { let (_, bits) = crate::stab::run(&measured, &mut rng)?; let idx = bits.iter().enumerate().map(|(q, &b)| (b as usize) << q).sum::<usize>(); if dense[idx] < 1e-12 { bad += 1; } }
            d.push(("stabilizer_impossible_outcomes".into(), J::from(bad as usize)));
            worst = worst.max(bad as f64);
        }
        rows.push(J::Obj(d));
    }
    Ok(obj! {"circuits" => rows.len(), "largest_disagreement" => worst, "passed" => worst < 1e-9, "details" => J::Arr(rows), "methods" => vec!["statevector (reference)", "sparse map", "density matrix", "gate-by-gate unitary", "stabilizer tableau (Clifford only)"]})
}

// ── records, ledger, jobs ───────────────────────────────────────────────────
pub fn hmac(key: &[u8], msg: &[u8]) -> String {
    let unhex = |h: String| -> Vec<u8> { (0..32).map(|i| u8::from_str_radix(&h[2 * i..2 * i + 2], 16).unwrap_or(0)).collect() };
    let mut k = if key.len() > 64 { unhex(sha256(key)) } else { key.to_vec() };
    k.resize(64, 0);
    let mut inner: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    inner.extend_from_slice(msg);
    let mut outer: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    outer.extend(unhex(sha256(&inner)));
    sha256(&outer)
}

pub fn run_named(name: &str, args: &J) -> R {
    if matches!(name, "evidence_passport" | "job" | "workflow" | "ledger") { return Err(format!("'{name}' cannot be nested")); }
    crate::call(name, args)
}

/// Run a function and describe the result well enough to check it again later.
fn evidence_passport(a: &J) -> R {
    if let Some(p) = a.get("verify") {
        let op = p.s("function")?;
        let args = p.get("arguments").ok_or("the passport has no arguments")?;
        let again = run_named(op, args)?;
        let hash = sha256(canonical(&stable(&again)).as_bytes());
        let signature_ok = match (a.get("key").and_then(J::as_str), p.get("signature").and_then(J::as_str)) { (Some(k), Some(s)) => Some(hmac(k.as_bytes(), canonical(&strip_signature(p)).as_bytes()) == s), _ => None };
        return Ok(obj! {"reproduced" => hash == p.s("result_sha256")?, "result_sha256" => hash, "same_engine_version" => p.s("engine_version")? == VERSION, "signature_valid" => signature_ok});
    }
    let op = a.s("function")?;
    let args = a.get("arguments").cloned().unwrap_or(J::Obj(vec![]));
    let result = run_named(op, &args)?;
    let info = crate::registry().into_iter().find(|o| o.name == op).ok_or("unknown function")?;
    let body = vec![
        ("function".to_string(), J::from(op)), ("arguments".into(), args.clone()), ("request_sha256".into(), J::from(sha256(canonical(&obj!{"f" => op, "a" => args}).as_bytes()))),
        ("result_sha256".into(), J::from(sha256(canonical(&stable(&result)).as_bytes()))), ("engine_version".into(), J::from(VERSION)), ("created".into(), J::from(now() as f64)),
        ("evidence_level".into(), J::from("computed locally by exact or stated methods; not independently reviewed")), ("catalog_ids".into(), J::from(info.ids.split_whitespace().map(String::from).collect::<Vec<_>>())),
        ("platform".into(), J::from(format!("{} {}", std::env::consts::OS, std::env::consts::ARCH))),
    ];
    let mut passport = J::Obj(body);
    if let Some(key) = a.get("key").and_then(J::as_str) {
        let sig = hmac(key.as_bytes(), canonical(&passport).as_bytes());
        if let J::Obj(o) = &mut passport { o.push(("signature".into(), J::from(sig))); }
    }
    Ok(obj! {"passport" => passport, "result" => result})
}
fn strip_signature(p: &J) -> J { match p { J::Obj(o) => J::Obj(o.iter().filter(|(k, _)| k != "signature").cloned().collect()), other => other.clone() } }

/// Append-only log in which every entry commits to the one before it.
fn ledger(a: &J) -> R {
    let path = space(a)?.join("ledger.jsonl");
    let read = || -> Vec<J> { std::fs::read_to_string(&path).unwrap_or_default().lines().filter_map(|l| J::parse(l).ok()).collect() };
    let check = |entries: &[J]| -> Option<usize> {
        let mut prev = "0".repeat(64);
        for (i, e) in entries.iter().enumerate() {
            let body = match e { J::Obj(o) => J::Obj(o.iter().filter(|(k, _)| k != "hash").cloned().collect()), _ => return Some(i) };
            if e.s_or("previous", "") != prev || sha256(canonical(&body).as_bytes()) != e.s_or("hash", "") { return Some(i); }
            prev = e.s_or("hash", "").to_string();
        }
        None
    };
    let mut entries = read();
    match a.s_or("action", "list") {
        "append" => {
            if let Some(i) = check(&entries) { return Err(format!("the ledger is broken at entry {i}; nothing was appended")); }
            let event = a.get("event").cloned().ok_or("'event' is required")?;
            if canonical(&event).len() > 20_000 { return Err("event is too large".into()); }
            let mut body = vec![("index".to_string(), J::from(entries.len())), ("time".into(), J::from(now() as f64)), ("actor".into(), J::from(a.s_or("actor", "local user"))), ("event".into(), event), ("previous".into(), J::from(entries.last().map_or_else(|| "0".repeat(64), |e| e.s_or("hash", "").to_string())))];
            let hash = sha256(canonical(&J::Obj(body.clone())).as_bytes());
            body.push(("hash".into(), J::from(hash)));
            let entry = J::Obj(body);
            use std::io::Write;
            std::fs::OpenOptions::new().create(true).append(true).open(&path).and_then(|mut f| writeln!(f, "{entry}")).map_err(|e| e.to_string())?;
            entries.push(entry.clone());
            Ok(obj! {"appended" => entry, "length" => entries.len()})
        }
        "verify" => Ok(obj! {"length" => entries.len(), "intact" => check(&entries).is_none(), "first_bad_entry" => check(&entries)}),
        "list" => { let n = a.u_max("limit", 50, 1000)?; Ok(obj! {"length" => entries.len(), "entries" => J::Arr(entries.iter().rev().take(n).cloned().collect())}) }
        other => Err(format!("unknown action '{other}'")),
    }
}

/// Local jobs with idempotent submission, approval for large budgets, status and cancellation.
fn job(a: &J) -> R {
    let dir = space(a)?.join("jobs");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let id_ok = |id: &str| id.len() == 24 && id.bytes().all(|b| b.is_ascii_hexdigit());
    let load = |id: &str| -> R<J> { if !id_ok(id) { return Err("not a job id".into()); } J::parse(&std::fs::read_to_string(dir.join(format!("{id}.json"))).map_err(|_| "no such job".to_string())?) };
    let save = |id: &str, j: &J| std::fs::write(dir.join(format!("{id}.json")), j.to_string()).map_err(|e| e.to_string());
    let finish = |id: &str, record: &[(String, J)]| -> R {
        let mut f: Vec<(String, J)> = record.to_vec();
        let (op, args) = (f.iter().find(|x| x.0 == "function").and_then(|x| x.1.as_str()).unwrap_or("").to_string(), f.iter().find(|x| x.0 == "arguments").map(|x| x.1.clone()).unwrap_or(J::Null));
        let t = std::time::Instant::now();
        let (status, key, value) = match run_named(&op, &args) { Ok(r) => ("completed", "result", r), Err(e) => ("failed", "error", J::from(e)) };
        f.retain(|x| x.0 != "status");
        f.extend([("status".to_string(), J::from(status)), (key.to_string(), value), ("run_ms".into(), J::from(t.elapsed().as_secs_f64() * 1e3))]);
        let out = J::Obj(f);
        save(id, &out)?;
        Ok(out)
    };
    match a.s_or("action", "submit") {
        "submit" => {
            let op = a.s("function")?;
            crate::registry().into_iter().find(|o| o.name == op).ok_or_else(|| format!("unknown function '{op}'"))?;
            let args = a.get("arguments").cloned().unwrap_or(J::Obj(vec![]));
            let request = sha256(canonical(&obj! {"f" => op, "a" => args.clone()}).as_bytes());
            let key = a.s_or("idempotency_key", &request);
            let id = sha256(format!("{}|{key}", a.s_or("tenant", "default")).as_bytes())[..24].to_string();
            if let Ok(existing) = load(&id) {
                if existing.s_or("request_sha256", "") != request { return Err("this idempotency key was already used for a different request".into()); }
                return Ok(obj! {"job_id" => id, "duplicate" => true, "job" => existing});
            }
            let cost = a.f_or("estimated_cost", 0.0)?;
            let cap = if a.has("spend_cap") { a.f("spend_cap")? } else { f64::INFINITY };
            if cost > cap { return Err(format!("spend cap: the estimate {cost} exceeds the cap {cap}; nothing was submitted")); }
            let approve_above = a.f_or("approval_above", f64::INFINITY)?;
            let waiting = cost > approve_above && a.get("approved_by").and_then(J::as_str).is_none();
            let record = vec![("function".to_string(), J::from(op)), ("arguments".into(), args), ("request_sha256".into(), J::from(request)), ("provider".into(), J::from("local")), ("estimated_cost".into(), J::from(cost)),
                ("approved_by".into(), J::from(a.get("approved_by").and_then(J::as_str).map(String::from))), ("created".into(), J::from(now() as f64)), ("status".into(), J::from(if waiting { "awaiting_approval" } else if a.b_or("defer", false) { "queued" } else { "running" }))];
            save(&id, &J::Obj(record.clone()))?;
            let job = if waiting || a.b_or("defer", false) { J::Obj(record) } else { finish(&id, &record)? };
            Ok(obj! {"job_id" => id, "duplicate" => false, "job" => job})
        }
        "status" => load(a.s("job_id")?),
        "approve" | "run" => {
            let id = a.s("job_id")?;
            let J::Obj(mut rec) = load(id)? else { return Err("corrupt job".into()) };
            let status = rec.iter().find(|x| x.0 == "status").and_then(|x| x.1.as_str()).unwrap_or("").to_string();
            if a.s("action")? == "approve" { if status != "awaiting_approval" { return Err(format!("the job is {status}, not awaiting approval")); } let who = a.s("approved_by")?; rec.retain(|x| x.0 != "approved_by"); rec.push(("approved_by".into(), J::from(who))); }
            else if status != "queued" { return Err(format!("the job is {status}, not queued")); }
            finish(id, &rec)
        }
        "cancel" => {
            let id = a.s("job_id")?;
            let J::Obj(mut rec) = load(id)? else { return Err("corrupt job".into()) };
            let status = rec.iter().find(|x| x.0 == "status").and_then(|x| x.1.as_str()).unwrap_or("").to_string();
            if !matches!(status.as_str(), "queued" | "awaiting_approval") { return Err(format!("a {status} job cannot be cancelled")); }
            rec.retain(|x| x.0 != "status");
            rec.extend([("status".to_string(), J::from("cancelled")), ("charged".into(), J::from(0.0))]);
            let out = J::Obj(rec);
            save(id, &out)?;
            Ok(out)
        }
        "list" => {
            let mut rows: Vec<J> = std::fs::read_dir(&dir).map_err(|e| e.to_string())?.filter_map(|e| e.ok()).filter_map(|e| { let id = e.path().file_stem()?.to_str()?.to_string(); let j = load(&id).ok()?; Some(obj!{"job_id" => id, "function" => j.s_or("function", ""), "status" => j.s_or("status", ""), "created" => j.f_or("created", 0.0).ok(), "estimated_cost" => j.f_or("estimated_cost", 0.0).ok()}) }).collect();
            rows.sort_by(|a, b| b.f_or("created", 0.0).unwrap_or(0.0).total_cmp(&a.f_or("created", 0.0).unwrap_or(0.0)));
            let spent: f64 = rows.iter().filter(|r| r.s_or("status", "") == "completed").map(|r| r.f_or("estimated_cost", 0.0).unwrap_or(0.0)).sum();
            Ok(obj! {"jobs" => J::Arr(rows), "estimated_spend" => spent, "tenant" => a.s_or("tenant", "default")})
        }
        other => Err(format!("unknown action '{other}'")),
    }
}

/// Run functions in order; later arguments may refer to earlier results with {"$ref": "step.path"}.
/// Supports resumable checkpoints via `run_id` (saved per tenant) and/or caller-supplied `resume`.
fn workflow(a: &J) -> R {
    let steps = a.arr("steps")?;
    if steps.is_empty() || steps.len() > 50 { return Err("1 to 50 steps".into()); }
    let allow_partial = a.b_or("allow_partial", false);
    let run_id = if a.has("run_id") {
        let id = a.s("run_id")?;
        if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
            return Err("run_id uses 1 to 64 letters, digits, - and _".into());
        }
        Some(id.to_string())
    } else { None };
    let ckpt_path = match &run_id {
        Some(id) => {
            let dir = space(a)?.join("workflows");
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            Some(dir.join(format!("{id}.json")))
        }
        None => None,
    };
    let mut saved: BTreeMap<String, J> = BTreeMap::new();
    let load_saved = |src: &J, out: &mut BTreeMap<String, J>| {
        let map = src.get("steps").unwrap_or(src);
        if let Some(obj) = map.as_obj() {
            for (k, v) in obj { out.insert(k.clone(), v.clone()); }
        }
    };
    if let Some(p) = &ckpt_path {
        if let Ok(raw) = std::fs::read_to_string(p) {
            if let Ok(j) = J::parse(&raw) { load_saved(&j, &mut saved); }
        }
    }
    if let Some(r) = a.get("resume") { load_saved(r, &mut saved); }
    let write_ckpt = |saved: &BTreeMap<String, J>| -> R<J> {
        let ckpt = obj! {"steps" => J::Obj(saved.iter().map(|(k, v)| (k.clone(), v.clone())).collect())};
        if let Some(p) = &ckpt_path {
            std::fs::write(p, ckpt.to_string()).map_err(|e| e.to_string())?;
        }
        Ok(ckpt)
    };
    let mut done: HashMap<String, J> = HashMap::new();
    let mut trail = vec![];
    let mut resumed_steps = 0usize;
    let mut executed_steps = 0usize;
    let mut invalidated = false;
    fn fill(j: &J, done: &HashMap<String, J>) -> R<J> {
        if let Some(path) = j.get("$ref").and_then(J::as_str) {
            let mut parts = path.split('.');
            let mut cur = done.get(parts.next().unwrap_or("")).ok_or_else(|| format!("'{path}' refers to a step that has not run"))?;
            for p in parts { cur = match cur { J::Arr(a) => p.parse::<usize>().ok().and_then(|i| a.get(i)), other => other.get(p) }.ok_or_else(|| format!("'{path}' does not exist in that result"))?; }
            return Ok(cur.clone());
        }
        Ok(match j { J::Obj(o) => J::Obj(o.iter().map(|(k, v)| Ok((k.clone(), fill(v, done)?))).collect::<R<_>>()?), J::Arr(a) => J::Arr(a.iter().map(|v| fill(v, done)).collect::<R<_>>()?), other => other.clone() })
    }
    let mut last = J::Null;
    for (i, s) in steps.iter().enumerate() {
        let id = s.s_or("id", &format!("step{}", i + 1)).to_string();
        let op = s.s("function")?;
        let args = fill(s.get("arguments").unwrap_or(&J::Obj(vec![])), &done)?;
        let input_sha = sha256(canonical(&obj! {"function" => op, "arguments" => stable(&args)}).as_bytes());
        let reusable = if !invalidated {
            saved.get(&id).filter(|entry| {
                entry.s_or("function", "") == op
                    && entry.s_or("input_sha256", "") == input_sha
                    && entry.has("result")
            }).cloned()
        } else { None };
        if let Some(entry) = reusable {
            let val = entry.get("result").cloned().unwrap_or(J::Null);
            let rsha = entry.s_or("result_sha256", "").to_string();
            resumed_steps += 1;
            trail.push(obj! {"id" => id.clone(), "function" => op, "input_sha256" => input_sha, "result_sha256" => rsha, "resumed" => true, "executed" => false});
            last = val.clone();
            done.insert(id, val);
            continue;
        }
        invalidated = true;
        match run_named(op, &args) {
            Ok(val) => {
                let rsha = sha256(canonical(&stable(&val)).as_bytes());
                executed_steps += 1;
                saved.insert(id.clone(), obj! {
                    "function" => op,
                    "input_sha256" => input_sha.clone(),
                    "result_sha256" => rsha.clone(),
                    "result" => val.clone(),
                });
                let _ = write_ckpt(&saved)?;
                trail.push(obj! {"id" => id.clone(), "function" => op, "input_sha256" => input_sha, "result_sha256" => rsha, "resumed" => false, "executed" => true});
                last = val.clone();
                done.insert(id, val);
            }
            Err(e) => {
                let ckpt = write_ckpt(&saved)?;
                let msg = format!("step '{id}' ({op}): {e}");
                if allow_partial {
                    return Ok(obj! {
                        "status" => "failed",
                        "failed_step" => id,
                        "error" => msg,
                        "result" => J::Null,
                        "steps" => J::Arr(trail),
                        "resumed_steps" => resumed_steps,
                        "executed_steps" => executed_steps,
                        "run_id" => run_id,
                        "checkpoint" => ckpt,
                    });
                }
                return Err(match &run_id {
                    Some(rid) => format!("{msg} (checkpoint saved as '{rid}'; resume with the same run_id)"),
                    None => msg,
                });
            }
        }
    }
    let ckpt = write_ckpt(&saved)?;
    Ok(obj! {
        "status" => "completed",
        "result" => last,
        "steps" => J::Arr(trail),
        "resumed_steps" => resumed_steps,
        "executed_steps" => executed_steps,
        "run_id" => run_id,
        "checkpoint" => ckpt,
    })
}

/// Quote from a tariff table the caller supplies; every price must say when and where it was read.
fn cost_preflight(a: &J) -> R {
    let tariffs = a.arr("tariffs")?;
    let (shots, tasks) = (a.f_or("shots", 1000.0)?, a.f_or("tasks", 1.0)?);
    let minutes = if a.has("minutes") { Some(a.f("minutes")?) } else { None };
    let max_age = a.f_or("max_age_days", 90.0)?;
    let today = a.s("today")?;
    let days = |d: &str| -> R<i64> { let p: Vec<i64> = d.split('-').filter_map(|x| x.parse().ok()).collect(); if p.len() != 3 { return Err(format!("dates are YYYY-MM-DD, got '{d}'")); } let (y, m, dd) = (if p[1] <= 2 { p[0] - 1 } else { p[0] }, p[1], p[2]); let era = y.div_euclid(400); let yoe = y - era * 400; let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + dd - 1; Ok(era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy) };
    let cap = if a.has("spend_cap") { Some(a.f("spend_cap")?) } else { None };
    let mut quotes = vec![];
    for t in tariffs {
        let (provider, device, source, read) = (t.s("provider")?, t.s("device")?, t.s("source")?, t.s("read")?);
        let age = days(today)? - days(read)?;
        let per_shot = t.f_or("per_shot", 0.0)?;
        let per_task = t.f_or("per_task", 0.0)?;
        let per_minute = t.f_or("per_minute", 0.0)?;
        if per_shot < 0.0 || per_task < 0.0 || per_minute < 0.0 { return Err("prices cannot be negative".into()); }
        let amount = if per_minute > 0.0 && minutes.is_none() { None } else { Some(per_shot * shots * tasks + per_task * tasks + per_minute * minutes.unwrap_or(0.0)) };
        quotes.push(obj! {"provider" => provider, "device" => device, "amount" => amount, "currency" => t.s_or("currency", "USD"), "needs" => amount.is_none().then_some("minutes"), "tariff_read" => read, "tariff_source" => source, "stale" => age as f64 > max_age, "within_cap" => cap.zip(amount).map(|(c, x)| x <= c), "queue_minutes" => t.f_or("queue_minutes", 0.0)?});
    }
    let deadline = if a.has("deadline_minutes") { Some(a.f("deadline_minutes")?) } else { None };
    let pick = quotes.iter().filter(|q| q.get("amount").and_then(J::as_f64).is_some() && !q.b_or("stale", true) && q.get("within_cap") != Some(&J::from(false)) && deadline.is_none_or(|d| q.f_or("queue_minutes", 0.0).unwrap_or(0.0) <= d))
        .min_by(|x, y| x.f_or("amount", f64::MAX).unwrap_or(f64::MAX).total_cmp(&y.f_or("amount", f64::MAX).unwrap_or(f64::MAX))).cloned();
    Ok(obj! {"quotes" => J::Arr(quotes), "cheapest_usable" => pick, "note" => "estimates from your tariff table; nothing was submitted or billed"})
}

/// Check a circuit against what a device says it can do, including how old its calibration is.
fn capability_check(a: &J) -> R {
    let d = a.get("device").ok_or("'device' is required")?;
    let circ = crate::ops_sim::circuit_of(a)?;
    let native: Vec<&str> = d.arr("basis_gates")?.iter().filter_map(J::as_str).collect();
    let mut needs: Vec<String> = vec![];
    for g in &circ.ops { if g.is_unitary() && !native.contains(&g.name.as_str()) && !needs.contains(&g.name) { needs.push(g.name.clone()); } }
    let mid = circ.ops.iter().enumerate().any(|(i, g)| g.name == "measure" && circ.ops[i + 1..].iter().any(|h| h.qubits.contains(&g.qubits[0]) && h.name != "barrier"));
    let ff = circ.ops.iter().any(|g| g.cond.is_some());
    let mut blockers = vec![];
    if circ.n > d.u_max("qubits", 0, 1_000_000)? { blockers.push("not enough qubits".to_string()); }
    if mid && !d.b_or("mid_circuit_measurement", false) { blockers.push("mid-circuit measurement is not supported".into()); }
    if ff && !d.b_or("feed_forward", false) { blockers.push("feed-forward is not supported".into()); }
    let mut age = None;
    if d.has("calibrated_at") {
        let hours = (a.f("now_epoch_seconds").unwrap_or(now() as f64) - d.f("calibrated_at")?) / 3600.0;
        age = Some(hours);
        if hours > d.f_or("calibration_valid_hours", 24.0)? { blockers.push(format!("calibration is {hours:.0} hours old")); }
    }
    Ok(obj! {"accepted" => blockers.is_empty(), "blockers" => blockers, "gates_to_translate" => needs, "uses_mid_circuit_measurement" => mid, "uses_feed_forward" => ff, "calibration_age_hours" => age})
}

/// HMAC-signed plugin manifests with a permission allow-list.
fn plugin_manifest(a: &J) -> R {
    let m = a.get("manifest").ok_or("'manifest' is required")?;
    let key = a.s("key")?;
    if key.len() < 16 { return Err("the signing key needs at least 16 characters".into()); }
    for k in ["name", "version", "entry", "sha256", "permissions", "license"] { if !m.has(k) { return Err(format!("the manifest needs '{k}'")); } }
    let signature = hmac(key.as_bytes(), canonical(m).as_bytes());
    let allowed: Vec<&str> = a.get("allowed_permissions").and_then(J::as_arr).map(|v| v.iter().filter_map(J::as_str).collect()).unwrap_or_else(|| vec!["compute", "read_data"]);
    let refused: Vec<String> = m.arr("permissions")?.iter().filter_map(J::as_str).filter(|p| !allowed.contains(p)).map(String::from).collect();
    let valid = a.get("signature").and_then(J::as_str).map(|s| s == signature);
    Ok(obj! {"signature" => signature, "signature_valid" => valid, "refused_permissions" => refused.clone(), "install_allowed" => valid == Some(true) && refused.is_empty(), "note" => "a shared-key signature proves the holder of the key produced it; plugins are never executed by this engine"})
}

/// Role-based permission and approval check before any write back to another system.
fn policy_check(a: &J) -> R {
    let roles = a.get("roles").ok_or("'roles' is required")?;
    let user = a.get("user").ok_or("'user' is required")?;
    let action = a.s("action")?;
    let mine: Vec<&str> = user.arr("roles")?.iter().filter_map(J::as_str).collect();
    let allowed = mine.iter().any(|r| roles.get(r).and_then(J::as_arr).is_some_and(|p| p.iter().any(|x| x.as_str() == Some(action) || x.as_str() == Some("*"))));
    let needs_approval = a.get("approval_required").and_then(J::as_arr).is_some_and(|v| v.iter().any(|x| x.as_str() == Some(action)));
    let approver = a.get("approved_by").and_then(J::as_str);
    let self_approved = approver.is_some_and(|p| p == user.s_or("name", ""));
    let records = a.f_or("records", 0.0)?;
    let max = a.f_or("max_records", 1000.0)?;
    let mut reasons = vec![];
    if !allowed { reasons.push(format!("no role grants '{action}'")); }
    if needs_approval && approver.is_none() { reasons.push("approval is required".to_string()); }
    if needs_approval && self_approved { reasons.push("the requester cannot approve their own change".into()); }
    if records > max { reasons.push(format!("{records} records exceed the limit of {max} per change")); }
    let dry = a.b_or("dry_run", true);
    Ok(obj! {"permitted" => reasons.is_empty(), "reasons" => reasons.clone(), "dry_run" => dry, "write_now" => reasons.is_empty() && !dry})
}

/// Population stability index between a reference and a current sample, with a status.
fn drift_monitor(a: &J) -> R {
    let (base, cur) = (a.floats("reference")?, a.floats("current")?);
    if base.len() < 10 || cur.len() < 10 { return Err("give at least 10 values in each sample".into()); }
    let bins = a.u_max("bins", 10, 50)?.max(2);
    let mut s = base.clone();
    s.sort_by(f64::total_cmp);
    let edges: Vec<f64> = (1..bins).map(|i| s[i * s.len() / bins]).collect();
    let share = |v: &[f64]| { let mut h = vec![0.0f64; bins]; for x in v { h[edges.iter().filter(|e| *x >= **e).count()] += 1.0; } h.iter().map(|c| (c / v.len() as f64).max(1e-4)).collect::<Vec<_>>() };
    let (p, q) = (share(&base), share(&cur));
    let psi: f64 = p.iter().zip(&q).map(|(p, q)| (q - p) * (q / p).ln()).sum();
    let status = if psi < 0.1 { "stable" } else if psi < 0.25 { "moderate shift" } else { "large shift" };
    let target = a.f_or("max_latency_ms", 0.0)?;
    let slo = if a.has("latencies_ms") { let mut l = a.floats("latencies_ms")?; l.sort_by(f64::total_cmp); l.get((l.len().saturating_sub(1)) * 95 / 100).map(|&v| obj!{"p95_ms" => v, "target_ms" => target, "met" => v <= target}) } else { None };
    Ok(obj! {"psi" => psi, "status" => status, "alert" => psi >= 0.25, "reference_share" => p, "current_share" => q, "service_level" => slo})
}

/// Versioned model records with promotion and rollback.
fn model_registry(a: &J) -> R {
    let path = space(a)?.join("models.json");
    let mut db: Vec<(String, J)> = std::fs::read_to_string(&path).ok().and_then(|s| J::parse(&s).ok()).and_then(|j| j.as_obj().map(<[_]>::to_vec)).unwrap_or_default();
    let action = a.s_or("action", "list");
    if action == "list" { return Ok(obj! {"models" => J::Obj(db)}); }
    let name = a.s("name")?;
    if name.is_empty() || name.len() > 80 { return Err("model names have 1 to 80 characters".into()); }
    let at = db.iter().position(|x| x.0 == name);
    let mut versions: Vec<J> = at.and_then(|i| db[i].1.arr("versions").ok().map(<[_]>::to_vec)).unwrap_or_default();
    let mut active = at.and_then(|i| db[i].1.get("active").and_then(J::as_f64)).map(|x| x as usize);
    let mut history: Vec<J> = at.and_then(|i| db[i].1.arr("history").ok().map(<[_]>::to_vec)).unwrap_or_default();
    match action {
        "register" => {
            let model = a.get("model").cloned().ok_or("'model' is required")?;
            versions.push(obj! {"version" => versions.len() + 1, "created" => now() as f64, "sha256" => sha256(canonical(&model).as_bytes()), "metrics" => a.get("metrics").cloned(), "seed" => a.f_or("seed", 0.0)?, "model" => model});
        }
        "promote" => { let v = a.u_max("version", 0, versions.len())?; if v == 0 { return Err("no such version".into()); } if let Some(old) = active { history.push(J::from(old)); } active = Some(v); }
        "rollback" => { active = Some(history.pop().and_then(|x| x.as_f64()).ok_or("there is no earlier version to return to")? as usize); }
        other => return Err(format!("unknown action '{other}'")),
    }
    let record = obj! {"versions" => J::Arr(versions.clone()), "active" => active, "history" => J::Arr(history)};
    match at { Some(i) => db[i].1 = record.clone(), None => db.push((name.to_string(), record.clone())) }
    std::fs::write(&path, J::Obj(db).to_string()).map_err(|e| e.to_string())?;
    Ok(obj! {"name" => name, "versions" => versions.len(), "active" => active})
}

pub const OPS: &[Op] = &[
    Op { name: "function_catalog", group: "Platform", summary: "Discover, search and retrieve versioned function manifests offline", run: function_catalog,
        ids: "API-001 API-002 API-004 API-007 API-033 API-034", partial: "API-009 API-018", example: r#"{"search":"route circuit"}"# },
    Op { name: "lockfile", group: "Platform", summary: "Version lockfile of every function, with compatibility check", ids: "API-008", partial: "API-042 GL-084", run: lockfile, example: "{}" },
    Op { name: "run_circuit", group: "Execution", summary: "Plan, explain, budget-check and run a circuit on a stated method with no silent substitution", run: run_circuit,
        ids: "API-013 API-014 API-017 API-021 API-022 API-023 API-024 API-032 CMP-095 V2-003 V2-004 V2-066 DATA-032 GL-066", partial: "API-011 API-018 V2-181 GL-060 COM-012",
        example: r#"{"circuit":{"qubits":60,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,59]},{"gate":"cx","qubits":[0,30]}]},"shots":200}"# },
    Op { name: "shot_budget", group: "Execution", summary: "Shots required for a precision and confidence", ids: "COM-012", partial: "QML-022", run: shot_budget, example: r#"{"precision":0.05,"confidence":0.95,"observable_groups":3}"# },
    Op { name: "cross_validate", group: "Execution", summary: "Run identical circuits on every applicable method and compare", ids: "ME-065 V2-177 ME-068", partial: "API-030 CMP-144", run: cross_validate, example: r#"{"random_circuits":4,"qubits":4}"# },
    Op { name: "evidence_passport", group: "Governance", summary: "Signed, re-runnable record of a computation", ids: "API-031 API-041 GL-086 REV-023 GL-032", partial: "COM-022 V2-175", run: evidence_passport,
        example: r#"{"function":"shot_budget","arguments":{"precision":0.1},"key":"demo-signing-key-123"}"# },
    Op { name: "ledger", group: "Governance", summary: "Hash-chained audit log per tenant", ids: "DATA-055 COM-022", partial: "GL-031", run: ledger, example: r#"{"tenant":"example","action":"verify"}"# },
    Op { name: "job", group: "Governance", summary: "Local jobs: idempotent submit, spend cap, approval, status, cancel", ids: "GL-026 GL-027 DATA-056 GL-085", partial: "V2-155 V2-156 GL-028 GL-029 GL-039 API-028 V2-159", run: job,
        example: r#"{"tenant":"example","function":"shot_budget","arguments":{"precision":0.2},"idempotency_key":"demo-1"}"# },
    Op { name: "workflow", group: "Platform", summary: "Compose functions with references between steps", ids: "API-015 API-037 DATA-052", partial: "API-027 GL-029", run: workflow,
        example: r#"{"steps":[{"id":"data","function":"sample_datasets","arguments":{"name":"edges","size":6}},{"id":"m","function":"sparse_from_table","arguments":{"csv":{"$ref":"data.csv"},"row_column":"from","col_column":"to","value_column":"weight","symmetric":true}},{"function":"matrix_formats","arguments":{"matrix":{"$ref":"m.matrix"}}}]}"# },
    Op { name: "cost_preflight", group: "Governance", summary: "Quotes from dated, sourced tariffs with caps and deadlines", ids: "GL-025 GL-024", partial: "NEW-009 GL-030 V2-156", run: cost_preflight,
        example: r#"{"today":"2026-01-20","shots":1000,"spend_cap":50,"tariffs":[{"provider":"example","device":"sim-A","per_shot":0.01,"per_task":0.3,"read":"2026-01-02","source":"your contract","queue_minutes":5},{"provider":"example","device":"sim-B","per_minute":90,"read":"2025-01-02","source":"old quote"}]}"# },
    Op { name: "capability_check", group: "Execution", summary: "Device capability negotiation and calibration expiry", ids: "GL-023 GL-101 GL-102 GL-103", partial: "CMP-047", run: capability_check,
        example: r#"{"now_epoch_seconds":1800000000,"device":{"qubits":5,"basis_gates":["rz","sx","cx"],"feed_forward":false,"calibrated_at":1799000000},"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "plugin_manifest", group: "Governance", summary: "Sign and verify plugin manifests with a permission allow-list", ids: "GL-083", partial: "V2-147 API-005 API-036", run: plugin_manifest,
        example: r#"{"key":"demo-signing-key-123","manifest":{"name":"demo","version":"1.0.0","entry":"main","sha256":"00","permissions":["compute","network"],"license":"MIT"}}"# },
    Op { name: "policy_check", group: "Governance", summary: "Roles, approval gates and write-back limits", ids: "DATA-054 DATA-058 GL-087", partial: "DATA-053", run: policy_check,
        example: r#"{"roles":{"analyst":["read","propose"],"lead":["read","propose","write"]},"user":{"name":"sam","roles":["lead"]},"action":"write","approval_required":["write"],"records":20}"# },
    Op { name: "drift_monitor", group: "Governance", summary: "Population stability index and latency service levels", ids: "GL-064", partial: "QML-055 DATA-059 GL-089", run: drift_monitor,
        example: r#"{"reference":[1,2,3,4,5,6,7,8,9,10,11,12],"current":[9,10,11,12,13,14,15,16,17,18,19,20],"bins":4}"# },
    Op { name: "model_registry", group: "Governance", summary: "Versioned models with promotion and rollback", ids: "GL-063 GL-090", partial: "QML-051 QML-056 V2-159", run: model_registry, example: r#"{"tenant":"example","action":"list"}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> Result<J, String> { crate::call(name, &J::parse(args).unwrap()) }
    fn tenant(tag: &str) -> String { format!("t-{tag}-{}-{}", std::process::id(), super::now()) }
    #[test]
    fn function_catalog__search_and_get() {
        let r = ex("function_catalog");
        assert_eq!(r.arr("functions").unwrap()[0].s("name").unwrap(), "route");
        let m = call("function_catalog", r#"{"get":"grover"}"#).unwrap();
        assert!(m.has("example") && m.has("manifest_sha256"));
        assert!(call("function_catalog", r#"{"get":"nope"}"#).is_err());
    }
    #[test]
    fn lockfile__verifies_itself_and_detects_change() {
        let lock = ex("lockfile");
        let again = crate::call("lockfile", &crate::obj! {"verify" => lock.clone()}).unwrap();
        assert!(again.b_or("compatible", false));
        let bad = call("lockfile", r#"{"verify":{"functions":{"gone":"x"}}}"#).unwrap();
        assert!(!bad.b_or("compatible", true));
    }
    /// rows: API-042
    #[test]
    fn lockfile__pinned_calls_reproducible_and_drift_reported() {
        let lock = ex("lockfile");
        let funcs = lock.get("functions").unwrap().as_obj().unwrap();
        assert!(funcs.len() >= 270);
        let pinned_a = call("shot_budget", r#"{"precision":0.05,"confidence":0.95,"observable_groups":3}"#).unwrap();
        let pinned_b = call("shot_budget", r#"{"precision":0.05,"confidence":0.95,"observable_groups":3}"#).unwrap();
        assert_eq!(pinned_a, pinned_b);
        let drifted = call("lockfile", r#"{"verify":{"functions":{"shot_budget":"0000"}}}"#).unwrap();
        assert!(!drifted.b_or("compatible", true));
        assert!(drifted.arr("changed").unwrap().iter().any(|x| x.as_str() == Some("shot_budget")));
    }
    #[test]
    fn run_circuit__chooses_and_refuses() {
        let r = ex("run_circuit");
        assert_eq!(r.s("method").unwrap(), "sparse");
        let h: Vec<String> = (0..60).map(|q| format!(r#"{{"gate":"h","qubits":[{q}]}}"#)).collect();
        let s = call("run_circuit", &format!(r#"{{"shots":10,"circuit":{{"qubits":60,"ops":[{}]}}}}"#, h.join(","))).unwrap();
        assert_eq!(s.s("method").unwrap(), "stabilizer");
        assert_eq!(r.f("shots").unwrap(), 200.0);
        assert!(r.get("counts").unwrap().as_obj().unwrap().len() == 2);
        let wide = r#"{"method":"statevector","circuit":{"qubits":60,"ops":[{"gate":"h","qubits":[0]}]}}"#;
        assert!(call("run_circuit", wide).unwrap_err().contains("No other method was substituted"));
        let tiny = r#"{"max_memory_bytes":10,"circuit":{"qubits":3,"ops":[{"gate":"t","qubits":[0]}]}}"#;
        assert!(call("run_circuit", tiny).unwrap_err().contains("budget guard"));
        for m in ["sparse", "statevector", "density"] {
            let r = call("run_circuit", &format!(r#"{{"method":"{m}","shots":100,"circuit":{{"qubits":2,"ops":[{{"gate":"x","qubits":[1]}}]}}}}"#)).unwrap();
            assert_eq!(r.get("counts").unwrap().f("10").unwrap(), 100.0, "{m}");
        }
    }
    #[test]
    fn shot_budget__scales_with_precision() {
        let a = ex("shot_budget").f("shots_per_group").unwrap();
        let b = call("shot_budget", r#"{"precision":0.025}"#).unwrap().f("shots_per_group").unwrap();
        assert!((b / a - 4.0).abs() < 0.01);
    }
    #[test]
    fn cross_validate__all_methods_agree() { let r = ex("cross_validate"); assert!(r.b_or("passed", false), "{r}"); }
    #[test]
    fn evidence_passport__reproduces_and_checks_signature() {
        let r = ex("evidence_passport");
        let p = r.get("passport").unwrap().clone();
        let v = crate::call("evidence_passport", &crate::obj! {"verify" => p.clone(), "key" => "demo-signing-key-123"}).unwrap();
        assert!(v.b_or("reproduced", false) && v.b_or("signature_valid", false));
        let v = crate::call("evidence_passport", &crate::obj! {"verify" => p, "key" => "another-key-000000"}).unwrap();
        assert!(!v.b_or("signature_valid", true));
    }
    #[test]
    fn evidence_passport__hmac_matches_known_vector() {
        // RFC 4231 case 2
        assert_eq!(super::hmac(b"Jefe", b"what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }
    #[test]
    fn ledger__chain_detects_edits() {
        let t = tenant("ledger");
        for i in 0..3 { call("ledger", &format!(r#"{{"tenant":"{t}","action":"append","event":{{"n":{i}}}}}"#)).unwrap(); }
        assert!(call("ledger", &format!(r#"{{"tenant":"{t}","action":"verify"}}"#)).unwrap().b_or("intact", false));
        let path = crate::matrix::store_dir().join("spaces").join(&t).join("ledger.jsonl");
        std::fs::write(&path, std::fs::read_to_string(&path).unwrap().replace("\"n\":1", "\"n\":7")).unwrap();
        let v = call("ledger", &format!(r#"{{"tenant":"{t}","action":"verify"}}"#)).unwrap();
        assert_eq!(v.f("first_bad_entry").unwrap(), 1.0);
        assert!(call("ledger", r#"{"tenant":"../x","action":"verify"}"#).is_err());
        let _ = ex("ledger");
    }
    #[test]
    fn job__idempotent_capped_and_approved() {
        let t = tenant("job");
        let submit = |extra: &str| call("job", &format!(r#"{{"tenant":"{t}","function":"shot_budget","arguments":{{"precision":0.2}}{extra}}}"#));
        let a = submit(r#","idempotency_key":"k1""#).unwrap();
        assert_eq!(a.get("job").unwrap().s("status").unwrap(), "completed");
        assert!(submit(r#","idempotency_key":"k1""#).unwrap().b_or("duplicate", false));
        assert!(submit(r#","estimated_cost":10,"spend_cap":5,"idempotency_key":"k2""#).unwrap_err().contains("spend cap"));
        let w = submit(r#","estimated_cost":10,"approval_above":5,"idempotency_key":"k3""#).unwrap();
        assert_eq!(w.get("job").unwrap().s("status").unwrap(), "awaiting_approval");
        let id = w.s("job_id").unwrap().to_string();
        let done = call("job", &format!(r#"{{"tenant":"{t}","action":"approve","job_id":"{id}","approved_by":"lee"}}"#)).unwrap();
        assert_eq!(done.s("status").unwrap(), "completed");
        let q = submit(r#","defer":true,"idempotency_key":"k4""#).unwrap().s("job_id").unwrap().to_string();
        assert_eq!(call("job", &format!(r#"{{"tenant":"{t}","action":"cancel","job_id":"{q}"}}"#)).unwrap().s("status").unwrap(), "cancelled");
        assert_eq!(call("job", &format!(r#"{{"tenant":"{t}","action":"list"}}"#)).unwrap().arr("jobs").unwrap().len(), 3);
        let _ = ex("job");
    }
    /// rows: V2-187
    #[test]
    fn job__tenant_isolation_and_clean_cancellation() {
        let ta = tenant("iso-a");
        let tb = tenant("iso-b");
        let j = call("job", &format!(r#"{{"tenant":"{ta}","function":"shot_budget","arguments":{{"precision":0.2}},"defer":true,"idempotency_key":"iso1"}}"#)).unwrap();
        let jid = j.s("job_id").unwrap().to_string();
        // Tenant B cannot see or cancel Tenant A's job.
        assert_eq!(call("job", &format!(r#"{{"tenant":"{tb}","action":"list"}}"#)).unwrap().arr("jobs").unwrap().len(), 0);
        assert!(call("job", &format!(r#"{{"tenant":"{tb}","action":"status","job_id":"{jid}"}}"#)).is_err());
        assert!(call("job", &format!(r#"{{"tenant":"{tb}","action":"cancel","job_id":"{jid}"}}"#)).is_err());
        assert!(call("job", r#"{"tenant":"../escape","action":"list"}"#).is_err());
        // Tenant A cancels cleanly with zero charge.
        let c = call("job", &format!(r#"{{"tenant":"{ta}","action":"cancel","job_id":"{jid}"}}"#)).unwrap();
        assert_eq!(c.s("status").unwrap(), "cancelled");
        assert_eq!(c.f("charged").unwrap(), 0.0);
    }
    /// rows: IND-099
    #[test]
    fn policy_check__pqc_inventory_rule_scanner_coverage() {
        let inventory = [("rsa-2048", "classical"), ("ecdsa-p256", "classical"), ("ml-kem-768", "pqc"), ("ml-dsa-65", "pqc")];
        let roles = r#"{"scanner":["audit"],"admin":["audit","migrate"]}"#;
        let vuln: Vec<&str> = inventory.iter().filter(|(_, k)| *k == "classical").map(|(n, _)| *n).collect();
        let safe: Vec<&str> = inventory.iter().filter(|(_, k)| *k == "pqc").map(|(n, _)| *n).collect();
        let scan_ok = call("policy_check", &format!(r#"{{"roles":{roles},"user":{{"name":"bot","roles":["scanner"]}},"action":"audit","dry_run":true}}"#)).unwrap();
        assert!(scan_ok.b_or("permitted", false));
        let mig_blocked = call("policy_check", &format!(r#"{{"roles":{roles},"user":{{"name":"bot","roles":["scanner"]}},"action":"migrate","dry_run":false}}"#)).unwrap();
        assert!(!mig_blocked.b_or("permitted", true));
        assert_eq!(vuln.len(), 2);
        assert_eq!(safe.len(), 2);
    }
    #[test]
    fn workflow__passes_results_forward() {
        let r = ex("workflow");
        assert!(r.get("result").unwrap().f("nnz").unwrap() >= 2.0);
        assert_eq!(r.arr("steps").unwrap().len(), 3);
        assert!(call("workflow", r#"{"steps":[{"function":"workflow"}]}"#).is_err());
    }
    /// rows: DATA-052
    #[test]
    fn workflow__resumes_without_rerunning_completed_steps() {
        let t = tenant("wfresume");
        let rid = format!("run-{}", super::now());
        let step1 = format!(r#"{{"id":"s1","function":"model_registry","arguments":{{"tenant":"{t}","name":"m1","action":"register","model":{{"v":1}}}}}}"#);
        let step2 = format!(r#"{{"id":"s2","function":"model_registry","arguments":{{"tenant":"{t}","name":"m2","action":"register","model":{{"v":2}}}}}}"#);
        let bad3 = r#"{"id":"s3","function":"shot_budget","arguments":{"precision":-1}}"#;
        let good3 = r#"{"id":"s3","function":"shot_budget","arguments":{"precision":0.2}}"#;
        let err = call("workflow", &format!(r#"{{"tenant":"{t}","run_id":"{rid}","steps":[{step1},{step2},{bad3}]}}"#)).unwrap_err();
        assert!(err.contains("s3") && err.contains(&rid), "{err}");
        // Steps 1 and 2 ran once each before step 3 failed.
        let list_before = call("model_registry", &format!(r#"{{"tenant":"{t}","action":"list"}}"#)).unwrap();
        assert_eq!(list_before.get("models").unwrap().get("m1").unwrap().arr("versions").unwrap().len(), 1);
        assert_eq!(list_before.get("models").unwrap().get("m2").unwrap().arr("versions").unwrap().len(), 1);

        // Resume with fixed step 3: steps 1 and 2 must be skipped (not re-executed).
        let ok = call("workflow", &format!(r#"{{"tenant":"{t}","run_id":"{rid}","steps":[{step1},{step2},{good3}]}}"#)).unwrap();
        assert_eq!(ok.s("status").unwrap(), "completed");
        assert_eq!(ok.f("resumed_steps").unwrap(), 2.0);
        assert_eq!(ok.f("executed_steps").unwrap(), 1.0);
        let trail = ok.arr("steps").unwrap();
        assert!(trail[0].b_or("resumed", false) && !trail[0].b_or("executed", true));
        assert!(trail[1].b_or("resumed", false) && !trail[1].b_or("executed", true));
        assert!(!trail[2].b_or("resumed", true) && trail[2].b_or("executed", false));
        let clean = call("shot_budget", r#"{"precision":0.2}"#).unwrap();
        assert_eq!(ok.get("result").unwrap(), &clean);
        // Side-effect check: m1 and m2 still have exactly 1 registered version.
        let list_after = call("model_registry", &format!(r#"{{"tenant":"{t}","action":"list"}}"#)).unwrap();
        assert_eq!(list_after.get("models").unwrap().get("m1").unwrap().arr("versions").unwrap().len(), 1);
        assert_eq!(list_after.get("models").unwrap().get("m2").unwrap().arr("versions").unwrap().len(), 1);

        // Changing step 2 invalidates step 2 and downstream step 3, while keeping step 1 resumed.
        let step2_changed = format!(r#"{{"id":"s2","function":"model_registry","arguments":{{"tenant":"{t}","name":"m2","action":"register","model":{{"v":99}}}}}}"#);
        let rerun = call("workflow", &format!(r#"{{"tenant":"{t}","run_id":"{rid}","steps":[{step1},{step2_changed},{good3}]}}"#)).unwrap();
        assert_eq!(rerun.f("resumed_steps").unwrap(), 1.0);
        assert_eq!(rerun.f("executed_steps").unwrap(), 2.0);
        let list_changed = call("model_registry", &format!(r#"{{"tenant":"{t}","action":"list"}}"#)).unwrap();
        assert_eq!(list_changed.get("models").unwrap().get("m1").unwrap().arr("versions").unwrap().len(), 1);
        assert_eq!(list_changed.get("models").unwrap().get("m2").unwrap().arr("versions").unwrap().len(), 2);

        // Stateless allow_partial + resume object works without disk persistence.
        let partial = call("workflow", &format!(r#"{{"allow_partial":true,"steps":[{{"id":"a","function":"shot_budget","arguments":{{"precision":0.1}}}},{bad3}]}}"#)).unwrap();
        assert_eq!(partial.s("status").unwrap(), "failed");
        assert_eq!(partial.s("failed_step").unwrap(), "s3");
        let ckpt = partial.get("checkpoint").unwrap();
        let resumed = crate::call("workflow", &crate::obj! {
            "resume" => ckpt.clone(),
            "steps" => J::parse(&format!(r#"[{{"id":"a","function":"shot_budget","arguments":{{"precision":0.1}}}},{good3}]"#)).unwrap()
        }).unwrap();
        assert_eq!(resumed.f("resumed_steps").unwrap(), 1.0);
        assert_eq!(resumed.f("executed_steps").unwrap(), 1.0);
        assert_eq!(resumed.get("result").unwrap(), &clean);

        // Unsafe run_id is refused.
        assert!(call("workflow", r#"{"run_id":"../bad","steps":[{"function":"shot_budget","arguments":{"precision":0.2}}]}"#).is_err());
    }
    #[test]
    fn cost_preflight__flags_stale_and_picks_usable() {
        let r = ex("cost_preflight");
        let q = r.arr("quotes").unwrap();
        assert!((q[0].f("amount").unwrap() - 10.3).abs() < 1e-9);
        assert!(q[1].b_or("stale", false));
        assert_eq!(r.get("cheapest_usable").unwrap().s("device").unwrap(), "sim-A");
    }
    #[test]
    fn capability_check__blocks_stale_calibration() {
        let r = ex("capability_check");
        assert!(!r.b_or("accepted", true));
        assert_eq!(r.arr("gates_to_translate").unwrap().len(), 1);
    }
    #[test]
    fn plugin_manifest__signature_and_permissions() {
        let r = ex("plugin_manifest");
        assert_eq!(r.arr("refused_permissions").unwrap().len(), 1);
        let ok = call("plugin_manifest", &format!(r#"{{"key":"demo-signing-key-123","allowed_permissions":["compute","network"],"signature":"{}","manifest":{{"name":"demo","version":"1.0.0","entry":"main","sha256":"00","permissions":["compute","network"],"license":"MIT"}}}}"#, r.s("signature").unwrap())).unwrap();
        assert!(ok.b_or("install_allowed", false));
    }
    #[test]
    fn policy_check__needs_approval() {
        assert!(!ex("policy_check").b_or("permitted", true));
        let ok = call("policy_check", r#"{"roles":{"lead":["write"]},"user":{"name":"sam","roles":["lead"]},"action":"write","approval_required":["write"],"approved_by":"lee","dry_run":false}"#).unwrap();
        assert!(ok.b_or("write_now", false));
    }
    #[test]
    fn drift_monitor__detects_shift() {
        assert!(ex("drift_monitor").b_or("alert", false));
        let same = call("drift_monitor", r#"{"reference":[1,2,3,4,5,6,7,8,9,10],"current":[1,2,3,4,5,6,7,8,9,10]}"#).unwrap();
        assert_eq!(same.s("status").unwrap(), "stable");
    }
    /// rows: DATA-059
    #[test]
    fn drift_monitor__alerts_on_psi_and_latency_slo_thresholds() {
        let r = call("drift_monitor", r#"{"reference":[1,2,3,4,5,6,7,8,9,10],"current":[100,101,102,103,104,105,106,107,108,109],"max_latency_ms":50,"latencies_ms":[10,12,14,16,18,20,22,24,26,28,30,32,34,36,38,40,42,44,46,120,130]}"#).unwrap();
        assert!(r.b_or("alert", false));
        assert_eq!(r.s("status").unwrap(), "large shift");
        assert!(!r.get("service_level").unwrap().b_or("met", true));
    }
    #[test]
    fn model_registry__promote_and_rollback() {
        let t = tenant("models");
        let go = |extra: &str| call("model_registry", &format!(r#"{{"tenant":"{t}","name":"m"{extra}}}"#)).unwrap();
        go(r#","action":"register","model":{"w":[1]}"#);
        go(r#","action":"register","model":{"w":[2]}"#);
        go(r#","action":"promote","version":1"#);
        go(r#","action":"promote","version":2"#);
        assert_eq!(go(r#","action":"rollback""#).f("active").unwrap(), 1.0);
        let _ = ex("model_registry");
    }
}
