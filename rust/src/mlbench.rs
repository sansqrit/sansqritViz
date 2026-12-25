//! Learning benchmarks: quantum kernels and circuits against tuned classical models on held-out rows.
//! Both sides get the same number of tuning attempts, settings are chosen on validation rows only, and
//! results are repeated over seeds. The data are synthetic and the circuits are simulated, so no result
//! here can show a quantum advantage; losing results are reported like winning ones.
use crate::algo::{adjoint_gradient, feature_map};
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::{dot, sha256, Rng, C};
use crate::sim::{self, Pauli};
use crate::{obj, Op};
use std::f64::consts::PI;
use std::time::Instant;

type Rows = Vec<Vec<f64>>;
// ── small numeric helpers ───────────────────────────────────────────────────
/// Solve (A + ridge·1)x = b for a symmetric positive matrix.
fn ridge_solve(mut a: Rows, b: &[f64], ridge: f64) -> Vec<f64> {
    let n = b.len();
    for (i, r) in a.iter_mut().enumerate() { r[i] += ridge; }
    for j in 0..n { for k in 0..j { let f = a[j][k]; if f != 0.0 { for i in j..n { a[i][j] -= a[i][k] * f; } } } let d = a[j][j].max(1e-12).sqrt(); for r in a.iter_mut().skip(j) { r[j] /= d; } }
    let mut y = b.to_vec();
    for i in 0..n { let s: f64 = (0..i).map(|k| a[i][k] * y[k]).sum(); y[i] = (y[i] - s) / a[i][i]; }
    for i in (0..n).rev() { let s: f64 = (i + 1..n).map(|k| a[k][i] * y[k]).sum(); y[i] = (y[i] - s) / a[i][i]; }
    y
}
fn least_squares(x: &Rows, y: &[f64], ridge: f64) -> Vec<f64> { let d = x[0].len(); let mut g = vec![vec![0.0; d]; d]; let mut b = vec![0.0; d]; for (r, t) in x.iter().zip(y) { for i in 0..d { if r[i] == 0.0 { continue; } b[i] += r[i] * t; for j in 0..d { g[i][j] += r[i] * r[j]; } } } ridge_solve(g, &b, ridge) }
fn sigmoid(z: f64) -> f64 { 1.0 / (1.0 + (-z).exp()) }
fn mean(v: &[f64]) -> f64 { v.iter().sum::<f64>() / v.len().max(1) as f64 }
/// Student interval for the mean of a few seeds.
fn interval95(v: &[f64]) -> (f64, f64) { let n = v.len(); let m = mean(v); if n < 2 { return (f64::NEG_INFINITY, f64::INFINITY); } let s = (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (n - 1) as f64).sqrt(); let t = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262].get(n - 2).copied().unwrap_or(2.1); let h = t * s / (n as f64).sqrt(); (m - h, m + h) }

// ── scores ──────────────────────────────────────────────────────────────────
pub fn auc(p: &[f64], y: &[f64]) -> f64 { let (mut w, mut n) = (0.0, 0.0); for (a, ya) in p.iter().zip(y) { if *ya > 0.5 { for (b, yb) in p.iter().zip(y) { if *yb < 0.5 { n += 1.0; w += if a > b { 1.0 } else if a == b { 0.5 } else { 0.0 }; } } } } if n == 0.0 { 0.5 } else { w / n } }
fn ranked(p: &[f64]) -> Vec<usize> { let mut o: Vec<usize> = (0..p.len()).collect(); o.sort_by(|a, b| p[*b].total_cmp(&p[*a]).then(a.cmp(b))); o }
pub fn average_precision(p: &[f64], y: &[f64]) -> f64 { let (mut hit, mut s) = (0.0, 0.0); for (k, i) in ranked(p).iter().enumerate() { if y[*i] > 0.5 { hit += 1.0; s += hit / (k + 1) as f64; } } if hit == 0.0 { 0.0 } else { s / hit } }
fn recall_at_fpr(p: &[f64], y: &[f64], fpr: f64) -> f64 { let neg = y.iter().filter(|v| **v < 0.5).count() as f64; let pos = y.len() as f64 - neg; let (mut fp, mut tp) = (0.0, 0.0); for i in ranked(p) { if y[i] > 0.5 { tp += 1.0; } else { fp += 1.0; if fp > fpr * neg { break; } } } tp / pos.max(1.0) }
fn calibration(p: &[f64], y: &[f64]) -> f64 { let o = ranked(p); let k = (o.len() / 5).max(1); o.chunks(k).map(|c| (mean(&c.iter().map(|i| p[*i]).collect::<Vec<_>>()) - mean(&c.iter().map(|i| y[*i]).collect::<Vec<_>>())).abs() * c.len() as f64).sum::<f64>() / o.len() as f64 }
fn rmse(p: &[f64], y: &[f64]) -> f64 { (p.iter().zip(y).map(|(a, b)| (a - b).powi(2)).sum::<f64>() / y.len() as f64).sqrt() }
fn wape(p: &[f64], y: &[f64]) -> f64 { p.iter().zip(y).map(|(a, b)| (a - b).abs()).sum::<f64>() / y.iter().map(|v| v.abs()).sum::<f64>().max(1e-12) }
fn hit_rate(p: &[f64], y: &[f64]) -> f64 { p.iter().zip(y).filter(|(a, b)| (**a > 0.5) == (**b > 0.5)).count() as f64 / y.len().max(1) as f64 }

// ── models: every one is trained once, stored as JSON and rebuilt from it ───
#[derive(Clone, Debug)]
struct Tree { f: usize, at: f64, kids: Option<Box<(Tree, Tree)>>, v: f64 }
#[derive(Clone, Debug)]
enum Model { Lin { w: Vec<f64>, link: u8 }, Trees { base: f64, rate: f64, t: Vec<Tree>, class: bool }, Kernel { map: String, n: usize, s: f64, x: Rows, a: Vec<f64>, mid: f64 }, Circuit { n: usize, layers: usize, p: Vec<f64>, a: f64, b: f64 } }
/// Column ranges are measured on training rows only and travel with the model.
#[derive(Clone, Debug)]
struct Fit { lo: Vec<f64>, hi: Vec<f64>, m: Model }
fn ranges(x: &Rows) -> (Vec<f64>, Vec<f64>) { let d = x[0].len(); ((0..d).map(|k| x.iter().map(|r| r[k]).fold(f64::INFINITY, f64::min)).collect(), (0..d).map(|k| x.iter().map(|r| r[k]).fold(f64::NEG_INFINITY, f64::max)).collect()) }
fn scale(r: &[f64], lo: &[f64], hi: &[f64]) -> Vec<f64> { r.iter().zip(lo.iter().zip(hi)).map(|(v, (l, h))| if h > l { ((v - l) / (h - l)).clamp(-0.5, 1.5) } else { 0.0 }).collect() }
fn encode(map: &str, n: usize, s: f64, r: &[f64]) -> R<Vec<C>> { let v: Vec<f64> = r.iter().map(|x| x * PI * s).collect(); if map == "amplitude" { let mut a: Vec<C> = (0..1 << n).map(|i| crate::num::c(if i < r.len() { r[i] } else if i == r.len() { 1.0 } else { 0.0 }, 0.0)).collect(); crate::num::normalize(&mut a); return Ok(a); } let mut c = Circuit::new(n); feature_map(map, &v, if v.len() > n { 1 } else { 1 }, &mut c)?; sim::statevector(&c) }
fn width(d: usize, map: &str) -> usize { if map == "amplitude" { ((d + 1) as f64).log2().ceil() as usize } else { d.clamp(2, 6) } }
fn grow(x: &Rows, g: &[f64], ix: &[usize], depth: usize) -> Tree {
    let sum: f64 = ix.iter().map(|i| g[*i]).sum();
    let leaf = Tree { f: 0, at: 0.0, kids: None, v: sum / (ix.len() as f64 + 1.0) };
    if depth == 0 || ix.len() < 8 { return leaf; }
    let mut best = (sum * sum / ix.len() as f64 + 1e-9, 0, 0.0);
    for f in 0..x[0].len() { let mut v: Vec<f64> = ix.iter().map(|i| x[*i][f]).collect(); v.sort_by(f64::total_cmp); for q in 1..9 { let at = v[q * v.len() / 9]; let (mut s, mut n) = (0.0, 0.0); for i in ix { if x[*i][f] < at { s += g[*i]; n += 1.0; } } let m = ix.len() as f64 - n; if n < 3.0 || m < 3.0 { continue; } let gain = s * s / n + (sum - s).powi(2) / m; if gain > best.0 { best = (gain, f, at); } } }
    if best.2 == 0.0 && best.1 == 0 && best.0 <= sum * sum / ix.len() as f64 + 1e-9 { return leaf; }
    let (l, r): (Vec<usize>, Vec<usize>) = ix.iter().partition(|i| x[**i][best.1] < best.2);
    Tree { f: best.1, at: best.2, kids: Some(Box::new((grow(x, g, &l, depth - 1), grow(x, g, &r, depth - 1)))), v: leaf.v }
}
fn walk(t: &Tree, r: &[f64]) -> f64 { match &t.kids { None => t.v, Some(k) => walk(if r[t.f] < t.at { &k.0 } else { &k.1 }, r) } }
/// Settings to try, twelve for each family, so that no side is tuned harder than the other.
fn grid(kind: &str) -> Vec<[f64; 3]> { let mut v = vec![]; match kind { "boost" => for d in [1.0, 2.0] { for r in [0.1, 0.3] { for n in [20.0, 50.0, 100.0] { v.push([d, r, n]); } } }, "linear" => for k in 0..12 { v.push([10f64.powf(-3.0 + 0.4 * k as f64), 0.0, 0.0]); }, "rbf" => for g in [0.5, 1.5, 4.0, 10.0] { for l in [0.03, 0.3, 1.5] { v.push([g, l, 0.0]); } }, "quantum_kernel" => for m in [0.0, 1.0] { for s in [0.25, 0.5, 1.0] { for l in [0.05, 0.5] { v.push([m, s, l]); } } }, _ => for l in [1.0, 2.0] { for r in [0.08, 0.15] { for s in [1.0, 2.0, 3.0] { v.push([l, r, s]); } } } } v }
const MAPS: [&str; 5] = ["angle", "zz", "amplitude", "basis", "iqp"];
fn fit(kind: &str, set: [f64; 3], x: &Rows, y: &[f64], class: bool) -> R<Fit> {
    let (lo, hi) = ranges(x);
    let z: Rows = x.iter().map(|r| scale(r, &lo, &hi)).collect();
    let m = match kind {
        "linear" => { let xs: Rows = z.iter().map(|r| r.iter().copied().chain([1.0]).collect()).collect(); let d = xs[0].len(); let mut w = vec![0.0; d]; if class { for _ in 0..12 { let mut h = vec![vec![0.0; d]; d]; let mut g = vec![0.0; d]; for (r, t) in xs.iter().zip(y) { let p = sigmoid(r.iter().zip(&w).map(|(a, b)| a * b).sum()); let q = (p * (1.0 - p)).max(1e-4); for i in 0..d { g[i] += r[i] * (t - p); for j in 0..d { h[i][j] += q * r[i] * r[j]; } } } for i in 0..d { g[i] -= set[0] * w[i]; } let s = ridge_solve(h, &g, set[0]); for i in 0..d { w[i] += s[i]; } } } else { w = least_squares(&xs, y, set[0]); } Model::Lin { w, link: u8::from(class) } }
        // Gamma regression with a log link, the usual pricing model
        "glm" => { let xs: Rows = z.iter().map(|r| r.iter().copied().chain([1.0]).collect()).collect(); let d = xs[0].len(); let mut w = vec![0.0; d]; w[d - 1] = mean(y).max(1e-6).ln(); for _ in 0..15 { let mut h = vec![vec![0.0; d]; d]; let mut g = vec![0.0; d]; for (r, t) in xs.iter().zip(y) { let mu = r.iter().zip(&w).map(|(a, b)| a * b).sum::<f64>().clamp(-20.0, 20.0).exp(); for i in 0..d { g[i] += r[i] * (t / mu - 1.0); for j in 0..d { h[i][j] += r[i] * r[j]; } } } for i in 0..d - 1 { g[i] -= set[0] * w[i]; } let s = ridge_solve(h, &g, set[0]); for i in 0..d { w[i] += s[i].clamp(-1.0, 1.0); } } Model::Lin { w, link: 2 } }
        "boost" => { let b = mean(y); let base = if class { let b = b.clamp(0.01, 0.99); (b / (1.0 - b)).ln() } else { b }; let mut f = vec![base; y.len()]; let ix: Vec<usize> = (0..y.len()).collect(); let mut t = vec![]; for _ in 0..set[2] as usize { let g: Vec<f64> = f.iter().zip(y).map(|(p, t)| if class { 4.0 * (t - sigmoid(*p)) } else { t - p }).collect(); let k = grow(&z, &g, &ix, set[0] as usize); for (p, r) in f.iter_mut().zip(&z) { *p += set[1] * walk(&k, r); } t.push(k); } Model::Trees { base, rate: set[1], t, class } }
        "rbf" => { let mid = mean(y); let k: Rows = z.iter().map(|a| z.iter().map(|b| rbf(a, b, set[0])).collect()).collect(); Model::Kernel { map: "rbf".into(), n: 0, s: set[0], a: ridge_solve(k, &y.iter().map(|v| v - mid).collect::<Vec<_>>(), set[1]), x: z, mid } }
        "quantum_kernel" => { let map = MAPS[set[0] as usize % 5]; let n = width(z[0].len(), map); let st: Vec<Vec<C>> = z.iter().map(|r| encode(map, n, set[1], r)).collect::<R<_>>()?; let k: Rows = st.iter().map(|a| st.iter().map(|b| dot(a, b).norm2()).collect()).collect(); let mid = mean(y); Model::Kernel { map: map.into(), n, s: set[1], a: ridge_solve(k, &y.iter().map(|v| v - mid).collect::<Vec<_>>(), set[2]), x: z, mid } }
        "circuit" => {
            let (n, layers) = (z[0].len().clamp(2, 4), set[0] as usize);
            let mut rng = Rng::new(set[2] as u64);
            let mut p: Vec<f64> = (0..2 * n * layers).map(|_| rng.range(-0.4, 0.4)).collect();
            let (top, low) = (y.iter().copied().fold(f64::MIN, f64::max), y.iter().copied().fold(f64::MAX, f64::min));
            let (a, b) = ((top - low) / 2.0 * 1.2, (top + low) / 2.0);
            let (mut m1, mut m2) = (vec![0.0; p.len()], vec![0.0; p.len()]);
            let h = [Pauli { x: 0, z: 1, coef: 1.0 }];
            for it in 1..=25 { let mut g = vec![0.0; p.len()]; for (r, t) in z.iter().zip(y) { let (q, slots) = reupload(n, layers, &p, r); let e = a * sim::energy(&sim::statevector(&q)?, &h) + b - t; for (o, _, d) in adjoint_gradient(&q, &h)? { if let Some(k) = slots[o] { g[k] += 2.0 * e * a * d / y.len() as f64; } } } for k in 0..p.len() { m1[k] = 0.9 * m1[k] + 0.1 * g[k]; m2[k] = 0.99 * m2[k] + 0.01 * g[k] * g[k]; p[k] -= set[1] * (m1[k] / (1.0 - 0.9f64.powi(it))) / ((m2[k] / (1.0 - 0.99f64.powi(it))).sqrt() + 1e-8); } }
            Model::Circuit { n, layers, p, a, b }
        }
        o => return Err(format!("unknown model '{o}'")),
    };
    Ok(Fit { lo, hi, m })
}
fn rbf(a: &[f64], b: &[f64], g: f64) -> f64 { (-g * a.iter().zip(b).map(|(x, y)| (x - y).powi(2)).sum::<f64>()).exp() }
/// Data are loaded again in every layer; the second list names the trained angle behind each gate.
fn reupload(n: usize, layers: usize, p: &[f64], r: &[f64]) -> (Circuit, Vec<Option<usize>>) { let mut c = Circuit::new(n); let mut s = vec![]; for l in 0..layers { for q in 0..n { if q < r.len() { c.r("ry", &[q], &[PI * r[q]]); s.push(None); } if q + n < r.len() { c.r("rz", &[q], &[PI * r[q + n]]); s.push(None); } } for q in 0..n { let k = 2 * (l * n + q); c.r("rz", &[q], &[p[k]]); s.push(Some(k)); c.r("ry", &[q], &[p[k + 1]]); s.push(Some(k + 1)); } for q in 0..n { if q + 1 < n || n > 2 { c.g("cz", &[q, (q + 1) % n]); s.push(None); } } } (c, s) }
impl Fit {
    fn predict(&self, x: &Rows) -> R<Vec<f64>> {
        let z: Rows = x.iter().map(|r| if r.len() == self.lo.len() { Ok(scale(r, &self.lo, &self.hi)) } else { Err(format!("a row has {} features, the model needs {}", r.len(), self.lo.len())) }).collect::<R<_>>()?;
        Ok(match &self.m {
            Model::Lin { w, link } => z.iter().map(|r| { let v = r.iter().chain([&1.0]).zip(w).map(|(a, b)| a * b).sum::<f64>(); match link { 1 => sigmoid(v), 2 => v.min(20.0).exp(), _ => v } }).collect(),
            Model::Trees { base, rate, t, class } => z.iter().map(|r| { let v = base + rate * t.iter().map(|k| walk(k, r)).sum::<f64>(); if *class { sigmoid(v) } else { v } }).collect(),
            Model::Kernel { map, n, s, x, a, mid } => if map == "rbf" { z.iter().map(|r| mid + x.iter().zip(a).map(|(q, a)| a * rbf(r, q, *s)).sum::<f64>()).collect() } else { let st: Vec<Vec<C>> = x.iter().map(|r| encode(map, *n, *s, r)).collect::<R<_>>()?; z.iter().map(|r| Ok(mid + { let v = encode(map, *n, *s, r)?; st.iter().zip(a).map(|(q, a)| a * dot(q, &v).norm2()).sum::<f64>() })).collect::<R<_>>()? },
            Model::Circuit { n, layers, p, a, b } => z.iter().map(|r| Ok(a * sim::energy(&sim::statevector(&reupload(*n, *layers, p, r).0)?, &[Pauli { x: 0, z: 1, coef: 1.0 }]) + b)).collect::<R<_>>()?,
        })
    }
    fn parameters(&self) -> usize { match &self.m { Model::Lin { w, .. } => w.len(), Model::Trees { t, .. } => { fn c(t: &Tree) -> usize { t.kids.as_ref().map_or(1, |k| 2 + c(&k.0) + c(&k.1)) } t.iter().map(c).sum() } Model::Kernel { x, a, .. } => a.len() * (1 + x[0].len()), Model::Circuit { p, .. } => p.len() } }
    fn json(&self) -> J {
        fn tree(t: &Tree) -> J { match &t.kids { None => J::from(vec![t.v]), Some(k) => J::Arr(vec![J::from(t.f), J::from(t.at), tree(&k.0), tree(&k.1)]) } }
        let m = match &self.m { Model::Lin { w, link } => obj! {"type" => "linear", "weights" => w.clone(), "link" => ["none", "logit", "log"][*link as usize]}, Model::Trees { base, rate, t, class } => obj! {"type" => "boost", "base" => *base, "rate" => *rate, "class" => *class, "trees" => J::Arr(t.iter().map(tree).collect())}, Model::Kernel { map, n, s, x, a, mid } => obj! {"type" => "kernel", "map" => map.as_str(), "qubits" => *n, "scale" => *s, "rows" => J::Arr(x.iter().map(|r| J::from(r.clone())).collect()), "weights" => a.clone(), "mean" => *mid}, Model::Circuit { n, layers, p, a, b } => obj! {"type" => "circuit", "qubits" => *n, "layers" => *layers, "parameters" => p.clone(), "gain" => *a, "offset" => *b} };
        let body = obj! {"format" => "sansqrit-model/1", "engine_version" => crate::platform::VERSION, "low" => self.lo.clone(), "high" => self.hi.clone(), "model" => m};
        let h = sha256(crate::platform::canonical(&body).as_bytes());
        let J::Obj(mut o) = body else { return J::Null };
        o.push(("sha256".into(), J::from(h)));
        J::Obj(o)
    }
    fn from(j: &J) -> R<Fit> {
        if j.s_or("format", "") != "sansqrit-model/1" { return Err(format!("model format '{}' is not supported; this engine reads sansqrit-model/1", j.s_or("format", "missing"))); }
        let body = J::Obj(j.as_obj().unwrap_or(&[]).iter().filter(|x| x.0 != "sha256").cloned().collect());
        if sha256(crate::platform::canonical(&body).as_bytes()) != j.s_or("sha256", "") { return Err("the model file was changed or is incomplete".into()); }
        fn tree(j: &J, d: usize) -> R<Tree> { let v = j.as_arr().filter(|_| d < 10).ok_or("a tree is damaged")?; let n = |i: usize| v.get(i).and_then(J::as_f64).ok_or("a tree is damaged".to_string()); if v.len() == 4 { Ok(Tree { f: n(0)? as usize, at: n(1)?, v: 0.0, kids: Some(Box::new((tree(&v[2], d + 1)?, tree(&v[3], d + 1)?))) }) } else { Ok(Tree { f: 0, at: 0.0, kids: None, v: n(0)? }) } }
        let m = j.get("model").ok_or("the model is missing")?;
        let m = match m.s("type")? { "linear" => Model::Lin { w: m.floats("weights")?, link: match m.s("link")? { "none" => 0, "logit" => 1, _ => 2 } }, "boost" => Model::Trees { base: m.f("base")?, rate: m.f("rate")?, class: m.b_or("class", false), t: m.arr("trees")?.iter().map(|t| tree(t, 0)).collect::<R<_>>()? }, "kernel" => Model::Kernel { map: m.s("map")?.into(), n: m.u_max("qubits", 0, 10)?, s: m.f("scale")?, x: m.rows("rows")?, a: m.floats("weights")?, mid: m.f("mean")? }, "circuit" => Model::Circuit { n: m.u_max("qubits", 2, 6)?, layers: m.u_max("layers", 1, 6)?, p: m.floats("parameters")?, a: m.f("gain")?, b: m.f("offset")? }, o => return Err(format!("model type '{o}' needs a newer engine")) };
        Ok(Fit { lo: j.floats("low")?, hi: j.floats("high")?, m })
    }
}
/// Choose settings on validation rows, then refit on training and validation rows together.
fn tuned(kind: &str, budget: usize, x: &Rows, y: &[f64], tr: &[usize], va: &[usize], class: bool, score: &dyn Fn(&[f64], &[f64]) -> f64) -> R<(Fit, f64, Vec<J>)> {
    let pick = |ix: &[usize]| -> (Rows, Vec<f64>) { (ix.iter().map(|i| x[*i].clone()).collect(), ix.iter().map(|i| y[*i]).collect()) };
    let ((tx, ty), (vx, vy)) = (pick(tr), pick(va));
    let mut best: Option<(f64, [f64; 3])> = None;
    let mut log = vec![];
    for s in grid(kind).into_iter().take(budget) { let v = score(&fit(kind, s, &tx, &ty, class)?.predict(&vx)?, &vy); log.push(obj! {"model" => kind, "settings" => s.to_vec(), "validation_score" => v}); if best.is_none_or(|b| v > b.0) { best = Some((v, s)); } }
    let (v, s) = best.ok_or("no settings")?;
    let all: Vec<usize> = tr.iter().chain(va).copied().collect();
    let (ax, ay) = pick(&all);
    Ok((fit(kind, s, &ax, &ay, class)?, v, log))
}

// ── images: a small convolutional network with exact gradients ──────────────
struct Cnn { k: Vec<f64>, w: Vec<f64> }
impl Cnn {
    const F: usize = 4;
    fn hidden(&self, x: &[f64]) -> (Vec<f64>, Vec<f64>) { let mut a = vec![0.0; Self::F * 36]; for f in 0..Self::F { for i in 0..6 { for j in 0..6 { let mut s = self.k[f * 10 + 9]; for u in 0..3 { for v in 0..3 { s += self.k[f * 10 + 3 * u + v] * x[(i + u) * 8 + j + v]; } } a[f * 36 + i * 6 + j] = s.max(0.0); } } } let mut p = vec![0.0; Self::F * 9]; for f in 0..Self::F { for i in 0..36 { p[f * 9 + (i / 12) * 3 + (i % 6) / 2] += a[f * 36 + i] / 4.0; } } (a, p) }
    fn out(&self, p: &[f64]) -> f64 { sigmoid(p.iter().zip(&self.w).map(|(a, b)| a * b).sum::<f64>() + self.w[p.len()]) }
    fn fit(x: &Rows, y: &[f64], rate: f64, epochs: usize, seed: u64) -> Cnn { let mut r = Rng::new(seed); let mut n = Cnn { k: (0..Self::F * 10).map(|_| r.range(-0.4, 0.4)).collect(), w: (0..Self::F * 9 + 1).map(|_| r.range(-0.2, 0.2)).collect() }; for _ in 0..epochs { for _ in 0..x.len() { let i = r.below(x.len()); let (a, p) = n.hidden(&x[i]); let e = n.out(&p) - y[i]; let old = n.w.clone(); for (w, v) in n.w.iter_mut().zip(p.iter().chain([&1.0])) { *w -= rate * (e * v + 1e-3 * *w); } for f in 0..Self::F { let mut g = [0.0; 10]; for c in 0..36 { if a[f * 36 + c] <= 0.0 { continue; } let d = e * old[f * 9 + (c / 12) * 3 + (c % 6) / 2] / 4.0; g[9] += d; for u in 0..3 { for v in 0..3 { g[3 * u + v] += d * x[i][(c / 6 + u) * 8 + c % 6 + v]; } } } for (k, g) in g.iter().enumerate() { n.k[f * 10 + k] -= rate * g; } } } } n }
    fn predict(&self, x: &Rows) -> Vec<f64> { x.iter().map(|r| self.out(&self.hidden(r).1)).collect() }
}
/// Principal directions from training rows, by repeated multiplication.
fn pca(x: &Rows, k: usize) -> (Vec<f64>, Rows, f64) { let d = x[0].len(); let m: Vec<f64> = (0..d).map(|j| mean(&x.iter().map(|r| r[j]).collect::<Vec<_>>())).collect(); let mut c: Rows = x.iter().map(|r| r.iter().zip(&m).map(|(a, b)| a - b).collect()).collect(); let total: f64 = c.iter().flatten().map(|v| v * v).sum(); let mut out: Rows = vec![]; let mut rng = Rng::new(3); for _ in 0..k.min(d) { let mut v: Vec<f64> = (0..d).map(|_| rng.normal()).collect(); for _ in 0..40 { let mut w = vec![0.0; d]; for r in &c { let s: f64 = r.iter().zip(&v).map(|(a, b)| a * b).sum(); for (w, a) in w.iter_mut().zip(r) { *w += s * a; } } let n = w.iter().map(|a| a * a).sum::<f64>().sqrt().max(1e-300); v = w.into_iter().map(|a| a / n).collect(); } for r in c.iter_mut() { let s: f64 = r.iter().zip(&v).map(|(a, b)| a * b).sum(); for (a, b) in r.iter_mut().zip(&v) { *a -= s * b; } } out.push(v); } let left: f64 = c.iter().flatten().map(|v| v * v).sum(); (m, out, 1.0 - left / total.max(1e-300)) }
fn project(x: &Rows, m: &[f64], v: &Rows) -> Rows { x.iter().map(|r| v.iter().map(|v| r.iter().zip(m).zip(v).map(|((a, m), b)| (a - m) * b).sum()).collect()).collect() }

// ── synthetic tasks ─────────────────────────────────────────────────────────
struct Task { name: &'static str, id: &'static str, base: &'static str, metric: &'static str, class: bool, partial: &'static str }
const TASKS: &[Task] = &[
    Task { name: "credit_risk", id: "IND-003", base: "boost", metric: "auc", class: true, partial: "" }, Task { name: "claims_triage", id: "IND-010", base: "boost", metric: "average_precision", class: true, partial: "" },
    Task { name: "premium", id: "IND-012", base: "glm", metric: "negative_calibration_error", class: false, partial: "" }, Task { name: "medical_image", id: "IND-024", base: "cnn", metric: "auc", class: true, partial: "" },
    Task { name: "renewable_forecast", id: "IND-039", base: "boost", metric: "negative_rmse", class: false, partial: "" }, Task { name: "crash_surrogate", id: "IND-053", base: "rbf", metric: "negative_rmse", class: false, partial: "" },
    Task { name: "predictive_maintenance", id: "IND-060", base: "boost", metric: "average_precision", class: true, partial: "" }, Task { name: "quality_inspection", id: "IND-063", base: "cnn", metric: "recall_at_5_percent_false_positives", class: true, partial: "" },
    Task { name: "demand_forecast", id: "IND-073", base: "boost", metric: "negative_wape", class: false, partial: "" }, Task { name: "network_anomaly", id: "IND-079", base: "isolation_forest", metric: "average_precision", class: true, partial: "" },
    Task { name: "defect_classification", id: "IND-084", base: "cnn", metric: "recall_at_10_percent_false_positives", class: true, partial: "" }, Task { name: "recommendation", id: "IND-109", base: "matrix_factorisation", metric: "ndcg_at_5", class: false, partial: "" },
    Task { name: "ligand_screening", id: "IND-016", base: "boost", metric: "enrichment_at_10_percent", class: true, partial: "synthetic descriptors; RDKit is not part of this engine" }, Task { name: "ligand_scoring", id: "IND-018", base: "boost", metric: "rank_correlation", class: false, partial: "synthetic descriptors; no docking program is part of this engine" },
    Task { name: "alloy_design", id: "IND-032", base: "boost", metric: "negative_rmse", class: false, partial: "synthetic mixture law; no DFT or CALPHAD data" }, Task { name: "weather_surrogate", id: "IND-104", base: "spectral_operator", metric: "negative_relative_error", class: false, partial: "a one-layer spectral operator on a 16-point ring, not a full neural operator" },
];
fn score(metric: &str, p: &[f64], y: &[f64]) -> f64 { match metric { "auc" => auc(p, y), "average_precision" => average_precision(p, y), "negative_calibration_error" => -calibration(p, y) / mean(y).abs().max(1e-9), "negative_rmse" => -rmse(p, y), "negative_wape" => -wape(p, y), "recall_at_5_percent_false_positives" => recall_at_fpr(p, y, 0.05), "recall_at_10_percent_false_positives" => recall_at_fpr(p, y, 0.10),
    "enrichment_at_10_percent" => { let k = (p.len() / 10).max(1); mean(&ranked(p)[..k].iter().map(|i| y[*i]).collect::<Vec<_>>()) / mean(y).max(1e-9) } "rank_correlation" => { let rk = |v: &[f64]| { let mut r = vec![0.0; v.len()]; for (k, i) in ranked(v).iter().enumerate() { r[*i] = k as f64; } r }; let (a, b) = (rk(p), rk(y)); let m = (p.len() as f64 - 1.0) / 2.0; let s = |x: &[f64], y: &[f64]| x.iter().zip(y).map(|(a, b)| (a - m) * (b - m)).sum::<f64>(); s(&a, &b) / (s(&a, &a) * s(&b, &b)).sqrt() } _ => hit_rate(p, y) } }
/// Features, targets and split. Time series are split by time, the medical test set comes from another "site".
fn table(name: &str, rng: &mut Rng) -> (Rows, Vec<f64>, [Vec<usize>; 3]) {
    let cut = |n: usize, t: usize, v: usize| [(0..t).collect::<Vec<_>>(), (t..t + v).collect(), (t + v..n).collect()];
    let tab = |rng: &mut Rng, n: usize, d: usize, f: &dyn Fn(&[f64], &mut Rng) -> f64| { let x: Rows = (0..n).map(|_| (0..d).map(|_| rng.f64()).collect()).collect(); let y: Vec<f64> = x.iter().map(|r| f(r, rng)).collect(); (x, y) };
    let coin = |p: f64, r: &mut Rng| f64::from(r.chance(p));
    let img = |rng: &mut Rng, n: usize, shift: usize, soft: f64| { let mut x = vec![]; let mut y = vec![]; for i in 0..n { let l = i % 2 == 0; let (cx, cy) = (rng.range(2.0, 5.5), rng.range(2.0, 5.5)); let (noise, lift) = if i >= shift { (0.28, 0.25) } else { (0.2, 0.0) }; x.push((0..64).map(|k| { let d = ((k / 8) as f64 - cx).hypot((k % 8) as f64 - cy); let blob = if l { (-(d - 1.6).powi(2) / 0.5).exp() } else { (-d * d / 3.0).exp() }; lift + soft * blob + noise * rng.normal() }).collect()); y.push(f64::from(l)); } (x, y) };
    match name {
        "credit_risk" => { let (x, y) = tab(rng, 210, 5, &|r, g| coin(sigmoid(-2.2 + 3.0 * r[1] * r[3] * 2.0 + if r[0] < 0.3 { 1.5 } else { 0.0 } - 1.2 * r[2]), g)); (x, y, cut(210, 80, 40)) }
        "claims_triage" => { let (x, y) = tab(rng, 240, 5, &|r, g| coin(if r[0] > 0.7 && r[1] > 0.4 { 0.8 } else { 0.06 + 0.1 * r[2] }, g)); (x, y, cut(240, 90, 50)) }
        "premium" => { let (x, y) = tab(rng, 210, 4, &|r, g| (4.0 + 1.2 * r[0] - 0.8 * r[1] + 0.5 * r[2]).exp() * (0.25 * g.normal()).exp()); (x, y, cut(210, 80, 40)) }
        "predictive_maintenance" => { let (x, y) = tab(rng, 240, 5, &|r, g| coin(sigmoid(-5.0 + 9.0 * r[0] * r[1] + 1.5 * r[2]), g)); (x, y, cut(240, 90, 50)) }
        "crash_surrogate" => { let (x, y) = tab(rng, 180, 4, &|r, g| 30.0 + 20.0 * r[1] * r[1] / (0.5 + r[0]) + 6.0 * (3.0 * r[2]).sin() + 0.5 * g.normal()); (x, y, cut(180, 70, 40)) }
        "ligand_screening" => { let (x, y) = tab(rng, 260, 6, &|r, g| coin(if (r[0] - 0.5).abs() < 0.2 && r[1] > 0.5 { 0.7 } else { 0.04 }, g)); (x, y, cut(260, 90, 50)) }
        "ligand_scoring" => { let (x, y) = tab(rng, 200, 6, &|r, g| -6.0 - 3.0 * r[0] * r[1] + 2.0 * (r[2] - 0.5).powi(2) + 0.4 * g.normal()); (x, y, cut(200, 80, 40)) }
        "alloy_design" => { let (x, y) = tab(rng, 180, 4, &|r, g| 200.0 * r[0] + 120.0 * r[1] - 180.0 * r[0] * r[1] + 40.0 * (2.0 * r[2]).tanh() + 3.0 * g.normal()); (x, y, cut(180, 70, 40)) }
        "renewable_forecast" => { let (mut c, mut x, mut y) = (0.4, vec![], vec![]); for t in 0..200 { let h = (t % 12) as f64 / 12.0; c = (0.8 * c + 0.1 + 0.15 * rng.normal()).clamp(0.0, 1.0); let sun = (PI * h).sin().max(0.0); x.push(vec![h, c, rng.f64(), sun]); y.push(100.0 * sun * (1.0 - 0.75 * c * c) + 3.0 * rng.normal()); } (x, y, cut(200, 80, 40)) }
        "demand_forecast" => { let promo: Vec<f64> = (0..221).map(|_| f64::from(rng.chance(0.15))).collect(); let s: Vec<f64> = (0..221).map(|t| 60.0 + 0.05 * t as f64 + [0.0, 2.0, 4.0, 6.0, 15.0, 25.0, 10.0][t % 7] + 25.0 * promo[t] + 4.0 * rng.normal()).collect(); let x: Rows = (14..220).map(|t| vec![s[t - 1], s[t - 7], s[t - 14], (t % 7) as f64, promo[t]]).collect(); (x, s[14..220].to_vec(), cut(206, 90, 40)) }
        "medical_image" => { let (x, y) = img(rng, 200, 130, 1.0); (x, y, cut(200, 90, 40)) }
        "quality_inspection" => { let (x, y) = img(rng, 200, 999, 0.8); (x, y, cut(200, 90, 40)) }
        "defect_classification" => { let (x, y) = img(rng, 190, 999, 0.6); (x, y, cut(190, 90, 40)) }
        _ => { let mut x = vec![]; let mut y = vec![]; for i in 0..240 { let a = i >= 80 && rng.chance(0.15); let t = rng.f64(); let mut r = vec![t + 0.05 * rng.normal(), 0.5 * t + 0.05 * rng.normal(), (2.0 * t).sin() + 0.05 * rng.normal(), 0.3 + 0.05 * rng.normal()]; if a { let k = rng.below(4); r[k] += if rng.chance(0.5) { 0.45 } else { -0.45 }; } x.push(r); y.push(f64::from(a)); } (x, y, cut(240, 80, 60)) }
    }
}
/// Isolation forest: rows that are cut off quickly by random splits are unusual.
fn isolation(train: &Rows, x: &Rows, trees: usize, size: usize, seed: u64) -> Vec<f64> {
    let mut rng = Rng::new(seed);
    let c = |n: f64| if n <= 1.0 { 0.0 } else { 2.0 * ((n - 1.0).ln() + 0.577_215_664_9) - 2.0 * (n - 1.0) / n };
    let mut d = vec![0.0; x.len()];
    fn go(t: &[&Vec<f64>], x: &Rows, ix: &[usize], h: f64, max: f64, rng: &mut Rng, d: &mut [f64], c: &dyn Fn(f64) -> f64) { if ix.is_empty() { return; } if t.len() <= 1 || h >= max { for i in ix { d[*i] += h + c(t.len() as f64); } return; } let f = rng.below(x[0].len()); let (lo, hi) = t.iter().fold((f64::MAX, f64::MIN), |a, r| (a.0.min(r[f]), a.1.max(r[f]))); if hi <= lo { for i in ix { d[*i] += h + c(t.len() as f64); } return; } let at = rng.range(lo, hi); let (a, b): (Vec<&Vec<f64>>, Vec<&Vec<f64>>) = t.iter().partition(|r| r[f] < at); let (p, q): (Vec<usize>, Vec<usize>) = ix.iter().partition(|i| x[**i][f] < at); go(&a, x, &p, h + 1.0, max, rng, d, c); go(&b, x, &q, h + 1.0, max, rng, d, c); }
    let all: Vec<usize> = (0..x.len()).collect();
    for _ in 0..trees { let s: Vec<&Vec<f64>> = (0..size.min(train.len())).map(|_| &train[rng.below(train.len())]).collect(); let max = (s.len() as f64).log2().ceil() + 1.0; go(&s, x, &all, 0.0, max, &mut rng, &mut d, &c); }
    d.iter().map(|v| 2f64.powf(-v / trees as f64 / c(size.min(train.len()) as f64).max(1e-9))).collect()
}
fn kernel_novelty(train: &Rows, x: &Rows, set: [f64; 3]) -> R<Vec<f64>> { let (lo, hi) = ranges(train); let map = MAPS[set[0] as usize % 5]; let n = width(train[0].len(), map); let st = |v: &Rows| -> R<Vec<Vec<C>>> { v.iter().map(|r| encode(map, n, set[1], &scale(r, &lo, &hi))).collect() }; let t = st(train)?; let k: Rows = t.iter().map(|a| t.iter().map(|b| dot(a, b).norm2()).collect()).collect(); let ones = vec![1.0; t.len()]; let _ = ones; let mut inv: Rows = vec![]; for i in 0..t.len() { let mut e = vec![0.0; t.len()]; e[i] = 1.0; inv.push(ridge_solve(k.clone(), &e, set[2])); if t.len() > 60 { break; } } Ok(st(x)?.iter().map(|v| { let kx: Vec<f64> = t.iter().map(|a| dot(a, v).norm2()).collect(); if inv.len() == t.len() { 1.0 - (0..t.len()).map(|i| kx[i] * (0..t.len()).map(|j| inv[i][j] * kx[j]).sum::<f64>()).sum::<f64>() } else { let mut m = kx.clone(); m.sort_by(|a, b| b.total_cmp(a)); 1.0 - mean(&m[..5]) } }).collect()) }
fn one_seed(t: &Task, seed: u64) -> R<(f64, f64, f64, f64, usize, usize)> {
    let mut rng = Rng::new(seed * 7919 + t.name.len() as u64);
    let sc = |p: &[f64], y: &[f64]| score(t.metric, p, y);
    if t.name == "recommendation" { return recommend(&mut rng); }
    if t.name == "weather_surrogate" { return weather(&mut rng); }
    let (x, y, [tr, va, te]) = table(t.name, &mut rng);
    let take = |x: &Rows, ix: &[usize]| -> Rows { ix.iter().map(|i| x[*i].clone()).collect() };
    let lab = |ix: &[usize]| -> Vec<f64> { ix.iter().map(|i| y[*i]).collect() };
    let all: Vec<usize> = tr.iter().chain(&va).copied().collect();
    let evals = |a: usize, b: usize| 12 * (tr.len() * (tr.len() - 1) / 2 + tr.len() * va.len()) + a * (a - 1) / 2 + a * b;
    let clock = Instant::now();
    if t.base == "isolation_forest" {
        let run = |f: &dyn Fn([f64; 3], &Rows, &Rows) -> R<Vec<f64>>, sets: &[[f64; 3]]| -> R<f64> { let mut b = (f64::MIN, sets[0]); for s in sets { let v = sc(&f(*s, &take(&x, &tr), &take(&x, &va))?, &lab(&va)); if v > b.0 { b = (v, *s); } } Ok(sc(&f(b.1, &take(&x, &tr), &take(&x, &te))?, &lab(&te))) };
        let sets: Vec<[f64; 3]> = (0..12).map(|k| [[20.0, 50.0, 100.0][k % 3], [16.0, 32.0, 64.0, 80.0][k / 3], 0.0]).collect();
        let b = run(&|s, a, b| Ok(isolation(a, b, s[0] as usize, s[1] as usize, seed)), &sets)?;
        let bt = clock.elapsed().as_secs_f64(); let clock = Instant::now();
        let q = run(&|s, a, b| kernel_novelty(a, b, s), &grid("quantum_kernel"))?;
        return Ok((q, b, clock.elapsed().as_secs_f64(), bt, 12 * tr.len() * va.len() + tr.len() * te.len(), 12));
    }
    if t.base == "cnn" {
        let mut best = (f64::MIN, 0.05, 6);
        for r in [0.02, 0.05, 0.1, 0.2] { for e in [4, 8, 14] { let v = sc(&Cnn::fit(&take(&x, &tr), &lab(&tr), r, e, seed).predict(&take(&x, &va)), &lab(&va)); if v > best.0 { best = (v, r, e); } } }
        let b = sc(&Cnn::fit(&take(&x, &all), &lab(&all), best.1, best.2, seed).predict(&take(&x, &te)), &lab(&te));
        let bt = clock.elapsed().as_secs_f64(); let clock = Instant::now();
        let (m, v, _) = pca(&take(&x, &all), 6);
        let z = project(&x, &m, &v);
        let (f, _, _) = tuned("quantum_kernel", 12, &z, &y, &tr, &va, true, &sc)?;
        return Ok((sc(&f.predict(&take(&z, &te))?, &lab(&te)), b, clock.elapsed().as_secs_f64(), bt, evals(all.len(), te.len()), 12));
    }
    let b = if t.base == "glm" { let mut best = (f64::MIN, [0.0; 3]); for s in grid("linear") { let v = sc(&fit("glm", s, &take(&x, &tr), &lab(&tr), false)?.predict(&take(&x, &va))?, &lab(&va)); if v > best.0 { best = (v, s); } } fit("glm", best.1, &take(&x, &all), &lab(&all), false)? } else { tuned(t.base, 12, &x, &y, &tr, &va, t.class, &sc)?.0 };
    let bs = sc(&b.predict(&take(&x, &te))?, &lab(&te));
    let bt = clock.elapsed().as_secs_f64(); let clock = Instant::now();
    let (f, _, _) = tuned("quantum_kernel", 12, &x, &y, &tr, &va, t.class, &sc)?;
    Ok((sc(&f.predict(&take(&x, &te))?, &lab(&te)), bs, clock.elapsed().as_secs_f64(), bt, evals(all.len(), te.len()), 12))
}
/// Held-out ratings per user: factorisation over all users against a kernel on item features.
fn recommend(rng: &mut Rng) -> R<(f64, f64, f64, f64, usize, usize)> {
    let (nu, ni) = (24, 40);
    let item: Rows = (0..ni).map(|_| (0..4).map(|_| rng.f64()).collect()).collect();
    let taste: Rows = (0..nu).map(|_| (0..4).map(|_| rng.normal()).collect()).collect();
    let truth = |u: usize, i: usize| 3.0 + (0..4).map(|k| taste[u][k] * (item[i][k] - 0.5) * 2.0).sum::<f64>();
    let mut set: Vec<Vec<(usize, f64)>> = vec![];
    let mut part: Vec<Vec<u8>> = vec![];
    for u in 0..nu { set.push((0..ni).map(|i| (i, truth(u, i) + 0.5 * rng.normal())).collect()); part.push((0..ni).map(|_| { let r = rng.f64(); if r < 0.45 { 0 } else if r < 0.6 { 1 } else { 2 } }).collect()); }
    let ndcg = |pred: &dyn Fn(usize, usize) -> f64, p: u8| -> f64 { mean(&(0..nu).filter_map(|u| { let c: Vec<usize> = (0..ni).filter(|i| part[u][*i] == p).collect(); if c.len() < 6 { return None; } let gain = |i: usize| 2f64.powf(set[u][i].1.clamp(0.0, 5.0)) - 1.0; let sum = |o: &[usize]| o.iter().take(5).enumerate().map(|(k, i)| gain(c[*i]) / (k as f64 + 2.0).log2()).sum::<f64>(); let a = ranked(&c.iter().map(|i| pred(u, *i)).collect::<Vec<_>>()); let b = ranked(&c.iter().map(|i| gain(*i)).collect::<Vec<_>>()); Some(sum(&a) / sum(&b)) }).collect::<Vec<_>>()) };
    let clock = Instant::now();
    let mf = |k: usize, reg: f64, last: u8, rng: &mut Rng| { let mut p: Rows = (0..nu + ni).map(|_| (0..k + 1).map(|_| 0.1 * rng.normal()).collect()).collect(); for _ in 0..60 { for u in 0..nu { for i in 0..ni { if part[u][i] > last { continue; } let e = 3.0 + p[u][k] + p[nu + i][k] + (0..k).map(|f| p[u][f] * p[nu + i][f]).sum::<f64>() - set[u][i].1; for f in 0..=k { let (a, b) = if f == k { (1.0, 1.0) } else { (p[nu + i][f], p[u][f]) }; let (x, y) = (p[u][f], p[nu + i][f]); p[u][f] -= 0.03 * (e * a + reg * x); p[nu + i][f] -= 0.03 * (e * b + reg * y); } } } } p };
    let dotp = |p: &Rows, k: usize, u: usize, i: usize| p[u][k] + p[nu + i][k] + (0..k).map(|f| p[u][f] * p[nu + i][f]).sum::<f64>();
    let mut b = (f64::MIN, 1, 0.0);
    for k in [1usize, 2, 4] { for r in [0.01, 0.05, 0.1, 0.3] { let p = mf(k, r, 0, &mut Rng::new(5)); let v = ndcg(&|u, i| dotp(&p, k, u, i), 1); if v > b.0 { b = (v, k, r); } } }
    let p = mf(b.1, b.2, 1, &mut Rng::new(5));
    let bs = ndcg(&|u, i| dotp(&p, b.1, u, i), 2);
    let bt = clock.elapsed().as_secs_f64(); let clock = Instant::now();
    let kr = |s: [f64; 3], last: u8| -> R<Rows> { let map = MAPS[s[0] as usize]; let st: Vec<Vec<C>> = item.iter().map(|r| encode(map, 4, s[1], r)).collect::<R<_>>()?; let k: Rows = st.iter().map(|a| st.iter().map(|b| dot(a, b).norm2()).collect()).collect(); Ok((0..nu).map(|u| { let t: Vec<usize> = (0..ni).filter(|i| part[u][*i] <= last).collect(); let g: Rows = t.iter().map(|i| t.iter().map(|j| k[*i][*j]).collect()).collect(); let a = ridge_solve(g, &t.iter().map(|i| set[u][*i].1 - 3.0).collect::<Vec<_>>(), s[2]); (0..ni).map(|i| t.iter().zip(&a).map(|(j, a)| a * k[i][*j]).sum()).collect() }).collect()) };
    let mut q = (f64::MIN, [0.0; 3]);
    for s in grid("quantum_kernel") { let p = kr(s, 0)?; let v = ndcg(&|u, i| p[u][i], 1); if v > q.0 { q = (v, s); } }
    let p = kr(q.1, 1)?;
    Ok((ndcg(&|u, i| p[u][i], 2), bs, clock.elapsed().as_secs_f64(), bt, 12 * ni * (ni - 1) / 2, 12))
}
/// Next state of a nonlinear advection–diffusion field on a ring of 16 points.
fn weather(rng: &mut Rng) -> R<(f64, f64, f64, f64, usize, usize)> {
    let n = 16;
    let step = |u: &[f64]| { let mut u = u.to_vec(); for _ in 0..10 { u = (0..n).map(|i| { let (l, r) = (u[(i + n - 1) % n], u[(i + 1) % n]); u[i] - 0.05 * u[i] * (r - l) / 2.0 - 0.03 * (r - l) / 2.0 + 0.04 * (l + r - 2.0 * u[i]) }).collect(); } u };
    let x: Rows = (0..180).map(|_| { let (a, b, p, q) = (rng.normal(), 0.5 * rng.normal(), rng.range(0.0, 6.0), rng.range(0.0, 6.0)); (0..n).map(|i| { let t = 2.0 * PI * i as f64 / n as f64; a * (t + p).sin() + b * (2.0 * t + q).sin() }).collect() }).collect();
    let y: Rows = x.iter().map(|u| step(u)).collect();
    let err = |p: &Rows, s: usize| -mean(&p.iter().zip(&y[s..]).map(|(a, b)| (a.iter().zip(b).map(|(x, y)| (x - y).powi(2)).sum::<f64>() / b.iter().map(|v| v * v).sum::<f64>().max(1e-9)).sqrt()).collect::<Vec<_>>());
    let clock = Instant::now();
    // shift-equivariant layer: local filters on u and on u², which is a truncated Fourier layer
    let feats = |u: &[f64], i: usize, w: usize| -> Vec<f64> { let mut f = vec![]; for d in 0..=2 * w { let j = (i + n + d - w) % n; f.push(u[j]); f.push(u[j] * u[j]); f.push(u[j] * u[(j + 1) % n]); } f };
    let op = |w: usize, r: f64, t: usize, from: usize, to: usize| -> Rows { let (mut a, mut b) = (vec![], vec![]); for s in 0..t { for i in 0..n { a.push(feats(&x[s], i, w)); b.push(y[s][i]); } } let c = least_squares(&a, &b, r); (from..to).map(|s| (0..n).map(|i| feats(&x[s], i, w).iter().zip(&c).map(|(a, b)| a * b).sum()).collect()).collect() };
    let mut best = (f64::MIN, 1, 0.0);
    for w in [1usize, 2, 4] { for r in [1e-4, 1e-2, 0.1, 1.0] { let v = err(&op(w, r, 80, 80, 120), 80); if v > best.0 { best = (v, w, r); } } }
    let bs = err(&op(best.1, best.2, 120, 120, 180), 120);
    let bt = clock.elapsed().as_secs_f64(); let clock = Instant::now();
    let (m, v, _) = pca(&x[..120].to_vec(), 4);
    let z = project(&x, &m, &v);
    let run = |s: [f64; 3], t: usize, from: usize, to: usize| -> R<Rows> { let (lo, hi) = ranges(&z[..t].to_vec()); let st: Vec<Vec<C>> = z.iter().map(|r| encode(MAPS[s[0] as usize], 4, s[1], &scale(r, &lo, &hi))).collect::<R<_>>()?; let k: Rows = st[..t].iter().map(|a| st[..t].iter().map(|b| dot(a, b).norm2()).collect()).collect(); let a: Rows = (0..n).map(|i| ridge_solve(k.clone(), &y[..t].iter().map(|r| r[i]).collect::<Vec<_>>(), s[2] * 0.01)).collect(); Ok((from..to).map(|q| { let kx: Vec<f64> = st[..t].iter().map(|b| dot(b, &st[q]).norm2()).collect(); a.iter().map(|a| a.iter().zip(&kx).map(|(x, y)| x * y).sum()).collect() }).collect()) };
    let mut q = (f64::MIN, [0.0; 3]);
    for s in grid("quantum_kernel").into_iter().step_by(2) { let v = err(&run(s, 80, 80, 120)?, 80); if v > q.0 { q = (v, s); } }
    Ok((err(&run(q.1, 120, 120, 180)?, 120), bs, clock.elapsed().as_secs_f64(), bt, 6 * 80 * 79 / 2 + 120 * 119 / 2 + 120 * 60, 12))
}
fn verdict(ci: (f64, f64)) -> &'static str { if ci.1 < 0.0 { "the classical baseline is better" } else if ci.0 > 0.0 { "the quantum model scored higher on this synthetic task; a simulator result, not evidence of quantum advantage" } else { "no difference that these seeds can show; use the classical baseline" } }
fn ml_benchmark(a: &J) -> R {
    let name = a.s_or("case", "list");
    if name == "list" { return Ok(obj! {"cases" => J::Arr(TASKS.iter().map(|t| obj! {"case" => t.name, "row" => t.id, "baseline" => t.base, "metric" => t.metric, "limits" => t.partial}).collect())}); }
    let t = TASKS.iter().find(|t| t.name == name).ok_or_else(|| format!("unknown case '{name}'; use case 'list' to see them"))?;
    let seeds = a.u_max("seeds", 3, 10)?.max(2);
    let first = a.u_max("seed", 1, 1_000_000)? as u64;
    let r: Vec<_> = (0..seeds as u64).map(|s| one_seed(t, first + s)).collect::<R<_>>()?;
    let q: Vec<f64> = r.iter().map(|x| x.0).collect();
    let b: Vec<f64> = r.iter().map(|x| x.1).collect();
    let d: Vec<f64> = q.iter().zip(&b).map(|(a, b)| a - b).collect();
    let ci = interval95(&d);
    Ok(obj! {"case" => t.name, "metric" => t.metric, "higher_is_better" => true, "baseline" => t.base, "quantum_scores" => q.clone(), "baseline_scores" => b.clone(), "mean_quantum" => mean(&q), "mean_baseline" => mean(&b), "difference_interval95" => vec![ci.0, ci.1], "verdict" => verdict(ci),
        "tuning_attempts_each" => r[0].5, "seconds_quantum_simulated" => mean(&r.iter().map(|x| x.2).collect::<Vec<_>>()), "seconds_baseline" => mean(&r.iter().map(|x| x.3).collect::<Vec<_>>()), "kernel_circuits_per_seed" => r[0].4, "device_shots_at_1000_per_circuit" => r[0].4 * 1000,
        "data" => "synthetic, new for every seed; test rows are never used for tuning", "limits" => t.partial, "advantage_claim" => false})
}

// ── automatic model choice ──────────────────────────────────────────────────
const KINDS: [&str; 5] = ["linear", "boost", "rbf", "quantum_kernel", "circuit"];
fn check_table(a: &J) -> R<(Rows, Vec<f64>)> {
    let (x, y) = (a.rows("x")?, a.floats("y")?);
    if x.len() != y.len() { return Err(format!("{} rows but {} labels", x.len(), y.len())); }
    if x.len() < 12 || x.len() > 600 || x[0].is_empty() || x[0].len() > 8 { return Err("12 to 600 rows with 1 to 8 features".into()); }
    if let Some(i) = x.iter().position(|r| r.len() != x[0].len()) { return Err(format!("row {i} has {} features, the first has {}", x[i].len(), x[0].len())); }
    if x.iter().flatten().chain(&y).any(|v| !v.is_finite()) { return Err("every value must be a finite number".into()); }
    Ok((x, y))
}
fn split3(n: usize, seed: u64) -> [Vec<usize>; 3] { let mut o: Vec<usize> = (0..n).collect(); let mut r = Rng::new(seed); for i in (1..n).rev() { o.swap(i, r.below(i + 1)); } let (a, b) = (n * 6 / 10, n * 8 / 10); [o[..a].to_vec(), o[a..b].to_vec(), o[b..].to_vec()] }
fn auto_ml(a: &J) -> R {
    if a.s_or("action", "fit") == "predict" { let f = Fit::from(a.get("model").ok_or("'model' is required")?)?; return Ok(obj! {"predictions" => f.predict(&a.rows("x")?)?}); }
    let (x, y) = check_table(a)?;
    let class = y.iter().all(|v| *v == 0.0 || *v == 1.0);
    if class && (y.iter().sum::<f64>() < 3.0 || y.len() as f64 - y.iter().sum::<f64>() < 3.0) { return Err("each class needs at least 3 rows".into()); }
    let budget = a.u_max("budget_per_model", 4, 12)?.max(1);
    let want: Vec<String> = match a.get("models") { Some(J::Arr(v)) => v.iter().map(|k| k.as_str().filter(|k| KINDS.contains(k)).map(String::from).ok_or_else(|| format!("models are {}", KINDS.join(", ")))).collect::<R<_>>()?, _ => KINDS.iter().map(|s| s.to_string()).collect() };
    let [tr, va, te] = split3(x.len(), a.u_max("seed", 1, 1 << 30)? as u64);
    let sc = |p: &[f64], y: &[f64]| if class { hit_rate(p, y) + 0.01 * auc(p, y) } else { -rmse(p, y) };
    let mut trials = vec![];
    let mut out: Vec<(String, Fit, f64, f64)> = vec![];
    for k in &want { let t = Instant::now(); let (f, v, log) = tuned(k, budget, &x, &y, &tr, &va, class, &sc)?; trials.extend(log); out.push((k.clone(), f, v, t.elapsed().as_secs_f64())); }
    // a more complex model must beat a simpler one by a margin on validation rows
    let margin = if class { 1.0 / va.len() as f64 } else { 0.02 * (y.iter().map(|v| (v - mean(&y)).powi(2)).sum::<f64>() / y.len() as f64).sqrt() };
    let mut best = 0;
    for i in 1..out.len() { if out[i].2 > out[best].2 + margin { best = i; } }
    let reasons: Vec<J> = out.iter().enumerate().filter(|x| x.0 != best).map(|(_, o)| obj! {"model" => o.0.as_str(), "validation_score" => o.2, "why_not" => if o.2 > out[best].2 { "better by less than the margin that justifies a more complex model" } else { "lower validation score" }}).collect();
    let (tx, ty): (Rows, Vec<f64>) = (te.iter().map(|i| x[*i].clone()).collect(), te.iter().map(|i| y[*i]).collect());
    let p = out[best].1.predict(&tx)?;
    let j = out[best].1.json();
    let again = Fit::from(&J::parse(&j.to_string())?)?.predict(&tx)?;
    Ok(obj! {"task" => if class { "classification" } else { "regression" }, "chosen" => out[best].0.as_str(), "validation_score" => out[best].2, "test_score" => sc(&p, &ty), "test_metric" => if class { "accuracy plus 0.01·AUC" } else { "negative RMSE" }, "test_rows" => te.len(), "rejected" => J::Arr(reasons), "trials" => J::Arr(trials), "attempts_per_model" => budget, "model" => j, "parameters" => out[best].1.parameters(), "round_trip_identical" => again == p, "seconds" => J::Obj(out.iter().map(|o| (o.0.clone(), J::from(o.3))).collect()), "note" => "test rows were used once, after the choice was made"})
}

// ── like-for-like model studies ─────────────────────────────────────────────
struct Row { model: String, quantum: bool, scores: Vec<f64>, size: usize }
fn study(rows: Vec<Row>, metric: &str, seeds: usize, extra: Vec<(&str, J)>) -> J {
    let best = |q: bool| rows.iter().filter(|r| r.quantum == q).max_by(|a, b| mean(&a.scores).total_cmp(&mean(&b.scores)));
    let mut o = vec![("metric".to_string(), J::from(metric)), ("seeds".into(), J::from(seeds)), ("models".into(), J::Arr(rows.iter().map(|r| { let ci = interval95(&r.scores); obj! {"model" => r.model.as_str(), "quantum_circuit" => r.quantum, "mean" => mean(&r.scores), "interval95" => vec![ci.0, ci.1], "scores" => r.scores.clone(), "parameters" => r.size} }).collect()))];
    if let (Some(q), Some(b)) = (best(true), best(false)) { let d: Vec<f64> = q.scores.iter().zip(&b.scores).map(|(a, b)| a - b).collect(); let ci = interval95(&d); o.push(("difference_interval95".into(), J::from(vec![ci.0, ci.1]))); o.push(("verdict".into(), J::from(verdict(ci)))); }
    o.extend(extra.into_iter().map(|(k, v)| (k.to_string(), v)));
    o.push(("advantage_claim".into(), J::from(false)));
    J::Obj(o)
}
fn moons(n: usize, noise: f64, rng: &mut Rng) -> (Rows, Vec<f64>) { let mut x = vec![]; let mut y = vec![]; for i in 0..n { let t = PI * rng.f64(); let l = i % 2 == 0; let p = if l { (t.cos(), t.sin()) } else { (1.0 - t.cos(), 0.4 - t.sin()) }; x.push(vec![p.0 + noise * rng.normal(), p.1 + noise * rng.normal()]); y.push(f64::from(l)); } (x, y) }
/// Matrix-product classifier trained site by site with least squares.
fn mps_fit(x: &Rows, y: &[f64], bond: usize, sweeps: usize, seed: u64) -> Vec<Vec<f64>> {
    let d = x[0].len();
    let mut rng = Rng::new(seed);
    let dim = |k: usize| if k == 0 || k == d { 1 } else { bond };
    let mut t: Vec<Vec<f64>> = (0..d).map(|k| (0..dim(k) * 2 * dim(k + 1)).map(|_| 0.7 + 0.3 * rng.normal()).collect()).collect();
    for s in 0..sweeps { for k in 0..d { let k = if s % 2 == 0 { k } else { d - 1 - k }; let (l, r) = (dim(k), dim(k + 1)); let rows: Rows = x.iter().map(|x| { let (a, b) = (mps_side(&t, x, 0, k, bond), mps_right(&t, x, k + 1, bond)); let f = phi(x[k]); let mut o = Vec::with_capacity(l * 2 * r); for a in &a { for f in f { for b in &b { o.push(a * f * b); } } } o }).collect(); let z = rows.iter().flatten().map(|v| v * v).sum::<f64>() / rows.len() as f64; t[k] = least_squares(&rows, y, 1e-3 * z.max(1e-12)); let m = t[k].iter().map(|v| v * v).sum::<f64>().sqrt().max(1e-12); if k + 1 < d && s + 1 < sweeps { for v in t[k].iter_mut() { *v /= m / (2.0f64).sqrt(); } } } }
    t
}
fn phi(v: f64) -> [f64; 2] { [(PI * v / 2.0).cos(), (PI * v / 2.0).sin()] }
fn mps_side(t: &[Vec<f64>], x: &[f64], from: usize, to: usize, _b: usize) -> Vec<f64> { let mut v = vec![1.0]; for k in from..to { let r = t[k].len() / (2 * v.len()); let f = phi(x[k]); let mut w = vec![0.0; r]; for (a, va) in v.iter().enumerate() { for (s, fs) in f.iter().enumerate() { for (b, wb) in w.iter_mut().enumerate() { *wb += va * fs * t[k][(a * 2 + s) * r + b]; } } } v = w; } v }
fn mps_right(t: &[Vec<f64>], x: &[f64], from: usize, _b: usize) -> Vec<f64> { let mut v = vec![1.0]; for k in (from..t.len()).rev() { let r = v.len(); let l = t[k].len() / (2 * r); let f = phi(x[k]); let mut w = vec![0.0; l]; for (a, wa) in w.iter_mut().enumerate() { for (s, fs) in f.iter().enumerate() { for (b, vb) in v.iter().enumerate() { *wa += vb * fs * t[k][(a * 2 + s) * r + b]; } } } v = w; } v }
fn series(kind: usize, n: usize, rng: &mut Rng) -> Vec<f64> { let mut v = vec![0.4, 0.5]; while v.len() < n { let k = v.len(); let y = match kind { 0 => 0.5 + 0.35 * (k as f64 / 4.0).sin() * (k as f64 / 11.0).cos(), _ => 3.7 * v[k - 1] * (1.0 - v[k - 1]) * 0.6 + 0.4 * v[k - 2] }; v.push((y + 0.01 * rng.normal()).clamp(0.0, 1.0)); } v }
/// Reservoirs keep a running state; only the linear readout is trained, on the past.
fn reservoir(s: &[f64], cut: usize, quantum: bool, seed: u64) -> R<(Vec<f64>, usize)> {
    let mut rng = Rng::new(seed);
    let n = 4;
    let mut feats: Rows = vec![];
    if quantum {
        let ang: Vec<f64> = (0..12).map(|_| rng.range(0.3, 2.5)).collect();
        // the first qubit is refreshed with the new value, the rest carry memory
        let mut rho = sim::Density::new(n)?;
        for v in s { rho.channel(0, &[crate::num::Mat::real(2, 2, &[1.0, 0.0, 0.0, 0.0]), crate::num::Mat::real(2, 2, &[0.0, 1.0, 0.0, 0.0])]); let mut c = Circuit::new(n); c.r("ry", &[0], &[PI * v]); for q in 0..n { c.r("rx", &[q], &[ang[q]]).r("rz", &[q], &[ang[4 + q]]); } for q in 0..n { c.r("rzz", &[q, (q + 1) % n], &[ang[8 + q]]); } for q in 0..n { c.r("rx", &[q], &[ang[(q + 5) % 12]]); } for g in &c.ops { let (ctl, tg, m) = crate::circuit::resolve(g)?; rho.unitary(&ctl, &tg, &m); } let p = rho.probs(); let z = |mask: usize| p.iter().enumerate().map(|(i, v)| if (i & mask).count_ones() % 2 == 1 { -v } else { *v }).sum::<f64>(); let mut f: Vec<f64> = (0..n).map(|q| z(1 << q)).collect(); for a in 0..n { for b in 0..a { f.push(z(1 << a | 1 << b)); } } f.push(1.0); feats.push(f); }
    } else { let k = 10; let w: Rows = (0..k).map(|_| (0..k).map(|_| rng.normal() * 0.25).collect()).collect(); let inp: Vec<f64> = (0..k).map(|_| rng.normal()).collect(); let mut h = vec![0.0; k]; for v in s { h = (0..k).map(|i| (inp[i] * v + w[i].iter().zip(&h).map(|(a, b)| a * b).sum::<f64>()).tanh()).collect(); feats.push(h.iter().copied().chain([1.0]).collect()); } }
    let w = least_squares(&feats[5..cut - 1].to_vec(), &s[6..cut], 1e-5);
    Ok(((cut - 1..s.len() - 1).map(|t| feats[t].iter().zip(&w).map(|(a, b)| a * b).sum()).collect(), w.len()))
}
fn qml_study(a: &J) -> R {
    let kind = a.s_or("study", "encoding");
    let seeds = a.u_max("seeds", 3, 10)?.max(2);
    let first = a.u_max("seed", 1, 1_000_000)? as u64;
    let acc = |p: &[f64], y: &[f64]| hit_rate(p, y);
    let get = |x: &Rows, y: &[f64], ix: &[usize]| -> (Rows, Vec<f64>) { (ix.iter().map(|i| x[*i].clone()).collect(), ix.iter().map(|i| y[*i]).collect()) };
    let mut rows: Vec<Row> = vec![];
    let mut add = |m: &str, q: bool, s: f64, size: usize| match rows.iter_mut().find(|r| r.model == m) { Some(r) => r.scores.push(s), None => rows.push(Row { model: m.into(), quantum: q, scores: vec![s], size }) };
    let mut extra = vec![];
    let mut metric = "test accuracy";
    match kind {
        // the same rows and split; only the way data enter the circuit changes
        "encoding" => {
            let mut cost = vec![];
            for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let (x, y) = moons(110, 0.18, &mut rng); let x: Rows = x.into_iter().map(|r| vec![r[0], r[1], r[0] * r[1], rng.f64()]).collect(); let [tr, va, te] = split3(110, first + s); let (tx, ty) = get(&x, &y, &te);
                for (k, map) in MAPS.iter().enumerate().take(4) { let mut b = (f64::MIN, [0.0; 3]); let (ax, ay) = get(&x, &y, &tr); let (vx, vy) = get(&x, &y, &va); for sc in [0.25, 0.5, 1.0] { for l in [0.05, 0.5] { let v = acc(&fit("quantum_kernel", [k as f64, sc, l], &ax, &ay, true)?.predict(&vx)?, &vy); if v > b.0 { b = (v, [k as f64, sc, l]); } } } let f = fit("quantum_kernel", b.1, &ax, &ay, true)?; add(map, true, acc(&f.predict(&tx)?, &ty), f.parameters());
                    if s == 0 { let n = width(4, map); let mut c = Circuit::new(n); if *map == "amplitude" { c = crate::compile::prepare(&encode(map, n, 1.0, &scale(&x[0], &[-1.5; 4], &[2.5; 4]))?)?; } else { feature_map(map, &[0.3, 1.9, 0.7, 2.2], 1, &mut c)?; } let prim = crate::compile::translate(&c, "u")?; let circuits = ax.len() * (ax.len() - 1) / 2 + ax.len() * te.len(); cost.push(obj! {"encoding" => *map, "qubits" => n, "preparation_gates" => prim.ops.len(), "preparation_cx" => prim.ops.iter().filter(|g| g.name == "cx").count(), "depth" => prim.depth(), "gates_per_kernel_circuit" => 2 * prim.ops.len(), "kernel_circuits" => circuits, "shots_for_error_0_02" => circuits * 2500, "classical_scaling_operations" => 2 * 4 * 110, "classical_solve_operations" => ax.len().pow(3) / 3, "keeps_real_values" => *map != "basis"}); } }
                let (f, _, _) = tuned("rbf", 6, &x, &y, &tr, &va, true, &acc)?; add("rbf kernel", false, acc(&f.predict(&tx)?, &ty), f.parameters()); }
            extra.push(("costs", J::Arr(cost)));
        }
        "tensor" => { for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let x: Rows = (0..260).map(|_| (0..6).map(|_| rng.f64()).collect()).collect(); let y: Vec<f64> = x.iter().map(|r| f64::from((r[0] - 0.5) * (r[3] - 0.5) + 0.3 * (r[5] - 0.5) + 0.02 * rng.normal() > 0.0)).collect(); let [tr, va, te] = split3(260, first + s); let ((ax, ay), (vx, vy), (tx, ty)) = (get(&x, &y, &tr), get(&x, &y, &va), get(&x, &y, &te)); let pr = |t: &Vec<Vec<f64>>, x: &Rows| x.iter().map(|r| mps_side(t, r, 0, 6, 0)[0]).collect::<Vec<_>>(); let mut b: Option<(f64, Vec<Vec<f64>>)> = None; for bond in [1usize, 2, 3, 4] { let t = mps_fit(&ax, &ay, bond, 5, s + 1); let v = acc(&pr(&t, &vx), &vy); if b.as_ref().is_none_or(|b| v > b.0) { b = Some((v, t)); } } let t = b.ok_or("no bond")?.1; add("matrix product classifier (runs on a classical computer)", false, acc(&pr(&t, &tx), &ty), t.iter().map(Vec::len).sum()); for k in ["linear", "boost"] { let (f, _, _) = tuned(k, 4, &x, &y, &tr, &va, true, &acc)?; add(k, false, acc(&f.predict(&tx)?, &ty), f.parameters()); } }
            extra.push(("label", J::from("quantum-inspired: tensor networks computed classically; no quantum circuit or device is involved"))); }
        "timeseries" => { metric = "negative one-step RMSE on later values"; for s in 0..seeds as u64 { let v = series(s as usize % 2, 160, &mut Rng::new(first + s)); let cut = 110; let truth = &v[cut..]; let lag: Rows = (5..160).map(|t| v[t - 5..t].iter().copied().chain([1.0]).collect()).collect(); let w = least_squares(&lag[..cut - 5].to_vec(), &v[5..cut], 1e-6); let ar: Vec<f64> = lag[cut - 5..].iter().map(|r| r.iter().zip(&w).map(|(a, b)| a * b).sum()).collect(); add("linear autoregression", false, -rmse(&ar, truth), 6); add("repeat last value", false, -rmse(&v[cut - 1..159], truth), 0); let (p, n) = reservoir(&v, cut, false, 7 + s)?; add("classical recurrent reservoir", false, -rmse(&p, truth), n); let (p, n) = reservoir(&v, cut, true, 7 + s)?; add("quantum reservoir", true, -rmse(&p, truth), n); } extra.push(("split", J::from("the first 110 values train the readout; every forecast uses earlier values only"))); }
        "graph" => { for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let mut g: Vec<(Vec<(usize, usize)>, f64)> = vec![]; for i in 0..90 { let l = i % 2 == 0; let n = 5; let mut e = vec![]; if l { for a in 0..n { e.push((a, (a + 1) % n)); } } else { for a in 1..n { e.push((0, a)); } e.push((1, 2)); } let (a, b) = (rng.below(n), rng.below(n)); if a != b && rng.chance(0.4) && !e.contains(&(a, b)) && !e.contains(&(b, a)) { e.push((a, b)); } g.push((e, f64::from(l))); }
                let y: Vec<f64> = g.iter().map(|x| x.1).collect(); let [tr, va, te] = split3(90, first + s); let deg = |e: &[(usize, usize)]| { let mut d = vec![0usize; 5]; for (a, b) in e { d[*a] += 1; d[*b] += 1; } d };
                // graph state evolution: node readouts are pooled, so node order does not matter
                let q: Rows = g.iter().map(|(e, _)| { let mut c = Circuit::new(5); for i in 0..5 { c.g("h", &[i]); } for l in 0..2 { for (a, b) in e { c.r("rzz", &[*a, *b], &[0.7 + 0.3 * l as f64]); } for i in 0..5 { c.r("rx", &[i], &[0.9]); } } let v = sim::statevector(&c)?; let zz = |m: usize| v.iter().enumerate().map(|(i, z)| z.norm2() * if (i & m).count_ones() % 2 == 1 { -1.0 } else { 1.0 }).sum::<f64>(); let one: Vec<f64> = (0..5).map(|i| zz(1 << i)).collect(); let e2: Vec<f64> = e.iter().map(|(a, b)| zz(1 << a | 1 << b)).collect(); Ok(vec![mean(&one), one.iter().map(|v| v * v).sum::<f64>(), mean(&e2), e2.iter().copied().fold(f64::MIN, f64::max)]) }).collect::<R<_>>()?;
                let gnn: Rows = g.iter().map(|(e, _)| { let mut h: Vec<f64> = deg(e).iter().map(|d| *d as f64).collect(); let mut f = vec![]; for _ in 0..2 { let mut n = h.clone(); for (a, b) in e { n[*a] += 0.5 * h[*b]; n[*b] += 0.5 * h[*a]; } h = n.iter().map(|v| (v * 0.3).tanh()).collect(); f.push(mean(&h)); f.push(h.iter().map(|v| v * v).sum()); } f }).collect();
                let wl: Rows = g.iter().map(|(e, _)| { let d = deg(e); let mut f = vec![0.0; 8]; for v in &d { f[(*v).min(4)] += 1.0; } for (a, b) in e { f[5 + (d[*a] + d[*b]).saturating_sub(4).min(2)] += 1.0; } f }).collect();
                for (n, z, qm, k) in [("quantum graph features, linear head", &q, true, "linear"), ("message passing, linear head", &gnn, false, "linear"), ("degree-pattern graph kernel", &wl, false, "rbf")] { let (f, _, _) = tuned(k, 6, z, &y, &tr, &va, true, &acc)?; let (tx, ty) = get(z, &y, &te); add(n, qm, acc(&f.predict(&tx)?, &ty), f.parameters()); } } }
        "convolution" => { for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let (x, y): (Rows, Vec<f64>) = (0..64).map(|i| { let l = i % 2 == 0; let p = rng.below(3); let v: Vec<f64> = (0..4).map(|k| (if l { if k == p || k == p + 1 { 1.0 } else { 0.0 } } else if k == p % 4 || k == (p + 2) % 4 { 1.0 } else { 0.0 }) + 0.15 * rng.normal()).collect(); (v, if l { 1.0 } else { -1.0 }) }).unzip(); let r = crate::call("quantum_model", &obj! {"model" => "qcnn", "x" => J::Arr(x.iter().map(|r| J::from(r.clone())).collect()), "y" => y.clone(), "iterations" => a.u_max("iterations", 30, 200)?, "seed" => s as usize + 1})?; let tr = r.floats("loss_trace")?; add("quantum convolutional network", true, r.f("test_accuracy")?, r.arr("parameters")?.len()); if s == 0 { extra.push(("trainability", obj! {"loss_first" => tr[0], "loss_last" => tr[tr.len() - 1]})); }
                // matched classical network: three pairwise filters of width two, max pooling, one output
                let cut = 48; let t: Vec<f64> = y.iter().map(|v| f64::from(*v > 0.0)).collect(); let feat = |r: &Vec<f64>| -> Vec<f64> { let m = |f: &dyn Fn(f64, f64) -> f64| (0..3).map(|k| f(r[k], r[k + 1])).fold(f64::MIN, f64::max); vec![m(&|a, b| (a + b - 1.0).max(0.0)), m(&|a, b| (a - b).max(0.0)), m(&|a, b| (b - a).max(0.0))] }; let z: Rows = x.iter().map(feat).collect(); let f = fit("linear", [0.1, 0.0, 0.0], &z[..cut].to_vec(), &t[..cut], true)?; add("classical convolution, fixed filters and trained head", false, acc(&f.predict(&z[cut..].to_vec())?, &t[cut..]), f.parameters()); } }
        "ensemble" => { for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let (x, y) = moons(110, 0.25, &mut rng); let [mut tr, va, te] = split3(110, first + s); tr.extend(&va); let ((ax, ay), (tx, ty)) = (get(&x, &y, &tr), get(&x, &y, &te)); let mut sum = vec![0.0; te.len()]; let sets = [[1.0, 0.12, 1.0], [1.0, 0.12, 2.0], [1.0, 0.12, 3.0]]; let mut each = vec![]; for (k, set) in sets.iter().enumerate() { let n = ax.len(); let ix: Vec<usize> = (0..n).map(|_| rng.below(n)).collect(); let (bx, by) = get(&ax, &ay, &ix); let p = fit("circuit", *set, &bx, &by, true)?.predict(&tx)?; for (a, b) in sum.iter_mut().zip(&p) { *a += b / 3.0; } each.push(acc(&p, &ty)); add(&format!("member {}", k + 1), true, each[k], 4); } add("average of three members", true, acc(&sum, &ty), 12); add("one circuit with the whole budget", true, acc(&fit("circuit", [3.0, 0.12, 1.0], &ax, &ay, true)?.predict(&tx)?, &ty), 12); let f = fit("linear", [0.1, 0.0, 0.0], &ax, &ay, true)?; add("logistic regression", false, acc(&f.predict(&tx)?, &ty), 3); } extra.push(("budget", J::from("three one-layer circuits together use as many parameters and gradient steps per layer as the single three-layer circuit"))); }
        "transfer" => { for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let (sx, sy) = moons(80, 0.15, &mut rng); let (x, y) = moons(70, 0.2, &mut rng); let x: Rows = x.iter().map(|r| vec![0.9 * r[0] - 0.2 * r[1], 0.2 * r[0] + 0.9 * r[1]]).collect(); let [tr, _, te] = split3(70, first + s); let few = &tr[..14]; let ((ax, ay), (tx, ty)) = (get(&x, &y, few), get(&x, &y, &te));
                let src = fit("circuit", [2.0, 0.12, 1.0], &sx, &sy, true)?; let Model::Circuit { n, layers, p, .. } = &src.m else { return Err("no circuit".into()) };
                let feats = |p: &[f64], x: &Rows| -> R<Rows> { x.iter().map(|r| { let v = sim::statevector(&reupload(*n, *layers, p, &scale(r, &src.lo, &src.hi)).0)?; Ok((0..*n).flat_map(|q| [Pauli { x: 0, z: 1 << q, coef: 1.0 }, Pauli { x: 1 << q, z: 0, coef: 1.0 }]).map(|h| h.expect(&v)).collect()) }).collect() };
                let head = |f: &dyn Fn(&Rows) -> R<Rows>| -> R<f64> { let m = fit("linear", [0.05, 0.0, 0.0], &f(&ax)?, &ay, true)?; Ok(acc(&m.predict(&f(&tx)?)?, &ty)) };
                add("trained quantum features, new linear head", true, head(&|x| feats(p, x))?, 5); let mut r2 = Rng::new(s + 50); let rp: Vec<f64> = p.iter().map(|_| r2.range(-3.0, 3.0)).collect(); add("ablation: untrained quantum features, same head", true, head(&|x| feats(&rp, x))?, 5);
                // classical counterpart: features from boosted trees trained on the source rows
                let b = fit("rbf", [2.0, 0.1, 0.0], &sx, &sy, true)?; let l = fit("linear", [0.1, 0.0, 0.0], &sx, &sy, true)?; add("trained classical features, new linear head", false, head(&|x| { let (p, q) = (b.predict(x)?, l.predict(x)?); Ok(x.iter().enumerate().map(|(i, r)| vec![p[i], q[i], r[0], r[1]]).collect()) })?, 5); add("linear head on raw inputs", false, head(&|x| Ok(x.clone()))?, 3); } extra.push(("budget", J::from("14 labelled target rows and one linear head for every model"))); }
        "generative" => { metric = "negative total variation to the true distribution"; for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let w: Vec<f64> = (0..8).map(|i| ((i as f64 - 2.0).powi(2) / -3.0).exp() + 0.7 * ((i as f64 - 6.0).powi(2) / -0.8).exp() + 0.02).collect(); let z: f64 = w.iter().sum(); let p: Vec<f64> = w.iter().map(|v| v / z).collect(); let n = 400; let mut c = vec![0.0; 8]; for (i, k) in sim::draw(&p, n, &mut rng) { c[i] = k as f64 / n as f64; } let tv = |q: &[f64]| -0.5 * q.iter().zip(&p).map(|(a, b)| (a - b).abs()).sum::<f64>();
                let (nq, l) = (3, 4); let mk = |t: &[f64]| { let mut c = Circuit::new(nq); for k in 0..l { for q in 0..nq { c.r("ry", &[q], &[t[k * nq + q]]); } if k + 1 < l { for q in 0..nq { c.g("cx", &[q, (q + 1) % nq]); } } } c }; let probs = |t: &[f64]| sim::statevector(&mk(t)).map(|v| v.iter().map(|z| z.norm2()).collect::<Vec<_>>()).unwrap_or_default(); let loss = |t: &[f64]| probs(t).iter().zip(&c).map(|(a, b)| if *b > 0.0 { b * (b / a.max(1e-9)).ln() } else { 0.0 }).sum::<f64>(); let grad = |t: &[f64]| -> Vec<f64> { let q = probs(t); (0..t.len()).map(|k| { let mut u = t.to_vec(); u[k] += PI / 2.0; let a = probs(&u); u[k] -= PI; let b = probs(&u); (0..8).map(|i| -c[i] / q[i].max(1e-9) * (a[i] - b[i]) / 2.0).sum() }).collect() };
                let mut best: Option<(f64, Vec<f64>)> = None; for r in 0..3 { let x0: Vec<f64> = (0..nq * l).map(|_| rng.range(0.2, 1.8)).collect(); let t = crate::algo::minimize(&loss, Some(&grad), &x0, "adam", 80, 0.08, r)?; if best.as_ref().is_none_or(|b| t.value < b.0) { best = Some((t.value, t.x)); } } let q = probs(&best.ok_or("no run")?.1); add("Born machine, 12 angles", true, tv(&q), 12);
                add("smoothed histogram, 7 numbers", false, tv(&c.iter().map(|v| (v * n as f64 + 1.0) / (n as f64 + 8.0)).collect::<Vec<_>>()), 7);
                let mut m = [(1.5, 1.0, 0.5), (5.0, 1.0, 0.5)]; let dens = |m: &[(f64, f64, f64); 2]| { let v: Vec<f64> = (0..8).map(|i| m.iter().map(|g| g.2 / g.1 * (-(i as f64 - g.0).powi(2) / (2.0 * g.1 * g.1)).exp()).sum::<f64>()).collect(); let z: f64 = v.iter().sum(); v.into_iter().map(|x| x / z).collect::<Vec<_>>() }; for _ in 0..60 { let mut st = [[1e-9; 3]; 2]; for (i, w) in c.iter().enumerate() { let r: Vec<f64> = m.iter().map(|g| g.2 / g.1 * (-(i as f64 - g.0).powi(2) / (2.0 * g.1 * g.1)).exp()).collect(); let z: f64 = r.iter().sum::<f64>().max(1e-300); for k in 0..2 { let g = w * r[k] / z; st[k][0] += g; st[k][1] += g * i as f64; st[k][2] += g * (i * i) as f64; } } for k in 0..2 { let u = st[k][1] / st[k][0]; m[k] = (u, (st[k][2] / st[k][0] - u * u).max(0.05).sqrt(), st[k][0]); } } add("two-Gaussian mixture, 5 numbers", false, tv(&dens(&m)), 5); if s == 0 { let kl = |q: &[f64]| p.iter().zip(q).map(|(a, b)| a * (a / b.max(1e-12)).ln()).sum::<f64>(); extra.push(("first_seed", obj! {"target" => p.clone(), "born_machine" => q.clone(), "kl_born_machine" => kl(&q)})); } } }
        "anomaly" => { metric = "average precision"; let mut fp = vec![]; for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let (x, y, [tr, va, te]) = table("network_anomaly", &mut rng); let (ax, _) = get(&x, &y, &tr); let (vx, vy) = get(&x, &y, &va); let (tx, ty) = get(&x, &y, &te); let mut b = (f64::MIN, [0.0; 3]); for g in grid("quantum_kernel").into_iter().take(6) { let v = average_precision(&kernel_novelty(&ax, &vx, g)?, &vy); if v > b.0 { b = (v, g); } } let p = kernel_novelty(&ax, &tx, b.1)?; add("quantum kernel novelty", true, average_precision(&p, &ty), 80); fp.push(1.0 - recall_at_fpr(&p, &ty, 0.05)); let f = isolation(&ax, &tx, 100, 64, s + 1); add("isolation forest", false, average_precision(&f, &ty), 100); let mut b = (f64::MIN, 1); for k in 1..4 { let (m, v, _) = pca(&ax, k); let e = |x: &Rows| -> Vec<f64> { project(x, &m, &v).iter().zip(x).map(|(z, r)| (0..r.len()).map(|j| (r[j] - m[j] - z.iter().zip(&v).map(|(a, v)| a * v[j]).sum::<f64>()).powi(2)).sum()).collect() }; let q = average_precision(&e(&vx), &vy); if q > b.0 { b = (q, k); } } let (m, v, _) = pca(&ax, b.1); let e: Vec<f64> = project(&tx, &m, &v).iter().zip(&tx).map(|(z, r)| (0..r.len()).map(|j| (r[j] - m[j] - z.iter().zip(&v).map(|(a, v)| a * v[j]).sum::<f64>()).powi(2)).sum()).collect(); add("linear autoencoder", false, average_precision(&e, &ty), 4 * b.1 + 4); } extra.push(("quantum_missed_at_5_percent_false_positives", J::from(fp))); }
        "clustering" => { metric = "adjusted agreement with the true groups"; let mut sil = vec![]; let mut last: Vec<Vec<usize>> = vec![]; let (x, y) = { let mut rng = Rng::new(first); let mut x = vec![]; let mut y = vec![]; for i in 0..60 { let t = 6.28 * rng.f64(); let r = if i % 2 == 0 { 0.4 } else { 1.6 }; x.push(vec![r * t.cos() + 0.1 * rng.normal(), r * t.sin() + 0.1 * rng.normal()]); y.push((i % 2) as f64); } (x, y) }; let (lo, hi) = ranges(&x); let z: Rows = x.iter().map(|r| scale(r, &lo, &hi)).collect(); let st: Vec<Vec<C>> = z.iter().map(|r| encode("zz", 2, 0.5, r)).collect::<R<_>>()?; let qk: Rows = st.iter().map(|a| st.iter().map(|b| dot(a, b).norm2()).collect()).collect(); let rk: Rows = z.iter().map(|a| z.iter().map(|b| rbf(a, b, 12.0)).collect()).collect(); let lk: Rows = z.iter().map(|a| z.iter().map(|b| a.iter().zip(b).map(|(x, y)| x * y).sum()).collect()).collect();
            for s in 0..seeds as u64 { for (n, k, q) in [("quantum kernel k-means", &qk, true), ("rbf kernel k-means", &rk, false), ("k-means", &lk, false)] { let c = kernel_kmeans(k, first + s); let same = c.iter().zip(&y).filter(|(a, b)| **a as f64 == **b).count() as f64 / 60.0; add(n, q, 2.0 * same.max(1.0 - same) - 1.0, 60); if q { sil.push(silhouette(k, &c)); last.push(c); } } } let agree = last.windows(2).map(|w| { let s = w[0].iter().zip(&w[1]).filter(|(a, b)| a == b).count() as f64 / 60.0; s.max(1.0 - s) }).fold(1.0, f64::min); extra.push(("quantum_silhouette", J::from(sil))); extra.push(("quantum_stability_across_seeds", J::from(agree))); }
        "reinforcement" => { metric = "return after training"; for s in 0..seeds { let r = crate::call("reinforcement", &obj! {"length" => 5usize, "episodes" => a.u_max("iterations", 200, 2000)?, "seed" => s + 1})?; add("variational policy", true, r.f("final_return")?, r.arr("parameters")?.len()); let mut rng = Rng::new(s as u64 + 1); let mut q = [[0.0f64; 2]; 5]; for e in 0..a.u_max("iterations", 200, 2000)? { let mut at = 0usize; for _ in 0..20 { let act = if rng.chance(0.3 * (1.0 - e as f64 / 2000.0)) { rng.below(2) } else { usize::from(q[at][1] >= q[at][0]) }; let n = if act == 1 { at + 1 } else { at.saturating_sub(1) }; let (rew, end) = if n >= 5 { (1.0, true) } else { (-0.01, false) }; q[at][act] += 0.2 * (rew + if end { 0.0 } else { 0.95 * q[n][0].max(q[n][1]) } - q[at][act]); if end { break; } at = n; } } let steps = { let mut at = 0; let mut k = 0; while at < 5 && k < 20 { at = if q[at][1] >= q[at][0] { at + 1 } else { at.saturating_sub(1) }; k += 1; } if at >= 5 { 1.0 - 0.01 * (k - 1) as f64 } else { -0.2 } }; add("tabular Q-learning", false, steps, 10); } extra.push(("sample_complexity", obj! {"episodes_each" => a.u_max("iterations", 200, 2000)?})); extra.push(("caveat", J::from("the two learners use their own reward bookkeeping; compare the ranking, not the third decimal"))); }
        "gan" => { metric = "negative total variation to the target"; for s in 0..seeds { let t = [0.4, 0.1, 0.1, 0.4]; let r = crate::call("generative", &obj! {"model" => "qgan", "target" => t.to_vec(), "iterations" => a.u_max("iterations", 150, 1000)?, "seed" => s + 1})?; let q = r.floats("distribution")?; add("quantum generator", true, -r.f("total_variation")?, 4); extra.retain(|x| x.0 != "distinct_outcomes_last_seed"); extra.push(("distinct_outcomes_last_seed", J::from(q.iter().filter(|p| **p > 0.02).count()))); let mut rng = Rng::new(first + s as u64); let mut c = [1.0; 4]; for (i, k) in sim::draw(&t, 150, &mut rng) { c[i] += k as f64; } let z: f64 = c.iter().sum(); add("counting model from 150 samples", false, -0.5 * c.iter().zip(&t).map(|(a, b)| (a / z - b).abs()).sum::<f64>(), 3); } }
        "compression" => { metric = "mean fidelity after compression to half the qubits"; for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let (a0, b0) = (rng.range(0.3, 1.2), rng.range(0.3, 1.2)); let st: Vec<Vec<C>> = (0..30).map(|_| { let t = rng.range(0.0, 3.0); let mut c = Circuit::new(2); c.r("ry", &[0], &[t]).g("cx", &[0, 1]).r("ry", &[1], &[a0]).r("ry", &[0], &[b0 + 0.3 * t]); sim::statevector(&c) }).collect::<R<_>>()?; let (tr, te) = st.split_at(20);
                // principal subspace of the training states: the best possible linear compression
                let mut rho = crate::num::Mat::zeros(4, 4); for v in tr { rho = rho.add(&crate::num::outer(v, v)); } let (_, u) = crate::num::eigh(&rho); let best = mean(&te.iter().map(|v| (2..4).map(|k| dot(&(0..4).map(|i| u.at(i, k)).collect::<Vec<_>>(), v).norm2()).sum::<f64>()).collect::<Vec<_>>());
                let enc = |t: &[f64], v: &[C]| -> f64 { let mut c = Circuit::new(2); for l in 0..2 { for q in 0..2 { c.r("ry", &[q], &[t[4 * l + 2 * q]]).r("rz", &[q], &[t[4 * l + 2 * q + 1]]); } c.g("cx", &[0, 1]); } c.r("ry", &[0], &[t[8]]).r("ry", &[1], &[t[9]]); let mut v = v.to_vec(); for g in &c.ops { let _ = sim::apply_gate(&mut v, g); } v.iter().enumerate().filter(|x| x.0 & 2 == 0).map(|x| x.1.norm2()).sum() }; let loss = |t: &[f64]| 1.0 - mean(&tr.iter().map(|v| enc(t, v)).collect::<Vec<_>>()); let mut b: Option<(f64, Vec<f64>)> = None; for r in 0..3 { let x0: Vec<f64> = (0..10).map(|_| rng.range(-1.5, 1.5)).collect(); let t = crate::algo::minimize(&loss, None, &x0, "adam", 90, 0.12, r)?; if b.as_ref().is_none_or(|b| t.value < b.0) { b = Some((t.value, t.x)); } } let t = b.ok_or("no run")?.1; add("quantum autoencoder", true, mean(&te.iter().map(|v| enc(&t, v)).collect::<Vec<_>>()), 10); add("principal subspace (classical, needs the full states)", false, best, 8); } extra.push(("resources", obj! {"qubits_in" => 2usize, "qubits_kept" => 1usize, "encoder_cx" => 2usize})); }
        "boltzmann" => { metric = "negative KL divergence"; for s in 0..seeds { let r = crate::call("generative", &obj! {"model" => "boltzmann", "target" => vec![0.45, 0.05, 0.1, 0.4], "iterations" => a.u_max("iterations", 80, 1000)?, "seed" => s + 1})?; add("quantum Boltzmann machine", true, -r.f("kl_divergence")?, 5); let t = [0.45, 0.05, 0.1, 0.4]; let mut w = [0.0f64; 3]; let mut kl = 0.0; for _ in 0..2000 { let e: Vec<f64> = (0..4).map(|i: usize| { let (a, b) = (1.0 - 2.0 * (i & 1) as f64, 1.0 - 2.0 * (i >> 1) as f64); (w[0] * a + w[1] * b + w[2] * a * b).exp() }).collect(); let z: f64 = e.iter().sum(); kl = t.iter().zip(&e).map(|(p, q): (&f64, &f64)| p * (p / (q / z)).ln()).sum(); for (i, (p, q)) in t.iter().zip(&e).enumerate() { let (a, b) = (1.0 - 2.0 * (i & 1) as f64, 1.0 - 2.0 * (i >> 1) as f64); for (k, f) in [a, b, a * b].iter().enumerate() { w[k] += 0.2 * (p - q / z) * f; } } } add("classical Ising model, exact gradient", false, -kl, 3); } }
        "noise" => { metric = "negative energy error on the calibrated noisy device"; let cal = a.f_or("depolarizing", 0.03)?; if !(0.0..0.5).contains(&cal) { return Err("'depolarizing' is between 0 and 0.5".into()); } let h = sim::observable(&J::parse(r#"[["ZZ",-1],["XI",-0.6],["IX",-0.6]]"#)?, 2)?; let e0 = crate::num::eigh(&sim::h_matrix(&h, 2)).0[0]; let mk = |t: &[f64]| { let mut c = Circuit::new(2); for l in 0..2 { c.r("ry", &[0], &[t[2 * l]]).r("ry", &[1], &[t[2 * l + 1]]); if l == 0 { c.g("cx", &[0, 1]); } } c }; let dev = |p: f64| -> R<sim::Noise> { sim::Noise::from_json(Some(&J::parse(&format!(r#"{{"depolarizing":{p}}}"#))?)) }; let en = |t: &[f64], p: f64| -> f64 { dev(p).and_then(|n| sim::Density::run(&mk(t), &n)).map(|d| d.matrix().mul(&sim::h_matrix(&h, 2)).trace().re).unwrap_or(9.0) }; let mut ideal = vec![]; for s in 0..seeds as u64 { let mut rng = Rng::new(first + s); let x0: Vec<f64> = (0..4).map(|_| rng.range(-0.5, 0.5)).collect(); let a = crate::algo::minimize(&|t| en(t, 0.0), None, &x0, "adam", 40, 0.15, s)?.x; let b = crate::algo::minimize(&|t| en(t, cal), None, &x0, "adam", 40, 0.15, s)?.x; let held = cal * (1.0 + 0.3 * rng.normal().clamp(-2.0, 2.0)); add("trained without noise", true, e0 - en(&a, held), 4); add("trained with the calibrated noise", true, e0 - en(&b, held), 4); ideal.push(J::from(vec![en(&a, 0.0) - e0, en(&b, 0.0) - e0])); } extra.push(("calibration", obj! {"depolarizing_per_gate" => cal, "version" => sha256(format!("depolarizing={cal}").as_bytes())[..12].to_string(), "held_out" => "tested at error rates drawn around the calibration, not at the training value"})); extra.push(("ideal_error_without_and_with", J::Arr(ideal))); }
        o => return Err(format!("unknown study '{o}'; studies: encoding, tensor, timeseries, graph, convolution, ensemble, transfer, generative, anomaly, clustering, reinforcement, gan, compression, boltzmann, noise")),
    }
    Ok(study(rows, metric, seeds, extra))
}
fn kernel_kmeans(k: &Rows, seed: u64) -> Vec<usize> { let n = k.len(); let mut rng = Rng::new(seed); let mut best = (f64::MAX, vec![0; n]); for _ in 0..4 { let mut c: Vec<usize> = (0..n).map(|_| rng.below(2)).collect(); let mut cost = 0.0; for _ in 0..40 { let mut size = [0.0f64; 2]; for v in &c { size[*v] += 1.0; } let within: Vec<f64> = (0..2).map(|g| (0..n).filter(|i| c[*i] == g).map(|i| (0..n).filter(|j| c[*j] == g).map(|j| k[i][j]).sum::<f64>()).sum::<f64>() / (size[g] * size[g]).max(1e-9)).collect(); cost = 0.0; let next: Vec<usize> = (0..n).map(|i| { let d: Vec<f64> = (0..2).map(|g| if size[g] == 0.0 { f64::MAX } else { k[i][i] - 2.0 * (0..n).filter(|j| c[*j] == g).map(|j| k[i][j]).sum::<f64>() / size[g] + within[g] }).collect(); cost += d[0].min(d[1]); usize::from(d[1] < d[0]) }).collect(); if next == c { break; } c = next; } if cost < best.0 { best = (cost, c); } } best.1 }
fn silhouette(k: &Rows, c: &[usize]) -> f64 { let n = c.len(); let d = |i: usize, j: usize| (k[i][i] + k[j][j] - 2.0 * k[i][j]).max(0.0).sqrt(); mean(&(0..n).map(|i| { let m = |g: usize| { let v: Vec<f64> = (0..n).filter(|j| *j != i && c[*j] == g).map(|j| d(i, j)).collect(); if v.is_empty() { 0.0 } else { mean(&v) } }; let (a, b) = (m(c[i]), m(1 - c[i])); (b - a) / a.max(b).max(1e-12) }).collect::<Vec<_>>()) }

// ── contracts, reduction, fairness, streaming, evaluation gate ──────────────
fn ml_contract(a: &J) -> R {
    let mut bad = vec![];
    let task = a.s_or("task", "classification");
    if !["classification", "regression", "forecast"].contains(&task) { return Err("'task' is classification, regression or forecast".into()); }
    let x = a.arr("x")?;
    let y = a.arr("y")?;
    let names: Vec<String> = a.get("features").and_then(J::as_arr).map(|v| v.iter().filter_map(J::as_str).map(String::from).collect()).unwrap_or_default();
    if x.len() != y.len() { bad.push(format!("{} rows but {} labels", x.len(), y.len())); }
    let d = x.first().and_then(J::as_arr).map_or(0, <[_]>::len);
    if d == 0 || x.len() < 4 { return Err("at least 4 rows with features are needed".into()); }
    if !names.is_empty() && names.len() != d { bad.push(format!("{} feature names for {d} columns", names.len())); }
    let mut miss = vec![0usize; d];
    for (i, r) in x.iter().enumerate() { let r = r.as_arr().unwrap_or(&[]); if r.len() != d { bad.push(format!("row {i} has {} values instead of {d}", r.len())); continue; } for (k, v) in r.iter().enumerate() { match v { J::Null => miss[k] += 1, J::Num(z) if z.is_finite() => {} _ => bad.push(format!("row {i}, column {k} is not a number")) } } }
    let lab: Vec<f64> = y.iter().filter_map(J::as_f64).collect();
    if lab.len() != y.len() { bad.push("every label must be a number".into()); }
    if task == "classification" && lab.iter().any(|v| *v != 0.0 && *v != 1.0) { bad.push("classification labels are 0 or 1".into()); }
    let need = a.f_or("minimum_coverage", 0.9)?;
    let cover: Vec<f64> = miss.iter().map(|m| 1.0 - *m as f64 / x.len() as f64).collect();
    for (k, c) in cover.iter().enumerate() { if *c < need { bad.push(format!("column {} is filled in {:.0}% of rows, below {:.0}%", names.get(k).cloned().unwrap_or(k.to_string()), c * 100.0, need * 100.0)); } }
    for k in 0..d { let c: Vec<Option<f64>> = x.iter().map(|r| r.as_arr().and_then(|r| r.get(k)).and_then(J::as_f64)).collect(); if lab.len() == c.len() && lab.len() > 5 && lab.iter().any(|v| *v != lab[0]) && (c.iter().zip(&lab).all(|(a, b)| *a == Some(*b)) || { let v: Vec<f64> = c.iter().flatten().copied().collect(); v.len() == lab.len() && { let (mv, ml) = (mean(&v), mean(&lab)); let s = |a: &[f64], ma: f64, b: &[f64], mb: f64| a.iter().zip(b).map(|(x, y)| (x - ma) * (y - mb)).sum::<f64>(); (s(&v, mv, &lab, ml).powi(2) / (s(&v, mv, &v, mv) * s(&lab, ml, &lab, ml)).max(1e-300)) > 0.9999 } }) { bad.push(format!("column {} repeats the target", names.get(k).cloned().unwrap_or(k.to_string()))); } }
    let groups: Vec<String> = a.get("groups").and_then(J::as_arr).map(|v| v.iter().map(J::to_string).collect()).unwrap_or_default();
    if !groups.is_empty() && groups.len() != x.len() { bad.push("'groups' needs one entry per row".into()); }
    if !bad.is_empty() { return Ok(obj! {"accepted" => false, "problems" => bad, "coverage" => cover}); }
    // identical rows and rows of one group always stay on the same side
    let key: Vec<String> = (0..x.len()).map(|i| if groups.is_empty() { x[i].to_string() } else { groups[i].clone() }).collect();
    let (train, test): (Vec<usize>, Vec<usize>) = if task == "forecast" { let c = x.len() * 8 / 10; ((0..c).collect(), (c..x.len()).collect()) } else { let mut g = key.clone(); g.sort(); g.dedup(); let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64); for i in (1..g.len()).rev() { g.swap(i, rng.below(i + 1)); } let t: std::collections::HashSet<&String> = g.iter().take((g.len() / 5).max(1)).collect(); (0..x.len()).partition(|i| !t.contains(&key[*i])) };
    let over = task != "forecast" && test.iter().any(|i| train.iter().any(|j| key[*i] == key[*j]));
    let u: Vec<f64> = (0..d).map(|k| { let v: Vec<f64> = x.iter().filter_map(|r| r.as_arr().and_then(|r| r.get(k)).and_then(J::as_f64)).collect(); let m = mean(&v); (v.iter().map(|z| (z - m).powi(2)).sum::<f64>() / (v.len().max(2) - 1) as f64 / v.len().max(1) as f64).sqrt() }).collect();
    Ok(obj! {"accepted" => true, "task" => task, "rows" => x.len(), "features" => d, "train_rows" => train, "test_rows" => test, "overlap" => over, "coverage" => cover, "standard_error_of_column_means" => u, "split" => if task == "forecast" { "by time: every test row is later than every training row" } else { "by group: equal rows or groups never cross" }})
}
/// Windows that can never contain the value they predict, with walk-forward folds.
fn time_windows(a: &J) -> R { let s = a.floats("series")?; let (w, h) = (a.u_max("window", 4, 200)?.max(1), a.u_max("horizon", 1, 100)?.max(1)); let folds = a.u_max("folds", 3, 20)?.max(1); if s.len() < w + h + folds * 2 || s.len() > 20_000 { return Err("the series is too short for these windows and folds, or longer than 20,000 values".into()); } let ex: Vec<(usize, usize)> = (w..=s.len() - h).map(|e| (e - w, e + h - 1)).collect(); let n = ex.len(); let size = n / (folds + 1); let mut out = vec![]; for f in 1..=folds { let first = f * size; let te: Vec<usize> = (first..if f == folds { n } else { first + size }).collect(); let start = ex[te[0]].0 + w; let tr: Vec<usize> = (0..first).filter(|i| ex[*i].1 < start).collect(); out.push(obj! {"train_windows" => vec![0, tr.len()], "test_windows" => vec![te[0], te[te.len() - 1] + 1], "last_training_target" => ex[tr[tr.len() - 1]].1, "first_test_target" => ex[te[0]].1}); } Ok(obj! {"windows" => J::Arr(ex.iter().take(2000).map(|(b, t)| obj! {"inputs" => s[*b..b + w].to_vec(), "input_times" => vec![*b, b + w - 1], "target_time" => *t, "target" => s[*t]}).collect()), "count" => n, "folds" => J::Arr(out), "rule" => "inputs end before the target; training targets end before the first test forecast is made"}) }
fn feature_reduction(a: &J) -> R { let (x, y) = check_table(a)?; let class = y.iter().all(|v| *v == 0.0 || *v == 1.0); let [tr, va, te] = split3(x.len(), a.u_max("seed", 1, 1 << 30)? as u64); let sc = |p: &[f64], y: &[f64]| if class { hit_rate(p, y) } else { -rmse(p, y) }; let trx: Rows = tr.iter().map(|i| x[*i].clone()).collect(); let ty: Vec<f64> = te.iter().map(|i| y[*i]).collect(); let mut out = vec![]; let d = x[0].len(); for k in [d, a.u_max("keep", (d / 2).max(1), d)?.max(1)] { let (z, kept) = if k == d { (x.clone(), 1.0) } else { let (m, v, e) = pca(&trx, k); (project(&x, &m, &v), e) }; for kind in ["quantum_kernel", "rbf"] { let (f, _, _) = tuned(kind, 6, &z, &y, &tr, &va, class, &sc)?; let p = f.predict(&te.iter().map(|i| z[*i].clone()).collect())?; out.push(obj! {"features" => k, "model" => kind, "test_score" => sc(&p, &ty), "variance_kept" => kept, "qubits" => if kind == "rbf" { 0 } else { width(k, "angle") }}); } } let g = |i: usize| out[i].f("test_score"); Ok(obj! {"results" => J::Arr(out.clone()), "quantum_score_change" => g(2)? - g(0)?, "classical_score_change" => g(3)? - g(1)?, "qubits_saved" => out[0].f("qubits")? - out[2].f("qubits")?, "protocol" => "same split and six attempts for every entry; directions come from training rows only"}) }
fn fairness_report(a: &J) -> R { let (p, y) = (a.floats("predictions")?, a.floats("labels")?); let g = a.arr("groups")?; if p.len() != y.len() || g.len() != p.len() || p.is_empty() { return Err("predictions, labels and groups need the same length".into()); } let at = a.f_or("threshold", 0.5)?; let min = a.u_max("minimum_group_size", 20, 100_000)?; let mut m: std::collections::BTreeMap<String, [f64; 5]> = Default::default(); for i in 0..p.len() { let e = m.entry(g[i].as_str().map_or_else(|| g[i].to_string(), String::from)).or_default(); let (hat, t) = (p[i] > at, y[i] > 0.5); e[0] += 1.0; e[1] += f64::from(hat); e[2] += f64::from(t); e[3] += f64::from(hat && t); e[4] += f64::from(hat && !t); } let rate = |v: &[f64; 5]| (v[1] / v[0], if v[2] > 0.0 { Some(v[3] / v[2]) } else { None }, if v[0] > v[2] { Some(v[4] / (v[0] - v[2])) } else { None }); let small: Vec<String> = m.iter().filter(|x| x.1[0] < min as f64).map(|x| x.0.clone()).collect(); let span = |v: Vec<f64>| if v.len() < 2 { 0.0 } else { v.iter().copied().fold(f64::MIN, f64::max) - v.iter().copied().fold(f64::MAX, f64::min) }; let big: Vec<&[f64; 5]> = m.values().filter(|v| v[0] >= min as f64).collect(); let sel = span(big.iter().map(|v| rate(v).0).collect()); let tpr = span(big.iter().filter_map(|v| rate(v).1).collect()); let fpr = span(big.iter().filter_map(|v| rate(v).2).collect()); let lim = a.f_or("maximum_gap", 0.1)?; let gap = sel.max(tpr).max(fpr); Ok(obj! {"groups" => J::Obj(m.iter().map(|(k, v)| { let r = rate(v); (k.clone(), obj! {"rows" => v[0], "selection_rate" => r.0, "true_positive_rate" => r.1, "false_positive_rate" => r.2}) }).collect()), "selection_gap" => sel, "true_positive_gap" => tpr, "false_positive_gap" => fpr, "maximum_gap" => lim, "release_allowed" => gap <= lim && big.len() > 1 && small.is_empty(), "too_small_to_judge" => small, "caveat" => "these are three of many possible definitions; they can conflict, and equal rates do not show that a decision is fair"}) }
/// Replay timed events through a stored model with a deadline and a stated fallback.
fn stream_inference(a: &J) -> R { let f = Fit::from(a.get("model").ok_or("'model' is required; use the one returned by auto_ml")?)?; let ev = a.arr("events")?; if ev.is_empty() || ev.len() > 5000 { return Err("1 to 5000 events".into()); } let dl = a.f_or("deadline_ms", 50.0)?; let cost = a.f_or("service_ms", 5.0)?; let batch = a.u_max("batch", 8, 256)?.max(1); let policy = a.s_or("when_late", "fallback"); if !["fallback", "drop"].contains(&policy) { return Err("'when_late' is fallback or drop".into()); } let back = a.f_or("fallback_value", 0.0)?; let mut t: Vec<(f64, Vec<f64>, usize)> = ev.iter().enumerate().map(|(i, e)| Ok((e.f("time_ms")?, e.floats("x")?, i))).collect::<R<_>>()?; if t.windows(2).any(|w| w[1].0 < w[0].0) { return Err("events must be in time order".into()); } let mut out: Vec<J> = vec![J::Null; ev.len()]; let mut free = 0.0f64; let (mut late, mut n) = (0, 0); while !t.is_empty() { let start = free.max(t[0].0); let k = t.iter().take(batch).take_while(|e| e.0 <= start).count().max(1); let b: Vec<_> = t.drain(..k).collect(); let end = start + cost; let ok: Vec<bool> = b.iter().map(|e| end - e.0 <= dl).collect(); let live: Rows = b.iter().zip(&ok).filter(|x| *x.1).map(|x| x.0 .1.clone()).collect(); let p = if live.is_empty() { vec![] } else { free = end; n += 1; f.predict(&live)? }; let mut p = p.into_iter(); for (e, ok) in b.iter().zip(ok) { out[e.2] = if ok { obj! {"value" => p.next(), "method" => "model", "latency_ms" => end - e.0} } else { late += 1; if policy == "drop" { obj! {"value" => J::Null, "method" => "dropped", "latency_ms" => J::Null} } else { obj! {"value" => back, "method" => "fallback", "latency_ms" => (start - e.0).min(dl)} } }; } } let mut l: Vec<f64> = out.iter().filter_map(|o| o.get("latency_ms").and_then(J::as_f64)).collect(); l.sort_by(f64::total_cmp); Ok(obj! {"results" => J::Arr(out), "batches" => n, "missed_deadline" => late, "largest_latency_ms" => l.last().copied(), "median_latency_ms" => l.get(l.len() / 2).copied(), "deadline_ms" => dl, "clock" => "replayed event times with the stated service time per batch, so a replay is exact"}) }
/// Written pilot thresholds, checked against repeated held-out results.
fn evaluation_gate(a: &J) -> R { let (q, b) = (a.floats("candidate_scores")?, a.floats("baseline_scores")?); if q.len() != b.len() || q.len() < 3 { return Err("give at least 3 paired held-out scores".into()); } let need = a.f("required_improvement")?; let mut why = vec![]; for (k, m) in [("baseline_tuned", "the baseline was not tuned"), ("equal_budget", "the budgets were not equal"), ("held_out", "the scores are not from held-out data"), ("independent_reviewer", "nobody independent checked the result")] { if !a.b_or(k, false) { why.push(m.to_string()); } } let d: Vec<f64> = q.iter().zip(&b).map(|(a, b)| a - b).collect(); let ci = interval95(&d); if ci.0 < need { why.push(format!("the lower end of the 95% interval is {:.4}, below the written threshold {need}", ci.0)); } let (cq, cb) = (a.f_or("candidate_cost", 0.0)?, a.f_or("baseline_cost", 0.0)?); if let Some(m) = a.get("maximum_extra_cost").and_then(J::as_f64) { if cq - cb > m { why.push(format!("it costs {} more, the limit is {m}", cq - cb)); } } Ok(obj! {"passes" => why.is_empty(), "reasons" => why, "mean_improvement" => mean(&d), "interval95" => vec![ci.0, ci.1], "decision" => if ci.1 < 0.0 { "keep the baseline; the candidate is worse" } else if ci.0 < need { "keep the baseline; the threshold was not met" } else { "the threshold was met on these data" }}) }

pub const OPS: &[Op] = &[
    Op { name: "ml_benchmark", group: "Industry", summary: "Quantum kernel against a tuned classical model on held-out industry-style data", run: ml_benchmark,
        ids: "IND-003 IND-010 IND-012 IND-024 IND-039 IND-053 IND-060 IND-063 IND-073 IND-079 IND-084 IND-109", partial: "IND-016 IND-018 IND-032 IND-104", example: r#"{"case":"list"}"# },
    Op { name: "auto_ml", group: "Machine learning", summary: "Tune linear, boosted, kernel and circuit models on equal budgets, choose on validation rows and save the winner", run: auto_ml,
        ids: "REV-035 REV-040 REV-044 QML-011 QML-013 QML-027 QML-051 QML-054 V2-043 GL-049", partial: "", example: r#"{"budget_per_model":2,"models":["linear","boost","quantum_kernel"],"x":[[0,0],[0,1],[1,0],[1,1],[0.1,0.1],[0.1,0.9],[0.9,0.1],[0.9,0.9],[0.05,0.2],[0.2,0.95],[0.95,0.15],[0.8,0.85],[0.15,0.05],[0.05,0.85],[0.85,0.1],[0.95,0.9]],"y":[0,1,1,0,0,1,1,0,0,1,1,0,0,1,1,0]}"# },
    Op { name: "qml_study", group: "Machine learning", summary: "Fifteen matched studies of quantum models against classical counterparts over several seeds", run: qml_study,
        ids: "REV-036 REV-043 REV-046 GL-044 GL-058 GL-068 COM-013 AR-230 AR-235 V2-042 V2-044 V2-142 QML-005 QML-014 QML-015 QML-016 QML-017 QML-026 QML-037 QML-038 QML-039 QML-040 QML-042 QML-043 QML-044 QML-045", partial: "", example: r#"{"study":"timeseries","seeds":2}"# },
    Op { name: "ml_contract", group: "Machine learning", summary: "Check labels, shapes, coverage and target leakage, then split without overlap", run: ml_contract, ids: "QML-001 QML-004", partial: "", example: r#"{"x":[[1,2],[2,1],[3,4],[4,3],[5,6],[6,5]],"y":[0,1,0,0,1,1]}"# },
    Op { name: "time_windows", group: "Machine learning", summary: "Forecast windows and walk-forward folds that never see the future", run: time_windows, ids: "QML-007", partial: "", example: r#"{"series":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15],"window":3,"folds":2}"# },
    Op { name: "feature_reduction", group: "Machine learning", summary: "Fewer features and qubits, with the score that is lost", run: feature_reduction, ids: "QML-006", partial: "", example: r#"{"keep":1,"x":[[0,0],[0,1],[1,0],[1,1],[0.1,0.1],[0.1,0.9],[0.9,0.1],[0.9,0.9],[0.05,0.2],[0.2,0.95],[0.95,0.15],[0.8,0.85],[0.15,0.05],[0.05,0.85],[0.85,0.1],[0.95,0.9]],"y":[0,1,1,0,0,1,1,0,0,1,1,0,0,1,1,0]}"# },
    Op { name: "fairness_report", group: "Machine learning", summary: "Error rates per group with a release limit and caveats", run: fairness_report, ids: "QML-053", partial: "", example: r#"{"minimum_group_size":2,"predictions":[0.9,0.2,0.8,0.1],"labels":[1,0,1,0],"groups":["a","a","b","b"]}"# },
    Op { name: "stream_inference", group: "Machine learning", summary: "Replay timed events through a stored model with deadlines", run: stream_inference, ids: "REV-045 GL-065 QML-057", partial: "", example: STREAM },
    Op { name: "evaluation_gate", group: "Governance", summary: "Judge a pilot by thresholds written before the test", run: evaluation_gate, ids: "QML-059", partial: "", example: r#"{"candidate_scores":[0.8,0.82,0.81],"baseline_scores":[0.8,0.8,0.82],"required_improvement":0.02,"held_out":true}"# },
];
const STREAM: &str = r#"{"model":{"format":"sansqrit-model/1","engine_version":"4.0.0","low":[0],"high":[1],"model":{"type":"linear","weights":[2,1],"link":"none"},"sha256":"e47d7fdd02badd8834baf88685c194b97b7b0cd6894b280c4e7eea96a6c22278"},"events":[{"time_ms":0,"x":[0.5]},{"time_ms":1,"x":[1]}]}"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn text(o: &str, a: &str) -> J { crate::call(o, &J::parse(a).unwrap()).unwrap_or_else(|e| panic!("{o}: {e}")) }
    fn err(o: &str, a: &J) -> String { crate::call(o, a).err().unwrap_or_else(|| panic!("{o} accepted it")) }
    fn js(x: &Rows) -> J { J::Arr(x.iter().map(|r| J::from(r.clone())).collect()) }
    fn sane(r: &J) { let n = r.arr("quantum_scores").unwrap().len(); assert!(n >= 2 && r.arr("baseline_scores").unwrap().len() == n && !r.b_or("advantage_claim", true)); let ci = r.floats("difference_interval95").unwrap(); let v = r.s("verdict").unwrap(); assert_eq!(v.contains("classical baseline is better"), ci[1] < 0.0, "{r}"); assert!(ci[0] <= 0.0 || v.contains("not evidence")); assert!(r.f("kernel_circuits_per_seed").unwrap() > 0.0 && r.f("seconds_baseline").unwrap() > 0.0); }
    fn group(names: &[&str]) { for n in names { let r = text("ml_benchmark", &format!(r#"{{"case":"{n}","seeds":2}}"#)); sane(&r); let (b, m) = (r.f("mean_baseline").unwrap(), r.s("metric").unwrap().to_string()); let floor = match m.as_str() { "auc" => 0.6, "average_precision" => 0.3, "ndcg_at_5" => 0.6, "enrichment_at_10_percent" => 1.3, "rank_correlation" => 0.4, m if m.starts_with("recall") => 0.2, _ => f64::MIN }; assert!(b > floor, "{n}: the baseline did not learn ({b})"); } }
    #[test]
    fn ml_benchmark__held_out_tables() { group(&["credit_risk", "claims_triage", "premium", "predictive_maintenance"]); }
    #[test]
    fn ml_benchmark__held_out_regression() { group(&["renewable_forecast", "crash_surrogate", "demand_forecast", "alloy_design"]); }
    #[test]
    fn ml_benchmark__held_out_images() { group(&["medical_image", "quality_inspection", "defect_classification"]); }
    #[test]
    fn ml_benchmark__held_out_ranking_and_anomaly() { group(&["network_anomaly", "recommendation", "ligand_screening", "ligand_scoring", "weather_surrogate"]); assert_eq!(ex("ml_benchmark").arr("cases").unwrap().len(), 16); }
    #[test]
    fn auto_ml__chooses_on_validation_and_round_trips() {
        let r = ex("auto_ml");
        assert!(r.b_or("round_trip_identical", false) && r.arr("rejected").unwrap().len() == 2 && r.arr("trials").unwrap().len() == 6);
        let mut rng = Rng::new(4);
        let (x, y) = moons(70, 0.15, &mut rng);
        let r = crate::call("auto_ml", &obj! {"x" => js(&x), "y" => y.clone(), "budget_per_model" => 2usize}).unwrap();
        assert!(r.f("test_score").unwrap() > 0.7 && r.arr("rejected").unwrap().iter().all(|x| x.s("why_not").is_ok()));
        // every family survives being written and read
        for (k, s) in KINDS.iter().zip([[0.1, 0.0, 0.0], [2.0, 0.3, 10.0], [2.0, 0.1, 0.0], [1.0, 0.5, 0.1], [1.0, 0.1, 1.0]]) { let f = fit(k, s, &x, &y, true).unwrap(); let g = Fit::from(&J::parse(&f.json().to_string()).unwrap()).unwrap(); assert_eq!(f.predict(&x).unwrap(), g.predict(&x).unwrap(), "{k}"); }
        let m = r.get("model").unwrap().clone();
        assert_eq!(crate::call("auto_ml", &obj! {"action" => "predict", "model" => m.clone(), "x" => js(&x)}).unwrap().arr("predictions").unwrap().len(), 70);
        let J::Obj(mut o) = m else { panic!() };
        o[2].1 = J::from(vec![9.0, 9.0]);
        assert!(err("auto_ml", &obj! {"action" => "predict", "model" => J::Obj(o.clone()), "x" => js(&x)}).contains("changed"));
        o[0].1 = J::from("other/9");
        assert!(err("auto_ml", &obj! {"action" => "predict", "model" => J::Obj(o), "x" => js(&x)}).contains("not supported"));
    }
    #[test]
    fn auto_ml__circuit_gradient_is_exact() { let p = [0.3, -0.2, 0.5, 0.1, 0.7, -0.4, 0.2, 0.9]; let r = [0.2, 0.8, 0.5]; let h = [Pauli { x: 0, z: 1, coef: 1.0 }]; let e = |p: &[f64]| sim::energy(&sim::statevector(&reupload(2, 2, p, &r).0).unwrap(), &h); let (q, s) = reupload(2, 2, &p, &r); let mut g = vec![0.0; 8]; for (o, _, d) in adjoint_gradient(&q, &h).unwrap() { if let Some(k) = s[o] { g[k] += d; } } for k in 0..8 { let mut a = p; a[k] += 1e-5; let mut b = p; b[k] -= 1e-5; assert!(((e(&a) - e(&b)) / 2e-5 - g[k]).abs() < 1e-7); } }
    fn studied(name: &str, x: &str) -> J { let r = text("qml_study", &format!(r#"{{"study":"{name}","seeds":2{x}}}"#)); assert!(r.arr("models").unwrap().iter().all(|m| m.arr("scores").unwrap().len() == 2 && m.f("mean").unwrap().is_finite()) && !r.b_or("advantage_claim", true)); r }
    fn score_of(r: &J, m: &str) -> f64 { r.arr("models").unwrap().iter().find(|x| x.s("model").unwrap().contains(m)).unwrap_or_else(|| panic!("no {m}")).f("mean").unwrap() }
    #[test]
    fn qml_study__held_out_encoding_with_full_costs() { let r = studied("encoding", ""); let c = r.arr("costs").unwrap(); assert_eq!(c.len(), 4); assert!(c.iter().all(|x| x.f("shots_for_error_0_02").unwrap() > 1000.0 && x.f("classical_scaling_operations").unwrap() > 0.0)); assert!(c[2].f("qubits").unwrap() < c[0].f("qubits").unwrap() && c[2].f("preparation_cx").unwrap() >= 1.0); assert!(score_of(&r, "rbf") > 0.75); }
    #[test]
    fn qml_study__held_out_tensor_and_time_series() { let r = studied("tensor", ""); assert!(score_of(&r, "matrix product") > 0.8 && r.s("label").unwrap().contains("quantum-inspired"), "{r}"); let t = studied("timeseries", ""); assert!(score_of(&t, "quantum reservoir") > score_of(&t, "repeat last"), "{t}"); }
    #[test]
    fn qml_study__held_out_graph_convolution_and_ensemble() { let g = studied("graph", ""); assert!(score_of(&g, "message") > 0.7 && score_of(&g, "degree") > 0.7); let c = studied("convolution", r#","iterations":12"#); let t = c.get("trainability").unwrap(); assert!(t.f("loss_last").unwrap() < t.f("loss_first").unwrap()); let e = studied("ensemble", ""); assert!(score_of(&e, "average") >= score_of(&e, "member 1").min(score_of(&e, "member 2")) - 0.1); }
    #[test]
    fn qml_study__held_out_transfer_and_noise() { let r = studied("transfer", ""); assert!(score_of(&r, "ablation") <= 1.0 && r.get("verdict").is_some()); let n = studied("noise", ""); assert!(score_of(&n, "with the calibrated") >= score_of(&n, "without noise") - 0.02 && n.get("calibration").unwrap().s("version").unwrap().len() == 12, "{n}"); }
    #[test]
    fn qml_study__held_out_generative_family() { let r = studied("generative", ""); assert!(score_of(&r, "Born") > -0.25, "{r}"); let g = studied("gan", ""); assert!(g.f("distinct_outcomes_last_seed").unwrap() >= 2.0); let c = studied("compression", ""); assert!(score_of(&c, "quantum autoencoder") <= score_of(&c, "principal") + 1e-6 && score_of(&c, "quantum autoencoder") > 0.8, "{c}"); let b = studied("boltzmann", ""); assert!(score_of(&b, "Ising") > -1e-3 && score_of(&b, "quantum") <= 0.0); }
    #[test]
    fn qml_study__held_out_anomaly_clusters_and_control() { let r = studied("anomaly", ""); assert!(score_of(&r, "isolation") > 0.3 && r.arr("quantum_missed_at_5_percent_false_positives").unwrap().len() == 2); let c = studied("clustering", ""); assert!(c.f("quantum_stability_across_seeds").unwrap() >= 0.5 && score_of(&c, "rbf") >= score_of(&c, "k-means") - 1.0); let q = studied("reinforcement", r#","iterations":60"#); assert!(score_of(&q, "Q-learning") > 0.9); }
    #[test]
    fn ml_contract__refuses_bad_labels_shapes_and_leakage() {
        let r = ex("ml_contract"); assert!(r.b_or("accepted", false) && !r.b_or("overlap", true));
        let no = |a: &str, w: &str| { let r = text("ml_contract", a); assert!(!r.b_or("accepted", true) && r.get("problems").unwrap().to_string().contains(w), "{r}"); };
        no(r#"{"x":[[1],[2],[3],[4]],"y":[0,1,2,1]}"#, "0 or 1"); no(r#"{"x":[[1],[2],[3,4],[4]],"y":[0,1,1,1]}"#, "instead of"); no(r#"{"x":[[1],[2],[3],[4]],"y":[0,1,1]}"#, "labels");
        no(r#"{"task":"regression","features":["a","copy"],"x":[[1,2],[5,4],[3,6],[9,8],[2,10],[7,12]],"y":[1,2,3,4,5,6]}"#, "repeats the target"); no(r#"{"x":[[1,null],[2,null],[3,1],[4,2]],"y":[0,1,0,1]}"#, "below");
        let g = text("ml_contract", r#"{"x":[[1],[1],[2],[2],[3],[3],[4],[4],[5],[5]],"y":[0,1,0,1,0,1,0,1,0,1]}"#); let (tr, te) = (g.uints("train_rows").unwrap(), g.uints("test_rows").unwrap()); assert!(tr.iter().all(|i| te.iter().all(|j| i / 2 != j / 2)) && tr.len() + te.len() == 10);
    }
    #[test]
    fn time_windows__never_see_the_future() { let r = ex("time_windows"); for w in r.arr("windows").unwrap() { assert!(w.floats("input_times").unwrap()[1] < w.f("target_time").unwrap() && w.floats("inputs").unwrap().iter().all(|v| *v < w.f("target").unwrap())); } for f in r.arr("folds").unwrap() { assert!(f.f("last_training_target").unwrap() < f.f("first_test_target").unwrap()); } }
    #[test]
    fn feature_reduction__held_out_loss_and_qubits() { let mut rng = Rng::new(1); let x: Rows = (0..80).map(|_| { let (a, b) = (rng.normal(), rng.normal()); vec![a, b, a + 0.05 * rng.normal(), b + 0.05 * rng.normal()] }).collect(); let y: Vec<f64> = x.iter().map(|r| f64::from(r[0] + r[1] > 0.0)).collect(); let r = crate::call("feature_reduction", &obj! {"x" => js(&x), "y" => y, "keep" => 2usize}).unwrap(); assert!(r.f("qubits_saved").unwrap() == 2.0 && r.arr("results").unwrap()[2].f("variance_kept").unwrap() > 0.95 && r.f("quantum_score_change").unwrap().abs() < 0.3); }
    #[test]
    fn fairness_report__limits_and_caveats() { let mk = |p: [f64; 4]| { let mut o = (vec![], vec![], vec![]); for i in 0..120 { let g = i % 2; o.0.push(f64::from(((i / 2) as f64 / 60.0) < p[g])); o.1.push(f64::from(i % 4 < 2)); o.2.push(if g == 0 { "a" } else { "b" }); } obj! {"predictions" => o.0, "labels" => o.1, "groups" => o.2} }; let ok = crate::call("fairness_report", &mk([0.5, 0.5, 0.0, 0.0])).unwrap(); let bad = crate::call("fairness_report", &mk([0.8, 0.3, 0.0, 0.0])).unwrap(); assert!(ok.b_or("release_allowed", false) && !bad.b_or("release_allowed", true) && (bad.f("selection_gap").unwrap() - 0.5).abs() < 1e-9 && ok.s("caveat").is_ok()); assert!(!text("fairness_report", r#"{"predictions":[1,0],"labels":[1,0],"groups":["a","b"]}"#).b_or("release_allowed", true)); }
    #[test]
    fn stream_inference__deadlines_and_exact_replay() {
        let f = Fit { lo: vec![0.0], hi: vec![1.0], m: Model::Lin { w: vec![2.0, 1.0], link: 0 } };
        assert_eq!(J::parse(STREAM).unwrap().get("model").unwrap().s("sha256").unwrap(), f.json().s("sha256").unwrap());
        let ev: Vec<J> = (0..40).map(|i| obj! {"time_ms" => i as f64, "x" => vec![0.5]}).collect();
        let go = |b: usize, p: &str| crate::call("stream_inference", &obj! {"model" => f.json(), "events" => J::Arr(ev.clone()), "deadline_ms" => 20.0, "service_ms" => 10.0, "batch" => b, "when_late" => p}).unwrap();
        let (one, many) = (go(1, "fallback"), go(16, "fallback"));
        assert!(one.f("missed_deadline").unwrap() > 0.0 && many.f("missed_deadline").unwrap() == 0.0 && one == go(1, "fallback"));
        assert!(one.arr("results").unwrap().iter().all(|r| (r.s("method").unwrap() == "model") == (r.f("value").unwrap() == 2.0)) && one.f("largest_latency_ms").unwrap() <= 20.0);
        assert!(go(1, "drop").arr("results").unwrap().iter().any(|r| r.s("method").unwrap() == "dropped"));
    }
    #[test]
    fn evaluation_gate__threshold_and_protocol() { assert!(!ex("evaluation_gate").b_or("passes", true)); let ok = r#""baseline_tuned":true,"equal_budget":true,"held_out":true,"independent_reviewer":true"#; assert!(text("evaluation_gate", &format!(r#"{{"candidate_scores":[0.9,0.91,0.92],"baseline_scores":[0.8,0.8,0.82],"required_improvement":0.05,{ok}}}"#)).b_or("passes", false)); assert!(!text("evaluation_gate", &format!(r#"{{"candidate_scores":[0.9,0.91,0.92],"baseline_scores":[0.8,0.8,0.82],"required_improvement":0.05,"candidate_cost":100,"maximum_extra_cost":10,{ok}}}"#)).b_or("passes", true)); }
}
