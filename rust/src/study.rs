//! Measured studies of the matrix engine: what each representation can reach, what a plan saves, what a
//! codec costs. Times and heap peaks are measured on this machine in the call; refusals stay in the tables.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::matrix::{kbit, kset, sparse_run, Key, Plan, Sparse};
use crate::num::{c, sha256, Mat, Rng, C, ONE, ZERO};
use crate::sim::{self, Pauli};
use crate::{obj, Op};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Instant;

// ── heap accounting per thread ──────────────────────────────────────────────
thread_local! { static LIVE: Cell<isize> = const { Cell::new(0) }; static PEAK: Cell<isize> = const { Cell::new(0) }; }
pub struct Counting;
fn track(d: isize) { let _ = LIVE.try_with(|l| { let v = l.get() + d; l.set(v); let _ = PEAK.try_with(|p| if v > p.get() { p.set(v) }); }); }
// SAFETY: every call is passed on unchanged to the system allocator; only two thread-local counters are added.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 { track(l.size() as isize); System.alloc(l) }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) { track(-(l.size() as isize)); System.dealloc(p, l) }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 { track(l.size() as isize); System.alloc_zeroed(l) }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 { track(n as isize - l.size() as isize); System.realloc(p, l, n) }
}
/// Result, extra heap peak on this thread in bytes, and milliseconds.
pub fn measured<T>(f: impl FnOnce() -> T) -> (T, usize, f64) { let base = LIVE.with(Cell::get); PEAK.with(|p| p.set(base)); let t = Instant::now(); let r = f(); let ms = t.elapsed().as_secs_f64() * 1e3; ((r), (PEAK.with(Cell::get) - base).max(0) as usize, ms) }
fn quantile(v: &mut [f64], q: f64) -> f64 { v.sort_by(f64::total_cmp); v[((v.len() as f64 - 1.0) * q).round() as usize] }
/// Repeat, and report median, 95th percentile and a distribution-free interval for the median.
fn repeated(n: usize, mut f: impl FnMut()) -> (f64, f64, [f64; 2]) { let mut v: Vec<f64> = (0..n).map(|_| { let t = Instant::now(); f(); t.elapsed().as_secs_f64() * 1e3 }).collect(); let m = quantile(&mut v, 0.5); let p = quantile(&mut v, 0.95); let h = 0.98 * (n as f64).sqrt(); let lo = ((n as f64 / 2.0 - h).floor().max(0.0)) as usize; let hi = ((n as f64 / 2.0 + h).ceil() as usize).min(n - 1); (m, p, [v[lo], v[hi]]) }
fn stats(r: &(f64, f64, [f64; 2])) -> J { obj! {"median_ms" => r.0, "p95_ms" => r.1, "median_interval95_ms" => r.2.to_vec()} }

// ── reachable widths by family and method ───────────────────────────────────
pub fn workload(family: &str, n: usize, seed: u64) -> R<Circuit> {
    let mut q = Circuit::new(n);
    let mut r = Rng::new(seed);
    match family {
        "basis" => { for i in (0..n).step_by(3) { q.g("x", &[i]); } for i in 0..n - 1 { q.g("cx", &[i, i + 1]); } }
        "product" => for i in 0..n { q.g("h", &[i]).r("rz", &[i], &[0.1 * i as f64]).r("rx", &[i], &[0.3]); },
        "ghz" => { q.g("h", &[0]); for i in 0..n - 1 { q.g("cx", &[i, i + 1]); } }
        "low_entanglement" => { for i in 0..n { q.r("ry", &[i], &[0.3 + 0.01 * (i % 7) as f64]); } for l in 0..2 { for i in (l..n - 1).step_by(2) { q.g("cz", &[i, i + 1]); } for i in 0..n { q.r("rx", &[i], &[0.4]); } } }
        "clifford" => for _ in 0..4 * n { let a = r.below(n); match r.below(3) { 0 => { q.g("h", &[a]); } 1 => { q.g("s", &[a]); } _ => { q.g("cx", &[a, (a + 1 + r.below(n - 1)) % n]); } } },
        "random" => for l in 0..n.min(24) { for i in 0..n { q.r("ry", &[i], &[r.range(-3.0, 3.0)]).r("rz", &[i], &[r.range(-3.0, 3.0)]); } for i in (l % 2..n - 1).step_by(2) { q.g("cx", &[i, i + 1]); } },
        o => return Err(format!("unknown family '{o}'; families: basis, product, ghz, low_entanglement, clifford, random")),
    }
    Ok(q)
}
const FAMILIES: [&str; 6] = ["basis", "product", "ghz", "low_entanglement", "clifford", "random"];
const METHODS: [&str; 6] = ["statevector", "sparse", "mps", "product", "stabilizer", "decision_diagram"];
/// Exact ⟨Z⟩ of the last qubit; every method is asked for the same number.
fn last_z(q: &Circuit, how: &str, limit: usize) -> R<(f64, Vec<(&'static str, J)>)> {
    let n = q.n;
    let z = |v: &[C], k: usize| v.iter().enumerate().map(|(i, a)| if i >> k & 1 == 1 { -a.norm2() } else { a.norm2() }).sum::<f64>();
    Ok(match how {
        "statevector" => { if n > 20 { return Err(format!("refused: 2^{n} amplitudes")); } let v = sim::statevector(q)?; (z(&v, n - 1), vec![("support", J::from(v.iter().filter(|a| a.norm2() > 1e-24).count())), ("state_bytes", J::from(v.len() * 16))]) }
        "sparse" => { let (s, peak) = sparse_run(q, limit)?; (s.iter().map(|(k, a)| if kbit(k, n - 1) == 1 { -a.norm2() } else { a.norm2() }).sum(), vec![("support", J::from(s.len())), ("peak_support", J::from(peak)), ("state_bytes", J::from(s.len() * 80))]) }
        "mps" => { let swaps: usize = q.ops.iter().filter(|g| g.qubits.len() == 2).map(|g| g.qubits[0].abs_diff(g.qubits[1]) - 1).sum(); if swaps > 5000 { return Err(format!("refused: long-range gates would need {swaps} swaps along the chain")); } let mut m = crate::repr::Mps::new(n); for g in &q.ops { m.gate(g, 32)?; let b = m.sites.iter().map(|s| s.1).max().unwrap_or(1); if b >= 32 { return Err("refused: the bond dimension reached 32, so the result could be truncated".into()); } } m.canonicalize(n - 1); let s = &m.sites[n - 1]; let (mut a, mut b) = (0.0, 0.0); for (i, v) in s.2.iter().enumerate() { if (i / s.1) % 2 == 0 { a += v.norm2(); } else { b += v.norm2(); } } (a - b, vec![("max_bond", J::from(m.sites.iter().map(|s| s.1).max())), ("discarded_weight", J::from(m.discarded)), ("state_bytes", J::from(m.sites.iter().map(|s| s.2.len() * 16).sum::<usize>()))]) }
        "product" => { let g = Groups::run(q, 12)?; let p = g.one(n - 1); (1.0 - 2.0 * p, vec![("largest_group", J::from(g.parts.iter().map(|p| p.0.len()).max())), ("state_bytes", J::from(g.bytes()))]) }
        "stabilizer" => { let (t, _) = crate::stab::run(q, &mut Rng::new(1))?; let mut w = vec!['I'; n]; w[n - 1] = 'Z'; let s: String = w.iter().rev().collect(); (f64::from(t.expect(&crate::stab::Tableau::parse_pauli(n, &s)?)), vec![("state_bytes", J::from(2 * n * (2 * n.div_ceil(64) * 8)))]) }
        _ => { if n > 60 { return Err("refused: the diagram engine indexes at most 60 qubits".into()); } let order: Vec<usize> = (0..n).rev().collect(); let (d, e, peak) = crate::repr::dd_run(q, &order, limit.min(20_000))?; (d.z_last(e, &order, n - 1), vec![("peak_nodes", J::from(peak)), ("state_bytes", J::from(peak * 32))]) }
    })
}
fn workload_matrix(a: &J) -> R {
    let widths: Vec<usize> = if a.has("widths") { a.uints("widths")? } else { vec![8, 50, 500] };
    if widths.is_empty() || widths.len() > 12 || widths.iter().any(|n| !(2..=500).contains(n)) { return Err("'widths' lists 1 to 12 values from 2 to 500".into()); }
    let pick = |k: &str, all: &[&'static str]| -> R<Vec<&'static str>> { match a.get(k) { Some(J::Arr(v)) => v.iter().map(|x| all.iter().find(|f| Some(**f) == x.as_str()).copied().ok_or_else(|| format!("'{k}' has an unknown entry {x}"))).collect(), _ => Ok(all.to_vec()) } };
    let (fam, met) = (pick("families", &FAMILIES)?, pick("methods", &METHODS)?);
    let limit = a.u_max("support_limit", 20_000, 200_000)?;
    let mut rows = vec![];
    let mut wrong = 0;
    for f in &fam { for n in &widths {
        let q = workload(f, *n, 5)?;
        let truth = if *n <= 12 { Some(last_z(&q, "statevector", limit)?.0) } else { None };
        let mut seen: Vec<(f64, &str)> = vec![];
        for m in &met {
            let (r, peak, ms) = measured(|| last_z(&q, m, limit));
            let mut o = vec![("family".to_string(), J::from(*f)), ("qubits".into(), J::from(*n)), ("method".into(), J::from(*m))];
            match r {
                Ok((z, x)) => { let bad = truth.is_some_and(|t| (t - z).abs() > 1e-7) || seen.iter().any(|s| (s.0 - z).abs() > 1e-7); wrong += usize::from(bad); seen.push((z, m)); o.push(("status".into(), J::from(if bad { "disagrees" } else { "exact" }))); o.push(("z_last".into(), J::from(z))); o.push(("checked_against".into(), J::from(if truth.is_some() { "dense state" } else if seen.len() > 1 { seen[0].1 } else { "nothing" }))); o.extend(x.into_iter().map(|(k, v)| (k.to_string(), v))); }
                Err(e) => { o.push(("status".into(), J::from("refused"))); o.push(("reason".into(), J::from(e))); }
            }
            o.push(("ms".into(), J::from(ms))); o.push(("heap_peak_bytes".into(), J::from(peak)));
            rows.push(J::Obj(o));
        }
    } }
    Ok(obj! {"output" => "expectation of Z on the last qubit", "rows" => J::Arr(rows), "disagreements" => wrong, "note" => "a width is reachable only for the family and method in its row; nothing here is a claim about general circuits of that width"})
}

// ── independent groups of qubits ────────────────────────────────────────────
struct Groups { parts: Vec<(Vec<usize>, Vec<C>)>, at: Vec<usize> }
impl Groups {
    fn run(q: &Circuit, limit: usize) -> R<Groups> {
        let mut g = Groups { parts: (0..q.n).map(|i| (vec![i], vec![ONE, ZERO])).collect(), at: (0..q.n).collect() };
        for op in &q.ops {
            if op.name == "barrier" { continue; }
            if !op.is_unitary() || op.cond.is_some() { return Err("only unitary circuits".into()); }
            let mut ids: Vec<usize> = op.qubits.iter().map(|x| g.at[*x]).collect();
            ids.sort_unstable(); ids.dedup();
            let size: usize = ids.iter().map(|i| g.parts[*i].0.len()).sum();
            if size > limit { return Err(format!("refused: gate '{}' joins {size} qubits into one group, the limit is {limit}", op.name)); }
            let home = ids[0];
            for i in ids[1..].iter().rev() { let (qs, v) = std::mem::take(&mut g.parts[*i]); let (a, b) = &g.parts[home]; let joined: Vec<C> = v.iter().flat_map(|x| b.iter().map(move |y| *x * *y)).collect(); let mut names = a.clone(); names.extend(&qs); for x in &qs { g.at[*x] = home; } g.parts[home] = (names, joined); }
            let p = &mut g.parts[home];
            let mut h = op.clone();
            h.qubits = op.qubits.iter().map(|x| p.0.iter().position(|y| y == x).unwrap_or(0)).collect();
            sim::apply_gate(&mut p.1, &h)?;
        }
        g.parts.iter_mut().filter(|p| !p.0.is_empty()).for_each(|p| p.1.shrink_to_fit());
        Ok(g)
    }
    fn one(&self, q: usize) -> f64 { let p = &self.parts[self.at[q]]; let k = p.0.iter().position(|x| *x == q).unwrap_or(0); sim::prob_one(&p.1, k) }
    fn bytes(&self) -> usize { self.parts.iter().map(|p| p.1.len() * 16).sum() }
}
fn factorized_state(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 5000 { return Err("up to 5000 qubits".into()); }
    let shots = a.u_max("shots", 1000, 20_000)?;
    let (g, peak, ms) = measured(|| Groups::run(&q, a.u_max("group_limit", 14, 20).unwrap_or(14)));
    let g = g?;
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    let mut ones = vec![0usize; q.n];
    let mut first = vec![String::new(); shots.min(5)];
    let mut tables = vec![];
    for p in g.parts.iter().filter(|p| !p.0.is_empty()) { let mut t = 0.0; let cum: Vec<f64> = p.1.iter().map(|z| { t += z.norm2(); t }).collect(); tables.push((&p.0, cum)); }
    for s in 0..shots { let mut bits = vec!['0'; q.n]; for (qs, cum) in &tables { let r = rng.f64() * cum[cum.len() - 1]; let i = cum.partition_point(|x| *x < r).min(cum.len() - 1); for (k, x) in qs.iter().enumerate() { if i >> k & 1 == 1 { ones[*x] += 1; bits[q.n - 1 - *x] = '1'; } } } if s < 5 { first[s] = bits.into_iter().collect(); } }
    let p: Vec<f64> = (0..q.n).map(|i| g.one(i)).collect();
    let worst = p.iter().zip(&ones).map(|(p, k)| (p - *k as f64 / shots.max(1) as f64).abs()).fold(0.0, f64::max);
    Ok(obj! {"qubits" => q.n, "probability_of_one" => p, "largest_sampling_difference" => worst, "first_samples" => first, "groups" => tables.len(), "largest_group" => tables.iter().map(|t| t.0.len()).max(), "state_bytes" => g.bytes(), "heap_peak_bytes" => peak, "ms" => ms, "basis_states_with_weight_log2" => g.parts.iter().filter(|p| !p.0.is_empty()).map(|p| (p.1.iter().filter(|z| z.norm2() > 1e-24).count() as f64).log2()).sum::<f64>(), "note" => "the full list of amplitudes is never formed or returned"})
}

// ── products: intermediate size, cancellation, kernels, plans ───────────────
fn random_sparse(n: usize, per: usize, family: &str, rng: &mut Rng) -> Sparse { let mut m = Sparse::new(n, n); for i in 0..n { for k in 0..per { let j = match family { "banded" => (i + k) % n, "hub" => if k == 0 { rng.below(4.min(n)) } else { rng.below(n) }, _ => rng.below(n) }; m.e.insert((i, j), c(rng.normal(), rng.normal())); } if family == "hub" && i < 4 { for j in 0..n / 2 { m.e.insert((i, 2 * j), c(rng.normal(), 0.0)); } } } m }
fn full(m: &Sparse) -> Mat { let mut d = Mat::zeros(m.r, m.c); for ((i, j), v) in &m.e { d.set(*i, *j, *v); } d }
/// Row-by-row product with a dense accumulator, without building any plan.
fn row_product(a: &Sparse, b: &Sparse) -> Vec<((usize, usize), C)> { let mut br: Vec<Vec<(usize, C)>> = vec![vec![]; b.r]; for ((i, j), v) in &b.e { br[*i].push((*j, *v)); } let mut acc = vec![ZERO; b.c]; let mut seen = vec![false; b.c]; let mut out = vec![]; let mut it = a.e.iter().peekable(); while let Some(((i, _), _)) = it.peek().copied() { let row = *i; let mut hit = vec![]; while let Some(((r, k), v)) = it.peek().copied() { if *r != row { break; } for (j, w) in &br[*k] { if !seen[*j] { seen[*j] = true; hit.push(*j); } acc[*j] = acc[*j] + *v * *w; } it.next(); } hit.sort_unstable(); for j in hit { out.push(((row, j), acc[j])); acc[j] = ZERO; seen[j] = false; } } out }
/// Cache-blocked dense product on split real and imaginary parts.
fn dense_blocked(a: &Mat, b: &Mat) -> Mat { let (n, m, p) = (a.r, a.c, b.c); let (br, bi): (Vec<f64>, Vec<f64>) = b.d.iter().map(|z| (z.re, z.im)).unzip(); let (mut or, mut oi) = (vec![0.0; n * p], vec![0.0; n * p]); for kk in (0..m).step_by(64) { for i in 0..n { let (rr, ri) = (&mut or[i * p..(i + 1) * p], &mut oi[i * p..(i + 1) * p]); for k in kk..(kk + 64).min(m) { let z = a.d[i * m + k]; if z.re == 0.0 && z.im == 0.0 { continue; } let (x, y) = (&br[k * p..(k + 1) * p], &bi[k * p..(k + 1) * p]); for j in 0..p { rr[j] += z.re * x[j] - z.im * y[j]; ri[j] += z.re * y[j] + z.im * x[j]; } } } } Mat { r: n, c: p, d: or.into_iter().zip(oi).map(|(a, b)| c(a, b)).collect() } }
fn dense_plain(a: &Mat, b: &Mat) -> Mat { let mut o = Mat::zeros(a.r, b.c); for i in 0..a.r { for j in 0..b.c { let mut s = ZERO; for k in 0..a.c { s = s + a.d[i * a.c + k] * b.d[k * b.c + j]; } o.d[i * b.c + j] = s; } } o }
fn product_study(a: &J) -> R {
    let n = a.u_max("size", 200, 2000)?.max(4);
    let per = a.u_max("per_row", 4, 32)?.max(1);
    let fam = a.s_or("family", "random");
    if !["random", "banded", "hub"].contains(&fam) { return Err("'family' is random, banded or hub".into()); }
    let reps = a.u_max("repetitions", 15, 200)?.max(5);
    let guard = a.u_max("maximum_products", 2_000_000, 50_000_000)?;
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    let (x, y) = (random_sparse(n, per, fam, &mut rng), random_sparse(n, per, fam, &mut rng));
    // the size guard uses exact row counts, so it can refuse before anything is allocated
    let mut rows = vec![0usize; n]; for (i, _) in y.e.keys() { rows[*i] += 1; }
    let predicted: usize = x.e.keys().map(|(_, k)| rows[*k]).sum();
    if predicted > guard { return Err(format!("refused before allocation: {predicted} intermediate products, the limit is {guard}")); }
    let (plan, plan_peak, cold) = measured(|| Plan::product(&x, &y));
    let plan = plan?;
    let candidates: usize = plan.terms.iter().map(Vec::len).sum();
    let (av, bv): (Vec<C>, Vec<C>) = (x.e.values().copied().collect(), y.e.values().copied().collect());
    let (direct, direct_peak, _) = measured(|| row_product(&x, &y));
    let bound = plan.bind(&av, &bv);
    let largest = direct.iter().map(|d| d.1.abs()).fold(1e-300, f64::max);
    let diff = direct.iter().zip(&bound).map(|(d, b)| (d.1 - *b).abs()).fold(0.0, f64::max) / largest;
    let same = direct.len() == bound.len() && direct.iter().zip(&plan.out).all(|(d, p)| d.0 == *p);
    // formula interpretation: evaluate the stored terms as text, the slow way a template engine does it
    let text: Vec<String> = plan.terms.iter().take(400).map(|t| t.iter().map(|(p, q)| format!("a{p}*b{q}")).collect::<Vec<_>>().join("+")).collect();
    let interpret = || -> Vec<C> { text.iter().map(|s| s.split('+').map(|t| { let (p, q) = t.split_once('*').unwrap_or(("a0", "b0")); av[p[1..].parse::<usize>().unwrap_or(0)] * bv[q[1..].parse::<usize>().unwrap_or(0)] }).fold(ZERO, |s, v| s + v)).collect() };
    let part = interpret();
    let agree = part.iter().zip(&bound).all(|(a, b)| (*a - *b).abs() <= 1e-12 * largest);
    let (bind, one) = (repeated(reps, || { std::hint::black_box(plan.bind(&av, &bv)); }), repeated(reps, || { std::hint::black_box(row_product(&x, &y)); }));
    let words = repeated(reps.min(20), || { std::hint::black_box(interpret()); });
    let words_full = words.0 * plan.terms.len() as f64 / text.len().max(1) as f64;
    let mut table = vec![obj! {"kernel" => "plan, then bind", "timing" => stats(&bind), "heap_peak_bytes" => plan_peak, "compile_ms" => cold}, obj! {"kernel" => "row by row, no plan", "timing" => stats(&one), "heap_peak_bytes" => direct_peak, "compile_ms" => 0.0}, obj! {"kernel" => "text formulas, interpreted", "timing" => obj! {"median_ms" => words_full, "extrapolated_from_terms" => text.len(), "of" => plan.terms.len()}, "compile_ms" => cold}];
    let mut dense_error = None;
    if n <= 300 { let (da, db) = (full(&x), full(&y)); let (d, peak, _) = measured(|| dense_blocked(&da, &db)); dense_error = Some(direct.iter().map(|((i, j), v)| (d.at(*i, *j) - *v).abs()).fold(0.0, f64::max) / largest); let k = reps.min(12); let t = repeated(k, || { std::hint::black_box(dense_blocked(&da, &db)); }); table.push(obj! {"kernel" => "dense, blocked", "timing" => stats(&t), "heap_peak_bytes" => peak, "compile_ms" => 0.0}); if n <= 128 { let (p, peak, _) = measured(|| dense_plain(&da, &db)); let e = p.max_diff(&d) / largest; dense_error = dense_error.map(|x| x.max(e)); let t = repeated(k, || { std::hint::black_box(dense_plain(&da, &db)); }); table.push(obj! {"kernel" => "dense, formula loop", "timing" => stats(&t), "heap_peak_bytes" => peak, "compile_ms" => 0.0}); } }
    // values that cancel keep their slot, and the slot takes a new value at the next binding
    let mut e1 = Sparse::new(1, 2); e1.e.insert((0, 0), ONE); e1.e.insert((0, 1), ONE);
    let mut e2 = Sparse::new(2, 1); e2.e.insert((0, 0), ONE); e2.e.insert((1, 0), c(-1.0, 0.0));
    let p2 = Plan::product(&e1, &e2)?;
    let (zero, again) = (p2.bind(&[ONE, ONE], &[ONE, c(-1.0, 0.0)]), p2.bind(&[ONE, ONE], &[ONE, c(0.5, 0.0)]));
    let saves = bind.2[1] < one.2[0];
    Ok(obj! {"size" => n, "family" => fam, "input_nonzeros" => vec![x.e.len(), y.e.len()], "candidate_products" => candidates, "predicted_products" => predicted, "output_nonzeros" => plan.out.len(), "expansion" => candidates as f64 / plan.out.len().max(1) as f64, "plan_bytes" => plan.bytes(), "same_pattern" => same, "relative_difference" => diff, "dense_relative_difference" => dense_error, "interpreted_terms_agree" => agree, "kernels" => J::Arr(table),
        "break_even_bindings" => if one.0 > bind.0 { Some((cold / (one.0 - bind.0)).ceil().max(1.0)) } else { None }, "plan_is_faster_per_binding" => saves, "gate" => if !same || diff > 1e-10 { "blocked: results differ" } else if saves { "the plan is measurably faster for repeated bindings" } else { "no measurable gain on this input; use the direct product" },
        "cancellation" => obj! {"slot_kept" => p2.out.len() == 1, "value_when_cancelled" => zero[0].abs(), "value_after_rebinding" => again[0].re, "paths_accumulated" => p2.terms[0].len()}, "gpu" => "not measured: this engine has no GPU kernel"})
}

// ── observables that need only part of a circuit ────────────────────────────
fn selected_output(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let word = a.s("observable")?;
    if word.len() != q.n || !word.chars().all(|c| "IXYZ".contains(c)) { return Err(format!("'observable' is a word of {} letters from IXYZ, highest qubit first", q.n)); }
    let mut need: BTreeSet<usize> = word.chars().rev().enumerate().filter(|x| x.1 != 'I').map(|x| x.0).collect();
    if need.is_empty() { return Err("the observable acts on no qubit".into()); }
    let mut keep = vec![];
    for g in q.ops.iter().rev() { if g.name == "barrier" { continue; } if !g.is_unitary() || g.cond.is_some() { return Err("only unitary circuits".into()); } if g.qubits.iter().any(|x| need.contains(x)) { need.extend(g.qubits.iter().copied()); keep.push(g.clone()); } }
    keep.reverse();
    let wires: Vec<usize> = need.iter().copied().collect();
    if wires.len() > 22 { return Err(format!("pruning does not help enough: the output still depends on {} qubits", wires.len())); }
    let mut s = Circuit::new(wires.len());
    s.ops = keep.iter().map(|g| { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|x| wires.iter().position(|w| w == x).unwrap_or(0)).collect(); h }).collect();
    let small: String = wires.iter().rev().map(|w| word.as_bytes()[q.n - 1 - w] as char).collect();
    let run = |q: &Circuit, w: &str| -> R<f64> { Ok(sim::energy(&sim::statevector(q)?, &[Pauli::parse(w, 1.0, q.n)?])) };
    let (v, peak, ms) = measured(|| run(&s, &small));
    let v = v?;
    let full = if q.n <= 20 { let (f, p, t) = measured(|| run(&q, word)); Some((f?, p, t)) } else { None };
    let total = q.ops.iter().filter(|g| g.name != "barrier").count();
    Ok(obj! {"value" => v, "qubits" => vec![q.n, wires.len()], "gates" => vec![total, keep.len()], "ms" => ms, "heap_peak_bytes" => peak, "full_value" => full.map(|f| f.0), "full_ms" => full.map(|f| f.2), "full_heap_peak_bytes" => full.map(|f| f.1), "difference" => full.map(|f| (f.0 - v).abs()), "effective" => wires.len() < q.n, "note" => if wires.len() == q.n { "every qubit influences this observable, so pruning saves no memory" } else { "gates outside the past light cone cancel exactly" }})
}

// ── exact counts for widths up to 500 ───────────────────────────────────────
#[derive(Clone)]
struct Big(Vec<u32>);
impl Big { fn n(v: u64) -> Big { Big(vec![(v % 1_000_000_000) as u32, (v / 1_000_000_000 % 1_000_000_000) as u32, (v / 1_000_000_000_000_000_000) as u32]) } fn times(mut self, k: u32) -> Big { let mut c = 0u64; for d in self.0.iter_mut() { let v = u64::from(*d) * u64::from(k) + c; *d = (v % 1_000_000_000) as u32; c = v / 1_000_000_000; } if c > 0 { self.0.push(c as u32); } self } fn shl(mut self, k: usize) -> Big { for _ in 0..k { self = self.times(2); } self } fn plus(mut self, o: &Big) -> Big { let mut c = 0; for i in 0..self.0.len().max(o.0.len()) + 1 { if i >= self.0.len() { self.0.push(0); } let v = self.0[i] + o.0.get(i).copied().unwrap_or(0) + c; self.0[i] = v % 1_000_000_000; c = v / 1_000_000_000; } self } fn text(&self) -> String { let k = self.0.iter().rposition(|x| *x != 0).unwrap_or(0); let mut s = self.0[k].to_string(); for d in self.0[..k].iter().rev() { s += &format!("{d:09}"); } s } }
const KINDS: [(&str, usize, u64); 6] = [("one-qubit dense gate", 1, 4), ("one-qubit diagonal gate", 1, 2), ("cx", 2, 4), ("two-qubit dense gate", 2, 16), ("swap", 2, 4), ("ccx", 3, 8)];
/// Placements of a gate on n wires: ordered targets for cx, unordered for swap, two controls for ccx.
fn placements(kind: usize, n: u64) -> u64 { match kind { 0 | 1 => n, 2 | 3 => n * n.saturating_sub(1), 4 => n * n.saturating_sub(1) / 2, _ => n * n.saturating_sub(1) * n.saturating_sub(2) / 2 } }
fn width_catalog(a: &J) -> R {
    let top = a.u_max("max_width", 500, 500)?.max(1);
    let total: u64 = (1..=top as u64).map(|n| (0..6).map(|k| placements(k, n)).sum::<u64>()).sum();
    if a.has("descriptor") {
        // one pattern is expanded on demand; nothing is stored for the others
        let d = a.get("descriptor").ok_or("descriptor")?;
        let g = Circuit::from_json(&obj! {"qubits" => d.u_max("width", 1, 500)?, "ops" => vec![d.get("gate").ok_or("'gate' is required")?.clone()]}, None)?;
        let (ctl, tg, m) = resolve(&g.ops[0])?;
        let count = d.u_max("limit", 64, 100_000)?;
        let from: Vec<usize> = match d.get("column_ones") { Some(_) => d.uints("column_ones")?, None => vec![] };
        if from.iter().any(|q| *q >= g.n) { return Err("'column_ones' names a qubit outside the register".into()); }
        let mut key: Key = [0; 8]; for q in &from { kset(&mut key, *q, 1); }
        let mut out = vec![];
        let on = ctl.iter().all(|q| kbit(&key, *q) == 1);
        let col: usize = tg.iter().enumerate().map(|(i, q)| kbit(&key, *q) << i).sum();
        for row in 0..1usize << tg.len() { let v = if on { m.at(row, col) } else if row == col { ONE } else { ZERO }; if v.norm2() > 0.0 && out.len() < count { let mut k = key; for (i, q) in tg.iter().enumerate() { kset(&mut k, *q, row >> i & 1); } out.push(obj! {"row_ones" => (0..g.n).filter(|q| kbit(&k, *q) == 1).collect::<Vec<_>>(), "value" => vec![v.re, v.im]}); } }
        let nz = m.d.iter().filter(|z| z.norm2() > 0.0).count() as u64;
        let nnz = Big::n(nz).shl(g.n - tg.len() - ctl.len()).plus(&Big::n((1u64 << ctl.len()) - 1).shl(g.n - ctl.len()));
        return Ok(obj! {"column" => J::Arr(out), "nonzeros_exact" => nnz.text(), "descriptor_bytes" => g.ops[0].name.len() + 8 * g.ops[0].qubits.len() + 8 * g.ops[0].params.len(), "materialised" => false});
    }
    let show: Vec<usize> = if a.has("widths") { a.uints("widths")? } else { vec![1, 2, 10, 100, 500].into_iter().filter(|n| *n <= top).collect() };
    if show.iter().any(|n| *n == 0 || *n > top) || show.len() > 500 { return Err("'widths' lie between 1 and max_width".into()); }
    let mut rows = vec![];
    let mut csv = String::from("width,kind,placements_exact,placements_formula,nonzeros_exact,nonzeros_formula,bytes_if_stored_estimate_formula\n");
    for (i, n) in show.iter().enumerate() { for (k, (name, w, nz)) in KINDS.iter().enumerate() { if n < w { continue; } let p = placements(k, *n as u64); let nn = if *name == "cx" || *name == "swap" || *name == "ccx" { Big::n(1).shl(*n) } else { Big::n(*nz).shl(n - w) }; rows.push(obj! {"width" => *n, "kind" => *name, "placements" => p, "nonzeros" => nn.text(), "dense_entries" => Big::n(1).shl(2 * n).text(), "bytes_per_descriptor" => 24usize, "bytes_if_stored_log10_estimate" => (24.0f64 * *nz as f64).log10() + (*n as f64 - *w as f64) * 2f64.log10()}); let r = i * 6 + 2; let _ = r; let line = csv.lines().count() + 1; let f = ["=A#", "=A#", "=A#*(A#-1)", "=A#*(A#-1)", "=A#*(A#-1)/2", "=A#*(A#-1)*(A#-2)/2"][k].replace('#', &line.to_string()); let g = match k { 0 | 1 | 3 => format!("={nz}*2^(A{line}-{w})"), _ => format!("=2^A{line}") }; csv += &format!("{n},{name},{p},{f},'{},{g},=24*F{line}\n", nn.text()); } }
    Ok(obj! {"widths" => vec![1, top], "descriptors_exact" => total, "descriptor_bytes" => total * 24, "rows" => J::Arr(rows), "spreadsheet_csv" => csv, "exact" => "counts are whole-number arithmetic", "estimates" => "columns named estimate are floating point; spreadsheet formulas keep 15 digits, so above width 49 they match the exact text only to that precision", "stored" => "descriptors only; combinations are never enumerated"})
}

// ── fusing gates ────────────────────────────────────────────────────────────
fn fusion_study(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 20 || q.ops.iter().any(|g| !g.is_unitary() && g.name != "barrier" || g.cond.is_some()) { return Err("unitary circuits up to 20 qubits".into()); }
    let reps = a.u_max("repetitions", 5, 50)?.max(3);
    let truth = sim::statevector(&Circuit { phase: 0.0, ..q.clone() })?;
    let mut rows = vec![];
    let mut best = (f64::INFINITY, 0);
    for w in 1..=a.u_max("max_width", 5, 6)?.max(1) {
        let p = crate::passes::group(&q, w);
        let v = crate::passes::run_compiled(&p, &q)?;
        let e = v.iter().zip(&truth).map(|(a, b)| (*a - *b).abs()).fold(0.0, f64::max);
        if e > 1e-9 { return Err(format!("width {w} changed the state by {e:.1e}")); }
        let t = repeated(reps, || { let _ = std::hint::black_box(crate::passes::run_compiled(&p, &q)); });
        let ops: f64 = p.blocks.iter().map(|b| if b.1.len() == 1 { let g = &q.ops[b.1[0]]; let c = resolve(g).map_or(0, |r| r.0.len()); 2f64.powi((q.n - c + g.qubits.len() - c) as i32) } else { 2f64.powi((q.n + b.0.len()) as i32) }).sum();
        rows.push(obj! {"width" => w, "blocks" => p.blocks.len(), "multiplications" => ops, "bytes_moved" => p.blocks.len() as f64 * 32.0 * (1u64 << q.n) as f64, "temporary_values" => 1usize << p.blocks.iter().map(|b| b.0.len()).max().unwrap_or(0), "timing" => stats(&t), "difference" => e});
        if t.0 < best.0 { best = (t.0, w); }
    }
    let plain = repeated(reps, || { let _ = std::hint::black_box(sim::statevector(&q)); });
    Ok(obj! {"gate_by_gate" => stats(&plain), "gate_calls" => q.ops.iter().filter(|g| g.is_unitary()).count(), "fused" => J::Arr(rows), "chosen" => if best.0 < plain.0 { format!("fuse up to {} qubits", best.1) } else { "gate by gate".into() }, "basis" => "measured here, not predicted"})
}
/// Drop small amplitudes on purpose and account for every one that was dropped.
fn pruning_study(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 18 { return Err("up to 18 qubits, so that the exact state is available".into()); }
    let cut = if a.has("cutoffs") { a.floats("cutoffs")? } else { vec![0.0, 1e-3, 1e-2, 0.05] };
    if cut.is_empty() || cut.len() > 20 || cut.iter().any(|x| !(0.0..1.0).contains(x)) { return Err("'cutoffs' lists 1 to 20 values from 0 to 1".into()); }
    let budget = a.f_or("minimum_fidelity", 0.99)?;
    let truth = sim::statevector(&q)?;
    let mut rows = vec![];
    for e in cut { let mut s: HashMap<usize, C> = HashMap::from([(0, ONE)]); let (mut lost, mut peak) = (0.0, 1); for g in &q.ops { if g.name == "barrier" { continue; } let (ctl, tg, m) = resolve(g)?; let mut o: HashMap<usize, C> = HashMap::new(); for (i, v) in &s { if ctl.iter().any(|c| i >> c & 1 == 0) { let z = o.entry(*i).or_insert(ZERO); *z = *z + *v; continue; } let col: usize = tg.iter().enumerate().map(|(k, t)| (i >> t & 1) << k).sum(); let base = tg.iter().fold(*i, |b, t| b & !(1 << t)); for r in 0..m.r { let w = m.at(r, col); if w.norm2() > 0.0 { let k = tg.iter().enumerate().fold(base, |b, (k, t)| b | (r >> k & 1) << t); let z = o.entry(k).or_insert(ZERO); *z = *z + w * *v; } } } if e > 0.0 { o.retain(|_, z| if z.abs() < e { lost += z.norm2(); false } else { true }); } else { o.retain(|_, z| z.norm2() > 1e-28); } peak = peak.max(o.len()); s = o; } let norm: f64 = s.values().map(|z| z.norm2()).sum(); let ov = s.iter().fold(ZERO, |t, (i, z)| t + truth[*i].conj() * *z * C::expi(q.phase)); let f = if norm > 0.0 { ov.norm2() / norm } else { 0.0 }; rows.push(obj! {"cutoff" => e, "retained_amplitudes" => s.len(), "peak_amplitudes" => peak, "retained_norm" => norm, "dropped_weight" => lost, "fidelity" => f, "label" => if e == 0.0 { "exact" } else { "approximate" }, "within_budget" => f >= budget}); }
    Ok(obj! {"rows" => J::Arr(rows), "default" => "no pruning; a cutoff is used only when it is written in the request", "minimum_fidelity" => budget})
}

// ── amplitude codecs ────────────────────────────────────────────────────────
struct Bw { b: Vec<u8>, n: usize }
impl Bw { fn put(&mut self, v: u64, k: usize) { for i in 0..k { if self.n % 8 == 0 { self.b.push(0); } if v >> i & 1 == 1 { let l = self.b.len() - 1; self.b[l] |= 1 << (self.n % 8); } self.n += 1; } } }
struct Br<'a> { b: &'a [u8], n: usize }
impl Br<'_> { fn get(&mut self, k: usize) -> R<u64> { let mut v = 0; for i in 0..k { let x = *self.b.get(self.n / 8).ok_or("the encoded data end early")?; v |= u64::from(x >> (self.n % 8) & 1) << i; self.n += 1; } Ok(v) } }
/// Blocks of four values: a reversible integer lifting step on the ordered bit patterns, then only the bits used.
fn block_encode(v: &[f64]) -> Vec<u8> { let mut w = Bw { b: vec![], n: 0 }; for q in v.chunks(4) { let mut x = [0i64; 4]; for (i, s) in x.iter_mut().enumerate() { let b = q.get(i).copied().unwrap_or(q[q.len() - 1]).to_bits() as i64; *s = if b < 0 { b ^ i64::MAX } else { b }; } let d = [x[0], x[1].wrapping_sub(x[0]), x[2].wrapping_sub(x[1]), x[3].wrapping_sub(x[2])]; let z: Vec<u64> = d.iter().map(|d| ((d << 1) ^ (d >> 63)) as u64).collect(); let low = z.iter().fold(0u64, |a, b| a | b).trailing_zeros().min(63) as usize; w.put(low as u64, 6); for u in &z { let k = 64 - (u >> low).leading_zeros() as usize; w.put(k as u64, 7); w.put(u >> low, k); } } w.b }
fn block_decode(b: &[u8], n: usize) -> R<Vec<f64>> { let mut r = Br { b, n: 0 }; let mut out = Vec::with_capacity(n); while out.len() < n { let low = r.get(6)? as u32; let mut p = 0i64; for i in 0..4 { let k = r.get(7)? as usize; if k > 64 { return Err("the encoded data are damaged".into()); } let u = r.get(k)?.checked_shl(low).unwrap_or(0); let d = ((u >> 1) as i64) ^ -((u & 1) as i64); p = if i == 0 { d } else { p.wrapping_add(d) }; if out.len() < n { out.push(f64::from_bits(if p < 0 { p ^ i64::MAX } else { p } as u64)); } } } Ok(out) }
fn amplitude_codec(a: &J) -> R {
    let state: Vec<C> = if a.has("amplitudes") { let v = a.floats("amplitudes")?; if v.len() % 2 == 1 || v.is_empty() || v.len() > 1 << 21 { return Err("'amplitudes' lists real and imaginary parts in turn".into()); } v.chunks(2).map(|z| c(z[0], z[1])).collect() } else { let n = a.u_max("qubits", 10, 18)?.max(2); sim::statevector(&workload(a.s_or("family", "low_entanglement"), n, 3)?)? };
    if !state.len().is_power_of_two() { return Err("the number of amplitudes is a power of two".into()); }
    let norm: f64 = state.iter().map(|z| z.norm2()).sum();
    if !norm.is_finite() || norm < 1e-300 { return Err("the state has no norm".into()); }
    let flat: Vec<f64> = state.iter().map(|z| z.re).chain(state.iter().map(|z| z.im)).collect();
    let raw = flat.len() * 8;
    let t = Instant::now(); let e = block_encode(&flat); let enc = t.elapsed().as_secs_f64();
    let t = Instant::now(); let d = block_decode(&e, flat.len())?; let dec = t.elapsed().as_secs_f64();
    let same = d.iter().zip(&flat).all(|(a, b)| a.to_bits() == b.to_bits());
    if !same { return Err("the lossless codec failed its round trip".into()); }
    let mb = |s: f64| raw as f64 / 1e6 / s.max(1e-9);
    let mut out = vec![("raw_bytes".to_string(), J::from(raw)), ("lossless".into(), obj! {"bytes" => e.len(), "ratio" => raw as f64 / e.len() as f64, "bit_for_bit" => same, "encode_mb_per_s" => mb(enc), "decode_mb_per_s" => mb(dec), "worth_it" => e.len() < raw, "kind" => "block codec with a reversible integer transform in the style of ZFP's reversible mode; not the ZFP file format"})];
    match a.s_or("mode", "exact") {
        "exact" => { if a.has("minimum_fidelity") { return Err("exact mode never uses the lossy codec; set mode to 'lossy' to allow an error".into()); } }
        "lossy" => {
            let (mf, mo, ms) = (a.f_or("minimum_fidelity", 0.999)?, a.f_or("observable_tolerance", 0.01)?, a.f_or("sampling_tolerance", 0.01)?);
            let n = state.len().trailing_zeros() as usize;
            let z = |v: &[C], q: usize| { let t: f64 = v.iter().map(|z| z.norm2()).sum(); v.iter().enumerate().map(|(i, a)| if i >> q & 1 == 1 { -a.norm2() } else { a.norm2() }).sum::<f64>() / t };
            let top = flat.iter().map(|x| x.abs()).fold(0.0, f64::max);
            let mut pick = None;
            let mut tried = vec![];
            for bits in 3..=30 { let s = top / ((1u64 << (bits - 1)) - 1) as f64; let k: Vec<i64> = flat.iter().map(|x| (x / s).round() as i64).collect(); let v: Vec<C> = (0..state.len()).map(|i| c(k[i] as f64 * s, k[i + state.len()] as f64 * s)).collect(); let m: f64 = v.iter().map(|z| z.norm2()).sum(); if m == 0.0 { continue; } let f = crate::num::dot(&state, &v).norm2() / (m * norm); let o = (0..n).map(|q| (z(&state, q) - z(&v, q)).abs()).fold(0.0, f64::max); let tv = 0.5 * state.iter().zip(&v).map(|(a, b)| (a.norm2() / norm - b.norm2() / m).abs()).sum::<f64>(); let ok = f >= mf && o <= mo && tv <= ms; let mut w = Bw { b: vec![], n: 0 }; for q in &k { w.put(((q << 1) ^ (q >> 63)) as u64, bits); } let packed = crate::matrix::lz_compress(&w.b).len().min(w.b.len()) + 16; tried.push(obj! {"bits" => bits, "bytes" => packed, "fidelity" => f, "observable_error" => o, "sampling_error" => tv, "accepted" => ok}); if ok { pick = Some(bits); break; } }
            out.push(("lossy".into(), obj! {"bits_per_number" => pick, "attempts" => J::Arr(tried), "thresholds" => obj! {"fidelity" => mf, "observable" => mo, "sampling" => ms}, "label" => "approximate", "note" => if pick.is_none() { "no setting meets the thresholds; nothing was stored" } else { "all three thresholds were measured on the decoded state" }}));
        }
        _ => return Err("'mode' is exact or lossy".into()),
    }
    Ok(J::Obj(out))
}
/// Sweep results stored as one full snapshot and reversible differences.
fn sweep_snapshots(a: &J) -> R {
    let vals = a.arr("values")?;
    if vals.len() < 2 || vals.len() > 500 { return Err("2 to 500 bindings".into()); }
    let cj = a.get("circuit").ok_or("'circuit' is required")?;
    let every = a.u_max("full_every", 16, 500)?.max(1);
    let states: Vec<Vec<f64>> = vals.iter().map(|v| { let q = Circuit::from_json(cj, Some(v))?; if q.n > 14 { return Err("up to 14 qubits".to_string()); } Ok(sim::statevector(&q)?.iter().flat_map(|z| [z.re, z.im]).collect()) }).collect::<R<_>>()?;
    let t = Instant::now();
    let mut files: Vec<Vec<u8>> = vec![];
    for (i, s) in states.iter().enumerate() { let words: Vec<u8> = s.iter().enumerate().flat_map(|(k, x)| (x.to_bits() ^ if i % every == 0 { 0 } else { states[i - 1][k].to_bits() }).to_le_bytes()).collect(); files.push(crate::matrix::lz_compress(&crate::matrix::shuffle(&words, 8))); }
    let write = t.elapsed().as_secs_f64() * 1e3;
    let load = |i: usize| -> R<Vec<f64>> { let len = states[0].len() * 8; let mut b = vec![0u64; states[0].len()]; for f in &files[i - i % every..=i] { let w = crate::matrix::unshuffle(&crate::matrix::lz_decompress(f, len)?, 8); for (x, y) in b.iter_mut().zip(w.chunks(8)) { *x ^= u64::from_le_bytes(y.try_into().map_err(|_| "a snapshot is damaged")?); } } Ok(b.into_iter().map(f64::from_bits).collect()) };
    let t = Instant::now();
    let mut ok = true;
    for i in 0..states.len() { ok &= load(i)?.iter().zip(&states[i]).all(|(a, b)| a.to_bits() == b.to_bits()); }
    let read = t.elapsed().as_secs_f64() * 1e3 / states.len() as f64;
    let full: usize = states.iter().map(|s| crate::matrix::lz_compress(&crate::matrix::shuffle(&s.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<_>>(), 8)).len()).sum();
    let (raw, delta): (usize, usize) = (states.len() * states[0].len() * 8, files.iter().map(Vec::len).sum());
    if !ok { return Err("a snapshot was not reproduced".into()); }
    Ok(obj! {"snapshots" => states.len(), "all_reproduced_bit_for_bit" => ok, "raw_bytes" => raw, "separate_compressed_bytes" => full, "delta_bytes" => delta, "write_ms" => write, "mean_read_ms" => read, "smaller" => if delta < full { "differences" } else { "separate snapshots" }})
}
/// Sorted wide keys with prefix sums per block: rank, select and ranges without a scan.
struct Wide { keys: Vec<Key>, first: Vec<Key>, block: usize }
fn wide_cmp(a: &Key, b: &Key) -> std::cmp::Ordering { a.iter().rev().cmp(b.iter().rev()) }
impl Wide {
    fn new(mut k: Vec<Key>, block: usize) -> Wide { k.sort_by(wide_cmp); k.dedup(); Wide { first: k.iter().step_by(block).copied().collect(), keys: k, block } }
    /// Position of the first key not below k, and how many keys were looked at.
    fn rank(&self, k: &Key) -> (usize, usize) { let b = self.first.partition_point(|x| wide_cmp(x, k).is_lt()); if b == 0 { return (0, 1); } let s = (b - 1) * self.block; let part = &self.keys[s..(s + self.block).min(self.keys.len())]; (s + part.partition_point(|x| wide_cmp(x, k).is_lt()), usize::BITS as usize - self.first.len().leading_zeros() as usize + usize::BITS as usize - part.len().leading_zeros() as usize) }
}
fn wide_key(s: &str) -> R<Key> { if s.len() > 512 || s.is_empty() || !s.chars().all(|c| c == '0' || c == '1') { return Err("a wide position is 1 to 512 binary digits".into()); } let mut k = [0; 8]; for (i, ch) in s.chars().rev().enumerate() { kset(&mut k, i, usize::from(ch == '1')); } Ok(k) }
fn wide_rows(a: &J) -> R {
    let n = a.u_max("width", 200, 512)?.max(1);
    let keys: Vec<Key> = if a.has("positions") { a.arr("positions")?.iter().map(|p| wide_key(p.as_str().unwrap_or(""))).collect::<R<_>>()? } else { let mut r = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64); (0..a.u_max("count", 5000, 500_000)?).map(|_| { let mut k = [0; 8]; for q in 0..n { kset(&mut k, q, usize::from(r.chance(0.5))); } k }).collect() };
    let w = Wide::new(keys, a.u_max("block", 64, 4096)?.max(2));
    let show = |k: &Key| (0..n).rev().map(|q| if kbit(k, q) == 1 { '1' } else { '0' }).collect::<String>();
    let (lo, hi) = (match a.get("from") { Some(_) => wide_key(a.s("from")?)?, None => [0; 8] }, match a.get("to") { Some(_) => wide_key(a.s("to")?)?, None => [u64::MAX; 8] });
    let ((i, s1), (j, s2)) = (w.rank(&lo), w.rank(&hi));
    let sel = a.u_max("select", 0, usize::MAX >> 12)?;
    Ok(obj! {"stored" => w.keys.len(), "blocks" => w.first.len(), "in_range" => j.saturating_sub(i), "keys_examined" => s1 + s2, "selected" => w.keys.get(sel).map(show), "first" => w.keys.first().map(show), "last" => w.keys.last().map(show), "bytes" => (w.keys.len() + w.first.len()) * 64, "index_bits" => 512usize, "from_included_to_excluded" => true})
}

// ── chunked files with bounded memory ───────────────────────────────────────
/// File: magic, chunk count, table (first key, entries, offset, length, sha256), chunks. Written aside, then renamed.
fn chunk_write(path: &std::path::Path, m: &Sparse, per: usize, stop_after: Option<usize>) -> R<()> { use std::io::Write; let e: Vec<_> = m.e.iter().collect(); let chunks: Vec<(u64, usize, Vec<u8>)> = e.chunks(per).map(|c| { let raw: Vec<u8> = c.iter().flat_map(|((i, j), v)| [((*i * m.c + *j) as u64).to_le_bytes(), v.re.to_le_bytes(), v.im.to_le_bytes()].concat()).collect(); ((c[0].0 .0 * m.c + c[0].0 .1) as u64, c.len(), crate::matrix::lz_compress(&crate::matrix::shuffle(&raw, 8))) }).collect(); let tmp = path.with_extension("part"); let io = |e: std::io::Error| e.to_string(); let mut f = std::fs::File::create(&tmp).map_err(io)?; let mut head = b"SQCH".to_vec(); for v in [m.r, m.c, chunks.len()] { head.extend((v as u64).to_le_bytes()); } let mut at = head.len() + chunks.len() * 64 + 32; for (k, n, b) in &chunks { for v in [*k, *n as u64, at as u64, b.len() as u64] { head.extend(v.to_le_bytes()); } head.extend(crate::matrix::unhex(&sha256(b))?); at += b.len(); } let h = crate::matrix::unhex(&sha256(&head))?; head.extend(h); f.write_all(&head).map_err(io)?; for (i, (_, _, b)) in chunks.iter().enumerate() { if stop_after == Some(i) { return Err("the write was interrupted".into()); } f.write_all(b).map_err(io)?; } f.sync_all().map_err(io)?; drop(f); std::fs::rename(&tmp, path).map_err(io) }
struct Chunks { f: std::sync::Mutex<std::fs::File>, r: usize, c: usize, t: Vec<(u64, usize, u64, usize, String)>, cache: std::sync::Mutex<crate::matrix::Lru<std::sync::Arc<Vec<(u64, C)>>>>, read: std::sync::atomic::AtomicUsize }
impl Chunks {
    fn open(p: &std::path::Path, budget: usize) -> R<Chunks> { use std::io::Read; let io = |e: std::io::Error| e.to_string(); let mut f = std::fs::File::open(p).map_err(io)?; let mut h = vec![0; 28]; f.read_exact(&mut h).map_err(io)?; if &h[..4] != b"SQCH" { return Err("not a chunk file".into()); } let g = |b: &[u8], i: usize| u64::from_le_bytes(b[i..i + 8].try_into().unwrap_or([0; 8])); let (r, c0, n) = (g(&h, 4) as usize, g(&h, 12) as usize, g(&h, 20) as usize); if n > 1 << 20 { return Err("the chunk table is damaged".into()); } let mut t = vec![0; n * 64 + 32]; f.read_exact(&mut t).map_err(io)?; let mut all = h; all.extend(&t[..n * 64]); if sha256(&all) != crate::matrix::hex(&t[n * 64..]) { return Err("the chunk table failed its checksum".into()); } let tab = (0..n).map(|i| { let b = &t[i * 64..]; (g(b, 0), g(b, 8) as usize, g(b, 16), g(b, 24) as usize, crate::matrix::hex(&b[32..64])) }).collect(); Ok(Chunks { f: f.into(), r, c: c0, t: tab, cache: crate::matrix::Lru::new(budget).into(), read: 0.into() }) }
    fn chunk(&self, i: usize) -> R<std::sync::Arc<Vec<(u64, C)>>> { use std::io::{Read, Seek}; let key = i.to_string(); if let Some(v) = self.cache.lock().map_err(|_| "cache")?.get(&key) { return Ok(v.clone()); } let (_, n, at, len, h) = &self.t[i]; let mut b = vec![0; *len]; { let mut f = self.f.lock().map_err(|_| "file")?; f.seek(std::io::SeekFrom::Start(*at)).map_err(|e| e.to_string())?; f.read_exact(&mut b).map_err(|e| e.to_string())?; } self.read.fetch_add(*len, std::sync::atomic::Ordering::Relaxed); if sha256(&b) != *h { return Err(format!("chunk {i} failed its checksum")); } let raw = crate::matrix::unshuffle(&crate::matrix::lz_decompress(&b, n * 24)?, 8); let g = |x: &[u8]| u64::from_le_bytes(x.try_into().unwrap_or([0; 8])); let v = std::sync::Arc::new(raw.chunks(24).map(|x| (g(&x[..8]), c(f64::from_bits(g(&x[8..16])), f64::from_bits(g(&x[16..]))))).collect::<Vec<_>>()); self.cache.lock().map_err(|_| "cache")?.put(&key, v.clone(), n * 24); Ok(v) }
    fn entry(&self, i: usize, j: usize) -> R<C> { let k = (i * self.c + j) as u64; let b = self.t.partition_point(|t| t.0 <= k); if b == 0 { return Ok(ZERO); } let v = self.chunk(b - 1)?; Ok(v.binary_search_by_key(&k, |x| x.0).map_or(ZERO, |p| v[p].1)) }
    fn times(&self, x: &[C]) -> R<Vec<C>> { let mut y = vec![ZERO; self.r]; for i in 0..self.t.len() { for (k, v) in self.chunk(i)?.iter() { let (r, q) = (*k as usize / self.c, *k as usize % self.c); y[r] = y[r] + *v * x[q]; } } Ok(y) }
}
fn chunk_study(a: &J) -> R {
    let n = a.u_max("size", 2000, 20_000)?.max(8);
    let per = a.u_max("per_row", 6, 32)?.max(1);
    let m = random_sparse(n, per, "random", &mut Rng::new(4));
    let raw = m.e.len() * 24;
    let budget = a.u_max("memory_budget_bytes", raw / 4, 1 << 30)?;
    let size = a.u_max("chunk_entries", 512, 65_536)?.max(16);
    if size * 24 * 3 > budget { return Err(format!("the budget must hold three chunks of {} bytes", size * 24)); }
    let dir = crate::matrix::store_dir(); std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let path = dir.join(format!("chunk-{}-{}.sqch", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let done = (|| -> R {
        let halted = chunk_write(&path, &m, size, Some(1)).is_err() && !path.exists();
        chunk_write(&path, &m, size, None)?;
        let file = std::fs::metadata(&path).map_err(|e| e.to_string())?.len() as usize;
        let x: Vec<C> = (0..n).map(|i| c((i % 7) as f64, 1.0)).collect();
        let truth = { let mut y = vec![ZERO; n]; for ((i, j), v) in &m.e { y[*i] = y[*i] + *v * x[*j]; } y };
        let half = budget / 2;
        let (s, open_peak, _) = measured(|| Chunks::open(&path, half));
        let s = s?;
        let (y, peak, stream_ms) = measured(|| s.times(&x));
        let y = y?;
        let err = y.iter().zip(&truth).map(|(a, b)| (*a - *b).abs()).fold(0.0, f64::max);
        let all_read = s.read.load(std::sync::atomic::Ordering::Relaxed);
        // one entry reads one chunk; the second read of it comes from memory
        let one = Chunks::open(&path, half)?;
        let ((i, j), v) = m.e.iter().nth(m.e.len() / 2).map(|(k, v)| (*k, *v)).ok_or("empty")?;
        let (g, _, cold) = measured(|| one.entry(i, j)); let g = g?;
        let touched = one.read.load(std::sync::atomic::Ordering::Relaxed);
        let (h, _, warm) = measured(|| one.entry(i, j)); let h = h?;
        // threads share one bounded cache
        let many = Chunks::open(&path, half)?;
        let bad = std::thread::scope(|t| (0..4).map(|k| { let (s, m) = (&many, &m); t.spawn(move || { let mut r = Rng::new(k); let e: Vec<_> = m.e.iter().step_by(97).collect(); (0..400).filter(|_| { let (p, v) = e[r.below(e.len())]; s.entry(p.0, p.1).map_or(true, |x| (x - *v).abs() > 0.0) }).count() }) }).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap_or(999)).sum::<usize>());
        let used = many.cache.lock().map_err(|_| "cache")?.used;
        // a flipped byte is found when its chunk is read, and only then
        let mut b = std::fs::read(&path).map_err(|e| e.to_string())?; let l = b.len() - 3; b[l] ^= 1; std::fs::write(&path, &b).map_err(|e| e.to_string())?;
        let hurt = Chunks::open(&path, half)?;
        let found = hurt.chunk(hurt.t.len() - 1).is_err() && hurt.chunk(0).is_ok();
        Ok(obj! {"entries" => m.e.len(), "raw_bytes" => raw, "file_bytes" => file, "chunks" => s.t.len(), "budget_bytes" => budget, "stream_heap_peak_bytes" => peak.max(open_peak), "within_budget" => peak <= budget + 2 * n * 16, "stream_ms" => stream_ms, "stream_error" => err, "read_amplification_stream" => all_read as f64 / file as f64, "entry_correct" => g == v && h == v, "entry_bytes_read" => touched, "read_amplification_entry" => touched as f64 / 24.0, "entry_cold_ms" => cold, "entry_warm_ms" => warm,
            "threads" => 4usize, "thread_errors" => bad, "cache_bytes_after_threads" => used, "cache_bounded" => used <= half, "interrupted_write_left_nothing" => halted, "damaged_chunk_detected" => found, "note" => "chunks are read with ordinary file calls, not memory mapping; the output vector is counted apart from the budget"})
    })();
    let _ = std::fs::remove_file(&path); let _ = std::fs::remove_file(path.with_extension("part"));
    done
}

// ── circuits as transition kernels ──────────────────────────────────────────
fn kernel_name(g: &Gate) -> R<String> { let (ctl, tg, m) = resolve(g)?; Ok(format!("{}:{}:{}", ctl.len(), tg.len(), m.d.iter().map(|z| format!("{:.12},{:.12}", z.re + 0.0, z.im + 0.0)).collect::<Vec<_>>().join(";"))) }
/// Every distinct gate becomes one kernel; the circuit is a list of (kernel, qubits), and equal runs are shared nodes.
fn circuit_plan(a: &J) -> R {
    let read = |a: &J| -> R<(Circuit, String)> { if a.has("program") { return Ok((crate::script::circuit(a.s("program")?)?.0, "sansqrit program".into())); } if a.has("qasm") { return Ok((crate::interop::parse_qasm(a.s("qasm")?, &HashMap::new())?.circuit, "OpenQASM".into())); } Ok((crate::ops_sim::circuit_of(a)?, "circuit description".into())) };
    let plan = |q: &Circuit| -> R<(Vec<String>, Vec<(usize, Vec<usize>)>, String)> { let mut k: Vec<String> = vec![]; let mut s = vec![]; for g in &q.ops { if g.name == "barrier" { continue; } if !g.is_unitary() || g.cond.is_some() { return Err(format!("'{}' has no transition kernel; use the dynamic simulator", g.name)); } let n = kernel_name(g)?; let i = k.iter().position(|x| *x == n).unwrap_or_else(|| { k.push(n); k.len() - 1 }); let (ctl, tg, _) = resolve(g)?; s.push((i, ctl.into_iter().chain(tg).collect())); } let h = sha256(format!("{}|{}|{s:?}", q.n, k.join("|")).as_bytes()); Ok((k, s, h)) };
    let (q, from) = read(a)?;
    let (k, s, h) = plan(&q)?;
    let limit = a.u_max("support_limit", 100_000, 1_000_000)?;
    let r = sparse_run(&q, limit);
    // expression graph: hash-consing on (previous node, step)
    let mut nodes: HashMap<String, usize> = HashMap::new();
    let block = a.u_max("share_block", 4, 64)?.max(1);
    for w in s.chunks(block) { let n = nodes.len(); let base = w.iter().flat_map(|x| x.1.iter()).min().copied().unwrap_or(0); nodes.entry(format!("{:?}", w.iter().map(|x| (x.0, x.1.iter().map(|q| q - base).collect::<Vec<_>>())).collect::<Vec<_>>())).or_insert(n); }
    let mut o = vec![("source".to_string(), J::from(from)), ("fingerprint".into(), J::from(h.clone())), ("qubits".into(), J::from(q.n)), ("steps".into(), J::from(s.len())), ("kernels".into(), J::from(k.len())), ("expression_nodes_shared".into(), J::from(vec![s.chunks(block).count(), nodes.len()]))];
    match r { Ok((st, peak)) => { o.push(("support".into(), J::from(st.len()))); o.push(("peak_support".into(), J::from(peak))); o.push(("norm".into(), J::from(st.values().map(|z| z.norm2()).sum::<f64>()))); if q.n <= 14 { let v = sim::statevector(&Circuit { phase: 0.0, ..q.clone() })?; let e = (0..v.len()).map(|i| { let mut key = [0; 8]; key[0] = i as u64; (v[i] - st.get(&key).copied().unwrap_or(ZERO)).abs() }).fold(0.0, f64::max); o.push(("difference_from_dense".into(), J::from(e))); } } Err(e) => o.push(("refused".into(), J::from(e))) }
    if let Some(b) = a.get("compare_with") { let (p, f2) = read(b)?; let (_, _, h2) = plan(&p)?; let same = if p.n == q.n && q.n <= 9 { Some(crate::compile::equivalent(&q, &p)?.0) } else { None }; o.push(("comparison".into(), obj! {"source" => f2, "same_plan" => h == h2, "same_operator" => same, "explanation" => if h == h2 { "both forms give the same kernels in the same order" } else if same == Some(true) { "different gate lists with the same effect; the original way of writing it cannot be recovered from the operator" } else { "the circuits differ" }, "provenance" => b.get("provenance").cloned().unwrap_or(J::from("not kept: only the operator is known, so the original source cannot be named"))})); }
    Ok(J::Obj(o))
}

const CHAIN: &str = r#"{"circuit":{"qubits":4,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"ry","qubits":[2],"params":[0.4]},{"gate":"cz","qubits":[2,3]},{"gate":"rx","qubits":[1],"params":[0.2]}]}}"#;
pub const OPS: &[Op] = &[
    Op { name: "workload_matrix", group: "Matrix engine", summary: "Reach of six representations on six circuit families up to 500 qubits, with refusals", run: workload_matrix, ids: "ME-067 MR-004 MR-025 MS-022 MS-033 V2-080 CG-037", partial: "MS-035", example: r#"{"widths":[8,60],"families":["ghz","product"],"methods":["sparse","mps","product"]}"# },
    Op { name: "factorized_state", group: "Matrix engine", summary: "Independent groups of qubits held as separate factors", run: factorized_state, ids: "ME-041 MR-023", partial: "", example: r#"{"shots":200,"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[1]},{"gate":"cx","qubits":[1,2]}]}}"# },
    Op { name: "product_study", group: "Matrix engine", summary: "Sparse and dense product kernels with intermediate size, cancellation and break-even", run: product_study, ids: "ME-032 MR-001 MR-003 MR-007 MR-008", partial: "MR-017 MR-027", example: r#"{"size":60,"repetitions":5}"# },
    Op { name: "selected_output", group: "Matrix engine", summary: "Compute one observable from its past light cone only", run: selected_output, ids: "MR-012", partial: "", example: r#"{"observable":"IIIZ","circuit":{"qubits":4,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[2,3]}]}}"# },
    Op { name: "width_catalog", group: "Matrix engine", summary: "Exact descriptor and nonzero counts for widths 1 to 500, expanded on demand", run: width_catalog, ids: "ME-063 MR-015", partial: "", example: r#"{"max_width":500,"widths":[3]}"# },
    Op { name: "fusion_study", group: "Matrix engine", summary: "Fused against gate-by-gate execution, measured", run: fusion_study, ids: "MR-018", partial: "", example: r#"{"repetitions":3,"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]}}"# },
    Op { name: "pruning_study", group: "Matrix engine", summary: "Amplitude cutoffs with fidelity and retained norm against the exact state", run: pruning_study, ids: "ME-045 V2-068", partial: "", example: r#"{"cutoffs":[0,0.1],"circuit":{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":[0.3]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "amplitude_codec", group: "Matrix storage", summary: "Reversible block codec and an error-bounded lossy mode with three thresholds", run: amplitude_codec, ids: "MS-016 MS-017", partial: "", example: r#"{"family":"ghz","qubits":6,"mode":"lossy"}"# },
    Op { name: "sweep_snapshots", group: "Matrix storage", summary: "Parameter-sweep states as reversible differences", run: sweep_snapshots, ids: "MS-018", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"rx","qubits":[0],"params":["t"]},{"gate":"cx","qubits":[0,1]}]},"values":[{"t":0.1},{"t":0.11},{"t":0.12}]}"# },
    Op { name: "wide_rows", group: "Matrix storage", summary: "Rank, select and ranges over positions of up to 512 bits", run: wide_rows, ids: "MS-009 MS-012", partial: "", example: r#"{"width":300,"count":500,"select":3}"# },
    Op { name: "chunk_study", group: "Matrix storage", summary: "Checksummed chunk files read under a memory budget, by several threads, after interruption and damage", run: chunk_study, ids: "MS-025 MS-028 ME-057 LUT-13 LUT-19 MR-016", partial: "MS-027", example: r#"{"size":300,"chunk_entries":64}"# },
    Op { name: "circuit_plan", group: "Matrix engine", summary: "Lower programs, QASM and circuits to one list of transition kernels", run: circuit_plan, ids: "ME-046 ME-053 CMP-084 V2-069", partial: "", example: CHAIN },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn call(o: &str, a: &J) -> J { crate::call(o, a).unwrap_or_else(|e| panic!("{o}: {e}")) }
    fn text(o: &str, a: &str) -> J { call(o, &J::parse(a).unwrap()) }
    fn err(o: &str, a: &str) -> String { crate::call(o, &J::parse(a).unwrap()).err().unwrap_or_else(|| panic!("{o} accepted {a}")) }
    #[test]
    fn workload_matrix__reach_is_reported_per_family() {
        let r = text("workload_matrix", r#"{"widths":[8,40]}"#);
        // the widest random circuit is left out for the chain method, which only refuses it after minutes in an unoptimised build
        let w = text("workload_matrix", r#"{"widths":[500],"families":["basis","product","ghz","low_entanglement","clifford"]}"#);
        let x = text("workload_matrix", r#"{"widths":[500],"families":["random"],"methods":["statevector","sparse","product","stabilizer","decision_diagram"]}"#);
        for r in [&r, &w, &x] { assert_eq!(r.f("disagreements").unwrap(), 0.0, "{r}"); }
        let rows: Vec<J> = [&r, &w, &x].iter().flat_map(|r| r.arr("rows").unwrap().to_vec()).collect();
        assert_eq!(rows.len(), 72 + 30 + 5);
        if std::env::var("SQV_SLOW").is_ok() { let mut t: Vec<(f64, String)> = rows.iter().map(|x| (x.f("ms").unwrap(), format!("{} {} {}", x.s("family").unwrap(), x.f("qubits").unwrap(), x.s("method").unwrap()))).collect(); t.sort_by(|a, b| b.0.total_cmp(&a.0)); panic!("{:?}", &t[..8]); }
        let st = |f: &str, n: f64, m: &str| { let x = rows.iter().find(|x| x.s("family").unwrap() == f && x.f("qubits").unwrap() == n && x.s("method").unwrap() == m).unwrap(); (x.s("status").unwrap() == "exact", x.clone()) };
        for (f, m) in [("basis", "sparse"), ("ghz", "sparse"), ("ghz", "mps"), ("ghz", "stabilizer"), ("product", "product"), ("low_entanglement", "mps"), ("clifford", "stabilizer")] { assert!(st(f, 500.0, m).0, "{f} {m}: {}", st(f, 500.0, m).1); }
        for m in METHODS { assert!(m == "mps" || !st("random", 500.0, m).0, "random circuits must be refused by {m}"); assert!(!st("random", 40.0, m).0); }
        assert!(st("random", 8.0, "statevector").0 && st("low_entanglement", 500.0, "mps").1.f("max_bond").unwrap() <= 4.0 && st("ghz", 500.0, "sparse").1.f("support").unwrap() == 2.0);
        assert!(st("ghz", 40.0, "decision_diagram").1.f("peak_nodes").unwrap() < 200.0 && st("product", 500.0, "sparse").1.s("reason").unwrap().contains("not sparse"));
    }
    #[test]
    fn factorized_state__five_hundred_hadamards() {
        let mut q = Circuit::new(500); for i in 0..500 { q.g("h", &[i]); }
        let r = call("factorized_state", &obj! {"circuit" => q.to_json(), "shots" => 4000usize});
        assert!(r.f("state_bytes").unwrap() == 16_000.0 && r.f("basis_states_with_weight_log2").unwrap() == 500.0 && r.f("largest_sampling_difference").unwrap() < 0.04 && r.floats("probability_of_one").unwrap().iter().all(|p| (p - 0.5).abs() < 1e-12) && r.f("heap_peak_bytes").unwrap() < 1e6);
        let mut rng = Rng::new(3); let mut q = Circuit::new(8); for _ in 0..30 { let g = 2 * rng.below(4); q.r("ry", &[g], &[rng.range(-2.0, 2.0)]).g("cx", &[g + rng.below(2), g + 1 - 0]).ops.pop(); q.g("cx", &[g, g + 1]); q.r("rx", &[g + 1], &[rng.range(-2.0, 2.0)]); }
        let v = sim::statevector(&q).unwrap(); let p = call("factorized_state", &obj! {"circuit" => q.to_json()}).floats("probability_of_one").unwrap();
        for i in 0..8 { assert!((p[i] - sim::prob_one(&v, i)).abs() < 1e-10); }
        let mut g = Circuit::new(30); for i in 0..29 { g.g("cx", &[i, i + 1]); }
        assert!(crate::call("factorized_state", &obj! {"circuit" => g.to_json()}).unwrap_err().contains("refused"));
    }
    #[test]
    fn product_study__measured_kernels_agree() {
        for f in ["random", "banded", "hub"] { let r = text("product_study", &format!(r#"{{"family":"{f}","size":100,"repetitions":8}}"#)); assert!(r.b_or("same_pattern", false) && r.f("relative_difference").unwrap() < 1e-12 && r.f("dense_relative_difference").unwrap() < 1e-12 && r.b_or("interpreted_terms_agree", false), "{r}"); assert_eq!(r.f("candidate_products").unwrap(), r.f("predicted_products").unwrap()); assert!(r.arr("kernels").unwrap().len() == 5 && r.f("candidate_products").unwrap() >= r.f("output_nonzeros").unwrap()); let faster = r.b_or("plan_is_faster_per_binding", false); assert_eq!(r.s("gate").unwrap().contains("measurably faster"), faster); assert!(!faster || r.f("break_even_bindings").unwrap() >= 1.0); }
        let c = ex("product_study").get("cancellation").unwrap().clone();
        assert!(c.b_or("slot_kept", false) && c.f("value_when_cancelled").unwrap() == 0.0 && c.f("value_after_rebinding").unwrap() == 1.5 && c.f("paths_accumulated").unwrap() == 2.0);
        assert!(err("product_study", r#"{"size":500,"per_row":20,"maximum_products":1000}"#).contains("before allocation"));
    }
    #[test]
    fn product_study__heap_peak_is_real() { let (v, peak, _) = measured(|| vec![0u8; 3_000_000].len()); assert!(v == 3_000_000 && (3_000_000..3_100_000).contains(&peak)); let (_, small, _) = measured(|| 1 + 1); assert!(small < 1000); }
    #[test]
    fn selected_output__light_cone() {
        let mut q = Circuit::new(16); for i in 0..16 { q.r("ry", &[i], &[0.2 * i as f64]); } for i in (0..15).step_by(2) { q.g("cx", &[i, i + 1]); } for i in (1..15).step_by(2) { q.g("cz", &[i, i + 1]); } for i in 0..16 { q.r("rx", &[i], &[0.3]); }
        let r = call("selected_output", &obj! {"circuit" => q.to_json(), "observable" => format!("{}Z{}", "I".repeat(7), "I".repeat(8))});
        assert!(r.f("difference").unwrap() < 1e-12 && r.b_or("effective", false) && r.uints("qubits").unwrap()[1] == 4 && r.f("heap_peak_bytes").unwrap() < r.f("full_heap_peak_bytes").unwrap() / 100.0);
        let all = call("selected_output", &obj! {"circuit" => workload("ghz", 6, 1).unwrap().to_json(), "observable" => "ZIIIII"});
        assert!(!all.b_or("effective", true) && all.s("note").unwrap().contains("saves no memory"));
    }
    #[test]
    fn width_catalog__whole_numbers_and_formulas() {
        let r = text("width_catalog", r#"{"widths":[1,2,3,4,10,49,500]}"#);
        // brute force for the small widths
        for n in 1..=5u64 { let mut c = [0u64; 6]; for a in 0..n { c[0] += 1; c[1] += 1; for b in 0..n { if a != b { c[2] += 1; c[3] += 1; if a < b { c[4] += 1; for t in 0..n { if t != a && t != b { c[5] += 1; } } } } } } for k in 0..6 { assert_eq!(c[k], placements(k, n)); } }
        let row = |n: f64, k: &str| r.arr("rows").unwrap().iter().find(|x| x.f("width").unwrap() == n && x.s("kind").unwrap() == k).unwrap().s("nonzeros").unwrap().to_string();
        for (k, g) in [("cx", Gate::new("cx", &[0, 2])), ("swap", Gate::new("swap", &[0, 1])), ("ccx", Gate::new("ccx", &[0, 1, 2])), ("one-qubit dense gate", Gate::new("h", &[1])), ("one-qubit diagonal gate", Gate::new("t", &[1]))] { let mut q = Circuit::new(3); q.ops.push(g); assert_eq!(crate::compile::unitary(&q).unwrap().d.iter().filter(|z| z.norm2() > 1e-20).count().to_string(), row(3.0, k), "{k}"); }
        assert!(row(500.0, "cx").len() == 151 && row(500.0, "cx").starts_with("32733906078961418700") && row(500.0, "cx").ends_with("376"));
        assert_eq!(r.f("descriptors_exact").unwrap() as u64, (1..=500u64).map(|n| (0..6).map(|k| placements(k, n)).sum::<u64>()).sum::<u64>());
        // recompute the spreadsheet formulas and compare with the exact columns
        for (i, l) in r.s("spreadsheet_csv").unwrap().lines().enumerate().skip(1) { let f: Vec<&str> = l.split(',').collect(); let w: f64 = f[0].parse().unwrap(); let a = |s: &str| s.replace(&format!("A{}", i + 1), "w"); let p = match a(f[3]).as_str() { "=w" => w, "=w*(w-1)" => w * (w - 1.0), "=w*(w-1)/2" => w * (w - 1.0) / 2.0, "=w*(w-1)*(w-2)/2" => w * (w - 1.0) * (w - 2.0) / 2.0, o => panic!("{o}") }; assert_eq!(p, f[2].parse::<f64>().unwrap()); let g = a(f[5]); let v = if g == "=2^w" { 2f64.powf(w) } else { let (m, k) = g[1..].split_once("*2^(w-").unwrap(); m.parse::<f64>().unwrap() * 2f64.powf(w - k.trim_end_matches(')').parse::<f64>().unwrap()) }; let e: f64 = f[4].trim_start_matches('\'').parse().unwrap(); assert!((v / e - 1.0).abs() < 1e-12); }
        let d = text("width_catalog", r#"{"descriptor":{"width":500,"gate":{"gate":"h","qubits":[499]},"column_ones":[499,3]}}"#);
        assert!(d.arr("column").unwrap().len() == 2 && d.arr("column").unwrap()[1].uints("row_ones").unwrap() == [3, 499] && !d.b_or("materialised", true) && d.s("nonzeros_exact").unwrap().len() == 151);
    }
    #[test]
    fn fusion_study__same_state_and_measured_choice() { let q = workload("random", 8, 2).unwrap(); let r = call("fusion_study", &obj! {"circuit" => q.to_json(), "repetitions" => 3usize}); let f = r.arr("fused").unwrap(); assert!(f.len() == 5 && f.iter().all(|x| x.f("difference").unwrap() < 1e-9) && f[3].f("blocks").unwrap() < f[0].f("blocks").unwrap() && f[3].f("temporary_values").unwrap() > f[0].f("temporary_values").unwrap() && f[2].f("multiplications").unwrap() > 0.0); }
    #[test]
    fn pruning_study__error_is_accounted() { let q = workload("low_entanglement", 8, 1).unwrap(); let r = call("pruning_study", &obj! {"circuit" => q.to_json()}); let x = r.arr("rows").unwrap(); assert!(x[0].s("label").unwrap() == "exact" && (x[0].f("fidelity").unwrap() - 1.0).abs() < 1e-10 && x[0].f("dropped_weight").unwrap() == 0.0); for w in x.windows(2) { assert!(w[1].f("fidelity").unwrap() <= w[0].f("fidelity").unwrap() + 1e-9 && w[1].f("retained_amplitudes").unwrap() <= w[0].f("retained_amplitudes").unwrap()); } assert!(x[3].f("retained_norm").unwrap() < 1.0 && r.s("default").unwrap().starts_with("no pruning")); }
    #[test]
    fn amplitude_codec__reversible_and_bounded() {
        for f in ["basis", "product", "ghz", "low_entanglement", "random"] { let r = text("amplitude_codec", &format!(r#"{{"family":"{f}","qubits":9}}"#)); let l = r.get("lossless").unwrap(); assert!(l.b_or("bit_for_bit", false) && l.f("encode_mb_per_s").unwrap() > 0.0 && l.b_or("worth_it", false) == (l.f("ratio").unwrap() > 1.0) && !r.has("lossy")); }
        let mut rng = Rng::new(9); let odd: Vec<f64> = (0..1003).map(|i| match i % 7 { 0 => -0.0, 1 => f64::MIN_POSITIVE / 8.0, 2 => f64::MAX, 3 => -f64::MAX, 4 => f64::from_bits(rng.u64()), _ => rng.normal() }).collect();
        assert!(block_decode(&block_encode(&odd), odd.len()).unwrap().iter().zip(&odd).all(|(a, b)| a.to_bits() == b.to_bits()));
        let e = block_encode(&odd); assert!(block_decode(&e[..e.len() / 2], odd.len()).is_err());
        let r = text("amplitude_codec", r#"{"family":"random","qubits":8,"mode":"lossy","minimum_fidelity":0.9999,"observable_tolerance":0.001,"sampling_tolerance":0.002}"#); let t = r.get("lossy").unwrap().arr("attempts").unwrap().last().unwrap().clone();
        assert!(t.f("fidelity").unwrap() >= 0.9999 && t.f("observable_error").unwrap() <= 0.001 && t.f("sampling_error").unwrap() <= 0.002 && t.f("bytes").unwrap() < r.f("raw_bytes").unwrap());
        assert!(err("amplitude_codec", r#"{"mode":"exact","minimum_fidelity":0.9}"#).contains("never uses the lossy"));
    }
    #[test]
    fn sweep_snapshots__every_state_returns() { let v: Vec<String> = (0..40).map(|i| format!(r#"{{"t":{}}}"#, 0.01 * i as f64)).collect(); let r = text("sweep_snapshots", &format!(r#"{{"circuit":{{"qubits":6,"ops":[{{"gate":"h","qubits":[0]}},{{"gate":"cx","qubits":[0,1]}},{{"gate":"ry","qubits":[2],"params":[0.7]}},{{"gate":"rz","qubits":[5],"params":["t"]}},{{"gate":"cx","qubits":[2,3]}}]}},"values":[{}]}}"#, v.join(","))); assert!(r.b_or("all_reproduced_bit_for_bit", false) && r.f("delta_bytes").unwrap() < r.f("raw_bytes").unwrap()); }
    #[test]
    fn wide_rows__rank_select_and_ranges() {
        let mut rng = Rng::new(2); let keys: Vec<Key> = (0..3000).map(|_| { let mut k = [0; 8]; for w in k.iter_mut() { *w = rng.u64(); } k }).collect(); let w = Wide::new(keys.clone(), 50);
        for _ in 0..200 { let k = if rng.chance(0.5) { keys[rng.below(3000)] } else { let mut k = [0; 8]; for w in k.iter_mut() { *w = rng.u64(); } k }; let (r, seen) = w.rank(&k); assert!(r == w.keys.iter().filter(|x| wide_cmp(x, &k).is_lt()).count() && seen < 30); }
        let (a, b) = (format!("1{}", "0".repeat(499)), format!("{}1", "0".repeat(499)));
        let r = text("wide_rows", &format!(r#"{{"width":500,"positions":["{a}","{b}","{}"],"select":2}}"#, "0".repeat(500)));
        assert!(r.s("last").unwrap() == a && r.s("selected").unwrap() == a && r.f("stored").unwrap() == 3.0 && r.s("first").unwrap() == "0".repeat(500));
        let r = text("wide_rows", &format!(r#"{{"width":500,"positions":["{a}","{b}"],"from":"{b}","to":"{a}"}}"#)); assert_eq!(r.f("in_range").unwrap(), 1.0);
    }
    #[test]
    fn chunk_study__bounded_verified_and_recoverable() { let r = text("chunk_study", r#"{"size":3000,"chunk_entries":256}"#); assert!(r.b_or("within_budget", false) && r.f("stream_error").unwrap() < 1e-10 && r.b_or("entry_correct", false) && r.f("thread_errors").unwrap() == 0.0 && r.b_or("cache_bounded", false) && r.b_or("interrupted_write_left_nothing", false) && r.b_or("damaged_chunk_detected", false), "{r}"); assert!(r.f("entry_bytes_read").unwrap() < r.f("file_bytes").unwrap() / 20.0 && r.f("entry_warm_ms").unwrap() < r.f("entry_cold_ms").unwrap() && r.f("stream_heap_peak_bytes").unwrap() < r.f("raw_bytes").unwrap()); assert!(err("chunk_study", r#"{"memory_budget_bytes":100}"#).contains("three chunks")); }
    #[test]
    fn circuit_plan__same_kernels_from_every_front_end() {
        let sq = "OPENQASM 2.0; include \"qelib1.inc\"; qreg q[3]; h q[0]; cx q[0],q[1]; cx q[1],q[2]; rz(0.25) q[2];";
        let mut q = Circuit::new(3); q.g("h", &[0]).g("cx", &[0, 1]).g("cx", &[1, 2]).r("rz", &[2], &[0.25]);
        let r = call("circuit_plan", &obj! {"circuit" => q.to_json(), "compare_with" => obj! {"qasm" => sq}});
        assert!(r.get("comparison").unwrap().b_or("same_plan", false) && r.f("difference_from_dense").unwrap() < 1e-12 && r.f("kernels").unwrap() == 3.0);
        let p = "simulate(3) {\n let q = quantum_register(3)\n H(q[0])\n CNOT(q[0], q[1])\n CNOT(q[1], q[2])\n Rz(q[2], 0.25)\n}\n";
        assert!(call("circuit_plan", &obj! {"circuit" => q.to_json(), "compare_with" => obj! {"program" => p}}).get("comparison").unwrap().b_or("same_plan", false));
        let mut z = Circuit::new(2); z.g("h", &[1]).g("cx", &[0, 1]).g("h", &[1]); let mut w = Circuit::new(2); w.g("cz", &[0, 1]);
        let c = call("circuit_plan", &obj! {"circuit" => z.to_json(), "compare_with" => obj! {"circuit" => w.to_json()}}); let c = c.get("comparison").unwrap();
        assert!(!c.b_or("same_plan", true) && c.b_or("same_operator", false) && c.s("provenance").unwrap().contains("not kept"));
        let g = call("circuit_plan", &obj! {"circuit" => workload("ghz", 500, 1).unwrap().to_json()});
        assert!(g.f("support").unwrap() == 2.0 && g.f("kernels").unwrap() == 2.0 && g.uints("expression_nodes_shared").unwrap()[1] < 5);
        let mut h = Circuit::new(500); for i in 0..500 { h.g("h", &[i]); } assert!(call("circuit_plan", &obj! {"circuit" => h.to_json(), "support_limit" => 1000usize}).s("refused").unwrap().contains("no truncation"));
    }
}
