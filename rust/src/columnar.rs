//! Column files: Parquet writing and reading, Arrow IPC reading, precise research reports and a
//! catalog of wide sparse terms. Only the requested columns are read from disk.
use crate::json::{J, R};
use crate::num::Rng;
use crate::{obj, Op};
use std::io::{Read, Seek, SeekFrom};

pub fn b64(d: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(d.len().div_ceil(3) * 4);
    for ch in d.chunks(3) {
        let v = u32::from(ch[0]) << 16 | u32::from(*ch.get(1).unwrap_or(&0)) << 8 | u32::from(*ch.get(2).unwrap_or(&0));
        for k in 0..4 { s.push(if k <= ch.len() { T[(v >> (18 - 6 * k) & 63) as usize] as char } else { '=' }); }
    }
    s
}

// ── Thrift compact protocol ─────────────────────────────────────────────────
#[derive(Default)]
struct Out { b: Vec<u8>, last: Vec<i16> }
impl Out {
    fn var(&mut self, mut v: u64) { while v > 127 { self.b.push(v as u8 | 128); v >>= 7; } self.b.push(v as u8); }
    fn zig(&mut self, v: i64) { self.var((v << 1 ^ v >> 63) as u64); }
    fn field(&mut self, id: i16, ty: u8) { let l = self.last.last_mut().expect("inside a struct"); let d = id - *l; *l = id; self.b.push((d as u8) << 4 | ty); }
    fn open(&mut self) { self.last.push(0); }
    fn close(&mut self) { self.last.pop(); self.b.push(0); }
    fn int(&mut self, id: i16, v: i64, wide: bool) { self.field(id, if wide { 6 } else { 5 }); self.zig(v); }
    fn bytes(&mut self, v: &[u8]) { self.var(v.len() as u64); self.b.extend_from_slice(v); }
    fn text(&mut self, id: i16, v: &str) { self.field(id, 8); self.bytes(v.as_bytes()); }
    fn list(&mut self, id: i16, n: usize, ty: u8) { self.field(id, 9); if n < 15 { self.b.push((n as u8) << 4 | ty); } else { self.b.push(0xF0 | ty); self.var(n as u64); } }
}
#[derive(Debug, Clone)]
enum T { I(i64), B(Vec<u8>), L(Vec<T>), S(Vec<(i16, T)>), Flag(bool) }
impl T {
    fn at(&self, id: i16) -> Option<&T> { if let T::S(f) = self { f.iter().find(|x| x.0 == id).map(|x| &x.1) } else { None } }
    fn i(&self, id: i16) -> Option<i64> { if let Some(T::I(v)) = self.at(id) { Some(*v) } else { None } }
    fn l(&self, id: i16) -> &[T] { if let Some(T::L(v)) = self.at(id) { v } else { &[] } }
    fn txt(&self, id: i16) -> String { if let Some(T::B(v)) = self.at(id) { String::from_utf8_lossy(v).into() } else { String::new() } }
}
struct In<'a> { b: &'a [u8], p: usize }
impl In<'_> {
    fn byte(&mut self) -> R<u8> { let v = *self.b.get(self.p).ok_or("truncated metadata")?; self.p += 1; Ok(v) }
    fn var(&mut self) -> R<u64> { let (mut v, mut s) = (0u64, 0); loop { let x = self.byte()?; if s > 63 { return Err("bad varint".into()); } v |= u64::from(x & 127) << s; if x < 128 { return Ok(v); } s += 7; } }
    fn zig(&mut self) -> R<i64> { let v = self.var()?; Ok((v >> 1) as i64 ^ -((v & 1) as i64)) }
    fn value(&mut self, ty: u8, depth: usize) -> R<T> {
        if depth > 16 { return Err("metadata is nested too deeply".into()); }
        Ok(match ty {
            1 => T::Flag(true), 2 => T::Flag(false), 3 => T::I(i64::from(self.byte()? as i8)), 4..=6 => T::I(self.zig()?),
            7 => { self.p += 8; T::I(0) }
            8 => { let n = self.var()? as usize; let v = self.b.get(self.p..self.p.saturating_add(n)).ok_or("truncated metadata")?.to_vec(); self.p += n; T::B(v) }
            9 | 10 => { let h = self.byte()?; let n = if h >> 4 == 15 { self.var()? as usize } else { (h >> 4) as usize }; if n > self.b.len() { return Err("bad list length".into()); } let mut v = vec![]; for _ in 0..n { v.push(if h & 15 < 3 { T::Flag(self.byte()? == 1) } else { self.value(h & 15, depth + 1)? }); } T::L(v) }
            12 => { let (mut f, mut id) = (vec![], 0i16); loop { let h = self.byte()?; if h == 0 { break; } id = if h >> 4 == 0 { self.zig()? as i16 } else { id + i16::from(h >> 4) }; f.push((id, self.value(h & 15, depth + 1)?)); } T::S(f) }
            _ => return Err("unsupported metadata type".into()),
        })
    }
}

// ── writer ──────────────────────────────────────────────────────────────────
#[derive(Clone, Debug, PartialEq)]
pub enum Col { Bool(Vec<Option<bool>>), Int(Vec<Option<i64>>), F64(Vec<Option<f64>>), Text(Vec<Option<String>>), Fixed(usize, Vec<Option<Vec<u8>>>) }
impl Col {
    pub fn len(&self) -> usize { match self { Col::Bool(v) => v.len(), Col::Int(v) => v.len(), Col::F64(v) => v.len(), Col::Text(v) => v.len(), Col::Fixed(_, v) => v.len() } }
    pub fn is_empty(&self) -> bool { self.len() == 0 }
    /// Column type from JSON values; mixed columns are refused instead of being coerced.
    pub fn of(name: &str, v: &[&J]) -> R<Col> {
        let real: Vec<&&J> = v.iter().filter(|x| !matches!(x, J::Null)).collect();
        let bad = || format!("column '{name}' mixes types; convert it first");
        Ok(if real.iter().all(|x| matches!(x, J::Num(_))) {
            if real.iter().all(|x| x.as_f64().is_some_and(|f| f.fract() == 0.0 && f.abs() < 9e15 && !(f == 0.0 && f.is_sign_negative()))) { Col::Int(v.iter().map(|x| x.as_f64().map(|f| f as i64)).collect()) } else { Col::F64(v.iter().map(|x| x.as_f64()).collect()) }
        } else if real.iter().all(|x| matches!(x, J::Str(_))) { Col::Text(v.iter().map(|x| x.as_str().map(String::from)).collect()) }
        else if real.iter().all(|x| matches!(x, J::Bool(_))) { Col::Bool(v.iter().map(|x| if let J::Bool(b) = x { Some(*b) } else { None }).collect()) }
        else { return Err(bad()); })
    }
    fn json(&self, i: usize) -> J {
        match self {
            Col::Bool(v) => J::from(v[i]), Col::Text(v) => J::from(v[i].clone()), Col::Fixed(_, v) => J::from(v[i].as_ref().map(|b| crate::matrix::hex(b))),
            Col::Int(v) => match v[i] { Some(x) if x.unsigned_abs() >= 1 << 53 => J::from(x.to_string()), x => J::from(x) },
            Col::F64(v) => match v[i] { Some(x) if !x.is_finite() => J::from(x.to_string()), x => J::from(x) },
        }
    }
    fn kind(&self) -> &'static str { match self { Col::Bool(_) => "boolean", Col::Int(_) => "int64", Col::F64(_) => "double", Col::Text(_) => "text", Col::Fixed(..) => "fixed binary" } }
    fn present(&self, i: usize) -> bool { match self { Col::Bool(v) => v[i].is_some(), Col::Int(v) => v[i].is_some(), Col::F64(v) => v[i].is_some(), Col::Text(v) => v[i].is_some(), Col::Fixed(_, v) => v[i].is_some() } }
    fn append(&mut self, o: Col) -> R<()> { match (self, o) { (Col::Bool(a), Col::Bool(b)) => a.extend(b), (Col::Int(a), Col::Int(b)) => a.extend(b), (Col::F64(a), Col::F64(b)) => a.extend(b), (Col::Text(a), Col::Text(b)) => a.extend(b), (Col::Fixed(n, a), Col::Fixed(m, b)) if *n == m => a.extend(b), _ => return Err("row groups disagree about a column type".into()) } Ok(()) }
    fn plain(&self, r: std::ops::Range<usize>) -> Vec<u8> {
        let mut o = vec![];
        match self {
            Col::Bool(v) => { let bits: Vec<bool> = v[r].iter().flatten().copied().collect(); for ch in bits.chunks(8) { o.push(ch.iter().enumerate().map(|(i, &b)| u8::from(b) << i).sum()); } }
            Col::Int(v) => for x in v[r].iter().flatten() { o.extend(x.to_le_bytes()); },
            Col::F64(v) => for x in v[r].iter().flatten() { o.extend(x.to_le_bytes()); },
            Col::Text(v) => for x in v[r].iter().flatten() { o.extend((x.len() as u32).to_le_bytes()); o.extend(x.as_bytes()); },
            Col::Fixed(_, v) => for x in v[r].iter().flatten() { o.extend(x); },
        }
        o
    }
}

pub fn write_parquet(cols: &[(String, Col)], group: usize, meta: &[(&str, &str)]) -> R<Vec<u8>> {
    let rows = cols.first().map_or(0, |c| c.1.len());
    if cols.is_empty() || cols.iter().any(|c| c.1.len() != rows) { return Err("columns must exist and have equal lengths".into()); }
    let mut f = b"PAR1".to_vec();
    let mut groups = vec![];
    let mut start = 0;
    while start < rows || (rows == 0 && groups.is_empty()) {
        let end = (start + group.max(1)).min(rows);
        let mut chunks = vec![];
        for (_, c) in cols {
            // definition levels: one bit per row, bit-packed in groups of eight
            let mut levels = Out::default();
            levels.var(((end - start).div_ceil(8) as u64) << 1 | 1);
            for r in (start..end).step_by(8) { levels.b.push((r..end.min(r + 8)).enumerate().map(|(k, i)| u8::from(c.present(i)) << k).sum()); }
            let mut page = (levels.b.len() as u32).to_le_bytes().to_vec();
            page.extend(&levels.b);
            page.extend(c.plain(start..end));
            let mut h = Out::default();
            h.open(); h.int(1, 0, false); h.int(2, page.len() as i64, false); h.int(3, page.len() as i64, false);
            h.field(5, 12); h.open(); h.int(1, (end - start) as i64, false); h.int(2, 0, false); h.int(3, 3, false); h.int(4, 3, false); h.close(); h.close();
            chunks.push((f.len(), h.b.len() + page.len()));
            f.extend(h.b); f.extend(page);
        }
        groups.push((end - start, chunks));
        start = end;
        if rows == 0 { break; }
    }
    let ty = |c: &Col| match c { Col::Bool(_) => 0, Col::Int(_) => 2, Col::F64(_) => 5, Col::Text(_) => 6, Col::Fixed(..) => 7 };
    let mut m = Out::default();
    m.open(); m.int(1, 1, false); m.list(2, cols.len() + 1, 12);
    m.open(); m.text(4, "schema"); m.int(5, cols.len() as i64, false); m.close();
    for (n, c) in cols { m.open(); m.int(1, ty(c), false); if let Col::Fixed(w, _) = c { m.int(2, *w as i64, false); } m.int(3, 1, false); m.text(4, n); if matches!(c, Col::Text(_)) { m.int(6, 0, false); } m.close(); }
    m.int(3, rows as i64, true); m.list(4, groups.len(), 12);
    for (n, chunks) in &groups {
        m.open(); m.list(1, cols.len(), 12);
        for ((name, c), (at, size)) in cols.iter().zip(chunks) {
            m.open(); m.int(2, *at as i64, true); m.field(3, 12); m.open(); m.int(1, ty(c), false); m.list(2, 2, 5); m.zig(0); m.zig(3); m.list(3, 1, 8); m.bytes(name.as_bytes());
            m.int(4, 0, false); m.int(5, *n as i64, true); m.int(6, *size as i64, true); m.int(7, *size as i64, true); m.int(9, *at as i64, true); m.close(); m.close();
        }
        m.int(2, chunks.iter().map(|c| c.1 as i64).sum(), true); m.int(3, *n as i64, true); m.close();
    }
    if !meta.is_empty() { m.list(5, meta.len(), 12); for (k, v) in meta { m.open(); m.text(1, k); m.text(2, v); m.close(); } }
    m.text(6, "sqv-engine"); m.close();
    let n = m.b.len() as u32;
    f.extend(m.b); f.extend(n.to_le_bytes()); f.extend(b"PAR1");
    Ok(f)
}

// ── reader ──────────────────────────────────────────────────────────────────
/// A byte source that counts what was actually read.
pub enum Source { Memory(Vec<u8>, usize), File(std::fs::File, usize, usize) }
impl Source {
    fn len(&self) -> usize { match self { Source::Memory(b, _) => b.len(), Source::File(_, n, _) => *n } }
    fn touched(&self) -> usize { match self { Source::Memory(_, t) => *t, Source::File(_, _, t) => *t } }
    fn read(&mut self, at: usize, n: usize) -> R<Vec<u8>> {
        if at.checked_add(n).is_none_or(|e| e > self.len()) { return Err("the file is truncated or its offsets are wrong".into()); }
        match self {
            Source::Memory(b, t) => { *t += n; Ok(b[at..at + n].to_vec()) }
            Source::File(f, _, t) => { *t += n; let mut b = vec![0; n]; f.seek(SeekFrom::Start(at as u64)).and_then(|_| f.read_exact(&mut b)).map_err(|e| e.to_string())?; Ok(b) }
        }
    }
}

pub fn snappy(d: &[u8], limit: usize) -> R<Vec<u8>> {
    let mut i = In { b: d, p: 0 };
    let n = i.var()? as usize;
    if n > limit { return Err("a page expands past the size limit".into()); }
    let mut o: Vec<u8> = Vec::with_capacity(n);
    while i.p < d.len() {
        let tag = i.byte()?;
        let (len, back) = match tag & 3 {
            0 => {
                let mut l = (tag >> 2) as usize;
                if l >= 60 { let k = l - 59; l = 0; for s in 0..k { l |= (i.byte()? as usize) << (8 * s); } }
                o.extend(d.get(i.p..i.p + l + 1).ok_or("bad compressed page")?); i.p += l + 1; continue;
            }
            1 => ((tag >> 2 & 7) as usize + 4, (tag as usize >> 5) << 8 | i.byte()? as usize),
            2 => { let a = i.byte()? as usize; ((tag >> 2) as usize + 1, a | (i.byte()? as usize) << 8) }
            _ => { let mut a = 0; for s in 0..4 { a |= (i.byte()? as usize) << (8 * s); } ((tag >> 2) as usize + 1, a) }
        };
        if back == 0 || back > o.len() || o.len() + len > n { return Err("bad compressed page".into()); }
        for _ in 0..len { o.push(o[o.len() - back]); }
    }
    if o.len() != n { return Err("bad compressed page".into()); }
    Ok(o)
}
fn unpack(codec: i64, d: &[u8], limit: usize) -> R<Vec<u8>> {
    match codec {
        0 => Ok(d.to_vec()), 1 => snappy(d, limit),
        2 if d.len() > 18 && d[..2] == [0x1f, 0x8b] && d[3] == 0 => crate::engineering::inflate(&d[10..], limit),
        c => Err(format!("compression codec {} is not supported; write the file with none, snappy or gzip", ["none", "snappy", "gzip", "lzo", "brotli", "lz4", "zstd", "lz4_raw"].get(c as usize).unwrap_or(&"unknown"))),
    }
}
/// RLE / bit-packed hybrid.
fn hybrid(d: &[u8], width: usize, count: usize) -> R<Vec<u32>> {
    let mut i = In { b: d, p: 0 };
    let mut o = Vec::with_capacity(count);
    while o.len() < count {
        let h = i.var()? as usize;
        if h & 1 == 1 {
            let n = (h >> 1).checked_mul(8).ok_or("bad run")?;
            let from = i.p * 8;
            for k in 0..n.min(count - o.len()) { let mut v = 0; for b in 0..width { let at = from + k * width + b; v |= u32::from(*d.get(at / 8).ok_or("truncated levels")? >> (at % 8) & 1) << b; } o.push(v); }
            i.p += n / 8 * width;
        } else {
            let mut v = 0;
            for s in 0..width.div_ceil(8) { v |= u32::from(i.byte()?) << (8 * s); }
            let n = (h >> 1).min(count - o.len());
            if n == 0 { return Err("empty run".into()); }
            o.extend(std::iter::repeat_n(v, n));
        }
    }
    Ok(o)
}
/// Values without nulls, in PLAIN encoding.
fn plain(ty: i64, width: usize, d: &[u8], n: usize) -> R<Col> {
    let need = |k: usize| -> R<()> { if d.len() < n * k { Err("truncated values".into()) } else { Ok(()) } };
    let eight = |c: &[u8]| -> [u8; 8] { c.try_into().unwrap_or([0; 8]) };
    let four = |c: &[u8]| -> [u8; 4] { c.try_into().unwrap_or([0; 4]) };
    Ok(match ty {
        0 => { if d.len() < n.div_ceil(8) { return Err("truncated values".into()); } Col::Bool((0..n).map(|i| Some(d[i / 8] >> (i % 8) & 1 == 1)).collect()) }
        1 => { need(4)?; Col::Int(d.chunks_exact(4).take(n).map(|c| Some(i64::from(i32::from_le_bytes(four(c))))).collect()) }
        2 => { need(8)?; Col::Int(d.chunks_exact(8).take(n).map(|c| Some(i64::from_le_bytes(eight(c)))).collect()) }
        4 => { need(4)?; Col::F64(d.chunks_exact(4).take(n).map(|c| Some(f64::from(f32::from_le_bytes(four(c))))).collect()) }
        5 => { need(8)?; Col::F64(d.chunks_exact(8).take(n).map(|c| Some(f64::from_le_bytes(eight(c)))).collect()) }
        6 => { let (mut v, mut p) = (vec![], 0); for _ in 0..n { let l = u32::from_le_bytes(four(d.get(p..p + 4).ok_or("truncated text")?)) as usize; v.push(Some(String::from_utf8_lossy(d.get(p + 4..p + 4 + l).ok_or("truncated text")?).into_owned())); p += 4 + l; } Col::Text(v) }
        7 if width > 0 => { need(width)?; Col::Fixed(width, d.chunks_exact(width).take(n).map(|c| Some(c.to_vec())).collect()) }
        _ => return Err("this physical type is not supported".into()),
    })
}
fn spread(c: Col, idx: Option<&[u32]>, def: &[u32]) -> R<Col> {
    fn go<X: Clone>(v: &[Option<X>], idx: Option<&[u32]>, def: &[u32]) -> R<Vec<Option<X>>> {
        let mut k = 0;
        def.iter().map(|&d| { if d == 0 { return Ok(None); } let at = idx.map_or(k, |i| i.get(k).map_or(usize::MAX, |&x| x as usize)); k += 1; v.get(at).cloned().ok_or_else(|| "a value index is out of range".into()) }).collect()
    }
    Ok(match c { Col::Bool(v) => Col::Bool(go(&v, idx, def)?), Col::Int(v) => Col::Int(go(&v, idx, def)?), Col::F64(v) => Col::F64(go(&v, idx, def)?), Col::Text(v) => Col::Text(go(&v, idx, def)?), Col::Fixed(w, v) => Col::Fixed(w, go(&v, idx, def)?) })
}

pub struct Loaded { pub names: Vec<String>, pub cols: Vec<(String, Col)>, pub rows: usize, pub metadata: Vec<(String, String)> }
pub fn read_parquet(s: &mut Source, want: Option<&[String]>, max_rows: usize) -> R<Loaded> {
    const LIMIT: usize = 256 << 20;
    let n = s.len();
    if n < 12 { return Err("not a Parquet file".into()); }
    let tail = s.read(n - 8, 8)?;
    if &tail[4..] != b"PAR1" { return Err("not a Parquet file".into()); }
    let m = u32::from_le_bytes([tail[0], tail[1], tail[2], tail[3]]) as usize;
    if m + 12 > n { return Err("bad footer length".into()); }
    let footer = s.read(n - 8 - m, m)?;
    let meta = In { b: &footer, p: 0 }.value(12, 0)?;
    let schema = meta.l(2);
    if schema.len() < 2 || schema[1..].iter().any(|e| e.i(5).unwrap_or(0) > 0 || e.i(3) == Some(2)) { return Err("nested or repeated columns are not supported".into()); }
    let names: Vec<String> = schema[1..].iter().map(|e| e.txt(4)).collect();
    let pick: Vec<usize> = match want { None => (0..names.len()).collect(), Some(w) => w.iter().map(|x| names.iter().position(|n| n == x).ok_or_else(|| format!("no column '{x}'; the file has {}", names.join(", ")))).collect::<R<_>>()? };
    let mut cols: Vec<(String, Option<Col>)> = pick.iter().map(|&i| (names[i].clone(), None)).collect();
    let mut rows = 0;
    for g in meta.l(4) {
        if rows >= max_rows { break; }
        for (slot, &ci) in pick.iter().enumerate() {
            let e = &schema[1 + ci];
            let c = g.l(1).get(ci).and_then(|c| c.at(3)).ok_or("missing column metadata")?;
            let (ty, codec, total) = (c.i(1).unwrap_or(-1), c.i(4).unwrap_or(0), c.i(5).unwrap_or(0) as usize);
            let from = c.i(11).filter(|&x| x > 0).unwrap_or(i64::MAX).min(c.i(9).ok_or("missing page offset")?) as usize;
            let chunk = s.read(from, c.i(7).unwrap_or(0) as usize)?;
            let (width, optional) = (e.i(2).unwrap_or(0) as usize, e.i(3) == Some(1));
            let (mut p, mut seen, mut dict) = (0, 0, None::<Col>);
            while seen < total {
                let mut r = In { b: &chunk, p };
                let h = r.value(12, 0)?;
                let size = h.i(3).unwrap_or(0) as usize;
                let raw = chunk.get(r.p..r.p + size).ok_or("truncated page")?;
                p = r.p + size;
                match h.i(1) {
                    Some(2) => { let d = h.at(7).ok_or("bad dictionary page")?; dict = Some(plain(ty, width, &unpack(codec, raw, LIMIT)?, d.i(1).unwrap_or(0) as usize)?); }
                    Some(kind @ (0 | 3)) => {
                        let d = h.at(if kind == 0 { 5 } else { 8 }).ok_or("bad data page")?;
                        let nv = d.i(1).unwrap_or(0) as usize;
                        let enc = d.i(if kind == 0 { 2 } else { 4 }).unwrap_or(0);
                        let (def, body) = if kind == 0 {
                            let b = unpack(codec, raw, LIMIT)?;
                            if optional { let l = u32::from_le_bytes(b.get(..4).and_then(|x| x.try_into().ok()).ok_or("truncated page")?) as usize; (hybrid(b.get(4..4 + l).ok_or("truncated page")?, 1, nv)?, b[4 + l..].to_vec()) } else { (vec![1; nv], b) }
                        } else {
                            let l = d.i(5).unwrap_or(0) as usize;
                            let body = raw.get(l..).ok_or("truncated page")?;
                            let packed = !matches!(d.at(7), Some(T::Flag(false)));
                            (if optional { hybrid(&raw[..l], 1, nv)? } else { vec![1; nv] }, if packed { unpack(codec, body, LIMIT)? } else { body.to_vec() })
                        };
                        let real = def.iter().filter(|&&d| d == 1).count();
                        let part = match enc {
                            0 => spread(plain(ty, width, &body, real)?, None, &def)?,
                            2 | 8 => { let dict = dict.clone().ok_or("dictionary page missing")?; let w = *body.first().unwrap_or(&0) as usize; if w > 32 { return Err("bad dictionary width".into()); } let idx = if real == 0 { vec![] } else { hybrid(&body[1..], w, real)? }; spread(dict, Some(&idx), &def)? }
                            3 if ty == 0 => { let idx = hybrid(body.get(4..).ok_or("truncated page")?, 1, real)?; spread(Col::Bool(vec![Some(false), Some(true)]), Some(&idx), &def)? }
                            x => return Err(format!("column '{}' uses encoding {x}, which is not supported", names[ci])),
                        };
                        seen += nv;
                        match &mut cols[slot].1 { None => cols[slot].1 = Some(part), Some(c) => c.append(part)? }
                    }
                    _ => {}
                }
            }
        }
        rows += g.i(3).unwrap_or(0) as usize;
    }
    Ok(Loaded { names, cols: cols.into_iter().map(|(n, c)| (n, c.unwrap_or(Col::Text(vec![])))).collect(), rows, metadata: meta.l(5).iter().map(|k| (k.txt(1), k.txt(2))).collect() })
}

// ── Arrow IPC ───────────────────────────────────────────────────────────────
struct Fb<'a>(&'a [u8]);
impl Fb<'_> {
    fn num<const N: usize>(&self, at: usize) -> R<[u8; N]> { self.0.get(at..at.saturating_add(N)).and_then(|b| b.try_into().ok()).ok_or_else(|| "truncated Arrow metadata".into()) }
    fn u32(&self, at: usize) -> R<usize> { Ok(u32::from_le_bytes(self.num(at)?) as usize) }
    fn i64(&self, at: usize) -> R<i64> { Ok(i64::from_le_bytes(self.num(at)?)) }
    fn field(&self, table: usize, i: usize) -> R<Option<usize>> {
        let vt = (table as i64 - i64::from(i32::from_le_bytes(self.num(table)?))) as usize;
        if 4 + 2 * i >= u16::from_le_bytes(self.num(vt)?) as usize { return Ok(None); }
        let o = u16::from_le_bytes(self.num(vt + 4 + 2 * i)?) as usize;
        Ok((o > 0).then_some(table + o))
    }
    fn follow(&self, table: usize, i: usize) -> R<Option<usize>> { self.field(table, i)?.map(|a| Ok(a + self.u32(a)?)).transpose() }
    fn text(&self, at: usize) -> R<String> { let n = self.u32(at)?; Ok(String::from_utf8_lossy(self.0.get(at + 4..at + 4 + n).ok_or("truncated Arrow metadata")?).into()) }
}
#[derive(Clone, Copy, PartialEq)]
enum At { Int(usize, bool), F32, F64, Text(usize), Bool }
pub fn read_arrow(s: &mut Source, want: Option<&[String]>) -> R<Loaded> {
    let head = s.read(0, 8)?;
    let mut at = if &head[..6] == b"ARROW1" { 8 } else { 0 };
    let mut fields: Vec<(String, At)> = vec![];
    let mut cols: Vec<(String, Option<Col>)> = vec![];
    let mut rows = 0;
    while at + 8 <= s.len() {
        let h = s.read(at, 8)?;
        if h[..4] != [255; 4] { break; }
        let ml = u32::from_le_bytes([h[4], h[5], h[6], h[7]]) as usize;
        if ml == 0 { break; }
        let m = s.read(at + 8, ml)?;
        let f = Fb(&m);
        let root = f.u32(0)?;
        let kind = f.field(root, 1)?.map_or(0, |a| m[a]);
        let body_len = f.field(root, 3)?.map_or(Ok(0), |a| f.i64(a))? as usize;
        let body = at + 8 + ml;
        at = body + body_len;
        let Some(t) = f.follow(root, 2)? else { continue };
        match kind {
            1 => {
                let v = f.follow(t, 1)?.ok_or("the Arrow schema has no fields")?;
                for i in 0..f.u32(v)? {
                    let a = v + 4 + 4 * i;
                    let e = a + f.u32(a)?;
                    let name = f.follow(e, 0)?.map_or(Ok(String::new()), |a| f.text(a))?;
                    if f.field(e, 4)?.is_some() { return Err(format!("Arrow column '{name}' is dictionary-encoded, which is not supported")); }
                    let ty = f.follow(e, 3)?.unwrap_or(0);
                    let kind = match f.field(e, 2)?.map_or(0, |a| m[a]) {
                        2 => At::Int(f.field(ty, 0)?.map_or(Ok(0), |a| f.u32(a))? / 8, f.field(ty, 1)?.is_some_and(|a| m[a] != 0)),
                        3 => match f.field(ty, 0)?.map_or(0, |a| m[a]) { 1 => At::F32, 2 => At::F64, _ => return Err("half precision is not supported".into()) },
                        5 => At::Text(4), 20 => At::Text(8), 6 => At::Bool,
                        k => return Err(format!("Arrow column '{name}' has type code {k}, which is not supported")),
                    };
                    fields.push((name, kind));
                }
                let names: Vec<String> = match want { None => fields.iter().map(|f| f.0.clone()).collect(), Some(w) => w.to_vec() };
                for n in names { if !fields.iter().any(|f| f.0 == n) { return Err(format!("no column '{n}'")); } cols.push((n, None)); }
            }
            3 => {
                if f.field(t, 3)?.is_some() { return Err("compressed Arrow batches are not supported".into()); }
                let len = f.field(t, 0)?.map_or(Ok(0), |a| f.i64(a))? as usize;
                rows += len;
                let bufs = f.follow(t, 2)?.ok_or("the batch has no buffers")? + 4;
                let mut k = 0;
                for (name, ty) in &fields {
                    let mine = k;
                    k += if matches!(ty, At::Text(_)) { 3 } else { 2 };
                    let Some(slot) = cols.iter().position(|c| &c.0 == name) else { continue };
                    let mut buf = |i: usize| -> R<Vec<u8>> { let a = bufs + 16 * (mine + i); s.read(body + f.i64(a)? as usize, f.i64(a + 8)? as usize) };
                    let (valid, data) = (buf(0)?, buf(1)?);
                    let ok = |i: usize| valid.is_empty() || valid.get(i / 8).is_some_and(|b| b >> (i % 8) & 1 == 1);
                    let cell = |w: usize, i: usize| -> R<&[u8]> { data.get(i * w..i * w + w).ok_or_else(|| "truncated Arrow buffer".into()) };
                    let int = |w: usize, signed: bool, i: usize| -> R<i64> { let c = cell(w, i)?; let mut b = [if signed && c[w - 1] > 127 { 255 } else { 0 }; 8]; b[..w].copy_from_slice(c); Ok(i64::from_le_bytes(b)) };
                    let part = match *ty {
                        At::Int(w, signed) => Col::Int((0..len).map(|i| if ok(i) { int(w, signed, i).map(Some) } else { Ok(None) }).collect::<R<_>>()?),
                        At::F64 => Col::F64((0..len).map(|i| if ok(i) { Ok(Some(f64::from_bits(int(8, false, i)? as u64))) } else { Ok(None) }).collect::<R<_>>()?),
                        At::F32 => Col::F64((0..len).map(|i| if ok(i) { Ok(Some(f64::from(f32::from_bits(int(4, false, i)? as u32)))) } else { Ok(None) }).collect::<R<_>>()?),
                        At::Bool => Col::Bool((0..len).map(|i| ok(i).then(|| data.get(i / 8).is_some_and(|b| b >> (i % 8) & 1 == 1))).collect()),
                        At::Text(w) => { let bytes = buf(2)?; Col::Text((0..len).map(|i| if ok(i) { let (a, b) = (int(w, false, i)? as usize, int(w, false, i + 1)? as usize); Ok(Some(String::from_utf8_lossy(bytes.get(a..b).ok_or("truncated Arrow text")?).into_owned())) } else { Ok(None) }).collect::<R<_>>()?) }
                    };
                    match &mut cols[slot].1 { None => cols[slot].1 = Some(part), Some(c) => c.append(part)? }
                }
            }
            _ => {}
        }
    }
    if fields.is_empty() { return Err("not an Arrow IPC file".into()); }
    Ok(Loaded { names: fields.iter().map(|f| f.0.clone()).collect(), cols: cols.into_iter().map(|(n, c)| (n, c.unwrap_or(Col::Text(vec![])))).collect(), rows, metadata: vec![] })
}

// ── operations ──────────────────────────────────────────────────────────────
/// Files live in one folder of the engine's store; names cannot leave it.
fn file_path(name: &str) -> R<std::path::PathBuf> {
    if name.is_empty() || name.len() > 100 || name.starts_with('.') || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) { return Err("file names use letters, digits, '.', '-' and '_'".into()); }
    let dir = crate::matrix::store_dir().join("files");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}
fn source(a: &J) -> R<Source> {
    if a.has("file") { let f = std::fs::File::open(file_path(a.s("file")?)?).map_err(|e| e.to_string())?; let n = f.metadata().map_err(|e| e.to_string())?.len() as usize; return Ok(Source::File(f, n, 0)); }
    Ok(Source::Memory(crate::engineering::base64(a.s("base64")?)?, 0))
}
pub fn table_columns(rows: &[J]) -> R<Vec<(String, Col)>> {
    let mut names: Vec<String> = vec![];
    for r in rows { for (k, _) in r.as_obj().ok_or("each row must be an object")? { if !names.contains(k) { names.push(k.clone()); } } }
    names.into_iter().map(|n| { let v: Vec<&J> = rows.iter().map(|r| r.get(&n).unwrap_or(&J::Null)).collect(); let c = Col::of(&n, &v)?; Ok((n, c)) }).collect()
}
fn write_columns(a: &J) -> R {
    let rows = a.arr("rows")?;
    if rows.len() > 200_000 { return Err("limit is 200000 rows".into()); }
    let cols = table_columns(rows)?;
    let bytes = write_parquet(&cols, a.u_max("row_group", 50_000, 1_000_000)?, &[("provenance", a.s_or("provenance", "not stated"))])?;
    let schema: Vec<J> = cols.iter().map(|(n, c)| obj! {"name" => n.clone(), "type" => c.kind()}).collect();
    let mut out = vec![("rows".to_string(), J::from(rows.len())), ("bytes".into(), J::from(bytes.len())), ("schema".into(), J::Arr(schema)), ("sha256".into(), J::from(crate::num::sha256(&bytes)))];
    if a.has("file") { std::fs::write(file_path(a.s("file")?)?, &bytes).map_err(|e| e.to_string())?; out.push(("file".into(), J::from(a.s("file")?))); } else { out.push(("base64".into(), J::from(b64(&bytes)))); }
    Ok(J::Obj(out))
}
fn read_columns(a: &J) -> R {
    let mut s = source(a)?;
    let want: Option<Vec<String>> = if a.has("columns") { Some(a.arr("columns")?.iter().filter_map(|x| x.as_str().map(String::from)).collect()) } else { None };
    let limit = a.u_max("limit", 1000, 100_000)?;
    let head = s.read(0, 4.min(s.len()))?;
    let (format, t) = if head == b"PAR1" { ("parquet", read_parquet(&mut s, want.as_deref(), limit)?) } else { ("arrow", read_arrow(&mut s, want.as_deref())?) };
    let n = t.cols.iter().map(|c| c.1.len()).max().unwrap_or(0).min(limit);
    let rows: Vec<J> = (0..n).map(|i| J::Obj(t.cols.iter().map(|(k, c)| (k.clone(), c.json(i))).collect())).collect();
    Ok(obj! {"format" => format, "available_columns" => t.names, "schema" => J::Arr(t.cols.iter().map(|(n, c)| obj! {"name" => n.clone(), "type" => c.kind()}).collect()), "rows" => J::Arr(rows), "file_bytes" => s.len(), "bytes_read" => s.touched(),
        "metadata" => J::Obj(t.metadata.iter().filter(|m| m.0 != "ARROW:schema").map(|(k, v)| (k.clone(), J::from(v.as_str()))).collect())})
}

/// The same metrics as JSON, CSV and Parquet, each read back and compared bit for bit.
fn research_report(a: &J) -> R {
    let rows = a.arr("metrics")?;
    let title = a.s("title")?;
    let cols = table_columns(rows)?;
    if !cols.iter().any(|c| c.0 == "id") { return Err("every metric row needs an 'id'".into()); }
    let mut ids = std::collections::HashSet::new();
    for r in rows { if !ids.insert(r.get("id").map(ToString::to_string)) { return Err("metric ids must be unique".into()); } }
    let json = obj! {"kind" => "research report", "executable" => false, "title" => title, "metrics" => J::Arr(rows.to_vec())};
    let csv = crate::data::to_csv(&crate::data::Table { cols: cols.iter().map(|c| c.0.clone()).collect(), rows: (0..rows.len()).map(|i| cols.iter().map(|c| c.1.json(i)).collect()).collect() });
    let parquet = write_parquet(&cols, 10_000, &[("kind", "research report"), ("title", title)])?;
    let same = |back: &[(String, Col)]| back == cols.as_slice();
    let from_json = table_columns(J::parse(&json.to_string())?.arr("metrics")?)?;
    let t = crate::data::parse_delimited(&csv, ',')?;
    let from_csv: Vec<(String, Col)> = t.cols.iter().enumerate().map(|(k, n)| { let v: Vec<J> = t.rows.iter().map(|r| match &cols[k].1 { Col::Text(_) => match &r[k] { J::Null => J::Null, J::Str(s) if s.is_empty() => J::Null, x => J::from(x.as_str().map_or_else(|| x.to_string(), String::from)) }, _ => match &r[k] { J::Str(s) => J::parse(s).unwrap_or(J::Null), x => x.clone() } }).collect(); let refs: Vec<&J> = v.iter().collect(); Ok((n.clone(), Col::of(n, &refs)?)) }).collect::<R<_>>()?;
    let back = read_parquet(&mut Source::Memory(parquet.clone(), 0), None, usize::MAX)?;
    Ok(obj! {"json" => json.to_string(), "csv" => csv, "parquet_base64" => b64(&parquet), "round_trip" => obj! {"json" => same(&from_json), "csv" => same(&from_csv), "parquet" => same(&back.cols)}, "note" => "a report of results; it cannot be imported as a circuit"})
}

/// Sparse terms with keys up to 512 bits, stored as fixed binary with separate real and imaginary columns.
fn term_catalog(a: &J) -> R {
    let n = a.u_max("terms", 2000, 200_000)?.max(1);
    let bits = a.u_max("key_bits", 500, 512)?.max(8);
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let key = |rng: &mut Rng| -> Vec<u8> { let mut k = [0u8; 64]; for q in 0..bits { if rng.chance(0.5) { k[q / 8] |= 1 << (q % 8); } } k.to_vec() };
    let keys: Vec<Option<Vec<u8>>> = (0..n).map(|_| Some(key(&mut rng))).collect();
    let (re, im): (Vec<_>, Vec<_>) = (0..n).map(|_| (Some(rng.normal()), Some(rng.normal()))).unzip();
    let fam: Vec<Option<String>> = (0..n).map(|i| Some(["ghz", "w", "random"][i % 3].to_string())).collect();
    let cols = vec![("position".to_string(), Col::Fixed(64, keys)), ("re".into(), Col::F64(re)), ("im".into(), Col::F64(im)), ("family".into(), Col::Text(fam))];
    let file = write_parquet(&cols, 1000, &[("key_bits", &bits.to_string()), ("schema_version", "1")])?;
    let name = format!("terms-{}-{}.parquet", std::process::id(), rng.u64());
    let path = file_path(&name)?;
    std::fs::write(&path, &file).map_err(|e| e.to_string())?;
    let open = || -> R<Source> { source(&obj! {"file" => name.clone()}) };
    let timed = |want: Option<Vec<String>>| -> R<(Loaded, usize, f64)> { let mut s = open()?; let t = std::time::Instant::now(); let l = read_parquet(&mut s, want.as_deref(), usize::MAX)?; Ok((l, s.touched(), t.elapsed().as_secs_f64() * 1e3)) };
    let full = timed(None);
    let meta = timed(Some(vec!["family".into()]));
    let _ = std::fs::remove_file(&path);
    let ((full, full_bytes, full_ms), (meta, meta_bytes, meta_ms)) = (full?, meta?);
    let hits = if let Col::Text(v) = &meta.cols[0].1 { v.iter().flatten().filter(|x| *x == a.s_or("family", "ghz")).count() } else { 0 };
    Ok(obj! {"terms" => n, "key_bits" => bits, "file_bytes" => file.len(), "raw_bytes" => n * 80, "round_trip_exact" => full.cols == cols, "full_scan" => obj! {"bytes_read" => full_bytes, "ms" => full_ms}, "metadata_filter" => obj! {"matching" => hits, "bytes_read" => meta_bytes, "ms" => meta_ms}, "note" => "only stored terms are written; possible products are never enumerated"})
}

pub const OPS: &[Op] = &[
    Op { name: "write_columns", group: "Data", summary: "Write rows to a Parquet file with typed, nullable columns", run: write_columns,
        ids: "", partial: "COM-014", example: r#"{"rows":[{"id":"a","energy":-1.137,"shots":100},{"id":"b","energy":null,"shots":200}],"provenance":"example"}"# },
    Op { name: "read_columns", group: "Data", summary: "Read chosen columns of a Parquet or Arrow file without loading the rest", run: read_columns,
        ids: "DATA-004", partial: "COM-014", example: r#"{"columns":["energy"],"base64":"UEFSMRUAFSAVICwVBBUAFQYVBgAAAgAAAAMDAQAAAGEBAAAAYhUAFRwVHCwVBBUAFQYVBgAAAgAAAAMB/tR46SYx8r8VABUsFSwsFQQVABUGFQYAAAIAAAADA2QAAAAAAAAAyAAAAAAAAAAVAhlMSAZzY2hlbWEVBgAVDCUCGAJpZCUAABUKJQIYBmVuZXJneQAVBCUCGAVzaG90cwAWBBkcGTwmCBwVDBklAAYZGAJpZBUAFgQWQhZCJggAACZKHBUKGSUABhkYBmVuZXJneRUAFgQWPhY+JkoAACaIARwVBBklAAYZGAVzaG90cxUAFgQWThZOJogBAAAWzgEWBAAZHBgKcHJvdmVuYW5jZRgKbm90IHN0YXRlZAAYCnNxdi1lbmdpbmUAvgAAAFBBUjE="}"# },
    Op { name: "research_report", group: "Data", summary: "One set of metrics as JSON, CSV and Parquet, each checked by reading it back", run: research_report,
        ids: "CMP-131", partial: "", example: r#"{"title":"H2 scan","metrics":[{"id":"r-1","energy":-1.1372838344885023,"shots":1000},{"id":"r-2","energy":0.1,"shots":2000}]}"# },
    Op { name: "term_catalog", group: "Matrix storage", summary: "Store wide sparse terms in Parquet and filter by metadata without reading them", run: term_catalog,
        ids: "ME-055 V2-071 MS-029", partial: "", example: r#"{"terms":3000,"key_bits":500}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> Result<J, String> { crate::call(name, &J::parse(args).unwrap()) }
    #[test]
    fn write_columns__typed_nullable_and_mixed_refused() {
        let r = ex("write_columns");
        let back = crate::call("read_columns", &crate::obj! {"base64" => r.s("base64").unwrap()}).unwrap();
        assert_eq!(back.arr("rows").unwrap()[0].to_string(), r#"{"id":"a","energy":-1.137,"shots":100}"#);
        assert_eq!(back.arr("rows").unwrap()[1].get("energy"), Some(&J::Null));
        assert_eq!(back.get("metadata").unwrap().s("provenance").unwrap(), "example");
        assert!(call("write_columns", r#"{"rows":[{"a":1},{"a":"x"}]}"#).unwrap_err().contains("mixes types"));
        assert!(call("write_columns", r#"{"rows":[{"a":1}],"file":"../x"}"#).is_err());
    }
    #[test]
    fn read_columns__projection_reads_less() {
        let rows: Vec<J> = (0..5000).map(|i| crate::obj! {"k" => i as usize, "text" => format!("a longer value {i}"), "flag" => i % 3 == 0}).collect();
        let file = crate::call("write_columns", &crate::obj! {"rows" => J::Arr(rows), "row_group" => 700usize}).unwrap();
        let r = crate::call("read_columns", &crate::obj! {"base64" => file.s("base64").unwrap(), "columns" => vec!["flag"], "limit" => 5000usize}).unwrap();
        assert_eq!(r.arr("rows").unwrap().len(), 5000);
        assert!(r.f("bytes_read").unwrap() * 20.0 < r.f("file_bytes").unwrap(), "{} of {}", r.f("bytes_read").unwrap(), r.f("file_bytes").unwrap());
        assert_eq!(r.arr("rows").unwrap()[3].to_string(), r#"{"flag":true}"#);
        assert!(call("read_columns", r#"{"base64":"UEFSMQAAAAAAAAAAUEFSMQ=="}"#).is_err());
        let _ = ex("read_columns");
    }
    #[test]
    fn read_columns__snappy_reference_vector() {
        // "aaaaaaaaaa" as one literal and one overlapping copy
        assert_eq!(super::snappy(&[10, 0, b'a', 0x15, 1], 100).unwrap(), b"aaaaaaaaaa");
        assert!(super::snappy(&[10, 0, b'a', 0x15, 9], 100).is_err());
    }
    #[test]
    fn research_report__every_format_is_exact() {
        let r = ex("research_report");
        let t = r.get("round_trip").unwrap();
        assert!(t.b_or("json", false) && t.b_or("csv", false) && t.b_or("parquet", false), "{t}");
        let refused = crate::call("import_circuit", &crate::obj! {"format" => "json", "source" => r.s("json").unwrap()}).unwrap();
        assert!(!refused.b_or("valid", true));
        assert!(call("research_report", r#"{"title":"x","metrics":[{"id":1},{"id":1}]}"#).is_err());
    }
    #[test]
    fn term_catalog__wide_keys_round_trip() {
        let r = ex("term_catalog");
        assert!(r.b_or("round_trip_exact", false));
        assert_eq!(r.get("metadata_filter").unwrap().f("matching").unwrap(), 1000.0);
        assert!(r.get("metadata_filter").unwrap().f("bytes_read").unwrap() * 4.0 < r.get("full_scan").unwrap().f("bytes_read").unwrap());
    }
}
