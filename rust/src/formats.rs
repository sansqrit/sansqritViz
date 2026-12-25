//! Compact matrix and vector representations behind one report: is the round trip exact, how large
//! is the error, how many bytes, and what do encoding and use cost against the plain dense form.
use crate::json::{J, R};
use crate::num::{c, svd, Mat, Rng, C, ONE, ZERO};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};
use std::hint::black_box;
use std::time::Instant;

type V = Vec<f64>;
struct Out { bytes: usize, encode_us: f64, apply_us: f64, dense_us: f64, error: f64, exact: bool, detail: Vec<(String, J)> }
fn time<T>(reps: usize, mut f: impl FnMut() -> T) -> (T, f64) { let t = Instant::now(); let mut r = f(); for _ in 1..reps { r = black_box(f()); } (r, t.elapsed().as_secs_f64() * 1e6 / reps as f64) }
fn dense_apply(m: &V, n: usize, x: &V) -> V { m.chunks(n).map(|r| r.iter().zip(x).map(|(a, b)| a * b).sum()).collect() }
fn rel(a: &[f64], b: &[f64]) -> f64 { let d: f64 = a.iter().zip(b).map(|(x, y)| (x - y).powi(2)).sum(); let n: f64 = b.iter().map(|x| x * x).sum(); if n == 0.0 { d.sqrt() } else { (d / n).sqrt() } }
fn same(a: &[f64], b: &[f64]) -> bool { a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits()) }
/// Rank-revealing factorisation of a real block, cut at a relative tolerance.
fn low_rank(m: &[f64], r: usize, cc: usize, tol: f64) -> (V, V, usize) {
    let (u, s, v) = svd(&Mat::real(r, cc, m)); // m = u·s·v†
    let k = s.iter().take_while(|x| **x > tol * s[0].max(1e-300)).count();
    let mut a = vec![0.0; r * k];
    let mut b = vec![0.0; k * cc];
    for t in 0..k { for i in 0..r { a[i * k + t] = u.at(i, t).re * s[t]; } for j in 0..cc { b[t * cc + j] = v.at(j, t).re; } }
    (a, b, k)
}
/// In-place radix-2 transform.
fn fft(a: &mut [C], inverse: bool) {
    let n = a.len();
    let mut j = 0;
    for i in 1..n { let mut b = n >> 1; while j & b != 0 { j ^= b; b >>= 1; } j |= b; if i < j { a.swap(i, j); } }
    let mut len = 2;
    while len <= n {
        let w = C::expi(std::f64::consts::TAU / len as f64 * if inverse { 1.0 } else { -1.0 });
        for s in (0..n).step_by(len) { let mut t = ONE; for k in 0..len / 2 { let (x, y) = (a[s + k], a[s + k + len / 2] * t); a[s + k] = x + y; a[s + k + len / 2] = x - y; t = t * w; } }
        len *= 2;
    }
    if inverse { let k = 1.0 / n as f64; a.iter_mut().for_each(|x| *x = x.scale(k)); }
}
fn circular(sp: &[C], x: &[f64], n: usize) -> V { let mut b = vec![ZERO; sp.len()]; for (i, v) in x.iter().enumerate() { b[i] = c(*v, 0.0); } fft(&mut b, false); for (p, q) in b.iter_mut().zip(sp) { *p = *p * *q; } fft(&mut b, true); b[..n].iter().map(|z| z.re).collect() }

/// Off-diagonal blocks as low-rank factors, recursively.
enum H { Leaf(V, usize), Node(Box<H>, Box<H>, (V, V, usize), (V, V, usize), usize) }
impl H {
    fn build(m: &V, n: usize, r0: usize, len: usize, leaf: usize, tol: f64) -> H {
        let block = |r: usize, cc: usize, h: usize, w: usize| -> V { (0..h).flat_map(|i| (0..w).map(move |j| (i, j))).map(|(i, j)| m[(r + i) * n + cc + j]).collect() };
        if len <= leaf { return H::Leaf(block(r0, r0, len, len), len); }
        let h = len / 2;
        H::Node(Box::new(H::build(m, n, r0, h, leaf, tol)), Box::new(H::build(m, n, r0 + h, len - h, leaf, tol)), low_rank(&block(r0, r0 + h, h, len - h), h, len - h, tol), low_rank(&block(r0 + h, r0, len - h, h), len - h, h, tol), h)
    }
    fn apply(&self, x: &[f64]) -> V {
        match self {
            H::Leaf(m, n) => m.chunks(*n).map(|r| r.iter().zip(x).map(|(a, b)| a * b).sum()).collect(),
            H::Node(a, b, u, l, h) => {
                let (x1, x2) = x.split_at(*h);
                let lr = |f: &(V, V, usize), x: &[f64]| -> V { let t: V = f.1.chunks(x.len()).map(|r| r.iter().zip(x).map(|(a, b)| a * b).sum()).collect(); if f.2 == 0 { vec![] } else { f.0.chunks(f.2).map(|r| r.iter().zip(&t).map(|(a, b)| a * b).sum()).collect() } };
                let (mut y1, mut y2) = (a.apply(x1), b.apply(x2));
                y1.iter_mut().zip(lr(u, x2)).for_each(|(p, q)| *p += q);
                y2.iter_mut().zip(lr(l, x1)).for_each(|(p, q)| *p += q);
                y1.extend(y2);
                y1
            }
        }
    }
    fn size(&self) -> (usize, usize) { match self { H::Leaf(m, _) => (m.len(), 0), H::Node(a, b, u, l, _) => { let (p, q) = (a.size(), b.size()); (p.0 + q.0 + u.0.len() + u.1.len() + l.0.len() + l.1.len(), p.1.max(q.1).max(u.2).max(l.2)) } } }
}
/// Compressed bitmap: sorted 16-bit arrays for sparse chunks, bit sets for dense ones, runs when shorter.
#[derive(Clone)]
enum Box16 { Array(Vec<u16>), Bits(Box<[u64; 1024]>), Runs(Vec<(u16, u16)>) }
fn roaring(v: &[u32]) -> BTreeMap<u16, Box16> {
    let mut m: BTreeMap<u16, Vec<u16>> = BTreeMap::new();
    for x in v { m.entry((x >> 16) as u16).or_default().push(*x as u16); }
    m.into_iter().map(|(k, mut a)| {
        a.sort_unstable(); a.dedup();
        let mut runs: Vec<(u16, u16)> = vec![];
        for &x in &a { match runs.last_mut() { Some(r) if x > 0 && r.0 + r.1 == x - 1 => r.1 += 1, _ => runs.push((x, 0)) } }
        (k, if runs.len() * 4 < (a.len() * 2).min(8192) { Box16::Runs(runs) } else if a.len() > 4096 { let mut b = Box::new([0u64; 1024]); for x in &a { b[*x as usize >> 6] |= 1 << (x & 63); } Box16::Bits(b) } else { Box16::Array(a) })
    }).collect()
}
fn r_has(m: &BTreeMap<u16, Box16>, x: u32) -> bool { let l = x as u16; match m.get(&((x >> 16) as u16)) { None => false, Some(Box16::Array(a)) => a.binary_search(&l).is_ok(), Some(Box16::Bits(b)) => b[l as usize >> 6] >> (l & 63) & 1 == 1, Some(Box16::Runs(r)) => { let i = r.partition_point(|x| x.0 <= l); i > 0 && l - r[i - 1].0 <= r[i - 1].1 } } }
fn r_list(m: &BTreeMap<u16, Box16>) -> Vec<u32> { m.iter().flat_map(|(k, b)| { let hi = u32::from(*k) << 16; let v: Vec<u32> = match b { Box16::Array(a) => a.iter().map(|x| hi | u32::from(*x)).collect(), Box16::Bits(b) => (0..65536u32).filter(|x| b[*x as usize >> 6] >> (x & 63) & 1 == 1).map(|x| hi | x).collect(), Box16::Runs(r) => r.iter().flat_map(|(s, l)| (u32::from(*s)..=u32::from(*s) + u32::from(*l)).map(move |x| hi | x)).collect() }; v }).collect() }
/// Repeatedly replace the commonest pair with a new symbol.
fn grammar(v: &[u32]) -> (Vec<u32>, Vec<(u32, u32)>, u32) {
    let first = v.iter().max().map_or(0, |x| x + 1);
    let (mut s, mut rules) = (v.to_vec(), vec![]);
    loop {
        let mut n: HashMap<(u32, u32), usize> = HashMap::new();
        for w in s.windows(2) { *n.entry((w[0], w[1])).or_insert(0) += 1; }
        let Some((&p, &k)) = n.iter().max_by_key(|x| (*x.1, std::cmp::Reverse(*x.0))) else { break };
        if k < 3 || rules.len() > 4000 { break; }
        let id = first + rules.len() as u32;
        rules.push(p);
        let mut o = Vec::with_capacity(s.len());
        let mut i = 0;
        while i < s.len() { if i + 1 < s.len() && (s[i], s[i + 1]) == p { o.push(id); i += 2; } else { o.push(s[i]); i += 1; } }
        s = o;
    }
    (s, rules, first)
}
fn ungrammar(s: &[u32], rules: &[(u32, u32)], first: u32) -> Vec<u32> { let mut out = vec![]; let mut st: Vec<u32> = s.iter().rev().copied().collect(); while let Some(x) = st.pop() { if x >= first { let (a, b) = rules[(x - first) as usize]; st.push(b); st.push(a); } else { out.push(x); } } out }
fn mix(x: u64, seed: u64) -> u64 { let mut z = x ^ seed.wrapping_mul(0x9E37_79B9_7F4A_7C15); z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9); z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB); z ^ (z >> 31) }
/// Minimal perfect hash by displacement: every key gets its own slot in 0..n.
fn perfect(keys: &[u64]) -> Option<Vec<u32>> {
    let n = keys.len();
    let b = n.div_ceil(4).max(1);
    let mut g: Vec<Vec<u64>> = vec![vec![]; b];
    for k in keys { g[(mix(*k, 0) % b as u64) as usize].push(*k); }
    let mut order: Vec<usize> = (0..b).collect();
    order.sort_by_key(|i| std::cmp::Reverse(g[*i].len()));
    let (mut used, mut d) = (vec![false; n], vec![0u32; b]);
    for i in order {
        if g[i].is_empty() { continue; }
        let mut found = false;
        for s in 1..2_000_000u32 { let p: Vec<usize> = g[i].iter().map(|k| (mix(*k, u64::from(s)) % n as u64) as usize).collect(); if p.iter().enumerate().all(|(a, x)| !used[*x] && !p[..a].contains(x)) { p.iter().for_each(|x| used[*x] = true); d[i] = s; found = true; break; } }
        if !found { return None; }
    }
    Some(d)
}
fn morton(i: u32, j: u32) -> u64 { let s = |x: u32| { let mut x = u64::from(x); x = (x | x << 16) & 0x0000_FFFF_0000_FFFF; x = (x | x << 8) & 0x00FF_00FF_00FF_00FF; x = (x | x << 4) & 0x0F0F_0F0F_0F0F_0F0F; x = (x | x << 2) & 0x3333_3333_3333_3333; (x | x << 1) & 0x5555_5555_5555_5555 }; s(j) | s(i) << 1 }
fn unmorton(z: u64) -> (u32, u32) { let s = |x: u64| { let mut x = x & 0x5555_5555_5555_5555; x = (x | x >> 1) & 0x3333_3333_3333_3333; x = (x | x >> 2) & 0x0F0F_0F0F_0F0F_0F0F; x = (x | x >> 4) & 0x00FF_00FF_00FF_00FF; x = (x | x >> 8) & 0x0000_FFFF_0000_FFFF; (x | x >> 16) as u32 }; (s(z >> 1), s(z)) }

fn vals(a: &J, n: usize, gen: impl Fn(usize, usize) -> f64) -> R<(V, usize)> {
    if a.has("matrix") { let m = a.rows("matrix")?; let n = m.len(); if n == 0 || n > 512 || m.iter().any(|r| r.len() != n) { return Err("matrix is square, up to 512 rows".into()); } return Ok((m.concat(), n)); }
    Ok(((0..n * n).map(|k| gen(k / n, k % n)).collect(), n))
}
fn study(kind: &str, a: &J) -> R<(Out, usize)> {
    let tol = a.f_or("tolerance", 1e-10)?.clamp(0.0, 0.5);
    let size = a.u_max("size", 64, 256)?.max(4);
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let smooth = |i: usize, j: usize| 1.0 / (1.0 + (i as f64 - j as f64).abs());
    let vector = |n: usize, rng: &mut Rng| -> V { (0..n).map(|_| rng.range(-1.0, 1.0)).collect() };
    let finish = |m: &V, n: usize, x: &V, bytes: usize, enc: f64, y: V, app: f64, back: Option<V>, detail: Vec<(String, J)>| { let (d, dense_us) = time(20, || dense_apply(m, n, x)); let e = rel(&y, &d); let exact = back.as_ref().is_some_and(|b| same(b, m)); let e = back.map_or(e, |b| e.max(rel(&b, m))); (Out { bytes, encode_us: enc, apply_us: app, dense_us, error: e, exact, detail }, n * n * 8) };
    let kv = |k: &str, v: J| (k.to_string(), v);
    Ok(match kind {
        "hierarchical" | "hss" => {
            let (m, n) = vals(a, size, smooth)?;
            let x = vector(n, &mut rng);
            if kind == "hierarchical" {
                let (h, enc) = time(1, || H::build(&m, n, 0, n, 16, tol));
                let (y, app) = time(20, || h.apply(&x));
                let (s, r) = h.size();
                finish(&m, n, &x, s * 8, enc, y, app, None, vec![kv("largest_block_rank", J::from(r))])
            } else {
                // two-level semiseparable form: every block row shares one basis with nested coefficients
                let b = 4usize;
                if n % b != 0 { return Err("the matrix size must be a multiple of 4".into()); }
                let w = n / b;
                let ((d, us, vs, core, k), enc) = time(1, || {
                    let d: Vec<V> = (0..b).map(|p| (0..w * w).map(|t| m[(p * w + t / w) * n + p * w + t % w]).collect()).collect();
                    let basis = |row: bool| -> Vec<Mat> { (0..b).map(|p| { let mut h = vec![0.0; w * (n - w)]; for i in 0..w { let mut c = 0; for j in 0..n { if j / w != p { h[i * (n - w) + c] = if row { m[(p * w + i) * n + j] } else { m[j * n + p * w + i] }; c += 1; } } } let (u, s, _) = svd(&Mat::real(w, n - w, &h)); let k = s.iter().take_while(|x| **x > tol * s[0].max(1e-300)).count().max(1); let mut q = Mat::zeros(w, k); for i in 0..w { for t in 0..k { q.set(i, t, u.at(i, t)); } } q }).collect() };
                    let (us, vs) = (basis(true), basis(false));
                    let core: Vec<Vec<Mat>> = (0..b).map(|p| (0..b).map(|q| { let blk = Mat::new(w, w, (0..w * w).map(|t| c(m[(p * w + t / w) * n + q * w + t % w], 0.0)).collect()); us[p].dag().mul(&blk).mul(&vs[q]) }).collect()).collect();
                    let k = us.iter().chain(&vs).map(|u| u.c).max().unwrap_or(0);
                    (d, us, vs, core, k)
                });
                let run = || { let xs: Vec<Vec<C>> = x.chunks(w).map(|p| p.iter().map(|v| c(*v, 0.0)).collect()).collect(); let z: Vec<Vec<C>> = (0..b).map(|q| vs[q].dag().apply(&xs[q])).collect(); let mut y = vec![]; for p in 0..b { let mut s = vec![ZERO; us[p].c]; for q in 0..b { if q != p { s.iter_mut().zip(core[p][q].apply(&z[q])).for_each(|(a, b)| *a += b); } } let up = us[p].apply(&s); for i in 0..w { y.push(up[i].re + (0..w).map(|j| d[p][i * w + j] * x[p * w + j]).sum::<f64>()); } } y };
                let (y, app) = time(20, run);
                let bytes = 8 * (b * w * w + us.iter().chain(&vs).map(|u| u.d.len()).sum::<usize>() + core.iter().enumerate().map(|(p, r)| r.iter().enumerate().filter(|(q, _)| *q != p).map(|(_, m)| m.d.len()).sum::<usize>()).sum::<usize>());
                finish(&m, n, &x, bytes, enc, y, app, None, vec![kv("shared_basis_rank", J::from(k))])
            }
        }
        "circulant" | "toeplitz" => {
            let n = size.next_power_of_two();
            let k = if kind == "circulant" { n } else { 2 * n - 1 };
            let g: V = if a.has("generator") { a.floats("generator")? } else { (0..k).map(|_| rng.range(-1.0, 1.0)).collect() };
            if g.len() != k { return Err(format!("generator needs {k} values")); }
            let m: V = (0..n * n).map(|t| { let (i, j) = (t / n, t % n); if kind == "circulant" { g[(i + n - j) % n] } else { g[i + n - 1 - j] } }).collect();
            let x = vector(n, &mut rng);
            let (sp, enc) = time(1, || { let l = if kind == "circulant" { n } else { 2 * n }; let mut s = vec![ZERO; l]; if kind == "circulant" { for i in 0..n { s[i] = c(g[i], 0.0); } } else { for i in 0..n { s[i] = c(g[n - 1 + i], 0.0); } for i in 1..n { s[2 * n - i] = c(g[n - 1 - i], 0.0); } } fft(&mut s, false); s });
            let (y, app) = time(20, || circular(&sp, &x, n));
            finish(&m, n, &x, k * 8, enc, y, app, Some(m.clone()), vec![kv("stored_generator", J::from(k)), kv("transform_workspace_bytes", J::from(sp.len() * 16))])
        }
        "block_diagonal" | "symmetry" => {
            // hidden block structure, found again from the sparsity pattern; "symmetry" uses total-Z sectors
            let n = if kind == "symmetry" { 64 } else { size };
            let lab: Vec<usize> = (0..n).map(|i| if kind == "symmetry" { i.count_ones() as usize } else { i * 7 % 5 }).collect();
            let r: V = (0..n * n).map(|_| rng.range(-1.0, 1.0)).collect();
            let (m, n) = vals(a, n, |i, j| if lab[i] == lab[j] { r[i.min(j) * n + i.max(j)] } else { 0.0 })?;
            let x = vector(n, &mut rng);
            let (blocks, enc) = time(1, || { let mut p: Vec<usize> = (0..n).collect(); fn root(p: &mut [usize], i: usize) -> usize { let mut i = i; while p[i] != i { p[i] = p[p[i]]; i = p[i]; } i } for i in 0..n { for j in 0..n { if m[i * n + j] != 0.0 { let (a, b) = (root(&mut p, i), root(&mut p, j)); p[a] = b; } } } let mut g: BTreeMap<usize, Vec<usize>> = BTreeMap::new(); for i in 0..n { g.entry(root(&mut p, i)).or_default().push(i); } g.into_values().map(|v| { let b: V = v.iter().flat_map(|&i| v.iter().map(move |&j| (i, j))).map(|(i, j)| m[i * n + j]).collect(); (v, b) }).collect::<Vec<_>>() });
            let (y, app) = time(20, || { let mut y = vec![0.0; n]; for (v, b) in &blocks { let k = v.len(); for i in 0..k { y[v[i]] = (0..k).map(|j| b[i * k + j] * x[v[j]]).sum(); } } y });
            let mut back = vec![0.0; n * n];
            for (v, b) in &blocks { for (i, p) in v.iter().enumerate() { for (j, q) in v.iter().enumerate() { back[p * n + q] = b[i * v.len() + j]; } } }
            let big = blocks.iter().map(|b| b.0.len()).max().unwrap_or(0);
            finish(&m, n, &x, blocks.iter().map(|b| b.1.len() * 8 + b.0.len() * 4).sum(), enc, y, app, Some(back), vec![kv("blocks", J::from(blocks.len())), kv("largest_block", J::from(big))])
        }
        "polynomial" => {
            // a matrix that is a low-degree polynomial of a sparse hopping matrix
            let n = size;
            let co = if a.has("coefficients") { a.floats("coefficients")? } else { vec![0.5, -1.0, 0.25, 0.125] };
            if co.is_empty() || co.len() > 16 { return Err("give 1 to 16 coefficients".into()); }
            let hop = |x: &V| -> V { (0..n).map(|i| x[(i + 1) % n] + x[(i + n - 1) % n]).collect() };
            let run = |x: &V| -> V { let mut y = vec![0.0; n]; for w in co.iter().rev() { y = hop(&y); y.iter_mut().zip(x).for_each(|(a, b)| *a += w * b); } y };
            let mut m = vec![0.0; n * n];
            for j in 0..n { let mut e = vec![0.0; n]; e[j] = 1.0; for (i, v) in run(&e).into_iter().enumerate() { m[i * n + j] = v; } }
            let x = vector(n, &mut rng);
            let (y, app) = time(20, || run(&x));
            finish(&m, n, &x, co.len() * 8 + 8, 0.0, y, app, Some(m.clone()), vec![kv("degree", J::from(co.len() - 1))])
        }
        "cp" => {
            // sum of outer products found by alternating least squares
            let n = if a.s_or("format", "all") == "all" { 8 } else { a.u_max("size", 8, 12)?.max(2) };
            let rank = a.u_max("rank", 2, 6)?.max(1);
            let f: Vec<V> = (0..3).map(|_| (0..n * rank).map(|_| rng.range(-1.0, 1.0)).collect()).collect();
            let get = |f: &[V], i: usize, j: usize, k: usize| (0..rank).map(|r| f[0][i * rank + r] * f[1][j * rank + r] * f[2][k * rank + r]).sum::<f64>();
            let t: V = (0..n * n * n).map(|q| get(&f, q / (n * n), q / n % n, q % n)).collect();
            let (g, enc) = time(1, || {
                let mut best: (f64, Vec<V>) = (f64::INFINITY, vec![]);
                for _ in 0..6 {
                    let mut g: Vec<V> = (0..3).map(|_| (0..n * rank).map(|_| rng.range(-1.0, 1.0)).collect()).collect();
                    for _ in 0..200 { for mode in 0..3 { let (p, q) = ((mode + 1) % 3, (mode + 2) % 3); let mut gram = Mat::zeros(rank, rank); for r in 0..rank { for s in 0..rank { let d = |x: &V| (0..n).map(|i| x[i * rank + r] * x[i * rank + s]).sum::<f64>(); gram.set(r, s, c(d(&g[p]) * d(&g[q]) + if r == s { 1e-12 } else { 0.0 }, 0.0)); } } for i in 0..n { let rhs: Vec<C> = (0..rank).map(|r| { let mut s = 0.0; for x in 0..n { for y in 0..n { let mut ix = [0; 3]; ix[mode] = i; ix[p] = x; ix[q] = y; s += t[(ix[0] * n + ix[1]) * n + ix[2]] * g[p][x * rank + r] * g[q][y * rank + r]; } } c(s, 0.0) }).collect(); if let Some(z) = crate::num::solve(&gram, &rhs) { for r in 0..rank { g[mode][i * rank + r] = z[r].re; } } } } }
                    let e = rel(&(0..n * n * n).map(|q| get(&g, q / (n * n), q / n % n, q % n)).collect::<V>(), &t);
                    if e < best.0 { best = (e, g); }
                    if e < 1e-8 { break; }
                }
                best.1
            });
            let (back, app) = time(5, || (0..n * n * n).map(|q| get(&g, q / (n * n), q / n % n, q % n)).collect::<V>());
            let (_, dense_us) = time(5, || t.clone());
            (Out { bytes: 3 * n * rank * 8, encode_us: enc, apply_us: app, dense_us, error: rel(&back, &t), exact: same(&back, &t), detail: vec![kv("rank", J::from(rank)), kv("shape", J::from(vec![n, n, n]))] }, n * n * n * 8)
        }
        "grammar" => {
            let n = a.u_max("size", 512, 4096)?.max(16);
            let v: Vec<u32> = if a.has("sequence") { a.uints("sequence")?.iter().map(|x| *x as u32).collect() } else { (0..n).map(|i| [0, 1, 0, 2, 0, 1, 3, 3][(i / 4) % 8]).collect() };
            if v.is_empty() || v.len() > 4096 || v.iter().any(|x| *x > 1 << 20) { return Err("a sequence has 1 to 4096 small codes".into()); }
            let ((s, r, f), enc) = time(1, || grammar(&v));
            let (back, app) = time(20, || ungrammar(&s, &r, f));
            let (_, dense_us) = time(20, || v.clone());
            (Out { bytes: 4 * s.len() + 8 * r.len(), encode_us: enc, apply_us: app, dense_us, error: if back == v { 0.0 } else { 1.0 }, exact: back == v, detail: vec![kv("rules", J::from(r.len())), kv("start_length", J::from(s.len()))] }, v.len() * 4)
        }
        "morton" | "roaring" | "perfect_hash" => {
            let n = a.u_max("entries", 20_000, 200_000)?.max(10);
            // scattered points plus one dense band, like the positions of a sparse matrix
            let mut p: Vec<(u32, u32)> = (0..n).map(|k| if k % 2 == 0 { (rng.below(4096) as u32, rng.below(4096) as u32) } else { ((k / 64) as u32 % 4096, (k % 64) as u32) }).collect();
            p.sort_unstable(); p.dedup();
            let keys: Vec<u32> = p.iter().map(|x| x.0 * 4096 + x.1).collect();
            let set: std::collections::HashSet<u32> = keys.iter().copied().collect();
            let probe: Vec<u32> = (0..2000).map(|k| if k % 2 == 0 { keys[rng.below(keys.len())] } else { rng.below(1 << 24) as u32 }).collect();
            let (truth, dense_us) = time(10, || probe.iter().filter(|x| set.contains(x)).count());
            match kind {
                "morton" => {
                    let (z, enc) = time(1, || { let mut z: Vec<u64> = p.iter().map(|x| morton(x.0, x.1)).collect(); z.sort_unstable(); z });
                    let mut back: Vec<(u32, u32)> = z.iter().map(|x| unmorton(*x)).collect();
                    back.sort_unstable();
                    // locality: distinct 64-entry pages touched by a 32×32 window
                    let pages = |order: &dyn Fn(u32, u32) -> u64| { let mut s = std::collections::HashSet::new(); for i in 0..32 { for j in 0..32 { s.insert(order(i, j) / 64); } } s.len() };
                    let mut prev = 0; let mut bytes = 0;
                    for x in &z { let mut d = x - prev; prev = *x; loop { bytes += 1; d >>= 7; if d == 0 { break; } } }
                    let (hit, app) = time(10, || probe.iter().filter(|x| z.binary_search(&morton(**x / 4096, **x % 4096)).is_ok()).count());
                    (Out { bytes, encode_us: enc, apply_us: app, dense_us, error: if hit == truth { 0.0 } else { 1.0 }, exact: back == p, detail: vec![kv("pages_touched_morton", J::from(pages(&|i, j| morton(i, j)))), kv("pages_touched_row_major", J::from(pages(&|i, j| u64::from(i) * 4096 + u64::from(j))))] }, p.len() * 8)
                }
                "roaring" => {
                    let (r, enc) = time(1, || roaring(&keys));
                    let (hit, app) = time(10, || probe.iter().filter(|x| r_has(&r, **x)).count());
                    let bytes = r.values().map(|b| 4 + match b { Box16::Array(a) => a.len() * 2, Box16::Bits(_) => 8192, Box16::Runs(r) => r.len() * 4 }).sum();
                    let kinds = |f: fn(&Box16) -> bool| r.values().filter(|b| f(b)).count();
                    (Out { bytes, encode_us: enc, apply_us: app, dense_us, error: if hit == truth { 0.0 } else { 1.0 }, exact: r_list(&r) == keys, detail: vec![kv("array_chunks", J::from(kinds(|b| matches!(b, Box16::Array(_))))), kv("bitset_chunks", J::from(kinds(|b| matches!(b, Box16::Bits(_))))), kv("run_chunks", J::from(kinds(|b| matches!(b, Box16::Runs(_)))))] }, keys.len() * 4)
                }
                _ => {
                    let k64: Vec<u64> = keys.iter().take(20_000).map(|x| u64::from(*x)).collect();
                    let m = k64.len();
                    let (d, enc) = time(1, || perfect(&k64));
                    let d = d.ok_or("no perfect hash was found")?;
                    let slot = |k: u64| (mix(k, u64::from(d[(mix(k, 0) % d.len() as u64) as usize])) % m as u64) as usize;
                    let mut table = vec![0u32; m];
                    for k in &k64 { table[slot(*k)] = *k as u32; }
                    let inside: std::collections::HashSet<u32> = k64.iter().map(|x| *x as u32).collect();
                    let truth = probe.iter().filter(|x| inside.contains(x)).count();
                    let (hit, app) = time(10, || probe.iter().filter(|x| table[slot(u64::from(**x))] == **x).count());
                    let mut s: Vec<usize> = k64.iter().map(|k| slot(*k)).collect();
                    s.sort_unstable();
                    (Out { bytes: d.len() * 4 + m * 4, encode_us: enc, apply_us: app, dense_us, error: if hit == truth { 0.0 } else { 1.0 }, exact: s == (0..m).collect::<Vec<_>>(), detail: vec![kv("keys", J::from(m)), kv("slots", J::from(m)), kv("index_bits_per_key", J::from(d.len() as f64 * 32.0 / m as f64)), kv("unknown_keys_are_rejected", J::from(true))] }, m * 16)
                }
            }
        }
        "persistent" => {
            // versions share unchanged 8×8 tiles
            let n = size.next_multiple_of(8);
            let versions = a.u_max("versions", 20, 200)?.max(2);
            let mut full: Vec<V> = vec![(0..n * n).map(|_| rng.range(-1.0, 1.0)).collect()];
            type Tile = std::sync::Arc<V>;
            let tiles = |m: &V| -> Vec<Tile> { (0..n * n / 64).map(|t| { let (r, q) = (t / (n / 8) * 8, t % (n / 8) * 8); std::sync::Arc::new((0..64).map(|k| m[(r + k / 8) * n + q + k % 8]).collect()) }).collect() };
            let mut v: Vec<Vec<Tile>> = vec![tiles(&full[0])];
            let edits: Vec<(usize, usize, f64)> = (1..versions).map(|_| (rng.below(n), rng.below(n), rng.f64())).collect();
            let ((), enc) = time(1, || for &(i, j, x) in &edits { let mut w = v[v.len() - 1].clone(); let t = &mut w[i / 8 * (n / 8) + j / 8]; let mut d = (**t).clone(); d[i % 8 * 8 + j % 8] = x; *t = std::sync::Arc::new(d); v.push(w); });
            for &(i, j, x) in &edits { let mut m = full[full.len() - 1].clone(); m[i * n + j] = x; full.push(m); }
            let read = |w: &Vec<Tile>| -> V { let mut m = vec![0.0; n * n]; for (t, d) in w.iter().enumerate() { let (r, q) = (t / (n / 8) * 8, t % (n / 8) * 8); for k in 0..64 { m[(r + k / 8) * n + q + k % 8] = d[k]; } } m };
            let ok = v.iter().zip(&full).all(|(w, m)| same(&read(w), m));
            let mut uniq = std::collections::HashSet::new();
            v.iter().flatten().for_each(|t| { uniq.insert(std::sync::Arc::as_ptr(t)); });
            let (_, app) = time(10, || read(&v[versions / 2]));
            let (_, dense_us) = time(10, || full[versions / 2].clone());
            (Out { bytes: uniq.len() * 512 + v.len() * v[0].len() * 8, encode_us: enc, apply_us: app, dense_us, error: if ok { 0.0 } else { 1.0 }, exact: ok, detail: vec![kv("versions", J::from(versions)), kv("distinct_tiles", J::from(uniq.len()))] }, versions * n * n * 8)
        }
        "bit_parallel" => {
            // one Pauli frame per bit: 64 shots move through a Clifford layer with single word operations
            let (n, shots, layers) = (a.u_max("size", 32, 256)?.max(2), 4096usize, 50);
            let w = shots / 64;
            let init: Vec<u64> = (0..2 * n * w).map(|_| rng.u64()).collect();
            let gates: Vec<(usize, usize, bool)> = (0..layers).map(|_| { let q = rng.below(n); (q, (q + 1 + rng.below(n - 1)) % n, rng.chance(0.5)) }).collect();
            let (fast, app) = time(3, || { let mut s = init.clone(); for &(q, t, h) in &gates { for k in 0..w { if h { s.swap(q * w + k, (n + q) * w + k); } else { let x = s[q * w + k]; s[t * w + k] ^= x; let z = s[(n + t) * w + k]; s[(n + q) * w + k] ^= z; } } } s });
            let bit = |s: &[u64], r: usize, k: usize| s[r * w + k / 64] >> (k % 64) & 1 == 1;
            let (slow, dense_us) = time(1, || { let mut s: Vec<bool> = (0..2 * n * shots).map(|i| bit(&init, i / shots, i % shots)).collect(); for &(q, t, h) in &gates { for k in 0..shots { if h { s.swap(q * shots + k, (n + q) * shots + k); } else { let x = s[q * shots + k]; s[t * shots + k] ^= x; let z = s[(n + t) * shots + k]; s[(n + q) * shots + k] ^= z; } } } s });
            let ok = slow.iter().enumerate().all(|(i, b)| *b == bit(&fast, i / shots, i % shots));
            (Out { bytes: init.len() * 8, encode_us: 0.0, apply_us: app, dense_us, error: if ok { 0.0 } else { 1.0 }, exact: ok, detail: vec![kv("shots_per_word", J::from(64)), kv("shots", J::from(shots))] }, 2 * n * shots)
        }
        "equivalence" => {
            // store one representative per class of blocks equal up to scale, sign, transpose or permutation
            let base: Vec<V> = (0..4).map(|_| (0..16).map(|_| f64::from(rng.below(9) as i32 - 4)).collect()).collect();
            let blocks: Vec<V> = (0..200).map(|_| { let b = &base[rng.below(4)]; let s = [1.0, -1.0, 2.0, 0.5][rng.below(4)]; let t = rng.chance(0.5); let p = [[0, 1, 2, 3], [1, 0, 3, 2], [3, 2, 1, 0]][rng.below(3)]; (0..16).map(|k| { let (i, j) = (p[k / 4], p[k % 4]); s * if t { b[j * 4 + i] } else { b[i * 4 + j] } }).collect() }).collect();
            const P: [[usize; 4]; 3] = [[0, 1, 2, 3], [1, 0, 3, 2], [3, 2, 1, 0]];
            let view = |b: &V, t: bool, p: usize| -> V { (0..16).map(|k| { let (i, j) = (P[p][k / 4], P[p][k % 4]); if t { b[j * 4 + i] } else { b[i * 4 + j] } }).collect() };
            let ((codes, table), enc) = time(1, || { let mut ix: HashMap<Vec<u64>, usize> = HashMap::new(); let mut table: Vec<V> = vec![]; let codes: Vec<(usize, bool, usize, f64)> = blocks.iter().map(|b| { let s = b.iter().copied().find(|x| *x != 0.0).unwrap_or(1.0); let mut hit = None; for t in [false, true] { for p in 0..3 { let v = view(b, t, p); let s = v.iter().copied().find(|x| *x != 0.0).unwrap_or(1.0); let key: Vec<u64> = v.iter().map(|x| (x / s + 0.0).to_bits()).collect(); if let Some(&i) = ix.get(&key) { hit = Some((i, t, p, s)); } } } hit.unwrap_or_else(|| { let v: V = b.iter().map(|x| x / s + 0.0).collect(); ix.insert(v.iter().map(|x| x.to_bits()).collect(), table.len()); table.push(v); (table.len() - 1, false, 0, s) }) }).collect(); (codes, table) });
            let (back, app) = time(10, || codes.iter().map(|(i, t, p, s)| view(&table[*i], *t, *p).iter().map(|x| x * s).collect::<V>()).collect::<Vec<_>>());
            let (_, dense_us) = time(10, || blocks.clone());
            // rescaled thirds are not always bit-exact, so report the largest difference as well
            let e = back.iter().zip(&blocks).map(|(a, b)| rel(a, b)).fold(0.0, f64::max);
            (Out { bytes: codes.len() * 12 + table.len() * 128, encode_us: enc, apply_us: app, dense_us, error: e, exact: back.iter().zip(&blocks).all(|(a, b)| a == b), detail: vec![kv("blocks", J::from(blocks.len())), kv("representatives", J::from(table.len()))] }, blocks.len() * 128)
        }
        "low_rank_operator" => {
            let r: V = (0..size * 3).map(|_| rng.range(-1.0, 1.0)).collect();
            let q: V = (0..size * 3).map(|_| rng.range(-1.0, 1.0)).collect();
            let (m, n) = vals(a, size, |i, j| (0..3).map(|k| r[i * 3 + k] * q[j * 3 + k]).sum())?;
            let x = vector(n, &mut rng);
            let ((u, v, k), enc) = time(1, || low_rank(&m, n, n, tol));
            let (y, app) = time(20, || { let t: V = v.chunks(n).map(|r| r.iter().zip(&x).map(|(a, b)| a * b).sum()).collect(); u.chunks(k.max(1)).map(|r| r.iter().zip(&t).map(|(a, b)| a * b).sum()).collect::<V>() });
            finish(&m, n, &x, (u.len() + v.len()) * 8, enc, y, app, None, vec![kv("rank", J::from(k))])
        }
        o => return Err(format!("unknown format '{o}'; formats: {}", KINDS.join(", "))),
    })
}
const KINDS: [&str; 17] = ["hierarchical", "hss", "low_rank_operator", "cp", "circulant", "toeplitz", "block_diagonal", "symmetry", "polynomial", "grammar", "morton", "roaring", "perfect_hash", "persistent", "bit_parallel", "equivalence", "all"];
fn compact_format(a: &J) -> R {
    let kind = a.s_or("format", "toeplitz");
    let one = |k: &str| -> R { let (o, dense) = study(k, a)?; let mut f = vec![("format".to_string(), J::from(k)), ("round_trip_exact".into(), J::from(o.exact)), ("relative_error".into(), J::from(o.error)), ("bytes".into(), J::from(o.bytes)), ("plain_bytes".into(), J::from(dense)), ("smaller".into(), J::from(o.bytes < dense)), ("encode_us".into(), J::from(o.encode_us)), ("use_us".into(), J::from(o.apply_us)), ("plain_use_us".into(), J::from(o.dense_us)), ("uses_to_repay_encoding".into(), if o.apply_us < o.dense_us { J::from((o.encode_us / (o.dense_us - o.apply_us)).ceil()) } else { J::Null })]; f.extend(o.detail); Ok(J::Obj(f)) };
    if kind == "all" { return Ok(obj! {"results" => J::Arr(KINDS[..16].iter().map(|k| one(k)).collect::<R<Vec<_>>>()?), "note" => "times are from this run on this machine; a format that is not smaller or not faster is reported as such"}); }
    one(kind)
}

pub const OPS: &[Op] = &[
    Op { name: "compact_format", group: "Matrix storage", summary: "Sixteen compact matrix and index formats with exactness, bytes and timings against the plain form", run: compact_format,
        ids: "AR-054 AR-055 AR-058 AR-062 AR-063 AR-064 AR-065 AR-067 AR-071 AR-072 AR-073 AR-075 AR-076 AR-077 AR-079", partial: "AR-019", example: r#"{"format":"all","size":32,"entries":2000}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    fn f(kind: &str, extra: &str) -> J { crate::call("compact_format", &J::parse(&format!(r#"{{"format":"{kind}"{extra}}}"#)).unwrap()).unwrap_or_else(|e| panic!("{kind}: {e}")) }
    #[test]
    fn compact_format__exact_ones_round_trip() {
        for k in ["circulant", "toeplitz", "block_diagonal", "symmetry", "polynomial", "grammar", "morton", "roaring", "perfect_hash", "persistent", "bit_parallel", "equivalence"] {
            let r = f(k, "");
            assert!(r.b_or("round_trip_exact", false), "{k}: {r}");
            assert!(r.f("relative_error").unwrap() < 1e-12, "{k}: {r}");
            assert!(r.f("encode_us").unwrap() >= 0.0 && r.f("use_us").unwrap() > 0.0 && r.f("plain_use_us").unwrap() > 0.0);
            if k != "bit_parallel" { assert!(r.b_or("smaller", false), "{k}: {r}"); }
        }
    }
    #[test]
    fn compact_format__approximations_respect_the_tolerance() {
        for k in ["hierarchical", "hss"] { let (a, b) = (f(k, r#","tolerance":1e-2,"size":128"#), f(k, r#","tolerance":1e-8,"size":128"#)); assert!(a.f("relative_error").unwrap() < 0.05 && b.f("relative_error").unwrap() < 1e-6, "{k} {a} {b}"); assert!(a.f("bytes").unwrap() < b.f("bytes").unwrap() && a.b_or("smaller", false)); }
        assert!(f("cp", "").f("relative_error").unwrap() < 1e-4);
        let r = f("low_rank_operator", "");
        assert!(r.f("rank").unwrap() == 3.0 && r.f("relative_error").unwrap() < 1e-10);
        // a random matrix has no structure: it must not be reported as smaller
        let mut g = Rng::new(3);
        let m = J::Arr((0..32).map(|_| J::from((0..32).map(|_| g.range(-1.0, 1.0)).collect::<Vec<f64>>())).collect());
        let r = crate::call("compact_format", &obj! {"format" => "low_rank_operator", "matrix" => m}).unwrap();
        assert!(!r.b_or("smaller", true));
    }
}
