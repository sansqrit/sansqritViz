//! Symbolic expressions as one shared, canonical graph: exact rationals, partial binding, derivatives,
//! incremental recomputation, boolean conditions, and exact arithmetic for Clifford+T circuits.
use crate::circuit::{Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, C};
use crate::sim::{energy, observable, statevector};
use crate::{obj, Op};
use std::collections::{BTreeMap, BTreeSet, HashMap};

// ── exact rationals ─────────────────────────────────────────────────────────
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Q(i128, i128);
fn gcd(a: i128, b: i128) -> i128 { if b == 0 { a.abs() } else { gcd(b, a % b) } }
impl Q {
    pub fn new(n: i128, d: i128) -> Option<Q> { if d == 0 { return None; } let g = gcd(n, d).max(1); let s = if d < 0 { -1 } else { 1 }; Some(Q(s * n / g, s * d / g)) }
    fn add(self, o: Q) -> Option<Q> { Q::new(self.0.checked_mul(o.1)?.checked_add(o.0.checked_mul(self.1)?)?, self.1.checked_mul(o.1)?) }
    fn mul(self, o: Q) -> Option<Q> { Q::new(self.0.checked_mul(o.0)?, self.1.checked_mul(o.1)?) }
    fn pow(self, k: i32) -> Option<Q> { let (b, e) = if k < 0 { (Q::new(self.1, self.0)?, -k) } else { (self, k) }; (0..e).try_fold(Q(1, 1), |a, _| a.mul(b)) }
    fn f(self) -> f64 { self.0 as f64 / self.1 as f64 }
    fn text(self) -> String { if self.1 == 1 { self.0.to_string() } else { format!("{}/{}", self.0, self.1) } }
}

// ── shared graph ────────────────────────────────────────────────────────────
type Id = usize;
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum N { Num(Q), Real(u64), Pi, Sym(String), Sum(Vec<(Id, Q)>, Q), Prod(Vec<(Id, i32)>), Pow(Id, Id), Fun(&'static str, Id) }
const FUNS: [&str; 10] = ["sin", "cos", "tan", "exp", "ln", "sqrt", "asin", "acos", "atan", "abs"];
const MAX_NODES: usize = 20_000;
#[derive(Default)]
pub struct Dag { nodes: Vec<N>, index: HashMap<N, Id>, reused: usize }
impl Dag {
    fn put(&mut self, n: N) -> R<Id> {
        if let Some(&i) = self.index.get(&n) { self.reused += 1; return Ok(i); }
        if self.nodes.len() >= MAX_NODES { return Err("the expression graph is too large".into()); }
        self.nodes.push(n.clone());
        self.index.insert(n, self.nodes.len() - 1);
        Ok(self.nodes.len() - 1)
    }
    fn q(&mut self, q: Q) -> R<Id> { self.put(N::Num(q)) }
    fn int(&mut self, k: i128) -> R<Id> { self.q(Q(k, 1)) }
    fn real(&mut self, x: f64) -> R<Id> { self.put(N::Real(x.to_bits())) }
    /// Sum with like terms collected; order of operands does not matter.
    fn sum(&mut self, items: &[(Id, Q)]) -> R<Id> {
        let (mut m, mut k): (BTreeMap<Id, Q>, Q) = (BTreeMap::new(), Q(0, 1));
        let over = || "exact arithmetic overflowed".to_string();
        let mut add = |m: &mut BTreeMap<Id, Q>, i: Id, w: Q| -> R<()> { let e = m.entry(i).or_insert(Q(0, 1)); *e = e.add(w).ok_or_else(over)?; Ok(()) };
        for &(i, w) in items {
            match self.nodes[i].clone() {
                N::Num(q) => k = k.add(q.mul(w).ok_or_else(over)?).ok_or_else(over)?,
                N::Sum(v, q) => { k = k.add(q.mul(w).ok_or_else(over)?).ok_or_else(over)?; for (j, u) in v { add(&mut m, j, u.mul(w).ok_or_else(over)?)?; } }
                _ => add(&mut m, i, w)?,
            }
        }
        let v: Vec<(Id, Q)> = m.into_iter().filter(|x| x.1 .0 != 0).collect();
        if v.is_empty() { return self.q(k); }
        if k.0 == 0 && v.len() == 1 && v[0].1 == Q(1, 1) { return Ok(v[0].0); }
        self.put(N::Sum(v, k))
    }
    /// Product with equal bases collected into integer powers; rational factors are pulled out.
    fn prod(&mut self, items: &[(Id, i32)]) -> R<Id> {
        let (mut m, mut k): (BTreeMap<Id, i32>, Q) = (BTreeMap::new(), Q(1, 1));
        let over = || "exact arithmetic overflowed or divided by zero".to_string();
        let mut todo = items.to_vec();
        while let Some((i, e)) = todo.pop() {
            if e == 0 { continue; }
            match self.nodes[i].clone() {
                N::Num(q) => k = k.mul(q.pow(e).ok_or_else(over)?).ok_or_else(over)?,
                N::Prod(v) => for (j, f) in v { todo.push((j, f.checked_mul(e).ok_or_else(over)?)); },
                N::Sum(v, z) if v.len() == 1 && z.0 == 0 => { k = k.mul(v[0].1.pow(e).ok_or_else(over)?).ok_or_else(over)?; todo.push((v[0].0, e)); }
                _ => { let x = m.entry(i).or_insert(0); *x = x.checked_add(e).ok_or_else(over)?; }
            }
        }
        if k.0 == 0 { return self.q(k); }
        let v: Vec<(Id, i32)> = m.into_iter().filter(|x| x.1 != 0).collect();
        let core = if v.is_empty() { return self.q(k); } else if v.len() == 1 && v[0].1 == 1 { v[0].0 } else { self.put(N::Prod(v))? };
        if k == Q(1, 1) { Ok(core) } else { self.sum(&[(core, k)]) }
    }
    fn pow(&mut self, a: Id, b: Id) -> R<Id> { if let N::Num(Q(k, 1)) = self.nodes[b] { if k.abs() <= 64 { return if k == 0 { self.int(1) } else { self.prod(&[(a, k as i32)]) }; } } self.put(N::Pow(a, b)) }
    fn fun(&mut self, f: &'static str, a: Id) -> R<Id> {
        if self.nodes[a] == N::Num(Q(0, 1)) { match f { "sin" | "tan" | "sqrt" | "asin" | "atan" | "abs" => return Ok(a), "cos" | "exp" => return self.int(1), _ => {} } }
        // parity: sin(-x) = -sin(x), cos(-x) = cos(x)
        if matches!(f, "sin" | "cos" | "tan") { if let N::Sum(v, k) = self.nodes[a].clone() { if v[0].1 .0 < 0 { let pos: Vec<(Id, Q)> = v.iter().map(|x| (x.0, Q(-x.1 .0, x.1 .1))).collect(); let kk = self.q(Q(-k.0, k.1))?; let mut items = pos; items.push((kk, Q(1, 1))); let p = self.sum(&items)?; let g = self.put(N::Fun(f, p))?; return if f == "cos" { Ok(g) } else { self.sum(&[(g, Q(-1, 1))]) }; } } }
        self.put(N::Fun(f, a))
    }
    fn parse(&mut self, s: &str) -> R<Id> {
        if s.len() > 4000 { return Err("expression is too long".into()); }
        let ch: Vec<char> = s.chars().collect();
        let mut p = Cur { ch: &ch, i: 0, d: 0 };
        let v = self.p_sum(&mut p)?;
        if p.peek().is_some() { return Err(format!("unexpected '{}' at column {}", p.ch[p.i], p.i + 1)); }
        Ok(v)
    }
    fn p_sum(&mut self, p: &mut Cur) -> R<Id> {
        p.d += 1;
        if p.d > 100 { return Err("expression is nested too deeply".into()); }
        let mut items = vec![(self.p_term(p)?, Q(1, 1))];
        loop { let w = match p.peek() { Some('+') => 1, Some('-') => -1, _ => break }; p.i += 1; items.push((self.p_term(p)?, Q(w, 1))); }
        p.d -= 1;
        self.sum(&items)
    }
    fn p_term(&mut self, p: &mut Cur) -> R<Id> {
        let mut items = vec![(self.p_unary(p)?, 1)];
        loop { let e = match p.peek() { Some('*') if p.ch.get(p.i + 1) != Some(&'*') => 1, Some('/') => -1, _ => break }; p.i += 1; items.push((self.p_unary(p)?, e)); }
        self.prod(&items)
    }
    fn p_unary(&mut self, p: &mut Cur) -> R<Id> {
        match p.peek() {
            Some('-') => { p.i += 1; p.d += 1; if p.d > 100 { return Err("expression is nested too deeply".into()); } let x = self.p_unary(p)?; p.d -= 1; self.sum(&[(x, Q(-1, 1))]) }
            _ => { let a = self.p_atom(p)?; if p.peek() == Some('^') || (p.peek() == Some('*') && p.ch.get(p.i + 1) == Some(&'*')) { p.i += if p.ch[p.i] == '^' { 1 } else { 2 }; let b = self.p_unary(p)?; return self.pow(a, b); } Ok(a) }
        }
    }
    fn p_atom(&mut self, p: &mut Cur) -> R<Id> {
        let Some(ch) = p.peek() else { return Err(format!("expected a value at column {}", p.i + 1)); };
        let start = p.i;
        if ch == '(' { p.i += 1; let v = self.p_sum(p)?; if p.peek() != Some(')') { return Err(format!("missing ')' at column {}", p.i + 1)); } p.i += 1; return Ok(v); }
        if ch.is_ascii_digit() || ch == '.' {
            while p.i < p.ch.len() && (p.ch[p.i].is_ascii_digit() || p.ch[p.i] == '.') { p.i += 1; }
            let t: String = p.ch[start..p.i].iter().collect();
            let (a, b) = t.split_once('.').unwrap_or((&t, ""));
            if t.matches('.').count() > 1 || t == "." { return Err(format!("bad number '{t}'")); }
            // decimals are exact: 0.1 is 1/10, not the nearest double
            if b.len() <= 18 { if let (Ok(n), Some(d)) = (format!("{a}{b}").parse::<i128>(), 10i128.checked_pow(b.len() as u32)) { return self.q(Q::new(n, d).ok_or("bad number")?); } }
            return self.real(t.parse().map_err(|_| format!("bad number '{t}'"))?);
        }
        if ch == 'π' { p.i += 1; return self.put(N::Pi); }
        if ch == 'θ' || ch.is_alphabetic() || ch == '_' {
            while p.i < p.ch.len() && (p.ch[p.i].is_alphanumeric() || matches!(p.ch[p.i], '_' | '[' | ']')) { p.i += 1; }
            let name: String = p.ch[start..p.i].iter().collect();
            if p.peek() == Some('(') { let f = FUNS.iter().find(|f| **f == name).ok_or_else(|| format!("unknown function '{name}' at column {}", start + 1))?; let a = self.p_atom(p)?; return self.fun(f, a); }
            if name == "pi" { return self.put(N::Pi); }
            return self.put(N::Sym(name));
        }
        Err(format!("unexpected '{ch}' at column {}", p.i + 1))
    }
    fn kids(&self, i: Id) -> Vec<Id> { match &self.nodes[i] { N::Sum(v, _) => v.iter().map(|x| x.0).collect(), N::Prod(v) => v.iter().map(|x| x.0).collect(), N::Pow(a, b) => vec![*a, *b], N::Fun(_, a) => vec![*a], _ => vec![] } }
    fn reach(&self, roots: &[Id]) -> BTreeSet<Id> { let mut s = BTreeSet::new(); let mut t = roots.to_vec(); while let Some(i) = t.pop() { if s.insert(i) { t.extend(self.kids(i)); } } s }
    fn symbols(&self, i: Id) -> Vec<String> { self.reach(&[i]).into_iter().filter_map(|k| if let N::Sym(s) = &self.nodes[k] { Some(s.clone()) } else { None }).collect::<BTreeSet<_>>().into_iter().collect() }
    fn text(&self, i: Id) -> String {
        let wrap = |k: Id| { let t = self.text(k); if matches!(self.nodes[k], N::Sum(..) | N::Prod(_) | N::Pow(..)) || matches!(self.nodes[k], N::Num(Q(n, d)) if d != 1 || n < 0) { format!("({t})") } else { t } };
        match &self.nodes[i] {
            N::Num(q) => q.text(), N::Real(b) => f64::from_bits(*b).to_string(), N::Pi => "pi".into(), N::Sym(s) => s.clone(), N::Fun(f, a) => format!("{f}({})", self.text(*a)), N::Pow(a, b) => format!("{}^{}", wrap(*a), wrap(*b)),
            N::Prod(v) => v.iter().map(|(a, e)| if *e == 1 { wrap(*a) } else if *e < 0 { format!("{}^({e})", wrap(*a)) } else { format!("{}^{e}", wrap(*a)) }).collect::<Vec<_>>().join("*"),
            N::Sum(v, k) => {
                let mut s = String::new();
                for (n, (a, w)) in v.iter().enumerate() {
                    let neg = w.0 < 0;
                    s += match (n, neg) { (0, true) => "-", (0, false) => "", (_, true) => " - ", _ => " + " };
                    let m = Q(w.0.abs(), w.1);
                    if m != Q(1, 1) { s += &if m.1 == 1 { format!("{}*", m.0) } else { format!("({})*", m.text()) }; }
                    s += &if matches!(self.nodes[*a], N::Sum(..)) { format!("({})", self.text(*a)) } else { self.text(*a) };
                }
                if k.0 != 0 { s += &format!(" {} {}", if k.0 < 0 { '-' } else { '+' }, Q(k.0.abs(), k.1).text()); }
                s
            }
        }
    }
    /// One node's value from its operands; undefined points are errors, never NaN.
    fn step(&self, i: Id, env: &HashMap<String, f64>, v: &HashMap<Id, f64>) -> R<f64> {
        let r = match &self.nodes[i] {
            N::Num(q) => q.f(), N::Real(b) => f64::from_bits(*b), N::Pi => std::f64::consts::PI, N::Sym(s) => *env.get(s).ok_or_else(|| format!("'{s}' has no value"))?,
            N::Sum(t, k) => t.iter().map(|(a, w)| w.f() * v[a]).sum::<f64>() + k.f(),
            N::Prod(t) => { let mut p = 1.0; for (a, e) in t { if *e < 0 && v[a] == 0.0 { return Err(format!("division by zero in {}", self.text(i))); } p *= v[a].powi(*e); } p }
            N::Pow(a, b) => v[a].powf(v[b]),
            N::Fun(f, a) => { let x = v[a]; match *f { "sin" => x.sin(), "cos" => x.cos(), "tan" => x.tan(), "exp" => x.exp(), "abs" => x.abs(), "atan" => x.atan(), "ln" if x > 0.0 => x.ln(), "sqrt" if x >= 0.0 => x.sqrt(), "asin" if x.abs() <= 1.0 => x.asin(), "acos" if x.abs() <= 1.0 => x.acos(), _ => return Err(format!("{f}({x}) is not defined")) } }
        };
        if r.is_finite() { Ok(r) } else { Err(format!("{} is not finite here", self.text(i))) }
    }
    fn eval(&self, i: Id, env: &HashMap<String, f64>) -> R<f64> { let mut v = HashMap::new(); for k in self.reach(&[i]) { let x = self.step(k, env, &v)?; v.insert(k, x); } Ok(v[&i]) }
    /// Rebuild with some symbols replaced; the rest stay free.
    fn bind(&mut self, i: Id, env: &BTreeMap<String, Id>, memo: &mut HashMap<Id, Id>) -> R<Id> {
        if let Some(&x) = memo.get(&i) { return Ok(x); }
        let r = match self.nodes[i].clone() {
            N::Sym(s) => env.get(&s).copied().unwrap_or(i),
            N::Sum(v, k) => { let mut t = v.iter().map(|x| Ok((self.bind(x.0, env, memo)?, x.1))).collect::<R<Vec<_>>>()?; t.push((self.q(k)?, Q(1, 1))); self.sum(&t)? }
            N::Prod(v) => { let t = v.iter().map(|x| Ok((self.bind(x.0, env, memo)?, x.1))).collect::<R<Vec<_>>>()?; self.prod(&t)? }
            N::Pow(a, b) => { let (a, b) = (self.bind(a, env, memo)?, self.bind(b, env, memo)?); self.pow(a, b)? }
            N::Fun(f, a) => { let a = self.bind(a, env, memo)?; self.fun(f, a)? }
            _ => i,
        };
        memo.insert(i, r);
        Ok(r)
    }
    fn diff(&mut self, i: Id, s: &str, memo: &mut HashMap<Id, Id>) -> R<Id> {
        if let Some(&x) = memo.get(&i) { return Ok(x); }
        let one = Q(1, 1);
        let r = match self.nodes[i].clone() {
            N::Sym(x) => self.int(i128::from(x == s))?,
            N::Sum(v, _) => { let t = v.iter().map(|x| Ok((self.diff(x.0, s, memo)?, x.1))).collect::<R<Vec<_>>>()?; self.sum(&t)? }
            N::Prod(v) => { let mut t = vec![]; for (a, e) in v { let d = self.diff(a, s, memo)?; let k = self.int(i128::from(e))?; t.push((self.prod(&[(i, 1), (a, -1), (d, 1), (k, 1)])?, one)); } self.sum(&t)? }
            N::Pow(a, b) => { let (da, db, l) = (self.diff(a, s, memo)?, self.diff(b, s, memo)?, self.fun("ln", a)?); let (x, y) = (self.prod(&[(db, 1), (l, 1)])?, self.prod(&[(b, 1), (da, 1), (a, -1)])?); let t = self.sum(&[(x, one), (y, one)])?; self.prod(&[(i, 1), (t, 1)])? }
            N::Fun(f, a) => {
                let d = self.diff(a, s, memo)?;
                let sq = self.prod(&[(a, 2)])?;
                let u = self.int(1)?;
                let (outer, k) = match f {
                    "sin" => (self.fun("cos", a)?, one), "cos" => (self.fun("sin", a)?, Q(-1, 1)), "exp" => (i, one), "ln" => (self.prod(&[(a, -1)])?, one), "sqrt" => (self.prod(&[(i, -1)])?, Q(1, 2)),
                    "tan" => { let w = self.fun("cos", a)?; (self.prod(&[(w, -2)])?, one) }
                    "atan" => { let w = self.sum(&[(u, one), (sq, one)])?; (self.prod(&[(w, -1)])?, one) }
                    "asin" | "acos" => { let w = self.sum(&[(u, one), (sq, Q(-1, 1))])?; let r = self.fun("sqrt", w)?; (self.prod(&[(r, -1)])?, if f == "asin" { one } else { Q(-1, 1) }) }
                    _ => (self.prod(&[(a, 1), (i, -1)])?, one),
                };
                let t = self.prod(&[(outer, 1), (d, 1)])?;
                self.sum(&[(t, k)])?
            }
            _ => self.int(0)?,
        };
        memo.insert(i, r);
        Ok(r)
    }
    fn schema(&self, roots: &[Id]) -> J {
        J::Arr(self.reach(roots).into_iter().map(|i| { let (k, v): (&str, J) = match &self.nodes[i] { N::Num(q) => ("rational", J::from(q.text())), N::Real(b) => ("real", J::from(f64::from_bits(*b))), N::Pi => ("pi", J::Null), N::Sym(s) => ("symbol", J::from(s.as_str())), N::Sum(v, k) => ("sum", obj! {"weights" => v.iter().map(|x| x.1.text()).collect::<Vec<_>>(), "constant" => k.text()}), N::Prod(v) => ("product", obj! {"powers" => v.iter().map(|x| f64::from(x.1)).collect::<Vec<_>>()}), N::Pow(..) => ("power", J::Null), N::Fun(f, _) => ("function", J::from(*f)) }; obj! {"id" => i, "kind" => k, "value" => v, "operands" => self.kids(i)} }).collect())
    }
}
struct Cur<'a> { ch: &'a [char], i: usize, d: usize }
impl Cur<'_> { fn peek(&mut self) -> Option<char> { while self.ch.get(self.i).is_some_and(|c| c.is_whitespace()) { self.i += 1; } self.ch.get(self.i).copied() } }
fn exprs(a: &J, key: &str, d: &mut Dag) -> R<Vec<(String, Id)>> { a.get(key).and_then(J::as_obj).ok_or_else(|| format!("'{key}' is an object of name: expression"))?.iter().map(|(k, v)| { let t = match v { J::Str(s) => s.clone(), J::Num(x) => x.to_string(), _ => return Err(format!("'{k}' must be text")) }; Ok((k.clone(), d.parse(&t).map_err(|e| format!("{k}: {e}"))?)) }).collect() }

fn symbolic(a: &J) -> R {
    let mut d = Dag::default();
    let roots = exprs(a, "expressions", &mut d)?;
    if roots.len() > 200 { return Err("at most 200 expressions".into()); }
    let env: BTreeMap<String, Id> = if a.has("bind") { exprs(a, "bind", &mut d)?.into_iter().collect() } else { BTreeMap::new() };
    let wrt: Vec<String> = if a.has("differentiate") { a.arr("differentiate")?.iter().map(|s| s.as_str().map(String::from).ok_or("symbols are text")).collect::<Result<_, _>>()? } else { vec![] };
    let (mut memo, mut out, mut ids) = (HashMap::new(), vec![], vec![]);
    for (name, i) in &roots {
        let b = d.bind(*i, &env, &mut memo)?;
        let free = d.symbols(b);
        let value = if free.is_empty() { Some(d.eval(b, &HashMap::new()).map_err(|e| format!("{name}: {e}"))?) } else { None };
        let ders = wrt.iter().map(|s| { let g = d.diff(*i, s, &mut HashMap::new())?; let gb = d.bind(g, &env, &mut memo)?; let v = if d.symbols(gb).is_empty() { Some(d.eval(gb, &HashMap::new())?) } else { None }; Ok((s.clone(), obj! {"expression" => d.text(g), "value" => v})) }).collect::<R<Vec<_>>>()?;
        out.push((name.clone(), obj! {"canonical" => d.text(*i), "node" => *i, "symbols" => d.symbols(*i), "bound" => d.text(b), "free_symbols" => free, "value" => value, "derivatives" => J::Obj(ders)}));
        ids.push(*i);
    }
    let mut sorted: Vec<Id> = ids.clone();
    sorted.sort_unstable();
    sorted.dedup();
    Ok(obj! {"expressions" => J::Obj(out), "distinct_expressions" => sorted.len(), "nodes" => d.reach(&ids).len(), "shared_lookups" => d.reused, "schema_version" => "1", "graph" => d.schema(&ids), "arbitrary_code_evaluated" => false})
}

/// Recompute only what a changed parameter reaches, with a provenance trace.
fn expression_cache(a: &J) -> R {
    let mut d = Dag::default();
    let roots = exprs(a, "expressions", &mut d)?;
    let steps = a.arr("bindings")?;
    if steps.is_empty() || steps.len() > 2000 { return Err("give 1 to 2000 bindings".into()); }
    let ids: Vec<Id> = roots.iter().map(|x| x.1).collect();
    let order: Vec<Id> = d.reach(&ids).into_iter().collect();
    let deps: HashMap<Id, BTreeSet<String>> = order.iter().map(|&i| (i, d.symbols(i).into_iter().collect())).collect();
    let precision = |s: &J| s.s_or("dtype", "f64").to_string();
    let (mut env, mut vals, mut out, mut dtype): (HashMap<String, f64>, HashMap<Id, f64>, Vec<J>, String) = (HashMap::new(), HashMap::new(), vec![], String::new());
    let (mut warm, mut cold) = (0usize, 0usize);
    for s in steps {
        let new = crate::circuit::bindings(Some(s.get("values").unwrap_or(s)))?;
        let changed: BTreeSet<&String> = new.iter().filter(|(k, v)| env.get(*k).is_none_or(|o| o.to_bits() != v.to_bits())).map(|x| x.0).collect();
        // values of another number type are never reused
        let all = precision(s) != dtype;
        let dirty: Vec<Id> = order.iter().copied().filter(|i| all || !vals.contains_key(i) || deps[i].iter().any(|x| changed.contains(x))).collect();
        env = new.clone();
        dtype = precision(s);
        if !matches!(dtype.as_str(), "f64" | "f32") { return Err("dtype is f64 or f32".into()); }
        for &i in &dirty { let x = d.step(i, &env, &vals)?; vals.insert(i, if dtype == "f32" { f64::from(x as f32) } else { x }); }
        for (_, i) in &roots { if dtype == "f64" { let direct = d.eval(*i, &env)?; if direct.to_bits() != vals[i].to_bits() { return Err("a cached value differs from a fresh evaluation".into()); } } }
        warm += dirty.len();
        cold += order.len();
        out.push(obj! {"changed" => changed.iter().map(|s| s.to_string()).collect::<Vec<_>>(), "recomputed_nodes" => dirty.len(), "reused_nodes" => order.len() - dirty.len(), "values" => J::Obj(roots.iter().map(|(n, i)| (n.clone(), J::from(vals[i]))).collect())});
    }
    let limit = a.u_max("trace_limit", 50, 1000)?;
    let trace: Vec<J> = order.iter().take(limit).map(|&i| obj! {"node" => i, "formula" => d.text(i), "from" => d.kids(i), "depends_on" => deps[&i].iter().cloned().collect::<Vec<_>>(), "value" => vals[&i]}).collect();
    Ok(obj! {"steps" => J::Arr(out), "nodes" => order.len(), "evaluations" => warm, "evaluations_without_cache" => cold, "trace" => J::Arr(trace), "trace_truncated" => order.len() > limit})
}

/// Gradient of a circuit whose angles are any expressions of shared symbols.
fn symbolic_gradient(a: &J) -> R {
    let src = a.get("circuit").ok_or("'circuit' is required")?;
    let mut d = Dag::default();
    let env = crate::circuit::bindings(a.get("bind"))?;
    // number every angle, keep its expression, and bind it to a number for the simulator
    let (mut angles, mut syms): (Vec<(usize, usize, Id)>, BTreeSet<String>) = (vec![], BTreeSet::new());
    for (k, o) in src.arr("ops")?.iter().enumerate() { if let Some(J::Arr(ps)) = o.get("params") { for (p, x) in ps.iter().enumerate() { if let J::Str(s) = x { let i = d.parse(s)?; syms.extend(d.symbols(i)); angles.push((k, p, i)); } } } }
    if src.has("gates") { return Err("expand custom gates before asking for a symbolic gradient".into()); }
    let circ = Circuit::from_json(src, a.get("bind"))?;
    if circ.n > 12 || angles.len() > 400 { return Err("limited to 12 qubits and 400 symbolic angles".into()); }
    let h = observable(a.get("observable").ok_or("'observable' is required")?, circ.n)?;
    let value = energy(&statevector(&circ)?, &h);
    let mut runs = 1;
    let mut per: Vec<f64> = vec![];
    for &(k, p, _) in &angles {
        let g = &circ.ops[k];
        let mut at = |t: f64| -> R<f64> { let mut x = circ.clone(); x.ops[k].params[p] += t; runs += 1; Ok(energy(&statevector(&x)?, &h)) };
        let hp = std::f64::consts::FRAC_PI_2;
        per.push(match g.name.as_str() {
            "rx" | "ry" | "rz" | "p" | "rxx" | "ryy" | "rzz" | "rzx" | "cp" | "mcp" | "u" | "u2" => (at(hp)? - at(-hp)?) / 2.0,
            "crx" | "cry" | "crz" => { let (r, w) = (2f64.sqrt(), 4.0 * 2f64.sqrt()); (r + 1.0) / w * (at(hp)? - at(-hp)?) - (r - 1.0) / w * (at(3.0 * hp)? - at(-3.0 * hp)?) }
            n => return Err(format!("no shift rule for '{n}'")),
        });
    }
    let mut out = vec![];
    for s in &syms {
        let mut g = 0.0;
        for (&(_, _, i), de) in angles.iter().zip(&per) { let dd = d.diff(i, s, &mut HashMap::new())?; g += de * d.eval(dd, &env)?; }
        // independent check: a central difference through a fresh binding of the whole circuit
        let fd = { let mut f = |t: f64| -> R<f64> { let b = J::Obj(env.iter().map(|(k, v)| (k.clone(), J::from(if k == s { v + t } else { *v }))).collect()); Ok(energy(&statevector(&Circuit::from_json(src, Some(&b))?)?, &h)) }; (f(1e-4)? - f(-1e-4)?) / 2e-4 };
        out.push((s.clone(), obj! {"gradient" => g, "finite_difference" => fd, "difference" => (g - fd).abs(), "used_by" => angles.iter().filter(|x| d.symbols(x.2).contains(s)).count()}));
    }
    Ok(obj! {"value" => value, "gradients" => J::Obj(out), "circuit_evaluations" => runs, "shared_expression_nodes" => d.reach(&angles.iter().map(|x| x.2).collect::<Vec<_>>()).len()})
}

// ── exact Clifford+T amplitudes in Z[ω]/√2^k ────────────────────────────────
/// a + bω + cω² + dω³ with ω = e^{iπ/4}, divided by √2^k.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct W([i128; 4], u32);
impl W {
    fn mul_w(self) -> W { let [a, b, c, d] = self.0; W([-d, a, b, c], self.1) }
    /// Multiply the numerator by √2 = ω − ω³.
    fn root2(self) -> Option<[i128; 4]> { let [a, b, c, d] = self.0; Some([b.checked_sub(d)?, a.checked_add(c)?, b.checked_add(d)?, c.checked_sub(a)?]) }
    fn lift(self, k: u32) -> Option<W> { let mut x = self; while x.1 < k { x = W(x.root2()?, x.1 + 1); } Some(x) }
    fn add(self, o: W) -> Option<W> { let k = self.1.max(o.1); let (a, b) = (self.lift(k)?, o.lift(k)?); let mut s = [0; 4]; for i in 0..4 { s[i] = a.0[i].checked_add(b.0[i])?; } Some(W(s, k).reduce()) }
    fn neg(self) -> W { W(self.0.map(|x| -x), self.1) }
    fn reduce(self) -> W { let mut x = self; if x.0 == [0; 4] { return W([0; 4], 0); } while x.1 > 0 { let [a, b, c, d] = x.0; if (a + c) % 2 != 0 || (b + d) % 2 != 0 { break; } x = W([(b - d) / 2, (a + c) / 2, (b + d) / 2, (c - a) / 2], x.1 - 1); } x }
    fn c(self) -> C { let r = std::f64::consts::FRAC_1_SQRT_2; let [a, b, cc, d] = self.0.map(|x| x as f64); c(a + r * (b - d), cc + r * (b + d)).scale(2f64.powf(-f64::from(self.1) / 2.0)) }
    fn text(self) -> String { let t: Vec<String> = self.0.iter().zip(["", "ω", "ω²", "ω³"]).filter(|x| *x.0 != 0).map(|(v, s)| format!("{v}{s}")).collect(); let n = if t.is_empty() { "0".into() } else { t.join("+").replace("+-", "-") }; if self.1 == 0 { n } else { format!("({n})/√2^{}", self.1) } }
}
fn exact_state(circ: &Circuit) -> R<Vec<W>> {
    if circ.n > 16 { return Err("exact amplitudes are limited to 16 qubits".into()); }
    let over = || "the exact integers overflowed 128 bits".to_string();
    let mut s = vec![W([0; 4], 0); 1 << circ.n];
    s[0] = W([1, 0, 0, 0], 0);
    let turn = |x: W, k: usize| (0..k).fold(x, |x, _| x.mul_w());
    for (at, g) in circ.ops.iter().enumerate() {
        let q = &g.qubits;
        match g.name.as_str() {
            "id" | "barrier" => {}
            "h" => for i in 0..s.len() { if i >> q[0] & 1 == 0 { let j = i | 1 << q[0]; let (a, b) = (s[i], s[j]); let half = |w: W| W(w.0, w.1 + u32::from(w.0 != [0; 4])).reduce(); s[i] = half(a.add(b).ok_or_else(over)?); s[j] = half(a.add(b.neg()).ok_or_else(over)?); } },
            "x" | "cx" | "ccx" | "mcx" => { let t = q[q.len() - 1]; let m: usize = q[..q.len() - 1].iter().map(|c| 1 << c).sum(); for i in 0..s.len() { if i & m == m && i >> t & 1 == 0 { s.swap(i, i | 1 << t); } } }
            "z" | "cz" | "ccz" | "mcz" | "s" | "sdg" | "t" | "tdg" | "cs" | "csdg" => { let m: usize = q.iter().map(|c| 1 << c).sum(); let k = match g.name.as_str() { "s" | "cs" => 2, "sdg" | "csdg" => 6, "t" => 1, "tdg" => 7, _ => 4 }; for (i, x) in s.iter_mut().enumerate() { if i & m == m { *x = turn(*x, k); } } }
            "y" => for i in 0..s.len() { if i >> q[0] & 1 == 0 { let j = i | 1 << q[0]; let (a, b) = (s[i], s[j]); s[i] = turn(b, 6); s[j] = turn(a, 2); } },
            "swap" => for i in 0..s.len() { if i >> q[0] & 1 == 1 && i >> q[1] & 1 == 0 { s.swap(i, i ^ (1 << q[0] | 1 << q[1])); } },
            n => return Err(format!("operation {at} ({n}) is not exact in Clifford+T; only gates with angles that are multiples of π/4 are")),
        }
    }
    Ok(s)
}
fn exact_circuit(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let t0 = std::time::Instant::now();
    let s = exact_state(&circ)?;
    let exact_ms = t0.elapsed().as_secs_f64() * 1e3;
    let t0 = std::time::Instant::now();
    let f = statevector(&circ)?;
    let float_ms = t0.elapsed().as_secs_f64() * 1e3;
    let error = s.iter().zip(&f).map(|(a, b)| (a.c() - *b).abs()).fold(0.0, f64::max);
    let distinct: std::collections::HashSet<W> = s.iter().copied().collect();
    let single: f64 = f.iter().zip(&s).map(|(b, a)| { let r = c(f64::from(b.re as f32), f64::from(b.im as f32)); (r - a.c()).abs() }).fold(0.0, f64::max);
    let same = if let Some(o) = a.get("compare") { let o = exact_state(&Circuit::from_json(o, None)?)?; Some(o == s) } else { None };
    let amps: Vec<J> = s.iter().enumerate().filter(|x| x.1 .0 != [0; 4]).take(64).map(|(i, w)| obj! {"state" => crate::sim::bits_str(i, circ.n), "exact" => w.text(), "denominator_exponent" => w.1 as usize, "re" => w.c().re, "im" => w.c().im}).collect();
    // storage: one small id per amplitude plus the table of distinct exact values
    let id_bytes = if distinct.len() <= 256 { 1 } else { 2.max((distinct.len() as f64).log2().ceil() as usize / 8 + 1) };
    Ok(obj! {"amplitudes" => J::Arr(amps), "largest_float64_error" => error, "largest_float32_error" => single, "distinct_values" => distinct.len(), "dictionary_bytes" => s.len() * id_bytes + distinct.len() * 68, "float_bytes" => s.len() * 16, "exact_ms" => exact_ms, "float_ms" => float_ms, "states_identical" => same})
}

/// Canonical identifiers for floating-point scalars.
fn scalar_table(a: &J) -> R {
    let v = a.arr("values")?;
    if v.len() > 100_000 { return Err("at most 100000 values".into()); }
    let mut ids: HashMap<u64, usize> = HashMap::new();
    let mut table: Vec<u64> = vec![];
    let allow = a.b_or("allow_nan", false);
    let codes = v.iter().map(|x| {
        let f = match x { J::Num(f) => *f, J::Str(s) if s == "-0" => -0.0, J::Str(s) if s == "nan" => f64::NAN, J::Str(s) if s == "inf" => f64::INFINITY, J::Str(s) if s == "-inf" => f64::NEG_INFINITY, _ => return Err("values are numbers, or the words -0, inf, -inf, nan".to_string()) };
        if f.is_nan() && !allow { return Err("NaN is refused; pass allow_nan to store it as one canonical value".into()); }
        let b = if f.is_nan() { 0x7ff8_0000_0000_0000 } else { f.to_bits() };
        Ok(*ids.entry(b).or_insert_with(|| { table.push(b); table.len() - 1 }))
    }).collect::<R<Vec<usize>>>()?;
    let back: Vec<u64> = codes.iter().map(|&i| table[i]).collect();
    // is the table worth it? time a lookup against using the number directly
    let loops = 200;
    let direct = { let x: Vec<f64> = back.iter().map(|b| f64::from_bits(*b)).collect(); let t = std::time::Instant::now(); let mut s = 0.0; for _ in 0..loops { for y in &x { s += std::hint::black_box(*y); } } std::hint::black_box(s); t.elapsed().as_secs_f64() };
    let looked = { let t = std::time::Instant::now(); let mut s = 0.0; for _ in 0..loops { for i in &codes { s += f64::from_bits(table[*std::hint::black_box(i)]); } } std::hint::black_box(s); t.elapsed().as_secs_f64() };
    Ok(obj! {"ids" => codes.clone(), "table_hex" => table.iter().map(|b| format!("{b:016x}")).collect::<Vec<_>>(), "distinct" => table.len(), "bitwise_round_trip" => back.len() == v.len(), "nan_policy" => if allow { "one canonical quiet NaN" } else { "refused" }, "lookup_seconds" => looked, "direct_seconds" => direct, "table_enabled" => looked < direct, "decision" => if looked < direct { "enabled: the lookup was faster in this run" } else { "disabled: using the numbers directly was at least as fast in this run" }})
}

/// Simplify a boolean condition over constants, compile-time flags and measured bits.
fn simplify_condition(a: &J) -> R {
    #[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
    enum B { K(bool), V(String), Not(Box<B>), And(Vec<B>), Or(Vec<B>), Cmp(String, String, i64) }
    fn flat(all: bool, v: Vec<B>) -> B {
        let mut s: BTreeSet<B> = BTreeSet::new();
        for x in v { match x { B::K(k) if k == all => {} B::K(_) => return B::K(!all), B::And(w) if all => s.extend(w), B::Or(w) if !all => s.extend(w), o => { s.insert(o); } } }
        if s.iter().any(|x| s.contains(&not(x.clone()))) { return B::K(!all); }
        // absorption: a and (a or b) = a
        let keep: Vec<B> = s.iter().filter(|x| match x { B::Or(w) if all => !w.iter().any(|y| s.contains(y)), B::And(w) if !all => !w.iter().any(|y| s.contains(y)), _ => true }).cloned().collect();
        match keep.len() { 0 => B::K(all), 1 => keep[0].clone(), _ => if all { B::And(keep) } else { B::Or(keep) } }
    }
    fn not(b: B) -> B { match b { B::K(k) => B::K(!k), B::Not(x) => *x, B::And(v) => flat(false, v.into_iter().map(not).collect()), B::Or(v) => flat(true, v.into_iter().map(not).collect()), B::Cmp(n, o, k) => { let r = match o.as_str() { "==" => "!=", "!=" => "==", "<" => ">=", ">=" => "<", ">" => "<=", _ => ">" }; B::Cmp(n, r.into(), k) } x => B::Not(Box::new(x)) } }
    fn show(b: &B) -> String { let w = |v: &[B], s: &str| v.iter().map(|x| if matches!(x, B::And(_) | B::Or(_)) { format!("({})", show(x)) } else { show(x) }).collect::<Vec<_>>().join(s); match b { B::K(k) => k.to_string(), B::V(s) => s.clone(), B::Not(x) => format!("not {}", show(x)), B::And(v) => w(v, " and "), B::Or(v) => w(v, " or "), B::Cmp(n, o, k) => format!("{n} {o} {k}") } }
    struct P<'a> { t: Vec<String>, i: usize, env: &'a HashMap<String, i64>, d: usize }
    impl P<'_> {
        fn eat(&mut self, s: &str) -> bool { let y = self.t.get(self.i).is_some_and(|x| x == s); self.i += usize::from(y); y }
        fn or(&mut self) -> R<B> { self.d += 1; if self.d > 60 { return Err("condition is nested too deeply".into()); } let mut v = vec![self.and()?]; while self.eat("or") { v.push(self.and()?); } self.d -= 1; Ok(flat(false, v)) }
        fn and(&mut self) -> R<B> { let mut v = vec![self.not()?]; while self.eat("and") { v.push(self.not()?); } Ok(flat(true, v)) }
        fn not(&mut self) -> R<B> { if self.eat("not") { self.d += 1; if self.d > 60 { return Err("condition is nested too deeply".into()); } let x = self.not()?; self.d -= 1; return Ok(not(x)); } self.atom() }
        fn int(&mut self) -> R<(Option<i64>, String)> { let mut total = Some(0i64); let mut name = String::new(); let mut sign = 1; loop { let t = self.t.get(self.i).cloned().ok_or("the condition ends early")?; self.i += 1; let v = t.parse::<i64>().ok().or_else(|| self.env.get(&t).copied()); match v { Some(x) => total = total.and_then(|s| s.checked_add(sign * x)), None if t.starts_with(|c: char| c.is_alphabetic()) && name.is_empty() && total == Some(0) && sign == 1 => { name = t; } None => return Err(format!("unexpected '{t}'")) } if self.eat("+") { sign = 1 } else if self.eat("-") { sign = -1 } else { break } } Ok((if name.is_empty() { Some(total.ok_or("integer overflow")?) } else { None }, name)) }
        fn atom(&mut self) -> R<B> {
            if self.eat("(") { let x = self.or()?; if !self.eat(")") { return Err("missing ')'".into()); } return Ok(x); }
            if self.eat("true") { return Ok(B::K(true)); } if self.eat("false") { return Ok(B::K(false)); }
            let (a, name) = self.int()?;
            let op = self.t.get(self.i).cloned().unwrap_or_default();
            if !matches!(op.as_str(), "==" | "!=" | "<" | ">" | "<=" | ">=") { return Ok(match a { Some(k) => B::K(k != 0), None => B::V(name) }); }
            self.i += 1;
            let (b, other) = self.int()?;
            let test = |x: i64, y: i64| match op.as_str() { "==" => x == y, "!=" => x != y, "<" => x < y, ">" => x > y, "<=" => x <= y, _ => x >= y };
            let flip = |o: &str| match o { "<" => ">", ">" => "<", "<=" => ">=", ">=" => "<=", o => o }.to_string();
            Ok(match (a, b) { (Some(x), Some(y)) => B::K(test(x, y)), (None, Some(y)) => B::Cmp(name, op, y), (Some(x), None) => B::Cmp(other, flip(&op), x), _ => return Err("compare a value with a constant".into()) })
        }
    }
    let src = a.s("condition")?;
    if src.len() > 4000 { return Err("condition is too long".into()); }
    let measured: Vec<String> = if a.has("measured") { a.arr("measured")?.iter().map(|x| x.as_str().map(String::from).ok_or("measured names are text")).collect::<Result<_, _>>()? } else { vec![] };
    let env: HashMap<String, i64> = crate::circuit::bindings(a.get("constants"))?.into_iter().filter(|(k, _)| !measured.contains(k)).map(|(k, v)| (k, v as i64)).collect();
    let mut t: Vec<String> = vec![];
    let ch: Vec<char> = src.chars().collect();
    let mut i = 0;
    while i < ch.len() { let s = i; if ch[i].is_whitespace() { i += 1; continue; } if ch[i].is_alphanumeric() { while i < ch.len() && (ch[i].is_alphanumeric() || matches!(ch[i], '_' | '[' | ']')) { i += 1; } } else { i += if ch.get(i + 1) == Some(&'=') { 2 } else { 1 }; } t.push(ch[s..i].iter().collect()); }
    let mut p = P { t, i: 0, env: &env, d: 0 };
    let b = p.or()?;
    if p.i < p.t.len() { return Err(format!("unexpected '{}'", p.t[p.i])); }
    fn names(b: &B, s: &mut BTreeSet<String>) { match b { B::V(n) | B::Cmp(n, _, _) => { s.insert(n.clone()); } B::Not(x) => names(x, s), B::And(v) | B::Or(v) => v.iter().for_each(|x| names(x, s)), B::K(_) => {} } }
    let mut free = BTreeSet::new();
    names(&b, &mut free);
    let live: Vec<String> = free.iter().filter(|n| measured.contains(n)).cloned().collect();
    Ok(obj! {"simplified" => show(&b), "constant" => if let B::K(k) = b { Some(k) } else { None }, "decided_at" => if live.is_empty() && free.is_empty() { "compile time" } else { "run time" }, "depends_on_measurements" => live, "unbound" => free.into_iter().filter(|n| !measured.contains(n)).collect::<Vec<_>>()})
}

pub const OPS: &[Op] = &[
    Op { name: "symbolic", group: "Symbolic", summary: "Exact shared expression graph: canonical form, partial binding, domain checks and derivatives", run: symbolic,
        ids: "V2-017 CMP-078 ME-016 AR-300 GL-033 V2-016", partial: "CMP-084", example: r#"{"expressions":{"a":"2*theta + pi/4","b":"pi/4 + theta*2","c":"sin(2*theta + pi/4)^2"},"bind":{"theta":0.3},"differentiate":["theta"]}"# },
    Op { name: "expression_cache", group: "Symbolic", summary: "Recompute only the nodes a changed parameter reaches, with provenance", run: expression_cache,
        ids: "API-026 GL-035 MS-026 LUT-15 DATA-033", partial: "", example: r#"{"expressions":{"e":"sin(a)*cos(b) + a^2","f":"cos(b) + 1"},"bindings":[{"a":0.1,"b":0.2},{"a":0.3,"b":0.2},{"a":0.3,"b":0.2},{"a":0.3,"b":0.5}]}"# },
    Op { name: "symbolic_gradient", group: "Symbolic", summary: "Gradient of a circuit whose angles are nonlinear expressions of shared symbols", run: symbolic_gradient,
        ids: "ME-048 REV-037 REV-038 MR-021 CMP-081 QML-021", partial: "GL-041 GL-054", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"rx","qubits":[0],"params":["2*t + pi/8"]},{"gate":"cx","qubits":[0,1]},{"gate":"crz","qubits":[0,1],"params":["t*w"]},{"gate":"ry","qubits":[1],"params":["sin(t)^2"]}]},"bind":{"t":0.4,"w":0.7},"observable":[["ZZ",1],["XI",0.5]]}"# },
    Op { name: "exact_circuit", group: "Symbolic", summary: "Clifford+T circuits with exact integer amplitudes, and the measured floating-point error", run: exact_circuit,
        ids: "ME-036 LUT-02 AR-068 AR-069 AR-070", partial: "", example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "scalar_table", group: "Symbolic", summary: "Bit-exact scalar identifiers with a NaN policy, enabled only when a lookup is faster", run: scalar_table,
        ids: "LUT-01 LUT-03", partial: "", example: r#"{"values":[0.5,"-0",0,0.5,0.7071067811865476,"inf"]}"# },
    Op { name: "simplify_condition", group: "Symbolic", summary: "Simplify integer and boolean conditions while measured bits stay dynamic", run: simplify_condition,
        ids: "CMP-019", partial: "", example: r#"{"condition":"(k + 1 > 2 and c0) or (false and c1) or not (not c0)","constants":{"k":3},"measured":["c0","c1"]}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, obj, run_example as ex};
    fn call(o: &str, a: &str) -> Result<J, String> { crate::call(o, &J::parse(a).unwrap()) }
    fn g<'a>(j: &'a J, p: &str) -> &'a J { p.split('/').fold(j, |j, k| j.get(k).unwrap_or_else(|| panic!("no {k} in {j}"))) }
    #[test]
    fn symbolic__canonical_partial_and_domain() {
        let r = ex("symbolic");
        assert_eq!(g(&r, "expressions/a/node").to_string(), g(&r, "expressions/b/node").to_string());
        assert_eq!(r.f("distinct_expressions").unwrap(), 2.0);
        assert!((g(&r, "expressions/a/value").as_f64().unwrap() - (0.6 + std::f64::consts::FRAC_PI_4)).abs() < 1e-15);
        assert_eq!(g(&r, "expressions/a/derivatives/theta/expression").as_str(), Some("2"));
        let x = 0.6 + std::f64::consts::FRAC_PI_4;
        assert!((g(&r, "expressions/c/derivatives/theta/value").as_f64().unwrap() - 4.0 * x.sin() * x.cos()).abs() < 1e-12);
        let p = call("symbolic", r#"{"expressions":{"e":"a*b + a"},"bind":{"a":"1/3"}}"#).unwrap();
        assert_eq!(g(&p, "expressions/e/free_symbols").to_string(), r#"["b"]"#);
        assert_eq!(g(&p, "expressions/e/bound").as_str(), Some("(1/3)*b + 1/3"));
        let exact = call("symbolic", r#"{"expressions":{"z":"0.1 + 0.2 - 0.3","y":"(x+1)*(x+1)^(-1)","w":"x - x"}}"#).unwrap();
        for (k, v) in [("z", "0"), ("y", "1"), ("w", "0")] { assert_eq!(g(&exact, &format!("expressions/{k}/canonical")).as_str(), Some(v)); }
        for bad in ["2 +", "foo(1)", "a $ b", "import os", "1/0", "(1", "__import__(1)", "a;b"] { assert!(call("symbolic", &format!(r#"{{"expressions":{{"e":"{bad}"}}}}"#)).is_err(), "{bad}"); }
        assert!(call("symbolic", r#"{"expressions":{"e":"ln(x)"},"bind":{"x":-1}}"#).unwrap_err().contains("not defined"));
    }
    /// rows: V2-019
    #[test]
    fn symbolic__partial_bind_leaves_template_and_execution_refuses_unbound() {
        let p = call("symbolic", r#"{"expressions":{"e":"a*b + a"},"bind":{"a":0.5}}"#).unwrap();
        assert_eq!(g(&p, "expressions/e/free_symbols").to_string(), r#"["b"]"#);
        assert_eq!(g(&p, "expressions/e/canonical").as_str(), Some("a + a*b"));
        let err = call("statevector", r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":["a*b + a"]}]},"bind":{"a":0.5}}"#).unwrap_err();
        assert!(err.contains("parameter 'b' has no value"), "{err}");
    }
    #[test]
    fn expression_cache__only_affected_nodes() {
        let r = ex("expression_cache");
        let s = r.arr("steps").unwrap();
        let n = |i: usize| s[i].f("recomputed_nodes").unwrap();
        assert!(n(1) < n(0) && n(2) == 0.0 && n(3) < n(0) && n(3) > 0.0);
        assert!((g(&s[3], "values/f").as_f64().unwrap() - (0.5f64.cos() + 1.0)).abs() < 1e-15);
        let t = call("expression_cache", r#"{"expressions":{"e":"x/3"},"bindings":[{"values":{"x":1},"dtype":"f64"},{"values":{"x":1},"dtype":"f32"},{"values":{"x":1},"dtype":"f64"}]}"#).unwrap();
        let s = t.arr("steps").unwrap();
        assert!(s.iter().all(|x| x.f("reused_nodes").unwrap() == 0.0), "a new number type recomputes everything");
        assert_ne!(g(&s[0], "values/e").to_string(), g(&s[1], "values/e").to_string());
        assert_eq!(call("expression_cache", r#"{"expressions":{"e":"a+b+c*d"},"bindings":[{"a":1,"b":1,"c":1,"d":1}],"trace_limit":2}"#).unwrap().arr("trace").unwrap().len(), 2);
    }
    #[test]
    fn symbolic_gradient__shared_and_nonlinear() {
        let r = ex("symbolic_gradient");
        for (_, x) in r.get("gradients").unwrap().as_obj().unwrap() { assert!(x.f("difference").unwrap() < 1e-6, "{r}"); }
        assert_eq!(g(&r, "gradients/t/used_by").as_f64(), Some(3.0));
        // <Z> after RX(θ) is cos θ
        let a = call("symbolic_gradient", r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":["x^2"]}]},"bind":{"x":0.7},"observable":[["Z",1]]}"#).unwrap();
        assert!((g(&a, "gradients/x/gradient").as_f64().unwrap() + 1.4 * 0.49f64.sin()).abs() < 1e-12);
    }
    #[test]
    fn exact_circuit__identities_are_exact() {
        let r = ex("exact_circuit");
        assert!(r.f("largest_float64_error").unwrap() < 1e-15 && r.f("largest_float32_error").unwrap() > 0.0);
        // (T)^8 = 1, HTTH = (up to nothing) H S H, and a long circuit undone returns exactly |0…0>
        let mut c = crate::circuit::Circuit::new(4);
        let mut rng = crate::num::Rng::new(5);
        for _ in 0..200 { let q = rng.below(4); match rng.below(4) { 0 => { c.g("h", &[q]); } 1 => { c.g("t", &[q]); } 2 => { c.g("cx", &[q, (q + 1) % 4]); } _ => { c.g("s", &[q]); } } }
        let r = crate::call("exact_circuit", &obj! {"circuit" => c.to_json()}).unwrap();
        assert!(r.f("largest_float64_error").unwrap() < 1e-12);
        let inv = c.inverse().unwrap();
        c.ops.extend(inv.ops);
        let r = crate::call("exact_circuit", &obj! {"circuit" => c.to_json(), "compare" => obj! {"qubits" => 4, "ops" => J::Arr(vec![])}}).unwrap();
        assert!(r.b_or("states_identical", false));
        assert_eq!(r.arr("amplitudes").unwrap()[0].s("exact").unwrap(), "1");
        assert!(call("exact_circuit", r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0],"params":[0.3]}]}}"#).is_err());
    }
    #[test]
    fn scalar_table__signed_zero_and_nan() {
        let r = ex("scalar_table");
        let i = r.uints("ids").unwrap();
        assert!(i[0] == i[3] && i[1] != i[2]);
        assert_eq!(r.arr("table_hex").unwrap()[i[1]].as_str(), Some("8000000000000000"));
        assert_eq!(r.b_or("table_enabled", false), r.f("lookup_seconds").unwrap() < r.f("direct_seconds").unwrap());
        assert!(call("scalar_table", r#"{"values":["nan"]}"#).is_err() && call("scalar_table", r#"{"values":["nan"],"allow_nan":true}"#).is_ok());
    }
    #[test]
    fn simplify_condition__static_folds_dynamic_stays() {
        let s = |c: &str| call("simplify_condition", &format!(r#"{{"condition":"{c}","constants":{{"k":3,"c0":1}},"measured":["c0","c1"]}}"#)).unwrap();
        assert_eq!(ex("simplify_condition").s("simplified").unwrap(), "c0");
        assert_eq!(s("c0 and (c0 or c1)").s("simplified").unwrap(), "c0");
        assert_eq!(s("c1 and not c1").s("simplified").unwrap(), "false");
        assert_eq!(s("not (c0 and c1)").s("simplified").unwrap(), s("not c1 or not c0").s("simplified").unwrap());
        assert_eq!(s("k == 3").s("decided_at").unwrap(), "compile time");
        // a measured bit is never replaced by a constant of the same name
        assert_eq!(s("c0").s("decided_at").unwrap(), "run time");
        assert!(call("simplify_condition", r#"{"condition":"c0 and"}"#).is_err());
    }
}
