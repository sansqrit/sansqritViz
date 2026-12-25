//! Minimal JSON: parse, access, print.
use std::fmt::Write as _;

#[derive(Debug, Clone, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

pub type R<T = J> = Result<T, String>;

const MAX_DEPTH: usize = 128;

impl J {
    pub fn parse(s: &str) -> R {
        let b = s.as_bytes();
        let mut p = 0usize;
        let v = value(b, &mut p, 0)?;
        ws(b, &mut p);
        if p != b.len() {
            return Err(format!("unexpected text at byte {p}"));
        }
        Ok(v)
    }

    pub fn get(&self, k: &str) -> Option<&J> {
        match self {
            J::Obj(m) => m.iter().find(|(n, _)| n == k).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn has(&self, k: &str) -> bool {
        !matches!(self.get(k), None | Some(J::Null))
    }
    pub fn as_f64(&self) -> Option<f64> {
        if let J::Num(x) = self { Some(*x) } else { None }
    }
    pub fn as_str(&self) -> Option<&str> {
        if let J::Str(x) = self { Some(x) } else { None }
    }
    pub fn as_arr(&self) -> Option<&[J]> {
        if let J::Arr(x) = self { Some(x) } else { None }
    }
    pub fn as_obj(&self) -> Option<&[(String, J)]> {
        if let J::Obj(x) = self { Some(x) } else { None }
    }

    pub fn f(&self, k: &str) -> R<f64> {
        self.get(k).and_then(J::as_f64).ok_or_else(|| format!("'{k}' must be a number"))
    }
    pub fn f_or(&self, k: &str, d: f64) -> R<f64> {
        if self.has(k) { self.f(k) } else { Ok(d) }
    }
    /// Non-negative integer with an upper bound, so a request cannot ask for unbounded work.
    pub fn u_max(&self, k: &str, d: usize, max: usize) -> R<usize> {
        if !self.has(k) {
            return Ok(d);
        }
        let x = self.f(k)?;
        if x < 0.0 || x.fract() != 0.0 {
            return Err(format!("'{k}' must be a non-negative integer"));
        }
        if x > max as f64 {
            return Err(format!("'{k}' is {x}; the limit is {max}"));
        }
        Ok(x as usize)
    }
    pub fn s(&self, k: &str) -> R<&str> {
        self.get(k).and_then(J::as_str).ok_or_else(|| format!("'{k}' must be a string"))
    }
    pub fn s_or<'a>(&'a self, k: &str, d: &'a str) -> &'a str {
        self.get(k).and_then(J::as_str).unwrap_or(d)
    }
    pub fn b_or(&self, k: &str, d: bool) -> bool {
        match self.get(k) {
            Some(J::Bool(b)) => *b,
            _ => d,
        }
    }
    pub fn arr(&self, k: &str) -> R<&[J]> {
        self.get(k).and_then(J::as_arr).ok_or_else(|| format!("'{k}' must be a list"))
    }
    pub fn floats(&self, k: &str) -> R<Vec<f64>> {
        nums(self.get(k).ok_or_else(|| format!("'{k}' is required"))?, k)
    }
    pub fn uints(&self, k: &str) -> R<Vec<usize>> {
        self.floats(k)?.into_iter().map(|x| if x >= 0.0 && x.fract() == 0.0 { Ok(x as usize) } else { Err(format!("'{k}' must hold non-negative integers")) }).collect()
    }
    /// A list of equal-length numeric rows.
    pub fn rows(&self, k: &str) -> R<Vec<Vec<f64>>> {
        let out: Vec<Vec<f64>> = self.arr(k)?.iter().map(|r| nums(r, k)).collect::<R<_>>()?;
        if out.windows(2).any(|w| w[0].len() != w[1].len()) {
            return Err(format!("'{k}' rows have different lengths"));
        }
        Ok(out)
    }

    fn write(&self, o: &mut String) {
        match self {
            J::Null => o.push_str("null"),
            J::Bool(b) => o.push_str(if *b { "true" } else { "false" }),
            J::Num(x) => {
                if !x.is_finite() {
                    o.push_str("null");
                } else if x.fract() == 0.0 && x.abs() < 9e15 {
                    let _ = write!(o, "{}", *x as i64);
                } else {
                    let _ = write!(o, "{x:?}");
                }
            }
            J::Str(s) => quote(s, o),
            J::Arr(a) => {
                o.push('[');
                for (i, v) in a.iter().enumerate() {
                    if i > 0 { o.push(','); }
                    v.write(o);
                }
                o.push(']');
            }
            J::Obj(m) => {
                o.push('{');
                for (i, (k, v)) in m.iter().enumerate() {
                    if i > 0 { o.push(','); }
                    quote(k, o);
                    o.push(':');
                    v.write(o);
                }
                o.push('}');
            }
        }
    }
}

impl std::fmt::Display for J {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut s = String::new();
        self.write(&mut s);
        f.write_str(&s)
    }
}

pub fn nums(v: &J, k: &str) -> R<Vec<f64>> {
    v.as_arr()
        .ok_or_else(|| format!("'{k}' must be a list of numbers"))?
        .iter()
        .map(|x| x.as_f64().ok_or_else(|| format!("'{k}' must be a list of numbers")))
        .collect()
}

fn quote(s: &str, o: &mut String) {
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => { let _ = write!(o, "\\u{:04x}", c as u32); }
            c => o.push(c),
        }
    }
    o.push('"');
}

fn ws(b: &[u8], p: &mut usize) {
    while *p < b.len() && matches!(b[*p], b' ' | b'\n' | b'\r' | b'\t') {
        *p += 1;
    }
}

fn value(b: &[u8], p: &mut usize, depth: usize) -> R {
    if depth > MAX_DEPTH {
        return Err("JSON is nested too deeply".into());
    }
    ws(b, p);
    let c = *b.get(*p).ok_or("unexpected end of JSON")?;
    match c {
        b'{' => {
            *p += 1;
            let mut m = Vec::new();
            loop {
                ws(b, p);
                if b.get(*p) == Some(&b'}') { *p += 1; break; }
                if b.get(*p) != Some(&b'"') { return Err("object key must be a string".into()); }
                let k = string(b, p)?;
                ws(b, p);
                if b.get(*p) != Some(&b':') { return Err("expected ':'".into()); }
                *p += 1;
                let v = value(b, p, depth + 1)?;
                m.push((k, v));
                ws(b, p);
                match b.get(*p) {
                    Some(b',') => *p += 1,
                    Some(b'}') => { *p += 1; break; }
                    _ => return Err("expected ',' or '}'".into()),
                }
            }
            Ok(J::Obj(m))
        }
        b'[' => {
            *p += 1;
            let mut a = Vec::new();
            loop {
                ws(b, p);
                if b.get(*p) == Some(&b']') { *p += 1; break; }
                a.push(value(b, p, depth + 1)?);
                ws(b, p);
                match b.get(*p) {
                    Some(b',') => *p += 1,
                    Some(b']') => { *p += 1; break; }
                    _ => return Err("expected ',' or ']'".into()),
                }
            }
            Ok(J::Arr(a))
        }
        b'"' => Ok(J::Str(string(b, p)?)),
        _ => {
            for (word, v) in [("true", J::Bool(true)), ("false", J::Bool(false)), ("null", J::Null)] {
                if b[*p..].starts_with(word.as_bytes()) {
                    *p += word.len();
                    return Ok(v);
                }
            }
            let start = *p;
            while *p < b.len() && matches!(b[*p], b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E') {
                *p += 1;
            }
            std::str::from_utf8(&b[start..*p]).ok().and_then(|s| s.parse::<f64>().ok()).filter(|x| x.is_finite()).map(J::Num).ok_or_else(|| format!("bad value at byte {start}"))
        }
    }
}

fn string(b: &[u8], p: &mut usize) -> R<String> {
    *p += 1;
    let mut out: Vec<u8> = Vec::new();
    loop {
        let c = *b.get(*p).ok_or("unterminated string")?;
        *p += 1;
        match c {
            b'"' => break,
            b'\\' => {
                let e = *b.get(*p).ok_or("bad escape")?;
                *p += 1;
                match e {
                    b'n' => out.push(b'\n'),
                    b't' => out.push(b'\t'),
                    b'r' => out.push(b'\r'),
                    b'b' => out.push(8),
                    b'f' => out.push(12),
                    b'u' => {
                        let mut code = hex4(b, p)?;
                        if (0xD800..0xDC00).contains(&code) && b.get(*p) == Some(&b'\\') && b.get(*p + 1) == Some(&b'u') {
                            *p += 2;
                            let lo = hex4(b, p)?;
                            code = 0x10000 + ((code - 0xD800) << 10) + (lo.wrapping_sub(0xDC00) & 0x3FF);
                        }
                        let ch = char::from_u32(code).unwrap_or('\u{FFFD}');
                        out.extend_from_slice(ch.encode_utf8(&mut [0; 4]).as_bytes());
                    }
                    other => out.push(other),
                }
            }
            c => out.push(c),
        }
    }
    String::from_utf8(out).map_err(|_| "string is not UTF-8".to_string())
}

fn hex4(b: &[u8], p: &mut usize) -> R<u32> {
    let s = b.get(*p..*p + 4).ok_or("bad \\u escape")?;
    *p += 4;
    u32::from_str_radix(std::str::from_utf8(s).map_err(|_| "bad \\u escape")?, 16).map_err(|_| "bad \\u escape".into())
}

impl From<f64> for J { fn from(x: f64) -> J { J::Num(x) } }
impl From<usize> for J { fn from(x: usize) -> J { J::Num(x as f64) } }
impl From<u64> for J { fn from(x: u64) -> J { J::Num(x as f64) } }
impl From<i64> for J { fn from(x: i64) -> J { J::Num(x as f64) } }
impl From<i32> for J { fn from(x: i32) -> J { J::Num(x as f64) } }
impl From<u32> for J { fn from(x: u32) -> J { J::Num(x as f64) } }
impl From<bool> for J { fn from(x: bool) -> J { J::Bool(x) } }
impl From<&str> for J { fn from(x: &str) -> J { J::Str(x.to_string()) } }
impl From<String> for J { fn from(x: String) -> J { J::Str(x) } }
impl<T: Into<J>> From<Vec<T>> for J { fn from(x: Vec<T>) -> J { J::Arr(x.into_iter().map(Into::into).collect()) } }
impl<T: Into<J>> From<Option<T>> for J { fn from(x: Option<T>) -> J { x.map_or(J::Null, Into::into) } }

#[macro_export]
macro_rules! obj {
    ($($k:expr => $v:expr),* $(,)?) => { $crate::json::J::Obj(vec![$(($k.to_string(), $crate::json::J::from($v))),*]) };
}
