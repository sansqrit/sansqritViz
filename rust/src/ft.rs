//! Fault tolerance as measured Pauli products. A protocol is a list of Clifford gates, Pauli measurements and
//! noise; its detectors are found by tracking signs symbolically, its error model by following every fault.
use crate::circuit::{Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, herm_fn, Mat, Rng, C, ONE, ZERO};
use crate::qec::{bp_osd, matching, union_find, Problem};
use crate::{obj, Op};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::f64::consts::PI;
use std::time::Instant;

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug, Default)]
pub struct P { x: u128, z: u128 }
impl P {
    fn x(q: &[usize]) -> P { P { x: q.iter().fold(0, |a, b| a ^ 1 << b), z: 0 } }
    fn z(q: &[usize]) -> P { P { x: 0, z: q.iter().fold(0, |a, b| a ^ 1 << b) } }
    fn times(self, o: P) -> P { P { x: self.x ^ o.x, z: self.z ^ o.z } }
    fn anti(self, o: P) -> bool { ((self.x & o.z).count_ones() + (self.z & o.x).count_ones()) % 2 == 1 }
    fn weight(self) -> u32 { (self.x | self.z).count_ones() }
    fn class(self) -> usize { if self.z == 0 { 0 } else if self.x == 0 { 1 } else { 2 } }
    fn word(self, n: usize) -> String { (0..n).rev().map(|q| match (self.x >> q & 1, self.z >> q & 1) { (1, 1) => 'Y', (1, _) => 'X', (_, 1) => 'Z', _ => 'I' }).collect() }
    fn parse(s: &str) -> R<P> { let mut p = P::default(); if s.is_empty() || s.len() > 128 { return Err("a Pauli word has 1 to 128 letters".into()); } for (q, ch) in s.chars().rev().enumerate() { match ch { 'I' | '_' => {} 'X' => p.x |= 1 << q, 'Z' => p.z |= 1 << q, 'Y' => { p.x |= 1 << q; p.z |= 1 << q; } o => return Err(format!("'{o}' is not a Pauli letter")) } } Ok(p) }
    /// Change under conjugation by a Clifford gate; true when the sign flips.
    fn gate(&mut self, name: &str, q: &[usize]) -> R<bool> {
        let a = q[0];
        let (xa, za) = (self.x >> a & 1, self.z >> a & 1);
        Ok(match name {
            "id" => false,
            "h" => { self.x ^= (xa ^ za) << a; self.z ^= (xa ^ za) << a; xa & za == 1 }
            "s" => { self.z ^= xa << a; xa & za == 1 }
            "sdg" => { self.z ^= xa << a; xa == 1 && za == 0 }
            "x" => za == 1, "z" => xa == 1, "y" => xa ^ za == 1,
            "cx" => { let b = q[1]; let (xb, zb) = (self.x >> b & 1, self.z >> b & 1); self.x ^= xa << b; self.z ^= zb << a; xa & zb == 1 && xb == za }
            "cz" => { let f = self.gate("h", &[q[1]])?; let g = self.gate("cx", q)?; f ^ g ^ self.gate("h", &[q[1]])? }
            "swap" => { let mut f = false; for (i, j) in [(0, 1), (1, 0), (0, 1)] { f ^= self.gate("cx", &[q[i], q[j]])?; } f }
            "sx" => { let f = self.gate("h", &[a])?; let g = self.gate("s", &[a])?; f ^ g ^ self.gate("h", &[a])? }
            o => return Err(format!("'{o}' is not a Clifford gate; stabilizer tools cannot run it")),
        })
    }
}
#[derive(Clone)]
enum Step { Gate(String, Vec<usize>), Measure { p: P, flip: f64, kind: u8 }, Reset(usize), Noise1(usize, f64), Noise2(usize, usize, f64), Fault(P, f64) }
const PLAIN: u8 = 0;
const LOGICAL: u8 = 1;

// ── stabilizer rows whose signs are sums of earlier outcomes ────────────────
#[derive(Clone)]
struct Row { p: P, r: u8, s: BTreeSet<usize> }
struct Sym { n: usize, d: Vec<P>, g: Vec<Row> }
fn row_mul(a: &mut Row, b: &Row) { let (x1, z1, x2, z2) = (b.p.x, b.p.z, a.p.x, a.p.z); let up = (x1 & z1 & z2 & !x2) | (x1 & !z1 & z2 & x2) | (!x1 & z1 & x2 & !z2); let dn = (x1 & z1 & x2 & !z2) | (x1 & !z1 & z2 & !x2) | (!x1 & z1 & x2 & z2); let k = 2 * i64::from(a.r + b.r) + i64::from(up.count_ones()) - i64::from(dn.count_ones()); a.r = (k.rem_euclid(4) / 2) as u8; a.p = a.p.times(b.p); for i in &b.s { if !a.s.remove(i) { a.s.insert(*i); } } }
impl Sym {
    fn new(n: usize) -> Sym { Sym { n, d: (0..n).map(|q| P::x(&[q])).collect(), g: (0..n).map(|q| Row { p: P::z(&[q]), r: 0, s: BTreeSet::new() }).collect() } }
    fn gate(&mut self, name: &str, q: &[usize]) -> R<()> { for d in self.d.iter_mut() { d.gate(name, q)?; } for g in self.g.iter_mut() { if g.p.gate(name, q)? { g.r ^= 1; } } Ok(()) }
    /// Sign of a commuting product as earlier outcomes, or None when the outcome is random.
    fn value(&self, p: P) -> Option<(u8, BTreeSet<usize>)> { if self.g.iter().any(|g| g.p.anti(p)) { return None; } let mut a = Row { p: P::default(), r: 0, s: BTreeSet::new() }; for i in 0..self.n { if self.d[i].anti(p) { row_mul(&mut a, &self.g[i]); } } (a.p == p).then_some((a.r, a.s)) }
    fn measure(&mut self, p: P, rec: usize) -> Option<(u8, BTreeSet<usize>)> { let v = self.value(p); if v.is_none() { if let Some(k) = (0..self.n).find(|i| self.g[*i].p.anti(p)) { let old = self.g[k].clone(); for i in 0..self.n { if i != k && self.g[i].p.anti(p) { row_mul(&mut self.g[i], &old); } if i != k && self.d[i].anti(p) { self.d[i] = self.d[i].times(old.p); } } self.d[k] = old.p; self.g[k] = Row { p, r: 0, s: BTreeSet::from([rec]) }; } } v }
}
impl Sym {
    /// After a repeated outcome, later checks refer to this record instead of the oldest one.
    fn renew(&mut self, p: P, rec: usize) {
        let part: Vec<usize> = (0..self.n).filter(|i| self.d[*i].anti(p)).collect();
        let Some(k) = part.iter().copied().min_by_key(|i| self.g[*i].s.iter().next_back().map_or(0, |r| if *r > usize::MAX / 2 { 0 } else { r + 1 })) else { return };
        let dk = self.d[k];
        for i in part { if i != k { self.d[i] = self.d[i].times(dk); } }
        self.g[k] = Row { p, r: 0, s: BTreeSet::from([rec]) };
    }
}
/// The group left behind by measuring these products on a completely unknown state.
fn settled(rounds: &[&Vec<P>]) -> Vec<P> {
    let mut g: Vec<P> = vec![];
    for m in rounds.iter().flat_map(|r| r.iter()) {
        if let Some(k) = g.iter().position(|x| x.anti(*m)) { let h = g.remove(k); for x in g.iter_mut() { if x.anti(*m) { *x = x.times(h); } } g.push(*m); continue; }
        let mut red: Vec<P> = vec![];
        for x in &g { let mut r = *x; for q in &red { if has(r, lead(*q)) { r = r.times(*q); } } if r != P::default() { red.push(r); } }
        let mut r = *m;
        for q in &red { if has(r, lead(*q)) { r = r.times(*q); } }
        if r != P::default() { g.push(*m); }
    }
    g
}
/// Pairs of anticommuting operators that commute with every given generator.
fn logical_pairs(gens: &[P], n: usize) -> Vec<(P, P)> { let mut v: Vec<P> = (0..n).map(|q| P::x(&[q])).chain((0..n).map(|q| P::z(&[q]))).collect(); for g in gens { if let Some(k) = v.iter().position(|w| w.anti(*g)) { let h = v.remove(k); for w in v.iter_mut() { if w.anti(*g) { *w = w.times(h); } } } } let mut out = vec![]; while let Some(a) = v.pop() { if let Some(k) = v.iter().position(|w| w.anti(a)) { let b = v.remove(k); for w in v.iter_mut() { let (wa, wb) = (w.anti(a), w.anti(b)); if wb { *w = w.times(a); } if wa { *w = w.times(b); } } out.push(if a.class() == 0 { (a, b) } else { (b, a) }); } } out }

// ── detectors and the detector error model ──────────────────────────────────
#[derive(Clone, Debug, PartialEq)]
pub struct Mech { pub p: f64, pub d: Vec<usize>, pub l: u64 }
#[derive(Clone, Debug, Default)]
pub struct Dem { pub n: usize, pub k: usize, pub m: Vec<Mech>, pub class: Vec<usize>, pub lclass: Vec<usize> }
struct Exp { steps: Vec<Step>, det: Vec<(u8, Vec<usize>)>, obs: Vec<(u8, Vec<usize>)>, recs: usize, dem: Dem }
fn analyse(n: usize, steps: Vec<Step>) -> R<Exp> { analyse_from(n, steps, false) }
/// With `unknown`, the qubits start in a state nobody prepared, so early outcomes have no relation to each other.
fn analyse_from(n: usize, steps: Vec<Step>, unknown: bool) -> R<Exp> {
    if n > 128 { return Err("up to 128 qubits".into()); }
    let mut t = Sym::new(n);
    let (mut det, mut obs, mut class, mut lclass, mut hidden) = (vec![], vec![], vec![], vec![], BTreeSet::new());
    if unknown { for (q, g) in t.g.iter_mut().enumerate() { g.s.insert(usize::MAX - q); hidden.insert(usize::MAX - q); } }
    let mut rec = 0;
    for s in &steps { match s {
        Step::Gate(g, q) => t.gate(g, q)?,
        Step::Measure { p, kind, .. } => { if let Some((r, mut v)) = t.measure(*p, rec) { if v.is_disjoint(&hidden) { v.insert(rec); let v: Vec<usize> = v.into_iter().collect(); if *kind == LOGICAL { obs.push((r, v)); lclass.push(p.class()); } else { det.push((r, v)); class.push(p.class()); } } ; t.renew(*p, rec); } else if *kind == LOGICAL { return Err("a logical observable is not determined by the protocol".into()); } rec += 1; }
        Step::Reset(q) => { if let Some((r, v)) = t.measure(P::z(&[*q]), rec) { for g in t.g.iter_mut() { if g.p.z >> q & 1 == 1 { g.r ^= r; for i in &v { if !g.s.remove(i) { g.s.insert(*i); } } } } } else { hidden.insert(rec); for g in t.g.iter_mut() { if g.p.z >> q & 1 == 1 && !g.s.remove(&rec) { g.s.insert(rec); } } } rec += 1; }
        _ => {}
    } }
    // shortest form: a detector may be combined with another one that it overlaps
    loop {
        let mut touch: Vec<Vec<usize>> = vec![vec![]; rec];
        for (i, d) in det.iter().enumerate() { for r in &d.1 { touch[*r].push(i); } }
        let mut change = false;
        for i in 0..det.len() {
            let mut near: Vec<usize> = det[i].1.iter().flat_map(|r| touch[*r].iter().copied()).filter(|j| *j != i && class[*j] == class[i]).collect();
            near.sort_unstable(); near.dedup();
            for j in near { let (a, b): (&(u8, Vec<usize>), &(u8, Vec<usize>)) = (&det[i], &det[j]); let x: Vec<usize> = a.1.iter().filter(|r| !b.1.contains(r)).chain(b.1.iter().filter(|r| !a.1.contains(r))).copied().collect(); if x.len() < a.1.len() && x.len() >= 2 { let mut x = x; x.sort_unstable(); det[i] = (a.0 ^ b.0, x); change = true; } }
        }
        if !change { break; }
    }
    let words = rec.div_ceil(64).max(1);
    let mask = |v: &Vec<usize>| { let mut m = vec![0u64; words]; for i in v { m[i / 64] |= 1 << (i % 64); } m };
    let (dm, om): (Vec<_>, Vec<_>) = (det.iter().map(|d| mask(&d.1)).collect(), obs.iter().map(|d| mask(&d.1)).collect());
    let mut touch: Vec<Vec<usize>> = vec![vec![]; rec];
    for (i, d) in det.iter().enumerate() { for r in &d.1 { touch[*r].push(i); } }
    let mut index: HashMap<(Vec<usize>, u64), usize> = HashMap::new();
    let mut m: Vec<Mech> = vec![];
    let mut add = |f: &[u64], p: f64| { if p <= 0.0 { return; } let odd = |a: &[u64]| a.iter().zip(f).map(|(x, y)| (x & y).count_ones()).sum::<u32>() % 2 == 1; let mut cand: Vec<usize> = vec![]; for (w, x) in f.iter().enumerate() { let mut x = *x; while x != 0 { cand.extend(&touch[w * 64 + x.trailing_zeros() as usize]); x &= x - 1; } } cand.sort_unstable(); cand.dedup(); let d: Vec<usize> = cand.into_iter().filter(|i| odd(&dm[*i])).collect(); let l = om.iter().enumerate().fold(0u64, |a, (i, o)| a | u64::from(odd(o)) << i); if d.is_empty() && l == 0 { return; } match index.get(&(d.clone(), l)) { Some(i) => { let q = m[*i].p; m[*i].p = p + q - 2.0 * p * q; } None => { index.insert((d.clone(), l), m.len()); m.push(Mech { p, d, l }); } } };
    let mut at = vec![0; steps.len()];
    let mut r = 0;
    for (i, s) in steps.iter().enumerate() { at[i] = r; if matches!(s, Step::Measure { .. } | Step::Reset(_)) { r += 1; } }
    let follow = |from: usize, mut f: P| -> R<Vec<u64>> { let mut o = vec![0u64; words]; for i in from..steps.len() { if f == P::default() { break; } match &steps[i] { Step::Gate(g, q) => { f.gate(g, q)?; } Step::Measure { p, .. } => if p.anti(f) { o[at[i] / 64] |= 1 << (at[i] % 64); }, Step::Reset(q) => { f.x &= !(1 << q); f.z &= !(1 << q); } _ => {} } } Ok(o) };
    let xor = |a: &[u64], b: &[u64]| a.iter().zip(b).map(|(x, y)| x ^ y).collect::<Vec<u64>>();
    for (i, s) in steps.iter().enumerate() { match s {
        // independent parts whose combination is the uniform Pauli channel
        Step::Noise1(q, p) if *p > 0.0 => { let e = (1.0 - (1.0 - 4.0 * p / 3.0).sqrt()) / 2.0; let (a, b) = (follow(i + 1, P::x(&[*q]))?, follow(i + 1, P::z(&[*q]))?); add(&xor(&a, &b), e); add(&a, e); add(&b, e); }
        Step::Noise2(a, b, p) if *p > 0.0 => { let e = (1.0 - (1.0 - 16.0 * p / 15.0).powf(0.125)) / 2.0; let g = [follow(i + 1, P::x(&[*a]))?, follow(i + 1, P::z(&[*a]))?, follow(i + 1, P::x(&[*b]))?, follow(i + 1, P::z(&[*b]))?]; for k in 1..16 { let mut f = vec![0u64; words]; for (j, v) in g.iter().enumerate() { if k >> j & 1 == 1 { f = xor(&f, v); } } add(&f, e); } }
        Step::Fault(f, p) => { let v = follow(i + 1, *f)?; add(&v, *p); }
        Step::Measure { flip, .. } if *flip > 0.0 => { let mut v = vec![0u64; words]; v[at[i] / 64] |= 1 << (at[i] % 64); add(&v, *flip); }
        _ => {}
    } }
    let dem = Dem { n: det.len(), k: obs.len(), m, class, lclass };
    Ok(Exp { steps, det, obs, recs: rec, dem })
}
impl Dem {
    /// Detector error model text, as used by Stim and decoders that read its files.
    fn text(&self) -> String { let mut s: String = self.m.iter().map(|m| format!("error({}) {}{}\n", m.p, m.d.iter().map(|d| format!("D{d} ")).collect::<String>(), (0..64).filter(|k| m.l >> k & 1 == 1).map(|k| format!("L{k} ")).collect::<String>()).replace(" \n", "\n")).collect(); if self.n > 0 { s += &format!("detector D{}\n", self.n - 1); } if self.k > 0 { s += &format!("logical_observable L{}\n", self.k - 1); } s }
    fn parse(src: &str) -> R<Dem> {
        fn body(lines: &[&str], i: &mut usize, shift: &mut usize, d: &mut Dem, depth: usize) -> R<()> {
            while *i < lines.len() {
                let raw = lines[*i]; let line = raw.split('#').next().unwrap_or("").trim(); *i += 1;
                let row = *i; let bad = |m: &str| format!("line {row}: {m}");
                if line.is_empty() { continue; }
                if line == "}" { return if depth == 0 { Err(bad("unexpected '}'")) } else { Ok(()) }; }
                if let Some(r) = line.strip_prefix("repeat ") { let k: usize = r.trim_end_matches('{').trim().parse().map_err(|_| bad("repeat needs a count"))?; if k > 100_000 || depth > 8 || !r.ends_with('{') { return Err(bad("repeat block is not acceptable")); } let start = *i; for _ in 0..k { *i = start; body(lines, i, shift, d, depth + 1)?; if d.m.len() > 2_000_000 { return Err("the model is too large".into()); } } if k == 0 { return Err(bad("repeat needs at least one pass")); } continue; }
                let (head, rest) = match line.find([' ', ')']) { Some(p) if line[..p].contains('(') => { let e = line.find(')').ok_or_else(|| bad("missing ')'"))?; (&line[..e], &line[e + 1..]) } Some(p) => (&line[..p], &line[p..]), None => (line, "") };
                let name = head.split('(').next().unwrap_or("");
                let id = |t: &str, c: char| t.strip_prefix(c).and_then(|n| n.parse::<usize>().ok()).filter(|n| *n < 10_000_000);
                match name {
                    "error" => { let p: f64 = head.split('(').nth(1).and_then(|x| x.trim().parse().ok()).filter(|p| (0.0..=1.0).contains(p)).ok_or_else(|| bad("error needs a probability from 0 to 1"))?; let (mut ds, mut l) = (BTreeSet::new(), 0u64); for t in rest.split_whitespace() { if t == "^" { continue; } if let Some(n) = id(t, 'D') { let n = n + *shift; if !ds.remove(&n) { ds.insert(n); } d.n = d.n.max(n + 1); } else if let Some(n) = id(t, 'L').filter(|n| *n < 64) { l ^= 1 << n; d.k = d.k.max(n + 1); } else { return Err(bad(&format!("unknown target '{t}'"))); } } d.m.push(Mech { p, d: ds.into_iter().collect(), l }); }
                    "detector" => for t in rest.split_whitespace() { let n = id(t, 'D').ok_or_else(|| bad("detector needs D targets"))?; d.n = d.n.max(n + *shift + 1); },
                    "logical_observable" => for t in rest.split_whitespace() { let n = id(t, 'L').ok_or_else(|| bad("logical_observable needs L targets"))?; d.k = d.k.max(n + 1); },
                    "shift_detectors" => { let n: usize = rest.trim().parse().map_err(|_| bad("shift_detectors needs a count"))?; *shift = shift.checked_add(n).filter(|x| *x < 10_000_000).ok_or_else(|| bad("the shift is too large"))?; }
                    o => return Err(bad(&format!("unknown instruction '{o}'"))),
                }
            }
            if depth > 0 { Err("a repeat block is not closed".into()) } else { Ok(()) }
        }
        let lines: Vec<&str> = src.lines().collect();
        let mut d = Dem::default();
        body(&lines, &mut 0, &mut 0, &mut d, 0)?;
        d.class = vec![2; d.n]; d.lclass = vec![2; d.k];
        Ok(d)
    }
    fn graphlike(&self) -> bool { self.m.iter().all(|m| m.d.len() <= 2) }
    /// Keep one kind of check, for decoders that handle X and Z errors apart.
    fn part(&self, c: usize) -> Dem { let keep: Vec<usize> = (0..self.n).filter(|i| self.class[*i] == c).collect(); let mut map = vec![usize::MAX; self.n]; for (k, i) in keep.iter().enumerate() { map[*i] = k; } let lm = (0..self.k).filter(|i| self.lclass[*i] == c).fold(0u64, |a, i| a | 1 << i); let mut ix: HashMap<(Vec<usize>, u64), usize> = HashMap::new(); let mut m: Vec<Mech> = vec![]; for e in &self.m { let d: Vec<usize> = e.d.iter().map(|i| map[*i]).filter(|i| *i != usize::MAX).collect(); let l = e.l & lm; if d.is_empty() && l == 0 { continue; } match ix.get(&(d.clone(), l)) { Some(i) => { let q = m[*i].p; m[*i].p = q + e.p - 2.0 * q * e.p; } None => { ix.insert((d.clone(), l), m.len()); m.push(Mech { p: e.p, d, l }); } } } Dem { n: keep.len(), k: self.k, m, class: vec![c; keep.len()], lclass: self.lclass.clone() } }
    fn sample(&self, rng: &mut Rng) -> (Vec<bool>, u64) { let mut s = vec![false; self.n]; let mut l = 0; for m in &self.m { if rng.f64() < m.p { for d in &m.d { s[*d] ^= true; } l ^= m.l; } } (s, l) }
    fn problem(&self) -> Problem { Problem { rows: self.n, cols: self.m.iter().map(|m| m.d.clone()).collect(), p: self.m.iter().map(|m| m.p.clamp(1e-12, 0.499)).collect() } }
    /// Fewest graphlike errors that flip an observable and no detector.
    fn shortest(&self) -> Option<Vec<usize>> { let b = self.n; let mut adj: Vec<Vec<(usize, u64, usize)>> = vec![vec![]; self.n + 1]; for (i, m) in self.m.iter().enumerate() { let (x, y) = match m.d.as_slice() { [] => (b, b), [x] => (*x, b), [x, y] => (*x, *y), _ => continue }; if x == y { if m.l != 0 { return Some(vec![i]); } continue; } adj[x].push((y, m.l, i)); adj[y].push((x, m.l, i)); } let mut best: Option<Vec<usize>> = None; for s in 0..=self.n { let mut from: HashMap<(usize, u64), (usize, u64, usize)> = HashMap::new(); let mut q = VecDeque::from([(s, 0u64, 0usize)]); from.insert((s, 0), (s, 0, usize::MAX)); 'go: while let Some((u, l, k)) = q.pop_front() { if best.as_ref().is_some_and(|b| k + 1 >= b.len()) { break; } for (v, m, i) in &adj[u] { let t = (*v, l ^ m); if from.contains_key(&t) { continue; } from.insert(t, (u, l, *i)); if *v == s { let mut p = vec![]; let mut c = t; while let Some((a, b, i)) = from.get(&c) { if *i == usize::MAX { break; } p.push(*i); c = (*a, *b); } best = Some(p); break 'go; } q.push_back((*v, l ^ m, k + 1)); } } } best }
}
/// Belief propagation run several times with different memory strengths, each run starting where the last one stopped.
fn relay_bp(pr: &Problem, s: &[bool], legs: usize, iters: usize, seed: u64) -> Option<Vec<bool>> {
    let n = pr.cols.len();
    let prior: Vec<f64> = pr.p.iter().map(|&p| ((1.0 - p) / p).ln()).collect();
    let mut at: Vec<Vec<(usize, usize)>> = vec![vec![]; pr.rows];
    for (c, col) in pr.cols.iter().enumerate() { for (k, &r) in col.iter().enumerate() { at[r].push((c, k)); } }
    let mut msg: Vec<Vec<f64>> = pr.cols.iter().map(|c| vec![0.0; c.len()]).collect();
    let mut post = prior.clone();
    let mut rng = Rng::new(seed);
    let mut best: Option<(f64, Vec<bool>)> = None;
    for leg in 0..legs {
        let gamma: Vec<f64> = (0..n).map(|_| if leg == 0 { 0.125 } else { rng.range(-0.24, 0.66) }).collect();
        for _ in 0..iters {
            let bias: Vec<f64> = (0..n).map(|v| (1.0 - gamma[v]) * prior[v] + gamma[v] * post[v]).collect();
            let sum: Vec<f64> = (0..n).map(|v| bias[v] + msg[v].iter().sum::<f64>()).collect();
            let mut next = msg.clone();
            for (r, mem) in at.iter().enumerate() { let mut sign = if s[r] { -1.0 } else { 1.0 }; let (mut a, mut b) = (f64::INFINITY, f64::INFINITY); for &(v, k) in mem { let m = sum[v] - msg[v][k]; if m < 0.0 { sign = -sign; } let m = m.abs(); if m < a { b = a; a = m; } else if m < b { b = m; } } for &(v, k) in mem { let m = sum[v] - msg[v][k]; next[v][k] = if m < 0.0 { -sign } else { sign } * if m.abs() == a { b } else { a }.min(40.0); } }
            msg = next;
            for v in 0..n { post[v] = bias[v] + msg[v].iter().sum::<f64>(); }
            let g: Vec<bool> = post.iter().map(|v| *v < 0.0).collect();
            if pr.syndrome(&g) == s { let w: f64 = g.iter().zip(&prior).filter(|x| *x.0).map(|x| x.1).sum(); if best.as_ref().is_none_or(|b| w < b.0) { best = Some((w, g)); } break; }
        }
        if best.is_some() && leg >= 1 { break; }
    }
    best.map(|b| b.1)
}
const DECODERS: [&str; 4] = ["matching", "union_find", "bp_osd", "relay_bp"];
/// Keep the decoder's answer unless a single fault explains the syndrome with a higher probability.
fn likelier(pr: &Problem, s: &[bool], e: Option<Vec<bool>>) -> Option<Vec<bool>> {
    let on: Vec<usize> = (0..s.len()).filter(|i| s[*i]).collect();
    let cost = |q: usize| ((1.0 - pr.p[q]) / pr.p[q]).ln();
    let one = (0..pr.cols.len()).filter(|c| pr.cols[*c] == on).min_by(|a, b| cost(*a).total_cmp(&cost(*b)));
    match (one, e) { (Some(c), e) if e.as_ref().is_none_or(|e| e.iter().enumerate().filter(|x| *x.1).map(|x| cost(x.0)).sum::<f64>() > cost(c)) => { let mut v = vec![false; pr.cols.len()]; v[c] = true; Some(v) } (_, e) => e }
}
fn guess(d: &Dem, pr: &Problem, s: &[bool], kind: &str) -> Option<u64> { if s.iter().all(|x| !x) { return Some(0); } let e = match kind { "matching" => matching(pr, s)?.0, "union_find" => union_find(pr, s, &[])?, _ => { let e = if kind == "relay_bp" { relay_bp(pr, s, 12, 40, 7).or_else(|| bp_osd(pr, s, 20).map(|x| x.0)) } else { bp_osd(pr, s, 40).map(|x| x.0) }; likelier(pr, s, e)? } }; Some(e.iter().zip(&d.m).filter(|x| *x.0).fold(0, |a, x| a ^ x.1.l)) }
/// Wilson interval for a failure probability.
fn wilson(k: usize, n: usize) -> [f64; 2] { let (n, k, z) = (n as f64, k as f64, 1.96); let p = k / n; let d = 1.0 + z * z / n; let m = (p + z * z / (2.0 * n)) / d; let h = z * (p * (1.0 - p) / n + z * z / (4.0 * n * n)).sqrt() / d; [(m - h).max(0.0), (m + h).min(1.0)] }
/// Decode sampled syndromes. Matching works on X and Z checks apart; the others see every check.
fn trial(d: &Dem, kind: &str, shots: usize, rng: &mut Rng) -> R<(usize, f64)> {
    let split = matches!(kind, "matching" | "union_find") && !d.graphlike();
    let parts: Vec<(Dem, Problem)> = if split { (0..2).map(|c| { let p = d.part(c); let q = p.problem(); (p, q) }).collect() } else { vec![(d.clone(), d.problem())] };
    if matches!(kind, "matching" | "union_find") && parts.iter().any(|p| !p.0.graphlike()) { return Err(format!("{kind} needs errors that touch at most two checks of one kind; use bp_osd or relay_bp")); }
    let (mut bad, mut us) = (0, 0.0);
    for _ in 0..shots { let (s, l) = d.sample(rng); let t = Instant::now(); let mut g = Some(0); for (i, (p, q)) in parts.iter().enumerate() { let mine: Vec<bool> = if split { (0..d.n).filter(|k| d.class[*k] == i).map(|k| s[k]).collect() } else { s.clone() }; g = match (g, guess(p, q, &mine, kind)) { (Some(a), Some(b)) => Some(a ^ b), _ => None }; } us += t.elapsed().as_secs_f64() * 1e6; if g != Some(l) { bad += 1; } }
    Ok((bad, us / shots.max(1) as f64))
}
fn trial_json(d: &Dem, kind: &str, shots: usize, rng: &mut Rng) -> R { let (k, us) = trial(d, kind, shots, rng)?; Ok(obj! {"decoder" => kind, "shots" => shots, "failures" => k, "logical_error" => k as f64 / shots as f64, "interval95" => wilson(k, shots).to_vec(), "mean_latency_us" => us}) }

// ── codes and schedules ─────────────────────────────────────────────────────
/// Rotated surface code on a rectangle; X ends at the top and bottom, Z at the left and right.
fn patch(rows: usize, cols: usize, id: &dyn Fn(usize, usize) -> usize) -> Vec<P> { let mut out = vec![]; for i in 0..=rows { for j in 0..=cols { let q: Vec<usize> = [(i.wrapping_sub(1), j.wrapping_sub(1)), (i.wrapping_sub(1), j), (i, j.wrapping_sub(1)), (i, j)].into_iter().filter(|(a, b)| *a < rows && *b < cols).map(|(a, b)| id(a, b)).collect(); let x = (i + j) % 2 == 0; let side = i == 0 || i == rows; let end = j == 0 || j == cols; if q.len() == 4 || q.len() == 2 && (side && x || end && !side && !x) { out.push(if x { P::x(&q) } else { P::z(&q) }); } } } out }
struct Schedule { n: usize, before: Vec<P>, stages: Vec<Vec<P>>, fresh: Vec<(usize, Vec<usize>, bool)>, after: Vec<P>, idle: Vec<Vec<usize>> }
fn schedule(kind: &str, d: usize, rounds: usize) -> R<Schedule> {
    let still = |n: usize, s: Vec<P>| Schedule { n, before: s.clone(), stages: vec![s.clone(); rounds], fresh: vec![], after: s, idle: vec![(0..n).collect(); rounds] };
    let css = |name: &str| -> R<Schedule> { let c = crate::qec::family(&obj! {"code" => name, "distance" => d})?; if c.n > 100 { return Err("the code is too large for this tool".into()); } let bits = |v: &Vec<u64>| v.iter().enumerate().fold(0u128, |a, (i, w)| if i < 2 { a | u128::from(*w) << (64 * i) } else { a }); Ok(still(c.n, c.hx.iter().map(|v| P { x: bits(v), z: 0 }).chain(c.hz.iter().map(|v| P { x: 0, z: bits(v) })).collect())) };
    Ok(match kind {
        "surface" => still(d * d, patch(d, d, &|i, j| i * d + j)),
        "repetition" => still(d, (0..d - 1).map(|i| P::z(&[i, i + 1])).collect()),
        "bicycle" => css("bivariate_bicycle")?,
        "steane" | "color" | "toric" | "shor" => css(kind)?,
        // only two-body gauge products are measured; the checks follow from them
        "bacon_shor" | "gauge_fixing" => { let id = |i: usize, j: usize| i * d + j; let gx: Vec<P> = (0..d - 1).flat_map(|i| (0..d).map(move |j| (i, j))).map(|(i, j)| P::x(&[id(i, j), id(i + 1, j)])).collect(); let gz: Vec<P> = (0..d).flat_map(|i| (0..d - 1).map(move |j| (i, j))).map(|(i, j)| P::z(&[id(i, j), id(i, j + 1)])).collect(); let sx: Vec<P> = (0..d - 1).map(|i| (0..d).map(|j| P::x(&[id(i, j), id(i + 1, j)])).fold(P::default(), P::times)).collect(); let sz: Vec<P> = (0..d - 1).map(|j| (0..d).map(|i| P::z(&[id(i, j), id(i, j + 1)])).fold(P::default(), P::times)).collect();
            if kind == "bacon_shor" { let all: Vec<P> = sx.into_iter().chain(sz).collect(); Schedule { n: d * d, before: all.clone(), stages: (0..2 * rounds).map(|r| if r % 2 == 0 { gx.clone() } else { gz.clone() }).collect(), fresh: vec![], after: all, idle: vec![(0..d * d).collect(); 2 * rounds] } }
            // first the Z gauge is fixed, then the code is switched to the X gauge
            else { let (fz, fx): (Vec<P>, Vec<P>) = (sx.iter().copied().chain(gz.clone()).collect(), sz.iter().copied().chain(gx.clone()).collect()); let mut st = vec![fz.clone(); rounds]; st.extend(vec![fx.clone(); rounds]); Schedule { n: d * d, before: fz, stages: st, fresh: vec![], after: fx, idle: vec![(0..d * d).collect(); 2 * rounds] } } }
        // a d×d patch grows to d×(d+2) and shrinks back by measuring the added columns
        "deformation" => { let w = d + 2; let id = |i: usize, j: usize| i * w + j; let (small, big) = (patch(d, d, &id), patch(d, w, &id)); let new: Vec<usize> = (0..d).flat_map(|i| (d..w).map(move |j| (i, j))).map(|(i, j)| id(i, j)).collect(); let old: Vec<usize> = (0..d * w).filter(|q| !new.contains(q)).collect(); let mut st = vec![small.clone(); 1]; st.extend(vec![big.clone(); rounds]); st.push(new.iter().map(|q| P::z(&[*q])).collect()); st.push(small.clone()); let mut idle = vec![old.clone()]; idle.extend(vec![(0..d * w).collect::<Vec<_>>(); rounds + 1]); idle.push(old); Schedule { n: d * w, before: small.clone(), stages: st, fresh: vec![(1, new, false)], after: small, idle } }
        "honeycomb" => { let l = d; if l % 3 != 0 { return Err("the honeycomb code needs a distance (cell count) divisible by 3".into()); } let (a, b) = (|i: usize, j: usize| 2 * ((i % l) * l + j % l), |i: usize, j: usize| 2 * ((i % l) * l + j % l) + 1); let mut e: Vec<Vec<P>> = vec![vec![]; 3]; for i in 0..l { for j in 0..l { for (t, o) in [b(i, j), b(i + l - 1, j), b(i, j + l - 1)].into_iter().enumerate() { let k = (i + 2 * j + t) % 3; let q = [a(i, j), o]; e[k].push(match k { 0 => P::x(&q), 1 => P::x(&q).times(P::z(&q)), _ => P::z(&q) }); } } } let n = 2 * l * l; Schedule { n, before: vec![], stages: (0..3 * rounds).map(|r| e[(r + 2) % 3].clone()).collect(), fresh: vec![], after: vec![], idle: vec![(0..n).collect(); 3 * rounds] } }
        o => return Err(format!("unknown protocol '{o}'; protocols: surface, repetition, steane, color, shor, toric, bicycle, bacon_shor, gauge_fixing, deformation, honeycomb")),
    })
}
/// Logical qubits are paired with ideal reference qubits, so both logical X and Z are followed to the end.
fn experiment(s: &Schedule, p: f64, q: f64, pairs: Option<usize>) -> R<(Exp, usize)> {
    let quiet = |p: P| Step::Measure { p, flip: 0.0, kind: PLAIN };
    let mut steps: Vec<Step> = s.before.iter().map(|x| quiet(*x)).collect();
    let free = s.before.is_empty();
    if free { for _ in 0..2 { for g in &s.stages[..3] { for m in g { steps.push(quiet(*m)); } } } }
    let gens: Vec<P> = if free { settled(&s.stages[..3].iter().chain(&s.stages[..3]).collect::<Vec<_>>()) } else { s.before.clone() };
    let fresh: Vec<usize> = s.fresh.iter().flat_map(|f| f.1.clone()).collect();
    let mut gauge: Vec<P> = gens.clone();
    for q in &fresh { gauge.push(P::z(&[*q])); }
    // operators of gauge qubits are not logical: they must also commute with every measured product
    let mut lp = logical_pairs(&gauge, s.n);
    if !free && s.stages.iter().flatten().any(|m| lp.iter().any(|(a, b)| a.anti(*m) || b.anti(*m))) { let all: Vec<P> = s.stages.iter().flatten().chain(&s.before).copied().filter(|m| m.x & fresh.iter().fold(0, |a, q| a | 1 << q) == 0 && m.z & fresh.iter().fold(0, |a, q| a | 1 << q) == 0).collect(); let bare = commuting_pairs(&all, s.n, &fresh); if !bare.is_empty() { lp = bare; } }
    lp.truncate(pairs.unwrap_or(4));
    let k = lp.len();
    if k == 0 || s.n + k > 128 { return Err("the protocol keeps no logical qubit that this tool can follow".into()); }
    for (i, (a, b)) in lp.iter().enumerate() { let r = s.n + i; steps.push(quiet(a.times(P::x(&[r])))); steps.push(quiet(b.times(P::z(&[r])))); }
    for (i, st) in s.stages.iter().enumerate() {
        for (at, qs, plus) in &s.fresh { if *at == i { for q in qs { steps.push(Step::Reset(*q)); if *plus { steps.push(Step::Gate("h".into(), vec![*q])); } } } }
        for x in &s.idle[i] { steps.push(Step::Noise1(*x, p)); }
        for m in st { steps.push(Step::Measure { p: *m, flip: q, kind: PLAIN }); }
    }
    for x in &s.after { steps.push(quiet(*x)); }
    if free { for _ in 0..2 { for g in &s.stages[..3] { for m in g { steps.push(quiet(*m)); } } } }
    let mut t = Sym::new(s.n + k);
    for (i, st) in steps.iter().enumerate() { match st { Step::Measure { p, .. } => { t.measure(*p, i); } Step::Reset(q) => { t.measure(P::z(&[*q]), i); } Step::Gate(g, q) => t.gate(g, q)?, _ => {} } }
    // the final group, solved for its elements that touch one reference operator
    let mut g: Vec<P> = t.g.iter().map(|r| r.p).collect();
    let bit = |p: &P, b: usize| if b < k { p.x >> (s.n + b) & 1 } else { p.z >> (s.n + b - k) & 1 } == 1;
    let mut at = 0;
    for b in 0..2 * k { if let Some(i) = (at..g.len()).find(|i| bit(&g[*i], b)) { g.swap(at, i); let h = g[at]; for (j, v) in g.iter_mut().enumerate() { if j != at && bit(v, b) { *v = v.times(h); } } at += 1; } }
    if at != 2 * k { return Err("the protocol measures or loses its logical qubit".into()); }
    for x in &g[..at] { let mut x = *x; for s in t.g.iter().map(|r| r.p).filter(|p| p.x >> s.n == 0 && p.z >> s.n == 0 && p.class() != 2) { if x.times(s).weight() < x.weight() { x = x.times(s); } } steps.push(Step::Measure { p: x, flip: 0.0, kind: LOGICAL }); }
    Ok((analyse_from(s.n + k, steps, true)?, k))
}
fn lead(p: P) -> usize { if p.x != 0 { p.x.trailing_zeros() as usize } else { 128 + p.z.trailing_zeros() as usize } }
fn has(p: P, l: usize) -> bool { if l < 128 { p.x >> l & 1 == 1 } else { p.z >> (l - 128) & 1 == 1 } }
fn commuting_pairs(g: &[P], n: usize, skip: &[usize]) -> Vec<(P, P)> { let mut v: Vec<P> = (0..n).filter(|q| !skip.contains(q)).flat_map(|q| [P::x(&[q]), P::z(&[q])]).collect(); v.sort_by_key(|p| p.class()); for g in g { if let Some(k) = v.iter().position(|w| w.anti(*g)) { let h = v.remove(k); for w in v.iter_mut() { if w.anti(*g) { *w = w.times(h); } } } } let mut out = vec![]; while let Some(a) = v.pop() { if let Some(k) = v.iter().position(|w| w.anti(a)) { let b = v.remove(k); for w in v.iter_mut() { let (wa, wb) = (w.anti(a), w.anti(b)); if wb { *w = w.times(a); } if wa { *w = w.times(b); } } out.push(if a.class() == 0 { (a, b) } else { (b, a) }); } } out }
/// Every single fault: is it seen, and does the decoder undo it?
fn single_faults(d: &Dem, kind: &str) -> R { let split = matches!(kind, "matching" | "union_find") && !d.graphlike(); let parts: Vec<(Dem, Problem)> = if split { (0..2).map(|c| { let p = d.part(c); let q = p.problem(); (p, q) }).collect() } else { vec![(d.clone(), d.problem())] }; let (mut silent, mut wrong) = (0, 0); for m in &d.m { if m.d.is_empty() { silent += 1; wrong += 1; continue; } let mut s = vec![false; d.n]; for i in &m.d { s[*i] = true; } let mut g = 0; for (i, (p, q)) in parts.iter().enumerate() { let mine: Vec<bool> = if split { (0..d.n).filter(|k| d.class[*k] == i).map(|k| s[k]).collect() } else { s.clone() }; g ^= guess(p, q, &mine, kind).unwrap_or(u64::MAX); } if g != m.l { wrong += 1; } } Ok(obj! {"faults" => d.m.len(), "undetected_logical" => silent, "decoded_wrongly" => wrong}) }
fn code_protocol(a: &J) -> R {
    let kind = a.s_or("protocol", "surface");
    let d = a.u_max("distance", 3, 9)?.max(2);
    let rounds = a.u_max("rounds", 3, 20)?.max(1);
    let p = a.f_or("data_error", 0.005)?;
    let q = a.f_or("readout_error", p)?;
    if !(0.0..0.3).contains(&p) || !(0.0..0.3).contains(&q) { return Err("error rates lie between 0 and 0.3".into()); }
    let shots = a.u_max("shots", 500, 100_000)?.max(1);
    let s = schedule(kind, d, rounds)?;
    let (e, k) = experiment(&s, p, q, a.get("logical_qubits").and_then(J::as_f64).map(|v| v as usize))?;
    let dem = &e.dem;
    let graph = (0..2).all(|c| dem.part(c).graphlike()) && !dem.class.contains(&2);
    let dec = a.s_or("decoder", if graph { "matching" } else { "bp_osd" });
    if !DECODERS.contains(&dec) { return Err(format!("decoders: {}", DECODERS.join(", "))); }
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    let (zero, _) = experiment(&s, 0.0, 0.0, Some(k))?;
    Ok(obj! {"protocol" => kind, "physical_qubits" => s.n, "logical_qubits_followed" => k, "stages" => s.stages.len(), "measurements" => e.recs, "detectors" => dem.n, "error_mechanisms" => dem.m.len(), "largest_detectors_per_error" => dem.m.iter().map(|m| m.d.len()).max(), "mechanisms_without_noise" => zero.dem.m.len(), "logical_operators_preserved" => e.obs.len() == 2 * k,
        "single_faults" => single_faults(dem, dec)?, "result" => trial_json(dem, dec, shots, &mut rng)?, "error_model" => if a.b_or("include_model", false) { J::from(dem.text()) } else { J::Null }, "noise" => "independent Pauli noise on every data qubit before each stage and a flip of each outcome; gates inside a check are not modelled here"})
}

// ── circuits with check qubits, models as files, sampling ───────────────────
/// Repeated check measurement with one extra qubit per check and noise after every gate.
fn check_circuit(kind: &str, d: usize, rounds: usize, p: f64, swap: bool) -> R<(usize, Vec<Step>)> {
    let (n, checks, lz): (usize, Vec<P>, Vec<usize>) = match kind { "repetition" => (d, (0..d - 1).map(|i| P::z(&[i, i + 1])).collect(), vec![0]), "surface" => (d * d, patch(d, d, &|i, j| i * d + j), (0..d).collect()), o => return Err(format!("circuit experiments cover repetition and surface, not '{o}'")) };
    if n + checks.len() > 128 { return Err("the experiment is too large".into()); }
    let mut s = vec![];
    for q in 0..n { s.push(Step::Reset(q)); s.push(Step::Fault(P::x(&[q]), p)); }
    for _ in 0..rounds { for (i, c) in checks.iter().enumerate() { let a = n + i; s.push(Step::Reset(a)); s.push(Step::Fault(P::x(&[a]), p)); let x = c.class() == 0; if x { s.push(Step::Gate("h".into(), vec![a])); s.push(Step::Noise1(a, p)); } let v = c.x | c.z; let mut qs: Vec<usize> = (0..n).filter(|q| v >> q & 1 == 1).collect(); if qs.len() == 4 && x != swap { qs.swap(1, 2); } for q in qs { let g = if x { [a, q] } else { [q, a] }; s.push(Step::Gate("cx".into(), g.to_vec())); s.push(Step::Noise2(g[0], g[1], p)); } if x { s.push(Step::Gate("h".into(), vec![a])); s.push(Step::Noise1(a, p)); } s.push(Step::Measure { p: P::z(&[a]), flip: p, kind: PLAIN }); } }
    // final data readout: checks and the logical value are products of single outcomes, each with its own flip
    for q in 0..n { s.push(Step::Fault(P::x(&[q]), p)); }
    for c in checks.iter().filter(|c| c.class() == 1) { s.push(Step::Measure { p: *c, flip: 0.0, kind: PLAIN }); }
    s.push(Step::Measure { p: P::z(&lz), flip: 0.0, kind: LOGICAL });
    Ok((n + checks.len(), s))
}
fn steps_of(q: &Circuit, noise: f64) -> R<Vec<Step>> { let mut s = vec![]; for g in &q.ops { if g.cond.is_some() { return Err("feed-forward is not supported in the detector tools".into()); } match g.name.as_str() { "barrier" => {} "measure" => s.push(Step::Measure { p: P::z(&g.qubits), flip: noise, kind: PLAIN }), "reset" => { s.push(Step::Reset(g.qubits[0])); s.push(Step::Fault(P::x(&g.qubits), noise)); } n => { P::default().gate(n, &g.qubits)?; s.push(Step::Gate(n.into(), g.qubits.clone())); if g.qubits.len() == 1 { s.push(Step::Noise1(g.qubits[0], noise)); } else { s.push(Step::Noise2(g.qubits[0], g.qubits[1], noise)); } } } } Ok(s) }
/// 64 runs at a time: one reference run, and bit masks for how each run differs from it.
fn bulk(n: usize, steps: &[Step], shots: usize, rng: &mut Rng) -> R<Vec<Vec<u64>>> {
    let mut t = Sym::new(n);
    let mut refs: Vec<bool> = vec![];
    let mut rec = 0;
    for s in steps { match s { Step::Gate(g, q) => t.gate(g, q)?, Step::Measure { p, .. } => { let v = match t.measure(*p, rec) { Some((r, s)) => (r == 1) ^ (s.iter().filter(|i| refs[**i]).count() % 2 == 1), None => false }; refs.push(v); rec += 1; } Step::Reset(q) => { let v = match t.measure(P::z(&[*q]), rec) { Some((r, s)) => (r == 1) ^ (s.iter().filter(|i| refs[**i]).count() % 2 == 1), None => false }; if v { for g in t.g.iter_mut() { if g.p.z >> q & 1 == 1 { g.r ^= 1; } } } refs.push(v); rec += 1; } _ => {} } }
    let mut out = vec![vec![0u64; shots.div_ceil(64)]; rec];
    for b in 0..shots.div_ceil(64) {
        let (mut x, mut z) = (vec![0u64; n], (0..n).map(|_| rng.u64()).collect::<Vec<_>>());
        let mut r = 0;
        let hit = |p: f64, rng: &mut Rng| -> u64 { if p <= 0.0 { return 0; } let l = (1.0 - p).ln(); let mut m = 0; let mut k = (rng.f64().max(1e-300).ln() / l) as usize; while k < 64 { m |= 1 << k; k += 1 + (rng.f64().max(1e-300).ln() / l) as usize; } m };
        for s in steps { match s {
            Step::Gate(g, q) => { let a = q[0]; match g.as_str() { "h" => std::mem::swap(&mut x[a], &mut z[a]), "s" | "sdg" => z[a] ^= x[a], "sx" => x[a] ^= z[a], "cx" => { x[q[1]] ^= x[a]; z[a] ^= z[q[1]]; } "cz" => { z[q[1]] ^= x[a]; z[a] ^= x[q[1]]; } "swap" => { x.swap(a, q[1]); z.swap(a, q[1]); } _ => {} } }
            Step::Measure { p, flip, .. } => { let mut m = hit(*flip, rng); let mix = rng.u64(); for q in 0..n { if p.z >> q & 1 == 1 { m ^= x[q]; } if p.x >> q & 1 == 1 { m ^= z[q]; } } for q in 0..n { if p.x >> q & 1 == 1 { x[q] ^= mix; } if p.z >> q & 1 == 1 { z[q] ^= mix; } } out[r][b] = m ^ if refs[r] { u64::MAX } else { 0 }; r += 1; }
            Step::Reset(q) => { x[*q] = 0; z[*q] = rng.u64(); r += 1; }
            Step::Noise1(q, p) => { let mut m = hit(*p, rng); while m != 0 { let i = m & m.wrapping_neg(); m ^= i; match rng.below(3) { 0 => x[*q] ^= i, 1 => z[*q] ^= i, _ => { x[*q] ^= i; z[*q] ^= i; } } } }
            Step::Noise2(a, c, p) => { let mut m = hit(*p, rng); while m != 0 { let i = m & m.wrapping_neg(); m ^= i; let k = 1 + rng.below(15); if k & 1 > 0 { x[*a] ^= i; } if k & 2 > 0 { z[*a] ^= i; } if k & 4 > 0 { x[*c] ^= i; } if k & 8 > 0 { z[*c] ^= i; } } }
            Step::Fault(f, p) => { let m = hit(*p, rng); for q in 0..n { if f.x >> q & 1 == 1 { x[q] ^= m; } if f.z >> q & 1 == 1 { z[q] ^= m; } } }
        } }
    }
    Ok(out)
}
fn detector_model(a: &J) -> R {
    let action = a.s_or("action", "build");
    let noise = a.f_or("noise", 0.002)?;
    if !(0.0..0.3).contains(&noise) { return Err("'noise' is between 0 and 0.3".into()); }
    let shots = a.u_max("shots", 1000, 1_000_000)?.max(1);
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    let made = || -> R<(usize, Vec<Step>)> { if a.has("circuit") { let q = crate::ops_sim::circuit_of(a)?; if q.n > 128 { return Err("up to 128 qubits".into()); } Ok((q.n, steps_of(&q, noise)?)) } else { check_circuit(a.s_or("code", "repetition"), a.u_max("distance", 3, 9)?.max(2), a.u_max("rounds", 3, 20)?.max(1), noise, a.b_or("other_gate_order", false)) } };
    match action {
        "build" => { let (n, s) = made()?; let e = analyse(n, s)?; let t = e.dem.text(); let back = Dem::parse(&t)?; Ok(obj! {"qubits" => n, "measurements" => e.recs, "detectors" => e.det.iter().map(|d| J::from(d.1.clone())).collect::<Vec<_>>(), "observables" => e.obs.iter().map(|d| J::from(d.1.clone())).collect::<Vec<_>>(), "mechanisms" => e.dem.m.len(), "graphlike" => e.dem.graphlike(), "model" => t, "reread_identical" => back.m == e.dem.m && back.n == e.dem.n && back.k == e.dem.k}) }
        "search" => { let d = if a.has("model") { Dem::parse(a.s("model")?)? } else { let (n, s) = made()?; let d = analyse(n, s)?.dem; if d.graphlike() { d } else { d.part(1) } }; let skipped = d.m.iter().filter(|m| m.d.len() > 2).count(); let p = d.shortest(); let l = p.as_ref().map(|p| p.iter().fold(0, |a, i| a ^ d.m[*i].l)); Ok(obj! {"fewest_errors" => p.as_ref().map(Vec::len), "errors" => p.map(|p| p.iter().map(|i| d.m[*i].d.iter().map(|x| format!("D{x}")).collect::<Vec<_>>().join(" ")).collect::<Vec<_>>()), "observables_flipped" => l.map(|l| (0..64).filter(|k| l >> k & 1 == 1).collect::<Vec<usize>>()), "skipped_errors_with_more_than_two_detectors" => skipped, "note" => if skipped > 0 { "only errors with at most two detectors were searched, so the true minimum may be lower" } else { "exact minimum for this model" }}) }
        "decode" => { let d = if a.has("model") { Dem::parse(a.s("model")?)? } else { let (n, s) = made()?; analyse(n, s)?.dem }; if d.m.is_empty() { return Err("the model has no errors".into()); } let dec = a.s_or("decoder", if d.graphlike() || d.part(0).graphlike() && d.part(1).graphlike() && !d.class.contains(&2) { "matching" } else { "bp_osd" }); if !DECODERS.contains(&dec) { return Err(format!("decoders: {}", DECODERS.join(", "))); } trial_json(&d, dec, shots.min(100_000), &mut rng) }
        "sample" => { let (n, s) = made()?; let t = Instant::now(); let r = bulk(n, &s, shots, &mut rng)?; let ms = t.elapsed().as_secs_f64() * 1e3; let e = analyse(n, s)?; let last = |k: usize| if k + 1 == shots.div_ceil(64) && shots % 64 != 0 { (1u64 << (shots % 64)) - 1 } else { u64::MAX }; let rate = |d: &(u8, Vec<usize>)| (0..shots.div_ceil(64)).map(|b| ((d.1.iter().fold(0, |a, i| a ^ r[*i][b]) ^ if d.0 == 1 { u64::MAX } else { 0 }) & last(b)).count_ones() as usize).sum::<usize>() as f64 / shots as f64; let want: Vec<f64> = (0..e.dem.n).map(|i| (1.0 - e.dem.m.iter().filter(|m| m.d.contains(&i)).map(|m| 1.0 - 2.0 * m.p).product::<f64>()) / 2.0).collect(); let got: Vec<f64> = e.det.iter().map(rate).collect(); let visible: Vec<usize> = { let mut k = 0; e.steps.iter().filter_map(|s| match s { Step::Measure { .. } => { k += 1; Some(k - 1) } Step::Reset(_) => { k += 1; None } _ => None }).collect() }; let show = shots.min(a.u_max("show", 8, 1000)?); Ok(obj! {"shots" => shots, "measurements" => visible.len(), "records" => (0..show).map(|s| visible.iter().map(|m| if r[*m][s / 64] >> (s % 64) & 1 == 1 { '1' } else { '0' }).collect::<String>()).collect::<Vec<_>>(), "ones" => visible.iter().map(|m| (0..shots.div_ceil(64)).map(|b| (r[*m][b] & last(b)).count_ones() as usize).sum::<usize>()).collect::<Vec<_>>(), "detector_rates" => got.clone(), "detector_rates_from_model" => want.clone(), "largest_rate_difference" => got.iter().zip(&want).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max), "ms" => ms}) }
        "convert" => { let (n, s) = made()?; let e = analyse(n, s)?; let rec = a.arr("records")?; let visible = e.steps.iter().filter(|s| matches!(s, Step::Measure { .. })).count(); let mut pos = vec![usize::MAX; e.recs]; let (mut k, mut v) = (0, 0); for s in &e.steps { match s { Step::Measure { .. } => { pos[k] = v; k += 1; v += 1; } Step::Reset(_) => k += 1, _ => {} } } let mut out = vec![]; for r in rec { let b: Vec<bool> = r.as_str().unwrap_or("").chars().map(|c| c == '1').collect(); if b.len() != visible { return Err(format!("each record needs {visible} digits, one per measurement")); } let f = |d: &(u8, Vec<usize>)| (d.0 == 1) ^ (d.1.iter().filter(|i| pos[**i] != usize::MAX && b[pos[**i]]).count() % 2 == 1); out.push(obj! {"detectors" => e.det.iter().enumerate().filter(|x| f(x.1)).map(|x| x.0).collect::<Vec<_>>(), "observables" => e.obs.iter().enumerate().filter(|x| f(x.1)).map(|x| x.0).collect::<Vec<_>>()}); } Ok(obj! {"events" => J::Arr(out)}) }
        o => Err(format!("unknown action '{o}'; actions: build, search, decode, sample, convert")),
    }
}

// ── joint logical measurements by merging patches ───────────────────────────
fn lattice_surgery(a: &J) -> R {
    let d = a.u_max("distance", 3, 5)?;
    if d != 3 && d != 5 { return Err("'distance' is 3 or 5".into()); }
    let op = a.s_or("operation", "xx");
    if !["xx", "zz", "cnot"].contains(&op) { return Err("'operation' is xx, zz or cnot".into()); }
    if op == "cnot" && d > 3 { return Err("the CNOT demonstration runs at distance 3".into()); }
    let rounds = a.u_max("rounds", d, 10)?.max(1);
    let p = a.f_or("data_error", 0.002)?;
    if !(0.0..0.1).contains(&p) { return Err("'data_error' is between 0 and 0.1".into()); }
    // patches sit on a grid with one spare line between them; merging sideways measures XX, merging downwards ZZ
    let w = 2 * d + 1;
    let id = |i: usize, j: usize| i * w + j;
    let rect = |r0: usize, c0: usize, r: usize, c: usize| patch(r, c, &|i, j| id(r0 + i, c0 + j));
    let homes: Vec<(usize, usize)> = match op { "xx" => vec![(0, 0), (0, d + 1)], "zz" => vec![(0, 0), (d + 1, 0)], _ => vec![(0, 0), (d + 1, d + 1), (d + 1, 0)] };
    let grid = w * if op == "xx" { d } else { w };
    let k = homes.len();
    let logic = |h: (usize, usize)| (P::x(&(0..d).map(|i| id(h.0 + i, h.1)).collect::<Vec<_>>()), P::z(&(0..d).map(|j| id(h.0, h.1 + j)).collect::<Vec<_>>()));
    let used: Vec<bool> = { let mut u = vec![false; grid]; for h in &homes { for i in 0..d { for j in 0..d { u[id(h.0 + i, h.1 + j)] = true; } } } u };
    let refs = if op == "cnot" { 2 } else { 2 };
    let n = grid + refs;
    if n > 128 { return Err("the layout is too large".into()); }
    let quiet = |p: P| Step::Measure { p, flip: 0.0, kind: PLAIN };
    let own: Vec<P> = homes.iter().flat_map(|h| rect(h.0, h.1, d, d)).collect();
    let mut s: Vec<Step> = own.iter().map(|x| quiet(*x)).collect();
    for r in 0..refs { let (x, z) = logic(homes[r]); s.push(quiet(x.times(P::x(&[grid + r])))); s.push(quiet(z.times(P::z(&[grid + r])))); }
    let alive: Vec<usize> = (0..grid).filter(|q| used[*q]).collect();
    let round = |s: &mut Vec<Step>, c: &[P], also: &[usize]| { for q in alive.iter().chain(also) { s.push(Step::Noise1(*q, p)); } for m in c { s.push(Step::Measure { p: *m, flip: p, kind: PLAIN }); } };
    let merge = |s: &mut Vec<Step>, x: usize, y: usize, xx: bool| { let (h, g) = (homes[x], homes[y]); let (r0, c0) = (h.0.min(g.0), h.1.min(g.1)); let big = if xx { rect(r0, c0, d, w) } else { rect(r0, c0, w, d) }; let line: Vec<usize> = (0..d).map(|i| if xx { id(r0 + i, c0 + d) } else { id(r0 + d, c0 + i) }).collect(); let rest: Vec<P> = homes.iter().enumerate().filter(|z| z.0 != x && z.0 != y).flat_map(|(_, h)| rect(h.0, h.1, d, d)).collect(); for q in &line { s.push(Step::Reset(*q)); if !xx { s.push(Step::Gate("h".into(), vec![*q])); } } let all: Vec<P> = big.into_iter().chain(rest).collect(); for _ in 0..rounds { round(s, &all, &line); } for q in &line { s.push(Step::Measure { p: if xx { P::z(&[*q]) } else { P::x(&[*q]) }, flip: p, kind: PLAIN }); } round(s, &own, &[]); };
    if op == "cnot" { // helper in |0⟩ joins the target by XX and the control by ZZ, then leaves by an X readout
        let (hx, hz) = logic(homes[2]); s.push(quiet(hz)); let _ = hx;
        merge(&mut s, 2, 1, true); merge(&mut s, 0, 2, false);
        s.push(quiet(hx));
    } else { merge(&mut s, 0, 1, op == "xx"); }
    for x in own.iter() { s.push(quiet(*x)); }
    // what the operation must leave behind, written with the reference qubits
    let ((x0, z0), (x1, z1)) = (logic(homes[0]), logic(homes[1]));
    let (rx, rz) = (|r: usize| P::x(&[grid + r]), |r: usize| P::z(&[grid + r]));
    let goal: Vec<(&str, P)> = match op { "xx" => vec![("X₁X₂ was measured", x0.times(x1)), ("X₁ is kept", x0.times(rx(0))), ("X₂ is kept", x1.times(rx(1))), ("Z₁Z₂ is kept", z0.times(z1).times(rz(0)).times(rz(1)))], "zz" => vec![("Z₁Z₂ was measured", z0.times(z1)), ("Z₁ is kept", z0.times(rz(0))), ("Z₂ is kept", z1.times(rz(1))), ("X₁X₂ is kept", x0.times(x1).times(rx(0)).times(rx(1)))], _ => vec![("X₁ → X₁X₂", x0.times(x1).times(rx(0))), ("Z₁ → Z₁", z0.times(rz(0))), ("X₂ → X₂", x1.times(rx(1))), ("Z₂ → Z₁Z₂", z0.times(z1).times(rz(1)))] };
    let goals: Vec<P> = goal.iter().map(|g| g.1).collect();
    for g in goals.iter().take(4) { s.push(Step::Measure { p: *g, flip: 0.0, kind: LOGICAL }); }
    let e = analyse_from(n, s, true).map_err(|m| format!("the operation does not act as claimed: {m}"))?;
    let shots = a.u_max("shots", 300, 50_000)?.max(1);
    let dec = a.s_or("decoder", "matching");
    if !DECODERS.contains(&dec) { return Err(format!("decoders: {}", DECODERS.join(", "))); }
    Ok(obj! {"operation" => op, "distance" => d, "data_qubits" => used.iter().filter(|x| **x).count(), "spare_qubits" => grid - used.iter().filter(|x| **x).count(), "relations_verified" => goal.iter().zip(&e.obs).map(|(g, o)| obj! {"relation" => g.0, "outcomes_in_sign" => o.1.len() - 1}).collect::<Vec<_>>(), "all_relations_hold" => e.obs.len() == goals.len(), "patches" => k, "code_cycles" => if op == "cnot" { 2 * rounds + 2 } else { rounds + 1 }, "detectors" => e.dem.n, "single_faults" => single_faults(&e.dem, dec)?, "result" => trial_json(&e.dem, dec, shots, &mut Rng::new(a.u_max("seed", 1, 1 << 30)? as u64))?, "pauli_frame" => "each relation holds up to a sign given by recorded outcomes, so corrections stay in software"})
}

// ── bosonic codes ───────────────────────────────────────────────────────────
fn bosonic_code(a: &J) -> R {
    let kind = a.s_or("code", "binomial");
    let dim = a.u_max("cutoff", if kind == "gkp" { 40 } else { 24 }, 60)?.max(6);
    let loss = a.f_or("loss", 0.02)?;
    if !(0.0..0.9).contains(&loss) { return Err("'loss' is between 0 and 0.9".into()); }
    let fact = |n: usize| (1..=n).map(|k| (k as f64).ln()).sum::<f64>();
    let words = |kind: &str, dim: usize| -> R<Vec<Vec<C>>> { let mut v = vec![vec![ZERO; dim]; 2]; match kind {
        "binomial" => { v[0][0] = c(0.5f64.sqrt(), 0.0); v[0][4] = c(0.5f64.sqrt(), 0.0); v[1][2] = ONE; }
        "cat" => { let al = a.f_or("alpha", 1.7)?; if !(0.5..3.5).contains(&al) { return Err("'alpha' is between 0.5 and 3.5".into()); } for n in 0..dim { if n % 4 == 0 || n % 4 == 2 { v[n % 4 / 2][n] = c((n as f64 * al.ln() - fact(n) / 2.0 - al * al / 2.0).exp(), 0.0); } } }
        "gkp" => { let del = a.f_or("envelope", 0.35)?; if !(0.2..0.8).contains(&del) { return Err("'envelope' is between 0.2 and 0.8".into()); } let step = 0.02; for i in -500i32..=500 { let x = f64::from(i) * step; let mut h = vec![0.0; dim]; h[0] = PI.powf(-0.25) * (-x * x / 2.0).exp(); if dim > 1 { h[1] = 2f64.sqrt() * x * h[0]; } for n in 2..dim { h[n] = (2.0 / n as f64).sqrt() * x * h[n - 1] - ((n - 1) as f64 / n as f64).sqrt() * h[n - 2]; } for (b, w) in v.iter_mut().enumerate() { let mut psi = 0.0; for s in -5i32..=5 { let c0 = (2 * s + b as i32) as f64 * PI.sqrt(); psi += (-(x - c0).powi(2) / (2.0 * del * del) - c0 * c0 * del * del / 2.0).exp(); } for n in 0..dim { w[n].re += psi * h[n] * step; } } } }
        "none" => { v[0][0] = ONE; v[1][1] = ONE; }
        o => return Err(format!("unknown code '{o}'; codes: binomial, cat, gkp")) }
        for w in v.iter_mut() { crate::num::normalize(w); }
        let o = crate::num::dot(&v[0], &v[1]); let f = v[0].clone(); for (x, y) in v[1].iter_mut().zip(&f) { *x = *x - o * *y; } crate::num::normalize(&mut v[1]); Ok(v) };
    let kraus = |g: f64, dim: usize| -> Vec<Mat> { (0..dim.min(16)).map(|k| { let mut m = Mat::zeros(dim, dim); for n in k..dim { m.set(n - k, n, c(((fact(n) - fact(k) - fact(n - k)) / 2.0).exp() * g.powf(k as f64 / 2.0) * (1.0 - g).powf((n - k) as f64 / 2.0), 0.0)); } m }).collect() };
    // the transpose channel, a recovery that is close to the best one for every code
    let fidelity = |kind: &str, g: f64, dim: usize| -> R<(f64, f64)> { let v = words(kind, dim)?; let enc = { let mut m = Mat::zeros(dim, 2); for b in 0..2 { for n in 0..dim { m.set(n, b, v[b][n]); } } m }; let k: Vec<Mat> = kraus(g, dim).iter().map(|a| a.mul(&enc)).collect(); let mut rho = Mat::zeros(dim, dim); for a in &k { rho = rho.add(&a.mul(&a.dag())); } let half = herm_fn(&rho, |x| c(if x > 1e-11 { x.powf(-0.5) } else { 0.0 }, 0.0)); let rec: Vec<Mat> = k.iter().map(|a| a.dag().mul(&half)).collect(); let mut f = 0.0; for r in &rec { for a in &k { f += r.mul(a).trace().norm2() / 4.0; } } let photons = (0..2).map(|b| v[b].iter().enumerate().map(|(n, z)| n as f64 * z.norm2()).sum::<f64>()).sum::<f64>() / 2.0; Ok((f, photons)) };
    let (f, photons) = fidelity(kind, loss, dim)?;
    let (f2, _) = fidelity(kind, loss, dim + 8)?;
    let (bare, _) = fidelity("none", loss, 6)?;
    let v = words(kind, dim)?;
    // known fault: exactly one lost photon
    let one = { let l = |w: &Vec<C>| -> Vec<C> { (0..dim).map(|n| if n + 1 < dim { w[n + 1].scale(((n + 1) as f64).sqrt()) } else { ZERO }).collect() }; let (e0, e1) = (l(&v[0]), l(&v[1])); let (n0, n1) = (crate::num::norm(&e0), crate::num::norm(&e1)); let stay = (0..2).map(|b| crate::num::dot(&v[b], &e0).norm2() + crate::num::dot(&v[b], &e1).norm2()).sum::<f64>(); obj! {"overlap_with_code_space" => stay, "equal_loss_rate_of_both_words" => (n0 * n0 - n1 * n1).abs() / (n0 * n0).max(1e-12), "words_stay_orthogonal" => crate::num::dot(&e0, &e1).abs()} };
    let mut o = vec![("code".to_string(), J::from(kind)), ("cutoff".into(), J::from(dim)), ("mean_photons".into(), J::from(photons)), ("loss".into(), J::from(loss)), ("infidelity".into(), J::from(1.0 - f)), ("change_with_larger_cutoff".into(), J::from((f - f2).abs())), ("infidelity_without_code".into(), J::from(1.0 - bare)), ("helps_at_this_loss".into(), J::from(f > bare)), ("one_photon_lost".into(), one)];
    let shots = a.u_max("shots", 20_000, 1_000_000)?.max(1);
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    if kind == "gkp" { let s = a.f_or("shift_sigma", 0.35)?; if !(0.0..3.0).contains(&s) { return Err("'shift_sigma' is between 0 and 3".into()); } let t = Instant::now(); let wrong = |x: f64| (x / PI.sqrt()).round().rem_euclid(2.0) == 1.0; let k = (0..shots).filter(|_| wrong(s * rng.normal()) | wrong(s * rng.normal())).count(); let us = t.elapsed().as_secs_f64() * 1e6 / shots as f64; let cdf = |a: f64, b: f64| { let m = 4000; let h = (b - a) / m as f64; (0..m).map(|i| { let x = a + (i as f64 + 0.5) * h; (-x * x / 2.0).exp() }).sum::<f64>() * h / (2.0 * PI).sqrt() }; let one = if s == 0.0 { 0.0 } else { (0..6).map(|j| { let c0 = (2 * j + 1) as f64 * PI.sqrt(); 2.0 * cdf((c0 - PI.sqrt() / 2.0) / s, (c0 + PI.sqrt() / 2.0) / s) }).sum::<f64>() }; o.push(("shift_errors".into(), obj! {"sigma" => s, "shots" => shots, "logical_error" => k as f64 / shots as f64, "interval95" => wilson(k, shots).to_vec(), "formula" => 1.0 - (1.0 - one) * (1.0 - one), "mean_latency_us" => us, "model" => "ideal grid states with Gaussian shifts in both quadratures"})); }
    else { let k = (0..shots).filter(|_| rng.f64() > f).count(); o.push(("sampled".into(), obj! {"shots" => shots, "logical_error" => k as f64 / shots as f64, "interval95" => wilson(k, shots).to_vec(), "drawn_from" => "the computed entanglement fidelity, so the interval shows what an experiment of this size could resolve"})); }
    Ok(J::Obj(o))
}

// ── decoders compared on the same syndromes ─────────────────────────────────
/// Probability of each logical class by summing over all check products, one variable at a time.
fn coset_ml(checks: &[Vec<usize>], logical: &[usize], e: &[bool], p: &[f64]) -> Option<(f64, usize)> {
    let m = checks.len();
    let mut out = [0.0; 2];
    let mut widest = 0;
    for (l, o) in out.iter_mut().enumerate() {
        // one table per qubit over the checks that touch it
        let mut f: Vec<(Vec<usize>, Vec<f64>)> = (0..e.len()).map(|q| { let v: Vec<usize> = (0..m).filter(|c| checks[*c].contains(&q)).collect(); let base = e[q] ^ (l == 1 && logical.contains(&q)); let t = (0..1usize << v.len()).map(|b| if base ^ (b.count_ones() % 2 == 1) { p[q] } else { 1.0 - p[q] }).collect(); (v, t) }).collect();
        for _ in 0..m {
            let left: BTreeSet<usize> = f.iter().flat_map(|x| x.0.iter().copied()).collect();
            let Some(v) = left.iter().copied().min_by_key(|v| f.iter().filter(|x| x.0.contains(v)).flat_map(|x| x.0.iter()).collect::<BTreeSet<_>>().len()) else { break };
            let (hit, rest): (Vec<_>, Vec<_>) = f.into_iter().partition(|x| x.0.contains(&v));
            let scope: Vec<usize> = hit.iter().flat_map(|x| x.0.iter().copied()).filter(|x| *x != v).collect::<BTreeSet<_>>().into_iter().collect();
            widest = widest.max(scope.len() + 1);
            if scope.len() > 20 { return None; }
            let idx: Vec<Vec<usize>> = hit.iter().map(|x| x.0.iter().map(|w| scope.iter().position(|s| s == w).unwrap_or(usize::MAX)).collect()).collect();
            let t = (0..1usize << scope.len()).map(|b| (0..2).map(|bv| hit.iter().zip(&idx).map(|(h, ix)| h.1[ix.iter().enumerate().fold(0, |a, (k, i)| a | (if *i == usize::MAX { bv } else { b >> i & 1 }) << k)]).product::<f64>()).sum()).collect();
            f = rest; f.push((scope, t));
        }
        *o = f.iter().map(|x| x.1[0]).product();
    }
    Some((out[1] / (out[0] + out[1]).max(1e-300), widest))
}
fn decoder_study(a: &J) -> R {
    let kind = a.s_or("study", "maximum_likelihood");
    let shots = a.u_max("shots", 1000, 50_000)?.max(10);
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    let p = a.f_or("error", 0.08)?;
    if !(1e-4..0.4).contains(&p) { return Err("'error' is between 0.0001 and 0.4".into()); }
    let d = a.u_max("distance", 3, 7)?.max(3) | 1;
    let code = patch(d, d, &|i, j| i * d + j);
    let sup = |v: u128| (0..d * d).filter(|q| v >> q & 1 == 1).collect::<Vec<usize>>();
    let (zs, xs): (Vec<Vec<usize>>, Vec<Vec<usize>>) = (code.iter().filter(|c| c.class() == 1).map(|c| sup(c.z)).collect(), code.iter().filter(|c| c.class() == 0).map(|c| sup(c.x)).collect());
    let (lx, lz): (Vec<usize>, Vec<usize>) = ((0..d).map(|i| i * d).collect(), (0..d).collect());
    let pr = Problem { rows: zs.len(), cols: (0..d * d).map(|q| (0..zs.len()).filter(|c| zs[*c].contains(&q)).collect()).collect(), p: vec![p; d * d] };
    let flips = |e: &[bool]| lz.iter().filter(|q| e[**q]).count() % 2 == 1;
    let line = |n: &str, k: usize, shots: usize, us: f64| obj! {"decoder" => n, "shots" => shots, "failures" => k, "logical_error" => k as f64 / shots as f64, "interval95" => wilson(k, shots).to_vec(), "mean_latency_us" => us / shots as f64};
    Ok(match kind {
        "maximum_likelihood" => {
            let mut t = [(0usize, 0.0); 3]; let mut wide = 0;
            for _ in 0..shots { let e: Vec<bool> = (0..d * d).map(|_| rng.chance(p)).collect(); let s = pr.syndrome(&e); let c0 = Instant::now(); let m = matching(&pr, &s).map(|x| x.0); t[0].1 += c0.elapsed().as_secs_f64() * 1e6; let c0 = Instant::now(); let u = union_find(&pr, &s, &[]); t[1].1 += c0.elapsed().as_secs_f64() * 1e6; let m = m.ok_or("matching failed")?; let c0 = Instant::now(); let (q, w) = coset_ml(&xs, &lx, &m, &pr.p).ok_or("the contraction became too wide")?; t[2].1 += c0.elapsed().as_secs_f64() * 1e6; wide = wide.max(w); t[0].0 += usize::from(flips(&m) != flips(&e)); t[1].0 += usize::from(u.is_none_or(|u| flips(&u) != flips(&e))); t[2].0 += usize::from((flips(&m) ^ (q > 0.5)) != flips(&e)); }
            obj! {"study" => kind, "distance" => d, "error" => p, "rows" => vec![line("matching", t[0].0, shots, t[0].1), line("union_find", t[1].0, shots, t[1].1), line("tensor_network", t[2].0, shots, t[2].1)], "largest_contraction_width" => wide, "note" => "the tensor-network decoder adds up every error with the same syndrome exactly; it is the best possible decoder for this noise"}
        }
        "neural" => {
            if d > 5 { return Err("the small network covers distance 3 and 5".into()); }
            let (ni, nh) = (zs.len(), a.u_max("hidden", 32, 128)?.max(4));
            let n_train = a.u_max("training_samples", 20_000, 200_000)?.max(100);
            let mut w1: Vec<f64> = (0..(ni + 1) * nh).map(|_| rng.normal() * 0.5).collect(); let mut w2: Vec<f64> = (0..nh + 1).map(|_| rng.normal() * 0.3).collect();
            // the network answers: does the simple rule 'match every defect' leave a logical error?
            let input = |s: &[bool]| -> Vec<f64> { s.iter().map(|b| if *b { 1.0 } else { -1.0 }).collect() };
            let run = |w1: &[f64], w2: &[f64], x: &[f64]| { let h: Vec<f64> = (0..nh).map(|j| (w1[j * (ni + 1) + ni] + (0..ni).map(|i| w1[j * (ni + 1) + i] * x[i]).sum::<f64>()).tanh()).collect(); let o = w2[nh] + (0..nh).map(|j| w2[j] * h[j]).sum::<f64>(); (h, 1.0 / (1.0 + (-o).exp())) };
            // a fixed linear lift gives one error for each syndrome; the class is learned relative to it
            let lift = |s: &[bool]| -> Vec<bool> { let mut e = vec![false; d * d]; let mut s = s.to_vec(); for (c, z) in zs.iter().enumerate() { let _ = c; let _ = z; } if let Some(m) = union_find(&pr, &s, &[]) { e = m; s.clear(); } e };
            let mut seen = 0;
            for t in 0..n_train { let e: Vec<bool> = (0..d * d).map(|_| rng.chance(p)).collect(); let s = pr.syndrome(&e); let y = f64::from(flips(&lift(&s)) != flips(&e)); let x = input(&s); let (h, o) = run(&w1, &w2, &x); let r = 0.05 / (1.0 + t as f64 / n_train as f64 * 4.0); let g = o - y; for j in 0..nh { let b = g * w2[j] * (1.0 - h[j] * h[j]); for i in 0..ni { w1[j * (ni + 1) + i] -= r * b * x[i]; } w1[j * (ni + 1) + ni] -= r * b; w2[j] -= r * g * h[j]; } w2[nh] -= r * g; seen += 1; }
            let mut t = [(0usize, 0.0); 3];
            for _ in 0..shots { let e: Vec<bool> = (0..d * d).map(|_| rng.chance(p)).collect(); let s = pr.syndrome(&e); let c0 = Instant::now(); let l = lift(&s); t[1].1 += c0.elapsed().as_secs_f64() * 1e6; let o = run(&w1, &w2, &input(&s)).1; t[2].1 += c0.elapsed().as_secs_f64() * 1e6; let c0 = Instant::now(); let m = matching(&pr, &s).ok_or("matching failed")?.0; t[0].1 += c0.elapsed().as_secs_f64() * 1e6; t[0].0 += usize::from(flips(&m) != flips(&e)); t[1].0 += usize::from(flips(&l) != flips(&e)); t[2].0 += usize::from((flips(&l) ^ (o > 0.5)) != flips(&e)); }
            obj! {"study" => kind, "distance" => d, "error" => p, "training_samples" => seen, "parameters" => w1.len() + w2.len(), "rows" => vec![line("matching", t[0].0, shots, t[0].1), line("union_find", t[1].0, shots, t[1].1), line("union_find with network", t[2].0, shots, t[2].1)], "note" => "tested on new errors at the training rate; a network trained at one rate and distance does not carry over by itself"}
        }
        "correlated" => { // Y errors link both kinds of checks; a joint decoder can use that
            let s = Schedule { n: d * d, before: code.clone(), stages: vec![code.clone()], fresh: vec![], after: code.clone(), idle: vec![(0..d * d).collect()] }; let (e, _) = experiment(&s, 0.0, 0.0, None)?; let mut st = e.steps.clone(); let at = st.iter().position(|x| matches!(x, Step::Noise1(..))).ok_or("no noise")?; st.splice(at..at + d * d, (0..d * d).map(|q| Step::Fault(P { x: 1 << q, z: 1 << q }, p))); let y = analyse_from(d * d + 1, st, true)?.dem; let mut r2 = Rng::new(9); let x = trial(&y, "matching", shots, &mut r2)?; let mut r2 = Rng::new(9); let j = trial(&y, "bp_osd", shots, &mut r2)?; obj! {"study" => kind, "distance" => d, "error" => p, "noise" => "Y errors only: every fault fires X and Z checks together", "rows" => vec![line("matching, X and Z apart", x.0, shots, x.1 * shots as f64), line("bp_osd on the joint model", j.0, shots, j.1 * shots as f64)]} }
        "crosstalk" => { // neighbouring data qubits fail in pairs; compare a decoder told about it with one that is not
            let single: Vec<Mech> = (0..d * d).map(|q| Mech { p: p / 4.0, d: pr.cols[q].clone(), l: u64::from(lz.contains(&q)) }).collect(); let mut m = single.clone(); for i in 0..d { for j in 0..d - 1 { let (q, r) = (i * d + j, i * d + j + 1); let mut s: BTreeSet<usize> = pr.cols[q].iter().copied().collect(); for x in &pr.cols[r] { if !s.remove(x) { s.insert(*x); } } m.push(Mech { p, d: s.into_iter().collect(), l: u64::from(lz.contains(&q)) ^ u64::from(lz.contains(&r)) }); } } let dem = Dem { n: zs.len(), k: 1, m, class: vec![1; zs.len()], lclass: vec![1] }; let blind = Dem { m: single.iter().map(|m| Mech { p: 2.0 * p, ..m.clone() }).collect(), ..dem.clone() }; let (pa, pb) = (dem.problem(), blind.problem()); let mut t = [(0usize, 0.0); 2]; for _ in 0..shots { let (s, l) = dem.sample(&mut rng); for (k, (dm, q)) in [(&dem, &pa), (&blind, &pb)].into_iter().enumerate() { let c0 = Instant::now(); let g = guess(dm, q, &s, "bp_osd"); t[k].1 += c0.elapsed().as_secs_f64() * 1e6; t[k].0 += usize::from(g != Some(l)); } } obj! {"study" => kind, "distance" => d, "pair_error" => p, "rows" => vec![line("told about pair errors", t[0].0, shots, t[0].1), line("assumes independent errors", t[1].0, shots, t[1].1)]} }
        "leakage" => { // a leaked qubit gives random values until it is replaced; a flag turns it into a known-position error
            let leak = a.f_or("leakage", 0.05)?; if !(0.0..0.5).contains(&leak) { return Err("'leakage' is between 0 and 0.5".into()); } let q = Problem { p: vec![p / 4.0 + leak / 2.0; d * d], ..Problem { rows: pr.rows, cols: pr.cols.clone(), p: vec![] } }; let mut t = [(0usize, 0.0); 2]; let mut leaked = 0; for _ in 0..shots { let gone: Vec<bool> = (0..d * d).map(|_| rng.chance(leak)).collect(); leaked += gone.iter().filter(|x| **x).count(); let e: Vec<bool> = gone.iter().map(|g| if *g { rng.chance(0.5) } else { rng.chance(p / 4.0) }).collect(); let s = q.syndrome(&e); let c0 = Instant::now(); let u = union_find(&q, &s, &gone); t[0].1 += c0.elapsed().as_secs_f64() * 1e6; let c0 = Instant::now(); let m = union_find(&q, &s, &[]); t[1].1 += c0.elapsed().as_secs_f64() * 1e6; t[0].0 += usize::from(u.is_none_or(|u| flips(&u) != flips(&e))); t[1].0 += usize::from(m.is_none_or(|u| flips(&u) != flips(&e))); } obj! {"study" => kind, "distance" => d, "leakage" => leak, "mean_leaked_qubits" => leaked as f64 / shots as f64, "rows" => vec![line("leakage flagged", t[0].0, shots, t[0].1), line("leakage unnoticed", t[1].0, shots, t[1].1)]} }
        "relay" => { let s = schedule("bicycle", 6, 1)?; let (e, _) = experiment(&s, p / 4.0, 0.0, Some(2))?; let dem = e.dem.part(1); let mut rows = vec![]; for k in ["bp_osd", "relay_bp"] { let mut r = Rng::new(5); let (b, us) = trial(&dem, k, shots, &mut r)?; rows.push(line(k, b, shots, us * shots as f64)); } let q = dem.problem(); let mut r = Rng::new(5); let mut alone = [0usize; 2]; for _ in 0..shots { let (s, _) = dem.sample(&mut r); alone[0] += usize::from(relay_bp(&q, &s, 1, 40, 7).is_some()); alone[1] += usize::from(relay_bp(&q, &s, 12, 40, 7).is_some()); } obj! {"study" => kind, "physical_qubits" => s.n, "error" => p / 4.0, "rows" => J::Arr(rows), "converged_without_matrix_solve" => obj! {"one_run" => alone[0] as f64 / shots as f64, "relay" => alone[1] as f64 / shots as f64}} }
        o => return Err(format!("unknown study '{o}'; studies: maximum_likelihood, neural, correlated, crosstalk, leakage, relay")),
    })
}
/// A T state in the Steane code, checked by a transversal product and kept only when every check passes.
fn cultivation(a: &J) -> R {
    let p = a.f_or("error", 0.002)?;
    let checks = a.u_max("checks", 2, 4)?;
    let shots = a.u_max("shots", 400, 20_000)?.max(1);
    if !(0.0..0.1).contains(&p) { return Err("'error' is between 0 and 0.1".into()); }
    let h: [[usize; 4]; 3] = [[0, 2, 4, 6], [1, 2, 5, 6], [3, 4, 5, 6]];
    // the state enters on qubit 2 and spreads along the logical X on 2, 4, 5; qubits 0, 1, 3 seed the X checks
    let mut enc = Circuit::new(8);
    enc.g("h", &[2]).g("tdg", &[2]).g("cx", &[2, 4]).g("cx", &[2, 5]).g("h", &[0]).g("h", &[1]).g("h", &[3]);
    for (s, r) in [(0, [2, 4, 6]), (1, [2, 5, 6]), (3, [4, 5, 6])] { for t in r { enc.g("cx", &[s, t]); } }
    let u = { let s = 0.5f64.sqrt(); Mat::new(2, 2, vec![ZERO, c(s, -s), c(s, s), ZERO]) };
    let mut check = Circuit::new(8);
    check.g("h", &[7]);
    for q in 0..7 { let mut g = Gate::new("unitary", &[7, q]); let mut m = Mat::id(4); for i in 0..2 { for j in 0..2 { m.set(1 | i << 1, 1 | j << 1, u.at(i, j)); } } g.matrix = Some(m.d); check.ops.push(g); }
    check.g("h", &[7]);
    let ideal = { let v = crate::sim::statevector(&enc)?; v[..128].to_vec() };
    let up = { let mut v = ideal.clone(); v.resize(256, ZERO); for g in &check.ops { crate::sim::apply_gate(&mut v, g)?; } crate::sim::prob_one(&v, 7) };
    // +1 eigenstate gives 0, the other gives 1; either way the ideal answer is fixed
    if up > 1e-9 && up < 1.0 - 1e-9 { return Err("the prepared state is not an eigenstate of the check".into()); }
    let want = u8::from(up > 0.5);
    let proj = |v: &mut Vec<C>, s: &[usize; 4], x: bool| -> f64 { let m: usize = s.iter().map(|q| 1 << q).sum(); let w: Vec<C> = (0..v.len()).map(|i| if x { (v[i] + v[i ^ m]).scale(0.5) } else if (i & m).count_ones() % 2 == 0 { v[i] } else { ZERO }).collect(); let n = w.iter().map(|z| z.norm2()).sum::<f64>(); *v = w; n };
    let run = |fault: Option<(usize, usize)>, noise: f64, k: usize, rng: &mut Rng| -> R<Option<f64>> {
        let mut v = crate::sim::zero_state(8)?; let mut at = 0;
        let mut all: Vec<&Gate> = enc.ops.iter().collect(); for _ in 0..k { all.extend(check.ops.iter()); }
        let (le, lc) = (enc.ops.len(), check.ops.len());
        for (i, g) in all.iter().enumerate() {
            crate::sim::apply_gate(&mut v, g)?;
            for q in &g.qubits { let e = match fault { Some((w, e)) => if at == w { e } else { 0 }, None => if rng.chance(noise) { 1 + rng.below(3) } else { 0 } }; if e > 0 { crate::sim::apply_gate(&mut v, &Gate::new(["id", "x", "y", "z"][e], &[*q]))?; } at += 1; }
            if i >= le && (i - le + 1) % lc == 0 { let pr = crate::sim::prob_one(&v, 7); let good = if want == 1 { pr } else { 1.0 - pr }; if rng.f64() >= good { return Ok(None); } crate::sim::project(&mut v, 7, want); if want == 1 { crate::sim::apply_gate(&mut v, &Gate::new("x", &[7]))?; } }
        }
        let mut n = v.iter().map(|z| z.norm2()).sum::<f64>();
        for s in &h { for x in [true, false] { let m = proj(&mut v, s, x); if rng.f64() * n >= m { return Ok(None); } n = m; } }
        Ok(Some(1.0 - (0..128).fold(ZERO, |a, i| a + ideal[i].conj() * v[i]).norm2() / n))
    };
    let places = |k: usize| enc.ops.iter().chain((0..k).flat_map(|_| check.ops.iter())).map(|g| g.qubits.len()).sum::<usize>();
    let mut rows = vec![];
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    for k in [0, checks] {
        let mut bad = 0.0; let w = places(k);
        for i in 0..w { for e in 1..4 { let mut r = Rng::new(3); let mut s = 0.0; for _ in 0..4 { if let Some(x) = run(Some((i, e)), 0.0, k, &mut r)? { s += x; } } bad += s / 4.0; } }
        let (mut kept, mut err) = (0, 0.0);
        for _ in 0..shots { if let Some(x) = run(None, p, k, &mut rng)? { kept += 1; err += x; } }
        rows.push(obj! {"checks" => k, "fault_places" => w, "undetected_wrong_single_faults" => bad, "leading_error" => bad * p / 3.0, "kept" => kept as f64 / shots as f64, "kept_interval95" => wilson(kept, shots).to_vec(), "output_error" => if kept > 0 { Some(err / kept as f64) } else { None }, "output_error_interval95" => wilson(err.round() as usize, kept.max(1)).to_vec()});
        if checks == 0 { break; }
    }
    Ok(obj! {"state" => "T† |+⟩ in the Steane code", "ideal_check_value" => usize::from(want), "rows" => J::Arr(rows), "shots" => shots, "error" => p, "note" => "one check qubit is used without a flag, so some faults on it still pass; the growth and escape stages of full cultivation are not included"})
}

// ── Pauli-based compilation, placement and estimates ────────────────────────
fn rotation(p: P, neg: bool, angle: f64, n: usize) -> R<Mat> { let h = crate::sim::h_matrix(&[crate::sim::Pauli::parse(&p.word(n), if neg { -1.0 } else { 1.0 }, n)?], n); Ok(Mat::id(1 << n).scale(c(angle.cos(), 0.0)).add(&h.scale(c(0.0, -angle.sin())))) }
/// Move every Clifford gate to the end: what is left are π/8 rotations and Pauli measurements.
fn pauli_compile(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    if q.n > 100 { return Err("up to 100 qubits".into()); }
    // images of X and Z of each qubit under the inverse of the Clifford part seen so far
    let mut img: Vec<(P, bool, P, bool)> = (0..q.n).map(|i| (P::x(&[i]), false, P::z(&[i]), false)).collect();
    let mul = |a: (P, bool), b: (P, bool)| -> (P, bool) { let mut r = Row { p: b.0, r: u8::from(b.1), s: BTreeSet::new() }; row_mul(&mut r, &Row { p: a.0, r: u8::from(a.1), s: BTreeSet::new() }); (r.p, r.r == 1) };
    let mut rot: Vec<(P, bool)> = vec![];
    let mut meas: Vec<(P, bool)> = vec![];
    for g in &q.ops {
        if g.name == "barrier" { continue; }
        if g.cond.is_some() { return Err("classically controlled gates are not covered".into()); }
        let i = g.qubits[0];
        if g.name == "measure" { meas.push((img[i].2, img[i].3)); continue; }
        if !meas.is_empty() { return Err("gates after a measurement are not covered".into()); }
        if g.name == "t" || g.name == "tdg" { rot.push((img[i].2, img[i].3 ^ (g.name == "tdg"))); continue; }
        // new image of X_i is C†·(U†X_iU)·C, so update with the inverse gate's action written in old images
        let inv = match g.name.as_str() { "s" => "sdg", "sdg" => "s", o => o };
        let old = img.clone();
        for w in &g.qubits { for z in [false, true] { let mut p = if z { P::z(&[*w]) } else { P::x(&[*w]) }; let mut neg = if g.name == "sx" { let mut f = false; for h in ["h", "sdg", "h"] { f ^= p.gate(h, &[*w])?; } f } else { p.gate(inv, &g.qubits)? }; let mut acc: Option<(P, bool)> = None; for t in 0..q.n { let (x, z) = (p.x >> t & 1 == 1, p.z >> t & 1 == 1); let f = match (x, z) { (true, true) => { // Y = iXZ keeps its own sign rule
                        let (a, b) = ((old[t].0, old[t].1), (old[t].2, old[t].3)); let (r, s) = y_of(a, b); Some((r, s)) } (true, _) => Some((old[t].0, old[t].1)), (_, true) => Some((old[t].2, old[t].3)), _ => None }; if let Some(f) = f { acc = Some(match acc { None => f, Some(a) => mul(a, f) }); } } let (r, s) = acc.ok_or("a Pauli vanished")?; neg ^= s; if z { img[*w].2 = r; img[*w].3 = neg; } else { img[*w].0 = r; img[*w].1 = neg; } } }
    }
    // commuting neighbours share a layer
    let mut layers: Vec<Vec<usize>> = vec![];
    for (i, r) in rot.iter().enumerate() { let mut k = layers.len(); while k > 0 && layers[k - 1].iter().all(|j| !rot[*j].0.anti(r.0)) { k -= 1; } if k == layers.len() { layers.push(vec![]); } layers[k].push(i); }
    // equal axes inside one layer add up
    let mut left: Vec<(P, i32)> = vec![];
    for l in &layers { let mut m: BTreeMap<P, i32> = BTreeMap::new(); for i in l { *m.entry(rot[*i].0).or_insert(0) += if rot[*i].1 { -1 } else { 1 }; } left.extend(m.into_iter().filter(|x| x.1.rem_euclid(8) != 0)); }
    let check = if q.n <= 6 { let mut u = Mat::id(1 << q.n); for (p, neg) in &rot { u = rotation(*p, *neg, PI / 8.0, q.n)?.mul(&u); } let mut cl = Circuit::new(q.n); cl.ops = q.ops.iter().filter(|g| g.is_unitary() && g.name != "t" && g.name != "tdg").cloned().collect(); let want = crate::compile::unitary(&Circuit { ncl: 0, ops: q.ops.iter().filter(|g| g.is_unitary()).cloned().collect(), ..q.clone() })?; Some(crate::compile::phase_diff(&crate::compile::unitary(&cl)?.mul(&u), &want).1) } else { None };
    if check.is_some_and(|e| e > 1e-8) { return Err("the rotations do not reproduce the circuit".into()); }
    let show = |x: &(P, bool)| format!("{}{}", if x.1 { "-" } else { "+" }, x.0.word(q.n));
    let d = a.u_max("distance", 11, 51)? as f64;
    Ok(obj! {"rotations_pi_8" => rot.iter().map(show).collect::<Vec<_>>(), "measurements" => meas.iter().map(show).collect::<Vec<_>>(), "layers" => layers.iter().map(|l| J::from(l.clone())).collect::<Vec<_>>(), "t_count" => rot.len(), "t_count_after_merging" => left.iter().filter(|x| x.1.rem_euclid(2) == 1).count(), "layer_count" => layers.len(), "operator_error" => check, "checked" => check.is_some(), "cycles" => obj! {"one_rotation_at_a_time" => rot.len() as f64 * d, "layer_by_layer" => layers.len() as f64 * d}, "model" => "each π/8 rotation is one joint Pauli measurement with a magic state and takes d code cycles; layers need enough routing space and states"})
}
fn y_of(a: (P, bool), b: (P, bool)) -> (P, bool) { // i·A·B for anticommuting A and B is again a signed Pauli
    let (x1, z1, x2, z2) = (a.0.x, a.0.z, b.0.x, b.0.z); let up = (x1 & z1 & z2 & !x2) | (x1 & !z1 & z2 & x2) | (!x1 & z1 & x2 & !z2); let dn = (x1 & z1 & x2 & !z2) | (x1 & !z1 & z2 & !x2) | (!x1 & z1 & x2 & z2); let k = (i64::from(up.count_ones()) - i64::from(dn.count_ones()) + 1).rem_euclid(4); (a.0.times(b.0), a.1 ^ b.1 ^ (k == 2)) }
/// Put logical qubits on tiles with routing lanes so that joint measurements are short and can run together.
fn logical_placement(a: &J) -> R {
    let q = crate::ops_sim::circuit_of(a)?;
    let n = q.n;
    if n > 40 { return Err("up to 40 logical qubits".into()); }
    let side = (n as f64).sqrt().ceil() as usize;
    let w = 2 * side + 1;
    let tile = |s: usize| (2 * (s / side) + 1, 2 * (s % side) + 1);
    let jobs: Vec<(usize, usize)> = q.ops.iter().filter(|g| g.qubits.len() == 2 && g.is_unitary()).map(|g| (g.qubits[0], g.qubits[1])).collect();
    // each round runs joint measurements along lanes that do not cross
    let time = |place: &[usize]| -> (usize, usize) { let mut ready = vec![0usize; n]; let mut lanes: Vec<BTreeSet<(usize, usize)>> = vec![]; let mut total = 0; for (x, y) in &jobs { let (s, t) = (tile(place[*x]), tile(place[*y])); let mut k = ready[*x].max(ready[*y]); loop { if lanes.len() <= k { lanes.push(BTreeSet::new()); } let mut prev: HashMap<(usize, usize), (usize, usize)> = HashMap::from([(s, s)]); let mut f = VecDeque::from([s]); while let Some(c0) = f.pop_front() { if c0 == t { break; } for (dx, dy) in [(0i32, 1i32), (1, 0), (0, -1), (-1, 0)] { let (i, j) = (c0.0 as i32 + dx, c0.1 as i32 + dy); if i < 0 || j < 0 || i >= w as i32 || j >= w as i32 { continue; } let v = (i as usize, j as usize); let lane = v.0 % 2 == 0 || v.1 % 2 == 0; if (lane && !lanes[k].contains(&v) || v == t) && !prev.contains_key(&v) { prev.insert(v, c0); f.push_back(v); } } } if prev.contains_key(&t) { let mut c0 = prev[&t]; while c0 != s { lanes[k].insert(c0); total += 1; c0 = prev[&c0]; } ready[*x] = k + 1; ready[*y] = k + 1; break; } k += 1; } } (lanes.len(), total) };
    let plain: Vec<usize> = (0..n).collect();
    let base = time(&plain);
    let mut rng = Rng::new(a.u_max("seed", 1, 1 << 30)? as u64);
    let mut best = (base, plain.clone());
    let mut cur = best.clone();
    for i in 0..a.u_max("steps", 400, 5000)? { let mut slots: Vec<usize> = (0..side * side).collect(); slots.retain(|s| !cur.1.contains(s)); let mut p = cur.1.clone(); let x = rng.below(n); if !slots.is_empty() && rng.chance(0.3) { p[x] = slots[rng.below(slots.len())]; } else { let y = rng.below(n); p.swap(x, y); } let t = time(&p); if t <= cur.0 || rng.chance(0.05 * (1.0 - i as f64 / 5000.0)) { cur = (t, p); if cur.0 < best.0 { best = cur.clone(); } } }
    let d = a.u_max("distance", 11, 51)?;
    Ok(obj! {"logical_qubits" => n, "joint_measurements" => jobs.len(), "grid" => vec![w, w], "placement" => best.1.clone(), "rounds" => vec![base.0, best.0 .0], "lane_tiles_used" => vec![base.1, best.0 .1], "code_cycles" => vec![base.0 * d, best.0 .0 * d], "physical_qubits" => w * w * 2 * d * d, "order" => "first value: qubits in reading order; second: after the search", "rule" => "lanes used in the same round never overlap, checked for every round"})
}
/// Physical cost from logical counts, for any architecture description.
fn ft_estimate(a: &J) -> R {
    let counts = a.get("logical_counts").cloned().unwrap_or(J::Null);
    let (lq, t, depth, from) = if a.has("circuit") || a.has("qasm") { let q = if a.has("qasm") { crate::interop::parse_qasm(a.s("qasm")?, &HashMap::new())?.circuit } else { crate::ops_sim::circuit_of(a)? }; let low = crate::compile::translate(&q, "u")?; let mut t = q.ops.iter().filter(|g| g.name == "t" || g.name == "tdg").count() + 7 * q.ops.iter().filter(|g| g.name == "ccx" || g.name == "ccz").count(); let rot = q.ops.iter().filter(|g| ["rx", "ry", "rz", "p", "u", "cp", "crz", "rzz", "rxx", "ryy"].contains(&g.name.as_str())).count(); let per = (3.0 * (rot.max(1) as f64 / a.f_or("error_budget", 0.01)?).log2()).ceil() as usize; t += rot * per; (q.n as f64, t as f64, low.depth() as f64, if a.has("qasm") { "OpenQASM" } else { "circuit" }) } else { (counts.f("qubits")?, counts.f("t")? + 7.0 * counts.f_or("toffoli", 0.0)?, counts.f_or("depth", 1.0)?, "counts") };
    let arch = a.get("architecture").cloned().unwrap_or(J::Obj(vec![]));
    let run = |over: Option<(&str, f64)>| -> R<(usize, f64, f64, usize, f64)> {
        let g = |k: &str, d: f64| -> R<f64> { let v = arch.f_or(k, d)?; Ok(match over { Some((o, f)) if o == k => v * f, _ => v }) };
        let (p, th, pre) = (g("physical_error", 1e-3)?, g("threshold", 0.01)?, g("prefactor", 0.1)?);
        let budget = a.f_or("error_budget", 0.01)?;
        let (cyc, per_d2, route) = (g("cycle_ns", 1000.0)?, g("qubits_per_tile_over_d2", 2.0)?, g("routing_factor", 1.5)?);
        let (fac, fq, fc) = (g("factories", 4.0)?, g("factory_tiles", 11.0)?, g("factory_cycles_over_d", 11.0)?);
        if !(p > 0.0 && p < th && th < 1.0 && budget > 0.0 && budget < 1.0 && lq >= 1.0 && t >= 0.0 && depth >= 0.0 && cyc > 0.0 && per_d2 > 0.0 && route >= 1.0 && fac >= 1.0 && fc > 0.0 && fq > 0.0 && pre > 0.0) { return Err("the physical error must lie below the threshold and every other value must be positive".into()); }
        let mut levels = 0; let mut e = p; while t * e > budget / 2.0 && levels < 4 { e = 35.0 * e.powi(3); levels += 1; }
        if t * e > budget / 2.0 { return Err("distillation does not reach the error budget".into()); }
        let tiles = (lq * route).ceil() + if t > 0.0 { fac * fq * levels.max(1) as f64 } else { 0.0 };
        let mut d = 3; while d < 200 { let steps = depth.max(t * fc / fac).max(1.0); if tiles * steps * pre * (p / th).powf((d as f64 + 1.0) / 2.0) <= budget / 2.0 { return Ok((d, tiles * per_d2 * (d * d) as f64, steps * d as f64 * cyc * 1e-9, levels, tiles)); } d += 2; }
        Err("no distance below 200 meets the budget".into())
    };
    let r = run(None)?;
    let mut sens = vec![];
    for (k, f) in [("physical_error", 0.5), ("physical_error", 2.0), ("threshold", 0.7), ("prefactor", 3.0), ("cycle_ns", 2.0), ("factories", 2.0), ("routing_factor", 1.5)] { sens.push(match run(Some((k, f))) { Ok(x) => obj! {"change" => format!("{k} × {f}"), "distance" => x.0, "physical_qubits" => x.1, "seconds" => x.2}, Err(e) => obj! {"change" => format!("{k} × {f}"), "not_possible" => e} }); }
    Ok(obj! {"input" => from, "logical_counts" => obj! {"qubits" => lq, "t" => t, "depth" => depth}, "distance" => r.0, "physical_qubits" => r.1, "seconds" => r.2, "distillation_levels" => r.3, "tiles" => r.4, "sensitivity" => J::Arr(sens), "formulas" => obj! {"logical_error" => "prefactor·(p/threshold)^((d+1)/2) per tile and step", "distillation" => "35·p³ per level", "time" => "steps · d · cycle"}, "status" => "planning estimate from the stated formulas, not a hardware guarantee"})
}

pub const OPS: &[Op] = &[
    Op { name: "code_protocol", group: "Error correction", summary: "Repeated checks, gauge fixing, growing patches and the honeycomb code, with logical error intervals", run: code_protocol, ids: "V2-118 AR-087 AR-092 AR-093 AR-094 AR-099", partial: "", example: r#"{"protocol":"surface","distance":3,"rounds":2,"shots":100}"# },
    Op { name: "detector_model", group: "Error correction", summary: "Detector error models from circuits: build, exchange, search, sample 64 runs at a time, convert and decode", run: detector_model, ids: "CG-027 CG-028 CG-030 CG-031 CMP-099", partial: "", example: r#"{"code":"repetition","distance":3,"rounds":2,"noise":0.01}"# },
    Op { name: "lattice_surgery", group: "Error correction", summary: "Joint logical XX and ZZ measurement and a CNOT by merging surface-code patches", run: lattice_surgery, ids: "AR-098 AR-127 V2-120", partial: "", example: r#"{"operation":"xx","rounds":2,"shots":50}"# },
    Op { name: "bosonic_code", group: "Error correction", summary: "Binomial, cat and grid codes under photon loss, with cutoff check", run: bosonic_code, ids: "AR-095 AR-096 AR-097", partial: "", example: r#"{"code":"binomial","loss":0.02,"shots":1000}"# },
    Op { name: "decoder_study", group: "Error correction", summary: "Tensor-network, neural, joint, crosstalk-aware, leakage-aware and relay decoders on equal syndromes", run: decoder_study, ids: "AR-109 AR-110 AR-111 AR-114 AR-117", partial: "", example: r#"{"study":"maximum_likelihood","shots":100}"# },
    Op { name: "cultivation", group: "Error correction", summary: "Checked T state in the Steane code with every single fault counted", run: cultivation, ids: "AR-103", partial: "", example: r#"{"shots":20,"checks":1}"# },
    Op { name: "pauli_compile", group: "Error correction", summary: "Clifford+T circuits as Pauli rotations and measurements, checked against the operator", run: pauli_compile, ids: "AR-128", partial: "", example: r#"{"circuit":{"qubits":2,"clbits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"tdg","qubits":[1]},{"gate":"measure","qubits":[1],"clbits":[0]}]}}"# },
    Op { name: "logical_placement", group: "Error correction", summary: "Place logical qubits on tiles so that joint measurements run together", run: logical_placement, ids: "AR-123", partial: "", example: r#"{"steps":50,"circuit":{"qubits":4,"ops":[{"gate":"cx","qubits":[0,3]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[0,3]}]}}"# },
    Op { name: "ft_estimate", group: "Error correction", summary: "Physical cost for custom architectures from counts, circuits or QASM, with sensitivities", run: ft_estimate, ids: "V2-123 ADD-016 ADD-017", partial: "GL-078", example: r#"{"logical_counts":{"qubits":100,"t":1000000,"depth":100000}}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn text(o: &str, a: &str) -> J { crate::call(o, &J::parse(a).unwrap()).unwrap_or_else(|e| panic!("{o} {a}: {e}")) }
    fn err(o: &str, a: &str) -> String { crate::call(o, &J::parse(a).unwrap()).err().unwrap_or_else(|| panic!("{o} accepted {a}")) }
    fn rate(r: &J) -> f64 { r.get("result").unwrap().f("logical_error").unwrap() }
    fn faults(r: &J) -> (f64, f64) { let s = r.get("single_faults").unwrap(); (s.f("undetected_logical").unwrap(), s.f("decoded_wrongly").unwrap()) }
    #[test]
    fn code_protocol__single_faults_and_distance() {
        for (k, d) in [("surface", 3), ("steane", 3), ("color", 3), ("bacon_shor", 3), ("gauge_fixing", 3), ("deformation", 3), ("shor", 3)] { let r = text("code_protocol", &format!(r#"{{"protocol":"{k}","distance":{d},"rounds":3,"shots":200}}"#)); assert!(r.f("mechanisms_without_noise").unwrap() == 0.0 && r.b_or("logical_operators_preserved", false), "{k}"); assert_eq!(faults(&r), (0.0, 0.0), "{k} {r}"); let l = r.get("result").unwrap(); let ci = l.floats("interval95").unwrap(); assert!(ci[0] <= rate(&r) && rate(&r) <= ci[1] && l.f("mean_latency_us").unwrap() > 0.0); }
        let go = |d: usize, p: f64| rate(&text("code_protocol", &format!(r#"{{"protocol":"surface","distance":{d},"rounds":3,"data_error":{p},"readout_error":{p},"shots":1500}}"#)));
        assert!(go(5, 0.01) < go(3, 0.01) && go(5, 0.12) > 0.2);
    }
    #[test]
    fn code_protocol__repeated_rounds_have_local_detectors() {
        // a data fault fires a check once, in the round where it appears; a readout fault fires it twice
        let s = schedule("surface", 3, 4).unwrap(); let (e, _) = experiment(&s, 0.01, 0.01, None).unwrap();
        let gaps: Vec<usize> = e.det.iter().filter(|d| d.1.len() == 2).map(|d| d.1[1] - d.1[0]).collect();
        assert!(gaps.len() >= 40 && gaps.iter().all(|g| *g == 8 || *g == 10), "{gaps:?}");
        for c in 0..2 { assert!(e.dem.part(c).graphlike()); }
        assert_eq!(e.dem.part(1).shortest().unwrap().len(), 3);
    }
    #[test]
    fn code_protocol__honeycomb_keeps_two_logical_qubits() {
        let r = text("code_protocol", r#"{"protocol":"honeycomb","distance":3,"rounds":3,"data_error":0.001,"readout_error":0.001,"shots":100}"#);
        assert!(r.f("logical_qubits_followed").unwrap() == 2.0 && r.b_or("logical_operators_preserved", false) && r.f("mechanisms_without_noise").unwrap() == 0.0 && r.f("detectors").unwrap() > 9.0, "{r}");
        assert_eq!(faults(&r).0, 0.0, "every single fault must fire a detector");
        assert!(err("code_protocol", r#"{"protocol":"honeycomb","distance":4}"#).contains("divisible by 3"));
    }
    #[test]
    fn detector_model__exchange_search_and_conversion() {
        for d in [3usize, 5] { let r = text("detector_model", &format!(r#"{{"action":"search","code":"repetition","distance":{d},"rounds":{d}}}"#)); assert_eq!(r.f("fewest_errors").unwrap(), d as f64); }
        let best = [false, true].map(|o| text("detector_model", &format!(r#"{{"action":"search","code":"surface","distance":3,"rounds":3,"other_gate_order":{o}}}"#)).f("fewest_errors").unwrap());
        assert!(best.contains(&3.0) && best.iter().all(|x| *x >= 2.0), "{best:?}");
        let b = ex("detector_model"); assert!(b.b_or("reread_identical", false) && b.b_or("graphlike", false));
        let model = "error(0.1) D0 L0\nrepeat 3 {\n  error(0.05) D0 D1 # link\n  shift_detectors 1\n}\nerror(0.1) D0 ^ D0 D0\ndetector D0\n";
        let m = Dem::parse(model).unwrap(); assert!(m.n == 4 && m.m.len() == 5 && m.m[3].d == [2, 3] && m.m[4].d == [3]);
        for bad in ["error(2) D0", "error(0.1) Q3", "repeat 2 {\nerror(0.1) D0", "}", "wobble D1"] { assert!(Dem::parse(bad).is_err(), "{bad}"); }
        // sampled records turned into detection events have the rates the model predicts
        let s = text("detector_model", r#"{"action":"sample","code":"surface","distance":3,"rounds":3,"noise":0.01,"shots":60000,"show":300}"#);
        assert!(s.f("largest_rate_difference").unwrap() < 0.008, "{}", s.f("largest_rate_difference").unwrap());
        let rec = s.arr("records").unwrap().to_vec();
        let v = crate::call("detector_model", &obj! {"action" => "convert", "code" => "surface", "distance" => 3usize, "rounds" => 3usize, "records" => J::Arr(rec.clone())}).unwrap();
        let mean = v.arr("events").unwrap().iter().map(|e| e.arr("detectors").unwrap().len()).sum::<usize>() as f64 / rec.len() as f64; let want: f64 = s.floats("detector_rates").unwrap().iter().sum(); assert!((mean - want).abs() < 0.4, "{mean} {want}");
        let quiet = text("detector_model", r#"{"action":"sample","code":"repetition","noise":0,"shots":200}"#); assert!(quiet.floats("detector_rates").unwrap().iter().all(|x| *x == 0.0));
        assert!(err("detector_model", r#"{"circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]}]}}"#).contains("not a Clifford"));
        let r = text("detector_model", r#"{"action":"decode","code":"repetition","distance":5,"rounds":3,"noise":0.01,"shots":2000}"#); assert!(r.f("logical_error").unwrap() < 0.02);
    }
    #[test]
    fn detector_model__bulk_samples_match_the_state_vector() {
        let mut q = Circuit::new(4); q.g("h", &[0]).g("cx", &[0, 1]).g("s", &[1]).g("h", &[1]).g("cx", &[1, 2]).g("sx", &[3]).g("cz", &[2, 3]).g("h", &[2]).g("y", &[0]); for i in 0..4 { q.measure(i, i); }
        let e = steps_of(&q, 0.0).unwrap(); let r = bulk(4, &e, 64_000, &mut Rng::new(3)).unwrap(); let mut c = [0usize; 16]; for s in 0..64_000 { c[(0..4).map(|m| ((r[m][s / 64] >> (s % 64) & 1) as usize) << m).sum::<usize>()] += 1; }
        let want = crate::passes::outcomes(&q).unwrap(); for i in 0..16 { assert!((c[i] as f64 / 64_000.0 - want.get(&(i as u64)).copied().unwrap_or(0.0)).abs() < 0.01, "{i}"); }
    }
    #[test]
    fn lattice_surgery__relations_and_faults() { for op in ["xx", "zz", "cnot"] { let r = text("lattice_surgery", &format!(r#"{{"operation":"{op}","shots":150,"data_error":0.001}}"#)); assert!(r.b_or("all_relations_hold", false) && r.arr("relations_verified").unwrap().len() == 4, "{op}"); assert_eq!(faults(&r), (0.0, 0.0), "{op} {r}"); assert!(rate(&r) < 0.1); } let one = text("lattice_surgery", r#"{"operation":"xx","rounds":1,"shots":50}"#); assert!(faults(&one).1 > 0.0, "a single round leaves the joint outcome unprotected against readout errors"); }
    #[test]
    fn bosonic_code__loss_is_corrected() {
        let b = ex("bosonic_code"); let o = b.get("one_photon_lost").unwrap(); assert!(o.f("overlap_with_code_space").unwrap() < 1e-12 && o.f("equal_loss_rate_of_both_words").unwrap() < 1e-12 && o.f("words_stay_orthogonal").unwrap() < 1e-12);
        let f = |k: &str, g: f64| text("bosonic_code", &format!(r#"{{"code":"{k}","loss":{g},"shots":2000}}"#)); let (a, c0) = (f("binomial", 0.01).f("infidelity").unwrap(), f("binomial", 0.02).f("infidelity").unwrap()); assert!((3.3..4.6).contains(&(c0 / a)), "second-order suppression: {}", c0 / a);
        for k in ["binomial", "cat", "gkp"] { let r = f(k, 0.02); assert!(r.b_or("helps_at_this_loss", false) && r.f("change_with_larger_cutoff").unwrap() < 0.01, "{k} {r}"); }
        let g = f("gkp", 0.02); let s = g.get("shift_errors").unwrap(); let ci = s.floats("interval95").unwrap(); assert!(ci[0] - 0.005 <= s.f("formula").unwrap() && s.f("formula").unwrap() <= ci[1] + 0.005);
    }
    #[test]
    fn decoder_study__exact_class_probabilities() {
        // compare the contraction with the plain sum over all check products
        let code = patch(3, 3, &|i, j| i * 3 + j); let xs: Vec<Vec<usize>> = code.iter().filter(|c| c.class() == 0).map(|c| (0..9).filter(|q| c.x >> q & 1 == 1).collect()).collect(); let l = [0, 3, 6]; let mut rng = Rng::new(1);
        for _ in 0..10 { let e: Vec<bool> = (0..9).map(|_| rng.chance(0.3)).collect(); let p: Vec<f64> = (0..9).map(|_| rng.range(0.02, 0.3)).collect(); let mut s = [0.0; 2]; for g in 0..1usize << xs.len() { for (k, s) in s.iter_mut().enumerate() { let mut f = e.clone(); if k == 1 { for q in l { f[q] ^= true; } } for (c, x) in xs.iter().enumerate() { if g >> c & 1 == 1 { for q in x { f[*q] ^= true; } } } *s += f.iter().zip(&p).map(|(b, p)| if *b { *p } else { 1.0 - p }).product::<f64>(); } } assert!((coset_ml(&xs, &l, &e, &p).unwrap().0 - s[1] / (s[0] + s[1])).abs() < 1e-12); }
    }
    #[test]
    fn decoder_study__better_information_helps() {
        let row = |r: &J, i: usize| r.arr("rows").unwrap()[i].f("logical_error").unwrap();
        let m = text("decoder_study", r#"{"study":"maximum_likelihood","distance":5,"error":0.1,"shots":1500}"#); assert!(row(&m, 2) <= row(&m, 0) + 0.004 && row(&m, 2) <= row(&m, 1) + 0.004, "{m}");
        let c = text("decoder_study", r#"{"study":"correlated","distance":5,"error":0.08,"shots":600}"#); assert!(row(&c, 1) < row(&c, 0), "{c}");
        let x = text("decoder_study", r#"{"study":"crosstalk","distance":5,"error":0.04,"shots":1500}"#); assert!(row(&x, 0) <= row(&x, 1), "{x}");
        let l = text("decoder_study", r#"{"study":"leakage","distance":5,"error":0.04,"leakage":0.1,"shots":2000}"#); assert!(row(&l, 0) < row(&l, 1), "{l}");
        let n = text("decoder_study", r#"{"study":"neural","distance":3,"error":0.1,"shots":4000}"#); assert!(row(&n, 2) <= row(&n, 1) + 0.01 && row(&n, 2) < 0.2, "{n}");
        let r = text("decoder_study", r#"{"study":"relay","error":0.08,"shots":60}"#); let k = r.get("converged_without_matrix_solve").unwrap(); assert!(k.f("relay").unwrap() >= k.f("one_run").unwrap(), "{r}");
    }
    #[test]
    fn cultivation__checks_remove_most_single_faults() { let r = text("cultivation", r#"{"checks":2,"shots":100,"error":0.005}"#); let x = r.arr("rows").unwrap(); let (a, b) = (x[0].f("undetected_wrong_single_faults").unwrap(), x[1].f("undetected_wrong_single_faults").unwrap()); assert!(a > 1.0 && b < a / 2.0, "{a} {b}"); assert!(x[1].f("kept").unwrap() < 1.0 && x[1].f("kept").unwrap() > 0.3); }
    #[test]
    fn pauli_compile__rotations_reproduce_the_circuit() {
        let mut rng = Rng::new(5);
        for n in [1usize, 2, 3, 4] { for _ in 0..12 { let mut q = Circuit::new(n); for _ in 0..25 { let g = ["h", "s", "sdg", "t", "tdg", "cx", "cz", "x", "y", "z", "sx", "swap"][rng.below(12)]; let a = rng.below(n); if ["cx", "cz", "swap"].contains(&g) { if n > 1 { q.g(g, &[a, (a + 1 + rng.below(n - 1)) % n]); } } else { q.g(g, &[a]); } } let r = crate::call("pauli_compile", &obj! {"circuit" => q.to_json()}).unwrap(); assert!(r.f("operator_error").unwrap() < 1e-9 && r.f("t_count_after_merging").unwrap() <= r.f("t_count").unwrap() && r.f("layer_count").unwrap() <= r.f("t_count").unwrap()); } }
        // measured products give the same probabilities
        let mut q = Circuit::new(3); q.ncl = 1; q.g("h", &[0]).g("t", &[0]).g("h", &[0]).g("cx", &[0, 1]).g("s", &[1]).g("h", &[1]).g("t", &[1]).g("h", &[1]); let v = crate::sim::statevector(&q).unwrap(); let p1 = crate::sim::prob_one(&v, 1); q.measure(1, 0); let r = crate::call("pauli_compile", &obj! {"circuit" => q.to_json()}).unwrap(); let mut u = Mat::id(8); for w in r.arr("rotations_pi_8").unwrap() { let w = w.as_str().unwrap(); u = rotation(P::parse(&w[1..]).unwrap(), w.starts_with('-'), PI / 8.0, 3).unwrap().mul(&u); } let mut z = vec![ZERO; 8]; z[0] = ONE; let z = u.apply(&z); let m = r.arr("measurements").unwrap()[0].as_str().unwrap().to_string(); let e = crate::sim::Pauli::parse(&m[1..], if m.starts_with('-') { -1.0 } else { 1.0 }, 3).unwrap().expect(&z); assert!(((1.0 - e) / 2.0 - p1).abs() < 1e-10);
    }
    #[test]
    fn logical_placement__fewer_rounds_without_crossing() { let mut q = Circuit::new(16); for r in 0..3 { for i in 0..8 { q.g("cx", &[i, 15 - i]); } let _ = r; } let r = crate::call("logical_placement", &obj! {"circuit" => q.to_json()}).unwrap(); let t = r.uints("rounds").unwrap(); assert!(t[1] < t[0] && t[1] >= 3, "{t:?}"); let mut p = r.uints("placement").unwrap(); p.sort_unstable(); p.dedup(); assert_eq!(p.len(), 16); }
    #[test]
    fn ft_estimate__hand_checked_and_sensitive() {
        // 10 tiles, 100 steps, budget 0.01: 1000·0.1·0.1^((d+1)/2) ≤ 0.005 first holds at d = 9
        let r = text("ft_estimate", r#"{"logical_counts":{"qubits":10,"t":0,"depth":100},"architecture":{"routing_factor":1}}"#);
        assert!(r.f("distance").unwrap() == 9.0 && r.f("physical_qubits").unwrap() == 10.0 * 2.0 * 81.0 && (r.f("seconds").unwrap() - 100.0 * 9.0 * 1e-6).abs() < 1e-12);
        let c = "\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"t\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]"; let a = text("ft_estimate", &format!("{{\"circuit\":{{{c}}}}}")); let b = text("ft_estimate", r#"{"qasm":"OPENQASM 2.0; include \"qelib1.inc\"; qreg q[2]; h q[0]; t q[0]; cx q[0],q[1];"}"#); let d = text("ft_estimate", r#"{"logical_counts":{"qubits":2,"t":1,"depth":3}}"#);
        for k in ["distance", "physical_qubits", "seconds"] { assert_eq!(a.f(k).unwrap(), b.f(k).unwrap()); assert_eq!(a.f(k).unwrap(), d.f(k).unwrap()); }
        let e = ex("ft_estimate"); let s = e.arr("sensitivity").unwrap(); assert!(s[0].f("physical_qubits").unwrap() < e.f("physical_qubits").unwrap() && s[1].f("physical_qubits").unwrap() > e.f("physical_qubits").unwrap() && (s[4].f("seconds").unwrap() / e.f("seconds").unwrap() - 2.0).abs() < 1e-9);
        assert!(err("ft_estimate", r#"{"logical_counts":{"qubits":2,"t":1},"architecture":{"physical_error":0.02}}"#).contains("below the threshold"));
    }
}
