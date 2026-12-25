//! Complex numbers, dense matrices, eigen/SVD, matrix exponential, RNG, SHA-256.
use std::ops::{Add, AddAssign, Mul, Neg, Sub};

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct C {
    pub re: f64,
    pub im: f64,
}

pub const fn c(re: f64, im: f64) -> C { C { re, im } }
pub const ZERO: C = c(0.0, 0.0);
pub const ONE: C = c(1.0, 0.0);
pub const I: C = c(0.0, 1.0);

impl C {
    pub fn expi(t: f64) -> C { c(t.cos(), t.sin()) }
    pub fn conj(self) -> C { c(self.re, -self.im) }
    pub fn norm2(self) -> f64 { self.re * self.re + self.im * self.im }
    pub fn abs(self) -> f64 { self.re.hypot(self.im) }
    pub fn arg(self) -> f64 { self.im.atan2(self.re) }
    pub fn scale(self, s: f64) -> C { c(self.re * s, self.im * s) }
    pub fn inv(self) -> C { let d = self.norm2(); c(self.re / d, -self.im / d) }
    pub fn is_zero(self, eps: f64) -> bool { self.re.abs() <= eps && self.im.abs() <= eps }
}
impl Add for C { type Output = C; fn add(self, o: C) -> C { c(self.re + o.re, self.im + o.im) } }
impl Sub for C { type Output = C; fn sub(self, o: C) -> C { c(self.re - o.re, self.im - o.im) } }
impl Mul for C { type Output = C; fn mul(self, o: C) -> C { c(self.re * o.re - self.im * o.im, self.re * o.im + self.im * o.re) } }
impl Neg for C { type Output = C; fn neg(self) -> C { c(-self.re, -self.im) } }
impl AddAssign for C { fn add_assign(&mut self, o: C) { self.re += o.re; self.im += o.im; } }

/// Dense row-major complex matrix.
#[derive(Debug, Clone, PartialEq)]
pub struct Mat {
    pub r: usize,
    pub c: usize,
    pub d: Vec<C>,
}

impl Mat {
    pub fn zeros(r: usize, cols: usize) -> Mat { Mat { r, c: cols, d: vec![ZERO; r * cols] } }
    pub fn id(n: usize) -> Mat { let mut m = Mat::zeros(n, n); for i in 0..n { m.d[i * n + i] = ONE; } m }
    pub fn new(r: usize, cols: usize, d: Vec<C>) -> Mat { assert_eq!(d.len(), r * cols); Mat { r, c: cols, d } }
    pub fn real(r: usize, cols: usize, d: &[f64]) -> Mat { Mat::new(r, cols, d.iter().map(|&x| c(x, 0.0)).collect()) }
    #[inline]
    pub fn at(&self, i: usize, j: usize) -> C { self.d[i * self.c + j] }
    #[inline]
    pub fn set(&mut self, i: usize, j: usize, v: C) { self.d[i * self.c + j] = v; }
    pub fn mul(&self, o: &Mat) -> Mat {
        assert_eq!(self.c, o.r, "matrix shapes do not multiply");
        let mut m = Mat::zeros(self.r, o.c);
        for i in 0..self.r {
            for k in 0..self.c {
                let a = self.at(i, k);
                if a.re == 0.0 && a.im == 0.0 { continue; }
                for j in 0..o.c { m.d[i * o.c + j] += a * o.at(k, j); }
            }
        }
        m
    }
    pub fn add(&self, o: &Mat) -> Mat { Mat::new(self.r, self.c, self.d.iter().zip(&o.d).map(|(&a, &b)| a + b).collect()) }
    pub fn sub(&self, o: &Mat) -> Mat { Mat::new(self.r, self.c, self.d.iter().zip(&o.d).map(|(&a, &b)| a - b).collect()) }
    pub fn scale(&self, s: C) -> Mat { Mat::new(self.r, self.c, self.d.iter().map(|&a| a * s).collect()) }
    pub fn dag(&self) -> Mat {
        let mut m = Mat::zeros(self.c, self.r);
        for i in 0..self.r { for j in 0..self.c { m.set(j, i, self.at(i, j).conj()); } }
        m
    }
    pub fn conj(&self) -> Mat { Mat::new(self.r, self.c, self.d.iter().map(|a| a.conj()).collect()) }
    /// `self` acts on the more significant index.
    pub fn kron(&self, o: &Mat) -> Mat {
        let mut m = Mat::zeros(self.r * o.r, self.c * o.c);
        for i in 0..self.r { for j in 0..self.c { let a = self.at(i, j); for k in 0..o.r { for l in 0..o.c { m.set(i * o.r + k, j * o.c + l, a * o.at(k, l)); } } } }
        m
    }
    pub fn trace(&self) -> C { (0..self.r.min(self.c)).fold(ZERO, |s, i| s + self.at(i, i)) }
    pub fn apply(&self, v: &[C]) -> Vec<C> { (0..self.r).map(|i| (0..self.c).fold(ZERO, |s, j| s + self.at(i, j) * v[j])).collect() }
    pub fn max_diff(&self, o: &Mat) -> f64 { self.d.iter().zip(&o.d).map(|(&a, &b)| (a - b).abs()).fold(0.0, f64::max) }
    pub fn frob(&self) -> f64 { self.d.iter().map(|a| a.norm2()).sum::<f64>().sqrt() }
    pub fn is_hermitian(&self, eps: f64) -> bool { self.r == self.c && self.max_diff(&self.dag()) <= eps }
    pub fn is_unitary(&self, eps: f64) -> bool { self.r == self.c && self.dag().mul(self).max_diff(&Mat::id(self.r)) <= eps }
}

/// Two-by-two unitary that diagonalises [[a, b], [b*, d]].
fn jacobi_rotation(a: f64, b: C, d: f64) -> [C; 4] {
    let mag = b.abs();
    let phase = b.scale(1.0 / mag).conj();
    let mut t = 0.5 * (2.0 * mag).atan2(d - a);
    if t > std::f64::consts::FRAC_PI_4 { t -= std::f64::consts::FRAC_PI_2; }
    let (s, co) = t.sin_cos();
    [c(co, 0.0), c(s, 0.0), phase.scale(-s), phase.scale(co)]
}

fn rotate_cols(m: &mut Mat, p: usize, q: usize, j: &[C; 4]) {
    for k in 0..m.r {
        let (x, y) = (m.at(k, p), m.at(k, q));
        m.set(k, p, x * j[0] + y * j[2]);
        m.set(k, q, x * j[1] + y * j[3]);
    }
}

/// Eigen-decomposition of a Hermitian matrix: ascending values and column eigenvectors.
pub fn eigh(h: &Mat) -> (Vec<f64>, Mat) {
    let n = h.r;
    let mut a = h.clone();
    let mut v = Mat::id(n);
    let tol = 1e-28 * a.d.iter().map(|x| x.norm2()).sum::<f64>().max(1e-300);
    for _ in 0..80 {
        let off: f64 = (0..n).map(|i| (0..n).filter(|&j| j != i).map(|j| a.at(i, j).norm2()).sum::<f64>()).sum();
        if off <= tol { break; }
        for p in 0..n {
            for q in p + 1..n {
                let b = a.at(p, q);
                if b.norm2() <= tol / (n * n) as f64 { continue; }
                let j = jacobi_rotation(a.at(p, p).re, b, a.at(q, q).re);
                rotate_cols(&mut a, p, q, &j);
                for k in 0..n {
                    let (x, y) = (a.at(p, k), a.at(q, k));
                    a.set(p, k, j[0].conj() * x + j[2].conj() * y);
                    a.set(q, k, j[1].conj() * x + j[3].conj() * y);
                }
                rotate_cols(&mut v, p, q, &j);
            }
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&x, &y| a.at(x, x).re.total_cmp(&a.at(y, y).re));
    let vals = order.iter().map(|&i| a.at(i, i).re).collect();
    let mut vecs = Mat::zeros(n, n);
    for (col, &i) in order.iter().enumerate() { for r in 0..n { vecs.set(r, col, v.at(r, i)); } }
    (vals, vecs)
}

/// One-sided Jacobi SVD: A = U diag(s) V†, singular values descending, k = min(rows, cols).
pub fn svd(a: &Mat) -> (Mat, Vec<f64>, Mat) {
    if a.r < a.c {
        let (u, s, v) = svd(&a.dag());
        return (v, s, u);
    }
    let (m, n) = (a.r, a.c);
    let mut w = a.clone();
    let mut v = Mat::id(n);
    // a column below rounding error of the whole matrix counts as zero; rotating it never settles
    let floor = 1e-32 * a.d.iter().map(|x| x.norm2()).sum::<f64>();
    for _ in 0..80 {
        let mut rotated = false;
        for p in 0..n {
            for q in p + 1..n {
                let (mut al, mut be, mut ga) = (0.0, 0.0, ZERO);
                for k in 0..m {
                    let (x, y) = (w.at(k, p), w.at(k, q));
                    al += x.norm2();
                    be += y.norm2();
                    ga += x.conj() * y;
                }
                if ga.abs() <= 1e-15 * (al * be).sqrt() || ga.abs() < 1e-300 || al.min(be) <= floor { continue; }
                rotated = true;
                let j = jacobi_rotation(al, ga, be);
                rotate_cols(&mut w, p, q, &j);
                rotate_cols(&mut v, p, q, &j);
            }
        }
        if !rotated { break; }
    }
    let norms: Vec<f64> = (0..n).map(|j| (0..m).map(|k| w.at(k, j).norm2()).sum::<f64>().sqrt()).collect();
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&x, &y| norms[y].total_cmp(&norms[x]));
    let mut u = Mat::zeros(m, n);
    let mut vs = Mat::zeros(n, n);
    let s: Vec<f64> = order.iter().map(|&i| norms[i]).collect();
    for (col, &i) in order.iter().enumerate() {
        if norms[i] > 1e-300 { for k in 0..m { u.set(k, col, w.at(k, i).scale(1.0 / norms[i])); } }
        for k in 0..n { vs.set(k, col, v.at(k, i)); }
    }
    (u, s, vs)
}

/// exp(A) by scaling and squaring.
pub fn expm(a: &Mat) -> Mat {
    let n = a.r;
    let norm = (0..n).map(|i| (0..n).map(|j| a.at(i, j).abs()).sum::<f64>()).fold(0.0, f64::max);
    let squarings = if norm > 0.5 { (norm / 0.5).log2().ceil() as i32 } else { 0 };
    let x = a.scale(c(0.5f64.powi(squarings), 0.0));
    let mut term = Mat::id(n);
    let mut sum = Mat::id(n);
    for k in 1..=18 {
        term = term.mul(&x).scale(c(1.0 / k as f64, 0.0));
        sum = sum.add(&term);
    }
    for _ in 0..squarings { sum = sum.mul(&sum); }
    sum
}

/// Function of a Hermitian matrix through its spectrum.
pub fn herm_fn(h: &Mat, f: impl Fn(f64) -> C) -> Mat {
    let (vals, v) = eigh(h);
    let mut d = Mat::zeros(h.r, h.r);
    for (i, &l) in vals.iter().enumerate() { d.set(i, i, f(l)); }
    v.mul(&d).mul(&v.dag())
}

/// Solve A x = b with partial pivoting.
pub fn solve(a: &Mat, b: &[C]) -> Option<Vec<C>> {
    let n = a.r;
    let mut m = a.clone();
    let mut x = b.to_vec();
    for col in 0..n {
        let piv = (col..n).max_by(|&i, &j| m.at(i, col).abs().total_cmp(&m.at(j, col).abs()))?;
        if m.at(piv, col).abs() < 1e-12 { return None; }
        for j in 0..n { m.d.swap(col * n + j, piv * n + j); }
        x.swap(col, piv);
        let inv = m.at(col, col).inv();
        for i in col + 1..n {
            let f = m.at(i, col) * inv;
            if f.is_zero(0.0) { continue; }
            for j in col..n { let v = m.at(i, j) - f * m.at(col, j); m.set(i, j, v); }
            x[i] = x[i] - f * x[col];
        }
    }
    for i in (0..n).rev() {
        for j in i + 1..n { x[i] = x[i] - m.at(i, j) * x[j]; }
        x[i] = x[i] * m.at(i, i).inv();
    }
    Some(x)
}

pub fn dot(a: &[C], b: &[C]) -> C { a.iter().zip(b).fold(ZERO, |s, (&x, &y)| s + x.conj() * y) }
pub fn norm(a: &[C]) -> f64 { a.iter().map(|x| x.norm2()).sum::<f64>().sqrt() }
pub fn normalize(a: &mut [C]) { let n = norm(a); if n > 0.0 { a.iter_mut().for_each(|x| *x = x.scale(1.0 / n)); } }
pub fn outer(a: &[C], b: &[C]) -> Mat {
    let mut m = Mat::zeros(a.len(), b.len());
    for i in 0..a.len() { for j in 0..b.len() { m.set(i, j, a[i] * b[j].conj()); } }
    m
}

/// xoshiro256** seeded through splitmix64: reproducible across machines.
#[derive(Clone)]
pub struct Rng([u64; 4]);

impl Rng {
    pub fn new(seed: u64) -> Rng {
        let mut s = seed;
        let mut next = || {
            s = s.wrapping_add(0x9E3779B97F4A7C15);
            let mut z = s;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
            z ^ (z >> 31)
        };
        Rng([next(), next(), next(), next()])
    }
    pub fn u64(&mut self) -> u64 {
        let s = &mut self.0;
        let out = s[1].wrapping_mul(5).rotate_left(7).wrapping_mul(9);
        let t = s[1] << 17;
        s[2] ^= s[0];
        s[3] ^= s[1];
        s[1] ^= s[2];
        s[0] ^= s[3];
        s[2] ^= t;
        s[3] = s[3].rotate_left(45);
        out
    }
    pub fn f64(&mut self) -> f64 { (self.u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64) }
    pub fn below(&mut self, n: usize) -> usize { (self.f64() * n as f64) as usize % n.max(1) }
    pub fn chance(&mut self, p: f64) -> bool { self.f64() < p }
    pub fn range(&mut self, lo: f64, hi: f64) -> f64 { lo + (hi - lo) * self.f64() }
    pub fn normal(&mut self) -> f64 {
        let (u, v) = (self.f64().max(1e-300), self.f64());
        (-2.0 * u.ln()).sqrt() * (std::f64::consts::TAU * v).cos()
    }
}

pub fn sha256(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for block in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 { w[i] = u32::from_be_bytes([block[4 * i], block[4 * i + 1], block[4 * i + 2], block[4 * i + 3]]); }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let mut v = h;
        for i in 0..64 {
            let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
            let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
            let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
            let maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            let t2 = s0.wrapping_add(maj);
            v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
        }
        for i in 0..8 { h[i] = h[i].wrapping_add(v[i]); }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn random_herm(n: usize, seed: u64) -> Mat {
        let mut r = Rng::new(seed);
        let m = Mat::new(n, n, (0..n * n).map(|_| c(r.normal(), r.normal())).collect());
        m.add(&m.dag())
    }
    #[test]
    fn eigh_reconstructs() {
        let h = random_herm(8, 1);
        let back = herm_fn(&h, |l| c(l, 0.0));
        assert!(back.max_diff(&h) < 1e-10);
        assert!(eigh(&h).1.is_unitary(1e-10));
    }
    #[test]
    fn svd_reconstructs() {
        let mut r = Rng::new(2);
        for (m, n) in [(6, 4), (3, 7), (5, 5)] {
            let a = Mat::new(m, n, (0..m * n).map(|_| c(r.normal(), r.normal())).collect());
            let (u, s, v) = svd(&a);
            let mut d = Mat::zeros(s.len(), s.len());
            for i in 0..s.len() { d.set(i, i, c(s[i], 0.0)); }
            assert!(u.mul(&d).mul(&v.dag()).max_diff(&a) < 1e-10);
        }
    }
    #[test]
    fn expm_matches_spectrum() {
        let h = random_herm(6, 3);
        let a = expm(&h.scale(c(0.0, -0.7)));
        let b = herm_fn(&h, |l| C::expi(-0.7 * l));
        assert!(a.max_diff(&b) < 1e-9);
    }
    #[test]
    fn sha256_known_answer() {
        assert_eq!(sha256(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
