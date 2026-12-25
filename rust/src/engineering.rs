//! Engineering services: parameter vectors, control-flow graphs, gate fusion, estimator contract,
//! checkpoints and artifacts, performance gates, spreadsheet reading and interface contracts.
use crate::circuit::{Circuit, Gate, MAX_OPS};
use crate::json::{J, R};
use crate::num::{sha256, Mat, Rng, C, ONE, ZERO};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};

// ── parameters ──────────────────────────────────────────────────────────────
/// Bind one template to many values. Symbols may be vectors: `theta[2]` needs `theta` of length ≥ 3.
fn bind_parameters(a: &J) -> R {
    let template = a.get("circuit").ok_or("'circuit' is required")?;
    let ops = template.arr("ops")?;
    // symbols in first-appearance order; this is also the gradient order
    let mut symbols: Vec<(String, Option<usize>)> = vec![];
    for op in ops {
        for p in op.arr("params").unwrap_or(&[]) {
            let Some(text) = p.as_str() else { continue };
            let chars: Vec<char> = text.chars().collect();
            let mut i = 0;
            while i < chars.len() {
                if !(chars[i].is_ascii_alphabetic() || chars[i] == '_') { i += 1; continue; }
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') { i += 1; }
                let name: String = chars[start..i].iter().collect();
                if name == "pi" || (i < chars.len() && chars[i] == '(') { continue; }
                let mut index = None;
                if i < chars.len() && chars[i] == '[' {
                    let close = chars[i..].iter().position(|&c| c == ']').ok_or("unclosed [")? + i;
                    index = Some(chars[i + 1..close].iter().collect::<String>().parse::<usize>().map_err(|_| "indices are whole numbers")?);
                    i = close + 1;
                }
                if !symbols.iter().any(|s| s.0 == name && s.1 == index) { symbols.push((name, index)); }
            }
        }
    }
    symbols.sort_by(|x, y| x.0.cmp(&y.0).then(x.1.cmp(&y.1)));
    let sets = if a.has("values") { a.arr("values")?.to_vec() } else { vec![] };
    if sets.len() > 1000 { return Err("limit is 1000 bindings".into()); }
    let mut bound = vec![];
    for (k, set) in sets.iter().enumerate() {
        for (name, i) in &symbols {
            let v = set.get(name).ok_or_else(|| format!("binding {k}: '{name}' is missing"))?;
            match (i, v) {
                (None, J::Num(_)) => {}
                (Some(i), J::Arr(list)) => { if list.get(*i).and_then(J::as_f64).is_none() { return Err(format!("binding {k}: '{name}' has {} entries but index {i} is used", list.len())); } }
                (None, _) => return Err(format!("binding {k}: '{name}' is a scalar")),
                (Some(_), _) => return Err(format!("binding {k}: '{name}' is a vector")),
            }
        }
        for (name, list) in set.as_obj().unwrap_or(&[]) {
            if let J::Arr(list) = list { let used = symbols.iter().filter(|s| &s.0 == name).filter_map(|s| s.1).max().map_or(0, |m| m + 1); if list.len() != used { return Err(format!("binding {k}: '{name}' has shape [{}], the circuit expects [{used}]", list.len())); } }
            else if !symbols.iter().any(|s| &s.0 == name) { return Err(format!("binding {k}: '{name}' is not a symbol of this circuit")); }
        }
        let c = Circuit::from_json(template, Some(set))?;
        bound.push(c.to_json());
    }
    Ok(obj! {"symbols" => symbols.iter().map(|(n, i)| i.map_or(n.clone(), |i| format!("{n}[{i}]"))).collect::<Vec<_>>(), "bound" => J::Arr(bound)})
}

// ── control flow ────────────────────────────────────────────────────────────
/// Basic blocks and typed edges for a circuit with classical conditions.
fn control_flow(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let mut blocks: Vec<(Option<(Vec<usize>, u64)>, Vec<usize>)> = vec![];
    for (i, g) in circ.ops.iter().enumerate() {
        let writes = |ops: &[usize], c: &(Vec<usize>, u64)| ops.iter().any(|&k| circ.ops[k].clbits.iter().any(|b| c.0.contains(b)));
        match blocks.last_mut() {
            Some((cond, ops)) if *cond == g.cond && !cond.as_ref().is_some_and(|c| writes(ops, c)) => ops.push(i),
            _ => blocks.push((g.cond.clone(), vec![i])),
        }
    }
    let mut edges = vec![];
    for i in 0..blocks.len() {
        if i + 1 >= blocks.len() { break; }
        match &blocks[i + 1].0 {
            Some(c) => { edges.push(obj! {"from" => i, "to" => i + 1, "when" => format!("c{:?} == {}", c.0, c.1)}); edges.push(obj! {"from" => i, "to" => i + 2, "when" => "otherwise"}); }
            None => edges.push(obj! {"from" => i, "to" => i + 1, "when" => "always"}),
        }
    }
    let json: Vec<J> = blocks.iter().enumerate().map(|(i, (c, ops))| obj! {"block" => i, "condition" => c.as_ref().map(|c| obj!{"bits" => c.0.clone(), "value" => c.1 as usize, "type" => format!("bit[{}]", c.0.len())}), "operations" => ops.clone()}).collect();
    let mut rng = Rng::new(3);
    let noise = crate::sim::Noise::from_json(None)?;
    let mut outcomes: BTreeMap<String, usize> = BTreeMap::new();
    if circ.n <= 12 { for _ in 0..200 { let (_, bits) = crate::sim::run_once(&circ, &mut rng, &noise)?; *outcomes.entry(bits.iter().rev().map(|&b| if b != 0 { '1' } else { '0' }).collect()).or_insert(0) += 1; } }
    Ok(obj! {"blocks" => J::Arr(json), "edges" => J::Arr(edges), "exit_block" => blocks.len(), "classical_bits" => circ.ncl, "sampled_outcomes" => J::Obj(outcomes.into_iter().map(|(k, v)| (k, J::from(v))).collect())})
}

// ── gate fusion ─────────────────────────────────────────────────────────────
/// Merge neighbouring gates into blocks of at most `k` qubits.
fn gate_fusion(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 20 || circ.ops.iter().any(|g| !g.is_unitary() || g.cond.is_some()) { return Err("unitary circuits up to 20 qubits".into()); }
    let k = a.u_max("block_qubits", 2, 4)?.max(1);
    let compile = std::time::Instant::now();
    let mut blocks: Vec<(Vec<usize>, Vec<Gate>)> = vec![];
    for g in &circ.ops {
        // join the latest block that shares a qubit, if the union stays small
        let last = blocks.iter().rposition(|b| b.0.iter().any(|q| g.qubits.contains(q)));
        let joined = last.is_some_and(|i| { let mut u = blocks[i].0.clone(); for &q in &g.qubits { if !u.contains(&q) { u.push(q); } } if u.len() <= k { blocks[i].0 = u; blocks[i].1.push(g.clone()); true } else { false } });
        if !joined { blocks.push((g.qubits.clone(), vec![g.clone()])); }
    }
    let mut fused = Circuit::new(circ.n);
    fused.phase = circ.phase;
    for (qs, gates) in &blocks {
        if qs.len() > k { for g in gates { fused.ops.push(g.clone()); } continue; }
        let mut local = Circuit::new(qs.len());
        for g in gates { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|q| qs.iter().position(|x| x == q).unwrap_or(0)).collect(); local.ops.push(h); }
        let m = crate::compile::unitary(&local)?;
        let mut u = Gate::new("unitary", qs);
        u.matrix = Some(m.d);
        fused.ops.push(u);
    }
    let compile_us = compile.elapsed().as_secs_f64() * 1e6;
    let timed = |c: &Circuit| -> R<(Vec<C>, f64)> { let t = std::time::Instant::now(); let v = crate::sim::statevector(c)?; Ok((v, t.elapsed().as_secs_f64() * 1e6)) };
    let (x, plain_us) = timed(&circ)?;
    let (y, fused_us) = timed(&fused)?;
    let err = x.iter().zip(&y).map(|(a, b)| (*a - *b).abs()).fold(0.0, f64::max);
    Ok(obj! {"gates_before" => circ.ops.len(), "blocks_after" => fused.ops.len(), "largest_state_difference" => err, "compile_us" => compile_us, "evaluate_unfused_us" => plain_us, "evaluate_fused_us" => fused_us, "note" => "single timings on this machine; not a benchmark"})
}

// ── estimator ───────────────────────────────────────────────────────────────
fn predict(w: &[f64], x: &[f64], qubits: usize) -> f64 {
    let mut c = Circuit::new(qubits);
    for layer in 0..2 { for q in 0..qubits { c.r("ry", &[q], &[x[q % x.len()]]); c.r("ry", &[q], &[w[layer * qubits + q]]); } for q in 0..qubits.saturating_sub(1) { c.g("cx", &[q, q + 1]); } }
    let psi = crate::sim::statevector(&c).unwrap_or_default();
    psi.iter().enumerate().map(|(i, a)| if i & 1 == 1 { -a.norm2() } else { a.norm2() }).sum()
}
/// scikit-learn style fit / predict with a serialisable model.
fn estimator(a: &J) -> R {
    let action = a.s_or("action", "fit");
    if action == "predict" {
        let m = a.get("model").ok_or("'model' is required")?;
        let (w, q) = (m.floats("weights")?, m.u_max("qubits", 2, 4)?);
        let x = a.rows("x")?;
        if x.iter().any(|r| r.len() != m.u_max("features", 0, 8).unwrap_or(0)) { return Err("rows do not have the number of features the model was fitted with".into()); }
        if w.len() != 2 * q { return Err("the model weights do not match its qubit count".into()); }
        let score: Vec<f64> = x.iter().map(|r| predict(&w, r, q)).collect();
        return Ok(obj! {"labels" => score.iter().map(|&s| if s >= 0.0 { 1.0 } else { -1.0 }).collect::<Vec<_>>(), "scores" => score});
    }
    if action != "fit" { return Err("action is fit or predict".into()); }
    let x = a.rows("x")?;
    let y = a.floats("y")?;
    if x.len() != y.len() || x.len() < 8 || x.len() > 500 || x[0].is_empty() || x[0].len() > 8 || x.iter().any(|r| r.len() != x[0].len()) || y.iter().any(|&v| v != 1.0 && v != -1.0) { return Err("'x' is 8..500 rows of 1..8 features and 'y' is ±1".into()); }
    let qubits = x[0].len().clamp(2, 4);
    // deterministic split
    let mut order: Vec<usize> = (0..x.len()).collect();
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    for i in (1..order.len()).rev() { order.swap(i, rng.below(i + 1)); }
    let (train, test) = order.split_at(x.len() * 3 / 4);
    let loss = |w: &[f64]| train.iter().map(|&i| (predict(w, &x[i], qubits) - y[i]).powi(2)).sum::<f64>() / train.len() as f64;
    let mut w: Vec<f64> = (0..2 * qubits).map(|_| rng.range(-0.5, 0.5)).collect();
    let finite = |w: &[f64]| -> Vec<f64> { (0..w.len()).map(|k| { let (mut p, mut m) = (w.to_vec(), w.to_vec()); p[k] += 1e-5; m[k] -= 1e-5; (loss(&p) - loss(&m)) / 2e-5 }).collect() };
    // parameter-shift gradient of the loss
    let shift = |w: &[f64]| -> Vec<f64> { (0..w.len()).map(|k| train.iter().map(|&i| { let (mut p, mut m) = (w.to_vec(), w.to_vec()); p[k] += std::f64::consts::FRAC_PI_2; m[k] -= std::f64::consts::FRAC_PI_2; 2.0 * (predict(w, &x[i], qubits) - y[i]) * (predict(&p, &x[i], qubits) - predict(&m, &x[i], qubits)) / 2.0 }).sum::<f64>() / train.len() as f64).collect() };
    let agreement = shift(&w).iter().zip(finite(&w)).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
    for _ in 0..a.u_max("iterations", 60, 500)? { let g = shift(&w); for (p, g) in w.iter_mut().zip(g) { *p -= 0.3 * g; } }
    let acc = |ids: &[usize], f: &dyn Fn(&[f64]) -> f64| ids.iter().filter(|&&i| (f(&x[i]) >= 0.0) == (y[i] > 0.0)).count() as f64 / ids.len().max(1) as f64;
    // classical baseline: ridge linear classifier on the same split
    let d = x[0].len() + 1;
    let mut gm = Mat::zeros(d, d);
    let mut rhs = vec![ZERO; d];
    let feat = |r: &[f64]| -> Vec<f64> { std::iter::once(1.0).chain(r.iter().copied()).collect() };
    for &i in train { let f = feat(&x[i]); for a in 0..d { rhs[a] += crate::num::c(f[a] * y[i], 0.0); for b in 0..d { let v = gm.at(a, b) + crate::num::c(f[a] * f[b], 0.0); gm.set(a, b, v); } } }
    for a in 0..d { let v = gm.at(a, a) + crate::num::c(1e-3, 0.0); gm.set(a, a, v); }
    let lin = crate::num::solve(&gm, &rhs).ok_or("the baseline could not be fitted")?;
    let linear = |r: &[f64]| feat(r).iter().zip(&lin).map(|(a, b)| a * b.re).sum::<f64>();
    let quantum = |r: &[f64]| predict(&w, r, qubits);
    let (q_test, c_test) = (acc(test, &quantum), acc(test, &linear));
    Ok(obj! {"model" => obj!{"weights" => w.clone(), "qubits" => qubits, "features" => x[0].len()}, "gradient_agreement" => agreement, "train_accuracy" => acc(train, &quantum), "test_accuracy" => q_test, "classical_test_accuracy" => c_test,
        "verdict" => if q_test > c_test { "quantum model scored higher on this small split; not evidence of advantage" } else { "the classical baseline is at least as good; prefer it" }, "workload" => obj!{"rows" => x.len(), "features" => x[0].len()}})
}

// ── checkpoints and artifacts ───────────────────────────────────────────────
fn state_bytes(v: &[C]) -> Vec<u8> { v.iter().flat_map(|a| a.re.to_le_bytes().into_iter().chain(a.im.to_le_bytes())).collect() }
fn bytes_state(b: &[u8]) -> Vec<C> { b.chunks_exact(16).map(|c16| crate::num::c(f64::from_le_bytes(c16[..8].try_into().unwrap_or([0; 8])), f64::from_le_bytes(c16[8..].try_into().unwrap_or([0; 8])))).collect() }

/// Content-addressed artifacts that are verified on read, and resumable simulation checkpoints.
fn artifact_store(a: &J) -> R {
    match a.s_or("action", "put") {
        "put" => { let text = a.s("content")?; let (id, new) = crate::matrix::store_put(text.as_bytes())?; Ok(obj! {"id" => id, "bytes" => text.len(), "new" => new}) }
        "get" => { let id = a.s("id")?; let b = crate::matrix::store_get(id)?; if sha256(&b) != id { return Err("the stored artifact is corrupted".into()); } Ok(obj! {"content" => String::from_utf8_lossy(&b).to_string(), "verified" => true}) }
        "checkpoint" => {
            // run part of a circuit and store the state with the hash of the whole program
            let circ = crate::ops_sim::circuit_of(a)?;
            if circ.n > 18 || circ.ops.iter().any(|g| !g.is_unitary()) { return Err("unitary circuits up to 18 qubits".into()); }
            let program = sha256(crate::platform::canonical(&circ.to_json()).as_bytes());
            let (mut state, done) = match a.get("resume_from").and_then(J::as_str) {
                Some(id) => {
                    let header = J::parse(std::str::from_utf8(&crate::matrix::store_get(id)?).map_err(|_| "not a checkpoint")?)?;
                    if header.s("program_sha256")? != program { return Err("this checkpoint belongs to a different circuit".into()); }
                    let blob = crate::matrix::store_get(header.s("state_id")?)?;
                    if sha256(&blob) != header.s("state_id")? { return Err("the checkpoint state is corrupted".into()); }
                    (bytes_state(&blob), header.u_max("operations_done", 0, MAX_OPS)?)
                }
                None => { let mut v = vec![ZERO; 1 << circ.n]; v[0] = ONE; (v, 0) }
            };
            let until = a.u_max("operations", circ.ops.len(), MAX_OPS)?.min(circ.ops.len()).max(done);
            for g in &circ.ops[done..until] { crate::sim::apply_gate(&mut state, g)?; }
            let (state_id, _) = crate::matrix::store_put(&state_bytes(&state))?;
            let header = obj! {"program_sha256" => program, "state_id" => state_id.clone(), "operations_done" => until};
            let (id, _) = crate::matrix::store_put(header.to_string().as_bytes())?;
            Ok(obj! {"checkpoint" => id, "operations_done" => until, "complete" => until == circ.ops.len(), "state_sha256" => state_id, "probabilities" => if circ.n <= 6 { Some(state.iter().map(|v| v.norm2()).collect::<Vec<_>>()) } else { None }})
        }
        other => Err(format!("action is put, get or checkpoint, not '{other}'")),
    }
}

/// Flag a slowdown only when the two sets of timings are actually comparable.
fn regression_gate(a: &J) -> R {
    let (base, cur) = (a.get("baseline").ok_or("'baseline' is required")?, a.get("current").ok_or("'current' is required")?);
    for k in ["workload", "machine", "build"] {
        if base.s(k)? != cur.s(k)? { return Ok(obj! {"comparable" => false, "regression" => J::Null, "reason" => format!("'{k}' differs; speeds from different setups are not compared")}); }
    }
    let (x, y) = (base.floats("samples_ms")?, cur.floats("samples_ms")?);
    if x.len() < 5 || y.len() < 5 || x.iter().chain(&y).any(|&v| !(v > 0.0)) { return Ok(obj! {"comparable" => false, "regression" => J::Null, "reason" => "need at least five positive samples on each side"}); }
    let median = |v: &[f64]| { let mut s = v.to_vec(); s.sort_by(f64::total_cmp); if s.len() % 2 == 1 { s[s.len() / 2] } else { (s[s.len() / 2 - 1] + s[s.len() / 2]) / 2.0 } };
    let ratio = median(&y) / median(&x);
    // Mann–Whitney: share of pairs in which the new run is slower
    let slower = y.iter().flat_map(|b| x.iter().map(move |a| if b > a { 1.0 } else if b == a { 0.5 } else { 0.0 })).sum::<f64>();
    let (n, m) = (x.len() as f64, y.len() as f64);
    let z = (slower - n * m / 2.0) / (n * m * (n + m + 1.0) / 12.0).sqrt();
    let threshold = a.f_or("threshold", 0.10)?;
    let regression = ratio > 1.0 + threshold && z > 2.33;
    Ok(obj! {"comparable" => true, "median_ratio" => ratio, "z_score" => z, "regression" => regression, "rule" => format!("median slower by more than {:.0}% and one-sided p < 0.01", threshold * 100.0)})
}

// ── spreadsheets ────────────────────────────────────────────────────────────
struct Bits<'a> { d: &'a [u8], pos: usize }
impl Bits<'_> {
    fn bit(&mut self) -> R<u32> { let byte = *self.d.get(self.pos / 8).ok_or("compressed data ended early")?; let b = u32::from(byte >> (self.pos % 8) & 1); self.pos += 1; Ok(b) }
    fn take(&mut self, n: u32) -> R<u32> { let mut v = 0; for i in 0..n { v |= self.bit()? << i; } Ok(v) }
}
/// Canonical Huffman table: counts per length and symbols in code order.
fn huffman(lengths: &[u8]) -> (Vec<u16>, Vec<u16>) {
    let mut count = vec![0u16; 16];
    for &l in lengths { count[l as usize] += 1; }
    count[0] = 0;
    let mut symbols = vec![];
    for len in 1..16 { for (s, &l) in lengths.iter().enumerate() { if l == len { symbols.push(s as u16); } } }
    (count, symbols)
}
fn decode(b: &mut Bits, t: &(Vec<u16>, Vec<u16>)) -> R<u16> {
    let (mut code, mut first, mut index) = (0i32, 0i32, 0i32);
    for len in 1..16 {
        code |= b.bit()? as i32;
        let n = i32::from(t.0[len]);
        if code - first < n { return t.1.get((index + code - first) as usize).copied().ok_or_else(|| "bad Huffman code".into()); }
        index += n;
        first = (first + n) << 1;
        code <<= 1;
    }
    Err("bad Huffman code".into())
}
/// RFC 1951 decompression with an output limit.
pub fn inflate(data: &[u8], limit: usize) -> R<Vec<u8>> {
    let mut b = Bits { d: data, pos: 0 };
    let mut out: Vec<u8> = vec![];
    const LBASE: [u16; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
    const LEXTRA: [u8; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
    const DBASE: [u16; 30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
    const DEXTRA: [u8; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
    loop {
        let last = b.bit()?;
        match b.take(2)? {
            0 => {
                b.pos = b.pos.div_ceil(8) * 8;
                let n = b.take(16)? as usize;
                b.take(16)?;
                for _ in 0..n { out.push(b.take(8)? as u8); }
            }
            kind @ (1 | 2) => {
                let (lit, dist) = if kind == 1 {
                    let mut l = [8u8; 288];
                    for i in 144..256 { l[i] = 9; }
                    for i in 256..280 { l[i] = 7; }
                    (huffman(&l), huffman(&[5u8; 30]))
                } else {
                    let (hl, hd, hc) = (b.take(5)? as usize + 257, b.take(5)? as usize + 1, b.take(4)? as usize + 4);
                    let mut cl = [0u8; 19];
                    for &i in [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15].iter().take(hc) { cl[i] = b.take(3)? as u8; }
                    let ct = huffman(&cl);
                    let mut lens: Vec<u8> = vec![];
                    while lens.len() < hl + hd {
                        match decode(&mut b, &ct)? {
                            s @ 0..=15 => lens.push(s as u8),
                            16 => { let prev = *lens.last().ok_or("bad repeat")?; let n = 3 + b.take(2)?; lens.extend(std::iter::repeat_n(prev, n as usize)); }
                            17 => { let n = 3 + b.take(3)?; lens.extend(std::iter::repeat_n(0, n as usize)); }
                            _ => { let n = 11 + b.take(7)?; lens.extend(std::iter::repeat_n(0, n as usize)); }
                        }
                    }
                    (huffman(&lens[..hl]), huffman(&lens[hl..hl + hd]))
                };
                loop {
                    let s = decode(&mut b, &lit)?;
                    if s == 256 { break; }
                    if s < 256 { out.push(s as u8); }
                    else {
                        let i = s as usize - 257;
                        if i >= 29 { return Err("bad length code".into()); }
                        let len = LBASE[i] as usize + b.take(u32::from(LEXTRA[i]))? as usize;
                        let d = decode(&mut b, &dist)? as usize;
                        if d >= 30 { return Err("bad distance code".into()); }
                        let back = DBASE[d] as usize + b.take(u32::from(DEXTRA[d]))? as usize;
                        if back > out.len() { return Err("bad back-reference".into()); }
                        for _ in 0..len { out.push(out[out.len() - back]); }
                    }
                    if out.len() > limit { return Err("the file expands past the size limit".into()); }
                }
            }
            _ => return Err("bad block type".into()),
        }
        if out.len() > limit { return Err("the file expands past the size limit".into()); }
        if last == 1 { return Ok(out); }
    }
}

pub fn base64(s: &str) -> R<Vec<u8>> {
    let mut out = vec![];
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes() {
        let v = match c { b'A'..=b'Z' => c - b'A', b'a'..=b'z' => c - b'a' + 26, b'0'..=b'9' => c - b'0' + 52, b'+' => 62, b'/' => 63, b'=' | b'\n' | b'\r' => continue, _ => return Err("not base64".into()) };
        acc = (acc << 6 | u32::from(v)) & 0xff_ffff;
        bits += 6;
        if bits >= 8 { bits -= 8; out.push((acc >> bits) as u8); }
    }
    Ok(out)
}
/// Entries of a ZIP archive (stored or deflated).
fn unzip(d: &[u8]) -> R<BTreeMap<String, Vec<u8>>> {
    let u16at = |i: usize| -> R<usize> { d.get(i..i + 2).map(|b| usize::from(u16::from_le_bytes([b[0], b[1]]))).ok_or_else(|| "truncated archive".into()) };
    let u32at = |i: usize| -> R<usize> { d.get(i..i + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as usize).ok_or_else(|| "truncated archive".into()) };
    let end = (0..d.len().saturating_sub(21)).rev().find(|&i| d[i..i + 4] == *b"PK\x05\x06").ok_or("not a ZIP archive")?;
    let (count, mut at) = (u16at(end + 10)?, u32at(end + 16)?);
    let mut files = BTreeMap::new();
    let mut total = 0;
    for _ in 0..count.min(2000) {
        if d.get(at..at + 4) != Some(b"PK\x01\x02") { return Err("bad archive directory".into()); }
        let (method, size, nlen, elen, clen, local) = (u16at(at + 10)?, u32at(at + 20)?, u16at(at + 28)?, u16at(at + 30)?, u16at(at + 32)?, u32at(at + 42)?);
        let name = String::from_utf8_lossy(d.get(at + 46..at + 46 + nlen).ok_or("truncated archive")?).to_string();
        let start = local + 30 + u16at(local + 26)? + u16at(local + 28)?;
        let raw = d.get(start..start + size).ok_or("truncated entry")?;
        let data = match method { 0 => raw.to_vec(), 8 => inflate(raw, 20_000_000)?, _ => return Err(format!("'{name}' uses an unsupported compression method")) };
        total += data.len();
        if total > 50_000_000 { return Err("the archive expands past the size limit".into()); }
        files.insert(name, data);
        at += 46 + nlen + elen + clen;
    }
    Ok(files)
}
fn unescape(s: &str) -> String { s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&") }
/// (attributes, inner) of every `<tag …>inner</tag>` or `<tag …/>`.
fn elements<'a>(xml: &'a str, tag: &str) -> Vec<(&'a str, &'a str)> {
    let mut out = vec![];
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut rest = xml;
    while let Some(i) = rest.find(&open) {
        rest = &rest[i + open.len()..];
        if !rest.starts_with([' ', '>', '/']) { continue; }
        let Some(gt) = rest.find('>') else { break };
        let attrs = &rest[..gt];
        if let Some(a) = attrs.strip_suffix('/') { out.push((a, "")); rest = &rest[gt + 1..]; continue; }
        rest = &rest[gt + 1..];
        let Some(end) = rest.find(&close) else { break };
        out.push((attrs, &rest[..end]));
        rest = &rest[end + close.len()..];
    }
    out
}
fn attr(attrs: &str, name: &str) -> Option<String> { let key = format!(" {name}=\""); let padded = format!(" {attrs}"); padded.find(&key).map(|i| { let v = &padded[i + key.len()..]; unescape(&v[..v.find('"').unwrap_or(v.len())]) }) }

/// Cell values of every worksheet. Macros and formulas are never evaluated.
fn read_spreadsheet(a: &J) -> R {
    let bytes = base64(a.s("base64")?)?;
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) { return Err("this is a legacy binary .xls file; save it as .xlsx".into()); }
    let files = unzip(&bytes)?;
    let text = |name: &str| files.get(name).map(|b| String::from_utf8_lossy(b).to_string()).unwrap_or_default();
    let shared: Vec<String> = elements(&text("xl/sharedStrings.xml"), "si").iter().map(|(_, inner)| elements(inner, "t").iter().map(|x| unescape(x.1)).collect()).collect();
    let book = text("xl/workbook.xml");
    if book.is_empty() { return Err("the archive has no workbook".into()); }
    let rels: HashMap<String, String> = elements(&text("xl/_rels/workbook.xml.rels"), "Relationship").iter().filter_map(|(at, _)| Some((attr(at, "Id")?, attr(at, "Target")?))).collect();
    let mut sheets = vec![];
    for (i, (at, _)) in elements(&book, "sheet").iter().enumerate().take(50) {
        let name = attr(at, "name").unwrap_or_else(|| format!("Sheet{}", i + 1));
        let target = attr(at, "r:id").and_then(|id| rels.get(&id).cloned()).unwrap_or_else(|| format!("worksheets/sheet{}.xml", i + 1));
        let path = if let Some(p) = target.strip_prefix('/') { p.to_string() } else { format!("xl/{target}") };
        let mut rows = vec![];
        for (_, row) in elements(&text(&path), "row").into_iter().take(100_000) {
            let mut cells: Vec<J> = vec![];
            for (at, inner) in elements(row, "c") {
                let col = attr(at, "r").map(|r| r.bytes().take_while(u8::is_ascii_uppercase).fold(0usize, |n, c| n * 26 + usize::from(c - b'A' + 1)));
                if let Some(c) = col { while cells.len() + 1 < c && cells.len() < 16_384 { cells.push(J::Null); } }
                let value = elements(inner, "v").first().map(|x| unescape(x.1));
                cells.push(match (attr(at, "t").as_deref(), value) {
                    (Some("s"), Some(v)) => J::from(v.parse::<usize>().ok().and_then(|k| shared.get(k).cloned()).unwrap_or_default()),
                    (Some("inlineStr"), _) => J::from(elements(inner, "t").iter().map(|x| unescape(x.1)).collect::<String>()),
                    (Some("b"), Some(v)) => J::from(v == "1"),
                    (Some("str" | "e"), Some(v)) => J::from(v),
                    (_, Some(v)) => v.parse::<f64>().map_or_else(|_| J::from(v.clone()), J::from),
                    _ => J::Null,
                });
            }
            rows.push(J::Arr(cells));
        }
        sheets.push(obj! {"name" => name, "rows" => J::Arr(rows)});
    }
    Ok(obj! {"sheets" => J::Arr(sheets), "has_macros" => files.keys().any(|k| k.ends_with("vbaProject.bin")), "macros_executed" => false, "formulas" => "cached values only"})
}

// ── contracts ───────────────────────────────────────────────────────────────
/// Run every function's example and hostile inputs; nothing may panic.
fn contract_check(a: &J) -> R {
    let only = a.s_or("group", "");
    let ops = crate::registry();
    let bad_inputs = ["null", "{}", "[]", r#"{"circuit":{"qubits":-1,"ops":"x"}}"#, r#"{"circuit":{"qubits":2,"ops":[{"gate":"nope","qubits":[9]}]},"matrix":[[1,2],[3]],"shots":-5,"data":"x","x":[[]],"y":[],"action":"zzz"}"#];
    let (mut checked, mut problems) = (0, vec![]);
    for op in ops.iter().filter(|o| o.name != "contract_check" && (only.is_empty() || o.group == only)) {
        for text in bad_inputs {
            checked += 1;
            match crate::call(op.name, &J::parse(text)?) {
                Err(e) if e.contains("internal error") => problems.push(format!("{}: {e}", op.name)),
                Err(e) if e.trim().is_empty() => problems.push(format!("{}: empty error message", op.name)),
                _ => {}
            }
        }
    }
    Ok(obj! {"functions" => ops.len() - 1, "hostile_calls" => checked, "problems" => problems.clone(), "passed" => problems.is_empty()})
}

pub const OPS: &[Op] = &[
    Op { name: "bind_parameters", group: "Engineering", summary: "Bind scalar and vector symbols of one circuit to many values", run: bind_parameters,
        ids: "V2-016 V2-018", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"rx","qubits":[0],"params":["theta"]},{"gate":"rx","qubits":[1],"params":["2*theta + w[1]"]},{"gate":"rz","qubits":[1],"params":["w[0]"]}]},"values":[{"theta":0.1,"w":[1,2]},{"theta":0.5,"w":[0,0]}]}"# },
    Op { name: "control_flow", group: "Engineering", summary: "Typed control-flow graph of a circuit with classical conditions", run: control_flow,
        ids: "CMP-004", partial: "", example: r#"{"circuit":{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[0],"cond":{"bits":[0],"value":1}},{"gate":"measure","qubits":[0],"clbits":[1]}]}}"# },
    Op { name: "gate_fusion", group: "Engineering", summary: "Fuse gates into blocks and compare results and timings", run: gate_fusion,
        ids: "ME-040", partial: "", example: r#"{"block_qubits":2,"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.3]},{"gate":"cx","qubits":[1,2]},{"gate":"h","qubits":[2]}]}}"# },
    Op { name: "estimator", group: "Machine learning", summary: "Fit and predict contract with gradient check and classical baseline", run: estimator,
        ids: "GL-043", partial: "", example: r#"{"x":[[1,1],[-1,-1],[1.2,0.8],[-0.9,-1.1],[0.7,1.1],[-1.2,-0.8],[1.1,0.9],[-0.8,-1],[0.9,1.3],[-1.1,-0.7],[1,0.7],[-1,-1.2]],"y":[1,-1,1,-1,1,-1,1,-1,1,-1,1,-1]}"# },
    Op { name: "artifact_store", group: "Engineering", summary: "Verified content-addressed artifacts and resumable checkpoints", run: artifact_store,
        ids: "V2-160", partial: "V2-159", example: r#"{"action":"put","content":"example artifact"}"# },
    Op { name: "regression_gate", group: "Engineering", summary: "Flag reproducible slowdowns and refuse invalid speed comparisons", run: regression_gate,
        ids: "V2-168", partial: "", example: r#"{"baseline":{"workload":"w","machine":"m","build":"release","samples_ms":[10,10.2,9.9,10.1,10,10.3]},"current":{"workload":"w","machine":"m","build":"release","samples_ms":[13,13.1,12.8,13.3,13,12.9]}}"# },
    Op { name: "read_spreadsheet", group: "Data", summary: "Read every sheet of an .xlsx file without running macros or formulas", run: read_spreadsheet,
        ids: "", partial: "DATA-002", example: r#"{"base64":"UEsDBBQAAAAIAAAAAABGqvwAOQAAAGQAAAAPAAAAeGwvd29ya2Jvb2sueG1ssynPL8pOys/PtrMpzkhNLSmG0gp5ibmptkr+ealKCmABzxRbJUMlfVTpkPJ8JGkjkLQ+zBh9uMkAUEsDBBQAAAAIAAAAAACyokMnWwAAAH0AAAAYAAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sTY1BCoAwEAO/IvuBxZOXNCD6A18gpWBRFNqlfl9aBD2FhGGC+0p73kIwosW82kqk6yZ8l5yMvRCFA7QQ6t916qUzJ/E84hkWS0LETBi3CDVCa6u0NpP+1Po9PlBLAwQUAAAAAAAAAAAA8cwTUlUAAABVAAAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQyLnhtbDx3b3Jrc2hlZXQ+PHNoZWV0RGF0YT48cm93PjxjIHI9IkExIiB0PSJiIj48dj4xPC92PjwvYz48L3Jvdz48L3NoZWV0RGF0YT48L3dvcmtzaGVldD5QSwECFAAUAAAACAAAAAAARqr8ADkAAABkAAAADwAAAAAAAAAAAAAAAAAAAAAAeGwvd29ya2Jvb2sueG1sUEsBAhQAFAAAAAgAAAAAALKiQydbAAAAfQAAABgAAAAAAAAAAAAAAAAAZgAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbFBLAQIUABQAAAAAAAAAAADxzBNSVQAAAFUAAAAYAAAAAAAAAAAAAAAAAPcAAAB4bC93b3Jrc2hlZXRzL3NoZWV0Mi54bWxQSwUGAAAAAAMAAwDJAAAAggEAAAAA"}"# },
    Op { name: "contract_check", group: "Engineering", summary: "Exercise every function with hostile input; no panics allowed", run: contract_check,
        ids: "API-040", partial: "", example: r#"{"group":"Governance"}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> Result<J, String> { crate::call(name, &J::parse(args).unwrap()) }
    #[test]
    fn bind_parameters__shared_symbols_and_shape_errors() {
        let r = ex("bind_parameters");
        assert_eq!(r.arr("symbols").unwrap().len(), 3);
        let second = &r.arr("bound").unwrap()[1];
        assert_eq!(second.arr("ops").unwrap()[1].floats("params").unwrap()[0], 1.0);
        let short = r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":["w[1]"]}]},"values":[{"w":[1]}]}"#;
        assert!(call("bind_parameters", short).unwrap_err().contains("index 1"));
        let long = r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":["w[0]"]}]},"values":[{"w":[1,2]}]}"#;
        assert!(call("bind_parameters", long).unwrap_err().contains("shape"));
    }
    #[test]
    fn control_flow__reset_by_feedback() {
        let r = ex("control_flow");
        assert_eq!(r.arr("blocks").unwrap().len(), 3);
        for (bits, _) in r.get("sampled_outcomes").unwrap().as_obj().unwrap() { assert!(bits.starts_with('0'), "the reset failed: {bits}"); }
    }
    #[test]
    fn gate_fusion__agrees_with_unfused() {
        let r = ex("gate_fusion");
        assert!(r.f("largest_state_difference").unwrap() < 1e-9 && r.f("blocks_after").unwrap() < r.f("gates_before").unwrap(), "{r}");
    }
    #[test]
    fn estimator__fit_then_predict() {
        let r = ex("estimator");
        assert!(r.f("gradient_agreement").unwrap() < 1e-6 && r.f("test_accuracy").unwrap() >= 0.99, "{r}");
        let p = crate::call("estimator", &crate::obj! {"action" => "predict", "model" => r.get("model").unwrap().clone(), "x" => J::parse("[[1,1],[-1,-1]]").unwrap()}).unwrap();
        assert_eq!(p.floats("labels").unwrap(), vec![1.0, -1.0]);
    }
    #[test]
    fn artifact_store__verified_and_resumable() {
        let id = ex("artifact_store").s("id").unwrap().to_string();
        assert!(call("artifact_store", &format!(r#"{{"action":"get","id":"{id}"}}"#)).unwrap().b_or("verified", false));
        let circ = r#"{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"ry","qubits":[1],"params":[0.3]}]}"#;
        let full = call("artifact_store", &format!(r#"{{"action":"checkpoint","circuit":{circ}}}"#)).unwrap();
        let half = call("artifact_store", &format!(r#"{{"action":"checkpoint","operations":2,"circuit":{circ}}}"#)).unwrap();
        let resumed = call("artifact_store", &format!(r#"{{"action":"checkpoint","resume_from":"{}","circuit":{circ}}}"#, half.s("checkpoint").unwrap())).unwrap();
        assert_eq!(full.s("state_sha256").unwrap(), resumed.s("state_sha256").unwrap());
        let bad = call("artifact_store", r#"{"action":"put","content":"to be damaged"}"#).unwrap().s("id").unwrap().to_string();
        let dir = crate::matrix::store_dir();
        let file = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).find(|p| p.to_string_lossy().contains(&bad[..16]));
        if let Some(file) = file { std::fs::write(&file, b"damaged").unwrap(); assert!(call("artifact_store", &format!(r#"{{"action":"get","id":"{bad}"}}"#)).is_err()); std::fs::remove_file(file).ok(); }
    }
    #[test]
    fn regression_gate__detects_and_refuses() {
        assert!(ex("regression_gate").b_or("regression", false));
        let r = call("regression_gate", r#"{"baseline":{"workload":"w","machine":"a","build":"release","samples_ms":[1,1,1,1,1]},"current":{"workload":"w","machine":"b","build":"release","samples_ms":[9,9,9,9,9]}}"#).unwrap();
        assert!(!r.b_or("comparable", true));
    }
    #[test]
    fn read_spreadsheet__stored_and_deflated() {
        let r = ex("read_spreadsheet");
        let s = r.arr("sheets").unwrap();
        assert_eq!(s.len(), 2);
        let row = s[0].arr("rows").unwrap()[0].as_arr().unwrap();
        assert_eq!(row[0].as_f64(), Some(7.0));
        assert_eq!(row[2].as_str(), Some("hi"));
        // produced by zlib deflateRaw: fixed and dynamic Huffman blocks must round-trip
        assert_eq!(super::inflate(&[0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0xc8, 0x40, 0x90, 0x00], 100).unwrap(), b"hello hello hello");
    }
    #[test]
    fn contract_check__no_function_panics() {
        assert!(ex("contract_check").b_or("passed", false));
        let all = call("contract_check", "{}").unwrap();
        assert!(all.b_or("passed", false), "{all}");
    }
}
