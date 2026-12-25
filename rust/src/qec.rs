//! Error correction: CSS code families, distances, decoders, memory experiments,
//! fault propagation, magic states and surface-code resource estimates.
use crate::circuit::{Circuit, Gate};
use crate::json::{J, R};
use crate::num::{Rng, C};
use crate::{obj, Op};
use std::collections::{BTreeMap, VecDeque};

pub type Bits = Vec<u64>;
fn words(n: usize) -> usize { n.div_ceil(64) }
fn zero(n: usize) -> Bits { vec![0; words(n)] }
fn get(v: &Bits, i: usize) -> bool { v[i / 64] >> (i % 64) & 1 == 1 }
fn flip(v: &mut Bits, i: usize) { v[i / 64] ^= 1 << (i % 64); }
fn xor(a: &mut Bits, b: &Bits) { for (x, y) in a.iter_mut().zip(b) { *x ^= y; } }
fn weight(v: &Bits) -> usize { v.iter().map(|w| w.count_ones() as usize).sum() }
fn dot(a: &Bits, b: &Bits) -> bool { a.iter().zip(b).map(|(x, y)| (x & y).count_ones()).sum::<u32>() % 2 == 1 }
fn from_support(n: usize, s: &[usize]) -> Bits { let mut v = zero(n); for &i in s { flip(&mut v, i); } v }
fn support(v: &Bits, n: usize) -> Vec<usize> { (0..n).filter(|&i| get(v, i)).collect() }

/// Reduced row echelon form; returns the non-zero rows and their pivot columns.
fn rref(rows: &[Bits], n: usize, order: Option<&[usize]>) -> (Vec<Bits>, Vec<usize>) {
    let mut m: Vec<Bits> = rows.to_vec();
    let mut pivots = vec![];
    let mut r = 0;
    for k in 0..n {
        let c = order.map_or(k, |o| o[k]);
        let Some(p) = (r..m.len()).find(|&i| get(&m[i], c)) else { continue };
        m.swap(r, p);
        let row = m[r].clone();
        for (i, other) in m.iter_mut().enumerate() { if i != r && get(other, c) { xor(other, &row); } }
        pivots.push(c);
        r += 1;
    }
    m.truncate(r);
    (m, pivots)
}
fn kernel(rows: &[Bits], n: usize) -> Vec<Bits> {
    let (m, piv) = rref(rows, n, None);
    (0..n).filter(|c| !piv.contains(c)).map(|free| { let mut v = zero(n); flip(&mut v, free); for (row, &p) in m.iter().zip(&piv) { if get(row, free) { flip(&mut v, p); } } v }).collect()
}
fn reduce(v: &Bits, basis: &(Vec<Bits>, Vec<usize>)) -> Bits { let mut x = v.clone(); for (row, &p) in basis.0.iter().zip(&basis.1) { if get(&x, p) { xor(&mut x, row); } } x }
fn in_span(v: &Bits, basis: &(Vec<Bits>, Vec<usize>)) -> bool { weight(&reduce(v, basis)) == 0 }
/// Vectors in ker(h) that are independent modulo the row space of `other`.
fn logicals(h: &[Bits], other: &[Bits], n: usize) -> Vec<Bits> {
    let mut span = rref(other, n, None);
    let mut out = vec![];
    for v in kernel(h, n) {
        if !in_span(&v, &span) {
            out.push(v.clone());
            let mut rows = span.0.clone();
            rows.push(v);
            span = rref(&rows, n, None);
        }
    }
    out
}

#[derive(Clone)]
pub struct Code { pub name: String, pub n: usize, pub hx: Vec<Bits>, pub hz: Vec<Bits> }

impl Code {
    fn build(name: impl Into<String>, n: usize, hx: Vec<Vec<usize>>, hz: Vec<Vec<usize>>) -> R<Code> {
        let code = Code { name: name.into(), n, hx: hx.iter().map(|s| from_support(n, s)).collect(), hz: hz.iter().map(|s| from_support(n, s)).collect() };
        if code.hx.iter().any(|x| code.hz.iter().any(|z| dot(x, z))) { return Err("the X and Z checks do not commute".into()); }
        Ok(code)
    }
    pub fn k(&self) -> usize { self.n - rref(&self.hx, self.n, None).0.len() - rref(&self.hz, self.n, None).0.len() }
    /// Minimum weight of a logical operator of one type: exact by enumeration when affordable.
    pub fn distance(&self, x_type: bool, rng: &mut Rng) -> (usize, bool) {
        // an X logical commutes with Z checks and is not a product of X checks
        let (h, other) = if x_type { (&self.hz, &self.hx) } else { (&self.hx, &self.hz) };
        let span = rref(other, self.n, None);
        let mut best = logicals(h, other, self.n).iter().map(weight).min().unwrap_or(0);
        if best == 0 { return (0, true); }
        // randomised information-set search for an upper bound
        let ker = kernel(h, self.n);
        for _ in 0..200 {
            let mut order: Vec<usize> = (0..self.n).collect();
            for i in (1..self.n).rev() { order.swap(i, rng.below(i + 1)); }
            for v in rref(&ker, self.n, Some(&order)).0 { if weight(&v) < best && !in_span(&v, &span) { best = weight(&v); } }
        }
        // prove it by checking that nothing lighter exists
        let mut budget = 3_000_000usize;
        let cols: Vec<Bits> = (0..self.n).map(|q| { let mut s = zero(h.len()); for (i, row) in h.iter().enumerate() { if get(row, q) { flip(&mut s, i); } } s }).collect();
        for w in 1..best {
            let mut pick: Vec<usize> = (0..w).collect();
            loop {
                if budget == 0 { return (best, false); }
                budget -= 1;
                let mut s = zero(h.len());
                for &q in &pick { xor(&mut s, &cols[q]); }
                if weight(&s) == 0 && !in_span(&from_support(self.n, &pick), &span) { return (w, true); }
                let Some(i) = (0..w).rev().find(|&i| pick[i] < self.n - w + i) else { break };
                pick[i] += 1;
                for j in i + 1..w { pick[j] = pick[j - 1] + 1; }
            }
        }
        (best, true)
    }
}

fn cyclic(l: usize, m: usize, terms: &[(usize, usize)]) -> Vec<Vec<usize>> {
    // row (i, j) of a polynomial in x (shift of i) and y (shift of j)
    (0..l * m).map(|r| { let (i, j) = (r / m, r % m); terms.iter().map(|&(a, b)| ((i + a) % l) * m + (j + b) % m).collect() }).collect()
}
fn transpose(rows: &[Vec<usize>], cols: usize) -> Vec<Vec<usize>> { let mut t = vec![vec![]; cols]; for (i, r) in rows.iter().enumerate() { for &c in r { t[c].push(i); } } t }
/// Hypergraph product of two parity-check matrices.
pub fn hgp(name: &str, h1: &[Vec<usize>], n1: usize, h2: &[Vec<usize>], n2: usize) -> R<Code> {
    let (m1, m2) = (h1.len(), h2.len());
    if n1 * n2 + m1 * m2 > 512 { return Err("the product code would exceed 512 qubits".into()); }
    let (t1, t2) = (transpose(h1, n1), transpose(h2, n2));
    let q = |a: usize, b: usize| a * n2 + b;
    let p = |c: usize, d: usize| n1 * n2 + c * m2 + d;
    let hx = (0..m1).flat_map(|i| (0..n2).map(move |j| (i, j))).map(|(i, j)| h1[i].iter().map(|&a| q(a, j)).chain(t2[j].iter().map(|&d| p(i, d))).collect()).collect();
    let hz = (0..n1).flat_map(|i| (0..m2).map(move |j| (i, j))).map(|(i, j)| h2[j].iter().map(|&b| q(i, b)).chain(t1[i].iter().map(|&c| p(c, j))).collect()).collect();
    Code::build(name, n1 * n2 + m1 * m2, hx, hz)
}
fn ring(d: usize, closed: bool) -> Vec<Vec<usize>> { (0..if closed { d } else { d - 1 }).map(|i| vec![i, (i + 1) % d]).collect() }

/// Named code families.
pub fn family(a: &J) -> R<Code> {
    let name = a.s("code")?;
    let d = a.u_max("distance", 3, 15)?.max(2);
    match name {
        "repetition" => Code::build(format!("repetition d={d}"), d, vec![], ring(d, false)),
        "shor" => Code::build("Shor [[9,1,3]]", 9, vec![(0..6).collect(), (3..9).collect()], vec![vec![0, 1], vec![1, 2], vec![3, 4], vec![4, 5], vec![6, 7], vec![7, 8]]),
        "steane" | "color" => { let h = vec![vec![3, 4, 5, 6], vec![1, 2, 5, 6], vec![0, 2, 4, 6]]; Code::build(if name == "color" { "triangular colour code d=3" } else { "Steane [[7,1,3]]" }, 7, h.clone(), h) }
        "surface" => {
            let d = d | 1;
            let (mut hx, mut hz) = (vec![], vec![]);
            // rotated surface code: plaquettes on a (d+1)×(d+1) dual grid
            for r in 0..=d { for c in 0..=d {
                let cells: Vec<usize> = [(r as isize - 1, c as isize - 1), (r as isize - 1, c as isize), (r as isize, c as isize - 1), (r as isize, c as isize)].iter().filter(|(y, x)| *y >= 0 && *x >= 0 && (*y as usize) < d && (*x as usize) < d).map(|(y, x)| *y as usize * d + *x as usize).collect();
                let is_x = (r + c) % 2 == 0;
                let boundary_ok = if r == 0 || r == d { is_x } else if c == 0 || c == d { !is_x } else { true };
                if cells.len() >= 2 && boundary_ok { if is_x { hx.push(cells) } else { hz.push(cells) } }
            } }
            Code::build(format!("rotated surface d={d}"), d * d, hx, hz)
        }
        "toric" => { let h = ring(d, true); let mut c = hgp("toric", &h, d, &h, d)?; c.name = format!("toric d={d}"); Ok(c) }
        "hypergraph_product" => { let h = if a.has("h") { a.rows("h")?.iter().map(|r| r.iter().enumerate().filter(|x| *x.1 != 0.0).map(|x| x.0).collect()).collect() } else { vec![vec![0, 1, 3], vec![1, 2, 4], vec![0, 2, 5]] }; let n = h.iter().flatten().max().map_or(0, |m: &usize| m + 1); hgp("hypergraph product", &h, n, &h, n) }
        "bacon_shor" => {
            // stabilisers of the subsystem code: pairs of adjacent columns (X) and rows (Z)
            let hx = (0..d - 1).map(|c| (0..d).flat_map(|r| [r * d + c, r * d + c + 1]).collect()).collect();
            let hz = (0..d - 1).map(|r| (0..d).flat_map(|c| [r * d + c, (r + 1) * d + c]).collect()).collect();
            Code::build(format!("Bacon-Shor {d}x{d}"), d * d, hx, hz)
        }
        "bivariate_bicycle" | "lifted_product" => {
            let (l, m) = (a.u_max("l", 6, 16)?.max(2), a.u_max("m", 6, 16)?.max(1));
            let read = |k: &str, d: &[(usize, usize)]| -> R<Vec<(usize, usize)>> { if a.has(k) { Ok(a.rows(k)?.iter().map(|t| (t[0] as usize, t.get(1).copied().unwrap_or(0.0) as usize)).collect()) } else { Ok(d.to_vec()) } };
            // defaults give the [[72,12,6]] code
            let (ta, tb) = if name == "lifted_product" { (read("a", &[(0, 0), (1, 0)])?, read("b", &[(0, 0), (0, 1)])?) } else { (read("a", &[(3, 0), (0, 1), (0, 2)])?, read("b", &[(0, 3), (1, 0), (2, 0)])?) };
            let (ma, mb) = (cyclic(l, m, &ta), cyclic(l, m, &tb));
            let n = l * m;
            let (tma, tmb) = (transpose(&ma, n), transpose(&mb, n));
            let hx = (0..n).map(|i| ma[i].iter().copied().chain(mb[i].iter().map(|&c| n + c)).collect()).collect();
            let hz = (0..n).map(|i| tmb[i].iter().copied().chain(tma[i].iter().map(|&c| n + c)).collect()).collect();
            Code::build(if name == "lifted_product" { "quasi-cyclic lifted product" } else { "bivariate bicycle" }, 2 * n, hx, hz)
        }
        "css" => {
            let n = a.u_max("n", 0, 256)?;
            let read = |k: &str| -> R<Vec<Vec<usize>>> { Ok(a.arr(k)?.iter().map(|r| crate::json::nums(r, k).map(|v| v.into_iter().map(|x| x as usize).collect::<Vec<_>>())).collect::<R<_>>()?) };
            let (hx, hz) = (read("hx")?, read("hz")?);
            if n == 0 || hx.iter().chain(&hz).flatten().any(|&q| q >= n) { return Err("give 'n' and check supports inside it".into()); }
            Code::build("custom CSS", n, hx, hz)
        }
        other => Err(format!("unknown code '{other}'")),
    }
}

/// One CNOT per check entry on a dedicated ancilla; X checks use a Hadamard sandwich.
fn extraction_circuit(code: &Code) -> Circuit {
    let mz = code.hz.len();
    let mut c = Circuit::new(code.n + mz + code.hx.len());
    for (i, row) in code.hz.iter().enumerate() { for q in support(row, code.n) { c.g("cx", &[q, code.n + i]); } c.measure(code.n + i, i); }
    for (i, row) in code.hx.iter().enumerate() { let a = code.n + mz + i; c.g("h", &[a]); for q in support(row, code.n) { c.g("cx", &[a, q]); } c.g("h", &[a]); c.measure(a, mz + i); }
    c
}

fn qec_code(a: &J) -> R {
    let code = family(a)?;
    let mut rng = Rng::new(1);
    let (dx, ex) = code.distance(true, &mut rng);
    let (dz, ez) = code.distance(false, &mut rng);
    let rows = |v: &[Bits]| J::Arr(v.iter().map(|r| J::from(support(r, code.n))).collect());
    // transversal gates preserve the stabiliser group only under these conditions
    let sx = rref(&code.hx, code.n, None);
    let sz = rref(&code.hz, code.n, None);
    let self_dual = code.hx.iter().all(|r| in_span(r, &sz)) && code.hz.iter().all(|r| in_span(r, &sx));
    let doubly_even = self_dual && code.hx.iter().all(|r| weight(r) % 4 == 0);
    let gates = obj! {"pauli" => true, "cnot_between_two_blocks" => true, "hadamard" => self_dual, "phase_s" => doubly_even};
    let circ = extraction_circuit(&code);
    Ok(obj! {"name" => code.name.clone(), "n" => code.n, "k" => code.k(), "distance_x" => dx, "distance_z" => dz, "distance" => dx.min(dz), "distance_is_exact" => ex && ez,
        "x_checks" => rows(&code.hx), "z_checks" => rows(&code.hz), "logical_x" => rows(&logicals(&code.hz, &code.hx, code.n)), "logical_z" => rows(&logicals(&code.hx, &code.hz, code.n)),
        "max_check_weight" => code.hx.iter().chain(&code.hz).map(weight).max().unwrap_or(0), "transversal" => gates, "extraction" => obj!{"qubits" => circ.n, "cnots" => circ.ops.iter().filter(|g| g.name == "cx").count(), "depth" => circ.depth(), "circuit" => if circ.ops.len() <= 300 { circ.to_json() } else { J::Null }}})
}

// ── decoders ────────────────────────────────────────────────────────────────
/// Decoding problem: H e = s over columns with independent priors.
pub struct Problem { pub rows: usize, pub cols: Vec<Vec<usize>>, pub p: Vec<f64> }

impl Problem {
    pub fn of(h: &[Bits], n: usize, p: f64) -> Problem { Problem { rows: h.len(), cols: (0..n).map(|q| (0..h.len()).filter(|&i| get(&h[i], q)).collect()).collect(), p: vec![p; n] } }
    pub fn syndrome(&self, e: &[bool]) -> Vec<bool> { let mut s = vec![false; self.rows]; for (c, &on) in e.iter().enumerate() { if on { for &r in &self.cols[c] { s[r] ^= true; } } } s }
    pub fn is_graph(&self) -> bool { self.cols.iter().all(|c| c.len() <= 2) }
    fn adjacency(&self) -> Vec<Vec<(usize, usize)>> {
        let boundary = self.rows;
        let mut adj = vec![vec![]; self.rows + 1];
        for (c, col) in self.cols.iter().enumerate() {
            let (a, b) = match col.as_slice() { [a] => (*a, boundary), [a, b] => (*a, *b), _ => continue };
            adj[a].push((b, c));
            adj[b].push((a, c));
        }
        adj
    }
}

/// Minimum-weight perfect matching: exact up to 16 defects, nearest-pair greedy beyond.
pub fn matching(pr: &Problem, s: &[bool]) -> Option<(Vec<bool>, bool)> {
    let adj = pr.adjacency();
    let boundary = pr.rows;
    let defects: Vec<usize> = (0..pr.rows).filter(|&i| s[i]).collect();
    let n = defects.len();
    let paths: Vec<(Vec<f64>, Vec<(usize, usize)>)> = defects.iter().map(|&start| {
        let mut dist = vec![f64::INFINITY; pr.rows + 1];
        let mut via = vec![(usize::MAX, usize::MAX); pr.rows + 1];
        dist[start] = 0.0;
        let mut q = VecDeque::from([start]);
        while let Some(u) = q.pop_front() {
            if u == boundary && u != start { continue; }
            for &(v, c) in &adj[u] { let d = dist[u] + ((1.0 - pr.p[c]) / pr.p[c]).ln().max(1e-6); if d < dist[v] - 1e-12 { dist[v] = d; via[v] = (u, c); q.push_back(v); } }
        }
        (dist, via)
    }).collect();
    let exact = n <= 16;
    let mut pairs: Vec<(usize, Option<usize>)> = vec![];
    if exact {
        let full = (1usize << n) - 1;
        let mut best = vec![(f64::INFINITY, 0usize, usize::MAX); full + 1];
        best[0].0 = 0.0;
        for mask in 0..=full {
            if !best[mask].0.is_finite() || mask == full { continue; }
            let i = (!mask).trailing_zeros() as usize;
            let mut relax = |next: usize, cost: f64, j: usize| { if best[mask].0 + cost < best[next].0 { best[next] = (best[mask].0 + cost, mask, j); } };
            relax(mask | 1 << i, paths[i].0[boundary], usize::MAX);
            for j in i + 1..n { if mask >> j & 1 == 0 { relax(mask | 1 << i | 1 << j, paths[i].0[defects[j]], j); } }
        }
        if !best[full].0.is_finite() { return None; }
        let mut mask = full;
        while mask != 0 {
            let (_, prev, j) = best[mask];
            let i = (!prev).trailing_zeros() as usize;
            pairs.push((i, (j != usize::MAX).then_some(j)));
            mask = prev;
        }
    } else {
        let mut free: Vec<bool> = vec![true; n];
        let mut options: Vec<(f64, usize, Option<usize>)> = (0..n).map(|i| (paths[i].0[boundary], i, None)).collect();
        for i in 0..n { for j in i + 1..n { options.push((paths[i].0[defects[j]], i, Some(j))); } }
        options.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (d, i, j) in options { if d.is_finite() && free[i] && j.is_none_or(|j| free[j]) { free[i] = false; if let Some(j) = j { free[j] = false; } pairs.push((i, j)); } }
        if free.iter().any(|&f| f) { return None; }
    }
    let mut e = vec![false; pr.cols.len()];
    for (i, j) in pairs {
        let mut v = j.map_or(boundary, |j| defects[j]);
        while v != defects[i] { let (u, c) = paths[i].1[v]; if c == usize::MAX { return None; } e[c] ^= true; v = u; }
    }
    Some((e, exact))
}

/// Union-find decoder: grow clusters around defects, then peel a spanning forest.
pub fn union_find(pr: &Problem, s: &[bool], erased: &[bool]) -> Option<Vec<bool>> {
    let n = pr.rows + 1;
    let boundary = pr.rows;
    let edges: Vec<Option<(usize, usize)>> = pr.cols.iter().map(|c| match c.as_slice() { [a] => Some((*a, boundary)), [a, b] => Some((*a, *b)), _ => None }).collect();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(p: &mut [usize], x: usize) -> usize { let mut r = x; while p[r] != r { r = p[r]; } let mut y = x; while p[y] != r { let nx = p[y]; p[y] = r; y = nx; } r }
    let mut growth: Vec<u8> = (0..edges.len()).map(|i| if erased.get(i) == Some(&true) { 2 } else { 0 }).collect();
    let join = |p: &mut [usize], a: usize, b: usize| { let (x, y) = (find(p, a), find(p, b)); if x != y { p[x] = y; } };
    for (i, e) in edges.iter().enumerate() { if growth[i] == 2 { if let Some((a, b)) = e { join(&mut parent, *a, *b); } } }
    loop {
        let mut odd = vec![false; n];
        for (v, &d) in s.iter().enumerate() { if d { let r = find(&mut parent, v); odd[r] ^= true; } }
        let b = find(&mut parent, boundary);
        odd[b] = false;
        if !odd.iter().any(|&o| o) { break; }
        let mut grew = false;
        let mut full = vec![];
        for (i, e) in edges.iter().enumerate() {
            let Some((a, c)) = e else { continue };
            if growth[i] >= 2 { continue; }
            let step = u8::from(odd[find(&mut parent, *a)]) + u8::from(odd[find(&mut parent, *c)]);
            if step > 0 { grew = true; growth[i] = (growth[i] + step).min(2); if growth[i] == 2 { full.push((*a, *c)); } }
        }
        for (a, c) in full { join(&mut parent, a, c); }
        if !grew { return None; }
    }
    // peeling: spanning forest over grown edges, rooted at the boundary first
    let mut adj = vec![vec![]; n];
    for (i, e) in edges.iter().enumerate() { if growth[i] >= 2 { if let Some((a, b)) = e { adj[*a].push((*b, i)); adj[*b].push((*a, i)); } } }
    let mut seen = vec![false; n];
    let mut order = vec![];
    for root in std::iter::once(boundary).chain(0..pr.rows) {
        if seen[root] { continue; }
        seen[root] = true;
        let mut q = VecDeque::from([root]);
        while let Some(u) = q.pop_front() { for &(v, i) in &adj[u] { if !seen[v] { seen[v] = true; order.push((v, u, i)); q.push_back(v); } } }
    }
    let mut defect: Vec<bool> = s.to_vec();
    defect.push(false);
    let mut out = vec![false; pr.cols.len()];
    for &(v, u, i) in order.iter().rev() { if defect[v] { out[i] ^= true; defect[v] = false; defect[u] ^= true; } }
    (0..pr.rows).all(|v| !defect[v]).then_some(out)
}

/// Min-sum belief propagation followed by ordered-statistics post-processing.
pub fn bp_osd(pr: &Problem, s: &[bool], iters: usize) -> Option<(Vec<bool>, bool)> {
    let n = pr.cols.len();
    let prior: Vec<f64> = pr.p.iter().map(|&p| ((1.0 - p) / p).ln()).collect();
    let mut checks: Vec<Vec<(usize, usize)>> = vec![vec![]; pr.rows];
    for (c, col) in pr.cols.iter().enumerate() { for (k, &r) in col.iter().enumerate() { checks[r].push((c, k)); } }
    let mut to_var: Vec<Vec<f64>> = pr.cols.iter().map(|c| vec![0.0; c.len()]).collect();
    let mut post = prior.clone();
    for _ in 0..iters {
        let from_var: Vec<Vec<f64>> = (0..n).map(|c| to_var[c].iter().map(|m| post[c] - m).collect()).collect();
        for (r, members) in checks.iter().enumerate() {
            let mut sign = if s[r] { -1.0 } else { 1.0 };
            let (mut m1, mut m2) = (f64::INFINITY, f64::INFINITY);
            for &(c, k) in members { let v = from_var[c][k]; if v < 0.0 { sign = -sign; } let a = v.abs(); if a < m1 { m2 = m1; m1 = a; } else if a < m2 { m2 = a; } }
            for &(c, k) in members { let v = from_var[c][k]; let mine = if v < 0.0 { -sign } else { sign }; to_var[c][k] = 0.8 * mine * if v.abs() == m1 { m2 } else { m1 }.min(50.0); }
        }
        for c in 0..n { post[c] = prior[c] + to_var[c].iter().sum::<f64>(); }
        let guess: Vec<bool> = post.iter().map(|&v| v < 0.0).collect();
        if pr.syndrome(&guess) == s { return Some((guess, true)); }
    }
    // OSD-0: solve with the most likely columns as pivots
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| post[a].total_cmp(&post[b]));
    let rows: Vec<Bits> = (0..pr.rows).map(|r| { let mut v = zero(n + 1); for &(c, _) in &checks[r] { flip(&mut v, c); } if s[r] { flip(&mut v, n); } v }).collect();
    let (m, piv) = rref(&rows, n + 1, Some(&order.iter().copied().chain([n]).collect::<Vec<_>>()));
    if piv.contains(&n) { return None; }
    let mut e = vec![false; n];
    for (row, &p) in m.iter().zip(&piv) { e[p] = get(row, n); }
    Some((e, false))
}

fn decode_with(kind: &str, pr: &Problem, s: &[bool], table: &BTreeMap<Vec<bool>, Vec<bool>>) -> Option<Vec<bool>> {
    match kind {
        "matching" => matching(pr, s).map(|x| x.0),
        "union_find" => union_find(pr, s, &[]),
        "lookup" => table.get(s).cloned(),
        _ => bp_osd(pr, s, 30).map(|x| x.0),
    }
}
/// Minimum-weight correction for every syndrome reachable by light errors.
fn lookup_table(pr: &Problem, max_weight: usize) -> BTreeMap<Vec<bool>, Vec<bool>> {
    let n = pr.cols.len();
    let mut t = BTreeMap::new();
    let mut frontier: Vec<Vec<usize>> = vec![vec![]];
    for w in 0..=max_weight {
        for s in &frontier { let mut e = vec![false; n]; for &q in s { e[q] = true; } t.entry(pr.syndrome(&e)).or_insert(e); }
        if w == max_weight || t.len() >= 1 << pr.rows.min(20) { break; }
        frontier = frontier.iter().flat_map(|s| (s.last().map_or(0, |&l| l + 1)..n).map(move |q| { let mut x = s.clone(); x.push(q); x })).take(2_000_000).collect();
    }
    t
}
fn pick_decoder<'a>(a: &'a J, pr: &Problem) -> R<&'a str> {
    let d = a.s_or("decoder", if pr.is_graph() { "matching" } else { "bp_osd" });
    if !["matching", "union_find", "lookup", "bp_osd"].contains(&d) { return Err("decoder is matching, union_find, lookup or bp_osd".into()); }
    if matches!(d, "matching" | "union_find") && !pr.is_graph() { return Err(format!("{d} needs every error to touch at most two checks; use bp_osd or lookup for this code")); }
    if d == "lookup" && pr.cols.len() > 40 { return Err("lookup decoding is limited to 40 qubits".into()); }
    Ok(d)
}

fn decode(a: &J) -> R {
    let code = family(a)?;
    let pr = Problem::of(&code.hz, code.n, a.f_or("error_probability", 0.05)?.clamp(1e-9, 0.49));
    let errors = a.uints("error_qubits")?;
    if errors.iter().any(|&q| q >= code.n) { return Err("error qubit out of range".into()); }
    let mut e = vec![false; code.n];
    for q in errors { e[q] ^= true; }
    let s = pr.syndrome(&e);
    let kind = pick_decoder(a, &pr)?;
    let erasures = if a.has("erased_qubits") { let mut v = vec![false; code.n]; for q in a.uints("erased_qubits")? { if q < code.n { v[q] = true; } } Some(v) } else { None };
    let table = if kind == "lookup" { lookup_table(&pr, 4) } else { BTreeMap::new() };
    let t = std::time::Instant::now();
    let correction = match &erasures { Some(er) if pr.is_graph() => union_find(&pr, &s, er), Some(_) => return Err("erasure decoding needs a graph-like code".into()), None => decode_with(kind, &pr, &s, &table) }.ok_or("the decoder found no correction")?;
    let us = t.elapsed().as_secs_f64() * 1e6;
    let mut residual = zero(code.n);
    for q in 0..code.n { if e[q] != correction[q] { flip(&mut residual, q); } }
    let stabilizer = rref(&code.hx, code.n, None);
    Ok(obj! {"syndrome" => s.iter().map(|&b| usize::from(b)).collect::<Vec<_>>(), "correction" => (0..code.n).filter(|&q| correction[q]).collect::<Vec<_>>(), "syndrome_cleared" => pr.syndrome(&correction) == s,
        "logical_error" => !in_span(&residual, &stabilizer), "decoder" => if erasures.is_some() { "union_find with erasures" } else { kind }, "latency_us" => us})
}

/// Monte Carlo memory experiment; repeated noisy measurement is decoded in space-time.
pub fn logical_rate(code: &Code, p: f64, q_meas: f64, rounds: usize, shots: usize, decoder: &str, erasure: f64, rng: &mut Rng) -> R<(usize, f64)> {
    let base = Problem::of(&code.hz, code.n, p.clamp(1e-9, 0.49));
    let m = code.hz.len();
    let st = if rounds > 1 {
        // detector error model: data errors per round (space edges) and readout errors (time edges)
        let mut cols = vec![];
        let mut probs = vec![];
        for t in 0..rounds { for col in &base.cols { cols.push(col.iter().map(|&r| t * m + r).collect()); probs.push(p.clamp(1e-9, 0.49)); } if t + 1 < rounds { for r in 0..m { cols.push(vec![t * m + r, (t + 1) * m + r]); probs.push(q_meas.clamp(1e-9, 0.49)); } } }
        Problem { rows: rounds * m, cols, p: probs }
    } else { base };
    let table = if decoder == "lookup" { lookup_table(&st, 4) } else { BTreeMap::new() };
    let stabilizer = rref(&code.hx, code.n, None);
    let mut failures = 0;
    let mut spent = 0.0;
    for _ in 0..shots {
        let erased: Vec<bool> = if erasure > 0.0 { (0..st.cols.len()).map(|_| rng.chance(erasure)).collect() } else { vec![] };
        let e: Vec<bool> = st.p.iter().enumerate().map(|(i, &pe)| if erased.get(i) == Some(&true) { rng.chance(0.5) } else { rng.chance(pe) }).collect();
        let s = st.syndrome(&e);
        let t = std::time::Instant::now();
        let fix = if erasure > 0.0 { union_find(&st, &s, &erased) } else { decode_with(decoder, &st, &s, &table) };
        spent += t.elapsed().as_secs_f64() * 1e6;
        let Some(fix) = fix else { failures += 1; continue };
        let mut residual = zero(code.n);
        let block = code.n + m;
        for (i, (&a, &b)) in e.iter().zip(&fix).enumerate() {
            if a != b { let k = if rounds > 1 { i % block } else { i }; if k < code.n { flip(&mut residual, k); } }
        }
        if weight(&reduce(&residual, &stabilizer)) != 0 { failures += 1; }
    }
    Ok((failures, spent / shots.max(1) as f64))
}

fn threshold_study(a: &J) -> R {
    let distances = if a.has("distances") { a.uints("distances")? } else { vec![3, 5] };
    let ps = if a.has("probabilities") { a.floats("probabilities")? } else { vec![0.01, 0.05, 0.1, 0.15] };
    if distances.len() > 5 || ps.len() > 10 || distances.iter().any(|&d| !(2..=11).contains(&d)) || ps.iter().any(|&p| !(0.0..0.5).contains(&p)) { return Err("up to 5 distances (2..11) and 10 probabilities below 0.5".into()); }
    let shots = a.u_max("shots", 2000, 200_000)?.max(10);
    let erasure = a.f_or("erasure_probability", 0.0)?;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let mut rows = vec![];
    let mut curve: BTreeMap<usize, Vec<f64>> = BTreeMap::new();
    for &d in &distances {
        let code = family(&obj! {"code" => a.s_or("code", "surface"), "distance" => d})?;
        let rounds = a.u_max("rounds", 1, 25)?.max(1);
        for &p in &ps {
            let pr = Problem::of(&code.hz, code.n, p.max(1e-9));
            let decoder = pick_decoder(a, &pr)?;
            let (f, us) = logical_rate(&code, p, a.f_or("measurement_error", p)?, rounds, shots, decoder, erasure, &mut rng)?;
            let rate = f as f64 / shots as f64;
            let half = 1.96 * (rate * (1.0 - rate) / shots as f64).sqrt();
            curve.entry(d).or_default().push(rate);
            rows.push(obj! {"distance" => d, "physical_error" => p, "logical_error" => rate, "interval95" => vec![(rate - half).max(0.0), rate + half], "failures" => f, "shots" => shots, "mean_decoder_us" => us});
        }
    }
    let mut threshold = None;
    if curve.len() >= 2 {
        let (small, large) = (curve.values().next().cloned().unwrap_or_default(), curve.values().last().cloned().unwrap_or_default());
        for i in 1..ps.len() { if large[i - 1] < small[i - 1] && large[i] >= small[i] { threshold = Some((ps[i - 1] + ps[i]) / 2.0); break; } }
    }
    let target = a.f_or("target_logical_error", 0.0)?;
    let choose = (target > 0.0).then(|| distances.iter().copied().filter(|d| curve.get(d).is_some_and(|c| c.first().is_some_and(|&r| r <= target))).min()).flatten();
    Ok(obj! {"results" => J::Arr(rows), "crossing_estimate" => threshold, "smallest_distance_meeting_target_at_first_p" => choose, "noise_model" => "independent bit flips on data with readout errors between rounds (phenomenological), not circuit-level"})
}

// ── faults, frames and magic ────────────────────────────────────────────────
/// Push a Pauli error through a Clifford circuit (X and Z bit sets).
pub fn propagate(circ: &Circuit, start: usize, x: &mut Bits, z: &mut Bits) -> R<Vec<usize>> {
    let mut flipped = vec![];
    for g in &circ.ops[start..] {
        let q = &g.qubits;
        match g.name.as_str() {
            "h" => { let (a, b) = (get(x, q[0]), get(z, q[0])); if a != b { flip(x, q[0]); flip(z, q[0]); } }
            "s" | "sdg" => if get(x, q[0]) { flip(z, q[0]); }
            "cx" => { if get(x, q[0]) { flip(x, q[1]); } if get(z, q[1]) { flip(z, q[0]); } }
            "cz" => { if get(x, q[0]) { flip(z, q[1]); } if get(x, q[1]) { flip(z, q[0]); } }
            "swap" => { for v in [&mut *x, &mut *z] { let (a, b) = (get(v, q[0]), get(v, q[1])); if a != b { flip(v, q[0]); flip(v, q[1]); } } }
            "x" | "y" | "z" | "id" | "barrier" => {}
            "measure" => if get(x, q[0]) { flipped.push(g.clbits[0]); }
            "reset" => { if get(x, q[0]) { flip(x, q[0]); } if get(z, q[0]) { flip(z, q[0]); } }
            other => return Err(format!("Pauli propagation needs a Clifford circuit; {other} is not supported")),
        }
    }
    Ok(flipped)
}

fn pauli_string(x: &Bits, z: &Bits, n: usize) -> String { (0..n).map(|q| match (get(x, q), get(z, q)) { (true, true) => 'Y', (true, false) => 'X', (false, true) => 'Z', _ => 'I' }).collect() }

/// Every single fault location: where it ends up, what it flips, and which faults are dangerous.
fn fault_analysis(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 200 || circ.ops.len() > 400 { return Err("limit is 200 qubits and 400 operations".into()); }
    let data = if a.has("data_qubits") { a.uints("data_qubits")? } else { (0..circ.n).collect() };
    let flags: Vec<usize> = if a.has("flag_bits") { a.uints("flag_bits")? } else { vec![] };
    let mut faults = vec![];
    let (mut hooks, mut undetected) = (0, 0);
    for (i, g) in circ.ops.iter().enumerate() {
        if g.name == "barrier" || g.name == "measure" { continue; }
        for &q in &g.qubits {
            for p in ['X', 'Z', 'Y'] {
                let (mut x, mut z) = (zero(circ.n), zero(circ.n));
                if p != 'Z' { flip(&mut x, q); }
                if p != 'X' { flip(&mut z, q); }
                let bits = propagate(&circ, i + 1, &mut x, &mut z)?;
                let spread = data.iter().filter(|&&d| get(&x, d) || get(&z, d)).count();
                let flagged = bits.iter().any(|b| flags.contains(b));
                if spread > 1 { hooks += 1; if !flagged && !flags.is_empty() { undetected += 1; } }
                if faults.len() < 2000 && (spread > 1 || a.b_or("all", false)) { faults.push(obj! {"after_operation" => i, "qubit" => q, "pauli" => p.to_string(), "final_error" => pauli_string(&x, &z, circ.n), "data_weight" => spread, "flipped_bits" => bits, "flag_raised" => flagged}); }
            }
        }
    }
    Ok(obj! {"hook_faults" => hooks, "hook_faults_without_flag" => if flags.is_empty() { None } else { Some(undetected) }, "fault_tolerant_to_single_faults" => !flags.is_empty() && undetected == 0 || hooks == 0, "faults" => J::Arr(faults)})
}

/// Keep Pauli corrections in software instead of applying them.
fn pauli_frame(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 500 { return Err("limit is 500 qubits".into()); }
    let (mut x, mut z) = (zero(circ.n), zero(circ.n));
    let mut start = 0;
    let mut quantum = vec![];
    let mut removed = 0;
    let mut flips = vec![];
    for (i, g) in circ.ops.iter().enumerate() {
        if matches!(g.name.as_str(), "x" | "y" | "z") && g.cond.is_none() {
            flips.extend(propagate(&Circuit { ops: circ.ops[start..i].to_vec(), ..Circuit::new(circ.n) }, 0, &mut x, &mut z)?);
            start = i + 1;
            if g.name != "z" { flip(&mut x, g.qubits[0]); }
            if g.name != "x" { flip(&mut z, g.qubits[0]); }
            removed += 1;
        } else { quantum.push(g.clone()); }
    }
    flips.extend(propagate(&Circuit { ops: circ.ops[start..].to_vec(), ..Circuit::new(circ.n) }, 0, &mut x, &mut z)?);
    let c2 = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: quantum };
    Ok(obj! {"circuit_without_paulis" => c2.to_json(), "pauli_gates_removed" => removed, "final_frame" => pauli_string(&x, &z, circ.n), "classical_bits_to_invert" => flips})
}

/// 15-to-1 distillation levels, factory throughput and T-state injection check.
fn magic_states(a: &J) -> R {
    let p = a.f_or("input_error", 0.001)?;
    let target = a.f_or("target_error", 1e-12)?;
    if !(1e-12..0.1).contains(&p) || !(1e-30..p).contains(&target) { return Err("input_error must be below 0.1 and above the target".into()); }
    let mut levels = vec![];
    let mut cur = p;
    let mut inputs = 1.0;
    while cur > target && levels.len() < 4 {
        cur = 35.0 * cur.powi(3);
        inputs *= 15.0;
        levels.push(obj! {"level" => levels.len() + 1, "output_error" => cur, "raw_states_per_output" => inputs, "acceptance" => 1.0 - 15.0 * p});
    }
    let d = a.u_max("distance", 15, 51)?;
    let tcount = a.f_or("t_count", 1000.0)?;
    let factories = a.u_max("factories", 4, 1000)?.max(1);
    let cycles = 11.0 * d as f64; // one 15-to-1 round
    let per_factory = 16 * 2 * d * d;
    // injection: |T> ancilla, CNOT, measure, conditional S — equals a T gate on any input
    let ok = {
        let prepare = |c: &mut Circuit| { c.r("u", &[0], &[1.1, 0.4, 0.0]); };
        let mut inj = Circuit::new(2);
        inj.ncl = 1;
        prepare(&mut inj);
        inj.g("h", &[1]).g("t", &[1]).g("cx", &[0, 1]);
        inj.measure(1, 0);
        let mut s = Gate::new("s", &[0]);
        s.cond = Some((vec![0], 1));
        inj.ops.push(s);
        let mut want = Circuit::new(1);
        prepare(&mut want);
        want.g("t", &[0]);
        let w = crate::sim::statevector(&want)?;
        let mut rng = Rng::new(3);
        let noise = crate::sim::Noise::from_json(None)?;
        (0..16).all(|_| crate::sim::run_once(&inj, &mut rng, &noise).map(|(st, bits)| { let base = (bits[0] as usize) << 1; let overlap: C = w[0].conj() * st[base] + w[1].conj() * st[base | 1]; (overlap.abs() - 1.0).abs() < 1e-9 }).unwrap_or(false))
    };
    Ok(obj! {"levels" => J::Arr(levels), "final_error" => cur, "reaches_target" => cur <= target,
        "factory_schedule" => obj!{"factories" => factories, "cycles_per_state" => cycles, "total_cycles" => (tcount / factories as f64).ceil() * cycles, "physical_qubits_per_factory" => per_factory},
        "injection_circuit_verified" => ok, "model" => "textbook leading-order formulas; factory footprint is an estimate"})
}

/// Logical-to-physical estimate for a surface code.
fn resource_estimate(a: &J) -> R {
    let logical = a.f("logical_qubits")?;
    let t_count = a.f("t_count")?;
    let p = a.f_or("physical_error", 1e-3)?;
    let budget = a.f_or("error_budget", 0.01)?;
    let cycle_us = a.f_or("cycle_time_us", 1.0)?;
    if logical < 1.0 || t_count < 0.0 || !(1e-8..0.0099).contains(&p) || !(1e-12..1.0).contains(&budget) || cycle_us <= 0.0 { return Err("need logical_qubits ≥ 1, t_count ≥ 0, physical_error below the 1% threshold and a budget in (0,1)".into()); }
    let depth = a.f_or("logical_depth", t_count.max(logical))?;
    let factories = a.u_max("factories", 4, 1000)?.max(1) as f64;
    let routed = (2.0 * logical + (8.0 * logical).sqrt() + 1.0).ceil(); // fast data blocks with routing space
    let mut d = 3usize;
    let (cycles, per) = loop {
        let cycles = (depth * d as f64).max(t_count / factories * 11.0 * d as f64);
        let per = 0.1 * (p / 0.01f64).powf((d as f64 + 1.0) / 2.0);
        if per * routed * cycles / d as f64 <= budget / 2.0 || d >= 101 { break (cycles, per); }
        d += 2;
    };
    let mut t_levels = 0;
    let mut err = p;
    while err * t_count > budget / 2.0 && t_levels < 3 { err = 35.0 * err.powi(3); t_levels += 1; }
    let data = routed * 2.0 * (d * d) as f64;
    let magic = factories * 32.0 * (d * d) as f64 * f64::from(t_levels.max(1));
    Ok(obj! {"code_distance" => d, "logical_qubits_with_routing" => routed, "data_physical_qubits" => data, "factory_physical_qubits" => magic, "total_physical_qubits" => data + magic, "distillation_levels" => t_levels,
        "cycles" => cycles, "runtime_seconds" => cycles * cycle_us * 1e-6, "logical_error_per_qubit_per_round" => per, "placement" => "data tiles in two rows with a shared routing lane (lattice surgery)",
        "assumptions" => obj!{"p_logical" => "0.1·(p/0.01)^((d+1)/2)", "physical_error" => p, "cycle_time_us" => cycle_us, "error_budget" => budget}, "exact" => false})
}

pub const OPS: &[Op] = &[
    Op { name: "qec_code", group: "Error correction", summary: "Build repetition, Shor, Steane, surface, toric, colour, Bacon-Shor, product and bicycle codes", run: qec_code,
        ids: "AR-080 AR-081 AR-082 AR-083 AR-085 AR-086 AR-088 AR-089 AR-090 AR-091 AR-100 AR-112", partial: "AR-087 AR-092 AR-297",
        example: r#"{"code":"surface","distance":3}"# },
    Op { name: "decode", group: "Error correction", summary: "Matching, union-find, lookup and BP+OSD decoding with erasure support", ids: "AR-105 AR-106 AR-107 AR-108 AR-115", partial: "AR-297", run: decode,
        example: r#"{"code":"surface","distance":5,"error_qubits":[0,7],"decoder":"union_find"}"# },
    Op { name: "threshold_study", group: "Error correction", summary: "Monte Carlo logical error rates, crossing estimate, decoder latency and distance choice", ids: "AR-121 AR-124 AR-125 AR-126 AR-113", partial: "AR-111 AR-114", run: threshold_study,
        example: r#"{"code":"surface","distances":[3,5],"probabilities":[0.02,0.2],"shots":600,"target_logical_error":0.05}"# },
    Op { name: "fault_analysis", group: "Error correction", summary: "Single-fault propagation, hook errors and flag qubits", ids: "AR-118 AR-119 AR-120", partial: "AR-015", run: fault_analysis,
        example: r#"{"data_qubits":[0,1,2,3],"flag_bits":[1],"circuit":{"qubits":6,"clbits":2,"ops":[{"gate":"cx","qubits":[4,0]},{"gate":"cx","qubits":[4,5]},{"gate":"cx","qubits":[4,1]},{"gate":"cx","qubits":[4,2]},{"gate":"cx","qubits":[4,5]},{"gate":"cx","qubits":[4,3]},{"gate":"measure","qubits":[4],"clbits":[0]},{"gate":"measure","qubits":[5],"clbits":[1]}]}}"# },
    Op { name: "pauli_frame", group: "Error correction", summary: "Track Pauli corrections in software", ids: "AR-212", partial: "", run: pauli_frame,
        example: r#"{"circuit":{"qubits":2,"clbits":2,"ops":[{"gate":"x","qubits":[0]},{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"z","qubits":[1]},{"gate":"h","qubits":[1]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]}}"# },
    Op { name: "magic_states", group: "Error correction", summary: "Distillation levels, factory schedule and injection check", ids: "AR-101 AR-102 AR-104 AR-122", partial: "", run: magic_states,
        example: r#"{"input_error":0.001,"target_error":1e-10,"t_count":500,"factories":4,"distance":15}"# },
    Op { name: "resource_estimate", group: "Error correction", summary: "Surface-code physical qubits and runtime from logical counts", ids: "AR-078 GL-109", partial: "AR-098 AR-123 AR-127", run: resource_estimate,
        example: r#"{"logical_qubits":100,"t_count":1000000,"physical_error":0.001}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    fn params(args: &str) -> (f64, f64, f64) { let r = call("qec_code", args); (r.f("n").unwrap(), r.f("k").unwrap(), r.f("distance").unwrap()) }
    #[test]
    fn qec_code__known_parameters() {
        assert_eq!(params(r#"{"code":"surface","distance":3}"#), (9.0, 1.0, 3.0));
        assert_eq!(params(r#"{"code":"surface","distance":5}"#), (25.0, 1.0, 5.0));
        assert_eq!(params(r#"{"code":"steane"}"#), (7.0, 1.0, 3.0));
        assert_eq!(params(r#"{"code":"shor"}"#), (9.0, 1.0, 3.0));
        assert_eq!(params(r#"{"code":"toric","distance":3}"#), (18.0, 2.0, 3.0));
        assert_eq!(params(r#"{"code":"bacon_shor","distance":3}"#).0, 9.0);
        let bb = params(r#"{"code":"bivariate_bicycle"}"#);
        assert_eq!((bb.0, bb.1), (72.0, 12.0));
        assert!(bb.2 >= 6.0);
        assert!(params(r#"{"code":"hypergraph_product"}"#).1 >= 1.0);
        assert!(params(r#"{"code":"lifted_product","l":3,"m":3}"#).1 >= 1.0);
        assert!(call("qec_code", r#"{"code":"steane"}"#).get("transversal").unwrap().b_or("phase_s", false));
        let _ = ex("qec_code");
    }
    #[test]
    fn decode__every_decoder_corrects_light_errors() {
        assert!(!ex("decode").b_or("logical_error", true));
        for d in ["matching", "union_find", "bp_osd", "lookup"] {
            for q in 0..9 {
                let r = call("decode", &format!(r#"{{"code":"surface","distance":3,"error_qubits":[{q}],"decoder":"{d}"}}"#));
                assert!(r.b_or("syndrome_cleared", false) && !r.b_or("logical_error", true), "{d} qubit {q}: {r}");
            }
        }
        let e = call("decode", r#"{"code":"surface","distance":5,"error_qubits":[6,7],"erased_qubits":[6,7,8]}"#);
        assert!(!e.b_or("logical_error", true), "{e}");
    }
    #[test]
    fn threshold_study__larger_code_is_better_below_threshold() {
        let r = ex("threshold_study");
        let rows = r.arr("results").unwrap();
        let rate = |d: f64, p: f64| rows.iter().find(|x| x.f("distance").unwrap() == d && x.f("physical_error").unwrap() == p).unwrap().f("logical_error").unwrap();
        assert!(rate(5.0, 0.02) <= rate(3.0, 0.02), "{r}");
        assert!(rate(3.0, 0.2) > rate(3.0, 0.02));
        let st = call("threshold_study", r#"{"distances":[3],"probabilities":[0.01],"rounds":3,"shots":500}"#);
        assert!(st.arr("results").unwrap()[0].f("logical_error").unwrap() < 0.05, "{st}");
    }
    #[test]
    fn fault_analysis__flag_catches_hooks() {
        let r = ex("fault_analysis");
        assert!(r.f("hook_faults").unwrap() > 0.0);
        assert!(r.f("hook_faults_without_flag").unwrap() < r.f("hook_faults").unwrap());
    }
    #[test]
    fn pauli_frame__same_outcomes_without_pauli_gates() {
        let r = ex("pauli_frame");
        assert_eq!(r.f("pauli_gates_removed").unwrap(), 2.0);
        let orig = J::parse(super::OPS[4].example).unwrap();
        let c1 = crate::circuit::Circuit::from_json(orig.get("circuit").unwrap(), None).unwrap();
        let c2 = crate::circuit::Circuit::from_json(r.get("circuit_without_paulis").unwrap(), None).unwrap();
        let dist = |c: &crate::circuit::Circuit| crate::sim::sample(c, 4000, 5, &crate::sim::Noise::from_json(None).unwrap()).unwrap();
        let inverted = r.uints("classical_bits_to_invert").unwrap();
        let (a, b) = (dist(&c1), dist(&c2));
        for (k, v) in &b {
            let mut bits: Vec<u8> = k.bytes().collect();
            for &i in &inverted { let p = bits.len() - 1 - i; bits[p] = if bits[p] == b'0' { b'1' } else { b'0' }; }
            let mapped = String::from_utf8(bits).unwrap();
            assert!((*a.get(&mapped).unwrap_or(&0) as f64 - *v as f64).abs() < 250.0, "{a:?} {b:?} {inverted:?}");
        }
    }
    #[test]
    fn magic_states__reaches_target_and_injects() {
        let r = ex("magic_states");
        assert!(r.b_or("reaches_target", false) && r.b_or("injection_circuit_verified", false));
    }
    #[test]
    fn resource_estimate__distance_grows_with_tighter_budget() {
        let a = ex("resource_estimate").f("code_distance").unwrap();
        let b = call("resource_estimate", r#"{"logical_qubits":100,"t_count":1000000,"physical_error":0.001,"error_budget":1e-6}"#).f("code_distance").unwrap();
        assert!(b > a && a >= 3.0);
    }
}
