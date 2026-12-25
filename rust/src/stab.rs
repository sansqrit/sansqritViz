//! Aaronson–Gottesman stabilizer tableau, bit-packed: thousands of qubits for Clifford circuits.
use crate::circuit::{Circuit, Gate};
use crate::json::R;
use crate::num::Rng;
use std::f64::consts::FRAC_PI_2;

#[derive(Clone, PartialEq, Debug)]
pub struct Row { pub x: Vec<u64>, pub z: Vec<u64>, pub r: u8 }

#[derive(Clone, PartialEq, Debug)]
pub struct Tableau { pub n: usize, pub rows: Vec<Row> }

#[inline]
pub fn bit(v: &[u64], q: usize) -> u64 { v[q >> 6] >> (q & 63) & 1 }
#[inline]
pub fn flip(v: &mut [u64], q: usize, b: u64) { v[q >> 6] ^= b << (q & 63); }

/// Multiply Pauli row `src` into `dst`, tracking the sign.
pub fn rowmul(dst: &mut Row, src: &Row) {
    let mut sum: i64 = 2 * (dst.r as i64 + src.r as i64);
    for w in 0..dst.x.len() {
        let (x1, z1, x2, z2) = (src.x[w], src.z[w], dst.x[w], dst.z[w]);
        let pos = (x1 & z1 & z2 & !x2) | (x1 & !z1 & z2 & x2) | (!x1 & z1 & x2 & !z2);
        let neg = (x1 & z1 & x2 & !z2) | (x1 & !z1 & z2 & !x2) | (!x1 & z1 & x2 & z2);
        sum += pos.count_ones() as i64 - neg.count_ones() as i64;
        dst.x[w] ^= x1;
        dst.z[w] ^= z1;
    }
    dst.r = u8::from(sum.rem_euclid(4) >= 2);
}

pub fn anticommutes(a: &Row, b: &Row) -> bool {
    (0..a.x.len()).map(|w| (a.x[w] & b.z[w]).count_ones() + (a.z[w] & b.x[w]).count_ones()).sum::<u32>() % 2 == 1
}

impl Tableau {
    pub fn words(n: usize) -> usize { n.div_ceil(64) }
    pub fn blank(n: usize) -> Row { Row { x: vec![0; Self::words(n)], z: vec![0; Self::words(n)], r: 0 } }
    /// |0…0⟩: destabilizers X_i, stabilizers Z_i.
    pub fn new(n: usize) -> Tableau {
        let mut rows = vec![Self::blank(n); 2 * n];
        for i in 0..n { flip(&mut rows[i].x, i, 1); flip(&mut rows[n + i].z, i, 1); }
        Tableau { n, rows }
    }
    pub fn h(&mut self, a: usize) {
        for row in &mut self.rows {
            let (x, z) = (bit(&row.x, a), bit(&row.z, a));
            row.r ^= (x & z) as u8;
            flip(&mut row.x, a, x ^ z);
            flip(&mut row.z, a, x ^ z);
        }
    }
    pub fn s(&mut self, a: usize) {
        for row in &mut self.rows {
            let (x, z) = (bit(&row.x, a), bit(&row.z, a));
            row.r ^= (x & z) as u8;
            flip(&mut row.z, a, x);
        }
    }
    pub fn pauli(&mut self, a: usize, px: bool, pz: bool) {
        for row in &mut self.rows {
            let mut s = 0;
            if px { s ^= bit(&row.z, a); }
            if pz { s ^= bit(&row.x, a); }
            row.r ^= s as u8;
        }
    }
    pub fn cx(&mut self, a: usize, b: usize) {
        for row in &mut self.rows {
            let (xa, za, xb, zb) = (bit(&row.x, a), bit(&row.z, a), bit(&row.x, b), bit(&row.z, b));
            row.r ^= (xa & zb & (xb ^ za ^ 1)) as u8;
            flip(&mut row.x, b, xa);
            flip(&mut row.z, a, zb);
        }
    }
    pub fn apply(&mut self, g: &Gate) -> R<()> {
        let q = &g.qubits;
        let quarter = |t: f64| -> R<usize> {
            let k = t / FRAC_PI_2;
            if (k - k.round()).abs() > 1e-9 { return Err(format!("'{}' with angle {t} is not Clifford", g.name)); }
            Ok(k.round().rem_euclid(4.0) as usize)
        };
        match g.name.as_str() {
            "id" | "barrier" | "delay" => {}
            "x" => self.pauli(q[0], true, false),
            "y" => self.pauli(q[0], true, true),
            "z" => self.pauli(q[0], false, true),
            "h" => self.h(q[0]),
            "s" => self.s(q[0]),
            "sdg" => for _ in 0..3 { self.s(q[0]) },
            "sx" => { self.h(q[0]); self.s(q[0]); self.h(q[0]); }
            "sxdg" => { self.h(q[0]); for _ in 0..3 { self.s(q[0]) } self.h(q[0]); }
            "rz" | "p" => for _ in 0..quarter(g.params[0])? { self.s(q[0]) },
            "rx" => { let k = quarter(g.params[0])?; self.h(q[0]); for _ in 0..k { self.s(q[0]) } self.h(q[0]); }
            "ry" => match quarter(g.params[0])? {
                1 => { self.pauli(q[0], false, true); self.h(q[0]); }
                2 => self.pauli(q[0], true, true),
                3 => { self.h(q[0]); self.pauli(q[0], false, true); }
                _ => {}
            },
            "cx" => self.cx(q[0], q[1]),
            "mcx" if q.len() == 2 => self.cx(q[0], q[1]),
            "cz" => { self.h(q[1]); self.cx(q[0], q[1]); self.h(q[1]); }
            "cy" => { for _ in 0..3 { self.s(q[1]) } self.cx(q[0], q[1]); self.s(q[1]); }
            "swap" => { self.cx(q[0], q[1]); self.cx(q[1], q[0]); self.cx(q[0], q[1]); }
            other => return Err(format!("'{other}' is not a Clifford gate; the stabilizer method cannot run this circuit")),
        }
        Ok(())
    }
    /// Z measurement. Returns (outcome, was_random).
    pub fn measure(&mut self, a: usize, rng: &mut Rng) -> (u8, bool) {
        let n = self.n;
        if let Some(p) = (n..2 * n).find(|&i| bit(&self.rows[i].x, a) == 1) {
            let src = self.rows[p].clone();
            for i in 0..2 * n {
                if i != p && bit(&self.rows[i].x, a) == 1 { rowmul(&mut self.rows[i], &src); }
            }
            self.rows[p - n] = src;
            let mut row = Self::blank(n);
            flip(&mut row.z, a, 1);
            row.r = (rng.u64() & 1) as u8;
            let out = row.r;
            self.rows[p] = row;
            (out, true)
        } else {
            let mut acc = Self::blank(n);
            for i in 0..n {
                if bit(&self.rows[i].x, a) == 1 { rowmul(&mut acc, &self.rows[i + n]); }
            }
            (acc.r, false)
        }
    }
    /// ⟨P⟩ ∈ {−1, 0, +1} for a Pauli row.
    pub fn expect(&self, p: &Row) -> i8 {
        let n = self.n;
        if (n..2 * n).any(|i| anticommutes(&self.rows[i], p)) { return 0; }
        let mut acc = Self::blank(n);
        for i in 0..n { if anticommutes(&self.rows[i], p) { rowmul(&mut acc, &self.rows[i + n]); } }
        if acc.r == p.r { 1 } else { -1 }
    }
    pub fn parse_pauli(n: usize, s: &str) -> R<Row> {
        let (sign, body) = match s.as_bytes().first() { Some(b'-') => (1, &s[1..]), Some(b'+') => (0, &s[1..]), _ => (0, s) };
        if body.len() != n { return Err(format!("Pauli word must have length {n}")); }
        let mut row = Self::blank(n);
        row.r = sign;
        for (i, ch) in body.chars().enumerate() {
            let q = n - 1 - i;
            match ch { 'I' => {} 'X' => flip(&mut row.x, q, 1), 'Z' => flip(&mut row.z, q, 1), 'Y' => { flip(&mut row.x, q, 1); flip(&mut row.z, q, 1); } _ => return Err(format!("'{ch}' is not a Pauli letter")) }
        }
        Ok(row)
    }
    pub fn word(row: &Row, n: usize) -> String {
        let mut s = String::with_capacity(n + 1);
        s.push(if row.r == 1 { '-' } else { '+' });
        for q in (0..n).rev() { s.push(match (bit(&row.x, q), bit(&row.z, q)) { (0, 0) => 'I', (1, 0) => 'X', (0, 1) => 'Z', _ => 'Y' }); }
        s
    }
    /// Entanglement entropy (in bits) of qubits [0, cut) from the GF(2) rank of the restricted stabilizers.
    pub fn entropy(&self, cut: usize) -> usize {
        let n = self.n;
        let mut vecs: Vec<Vec<u64>> = (n..2 * n).map(|i| {
            let mut v = vec![0u64; Self::words(2 * cut.max(1))];
            for q in 0..cut { flip(&mut v, 2 * q, bit(&self.rows[i].x, q)); flip(&mut v, 2 * q + 1, bit(&self.rows[i].z, q)); }
            v
        }).collect();
        gf2_rank(&mut vecs, 2 * cut) - cut
    }
}

pub fn gf2_rank(rows: &mut [Vec<u64>], bits: usize) -> usize {
    let mut rank = 0;
    for b in 0..bits {
        let Some(p) = (rank..rows.len()).find(|&i| bit(&rows[i], b) == 1) else { continue };
        rows.swap(rank, p);
        let src = rows[rank].clone();
        for i in rank + 1..rows.len() {
            if bit(&rows[i], b) == 1 { for (d, s) in rows[i].iter_mut().zip(&src) { *d ^= s; } }
        }
        rank += 1;
    }
    rank
}

/// Run a Clifford circuit once, honouring measurement, reset and classical control.
pub fn run(circ: &Circuit, rng: &mut Rng) -> R<(Tableau, Vec<u8>)> {
    let mut t = Tableau::new(circ.n);
    let mut bits = vec![0u8; circ.ncl];
    for g in &circ.ops {
        if let Some((bs, v)) = &g.cond {
            let val = bs.iter().enumerate().fold(0u64, |a, (i, &b)| a | (bits[b] as u64) << i);
            if val != *v { continue; }
        }
        match g.name.as_str() {
            "measure" => bits[g.clbits[0]] = t.measure(g.qubits[0], rng).0,
            "reset" => { if t.measure(g.qubits[0], rng).0 == 1 { t.pauli(g.qubits[0], true, false); } }
            _ => t.apply(g)?,
        }
    }
    Ok((t, bits))
}
