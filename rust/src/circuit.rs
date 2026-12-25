//! Circuit IR (same JSON as the visual composer): little-endian, controls first.
//! Symbolic parameters are expressions bound at load time.
use crate::json::{J, R};
use crate::num::{c, C, Mat, ONE, ZERO, I};
use std::collections::HashMap;
use std::f64::consts::PI;

pub const MAX_QUBITS: usize = 4096;
pub const MAX_OPS: usize = 2_000_000;

#[derive(Debug, Clone, PartialEq)]
pub struct Gate {
    pub name: String,
    pub qubits: Vec<usize>,
    pub params: Vec<f64>,
    pub clbits: Vec<usize>,
    pub cond: Option<(Vec<usize>, u64)>,
    pub matrix: Option<Vec<C>>,
}

impl Gate {
    pub fn new(name: &str, qubits: &[usize]) -> Gate { Gate { name: name.into(), qubits: qubits.to_vec(), params: vec![], clbits: vec![], cond: None, matrix: None } }
    pub fn p(name: &str, qubits: &[usize], params: &[f64]) -> Gate { let mut g = Gate::new(name, qubits); g.params = params.to_vec(); g }
    pub fn is_unitary(&self) -> bool { !matches!(self.name.as_str(), "measure" | "reset" | "barrier" | "delay") }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Circuit {
    pub n: usize,
    pub ncl: usize,
    pub phase: f64,
    pub ops: Vec<Gate>,
}

pub fn alias(n: &str) -> &str {
    match n {
        "i" => "id", "cnot" => "cx", "toffoli" | "ccnot" => "ccx", "fredkin" => "cswap", "phase" | "u1" => "p", "u3" => "u",
        "cphase" | "cu1" => "cp", "cu3" => "cu", "sqrtx" | "v" => "sx", "vdg" => "sxdg", "ms" | "xx" => "rxx", "yy" => "ryy", "zz" => "rzz", "zx" => "rzx",
        "mct" | "c3x" | "c4x" => "mcx", "mcphase" => "mcp", "hadamard" => "h", "not" => "x",
        other => other,
    }
}

pub fn m2(a: C, b: C, cc: C, d: C) -> Mat { Mat::new(2, 2, vec![a, b, cc, d]) }
pub fn umat(t: f64, ph: f64, l: f64) -> Mat {
    let (s, co) = (t / 2.0).sin_cos();
    m2(c(co, 0.0), -(C::expi(l).scale(s)), C::expi(ph).scale(s), C::expi(ph + l).scale(co))
}
fn perm4(p: [usize; 4], phase: [C; 4]) -> Mat { let mut m = Mat::zeros(4, 4); for i in 0..4 { m.set(p[i], i, phase[i]); } m }

/// Matrix on the target qubits (bit 0 = first target).
fn base_matrix(name: &str, p: &[f64]) -> Option<Mat> {
    let h = std::f64::consts::FRAC_1_SQRT_2;
    let r = |x: f64| c(x, 0.0);
    let arg = |i: usize| p.get(i).copied().unwrap_or(0.0);
    let t = arg(0);
    let (s, co) = (t / 2.0).sin_cos();
    Some(match name {
        "id" => Mat::id(2),
        "x" => m2(ZERO, ONE, ONE, ZERO),
        "y" => m2(ZERO, -I, I, ZERO),
        "z" => m2(ONE, ZERO, ZERO, -ONE),
        "h" => m2(r(h), r(h), r(h), r(-h)),
        "s" => m2(ONE, ZERO, ZERO, I),
        "sdg" => m2(ONE, ZERO, ZERO, -I),
        "t" => m2(ONE, ZERO, ZERO, C::expi(PI / 4.0)),
        "tdg" => m2(ONE, ZERO, ZERO, C::expi(-PI / 4.0)),
        "sx" => m2(c(0.5, 0.5), c(0.5, -0.5), c(0.5, -0.5), c(0.5, 0.5)),
        "sxdg" => m2(c(0.5, -0.5), c(0.5, 0.5), c(0.5, 0.5), c(0.5, -0.5)),
        "rx" => m2(r(co), c(0.0, -s), c(0.0, -s), r(co)),
        "ry" => m2(r(co), r(-s), r(s), r(co)),
        "rz" => m2(C::expi(-t / 2.0), ZERO, ZERO, C::expi(t / 2.0)),
        "p" => m2(ONE, ZERO, ZERO, C::expi(t)),
        "u" => umat(arg(0), arg(1), arg(2)),
        "u2" => umat(PI / 2.0, arg(0), arg(1)),
        "r" => { let ph = arg(1); m2(r(co), c(-s * ph.sin(), -s * ph.cos()), c(s * ph.sin(), -s * ph.cos()), r(co)) }
        "swap" => perm4([0, 2, 1, 3], [ONE; 4]),
        "iswap" => perm4([0, 2, 1, 3], [ONE, I, I, ONE]),
        "iswapdg" => perm4([0, 2, 1, 3], [ONE, -I, -I, ONE]),
        "dcx" => Mat::real(4, 4, &[1., 0., 0., 0., 0., 0., 0., 1., 0., 1., 0., 0., 0., 0., 1., 0.]),
        "dcxdg" => Mat::real(4, 4, &[1., 0., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 1., 0., 0.]),
        "ecr" => {
            let x = m2(ZERO, ONE, ONE, ZERO);
            let y = m2(ZERO, -I, I, ZERO);
            // first operand on bit 0: (X⊗I − X⊗Y)/√2 in the app's ordering
            Mat::id(2).kron(&x).sub(&x.kron(&y)).scale(r(h))
        }
        "rxx" | "ryy" | "rzz" | "rzx" => {
            let x = m2(ZERO, ONE, ONE, ZERO);
            let y = m2(ZERO, -I, I, ZERO);
            let z = m2(ONE, ZERO, ZERO, -ONE);
            let pauli = match name { "rxx" => x.kron(&x), "ryy" => y.kron(&y), "rzz" => z.kron(&z), _ => x.kron(&z) };
            Mat::id(4).scale(r(co)).sub(&pauli.scale(c(0.0, s)))
        }
        _ => return None,
    })
}

/// (controls, targets, matrix on targets) for a unitary gate.
pub fn resolve(g: &Gate) -> R<(Vec<usize>, Vec<usize>, Mat)> {
    let name = g.name.as_str();
    if name == "unitary" {
        let d = 1usize << g.qubits.len();
        let m = g.matrix.as_ref().filter(|m| m.len() == d * d).ok_or("unitary gate needs a matching matrix")?;
        return Ok((vec![], g.qubits.clone(), Mat::new(d, d, m.clone())));
    }
    let (nc, base) = match name {
        "cx" => (1, "x"), "cy" => (1, "y"), "cz" => (1, "z"), "ch" => (1, "h"), "cs" => (1, "s"), "csdg" => (1, "sdg"), "csx" => (1, "sx"), "csxdg" => (1, "sxdg"),
        "cp" => (1, "p"), "crx" => (1, "rx"), "cry" => (1, "ry"), "crz" => (1, "rz"), "cu" => (1, "u"), "ccx" => (2, "x"), "ccz" => (2, "z"), "cswap" => (1, "swap"),
        "mcx" => (g.qubits.len().saturating_sub(1), "x"), "mcz" => (g.qubits.len().saturating_sub(1), "z"), "mcp" => (g.qubits.len().saturating_sub(1), "p"),
        other => (0, other),
    };
    let m = base_matrix(base, &g.params).ok_or_else(|| format!("unknown gate '{name}'"))?;
    let nt = if m.r == 2 { 1 } else { 2 };
    if g.qubits.len() != nc + nt {
        return Err(format!("{name} expects {} qubit(s), got {}", nc + nt, g.qubits.len()));
    }
    Ok((g.qubits[..nc].to_vec(), g.qubits[nc..].to_vec(), m))
}

fn param_count(n: &str) -> Option<usize> {
    Some(match n {
        "rx" | "ry" | "rz" | "p" | "rxx" | "ryy" | "rzz" | "rzx" | "cp" | "crx" | "cry" | "crz" | "mcp" | "delay" => 1,
        "u2" | "r" => 2,
        "u" | "cu" => 3,
        "id" | "x" | "y" | "z" | "h" | "s" | "sdg" | "t" | "tdg" | "sx" | "sxdg" | "swap" | "iswap" | "iswapdg" | "dcx" | "dcxdg" | "ecr" | "cx" | "cy" | "cz" | "ch" | "cs" | "csdg"
        | "csx" | "csxdg" | "ccx" | "ccz" | "cswap" | "mcx" | "mcz" | "measure" | "reset" | "barrier" | "unitary" => 0,
        _ => return None,
    })
}

/// Arithmetic expression with named parameters; rejects domain errors instead of returning NaN.
pub fn eval(src: &str, env: &HashMap<String, f64>) -> R<f64> {
    struct P<'a> { b: &'a [u8], i: usize, env: &'a HashMap<String, f64>, depth: usize }
    impl P<'_> {
        fn peek(&mut self) -> u8 { while self.i < self.b.len() && self.b[self.i] == b' ' { self.i += 1; } *self.b.get(self.i).unwrap_or(&0) }
        fn sum(&mut self) -> R<f64> {
            let mut v = self.term()?;
            loop {
                match self.peek() {
                    b'+' => { self.i += 1; v += self.term()?; }
                    b'-' => { self.i += 1; v -= self.term()?; }
                    _ => return Ok(v),
                }
            }
        }
        fn term(&mut self) -> R<f64> {
            let mut v = self.factor()?;
            loop {
                match self.peek() {
                    b'*' => { self.i += 1; v *= self.factor()?; }
                    b'/' => { self.i += 1; let d = self.factor()?; if d == 0.0 { return Err("division by zero".into()); } v /= d; }
                    _ => return Ok(v),
                }
            }
        }
        fn factor(&mut self) -> R<f64> {
            self.depth += 1;
            if self.depth > 64 { return Err("expression is nested too deeply".into()); }
            let v = if self.peek() == b'-' { self.i += 1; -self.factor()? } else if self.peek() == b'+' { self.i += 1; self.factor()? } else {
                let a = self.atom()?;
                if self.peek() == b'^' { self.i += 1; a.powf(self.factor()?) } else { a }
            };
            self.depth -= 1;
            if !v.is_finite() { return Err("expression is out of domain".into()); }
            Ok(v)
        }
        fn atom(&mut self) -> R<f64> {
            let ch = self.peek();
            if ch == b'(' {
                self.i += 1;
                let v = self.sum()?;
                if self.peek() != b')' { return Err("missing ')'".into()); }
                self.i += 1;
                return Ok(v);
            }
            let start = self.i;
            if ch.is_ascii_digit() || ch == b'.' {
                while self.i < self.b.len() && (self.b[self.i].is_ascii_digit() || self.b[self.i] == b'.' || ((self.b[self.i] | 32) == b'e') || (matches!(self.b[self.i], b'+' | b'-') && (self.b[self.i - 1] | 32) == b'e')) { self.i += 1; }
                return std::str::from_utf8(&self.b[start..self.i]).unwrap_or("").parse().map_err(|_| "bad number".to_string());
            }
            while self.i < self.b.len() && (self.b[self.i].is_ascii_alphanumeric() || matches!(self.b[self.i], b'_' | b'[' | b']')) { self.i += 1; }
            let name = std::str::from_utf8(&self.b[start..self.i]).unwrap_or("");
            if name.is_empty() { return Err("unexpected character in expression".into()); }
            if self.peek() == b'(' {
                let x = self.atom()?;
                let y = match name {
                    "sin" => x.sin(), "cos" => x.cos(), "tan" => x.tan(), "exp" => x.exp(), "abs" => x.abs(),
                    "sqrt" if x >= 0.0 => x.sqrt(), "ln" if x > 0.0 => x.ln(), "acos" if x.abs() <= 1.0 => x.acos(), "asin" if x.abs() <= 1.0 => x.asin(), "atan" => x.atan(),
                    _ => return Err(format!("{name}({x}) is not defined")),
                };
                return Ok(y);
            }
            match name { "pi" => Ok(PI), "e" => Ok(std::f64::consts::E), _ => self.env.get(name).copied().ok_or_else(|| format!("parameter '{name}' has no value")) }
        }
    }
    let mut p = P { b: src.as_bytes(), i: 0, env, depth: 0 };
    let v = p.sum()?;
    if p.peek() != 0 { return Err(format!("unexpected text in expression '{src}'")); }
    Ok(v)
}

/// Read bindings such as {"theta": 0.3, "w": [1, 2]} (vector entries become w[0], w[1]).
pub fn bindings(v: Option<&J>) -> R<HashMap<String, f64>> {
    let mut env = HashMap::new();
    if let Some(J::Obj(m)) = v {
        for (k, val) in m {
            match val {
                J::Num(x) => { env.insert(k.clone(), *x); }
                J::Arr(a) => for (i, x) in a.iter().enumerate() { env.insert(format!("{k}[{i}]"), x.as_f64().ok_or("parameter vectors must be numeric")?); },
                _ => return Err(format!("parameter '{k}' must be a number or list")),
            }
        }
    }
    Ok(env)
}

struct Loader<'a> { defs: Option<&'a J>, n: usize, ncl: usize, out: Vec<Gate> }

impl Loader<'_> {
    fn ops(&mut self, ops: &[J], map: Option<&[usize]>, env: &HashMap<String, f64>, depth: usize) -> R<()> {
        if depth > 16 { return Err("custom gates are recursive".into()); }
        for (i, o) in ops.iter().enumerate() {
            let at = |m: String| format!("op {i}: {m}");
            let raw = o.s("gate").map_err(at)?;
            let mut qubits = if o.has("controls") { o.uints("controls").map_err(at)? } else { vec![] };
            qubits.extend(o.uints("qubits").map_err(at)?);
            if let Some(map) = map {
                qubits = qubits.iter().map(|&q| map.get(q).copied().ok_or_else(|| at(format!("qubit {q} outside the custom gate")))).collect::<R<_>>()?;
            }
            let params: Vec<f64> = match o.get("params") {
                Some(J::Arr(a)) => a.iter().map(|p| match p {
                    J::Num(x) => Ok(*x),
                    J::Str(s) => eval(s, env),
                    _ => Err("parameters must be numbers or expressions".to_string()),
                }).collect::<R<_>>().map_err(at)?,
                _ => vec![],
            };
            if let Some(def) = self.defs.and_then(|d| d.get(raw)) {
                if qubits.len() != def.f("qubits")? as usize { return Err(at(format!("{raw} has the wrong qubit count"))); }
                let mut inner = env.clone();
                if let Some(J::Arr(names)) = def.get("params") {
                    if names.len() != params.len() { return Err(at(format!("{raw} expects {} parameters", names.len()))); }
                    for (nm, v) in names.iter().zip(&params) { inner.insert(nm.as_str().ok_or("parameter names must be text")?.to_string(), *v); }
                }
                self.ops(def.arr("ops")?, Some(&qubits), &inner, depth + 1)?;
                continue;
            }
            let name = alias(raw).to_string();
            let want = param_count(&name).ok_or_else(|| at(format!("unknown gate '{raw}'")))?;
            if params.len() != want { return Err(at(format!("{name} expects {want} parameter(s), got {}", params.len()))); }
            if qubits.is_empty() { return Err(at("no qubits".into())); }
            for (k, &q) in qubits.iter().enumerate() {
                if q >= self.n { return Err(at(format!("qubit {q} out of range"))); }
                if qubits[..k].contains(&q) { return Err(at("repeated qubit".into())); }
            }
            let clbits = if o.has("clbits") { o.uints("clbits").map_err(at)? } else { vec![] };
            if name == "measure" && (qubits.len() != 1 || clbits.len() != 1 || clbits[0] >= self.ncl) { return Err(at("measure needs one qubit and a classical bit in range".into())); }
            let cond = match o.get("cond") {
                Some(cd @ J::Obj(_)) => {
                    let bits = cd.uints("bits").map_err(at)?;
                    if bits.len() > 52 || bits.iter().any(|&b| b >= self.ncl) { return Err(at("condition bit out of range".into())); }
                    Some((bits, cd.f("value").map_err(at)? as u64))
                }
                _ => None,
            };
            let matrix = match o.get("matrix") {
                Some(J::Arr(a)) => Some(a.chunks(2).map(|p| Ok(c(p[0].as_f64().ok_or("matrix must be numeric")?, p.get(1).and_then(J::as_f64).ok_or("matrix is interleaved re,im")?))).collect::<R<Vec<_>>>()?),
                _ => None,
            };
            let g = Gate { name, qubits, params, clbits, cond, matrix };
            if g.is_unitary() {
                let (_, _, m) = resolve(&g).map_err(at)?;
                if g.name == "unitary" && !m.is_unitary(1e-8) { return Err(at("matrix is not unitary".into())); }
            }
            self.out.push(g);
            if self.out.len() > MAX_OPS { return Err("circuit is too large".into()); }
        }
        Ok(())
    }
}

impl Circuit {
    pub fn new(n: usize) -> Circuit { Circuit { n, ncl: 0, phase: 0.0, ops: vec![] } }
    pub fn g(&mut self, name: &str, q: &[usize]) -> &mut Self { self.ops.push(Gate::new(name, q)); self }
    pub fn r(&mut self, name: &str, q: &[usize], p: &[f64]) -> &mut Self { self.ops.push(Gate::p(name, q, p)); self }
    pub fn measure(&mut self, q: usize, b: usize) -> &mut Self {
        let mut g = Gate::new("measure", &[q]);
        g.clbits = vec![b];
        self.ncl = self.ncl.max(b + 1);
        self.ops.push(g);
        self
    }

    /// From composer JSON, binding symbolic parameters from `bind`.
    /// Rejects incompatible major `schema_version` values if supplied.
    pub fn from_json(j: &J, bind: Option<&J>) -> R<Circuit> {
        if let Some(sv) = j.get("schema_version") {
            let major = match sv {
                J::Num(x) if x.is_finite() && *x >= 0.0 => *x as u64,
                J::Str(s) => s.split('.').next().and_then(|p| p.parse::<u64>().ok()).ok_or_else(|| format!("invalid schema_version '{s}'"))?,
                _ => return Err("invalid schema_version: expected major version number or semver string".into()),
            };
            if major != 1 && major != 4 {
                return Err(format!("incompatible schema_version major {major}; supported major versions are 1 and 4"));
            }
        }
        let n = j.u_max("qubits", 0, MAX_QUBITS)?;
        if n == 0 { return Err("circuit needs 'qubits'".into()); }
        let ncl = j.u_max("clbits", 0, MAX_QUBITS)?;
        let env = bindings(bind)?;
        let mut l = Loader { defs: j.get("gates"), n, ncl, out: vec![] };
        l.ops(j.arr("ops")?, None, &env, 0)?;
        Ok(Circuit { n, ncl, phase: j.f_or("phase", 0.0)?, ops: l.out })
    }

    pub fn to_json(&self) -> J {
        let ops: Vec<J> = self.ops.iter().map(|g| {
            let mut m = vec![("gate".to_string(), J::from(g.name.as_str())), ("qubits".to_string(), J::from(g.qubits.clone()))];
            if !g.params.is_empty() { m.push(("params".into(), J::from(g.params.clone()))); }
            if !g.clbits.is_empty() { m.push(("clbits".into(), J::from(g.clbits.clone()))); }
            if let Some((bits, v)) = &g.cond { m.push(("cond".into(), crate::obj! {"bits" => bits.clone(), "value" => *v})); }
            if let Some(mx) = &g.matrix { m.push(("matrix".into(), J::from(mx.iter().flat_map(|z| [z.re, z.im]).collect::<Vec<f64>>()))); }
            J::Obj(m)
        }).collect();
        crate::obj! {"qubits" => self.n, "clbits" => self.ncl, "phase" => self.phase, "ops" => J::Arr(ops)}
    }

    pub fn depth(&self) -> usize {
        let mut level = vec![0usize; self.n + self.ncl];
        let mut d = 0;
        for g in &self.ops {
            let mut wires: Vec<usize> = g.qubits.clone();
            wires.extend(g.clbits.iter().map(|&b| self.n + b));
            if let Some((bits, _)) = &g.cond { wires.extend(bits.iter().map(|&b| self.n + b)); }
            let l = wires.iter().map(|&w| level[w]).max().unwrap_or(0) + usize::from(g.name != "barrier");
            wires.iter().for_each(|&w| level[w] = l);
            d = d.max(l);
        }
        d
    }

    pub fn inverse(&self) -> R<Circuit> {
        let mut out = Circuit { n: self.n, ncl: self.ncl, phase: -self.phase, ops: vec![] };
        for g in self.ops.iter().rev() {
            if g.name == "barrier" { out.ops.push(g.clone()); continue; }
            if !g.is_unitary() || g.cond.is_some() { return Err(format!("cannot invert '{}'", g.name)); }
            let mut h = g.clone();
            let p = &g.params;
            let neg: Vec<f64> = p.iter().map(|x| -x).collect();
            match g.name.as_str() {
                "s" => h.name = "sdg".into(), "sdg" => h.name = "s".into(), "t" => h.name = "tdg".into(), "tdg" => h.name = "t".into(),
                "sx" => h.name = "sxdg".into(), "sxdg" => h.name = "sx".into(), "cs" => h.name = "csdg".into(), "csdg" => h.name = "cs".into(),
                "csx" => h.name = "csxdg".into(), "csxdg" => h.name = "csx".into(), "iswap" => h.name = "iswapdg".into(), "iswapdg" => h.name = "iswap".into(),
                "dcx" => h.name = "dcxdg".into(), "dcxdg" => h.name = "dcx".into(),
                "u" | "cu" => h.params = vec![-p[0], -p[2], -p[1]],
                "u2" => { h.name = "u".into(); h.params = vec![-PI / 2.0, -p[1], -p[0]]; }
                "r" => h.params = vec![-p[0], p[1]],
                "unitary" => { let d = 1 << g.qubits.len(); h.matrix = Some(Mat::new(d, d, g.matrix.clone().unwrap_or_default()).dag().d); }
                _ => h.params = neg,
            }
            out.ops.push(h);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_named_gate_is_unitary() {
        for name in ["id", "x", "y", "z", "h", "s", "sdg", "t", "tdg", "sx", "sxdg", "rx", "ry", "rz", "p", "u", "u2", "r", "swap", "iswap", "iswapdg", "dcx", "dcxdg", "ecr", "rxx", "ryy", "rzz", "rzx"] {
            let params = vec![0.37; param_count(name).unwrap()];
            assert!(base_matrix(name, &params).unwrap().is_unitary(1e-12), "{name}");
        }
    }
    #[test]
    fn expressions_and_domain_errors() {
        let env = HashMap::from([("theta".to_string(), 0.5), ("w[1]".to_string(), 2.0)]);
        assert!((eval("2*pi/4 + theta^2 - w[1]", &env).unwrap() - (PI / 2.0 + 0.25 - 2.0)).abs() < 1e-12);
        for bad in ["1/0", "sqrt(-1)", "ln(0)", "missing", "2+"] { assert!(eval(bad, &env).is_err(), "{bad}"); }
    }
}
