//! Small-molecule electronic structure from first principles: Gaussian integrals, Hartree–Fock with
//! analytic gradients, full configuration interaction as the classical reference, qubit mappings,
//! tapering, and variational methods. Minimal bases and a few atoms only: a teaching scale.
use crate::json::{J, R};
use crate::num::{c, eigh, Mat, Rng, C, ZERO};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;

const BOHR: f64 = 0.529_177_210_903;
const DEBYE: f64 = 2.541_746_473;
const ELEMENTS: [&str; 10] = ["X", "H", "He", "Li", "Be", "B", "C", "N", "O", "F"];
const S1: [f64; 3] = [0.154_328_97, 0.535_328_14, 0.444_634_54];
const S2: [f64; 3] = [-0.099_967_23, 0.399_512_83, 0.700_115_47];
const P2: [f64; 3] = [0.155_916_27, 0.607_683_72, 0.391_957_39];
/// STO-3G exponents: 1s shell, then the shared 2s/2p shell.
const STO: [([f64; 3], [f64; 3]); 9] = [([3.425_250_91, 0.623_913_73, 0.168_855_4], [0.0; 3]), ([6.362_421_39, 1.158_923, 0.313_649_79], [0.0; 3]), ([16.119_575, 2.936_200_7, 0.794_650_5], [0.636_289_7, 0.147_860_1, 0.048_088_7]), ([30.167_871, 5.495_115_3, 1.487_192_7], [1.314_833_1, 0.305_538_9, 0.099_370_7]), ([48.791_113, 8.887_362_2, 2.405_267], [2.236_956_1, 0.519_820_5, 0.169_061_8]), ([71.616_837, 13.045_096, 3.530_512_2], [2.941_249_4, 0.683_483_1, 0.222_289_9]), ([99.106_169, 18.052_312, 4.885_660_2], [3.780_455_9, 0.878_496_6, 0.285_714_4]), ([130.709_32, 23.808_861, 6.443_608_3], [5.033_151_3, 1.169_596_1, 0.380_389]), ([166.679_13, 30.360_812, 8.216_820_7], [6.464_803_2, 1.502_281_2, 0.488_588_5])];

type L3 = [i32; 3];
/// Contracted function: (coefficient including norms, exponent, powers).
#[derive(Clone, Debug)]
pub struct Bf { at: [f64; 3], atom: usize, p: Vec<(f64, f64, L3)> }
#[derive(Clone, Debug)]
pub struct Mol { pub z: Vec<usize>, pub xyz: Vec<[f64; 3]>, pub charge: i64, basis: String, scale: f64 }

fn dfact(n: i32) -> f64 { let mut r = 1.0; let mut k = n; while k > 1 { r *= f64::from(k); k -= 2; } r }
fn prim_norm(a: f64, l: L3) -> f64 { (2.0 * a / PI).powf(0.75) * (4.0 * a).powf(f64::from(l[0] + l[1] + l[2]) / 2.0) / (dfact(2 * l[0] - 1) * dfact(2 * l[1] - 1) * dfact(2 * l[2] - 1)).sqrt() }
fn boys(n: i32, x: f64) -> f64 {
    if x > 32.0 { return dfact(2 * n - 1) / 2f64.powi(n + 1) * (PI / x.powi(2 * n + 1)).sqrt(); }
    let (mut t, mut s) = (1.0 / f64::from(2 * n + 1), 0.0);
    for k in 0..400 { s += t; t *= 2.0 * x / f64::from(2 * n + 2 * k + 3); if t < s * 1e-17 { break; } }
    s * (-x).exp()
}
/// Hermite expansion coefficients of a product of two one-dimensional Gaussians.
fn herm(i: i32, j: i32, t: i32, q: f64, a: f64, b: f64) -> f64 {
    let p = a + b;
    if i < 0 || j < 0 || t < 0 || t > i + j { 0.0 }
    else if i == 0 && j == 0 { (-a * b / p * q * q).exp() }
    else if j == 0 { herm(i - 1, j, t - 1, q, a, b) / (2.0 * p) - b * q / p * herm(i - 1, j, t, q, a, b) + f64::from(t + 1) * herm(i - 1, j, t + 1, q, a, b) }
    else { herm(i, j - 1, t - 1, q, a, b) / (2.0 * p) + a * q / p * herm(i, j - 1, t, q, a, b) + f64::from(t + 1) * herm(i, j - 1, t + 1, q, a, b) }
}
fn coulomb(t: i32, u: i32, v: i32, n: i32, p: f64, r: &[f64; 3], f: &[f64]) -> f64 {
    if t < 0 || u < 0 || v < 0 { return 0.0; }
    if t + u + v == 0 { return (-2.0 * p).powi(n) * f[n as usize]; }
    if t > 0 { f64::from(t - 1) * coulomb(t - 2, u, v, n + 1, p, r, f) + r[0] * coulomb(t - 1, u, v, n + 1, p, r, f) }
    else if u > 0 { f64::from(u - 1) * coulomb(t, u - 2, v, n + 1, p, r, f) + r[1] * coulomb(t, u - 1, v, n + 1, p, r, f) }
    else { f64::from(v - 1) * coulomb(t, u, v - 2, n + 1, p, r, f) + r[2] * coulomb(t, u, v - 1, n + 1, p, r, f) }
}
fn overlap1(a: f64, la: L3, ra: &[f64; 3], b: f64, lb: L3, rb: &[f64; 3]) -> f64 { (0..3).map(|k| herm(la[k], lb[k], 0, ra[k] - rb[k], a, b)).product::<f64>() * (PI / (a + b)).powf(1.5) }
fn bump(mut l: L3, k: usize, d: i32) -> L3 { l[k] += d; l }
fn kinetic1(a: f64, la: L3, ra: &[f64; 3], b: f64, lb: L3, rb: &[f64; 3]) -> f64 {
    let s = |l: L3| if l.iter().any(|x| *x < 0) { 0.0 } else { overlap1(a, la, ra, b, l, rb) };
    b * f64::from(2 * (lb[0] + lb[1] + lb[2]) + 3) * s(lb) - 2.0 * b * b * (0..3).map(|k| s(bump(lb, k, 2))).sum::<f64>() - 0.5 * (0..3).map(|k| f64::from(lb[k] * (lb[k] - 1)) * s(bump(lb, k, -2))).sum::<f64>()
}
fn nuclear1(a: f64, la: L3, ra: &[f64; 3], b: f64, lb: L3, rb: &[f64; 3], cc: &[f64; 3]) -> f64 {
    let p = a + b;
    let r = [0, 1, 2].map(|k| (a * ra[k] + b * rb[k]) / p - cc[k]);
    let top = (0..3).map(|k| la[k] + lb[k]).sum::<i32>();
    let x = p * r.iter().map(|x| x * x).sum::<f64>();
    let f: Vec<f64> = (0..=top).map(|n| boys(n, x)).collect();
    let e: Vec<Vec<f64>> = (0..3).map(|k| (0..=la[k] + lb[k]).map(|t| herm(la[k], lb[k], t, ra[k] - rb[k], a, b)).collect()).collect();
    let mut s = 0.0;
    for t in 0..e[0].len() { for u in 0..e[1].len() { for v in 0..e[2].len() { let w = e[0][t] * e[1][u] * e[2][v]; if w != 0.0 { s += w * coulomb(t as i32, u as i32, v as i32, 0, p, &r, &f); } } } }
    2.0 * PI / p * s
}
fn pairwise(a: &Bf, b: &Bf, f: impl Fn(f64, L3, f64, L3) -> f64) -> f64 { a.p.iter().map(|x| b.p.iter().map(|y| x.0 * y.0 * f(x.1, x.2, y.1, y.2)).sum::<f64>()).sum() }
fn overlap(a: &Bf, b: &Bf) -> f64 { pairwise(a, b, |x, l, y, m| overlap1(x, l, &a.at, y, m, &b.at)) }
fn kinetic(a: &Bf, b: &Bf) -> f64 { pairwise(a, b, |x, l, y, m| kinetic1(x, l, &a.at, y, m, &b.at)) }
fn attraction(a: &Bf, b: &Bf, cc: &[f64; 3]) -> f64 { pairwise(a, b, |x, l, y, m| nuclear1(x, l, &a.at, y, m, &b.at, cc)) }
fn position(a: &Bf, b: &Bf, k: usize) -> f64 { pairwise(a, b, |x, l, y, m| overlap1(x, l, &a.at, y, bump(m, k, 1), &b.at) + b.at[k] * overlap1(x, l, &a.at, y, m, &b.at)) }
fn repulsion(f: [&Bf; 4]) -> f64 {
    let mut total = 0.0;
    let expand = |a: &Bf, b: &Bf| -> Vec<(f64, f64, [f64; 3], Vec<([i32; 3], f64)>)> { a.p.iter().flat_map(|x| b.p.iter().map(move |y| (x, y))).map(|(x, y)| { let p = x.1 + y.1; let mut e = vec![]; let g: Vec<Vec<f64>> = (0..3).map(|k| (0..=x.2[k] + y.2[k]).map(|t| herm(x.2[k], y.2[k], t, a.at[k] - b.at[k], x.1, y.1)).collect()).collect(); for t in 0..g[0].len() { for u in 0..g[1].len() { for v in 0..g[2].len() { let w = g[0][t] * g[1][u] * g[2][v]; if w.abs() > 1e-16 { e.push(([t as i32, u as i32, v as i32], w)); } } } } (x.0 * y.0, p, [0, 1, 2].map(|k| (x.1 * a.at[k] + y.1 * b.at[k]) / p), e) }).collect() };
    let (bra, ket) = (expand(f[0], f[1]), expand(f[2], f[3]));
    for (ca, p, rp, ea) in &bra {
        for (cb, q, rq, eb) in &ket {
            let al = p * q / (p + q);
            let r = [0, 1, 2].map(|k| rp[k] - rq[k]);
            let top = ea.iter().map(|x| x.0.iter().sum::<i32>()).max().unwrap_or(0) + eb.iter().map(|x| x.0.iter().sum::<i32>()).max().unwrap_or(0);
            let x = al * r.iter().map(|x| x * x).sum::<f64>();
            let fs: Vec<f64> = (0..=top).map(|n| boys(n, x)).collect();
            let mut s = 0.0;
            for (t, w) in ea { for (u, v) in eb { let sg = if (u[0] + u[1] + u[2]) % 2 == 0 { 1.0 } else { -1.0 }; s += w * v * sg * coulomb(t[0] + u[0], t[1] + u[1], t[2] + u[2], 0, al, &r, &fs); } }
            total += ca * cb * s * 2.0 * PI.powf(2.5) / (p * q * (p + q).sqrt());
        }
    }
    total
}
/// Derivative of a function with respect to its centre along one axis.
fn slope(b: &Bf, k: usize) -> Bf { let mut p = vec![]; for &(w, a, l) in &b.p { p.push((2.0 * a * w, a, bump(l, k, 1))); if l[k] > 0 { p.push((-f64::from(l[k]) * w, a, bump(l, k, -1))); } } Bf { at: b.at, atom: b.atom, p } }
/// Derivative with respect to a common factor multiplying every exponent, at factor one.
fn spread(b: &Bf) -> Bf { let mut p = vec![]; for &(w, a, l) in &b.p { let s = f64::from(l[0] + l[1] + l[2]); p.push((w * (2.0 * s + 3.0) / 4.0, a, l)); for k in 0..3 { p.push((-a * w, a, bump(l, k, 2))); } } Bf { at: b.at, atom: b.atom, p } }

impl Mol {
    pub fn from_json(a: &J) -> R<Mol> {
        let unit = match a.s_or("units", "angstrom") { "angstrom" => 1.0 / BOHR, "bohr" => 1.0, u => return Err(format!("unit '{u}' is unknown; use angstrom or bohr")) };
        let (mut z, mut xyz) = (vec![], vec![]);
        for t in a.arr("atoms")? {
            let v = t.as_arr().filter(|v| v.len() == 4).ok_or("an atom is [element, x, y, z]")?;
            let e = v[0].as_str().ok_or("the element is text")?;
            let k = ELEMENTS.iter().position(|x| *x == e).filter(|k| *k > 0).ok_or_else(|| format!("element '{e}' is not in the built-in bases (H to F)"))?;
            let mut r = [0.0; 3];
            for i in 0..3 { r[i] = v[i + 1].as_f64().filter(|x| x.abs() < 1e3).ok_or("coordinates are numbers")? * unit; }
            if xyz.iter().any(|o: &[f64; 3]| dist(o, &r) < 0.1) { return Err("two atoms are at the same place".into()); }
            z.push(k); xyz.push(r);
        }
        let basis = a.s_or("basis", "sto-3g").to_lowercase();
        if !matches!(basis.as_str(), "sto-3g" | "6-31g") { return Err("built-in bases are sto-3g (H to F) and 6-31g (hydrogen only)".into()); }
        if basis == "6-31g" && z.iter().any(|x| *x != 1) { return Err("the built-in 6-31g basis covers hydrogen only".into()); }
        let charge = a.f_or("charge", 0.0)? as i64;
        if z.is_empty() || z.len() > 8 { return Err("give 1 to 8 atoms".into()); }
        let m = Mol { z, xyz, charge, basis, scale: a.f_or("exponent_scale", 1.0)? };
        if !(0.2..=5.0).contains(&m.scale) { return Err("exponent_scale is 0.2 to 5".into()); }
        let e = m.electrons()?;
        let nb = m.functions().len();
        if nb > 10 { return Err(format!("{nb} basis functions exceed the limit of 10")); }
        if e > 2 * nb { return Err("more electrons than the basis can hold".into()); }
        Ok(m)
    }
    pub fn electrons(&self) -> R<usize> { let e = self.z.iter().sum::<usize>() as i64 - self.charge; if e < 1 { Err("the charge leaves no electrons".into()) } else { Ok(e as usize) } }
    pub fn functions(&self) -> Vec<Bf> {
        let mut v = vec![];
        for (n, (&z, r)) in self.z.iter().zip(&self.xyz).enumerate() {
            let mut add = |e: &[f64], w: &[f64], l: L3| { let mut b = Bf { at: *r, atom: n, p: e.iter().zip(w).map(|(e, w)| { let e = e * self.scale; (w * prim_norm(e, l), e, l) }).collect() }; let s = overlap(&b, &b).sqrt(); b.p.iter_mut().for_each(|x| x.0 /= s); v.push(b); };
            if self.basis == "6-31g" { add(&[18.731_137, 2.825_393_7, 0.640_121_7], &[0.033_494_6, 0.234_726_95, 0.813_757_33], [0; 3]); add(&[0.161_277_8], &[1.0], [0; 3]); continue; }
            let (e1, e2) = &STO[z - 1];
            add(e1, &S1, [0; 3]);
            if z > 2 { add(e2, &S2, [0; 3]); for k in 0..3 { add(e2, &P2, bump([0; 3], k, 1)); } }
        }
        v
    }
    pub fn nuclear(&self) -> f64 { let mut e = 0.0; for i in 0..self.z.len() { for j in 0..i { e += (self.z[i] * self.z[j]) as f64 / dist(&self.xyz[i], &self.xyz[j]); } } e }
}
fn dist(a: &[f64; 3], b: &[f64; 3]) -> f64 { (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f64>().sqrt() }
type G = Vec<f64>;
struct Ints { n: usize, s: G, h: G, eri: G, dip: [G; 3], enuc: f64 }
fn integrals(m: &Mol) -> Ints {
    let b = m.functions();
    let n = b.len();
    let two = |f: &dyn Fn(&Bf, &Bf) -> f64| -> G { let mut g = vec![0.0; n * n]; for i in 0..n { for j in 0..=i { let x = f(&b[i], &b[j]); g[i * n + j] = x; g[j * n + i] = x; } } g };
    let s = two(&overlap);
    let h = two(&|x, y| kinetic(x, y) - m.z.iter().zip(&m.xyz).map(|(z, r)| *z as f64 * attraction(x, y, r)).sum::<f64>());
    let mut eri = vec![0.0; n * n * n * n];
    for i in 0..n { for j in 0..=i { for k in 0..=i { for l in 0..=if k == i { j } else { k } { let x = repulsion([&b[i], &b[j], &b[k], &b[l]]); for (p, q, r, t) in [(i, j, k, l), (j, i, k, l), (i, j, l, k), (j, i, l, k), (k, l, i, j), (l, k, i, j), (k, l, j, i), (l, k, j, i)] { eri[((p * n + q) * n + r) * n + t] = x; } } } } }
    Ints { n, s, h, eri, dip: [0, 1, 2].map(|k| two(&|x, y| position(x, y, k))), enuc: m.nuclear() }
}
fn real(m: &G, n: usize) -> Mat { Mat::real(n, n, m) }
fn re(m: &Mat) -> G { m.d.iter().map(|x| x.re).collect() }
pub struct Scf { energy: f64, orb: G, eps: G, dens: G, converged: bool, steps: usize }
fn scf(t: &Ints, electrons: usize, limit: usize) -> Scf {
    let n = t.n;
    let x = crate::num::herm_fn(&real(&t.s, n), |v| c(1.0 / v.max(1e-12).sqrt(), 0.0));
    let occ = electrons / 2;
    let (mut d, mut e, mut orb, mut eps) = (vec![0.0; n * n], 0.0, vec![], vec![]);
    for it in 0..limit {
        let mut f = t.h.clone();
        for i in 0..n { for j in 0..n { for k in 0..n { for l in 0..n { f[i * n + j] += d[k * n + l] * (t.eri[((i * n + j) * n + k) * n + l] - 0.5 * t.eri[((i * n + k) * n + j) * n + l]); } } } }
        let new: f64 = 0.5 * (0..n * n).map(|k| d[k] * (t.h[k] + f[k])).sum::<f64>() + t.enuc;
        let (w, v) = eigh(&x.mul(&real(&f, n)).mul(&x));
        orb = re(&x.mul(&v)); eps = w;
        let mut nd = vec![0.0; n * n];
        for i in 0..n { for j in 0..n { nd[i * n + j] = 2.0 * (0..occ).map(|o| orb[i * n + o] * orb[j * n + o]).sum::<f64>(); } }
        let step: f64 = nd.iter().zip(&d).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
        let mixing = if it > 20 { 0.5 } else { 1.0 };
        d.iter_mut().zip(&nd).for_each(|(a, b)| *a += mixing * (b - *a));
        if it > 0 && step < 1e-10 && (new - e).abs() < 1e-12 { return Scf { energy: new, orb, eps, dens: nd, converged: true, steps: it + 1 }; }
        e = new;
    }
    Scf { energy: e, orb, eps, dens: d, converged: false, steps: limit }
}
/// dE/dx from integral derivatives; `f` gives the derivative of each basis function.
fn hf_slope(m: &Mol, s: &Scf, electrons: usize, f: &dyn Fn(&Bf) -> Option<Bf>, move_atom: Option<(usize, usize)>) -> f64 {
    let b = m.functions();
    let n = b.len();
    let db: Vec<Option<Bf>> = b.iter().map(f).collect();
    let occ = electrons / 2;
    let w = |i: usize, j: usize| 2.0 * (0..occ).map(|o| s.eps[o] * s.orb[i * n + o] * s.orb[j * n + o]).sum::<f64>();
    let mut g = 0.0;
    for i in 0..n { for j in 0..n {
        let p = s.dens[i * n + j];
        if let Some(d) = &db[i] { g += 2.0 * p * (kinetic(d, &b[j]) - m.z.iter().zip(&m.xyz).map(|(z, r)| *z as f64 * attraction(d, &b[j], r)).sum::<f64>()) - 2.0 * w(i, j) * overlap(d, &b[j]); }
        // moving a nucleus: translation of all three centres leaves the integral unchanged
        if let Some((a, k)) = move_atom { g += p * m.z[a] as f64 * (attraction(&slope(&b[i], k), &b[j], &m.xyz[a]) + attraction(&b[i], &slope(&b[j], k), &m.xyz[a])); }
        if let Some(d) = &db[i] { for k in 0..n { for l in 0..n { g += (p * s.dens[k * n + l] - 0.5 * s.dens[i * n + k] * s.dens[j * n + l]) * 2.0 * repulsion([d, &b[j], &b[k], &b[l]]); } } }
    } }
    if let Some((a, k)) = move_atom { for o in 0..m.z.len() { if o != a { g -= (m.z[a] * m.z[o]) as f64 * (m.xyz[a][k] - m.xyz[o][k]) / dist(&m.xyz[a], &m.xyz[o]).powi(3); } } }
    g
}

// ── determinants ────────────────────────────────────────────────────────────
/// Active-space Hamiltonian in molecular orbitals: spatial h, (pq|rs) and a constant.
#[derive(Clone)]
pub struct Active { pub n: usize, h: G, g: G, pub constant: f64, pub na: usize, pub nb: usize }
fn to_orbitals(t: &Ints, orb: &G, electrons: usize, spin: usize, frozen: usize, keep: usize) -> R<Active> {
    let (n, m) = (t.n, keep);
    if (electrons + spin) % 2 != 0 || spin > electrons { return Err("the spin does not fit the number of electrons".into()); }
    if 2 * frozen > electrons - spin || frozen + m > n || m == 0 { return Err("the active space does not fit the molecule".into()); }
    let tr = |x: &G| -> G { let mut o = vec![0.0; n * n]; for p in 0..n { for q in 0..n { o[p * n + q] = (0..n).map(|i| (0..n).map(|j| orb[i * n + p] * orb[j * n + q] * x[i * n + j]).sum::<f64>()).sum(); } } o };
    let h = tr(&t.h);
    let mut g = t.eri.clone();
    for _ in 0..4 { let mut o = vec![0.0; g.len()]; let r = n * n * n; for i in 0..n { for p in 0..n { let w = orb[i * n + p]; if w != 0.0 { for k in 0..r { o[k * n + p] += w * g[i * r + k]; } } } } g = o; }
    let e = |p: usize, q: usize, r: usize, s: usize| g[((p * n + q) * n + r) * n + s];
    let core: f64 = t.enuc + (0..frozen).map(|i| 2.0 * h[i * n + i] + (0..frozen).map(|j| 2.0 * e(i, i, j, j) - e(i, j, j, i)).sum::<f64>()).sum::<f64>();
    let f = |i: usize| i + frozen;
    let ha = (0..m * m).map(|k| { let (p, q) = (f(k / m), f(k % m)); h[p * n + q] + (0..frozen).map(|i| 2.0 * e(p, q, i, i) - e(p, i, i, q)).sum::<f64>() }).collect();
    let ga = (0..m * m * m * m).map(|k| e(f(k / (m * m * m)), f(k / (m * m) % m), f(k / m % m), f(k % m))).collect();
    let act = electrons - 2 * frozen;
    let (na, nb) = ((act + spin) / 2, (act - spin) / 2);
    if na > m { return Err("the active space cannot hold its electrons".into()); }
    Ok(Active { n: m, h: ha, g: ga, constant: core, na, nb })
}
fn annihilate(d: u32, p: usize) -> Option<(u32, f64)> { if d >> p & 1 == 0 { None } else { Some((d ^ 1 << p, if (d & ((1 << p) - 1)).count_ones() % 2 == 0 { 1.0 } else { -1.0 })) } }
fn create(d: u32, p: usize) -> Option<(u32, f64)> { if d >> p & 1 == 1 { None } else { Some((d | 1 << p, if (d & ((1 << p) - 1)).count_ones() % 2 == 0 { 1.0 } else { -1.0 })) } }
struct Space { dets: Vec<u32>, at: HashMap<u32, usize>, rows: Vec<Vec<(usize, f64)>> }
impl Active {
    /// All determinants with the given spin counts, and the Hamiltonian between them.
    fn space(&self) -> R<Space> {
        let n = self.n;
        let pick = |k: usize| (0..1u32 << n).filter(|x| x.count_ones() as usize == k).collect::<Vec<_>>();
        let (a, b) = (pick(self.na), pick(self.nb));
        if a.len() * b.len() > 1000 { return Err(format!("{} determinants exceed the limit of 1000; choose a smaller active space", a.len() * b.len())); }
        let dets: Vec<u32> = b.iter().flat_map(|y| a.iter().map(move |x| x | y << n)).collect();
        let at: HashMap<u32, usize> = dets.iter().enumerate().map(|(i, d)| (*d, i)).collect();
        let rows = dets.iter().map(|&d| {
            let mut m: BTreeMap<usize, f64> = BTreeMap::new();
            for s in 0..2 { for q in 0..n { if let Some((d1, s1)) = annihilate(d, q + s * n) {
                for p in 0..n { let w = self.h[p * n + q]; if w.abs() > 1e-14 { if let Some((d2, s2)) = create(d1, p + s * n) { *m.entry(at[&d2]).or_insert(0.0) += w * s1 * s2; } } }
                for s3 in 0..2 { for t in 0..n { if let Some((d2, x2)) = annihilate(d1, t + s3 * n) { for r in 0..n { if let Some((d3, x3)) = create(d2, r + s3 * n) { for p in 0..n { let w = self.g[((p * n + q) * n + r) * n + t]; if w.abs() > 1e-14 { if let Some((d4, x4)) = create(d3, p + s * n) { *m.entry(at[&d4]).or_insert(0.0) += 0.5 * w * s1 * x2 * x3 * x4; } } } } } } } }
            } } }
            m.into_iter().filter(|x| x.1.abs() > 1e-14).collect()
        }).collect();
        Ok(Space { dets, at, rows })
    }
}
impl Space {
    fn mul(&self, v: &[f64]) -> G { let mut o = vec![0.0; v.len()]; for (j, r) in self.rows.iter().enumerate() { for (i, w) in r { o[*i] += w * v[j]; } } o }
    fn energy(&self, v: &[f64]) -> f64 { dot(v, &self.mul(v)) }
    /// Lowest eigenpairs; dense when small, Lanczos with full reorthogonalisation otherwise.
    fn lowest(&self, k: usize) -> Vec<(f64, G)> { lowest(self.dets.len(), k, &|v| self.mul(v)) }
}
fn dot(a: &[f64], b: &[f64]) -> f64 { a.iter().zip(b).map(|(x, y)| x * y).sum() }
fn lowest(n: usize, k: usize, f: &dyn Fn(&[f64]) -> G) -> Vec<(f64, G)> {
    if n <= 80 { let mut m = Mat::zeros(n, n); for j in 0..n { let mut e = vec![0.0; n]; e[j] = 1.0; for (i, x) in f(&e).into_iter().enumerate() { m.set(i, j, c(x, 0.0)); } } let (w, v) = eigh(&m); return (0..k.min(n)).map(|t| { let mut x: G = (0..n).map(|i| v.at(i, t).re).collect(); let s = dot(&x, &x).sqrt(); if s > 0.1 { x.iter_mut().for_each(|y| *y /= s); } else { x = (0..n).map(|i| v.at(i, t).im).collect(); let s = dot(&x, &x).sqrt(); x.iter_mut().for_each(|y| *y /= s); } (w[t], x) }).collect(); }
    let mut rng = Rng::new(7);
    let mut q: Vec<G> = vec![{ let mut v: G = (0..n).map(|_| rng.normal()).collect(); let s = dot(&v, &v).sqrt(); v.iter_mut().for_each(|x| *x /= s); v }];
    let (mut al, mut be) = (vec![], vec![]);
    let steps = n.min(120);
    for j in 0..steps { let mut w = f(&q[j]); al.push(dot(&w, &q[j])); for _ in 0..2 { for v in &q { let s = dot(&w, v); w.iter_mut().zip(v).for_each(|(x, y)| *x -= s * y); } } let s = dot(&w, &w).sqrt(); if s < 1e-10 || j + 1 == steps { break; } be.push(s); w.iter_mut().for_each(|x| *x /= s); q.push(w); }
    let m = al.len();
    let mut t = Mat::zeros(m, m);
    for i in 0..m { t.set(i, i, c(al[i], 0.0)); if i + 1 < m { t.set(i, i + 1, c(be[i], 0.0)); t.set(i + 1, i, c(be[i], 0.0)); } }
    let (w, v) = eigh(&t);
    (0..k.min(m)).map(|s| (w[s], { let mut x = vec![0.0; n]; for (j, b) in q.iter().enumerate().take(m) { let a = v.at(j, s); let a = if a.im.abs() > a.re.abs() { a.im } else { a.re }; x.iter_mut().zip(b).for_each(|(p, r)| *p += a * r); } let z = dot(&x, &x).sqrt(); x.iter_mut().for_each(|y| *y /= z); x })).collect()
}

// ── qubit operators ─────────────────────────────────────────────────────────
/// Sum of X^x·Z^z strings.
type Ops = BTreeMap<(u32, u32), C>;
fn mul_ops(a: &Ops, b: &Ops) -> Ops { let mut o = Ops::new(); for ((x, z), v) in a { for ((p, q), w) in b { let s = if (z & p).count_ones() % 2 == 0 { *v * *w } else { -(*v * *w) }; *o.entry((x ^ p, z ^ q)).or_insert(ZERO) += s; } } o }
/// Encoding matrix rows: which mode occupations each qubit stores.
fn encoding(kind: &str, n: usize) -> R<Vec<u32>> { Ok((0..n).map(|i| match kind { "jordan_wigner" => Ok(1u32 << i), "parity" => Ok((1u32 << (i + 1)) - 1), "bravyi_kitaev" => { let k = i + 1; let low = k & k.wrapping_neg(); Ok(((1u32 << low) - 1) << (k - low)) } o => Err(format!("unknown mapping '{o}'")) }).collect::<Result<Vec<_>, _>>()?) }
fn invert(b: &[u32]) -> Vec<u32> { let n = b.len(); let mut m: Vec<u64> = b.iter().enumerate().map(|(i, r)| u64::from(*r) | 1u64 << (32 + i)).collect(); for c in 0..n { let p = (c..n).find(|&r| m[r] >> c & 1 == 1).unwrap_or(c); m.swap(c, p); for r in 0..n { if r != c && m[r] >> c & 1 == 1 { m[r] ^= m[c]; } } } m.iter().map(|x| (x >> 32) as u32).collect() }
fn qubit_hamiltonian(a: &Active, kind: &str) -> R<(Ops, Vec<u32>)> {
    let (n, so) = (a.n, 2 * a.n);
    if so > 14 { return Err("the qubit Hamiltonian is limited to 7 active orbitals".into()); }
    let enc = encoding(kind, so)?;
    let inv = invert(&enc);
    let ladder = |p: usize, up: bool| -> Ops { let x: u32 = (0..so).filter(|q| enc[*q] >> p & 1 == 1).map(|q| 1 << q).sum(); let zp = (0..p).fold(0, |m, j| m ^ inv[j]); let h = c(0.5, 0.0); let mut o = Ops::new(); o.insert((x, zp), h); *o.entry((x, zp ^ inv[p])).or_insert(ZERO) += if up { h } else { -h }; o };
    let (up, dn): (Vec<Ops>, Vec<Ops>) = ((0..so).map(|p| ladder(p, true)).collect(), (0..so).map(|p| ladder(p, false)).collect());
    let mut pair = HashMap::new();
    for s in 0..2 { for p in 0..n { for q in 0..n { pair.insert((p + s * n, q + s * n), mul_ops(&up[p + s * n], &dn[q + s * n])); } } }
    let mut h = Ops::new();
    *h.entry((0, 0)).or_insert(ZERO) += c(a.constant, 0.0);
    let mut add = |o: &Ops, w: f64| for (k, v) in o { *h.entry(*k).or_insert(ZERO) += v.scale(w); };
    for s in 0..2 { for p in 0..n { for q in 0..n {
        add(&pair[&(p + s * n, q + s * n)], a.h[p * n + q]);
        // a†p a†r a_t a_q = (a†p a_q)(a†r a_t) − δ_qr a†p a_t
        for s2 in 0..2 { for r in 0..n { for t in 0..n { let w = 0.5 * a.g[((p * n + q) * n + r) * n + t]; if w.abs() > 1e-14 { add(&mul_ops(&pair[&(p + s * n, q + s * n)], &pair[&(r + s2 * n, t + s2 * n)]), w); if s == s2 && q == r { add(&pair[&(p + s * n, t + s * n)], -w); } } } } }
    } } }
    h.retain(|_, v| v.abs() > 1e-12);
    Ok((h, enc))
}
fn act(h: &Ops, v: &[f64]) -> G { let mut o = vec![0.0; v.len()]; for ((x, z), w) in h { for (i, a) in v.iter().enumerate() { if *a != 0.0 { o[i ^ *x as usize] += if (i as u32 & z).count_ones() % 2 == 0 { w.re * a } else { -w.re * a }; } } } o }
fn word(x: u32, z: u32, n: usize) -> String { (0..n).rev().map(|q| match (x >> q & 1, z >> q & 1) { (0, 0) => 'I', (1, 0) => 'X', (0, 1) => 'Z', _ => 'Y' }).collect() }
fn pauli_list(h: &Ops, n: usize) -> Vec<(String, f64)> { h.iter().map(|((x, z), v)| { let k = (x & z).count_ones() % 4; let w = match k { 0 => *v, 1 => *v * c(0.0, -1.0), 2 => -*v, _ => *v * c(0.0, 1.0) }; (word(*x, *z, n), w.re) }).collect() }
/// Remove qubits fixed by Z-type symmetries, in the sector of the reference state.
fn taper(h: &Ops, n: usize, reference: u32) -> (Ops, usize, Vec<String>) {
    let mut rows: Vec<u32> = h.keys().map(|k| k.0).filter(|x| *x != 0).collect();
    let mut piv = vec![];
    let mut r = 0;
    for q in 0..n { if let Some(p) = (r..rows.len()).find(|&i| rows[i] >> q & 1 == 1) { rows.swap(r, p); for i in 0..rows.len() { if i != r && rows[i] >> q & 1 == 1 { rows[i] ^= rows[r]; } } piv.push(q); r += 1; } }
    let syms: Vec<(u32, usize)> = (0..n).filter(|q| !piv.contains(q)).map(|f| (piv.iter().enumerate().fold(1u32 << f, |m, (i, q)| if rows[i] >> f & 1 == 1 { m | 1 << q } else { m }), f)).collect();
    let mut o = h.clone();
    for &(t, q) in &syms { let sign = if (reference & t).count_ones() % 2 == 0 { 1.0 } else { -1.0 }; let mut m = Ops::new(); for ((x, z), v) in o { let (z, v) = if z >> q & 1 == 1 { ((z ^ t) & !(1 << q), v.scale(sign)) } else { (z, v) }; *m.entry((x & !(1 << q), z)).or_insert(ZERO) += v; } o = m; }
    let gone: Vec<usize> = syms.iter().map(|x| x.1).collect();
    let squeeze = |m: u32| { let mut o = 0; let mut k = 0; for q in 0..n { if !gone.contains(&q) { o |= (m >> q & 1) << k; k += 1; } } o };
    // a pivot-free qubit keeps its own column, so its X never appears after the basis change
    let mut out = Ops::new();
    for ((x, z), v) in o { *out.entry((squeeze(x), squeeze(z))).or_insert(ZERO) += v; }
    out.retain(|_, v| v.abs() > 1e-12);
    (out, n - gone.len(), syms.iter().map(|s| word(0, s.0, n)).collect())
}

// ── variational methods in determinant space ────────────────────────────────
/// Excitation: annihilated and created spin orbitals.
type Ex = (Vec<usize>, Vec<usize>);
fn pool(a: &Active) -> Vec<Ex> {
    let n = a.n;
    let occ: Vec<usize> = (0..a.na).chain((0..a.nb).map(|i| i + n)).collect();
    let vir: Vec<usize> = (a.na..n).chain((a.nb..n).map(|i| i + n)).collect();
    let mut v: Vec<Ex> = vec![];
    for &i in &occ { for &x in &vir { if i / n == x / n { v.push((vec![i], vec![x])); } } }
    for (k, &i) in occ.iter().enumerate() { for &j in &occ[..k] { for (l, &x) in vir.iter().enumerate() { for &y in &vir[..l] { if i / n + j / n == x / n + y / n { v.push((vec![j, i], vec![y, x])); } } } } }
    v
}
/// Pairs of determinants an excitation couples, with signs.
fn links(s: &Space, e: &Ex) -> Vec<(usize, usize, f64)> { s.dets.iter().enumerate().filter_map(|(i, &d)| { let (mut d, mut g) = (d, 1.0); for &p in &e.0 { let (x, y) = annihilate(d, p)?; d = x; g *= y; } for &p in &e.1 { let (x, y) = create(d, p)?; d = x; g *= y; } Some((i, *s.at.get(&d)?, g)) }).collect() }
fn rotate(v: &mut G, l: &[(usize, usize, f64)], t: f64) { let (s, co) = t.sin_cos(); for &(i, j, g) in l { let (a, b) = (v[i], v[j]); v[i] = co * a - g * s * b; v[j] = co * b + g * s * a; } }
/// Minimise energy plus overlap penalties by BFGS with exact reverse-mode gradients.
fn variational(s: &Space, ls: &[Vec<(usize, usize, f64)>], start: &G, x0: &G, below: &[(f64, G)], steps: usize) -> (f64, G, G, usize) {
    let state = |x: &G| { let mut v = start.clone(); for (l, t) in ls.iter().zip(x) { rotate(&mut v, l, *t); } v };
    let eval = |x: &G| -> (f64, G) { let mut v = state(x); let mut lam = s.mul(&v); let mut e = dot(&v, &lam); for (b, w) in below { let o = dot(&v, w); e += b * o * o; lam.iter_mut().zip(w).for_each(|(p, q)| *p += b * o * q); } let mut g = vec![0.0; x.len()]; for k in (0..x.len()).rev() { g[k] = 2.0 * ls[k].iter().map(|&(i, j, w)| w * (lam[j] * v[i] - lam[i] * v[j])).sum::<f64>(); rotate(&mut v, &ls[k], -x[k]); rotate(&mut lam, &ls[k], -x[k]); } (e, g) };
    let n = x0.len();
    let mut x = x0.clone();
    let (mut e, mut g) = eval(&x);
    let mut used = 1;
    let mut h: G = (0..n * n).map(|k| if k / n.max(1) == k % n.max(1) { 1.0 } else { 0.0 }).collect();
    for _ in 0..steps {
        if g.iter().map(|x| x.abs()).fold(0.0, f64::max) < 1e-8 { break; }
        let mut d: G = (0..n).map(|i| -(0..n).map(|j| h[i * n + j] * g[j]).sum::<f64>()).collect();
        if dot(&d, &g) >= 0.0 { d = g.iter().map(|x| -x).collect(); }
        let mut t = 1.0;
        let (mut nx, mut ne, mut ng);
        loop { nx = x.iter().zip(&d).map(|(a, b)| a + t * b).collect::<G>(); (ne, ng) = eval(&nx); used += 1; if ne <= e + 1e-4 * t * dot(&d, &g) || t < 1e-8 { break; } t *= 0.5; }
        let (sv, yv): (G, G) = (nx.iter().zip(&x).map(|(a, b)| a - b).collect(), ng.iter().zip(&g).map(|(a, b)| a - b).collect());
        let sy = dot(&sv, &yv);
        if sy > 1e-14 { let hy: G = (0..n).map(|i| (0..n).map(|j| h[i * n + j] * yv[j]).sum()).collect(); let yhy = dot(&yv, &hy); for i in 0..n { for j in 0..n { h[i * n + j] += (1.0 + yhy / sy) * sv[i] * sv[j] / sy - (hy[i] * sv[j] + sv[i] * hy[j]) / sy; } } }
        let done = (e - ne).abs() < 1e-13;
        x = nx; e = ne; g = ng;
        if done { break; }
    }
    (e, x.clone(), state(&x), used)
}

struct Solved { mol: Mol, ints: Ints, hf: Scf, active: Active, frozen: usize }
fn solve(a: &J) -> R<Solved> {
    let mol = Mol::from_json(a)?;
    let e = mol.electrons()?;
    let spin = a.u_max("spin", e % 2, 6)?;
    let ints = integrals(&mol);
    let hf = scf(&ints, e, a.u_max("scf_steps", 200, 1000)?);
    let frozen = a.u_max("frozen_orbitals", 0, 5)?;
    if frozen >= ints.n { return Err("too many frozen orbitals".into()); }
    let keep = a.u_max("active_orbitals", ints.n - frozen, ints.n)?;
    let active = to_orbitals(&ints, &hf.orb, e, spin, frozen, keep)?;
    Ok(Solved { mol, ints, hf, active, frozen })
}
fn dipole(s: &Solved) -> [f64; 3] { [0, 1, 2].map(|k| s.mol.z.iter().zip(&s.mol.xyz).map(|(z, r)| *z as f64 * r[k]).sum::<f64>() - dot(&s.hf.dens, &s.ints.dip[k])) }

fn molecule(a: &J) -> R {
    let s = solve(a)?;
    let e = s.mol.electrons()?;
    let sp = s.active.space()?;
    let states = sp.lowest(a.u_max("states", 1, 5)?.max(1));
    let fci: G = states.iter().map(|x| x.0 + s.active.constant).collect();
    let open = e % 2 == 1 || a.u_max("spin", 0, 6)? > 0;
    let d = dipole(&s);
    let mut f = vec![("basis".to_string(), J::from(s.mol.basis.as_str())), ("electrons".into(), J::from(e)), ("orbitals".into(), J::from(s.ints.n)), ("units".into(), J::from("hartree, bohr")), ("nuclear_repulsion".into(), J::from(s.ints.enuc)),
        ("hartree_fock".into(), if open { obj! {"energy" => J::Null, "note" => "restricted closed-shell orbitals are used only as a basis for this open-shell state"} } else { obj! {"energy" => s.hf.energy, "converged" => s.hf.converged, "iterations" => s.hf.steps, "orbital_energies" => s.hf.eps.clone(), "dipole_debye" => d.map(|x| x * DEBYE).to_vec()} }),
        ("active_space".into(), obj! {"orbitals" => s.active.n, "electrons" => s.active.na + s.active.nb, "frozen_orbitals" => s.frozen, "constant" => s.active.constant, "determinants" => sp.dets.len(), "leading_occupations" => { let v = &states[0].1; (0..s.active.n).map(|p| sp.dets.iter().zip(v).map(|(d, c)| c * c * f64::from((d >> p & 1) + (d >> (p + s.active.n) & 1))).sum::<f64>()).collect::<Vec<_>>() }}),
        ("reference_energies".into(), J::from(fci.clone())), ("reference_method".into(), J::from("full configuration interaction in the active space")), ("correlation_energy".into(), if open { J::Null } else { J::from(fci[0] - s.hf.energy) })];
    if a.b_or("gradient", false) {
        if open { return Err("gradients need a closed shell".into()); }
        let g: Vec<J> = (0..s.mol.z.len()).map(|at| J::from((0..3).map(|k| hf_slope(&s.mol, &s.hf, e, &|b| if b.atom == at { Some(slope(b, k)) } else { None }, Some((at, k)))).collect::<Vec<_>>())).collect();
        f.push(("hartree_fock_gradient".into(), J::Arr(g)));
        f.push(("exponent_scale_gradient".into(), J::from(hf_slope(&s.mol, &s.hf, e, &|b| Some(spread(b)), None) / s.mol.scale)));
    }
    if a.has("mapping") || a.b_or("taper", false) {
        let kind = a.s_or("mapping", "jordan_wigner");
        let (h, enc) = qubit_hamiltonian(&s.active, kind)?;
        let n = 2 * s.active.n;
        let occ = ((1u32 << s.active.na) - 1) | ((1u32 << s.active.nb) - 1) << s.active.n;
        let reference = enc.iter().enumerate().fold(0, |m, (q, r)| m | ((r & occ).count_ones() % 2) << q);
        // the lowest state of the whole register may have another electron number, so start from the reference sector
        let expect = { let mut v = vec![0.0; 1 << n]; for (d, x) in sp.dets.iter().zip(&states[0].1) { let q = enc.iter().enumerate().fold(0, |m, (q, r)| m | ((r & d).count_ones() % 2) << q); v[q as usize] = *x; } let hv = act(&h, &v); let e = dot(&v, &hv); (e, hv.iter().zip(&v).map(|(x, y)| (x - e * y).powi(2)).sum::<f64>().sqrt()) };
        let (th, tn, syms) = taper(&h, n, reference);
        let te = lowest(1 << tn, 1, &|v| act(&th, v))[0].0;
        let list = pauli_list(&h, n);
        let shots = a.u_max("shots_per_term", 0, 1_000_000_000)?;
        let mut m = vec![("mapping".to_string(), J::from(kind)), ("qubits".into(), J::from(n)), ("terms".into(), J::from(h.len())), ("eigenvalue_check".into(), obj! {"energy" => expect.0, "residual" => expect.1}), ("constant_offset".into(), J::from(h.get(&(0, 0)).map_or(0.0, |x| x.re))), ("reference_state".into(), J::from(crate::sim::bits_str(reference as usize, n))),
            ("tapered".into(), obj! {"qubits" => tn, "terms" => th.len(), "symmetries" => syms, "lowest_energy" => te}), ("hamiltonian".into(), J::Arr(list.iter().take(a.u_max("max_terms", 200, 5000)?).map(|(w, x)| J::Arr(vec![J::from(w.as_str()), J::from(*x)])).collect()))];
        if shots > 0 { let mut v = vec![0.0; 1 << n]; for (d, x) in sp.dets.iter().zip(&states[0].1) { let q = enc.iter().enumerate().fold(0, |m, (q, r)| m | ((r & d).count_ones() % 2) << q); v[q as usize] = *x; } let var: f64 = h.iter().filter(|x| *x.0 != (0, 0)).map(|(k, w)| { let one: Ops = [(*k, c(1.0, 0.0))].into(); let p = if (k.0 & k.1).count_ones() % 2 == 1 { 0.0 } else { dot(&v, &act(&one, &v)) }; w.norm2() * (1.0 - p * p) }).sum(); m.push(("energy_standard_error".into(), J::from((var / shots as f64).sqrt()))); m.push(("shots_total".into(), J::from(shots * (h.len() - 1)))); }
        f.push(("qubit".into(), J::Obj(m)));
    }
    Ok(J::Obj(f))
}

fn molecular_vqe(a: &J) -> R {
    let s = solve(a)?;
    let sp = s.active.space()?;
    let exact = sp.lowest(3);
    let refd = ((1u32 << s.active.na) - 1) | ((1u32 << s.active.nb) - 1) << s.active.n;
    let mut start = vec![0.0; sp.dets.len()];
    start[sp.at[&refd]] = 1.0;
    let k0 = s.active.constant;
    let ex = pool(&s.active);
    let ls: Vec<_> = ex.iter().map(|e| links(&sp, e)).collect();
    let name = |e: &Ex| format!("{:?}->{:?}", e.0, e.1);
    // a CX count for one Trotterised excitation: 2 strings for a single, 8 for a double, Jordan–Wigner ladders
    let cost = |e: &Ex| { let mut v: Vec<usize> = e.0.iter().chain(&e.1).copied().collect(); v.sort_unstable(); let w: usize = v.chunks(2).map(|p| p[1] - p[0] + 1).sum(); (if v.len() == 2 { 2 } else { 8 }) * 2 * (w - 1) };
    let method = a.s_or("method", "uccsd");
    let mut f = vec![("method".to_string(), J::from(method)), ("qubits".into(), J::from(2 * s.active.n)), ("hartree_fock".into(), J::from(sp.energy(&start) + k0)), ("exact".into(), J::from(exact[0].0 + k0)), ("exact_method".into(), J::from("full configuration interaction")), ("simulation".into(), J::from("exact excitation rotations in determinant space; no sampling noise"))];
    match method {
        "uccsd" => {
            if ls.len() > 200 { return Err("too many excitations; choose a smaller active space".into()); }
            let (e, x, _, used) = variational(&sp, &ls, &start, &vec![0.0; ls.len()], &[], 200);
            f.extend([("energy".into(), J::from(e + k0)), ("error".into(), J::from(e - exact[0].0)), ("parameters".into(), J::from(x)), ("excitations".into(), J::from(ex.iter().map(&name).collect::<Vec<_>>())), ("evaluations".into(), J::from(used)), ("two_qubit_gates".into(), J::from(ex.iter().map(cost).sum::<usize>()))]);
        }
        "adapt" => {
            let tol = a.f_or("gradient_tolerance", 1e-4)?;
            let (mut chosen, mut x, mut v, mut trace, mut used): (Vec<usize>, G, G, Vec<J>, usize) = (vec![], vec![], start.clone(), vec![], 0);
            for _ in 0..a.u_max("max_operators", 20, 60)? {
                let hv = sp.mul(&v);
                let (k, g) = ls.iter().enumerate().map(|(k, l)| (k, (2.0 * l.iter().map(|&(i, j, w)| w * (hv[j] * v[i] - hv[i] * v[j])).sum::<f64>()).abs())).max_by(|p, q| p.1.total_cmp(&q.1)).ok_or("there are no excitations to choose from")?;
                if g < tol { break; }
                chosen.push(k); x.push(0.0);
                let sel: Vec<_> = chosen.iter().map(|k| ls[*k].clone()).collect();
                let (e, nx, nv, u) = variational(&sp, &sel, &start, &x, &[], 200);
                x = nx; v = nv; used += u;
                trace.push(obj! {"operator" => name(&ex[k]), "gradient" => g, "error" => e - exact[0].0, "two_qubit_gates" => chosen.iter().map(|k| cost(&ex[*k])).sum::<usize>()});
            }
            let e = sp.energy(&v);
            let (fe, _, _, fu) = variational(&sp, &ls, &start, &vec![0.0; ls.len()], &[], 200);
            f.extend([("energy".into(), J::from(e + k0)), ("error".into(), J::from(e - exact[0].0)), ("operators".into(), J::from(chosen.len())), ("trace".into(), J::Arr(trace)), ("evaluations".into(), J::from(used)), ("fixed_ansatz".into(), obj! {"name" => "uccsd", "operators" => ls.len(), "error" => fe - exact[0].0, "evaluations" => fu, "two_qubit_gates" => ex.iter().map(cost).sum::<usize>()}), ("two_qubit_gates".into(), J::from(chosen.iter().map(|k| cost(&ex[*k])).sum::<usize>()))]);
        }
        "deflation" => {
            // states are found one after another, each kept orthogonal to those below it by a penalty
            let count = a.u_max("states", 2, 3)?.max(2).min(sp.dets.len());
            let layers = 3;
            let mut all: Vec<_> = vec![];
            for _ in 0..layers { all.extend(ls.iter().cloned()); }
            if all.len() > 200 { return Err("too many excitations; choose a smaller active space".into()); }
            let mut order: Vec<usize> = (0..sp.dets.len()).collect();
            order.sort_by(|x, y| { let d = |k: usize| sp.rows[k].iter().find(|r| r.0 == k).map_or(0.0, |r| r.1); d(*x).total_cmp(&d(*y)) });
            let mut found: Vec<(f64, G)> = vec![];
            let mut out = vec![];
            for k in 0..count {
                let mut best: Option<(f64, G)> = None;
                for t in 0..4u64 { let mut v0 = vec![0.0; sp.dets.len()]; v0[order[(k + t as usize) % order.len()]] = 1.0; let mut rng = Rng::new(11 + t); let x0: G = (0..all.len()).map(|_| rng.range(-0.3, 0.3)).collect(); let (_, _, v, _) = variational(&sp, &all, &v0, &x0, &found.iter().map(|w| (5.0, w.1.clone())).collect::<Vec<_>>(), 300); let e = sp.energy(&v); let clean = found.iter().all(|w| dot(&w.1, &v).abs() < 1e-3); if clean && best.as_ref().is_none_or(|b| e < b.0) { best = Some((e, v)); } }
                let (e, v) = best.ok_or("the deflation search did not converge")?;
                out.push(obj! {"state" => k, "energy" => e + k0, "exact" => exact[k].0 + k0, "error" => e - exact[k].0, "overlap_with_exact" => dot(&v, &exact[k].1).powi(2), "largest_overlap_with_lower_states" => found.iter().map(|w| dot(&w.1, &v).abs()).fold(0.0, f64::max)});
                found.push((e, v));
            }
            f.push(("states".into(), J::Arr(out)));
        }
        o => return Err(format!("unknown method '{o}'; use uccsd, adapt or deflation")),
    }
    Ok(J::Obj(f))
}

fn at_distance(a: &J, i: usize, j: usize, r: f64) -> R<J> {
    let mut m = Mol::from_json(a)?;
    if i >= m.z.len() || j >= m.z.len() || i == j { return Err("the bond names two different atoms".into()); }
    let d = dist(&m.xyz[i], &m.xyz[j]);
    for k in 0..3 { m.xyz[j][k] = m.xyz[i][k] + (m.xyz[j][k] - m.xyz[i][k]) / d * r / BOHR; }
    Ok(with_atoms(a, &m))
}
fn with_atoms(a: &J, m: &Mol) -> J {
    let atoms = J::Arr(m.z.iter().zip(&m.xyz).map(|(z, r)| J::Arr(vec![J::from(ELEMENTS[*z]), J::from(r[0]), J::from(r[1]), J::from(r[2])])).collect());
    let mut o: Vec<(String, J)> = a.as_obj().unwrap_or(&[]).iter().filter(|x| x.0 != "atoms" && x.0 != "units").cloned().collect();
    o.push(("atoms".into(), atoms));
    o.push(("units".into(), J::from("bohr")));
    J::Obj(o)
}
fn potential_curve(a: &J) -> R {
    let ds = a.floats("distances")?;
    if ds.is_empty() || ds.len() > 40 || ds.iter().any(|x| !(0.2..=20.0).contains(x)) { return Err("give 1 to 40 distances from 0.2 to 20 angstrom".into()); }
    let bond = if a.has("bond") { a.uints("bond")? } else { vec![0, 1] };
    if bond.len() != 2 { return Err("bond names two atoms".into()); }
    let mut rows = vec![];
    for r in &ds {
        let s = solve(&at_distance(a, bond[0], bond[1], *r)?)?;
        let sp = s.active.space()?;
        let exact = sp.lowest(1)[0].0 + s.active.constant;
        let mut start = vec![0.0; sp.dets.len()];
        start[sp.at[&(((1u32 << s.active.na) - 1) | ((1u32 << s.active.nb) - 1) << s.active.n)]] = 1.0;
        let ls: Vec<_> = pool(&s.active).iter().map(|e| links(&sp, e)).collect();
        if ls.len() > 200 { return Err("too many excitations; choose a smaller active space".into()); }
        let (e, ..) = variational(&sp, &ls, &start, &vec![0.0; ls.len()], &[], 200);
        rows.push((*r, s.hf.energy, s.hf.converged, e + s.active.constant, exact));
    }
    let best = rows.iter().min_by(|x, y| x.4.total_cmp(&y.4)).map(|x| x.0);
    Ok(obj! {"points" => J::Arr(rows.iter().map(|x| obj! {"distance_angstrom" => x.0, "hartree_fock" => x.1, "scf_converged" => x.2, "variational" => x.3, "exact" => x.4, "hartree_fock_deviation" => x.1 - x.4, "variational_deviation" => x.3 - x.4}).collect()), "failed_convergence" => rows.iter().filter(|x| !x.2).map(|x| x.0).collect::<Vec<_>>(), "lowest_point_angstrom" => best, "largest_variational_deviation" => rows.iter().map(|x| (x.3 - x.4).abs()).fold(0.0, f64::max), "units" => "hartree"})
}
fn geometry_optimize(a: &J) -> R {
    let mut m = Mol::from_json(a)?;
    let e = m.electrons()?;
    if e % 2 == 1 { return Err("the optimiser needs a closed shell".into()); }
    let tol = a.f_or("force_tolerance", 1e-4)?.max(1e-7);
    let mut trace = vec![];
    let n = 3 * m.z.len();
    let eval = |m: &Mol| -> R<(f64, G)> { let t = integrals(m); let s = scf(&t, e, 300); if !s.converged { return Err("the self-consistent field did not converge at this geometry".into()); } Ok((s.energy, (0..n).map(|q| hf_slope(m, &s, e, &|b| if b.atom == q / 3 { Some(slope(b, q % 3)) } else { None }, Some((q / 3, q % 3)))).collect())) };
    let (mut en, mut g) = eval(&m)?;
    let mut step = 0.5;
    let mut prev: Option<(G, G)> = None;
    let limit = a.u_max("steps", 40, 100)?;
    for _ in 0..limit {
        let f = g.iter().map(|x| x.abs()).fold(0.0, f64::max);
        trace.push(obj! {"energy" => en, "largest_force" => f});
        if f < tol { break; }
        // Barzilai–Borwein step length
        if let Some((s, y)) = &prev { let sy = dot(s, y); if sy > 1e-12 { step = (dot(s, s) / sy).clamp(0.05, 3.0); } }
        let mut t = step;
        loop { let mut w = m.clone(); for q in 0..n { w.xyz[q / 3][q % 3] -= (t * g[q]).clamp(-0.3, 0.3); } match eval(&w) { Ok((ne, ng)) if ne <= en || t < 1e-3 => { prev = Some(((0..n).map(|q| w.xyz[q / 3][q % 3] - m.xyz[q / 3][q % 3]).collect(), ng.iter().zip(&g).map(|(x, y)| x - y).collect())); m = w; en = ne; g = ng; break; } _ if t < 1e-3 => return Err("the geometry search stalled".into()), _ => t *= 0.4 } }
    }
    let f = g.iter().map(|x| x.abs()).fold(0.0, f64::max);
    let mut bonds = vec![];
    for i in 0..m.z.len() { for j in 0..i { bonds.push(obj! {"atoms" => vec![j, i], "angstrom" => dist(&m.xyz[i], &m.xyz[j]) * BOHR}); } }
    Ok(obj! {"converged" => f < tol, "energy" => en, "method" => "restricted Hartree–Fock with analytic gradients", "largest_force" => f, "atoms" => J::Arr(m.z.iter().zip(&m.xyz).map(|(z, r)| J::Arr(vec![J::from(ELEMENTS[*z]), J::from(r[0] * BOHR), J::from(r[1] * BOHR), J::from(r[2] * BOHR)])).collect()), "distances" => J::Arr(bonds), "trace" => J::Arr(trace)})
}
fn reaction_energy(a: &J) -> R {
    let list = a.arr("species")?;
    if list.is_empty() || list.len() > 8 { return Err("give 1 to 8 species".into()); }
    let shots = a.u_max("shots_per_term", 10_000, 1_000_000_000)?.max(1);
    let (mut rows, mut total, mut hf, mut var, mut charge, mut count) = (vec![], 0.0, Some(0.0), 0.0, 0.0, BTreeMap::<usize, f64>::new());
    for s in list {
        let w = s.f("coefficient")?;
        let mut spec = s.as_obj().unwrap_or(&[]).to_vec();
        if !s.has("basis") { spec.push(("basis".into(), J::from(a.s_or("basis", "sto-3g")))); }
        spec.push(("shots_per_term".into(), J::from(shots)));
        spec.push(("mapping".into(), J::from("jordan_wigner")));
        let spec = J::Obj(spec);
        let m = Mol::from_json(&spec)?;
        for z in &m.z { *count.entry(*z).or_insert(0.0) += w; }
        charge += w * m.charge as f64;
        let r = molecule(&spec)?;
        let e = r.floats("reference_energies")?[0];
        let se = r.get("qubit").ok_or("no qubit result")?.f("energy_standard_error")?;
        total += w * e; var += (w * se).powi(2);
        hf = match (hf, r.get("hartree_fock").and_then(|h| h.get("energy")).and_then(J::as_f64)) { (Some(x), Some(y)) => Some(x + w * y), _ => None };
        rows.push(obj! {"name" => s.s_or("name", "species"), "coefficient" => w, "energy" => e, "standard_error" => se});
    }
    if count.values().any(|x| x.abs() > 1e-9) || charge.abs() > 1e-9 { return Err("the reaction does not conserve atoms and charge".into()); }
    let ha = 2625.499_638;
    Ok(obj! {"species" => J::Arr(rows), "reaction_energy_hartree" => total, "reaction_energy_kj_mol" => total * ha, "hartree_fock_kj_mol" => hf.map(|x| x * ha), "standard_error_kj_mol" => var.sqrt() * ha, "interval95_kj_mol" => vec![(total - 1.96 * var.sqrt()) * ha, (total + 1.96 * var.sqrt()) * ha], "uncertainty_model" => format!("independent sampling error with {shots} shots per Pauli term; basis-set error is not included"), "reference_method" => "full configuration interaction in the stated basis"})
}
/// Read XYZ or SDF/MOL text into atoms, and optionally build the integrals.
fn molecule_file(a: &J) -> R {
    let t = a.s("text")?;
    if t.len() > 200_000 { return Err("the file is larger than 200 kB".into()); }
    let lines: Vec<&str> = t.lines().collect();
    let kind = match a.s_or("format", "auto") { "auto" => if t.contains("V2000") { "sdf" } else if t.contains("V3000") { return Err("V3000 files are not supported".into()) } else { "xyz" }, k => k };
    let atom = |e: &str, v: &[&str]| -> R<J> { let r = v.iter().map(|x| x.parse::<f64>().ok().filter(|y| y.is_finite()).ok_or_else(|| format!("bad coordinate '{x}'"))).collect::<R<Vec<_>>>()?; if r.len() != 3 || e.is_empty() || !e.chars().all(char::is_alphabetic) { return Err("an atom line has an element and three coordinates".into()); } Ok(J::Arr(vec![J::from(e), J::from(r[0]), J::from(r[1]), J::from(r[2])])) };
    let mut bonds = vec![];
    let (atoms, title): (Vec<J>, &str) = match kind {
        "xyz" => { let n: usize = lines.first().and_then(|l| l.trim().parse().ok()).ok_or("the first line of an XYZ file is the number of atoms")?; if lines.len() < n + 2 { return Err(format!("the file promises {n} atoms but is shorter")); } (lines[2..n + 2].iter().map(|l| { let w: Vec<&str> = l.split_whitespace().collect(); if w.len() < 4 { return Err("an atom line is too short".to_string()); } atom(w[0], &w[1..4]) }).collect::<R<_>>()?, lines[1]) }
        "sdf" => {
            let c = lines.get(3).ok_or("the counts line is missing")?;
            let cut = |s: usize, e: usize| c.get(s..e).and_then(|x| x.trim().parse::<usize>().ok()).ok_or("the counts line is not readable");
            let (n, m) = (cut(0, 3)?, cut(3, 6)?);
            if lines.len() < 4 + n + m { return Err("the file ends before its last bond".into()); }
            for l in &lines[4 + n..4 + n + m] { let f = |s: usize, e: usize| l.get(s..e).and_then(|x| x.trim().parse::<usize>().ok()).ok_or("bad bond line"); let (i, j, o) = (f(0, 3)?, f(3, 6)?, f(6, 9)?); if i == 0 || j == 0 || i > n || j > n { return Err("a bond names a missing atom".into()); } bonds.push(obj! {"atoms" => vec![i - 1, j - 1], "order" => o}); }
            (lines[4..4 + n].iter().map(|l| { let w: Vec<&str> = l.split_whitespace().collect(); if w.len() < 4 { return Err("an atom line is too short".to_string()); } atom(w[3], &w[0..3]) }).collect::<R<_>>()?, lines[0])
        }
        k => return Err(format!("unknown format '{k}'")),
    };
    let mut f = vec![("format".to_string(), J::from(kind)), ("title".into(), J::from(title.trim())), ("units".into(), J::from("angstrom")), ("atoms".into(), J::Arr(atoms.clone())), ("bonds".into(), J::Arr(bonds)), ("text_sha256".into(), J::from(crate::num::sha256(t.as_bytes())))];
    if a.b_or("hamiltonian", false) { f.push(("result".into(), molecule(&obj! {"atoms" => J::Arr(atoms), "basis" => a.s_or("basis", "sto-3g"), "charge" => a.f_or("charge", 0.0)?, "mapping" => "jordan_wigner"})?)); }
    Ok(J::Obj(f))
}

const H2: &str = r#"{"atoms":[["H",0,0,0],["H",0,0,0.7414]],"mapping":"bravyi_kitaev","gradient":true,"states":2,"shots_per_term":10000}"#;
pub const OPS: &[Op] = &[
    Op { name: "molecule", group: "Chemistry", summary: "Integrals, Hartree–Fock, analytic gradients, full CI reference, qubit mapping and tapering", run: molecule,
        ids: "ADD-012 ADD-013 ADD-014 V2-131 V2-132 V2-134 GL-070 GL-071 GL-072", partial: "", example: H2 },
    Op { name: "molecular_vqe", group: "Chemistry", summary: "UCCSD, adaptive ansatz and excited states by deflation, against full CI", run: molecular_vqe,
        ids: "V2-105 V2-106 V2-133 AR-289", partial: "", example: r#"{"atoms":[["H",0,0,0],["H",0,0,0.7414]],"method":"uccsd"}"# },
    Op { name: "potential_curve", group: "Chemistry", summary: "Bond scan with convergence flags and deviation from the exact curve", run: potential_curve,
        ids: "V2-135", partial: "", example: r#"{"atoms":[["H",0,0,0],["H",0,0,0.74]],"distances":[0.6,0.74,1.0,1.6,2.5]}"# },
    Op { name: "geometry_optimize", group: "Chemistry", summary: "Relax a small molecule with analytic Hartree–Fock forces", run: geometry_optimize,
        ids: "GL-073", partial: "", example: r#"{"atoms":[["H",0,0,0],["H",0,0,0.9]]}"# },
    Op { name: "reaction_energy", group: "Chemistry", summary: "Balanced reaction energies with propagated sampling uncertainty", run: reaction_energy,
        ids: "GL-074 GL-075", partial: "V2-143", example: r#"{"species":[{"name":"H2","coefficient":1,"atoms":[["H",0,0,0],["H",0,0,0.7414]]},{"name":"H","coefficient":-2,"atoms":[["H",0,0,0]]}]}"# },
    Op { name: "molecule_file", group: "Chemistry", summary: "Read XYZ and SDF molecule files and build their Hamiltonian", run: molecule_file,
        ids: "COM-015 GL-069", partial: "DATA-014", example: "{\"text\":\"2\\nhydrogen\\nH 0 0 0\\nH 0 0 0.7414\\n\",\"hamiltonian\":true}" },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn call(o: &str, a: &str) -> J { crate::call(o, &J::parse(a).unwrap()).unwrap_or_else(|e| panic!("{o}: {e}")) }
    fn at<'a>(j: &'a J, p: &str) -> &'a J { p.split('/').fold(j, |j, k| k.parse::<usize>().ok().and_then(|i| j.as_arr().and_then(|a| a.get(i))).or_else(|| j.get(k)).unwrap_or_else(|| panic!("no {k} in {j}"))) }
    fn f(j: &J, p: &str) -> f64 { at(j, p).as_f64().unwrap() }
    fn near(a: f64, b: f64, e: f64) { assert!((a - b).abs() < e, "{a} vs {b}"); }
    const LIH: &str = r#""atoms":[["Li",0,0,0],["H",0,0,1.5949]]"#;
    #[test]
    fn molecule__published_reference_energies() {
        // H2 at 1.4 bohr, STO-3G: Szabo and Ostlund give -1.1167 (HF); full CI is -1.1373
        let r = call("molecule", r#"{"atoms":[["H",0,0,0],["H",0,0,1.4]],"units":"bohr"}"#);
        near(f(&r, "hartree_fock/energy"), -1.1167, 1e-4);
        near(f(&r, "reference_energies/0"), -1.1373, 1e-4);
        near(f(&call("molecule", r#"{"atoms":[["H",0,0,0]]}"#), "reference_energies/0"), -0.466_581_85, 1e-6);
        near(f(&call("molecule", r#"{"atoms":[["H",0,0,0]],"basis":"6-31g"}"#), "reference_energies/0"), -0.498_232_9, 1e-6);
        let l = call("molecule", &format!("{{{LIH}}}"));
        near(f(&l, "hartree_fock/energy"), -7.862, 1e-3);
        near(f(&l, "reference_energies/0"), -7.8824, 1e-3);
        // water, STO-3G
        near(f(&call("molecule", r#"{"atoms":[["O",0,0,0.1173],["H",0,0.7572,-0.4692],["H",0,-0.7572,-0.4692]]}"#), "hartree_fock/energy"), -74.963, 1e-3);
        assert!(crate::call("molecule", &J::parse(r#"{"atoms":[["Fe",0,0,0]]}"#).unwrap()).is_err());
    }
    #[test]
    fn molecule__gradients_and_dipole_match_finite_differences() {
        let e = |z: f64, s: f64| f(&call("molecule", &format!(r#"{{"atoms":[["Li",0,0,0],["H",0.3,0,{z}]],"units":"bohr","exponent_scale":{s}}}"#)), "hartree_fock/energy");
        let r = call("molecule", r#"{"atoms":[["Li",0,0,0],["H",0.3,0,3.0]],"units":"bohr","gradient":true}"#);
        near(f(&r, "hartree_fock_gradient/1/2"), (e(3.001, 1.0) - e(2.999, 1.0)) / 0.002, 1e-6);
        near(f(&r, "hartree_fock_gradient/0/2"), -f(&r, "hartree_fock_gradient/1/2"), 1e-9);
        near(f(&r, "exponent_scale_gradient"), (e(3.0, 1.001) - e(3.0, 0.999)) / 0.002, 1e-5);
        // the dipole is minus the energy slope in a weak field
        let m = Mol::from_json(&J::parse(&format!("{{{LIH}}}")).unwrap()).unwrap();
        let field = |x: f64| { let mut t = integrals(&m); for k in 0..t.h.len() { t.h[k] += x * t.dip[2][k]; } t.enuc -= x * m.z.iter().zip(&m.xyz).map(|(z, r)| *z as f64 * r[2]).sum::<f64>(); scf(&t, 4, 300).energy };
        let d = f(&call("molecule", &format!("{{{LIH}}}")), "hartree_fock/dipole_debye/2");
        near(d, -(field(1e-3) - field(-1e-3)) / 2e-3 * DEBYE, 1e-4);
        near(f(&ex("molecule"), "hartree_fock/dipole_debye/2").abs(), f(&ex("molecule"), "hartree_fock/dipole_debye/0").abs() + 0.7414 / BOHR * DEBYE * 0.0, 1e-8);
    }
    #[test]
    fn molecule__mappings_active_space_and_tapering() {
        for m in ["jordan_wigner", "parity", "bravyi_kitaev"] {
            let r = call("molecule", &format!(r#"{{"atoms":[["H",0,0,0],["H",0,0,0.7414]],"mapping":"{m}"}}"#));
            near(f(&r, "qubit/eigenvalue_check/energy"), f(&r, "reference_energies/0"), 1e-9);
            assert!(f(&r, "qubit/eigenvalue_check/residual") < 1e-8);
            // tapering by the built-in symmetries takes H2 from four qubits to one
            assert_eq!(f(&r, "qubit/tapered/qubits"), 1.0);
            near(f(&r, "qubit/tapered/lowest_energy"), f(&r, "reference_energies/0"), 1e-9);
        }
        let full = f(&call("molecule", &format!("{{{LIH}}}")), "reference_energies/0");
        let r = call("molecule", &format!(r#"{{{LIH},"frozen_orbitals":1,"mapping":"parity"}}"#));
        assert_eq!((f(&r, "active_space/electrons"), f(&r, "qubit/qubits")), (2.0, 10.0));
        assert!(f(&r, "reference_energies/0") >= full - 1e-9);
        near(f(&r, "reference_energies/0"), full, 1e-3);
        assert!(f(&r, "qubit/tapered/qubits") < 10.0);
        // a larger basis lowers the energy
        assert!(f(&call("molecule", r#"{"atoms":[["H",0,0,0],["H",0,0,0.7414]],"basis":"6-31g"}"#), "reference_energies/0") < f(&ex("molecule"), "reference_energies/0"));
    }
    #[test]
    fn molecular_vqe__reaches_full_ci() {
        assert!(f(&ex("molecular_vqe"), "error").abs() < 1e-8);
        let l = call("molecular_vqe", &format!(r#"{{{LIH},"frozen_orbitals":1}}"#));
        assert!(f(&l, "error") >= -1e-9 && f(&l, "error") < 1e-5, "{}", f(&l, "error"));
        let a = call("molecular_vqe", &format!(r#"{{{LIH},"frozen_orbitals":1,"method":"adapt"}}"#));
        assert!(f(&a, "error") < 1e-5 && f(&a, "two_qubit_gates") < f(&a, "fixed_ansatz/two_qubit_gates"));
        let d = call("molecular_vqe", r#"{"atoms":[["H",0,0,0],["H",0,0,0.7414]],"method":"deflation"}"#);
        assert!(f(&d, "states/1/error").abs() < 1e-5 && f(&d, "states/1/overlap_with_exact") > 0.999);
    }
    #[test]
    fn potential_curve__flags_failures_and_deviation() {
        let r = ex("potential_curve");
        assert_eq!(f(&r, "lowest_point_angstrom"), 0.74);
        assert!(f(&r, "largest_variational_deviation") < 1e-7 && f(&r, "points/4/hartree_fock_deviation") > 0.1);
        let bad = call("potential_curve", r#"{"atoms":[["H",0,0,0],["H",0,0,0.74]],"distances":[0.74],"scf_steps":2}"#);
        assert_eq!(at(&bad, "failed_convergence").to_string(), "[0.74]");
    }
    #[test]
    fn geometry_optimize__finds_the_minimum() {
        let r = ex("geometry_optimize");
        assert!(r.b_or("converged", false));
        near(f(&r, "distances/0/angstrom"), 0.712, 1e-3); // STO-3G Hartree–Fock bond length of H2
    }
    #[test]
    fn reaction_energy__balanced_with_uncertainty() {
        let r = ex("reaction_energy");
        near(f(&r, "reaction_energy_kj_mol"), (-1.137_28 + 2.0 * 0.466_582) * 2625.5, 0.5);
        assert!(f(&r, "standard_error_kj_mol") > 0.0 && f(&r, "interval95_kj_mol/0") < f(&r, "reaction_energy_kj_mol"));
        assert!(crate::call("reaction_energy", &J::parse(r#"{"species":[{"coefficient":1,"atoms":[["H",0,0,0]]}]}"#).unwrap()).is_err());
    }
    #[test]
    fn molecule_file__xyz_and_sdf_agree() {
        let x = ex("molecule_file");
        near(f(&x, "result/reference_energies/0"), -1.1373, 1e-4);
        let sdf = "water\n  test\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.1173 O   0  0\n    0.0000    0.7572   -0.4692 H   0  0\n    0.0000   -0.7572   -0.4692 H   0  0\n  1  2  1  0\n  1  3  1  0\nM  END\n";
        let s = crate::call("molecule_file", &obj! {"text" => sdf}).unwrap();
        assert_eq!((s.arr("atoms").unwrap().len(), s.arr("bonds").unwrap().len()), (3, 2));
        assert!(crate::call("molecule_file", &obj! {"text" => "5\n\nH 0 0 0\n"}).is_err());
    }
    /// rows: DATA-014
    #[test]
    fn molecule_file__preserves_units_dimensions_and_metadata() {
        let x = ex("molecule_file");
        assert_eq!(x.get("result").unwrap().s("units").unwrap(), "hartree, bohr");
        assert_eq!(x.arr("atoms").unwrap().len(), 2);
        assert!(x.get("result").unwrap().has("reference_energies"));
        let sdf = "h2\n  test\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 H   0  0\n    0.0000    0.0000    0.7400 H   0  0\n  1  2  1  0\nM  END\n";
        let parsed = crate::call("molecule_file", &obj! {"text" => sdf}).unwrap();
        assert_eq!(parsed.arr("atoms").unwrap().len(), 2);
        assert_eq!(parsed.arr("bonds").unwrap().len(), 1);
    }
    /// rows: IND-014
    #[test]
    fn molecular_vqe__h2_fci_error_vs_hartree_fock_baseline() {
        let t0 = std::time::Instant::now();
        let hf = ex("molecule");
        let vqe = ex("molecular_vqe");
        let _elapsed = t0.elapsed().as_secs_f64();
        let fci_e = f(&hf, "reference_energies/0");
        let hf_e = fci_e - f(&hf, "correlation_energy");
        let vqe_e = f(&vqe, "energy");
        assert!(hf_e >= fci_e - 1e-9, "variational HF must lie above FCI");
        assert!(f(&vqe, "error").abs() < 1e-6, "UCCSD must match FCI: {vqe}");
        assert!((vqe_e - fci_e).abs() < (hf_e - fci_e).abs());
    }
}
