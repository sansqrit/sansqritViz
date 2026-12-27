//! The `.sq` language: lexer, syntax tree and a sandboxed evaluator that records circuits.
//! Programs have no access to files, the network or the host; file helpers use an in-memory store.
use crate::circuit::{Circuit, Gate, MAX_QUBITS};
use crate::json::{J, R};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};
use std::f64::consts::PI;
use std::rc::Rc;

// ── lexer ───────────────────────────────────────────────────────────────────
#[derive(Clone, Debug, PartialEq)]
enum K { Num(f64), Str(String), Id(String), Sym(&'static str), Line, End }
#[derive(Clone, Debug)]
struct Tok { k: K, line: usize, col: usize }
const SYMS: [&str; 35] = ["|>", "=>", "==", "!=", "<=", ">=", "**", "//", "..", "+=", "-=", "*=", "&&", "||", "(", ")", "[", "]", "{", "}", ",", ";", ":", ".", "+", "-", "*", "/", "%", "=", "<", ">", "^", "!", "@"];
fn lex(src: &str) -> R<Vec<Tok>> {
    if src.len() > 1_000_000 { return Err("SQ-001 line 1:1: source is larger than 1 MB".into()); }
    let ch: Vec<char> = src.chars().collect();
    let (mut i, mut line, mut start, mut depth) = (0, 1, 0, 0i32);
    let mut out: Vec<Tok> = vec![];
    while i < ch.len() {
        let (c, col) = (ch[i], i - start + 1);
        let at = |m: &str| format!("SQ-001 line {line}:{col}: {m}");
        let mut push = |k| out.push(Tok { k, line, col });
        if c == '\n' { if depth <= 0 { push(K::Line); } i += 1; line += 1; start = i; continue; }
        if c.is_whitespace() { i += 1; continue; }
        if c == '#' || (c == '-' && ch.get(i + 1) == Some(&'-') && ch.get(i + 2).is_none_or(|x| x.is_whitespace())) { while i < ch.len() && ch[i] != '\n' { i += 1; } continue; }
        if c == '"' || c == '\'' {
            let mut s = String::new();
            i += 1;
            loop {
                match ch.get(i) {
                    None | Some('\n') => return Err(at("the text is never closed")),
                    Some(&q) if q == c => { i += 1; break; }
                    Some('\\') => { i += 1; s.push(match ch.get(i) { Some('n') => '\n', Some('t') => '\t', Some(&x) => x, None => return Err(at("bad escape")) }); i += 1; }
                    Some(&x) => { s.push(x); i += 1; }
                }
            }
            push(K::Str(s));
            continue;
        }
        if c.is_ascii_digit() || (c == '.' && ch.get(i + 1).is_some_and(char::is_ascii_digit)) {
            let s = i;
            while i < ch.len() && (ch[i].is_ascii_digit() || ch[i] == '_' || (ch[i] == '.' && ch.get(i + 1) != Some(&'.')) || (matches!(ch[i], 'e' | 'E') && ch.get(i + 1).is_some_and(|x| x.is_ascii_digit() || matches!(x, '+' | '-'))) || (matches!(ch[i], '+' | '-') && matches!(ch[i - 1], 'e' | 'E'))) { i += 1; }
            let t: String = ch[s..i].iter().filter(|&&x| x != '_').collect();
            push(K::Num(t.parse().map_err(|_| at(&format!("bad number '{t}'")))?));
            continue;
        }
        if c.is_alphabetic() || c == '_' { let s = i; while i < ch.len() && (ch[i].is_alphanumeric() || ch[i] == '_') { i += 1; } push(K::Id(ch[s..i].iter().collect())); continue; }
        let sym = SYMS.iter().find(|s| s.chars().enumerate().all(|(k, x)| ch.get(i + k) == Some(&x))).ok_or_else(|| at(&format!("unexpected character '{c}'")))?;
        match *sym { "(" | "[" => depth += 1, ")" | "]" => depth -= 1, _ => {} }
        push(K::Sym(sym));
        i += sym.len();
    }
    out.push(Tok { k: K::Line, line, col: 1 });
    out.push(Tok { k: K::End, line, col: 1 });
    Ok(out)
}

// ── syntax tree ─────────────────────────────────────────────────────────────
type Args = (Vec<E>, Vec<(String, E)>);
#[derive(Clone, Debug)]
enum E { Num(f64), Str(String), Bool(bool), Null, Var(String), List(Vec<E>), Dict(Vec<(E, E)>), Call(Box<E>, Args), Index(Box<E>, Box<E>), Slice(Box<E>, Option<Box<E>>, Option<Box<E>>), Attr(Box<E>, String), Un(&'static str, Box<E>), Bin(&'static str, Box<E>, Box<E>), Lambda(Vec<String>, Box<E>), Comp(Box<E>, String, Box<E>, Option<Box<E>>) }
#[derive(Clone, Debug)]
enum S { Set(String, E), SetAt(E, E, E), Expr(E), For(Vec<String>, E, Rc<Vec<L>>), While(E, Rc<Vec<L>>), If(E, Rc<Vec<L>>, Rc<Vec<L>>), Fn(String, Vec<String>, Rc<Vec<L>>), Return(E), Break, Continue, Simulate(Args, Rc<Vec<L>>), Shard(String, usize, usize), Apply(String, Vec<E>) }
#[derive(Clone, Debug)]
pub struct L { line: usize, s: S }

struct P { t: Vec<Tok>, i: usize, depth: usize }
impl P {
    fn k(&self) -> &K { &self.t[self.i.min(self.t.len() - 1)].k }
    fn err<T>(&self, code: &str, m: impl std::fmt::Display) -> R<T> { let t = &self.t[self.i.min(self.t.len() - 1)]; Err(format!("{code} line {}:{}: {m}", t.line, t.col)) }
    fn show(&self) -> String { match self.k() { K::Num(x) => x.to_string(), K::Str(s) => format!("\"{s}\""), K::Id(s) => s.clone(), K::Sym(s) => s.to_string(), K::Line => "end of line".into(), K::End => "end of program".into() } }
    fn sym(&mut self, s: &str) -> bool { let y = matches!(self.k(), K::Sym(x) if *x == s); if y { self.i += 1; } y }
    fn word(&mut self, s: &str) -> bool { let y = matches!(self.k(), K::Id(x) if x == s); if y { self.i += 1; } y }
    fn need(&mut self, s: &str) -> R<()> { if self.sym(s) { Ok(()) } else { self.err("SQ-002", format!("expected '{s}' but found {}", self.show())) } }
    fn name(&mut self) -> R<String> { if let K::Id(s) = self.k() { let s = s.clone(); self.i += 1; Ok(s) } else { self.err("SQ-003", format!("expected a name but found {}", self.show())) } }
    fn lines(&mut self) { while matches!(self.k(), K::Line) || self.sym(";") { if matches!(self.k(), K::Line) { self.i += 1; } } }
    fn block(&mut self) -> R<Rc<Vec<L>>> {
        self.need("{")?;
        self.depth += 1;
        if self.depth > 40 { return self.err("SQ-010", "blocks are nested too deeply"); }
        let mut v = vec![];
        loop { self.lines(); if self.sym("}") { break; } if matches!(self.k(), K::End) { return self.err("SQ-002", "a '{' is never closed"); } v.push(self.stmt()?); self.end()?; }
        self.depth -= 1;
        Ok(Rc::new(v))
    }
    fn end(&mut self) -> R<()> { if matches!(self.k(), K::Line | K::End | K::Sym(";" | "}")) { Ok(()) } else { self.err("SQ-004", format!("unexpected {} after the statement", self.show())) } }
    fn args(&mut self) -> R<Args> {
        let (mut a, mut kw) = (vec![], vec![]);
        while !self.sym(")") {
            if let (K::Id(n), Some(K::Sym("="))) = (self.k().clone(), self.t.get(self.i + 1).map(|t| &t.k)) { self.i += 2; let e = self.expr(0)?; kw.push((n, e)); }
            else { if !kw.is_empty() { return self.err("SQ-005", "positional arguments come before named ones"); } a.push(self.expr(0)?); }
            if !self.sym(",") && !matches!(self.k(), K::Sym(")")) { return self.err("SQ-002", format!("expected ',' or ')' but found {}", self.show())); }
        }
        Ok((a, kw))
    }
    fn params(&mut self) -> R<Vec<String>> { self.need("(")?; let mut v = vec![]; while !self.sym(")") { v.push(self.name()?); if !self.sym(",") { self.need(")")?; break; } } Ok(v) }
    fn whole(&mut self) -> R<usize> { if let K::Num(x) = *self.k() { if x >= 0.0 && x.fract() == 0.0 { self.i += 1; return Ok(x as usize); } } self.err("SQ-006", "expected a whole number") }
    fn stmt(&mut self) -> R<L> {
        let line = self.t[self.i].line;
        let next_paren = matches!(self.t.get(self.i + 1).map(|t| &t.k), Some(K::Sym("(")));
        let word = if let K::Id(s) = self.k() { s.clone() } else { String::new() };
        let s = match word.as_str() {
            "let" => { self.i += 1; let n = self.name()?; self.need("=")?; S::Set(n, self.expr(0)?) }
            "for" => { self.i += 1; let mut v = vec![self.name()?]; while self.sym(",") { v.push(self.name()?); } if !self.word("in") { return self.err("SQ-002", "expected 'in'"); } let e = self.expr(0)?; S::For(v, e, self.block()?) }
            "while" => { self.i += 1; let e = self.expr(0)?; S::While(e, self.block()?) }
            "if" => { self.i += 1; let e = self.expr(0)?; let a = self.block()?; let save = self.i; self.lines(); let b = if self.word("else") { if matches!(self.k(), K::Id(s) if s == "if") { Rc::new(vec![self.stmt()?]) } else { self.block()? } } else { self.i = save; Rc::new(vec![]) }; S::If(e, a, b) }
            "fn" if !next_paren => { self.i += 1; let n = self.name()?; let p = self.params()?; S::Fn(n, p, self.block()?) }
            "return" => { self.i += 1; S::Return(if matches!(self.k(), K::Line | K::Sym("}" | ";")) { E::Null } else { self.expr(0)? }) }
            "break" => { self.i += 1; S::Break } "continue" => { self.i += 1; S::Continue }
            "simulate" => { self.i += 1; self.need("(")?; let a = self.args()?; S::Simulate(a, self.block()?) }
            "shard" if !next_paren => { self.i += 1; let n = self.name()?; self.need("[")?; let a = self.whole()?; self.need("..")?; let b = self.whole()?; self.need("]")?; if b < a { return self.err("SQ-006", "the block ends before it starts"); } S::Shard(n, a, b) }
            "apply" if !next_paren => { self.i += 1; let g = self.name()?; if !self.word("on") { return self.err("SQ-002", "expected 'on'"); } let mut v = vec![self.expr(0)?]; while self.sym(",") { v.push(self.expr(0)?); } while let K::Id(_) = self.k() { self.i += 1; self.need("=")?; self.i += 1; } S::Apply(g, v) }
            _ => {
                let e = self.expr(0)?;
                let op = ["+=", "-=", "*="].iter().find(|s| matches!(self.k(), K::Sym(x) if x == *s)).copied();
                if op.is_some() || matches!(self.k(), K::Sym("=")) {
                    self.i += 1;
                    let mut v = self.expr(0)?;
                    if let Some(o) = op { v = E::Bin(match o { "+=" => "+", "-=" => "-", _ => "*" }, Box::new(e.clone()), Box::new(v)); }
                    match e { E::Var(n) => S::Set(n, v), E::Index(a, i) => S::SetAt(*a, *i, v), _ => return self.err("SQ-007", "this cannot be assigned to") }
                } else { S::Expr(e) }
            }
        };
        Ok(L { line, s })
    }
    fn expr(&mut self, min: u8) -> R<E> {
        self.depth += 1;
        if self.depth > 60 { return self.err("SQ-010", "the expression is nested too deeply"); }
        let mut a = if self.word("not") || self.sym("!") { E::Un("not", Box::new(self.expr(4)?)) } else if self.sym("-") { E::Un("-", Box::new(self.expr(8)?)) } else if self.sym("+") { self.expr(8)? } else { self.atom()? };
        loop {
            let (op, p): (&'static str, u8) = match self.k() {
                K::Sym("|>") => ("|>", 1), K::Sym("||") => ("or", 2), K::Sym("&&") => ("and", 3),
                K::Sym(s @ ("==" | "!=" | "<" | ">" | "<=" | ">=")) => (s, 5), K::Sym(s @ ("+" | "-")) => (s, 6), K::Sym(s @ ("*" | "/" | "%" | "//")) => (s, 7), K::Sym("**" | "^") => ("**", 9),
                K::Id(s) if s == "or" => ("or", 2), K::Id(s) if s == "and" => ("and", 3), K::Id(s) if s == "in" => ("in", 5), _ => break,
            };
            if p < min { break; }
            // "in" after a loop variable belongs to the loop
            self.i += 1;
            let b = self.expr(if op == "**" { p } else { p + 1 })?;
            a = E::Bin(op, Box::new(a), Box::new(b));
        }
        self.depth -= 1;
        Ok(a)
    }
    fn atom(&mut self) -> R<E> {
        let mut e = match self.k().clone() {
            K::Num(x) => { self.i += 1; E::Num(x) }
            K::Str(s) => { self.i += 1; E::Str(s) }
            K::Id(s) => { self.i += 1; match s.as_str() { "true" | "True" => E::Bool(true), "false" | "False" => E::Bool(false), "null" | "None" => E::Null, "PI" | "pi" => E::Num(PI), "fn" => { let p = self.params()?; self.need("=>")?; E::Lambda(p, Box::new(self.expr(2)?)) } _ => E::Var(s) } }
            K::Sym("(") => { self.i += 1; let mut v = vec![]; let mut tuple = false; while !self.sym(")") { v.push(self.expr(0)?); if self.sym(",") { tuple = true; } else { self.need(")")?; break; } } if v.len() == 1 && !tuple { v.remove(0) } else { E::List(v) } }
            K::Sym("[") => {
                self.i += 1;
                if self.sym("]") { E::List(vec![]) } else {
                    let first = self.expr(0)?;
                    if self.word("for") {
                        let v = self.name()?;
                        if !self.word("in") { return self.err("SQ-002", "expected 'in'"); }
                        let it = self.expr(0)?;
                        let c = if self.word("if") { Some(Box::new(self.expr(0)?)) } else { None };
                        self.need("]")?;
                        E::Comp(Box::new(first), v, Box::new(it), c)
                    } else { let mut v = vec![first]; while self.sym(",") { if matches!(self.k(), K::Sym("]")) { break; } v.push(self.expr(0)?); } self.need("]")?; E::List(v) }
                }
            }
            K::Sym("{") => { self.i += 1; let mut v = vec![]; loop { while matches!(self.k(), K::Line) { self.i += 1; } if self.sym("}") { break; } let k = self.expr(0)?; self.need(":")?; v.push((k, self.expr(0)?)); while matches!(self.k(), K::Line) { self.i += 1; } if !self.sym(",") { self.need("}")?; break; } } E::Dict(v) }
            _ => return self.err("SQ-008", format!("expected a value but found {}", self.show())),
        };
        loop {
            if self.sym("(") { e = E::Call(Box::new(e), self.args()?); }
            else if self.sym(".") { e = E::Attr(Box::new(e), self.name()?); }
            else if self.sym("[") {
                let a = if matches!(self.k(), K::Sym(":")) { None } else { Some(Box::new(self.expr(0)?)) };
                if self.sym(":") { let b = if matches!(self.k(), K::Sym("]")) { None } else { Some(Box::new(self.expr(0)?)) }; self.need("]")?; e = E::Slice(Box::new(e), a, b); }
                else { self.need("]")?; e = E::Index(Box::new(e), a.ok_or("SQ-008: empty index")?); }
            } else { return Ok(e); }
        }
    }
}
pub fn parse(src: &str) -> R<Vec<L>> {
    let mut p = P { t: lex(src)?, i: 0, depth: 0 };
    let mut v = vec![];
    loop { p.lines(); if matches!(p.k(), K::End) { return Ok(v); } p.depth = 0; v.push(p.stmt()?); p.end()?; }
}
fn tree(v: &[L]) -> J {
    J::Arr(v.iter().map(|l| {
        let (kind, name, body): (&str, Option<String>, Option<J>) = match &l.s {
            S::Set(n, _) => ("assign", Some(n.clone()), None), S::SetAt(..) => ("assign_item", None, None), S::Expr(E::Call(f, _)) => ("call", if let E::Var(n) = &**f { Some(n.clone()) } else { None }, None), S::Expr(_) => ("expression", None, None),
            S::For(v, _, b) => ("for", Some(v.join(",")), Some(tree(b))), S::While(_, b) => ("while", None, Some(tree(b))), S::If(_, a, b) => ("if", None, Some(J::Arr(vec![tree(a), tree(b)]))), S::Fn(n, _, b) => ("function", Some(n.clone()), Some(tree(b))),
            S::Return(_) => ("return", None, None), S::Break => ("break", None, None), S::Continue => ("continue", None, None), S::Simulate(_, b) => ("simulate", None, Some(tree(b))), S::Shard(n, ..) => ("block", Some(n.clone()), None), S::Apply(g, _) => ("apply", Some(g.clone()), None),
        };
        let mut o = vec![("kind".to_string(), J::from(kind)), ("line".into(), J::from(l.line))];
        if let Some(n) = name { o.push(("name".into(), J::from(n))); }
        if let Some(b) = body { o.push(("body".into(), b)); }
        J::Obj(o)
    }).collect())
}

// ── evaluator ───────────────────────────────────────────────────────────────
#[derive(Clone, Debug)]
enum V { Num(f64), Str(String), Bool(bool), Null, List(Vec<V>), Dict(Vec<(String, V)>), Q(Vec<usize>), Lam(Rc<(Vec<String>, E)>), Fun(Rc<(Vec<String>, Rc<Vec<L>>)>), Sdk(String) }
impl V {
    fn text(&self) -> String { match self { V::Num(x) => J::from(*x).to_string(), V::Str(s) => s.clone(), V::Bool(b) => b.to_string(), V::Null => "null".into(), V::Lam(_) | V::Fun(_) => "<function>".into(), V::Sdk(s) => format!("<{s}: not available here>"), V::Q(q) => format!("q{q:?}"), other => other.json().to_string() } }
    fn json(&self) -> J { match self { V::Num(x) => J::from(*x), V::Str(s) => J::from(s.as_str()), V::Bool(b) => J::from(*b), V::Null => J::Null, V::List(v) => J::Arr(v.iter().map(V::json).collect()), V::Dict(d) => J::Obj(d.iter().map(|(k, v)| (k.clone(), v.json())).collect()), V::Q(q) => J::from(q.clone()), other => J::from(other.text()) } }
    fn of(j: &J) -> V { match j { J::Null => V::Null, J::Bool(b) => V::Bool(*b), J::Num(x) => V::Num(*x), J::Str(s) => V::Str(s.clone()), J::Arr(a) => V::List(a.iter().map(V::of).collect()), J::Obj(o) => V::Dict(o.iter().map(|(k, v)| (k.clone(), V::of(v))).collect()) } }
    fn truth(&self) -> bool { match self { V::Num(x) => *x != 0.0, V::Str(s) => !s.is_empty(), V::Bool(b) => *b, V::Null => false, V::List(v) => !v.is_empty(), V::Dict(d) => !d.is_empty(), _ => true } }
    fn num(&self) -> R<f64> { match self { V::Num(x) => Ok(*x), V::Bool(b) => Ok(f64::from(u8::from(*b))), _ => Err(format!("expected a number, got {}", self.text())) } }
    fn same(&self, o: &V) -> bool { match (self, o) { (V::Num(a), V::Num(b)) => a == b, (V::Bool(a), V::Bool(b)) => a == b, (V::Null, V::Null) => true, (V::Str(a), V::Str(b)) => a == b, (V::Q(a), V::Q(b)) => a == b, (V::List(a), V::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.same(y)), (V::Dict(_), V::Dict(_)) => self.json() == o.json(), _ => false } }
}
enum Flow { Next, Break, Continue, Return(V) }
pub struct Noise { at: usize, q: usize, kind: &'static str, p: f64 }
pub struct Block { pub circuit: Circuit, pub lines: Vec<usize>, pub noise: Vec<Noise>, pub settings: J }
struct Run { env: Vec<HashMap<String, V>>, blocks: Vec<Block>, open: bool, out: Vec<String>, files: HashMap<String, V>, missing: BTreeMap<String, usize>, reports: BTreeMap<String, usize>, steps: usize, line: usize, execute: bool, seed: usize, calls: usize }

/// SDK status helpers: they describe the Python SDK's internals and change no result.
const REPORTS: [&str; 24] = ["lookup_profile", "hierarchical_report", "shards", "hardware_payload_summary", "hardware_targets", "explain_120_qubits_dense", "current_engine", "sansqrit_backends", "sansqrit_doctor", "troubleshooting", "lookup_architecture", "research_gaps", "qasm3_mid_circuit_template", "gpu_capabilities", "gpu_memory_estimate", "cuquantum_recommendation", "distributed_capabilities", "conformance_report", "qec_codes", "qec_logical_resource_estimate", "qec_stim_surface_task", "print_config", "engine_info", "version"];
fn gate_of(n: &str) -> Option<&'static str> {
    Some(match n {
        "H" => "h", "X" => "x", "Y" => "y", "Z" => "z", "S" => "s", "T" => "t", "I" => "id", "Sdg" => "sdg", "Tdg" => "tdg", "SX" => "sx", "SXdg" => "sxdg", "Rx" | "RX" => "rx", "Ry" | "RY" => "ry", "Rz" | "RZ" => "rz", "Phase" | "P" => "p", "U3" | "U" => "u",
        "CNOT" | "CX" => "cx", "CY" => "cy", "CZ" => "cz", "CH" => "ch", "CP" => "cp", "CRx" => "crx", "CRy" => "cry", "CRz" => "crz", "CU" => "cu", "SWAP" => "swap", "iSWAP" => "iswap", "RXX" => "rxx", "RYY" => "ryy", "RZZ" => "rzz", "RZX" => "rzx", "ECR" => "ecr", "DCX" => "dcx",
        "MS" => "rxx", "Toffoli" | "CCX" => "ccx", "CCZ" => "ccz", "Fredkin" | "CSWAP" => "cswap", "MCX" => "mcx", "MCZ" => "mcz", _ => return None,
    })
}
fn arity(g: &str) -> usize { match g { "rx" | "ry" | "rz" | "p" | "cp" | "crx" | "cry" | "crz" | "rxx" | "ryy" | "rzz" | "rzx" => 1, "u" | "cu" => 3, _ => 0 } }

impl Run {
    fn fail<T>(&self, code: &str, m: impl std::fmt::Display) -> R<T> { Err(format!("{code} line {}:1: {m}", self.line)) }
    fn step(&mut self) -> R<()> { self.steps += 1; if self.steps > 2_000_000 { return self.fail("SQ-040", "the program exceeds its step limit"); } Ok(()) }
    fn get(&self, n: &str) -> Option<&V> { self.env.iter().rev().find_map(|e| e.get(n)) }
    fn set(&mut self, n: &str, v: V) { if let Some(e) = self.env.iter_mut().rev().find(|e| e.contains_key(n)) { e.insert(n.into(), v); } else if let Some(e) = self.env.last_mut() { e.insert(n.into(), v); } }
    fn body(&mut self, v: &[L]) -> R<Flow> { for l in v { self.line = l.line; self.step()?; match self.stmt(&l.s)? { Flow::Next => {} f => return Ok(f) } } Ok(Flow::Next) }
    fn stmt(&mut self, s: &S) -> R<Flow> {
        match s {
            S::Set(n, e) => { let v = self.eval(e)?; self.set(n, v); }
            S::SetAt(a, i, e) => { let (i, v) = (self.eval(i)?, self.eval(e)?); let E::Var(n) = a else { return self.fail("SQ-007", "only a named list or dictionary can be changed"); }; let mut t = self.get(n).cloned().unwrap_or(V::Null); match (&mut t, &i) { (V::List(l), V::Num(k)) if *k >= 0.0 && (*k as usize) < l.len() => l[*k as usize] = v, (V::Dict(d), V::Str(k)) => { if let Some(x) = d.iter_mut().find(|x| &x.0 == k) { x.1 = v; } else { d.push((k.clone(), v)); } } _ => return self.fail("SQ-014", "index is out of range") } self.set(n, t); }
            S::Expr(e) => { self.eval(e)?; }
            S::For(names, it, b) => { let items = self.eval(it)?; for x in self.items(items)? { self.step()?; if names.len() == 1 { self.set(&names[0], x); } else if let V::List(v) = x { if v.len() != names.len() { return self.fail("SQ-035", "the loop variables do not match the items"); } for (n, x) in names.iter().zip(v) { self.set(n, x); } } match self.body(b)? { Flow::Break => break, Flow::Return(v) => return Ok(Flow::Return(v)), _ => {} } } }
            S::While(c, b) => while self.eval(c)?.truth() { self.step()?; match self.body(b)? { Flow::Break => break, Flow::Return(v) => return Ok(Flow::Return(v)), _ => {} } },
            S::If(c, a, b) => { let t = self.eval(c)?.truth(); return self.body(if t { a } else { b }); }
            S::Fn(n, p, b) => self.set(n, V::Fun(Rc::new((p.clone(), b.clone())))),
            S::Return(e) => return Ok(Flow::Return(self.eval(e)?)),
            S::Break => return Ok(Flow::Break), S::Continue => return Ok(Flow::Continue),
            S::Shard(n, a, b) => { self.range_ok(*b)?; self.set(n, V::Q((*a..=*b).collect())); }
            S::Apply(g, qs) => { let v = qs.iter().map(|e| self.eval(e)).collect::<R<Vec<_>>>()?; let Some(gate) = gate_of(g) else { return self.fail("SQ-020", format!("unknown gate '{g}'")); }; self.gate(gate, &v)?; }
            S::Simulate((a, kw), b) => {
                if self.open { return self.fail("SQ-030", "simulate blocks cannot be nested"); }
                let n = a.first().map_or(Ok(V::Num(0.0)), |e| self.eval(e))?.num()?;
                if !(n >= 1.0 && n.fract() == 0.0 && n <= MAX_QUBITS as f64) { return self.fail("SQ-012", format!("qubit count is 1 to {MAX_QUBITS}")); }
                let settings = J::Obj(kw.iter().map(|(k, e)| Ok((k.clone(), self.eval(e)?.json()))).collect::<R<_>>()?);
                self.seed = settings.u_max("seed", 1, u32::MAX as usize).unwrap_or(1);
                self.blocks.push(Block { circuit: Circuit::new(n as usize), lines: vec![], noise: vec![], settings });
                self.open = true;
                self.env.push(HashMap::new());
                let f = self.body(b);
                self.env.pop();
                self.open = false;
                return f;
            }
        }
        Ok(Flow::Next)
    }
    fn items(&self, v: V) -> R<Vec<V>> { Ok(match v { V::List(v) => v, V::Q(q) => q.into_iter().map(|x| V::Q(vec![x])).collect(), V::Dict(d) => d.into_iter().map(|x| V::Str(x.0)).collect(), V::Str(s) => s.chars().map(|c| V::Str(c.to_string())).collect(), o => return self.fail("SQ-035", format!("cannot loop over {}", o.text())) }) }
    fn cur(&mut self) -> R<&mut Block> { if !self.open { return self.fail("SQ-030", "quantum operations belong inside a simulate block"); } self.blocks.last_mut().ok_or_else(|| "no block".into()) }
    fn range_ok(&mut self, q: usize) -> R<()> { let line = self.line; let n = self.cur()?.circuit.n; if q >= n { return Err(format!("SQ-014 line {line}:1: qubit {q} is outside the {n}-qubit register")); } Ok(()) }
    fn qubits(&mut self, v: &V) -> R<Vec<usize>> { let q = match v { V::Q(q) => q.clone(), V::Num(x) if *x >= 0.0 && x.fract() == 0.0 => vec![*x as usize], V::List(l) => l.iter().map(|x| self.qubits(x)).collect::<R<Vec<_>>>()?.concat(), o => return self.fail("SQ-013", format!("expected a qubit, got {}", o.text())) }; for &x in &q { self.range_ok(x)?; } Ok(q) }
    fn push(&mut self, g: Gate) -> R<()> { for (k, q) in g.qubits.iter().enumerate() { if g.qubits[..k].contains(q) { return self.fail("SQ-015", "the same qubit is used twice in one gate"); } } if let Err(e) = crate::circuit::resolve(&g) { return self.fail("SQ-016", e); } let line = self.line; let b = self.cur()?; if b.circuit.ops.len() >= 200_000 { return Err("SQ-040: the circuit is too large".into()); } b.circuit.ops.push(g); b.lines.push(line); Ok(()) }
    fn gate(&mut self, g: &'static str, a: &[V]) -> R<()> {
        let mut k = arity(g);
        let mut extra = vec![];
        if g == "rxx" && a.len() == 2 { k = 0; extra = vec![PI / 2.0]; } // the Mølmer–Sørensen form has a fixed angle
        if a.len() <= k { return self.fail("SQ-020", format!("{g} needs qubits and {k} parameter(s)")); }
        let (qs, ps) = a.split_at(a.len() - k);
        let mut p = ps.iter().map(V::num).collect::<R<Vec<_>>>().or_else(|e| self.fail("SQ-004", e))?;
        p.extend(extra);
        let groups = qs.iter().map(|v| self.qubits(v)).collect::<R<Vec<_>>>()?;
        if matches!(g, "h" | "x" | "y" | "z" | "s" | "t" | "id" | "sdg" | "tdg" | "sx" | "sxdg" | "rx" | "ry" | "rz" | "p" | "u") { for q in groups.concat() { self.push(Gate::p(g, &[q], &p))?; } return Ok(()); }
        self.push(Gate::p(g, &groups.concat(), &p))
    }
    fn call_fn(&mut self, f: &V, a: Vec<V>) -> R<V> {
        self.step()?;
        self.calls += 1;
        let max_calls = if cfg!(debug_assertions) { 20 } else { 64 };
        if self.calls > max_calls { return self.fail("SQ-041", "function calls are nested too deeply"); }
        let bind = |p: &[String], a: Vec<V>| -> R<HashMap<String, V>> { if p.len() != a.len() { return Err(format!("the function takes {} argument(s), got {}", p.len(), a.len())); } Ok(p.iter().cloned().zip(a).collect()) };
        let r = match f {
            V::Lam(l) => { self.env.push(bind(&l.0, a)?); let r = self.eval(&l.1); self.env.pop(); r }
            V::Fun(l) => { self.env.push(bind(&l.0, a)?); let r = self.body(&l.1.clone()); self.env.pop(); r.map(|f| if let Flow::Return(v) = f { v } else { V::Null }) }
            o => self.fail("SQ-020", format!("{} is not a function", o.text())),
        };
        self.calls -= 1;
        r
    }
    fn eval(&mut self, e: &E) -> R<V> {
        self.step()?;
        Ok(match e {
            E::Num(x) => V::Num(*x), E::Str(s) => V::Str(s.clone()), E::Bool(b) => V::Bool(*b), E::Null => V::Null,
            E::Var(n) => match self.get(n) { Some(v) => v.clone(), None => return self.fail("SQ-009", format!("'{n}' is not defined")) },
            E::List(v) => V::List(v.iter().map(|x| self.eval(x)).collect::<R<_>>()?),
            E::Dict(v) => V::Dict(v.iter().map(|(k, x)| Ok((self.eval(k)?.text(), self.eval(x)?))).collect::<R<_>>()?),
            E::Lambda(p, b) => V::Lam(Rc::new((p.clone(), (**b).clone()))),
            E::Comp(x, n, it, c) => { let items = self.eval(it)?; let items = self.items(items)?; self.env.push(HashMap::new()); let mut out = vec![]; for i in items { if let Some(e) = self.env.last_mut() { e.insert(n.clone(), i); } if let Some(c) = c { if !self.eval(c)?.truth() { continue; } } out.push(self.eval(x)?); } self.env.pop(); V::List(out) }
            E::Un("-", x) => V::Num(-self.eval(x)?.num()?), E::Un(_, x) => V::Bool(!self.eval(x)?.truth()),
            E::Bin("and", a, b) => { let x = self.eval(a)?; if x.truth() { self.eval(b)? } else { x } }
            E::Bin("or", a, b) => { let x = self.eval(a)?; if x.truth() { x } else { self.eval(b)? } }
            E::Bin("|>", a, b) => { let x = self.eval(a)?; match &**b { E::Call(f, (args, kw)) => { let mut v = vec![x]; for y in args { v.push(self.eval(y)?); } let kw = kw.iter().map(|(k, e)| Ok((k.clone(), self.eval(e)?))).collect::<R<Vec<_>>>()?; if let E::Var(n) = &**f { return self.named(n, v, kw); } let f = self.eval(f)?; self.call_fn(&f, v)? } E::Var(n) => self.named(n, vec![x], vec![])?, f => { let f = self.eval(f)?; self.call_fn(&f, vec![x])? } } }
            E::Bin(op, a, b) => {
                let (x, y) = (self.eval(a)?, self.eval(b)?);
                if let V::Sdk(n) = &x { return Ok(V::Sdk(n.clone())); }
                match (*op, &x, &y) {
                    ("==", ..) => V::Bool(x.same(&y)), ("!=", ..) => V::Bool(!x.same(&y)),
                    ("in", _, V::Dict(d)) => V::Bool(d.iter().any(|k| k.0 == x.text())), ("in", V::Str(s), V::Str(t)) => V::Bool(t.contains(s.as_str())), ("in", _, V::Sdk(n)) => V::Sdk(n.clone()), ("in", ..) => V::Bool(self.items(y)?.iter().any(|i| i.same(&x))),
                    ("+", V::Str(s), _) => V::Str(format!("{s}{}", y.text())), ("+", _, V::Str(s)) => V::Str(format!("{}{s}", x.text())), ("+", V::List(p), V::List(q)) => V::List(p.iter().chain(q).cloned().collect()),
                    ("<", V::Str(p), V::Str(q)) => V::Bool(p < q), (">", V::Str(p), V::Str(q)) => V::Bool(p > q),
                    ("*", V::List(p), V::Num(k)) => { if p.len() as f64 * k > 100_000.0 { return self.fail("SQ-040", "the list is too long"); } V::List((0..k.max(0.0) as usize).flat_map(|_| p.clone()).collect()) }
                    _ => {
                        let (p, q) = (x.num().or_else(|m| self.fail("SQ-004", m))?, y.num().or_else(|m| self.fail("SQ-004", m))?);
                        if matches!(*op, "/" | "%" | "//") && q == 0.0 { return self.fail("SQ-004", "division by zero"); }
                        match *op { "+" => V::Num(p + q), "-" => V::Num(p - q), "*" => V::Num(p * q), "/" => V::Num(p / q), "%" => V::Num(p.rem_euclid(q)), "//" => V::Num((p / q).floor()), "**" => V::Num(p.powf(q)), "<" => V::Bool(p < q), ">" => V::Bool(p > q), "<=" => V::Bool(p <= q), _ => V::Bool(p >= q) }
                    }
                }
            }
            E::Index(a, i) => { let (a, i) = (self.eval(a)?, self.eval(i)?); match (&a, &i) {
                (V::Sdk(n), _) => V::Sdk(n.clone()),
                (V::Dict(d), _) => match d.iter().find(|x| x.0 == i.text()) { Some(x) => x.1.clone(), None => return self.fail("SQ-014", format!("no entry '{}'", i.text())) },
                (V::List(_) | V::Q(_) | V::Str(_), V::Num(k)) => { let v = self.items(a.clone())?; let k = if *k < 0.0 { *k + v.len() as f64 } else { *k }; if k < 0.0 || k.fract() != 0.0 || k as usize >= v.len() { return self.fail("SQ-014", format!("index {} is out of range (length {})", i.text(), v.len())); } v[k as usize].clone() }
                _ => return self.fail("SQ-014", format!("cannot index {}", a.text())) } }
            E::Slice(a, x, y) => { let a = self.eval(a)?; let v = self.items(a.clone())?; let mut at = |e: &Option<Box<E>>, d: usize| -> R<usize> { Ok(match e { None => d, Some(e) => { let k = self.eval(e)?.num()?; if k < 0.0 { (v.len() as f64 + k).max(0.0) as usize } else { (k as usize).min(v.len()) } } }) }; let (s, t) = (at(x, 0)?, at(y, v.len())?); let part = v[s.min(t)..t].to_vec(); if matches!(a, V::Str(_)) { V::Str(part.iter().map(V::text).collect()) } else if let V::Q(q) = a { V::Q(q[s.min(t)..t].to_vec()) } else { V::List(part) } }
            E::Attr(a, n) => match self.eval(a)? { V::Sdk(s) => V::Sdk(s), V::Dict(d) => match d.iter().find(|x| &x.0 == n) { Some(x) => x.1.clone(), None => return self.fail("SQ-009", format!("no field '{n}'")) }, o => return self.fail("SQ-009", format!("{} has no field '{n}'", o.text())) },
            E::Call(f, (args, kw)) => {
                let a = args.iter().map(|x| self.eval(x)).collect::<R<Vec<_>>>()?;
                let kw = kw.iter().map(|(k, e)| Ok((k.clone(), self.eval(e)?))).collect::<R<Vec<_>>>()?;
                match &**f {
                    E::Var(n) => self.named(n, a, kw)?,
                    E::Attr(o, m) => { let t = self.eval(o)?; match (&t, m.as_str()) {
                        (V::Sdk(s), _) => V::Sdk(s.clone()), (V::Dict(d), "keys") => V::List(d.iter().map(|x| V::Str(x.0.clone())).collect()), (V::Dict(d), "values") => V::List(d.iter().map(|x| x.1.clone()).collect()), (V::Dict(d), "items") => V::List(d.iter().map(|x| V::List(vec![V::Str(x.0.clone()), x.1.clone()])).collect()),
                        (V::Dict(d), "get") => a.first().and_then(|k| d.iter().find(|x| x.0 == k.text())).map(|x| x.1.clone()).or_else(|| a.get(1).cloned()).unwrap_or(V::Null),
                        (V::List(l), "append") => { let E::Var(n) = &**o else { return self.fail("SQ-007", "append needs a named list"); }; let mut l = l.clone(); l.extend(a); self.set(n, V::List(l)); V::Null }
                        _ => return self.fail("SQ-020", format!("unknown method '{m}'")) } }
                    other => { let f = self.eval(other)?; self.call_fn(&f, a)? }
                }
            }
        })
    }
    /// Result of an engine operation; compile-only runs return a placeholder.
    fn engine(&mut self, op: &str, args: &J) -> R<V> { if !self.execute { return Ok(V::Sdk(format!("{op} result"))); } crate::call(op, args).map(|j| V::of(&j)).or_else(|e| self.fail("SQ-050", e)) }
    fn density(&mut self) -> R<Vec<f64>> {
        let b = self.cur()?;
        if b.circuit.n > crate::sim::MAX_DM { return self.fail("SQ-050", "noise needs a density matrix, which stops at 12 qubits"); }
        let mut d = crate::sim::Density::new(b.circuit.n)?;
        for i in 0..=b.circuit.ops.len() {
            for n in b.noise.iter().filter(|n| n.at == i) { d.channel(n.q, &crate::sim::kraus(n.kind, n.p)?); }
            if let Some(g) = b.circuit.ops.get(i) { let (c, t, m) = crate::circuit::resolve(g)?; d.unitary(&c, &t, &m); }
        }
        Ok(d.probs())
    }
    /// Wide circuits with little entanglement: exact tensor-train sampling, refused if anything was discarded.
    fn chain(&mut self, shots: usize) -> R<V> {
        let seed = self.seed as u64;
        let b = self.cur()?;
        let chi = b.settings.u_max("max_bond_dim", 64, 256)?;
        if b.circuit.n > 256 || shots > 100_000 { return Err("too wide for the tensor-train method".into()); }
        let mut m = crate::repr::Mps::new(b.circuit.n);
        for g in &b.circuit.ops { m.gate(g, chi)?; if m.discarded > 1e-9 { return Err("the circuit is too entangled for this bond limit".into()); } }
        let mut counts: BTreeMap<String, f64> = BTreeMap::new();
        for s in m.sample(shots, &mut crate::num::Rng::new(seed)) { *counts.entry(s.iter().rev().map(|b| if *b == 1 { '1' } else { '0' }).collect()).or_insert(0.0) += 1.0; }
        Ok(V::Dict(counts.into_iter().map(|(k, v)| (k, V::Num(v))).collect()))
    }
    fn named(&mut self, n: &str, a: Vec<V>, kw: Vec<(String, V)>) -> R<V> {
        if let Some(f @ (V::Fun(_) | V::Lam(_))) = self.get(n).cloned() { return self.call_fn(&f, a); }
        if let Some(g) = gate_of(n) { self.gate(g, &a)?; return Ok(V::Null); }
        if let Some(g) = n.strip_suffix("_all").and_then(gate_of) { let q = (0..self.cur()?.circuit.n).collect(); let mut v = vec![V::Q(q)]; v.extend(a); self.gate(g, &v)?; return Ok(V::Null); }
        let key = |k: &str| kw.iter().find(|x| x.0 == k).map(|x| &x.1);
        let num = |i: usize| -> R<f64> { a.get(i).ok_or_else(|| format!("{n} is missing argument {}", i + 1))?.num() };
        let shots = key("shots").map_or(Ok(1024.0), V::num)?;
        let one = |f: fn(f64) -> f64| -> R<V> { let y = f(num(0)?); if y.is_finite() { Ok(V::Num(y)) } else { Err(format!("SQ-004: {n} is not defined there")) } };
        Ok(match n {
            "print" => { let t = a.iter().map(V::text).collect::<Vec<_>>().join(" "); if self.out.len() < 1000 { self.out.push(t.chars().take(4000).collect()); } V::Null }
            "quantum_register" | "qubits" => { let k = num(0)? as usize; if k == 0 { return self.fail("SQ-012", "a register needs at least one qubit"); } self.range_ok(k - 1)?; V::Q((0..k).collect()) }
            "shard" => { let (x, y) = (num(1)? as usize, num(2)? as usize); if y < x { return self.fail("SQ-006", "the block ends before it starts"); } self.range_ok(y)?; V::Q((x..=y).collect()) }
            "apply_block" => { let g = a.first().map(V::text).unwrap_or_default(); let Some(g) = gate_of(&g) else { return self.fail("SQ-020", format!("unknown gate '{g}'")); }; self.gate(g, &a[1..])?; V::Null }
            "qft" | "iqft" => { let q = match a.first() { Some(v) => self.qubits(v)?, None => (0..self.cur()?.circuit.n).collect() }; let k = q.len(); let mut c = Circuit::new(self.cur()?.circuit.n); for i in (0..k).rev() { c.g("h", &[q[i]]); for j in (0..i).rev() { c.r("cp", &[q[j], q[i]], &[PI / 2f64.powi((i - j) as i32)]); } } for i in 0..k / 2 { c.g("swap", &[q[i], q[k - 1 - i]]); } if n == "iqft" { c = c.inverse()?; } for g in c.ops { self.push(g)?; } V::Null }
            "noise_depolarize" | "noise_bit_flip" | "noise_phase_flip" | "noise_amplitude_damping" | "noise_phase_damping" => {
                let kind = match n { "noise_depolarize" => "depolarizing", "noise_bit_flip" => "bit_flip", "noise_phase_flip" => "phase_flip", "noise_amplitude_damping" => "amplitude_damping", _ => "phase_damping" };
                let p = num(1)?;
                if !(0.0..=1.0).contains(&p) { return self.fail("SQ-016", "a noise strength is between 0 and 1"); }
                for q in self.qubits(&a[0])? { let b = self.cur()?; b.noise.push(Noise { at: b.circuit.ops.len(), q, kind, p }); }
                V::Null
            }
            "measure_all" | "sample" => {
                let seed = self.seed;
                let shots = if key("shots").is_some() { shots } else { 1024.0 };
                if !self.execute { self.cur()?; return Ok(V::Sdk("counts".into())); }
                if self.cur()?.noise.is_empty() { let c = self.cur()?.circuit.to_json(); match self.engine("run_circuit", &obj! {"circuit" => c, "shots" => shots, "seed" => seed}) { Ok(V::Dict(d)) => d.into_iter().find(|x| x.0 == "counts").map_or(V::Null, |x| x.1), Ok(v) => v, Err(e) => self.chain(shots as usize).map_err(|_| e)? } }
                else { let p = self.density()?; let w = self.cur()?.circuit.n; V::Dict(crate::sim::draw(&p, shots as usize, &mut crate::num::Rng::new(seed as u64)).into_iter().map(|(i, c)| (crate::sim::bits_str(i, w), V::Num(c as f64))).collect()) }
            }
            "probabilities" => {
                if !self.execute { self.cur()?; return Ok(V::Sdk("probabilities".into())); }
                let w = self.cur()?.circuit.n;
                if !self.cur()?.noise.is_empty() { let p = self.density()?; return Ok(V::Dict(p.iter().enumerate().filter(|x| *x.1 > 1e-12).map(|(i, &p)| (crate::sim::bits_str(i, w), V::Num(p))).collect())); }
                let (s, _) = crate::matrix::sparse_run(&self.cur()?.circuit, 65_536).or_else(|e| self.fail("SQ-050", e))?;
                V::Dict(s.iter().map(|(k, v)| ((0..w).rev().map(|q| if crate::matrix::kbit(k, q) == 1 { '1' } else { '0' }).collect(), V::Num(v.norm2()))).collect())
            }
            "engine_nnz" => { if !self.execute { self.cur()?; return Ok(V::Sdk("amplitude count".into())); } if !self.cur()?.noise.is_empty() { return Ok(V::Null); } match crate::matrix::sparse_run(&self.cur()?.circuit, 1 << 16) { Ok((s, _)) => V::Num(s.len() as f64), Err(_) => V::Str("more than 65536 amplitudes".into()) } }
            "export_hardware" => { let c = self.cur()?.circuit.clone(); let (t, _, _) = crate::interop::export(&c, "qasm3", false).or_else(|e| self.fail("SQ-050", e))?; let p = a.first().map_or("generic".into(), V::text); V::Dict(vec![("provider".into(), V::Str(p)), ("format".into(), V::Str("openqasm3".into())), ("payload".into(), V::Str(t)), ("submitted".into(), V::Bool(false)), ("notes".into(), V::Str("Text only: nothing was sent. Check the provider's gate set and limits before you submit it.".into()))]) }
            "export_qasm2" | "export_qasm3" => { let c = self.cur()?.circuit.clone(); let (t, _, _) = crate::interop::export(&c, if n == "export_qasm2" { "qasm2" } else { "qasm3" }, false).or_else(|e| self.fail("SQ-050", e))?; V::Str(t) }
            "estimate_qubits" => { let q = num(0)?; V::Dict(vec![("qubits".into(), V::Num(q)), ("dense_bytes".into(), V::Str(format!("{:.3e}", 16.0 * 2f64.powf(q)))), ("dense_possible_here".into(), V::Bool(q <= crate::sim::MAX_SV as f64))]) }
            "plan_backend" | "explain_backend" | "planner_features" => {
                let mut c = Circuit::new((num(0)? as usize).clamp(1, MAX_QUBITS));
                if let Some(V::List(ops)) = a.get(1) { for o in ops { if let V::List(o) = o { let g = o.first().map(V::text).unwrap_or_default(); let Some(g) = gate_of(&g) else { return self.fail("SQ-020", format!("unknown gate '{g}'")); }; let f = |v: Option<&V>| -> Vec<f64> { if let Some(V::List(l)) = v { l.iter().filter_map(|x| x.num().ok()).collect() } else { vec![] } }; let q: Vec<usize> = f(o.get(1)).iter().map(|&x| x as usize).collect(); if q.iter().any(|&x| x >= c.n) { return self.fail("SQ-014", "a qubit is out of range"); } c.r(g, &q, &f(o.get(2))); } } }
                if c.ops.is_empty() { c.g("id", &[0]); }
                self.engine("run_circuit", &obj! {"circuit" => c.to_json(), "dry_run" => true})?
            }
            "grover_search" => { let (w, m) = (num(0)? as usize, num(1)? as usize); if !(1..=14).contains(&w) || m >> w != 0 { return self.fail("SQ-050", "the marked item does not fit 1 to 14 qubits"); } self.engine("grover", &obj! {"marked" => vec![crate::sim::bits_str(m, w)]})? }
            "grover_search_multi" => { let w = num(0)? as usize; let m = self.items(a.get(1).cloned().unwrap_or(V::Null))?.iter().map(|x| x.num().map(|v| v as usize)).collect::<R<Vec<_>>>()?; if !(1..=14).contains(&w) || m.iter().any(|x| x >> w != 0) { return self.fail("SQ-050", "the marked items do not fit 1 to 14 qubits"); } self.engine("grover", &obj! {"marked" => m.iter().map(|&x| crate::sim::bits_str(x, w)).collect::<Vec<_>>()})? }
            "bernstein_vazirani" => { let s = a.first().map(V::text).unwrap_or_default(); self.engine("query_algorithm", &obj! {"algorithm" => "bernstein_vazirani", "secret" => s})? }
            "deutsch_jozsa" => { let k = a.get(1).map(V::text).unwrap_or_default(); let w = num(0)? as u32; if !(1..=8).contains(&w) || !matches!(k.as_str(), "balanced" | "constant") { return self.fail("SQ-050", "give 1 to 8 qubits and 'balanced' or 'constant'"); } let t: Vec<usize> = (0..1usize << w).map(|x| if k == "constant" { 0 } else { (x.count_ones() % 2) as usize }).collect(); self.engine("query_algorithm", &obj! {"algorithm" => "deutsch_jozsa", "truth_table" => t})? }
            "quantum_phase_estimation" => self.engine("phase_estimation", &obj! {"phase" => num(0)?, "counting_qubits" => num(1)?})?,
            "teleport" => { let t = if num(0)? != 0.0 { PI } else { 0.0 }; self.engine("communication", &obj! {"protocol" => "teleport", "theta" => t, "phi" => 0.0})? }
            "superdense_coding" => { let b = format!("{}{}", num(0)?, num(1)?); self.engine("communication", &obj! {"protocol" => "superdense", "bits" => b})? }
            "bb84_qkd" => { let e = key("eavesdropper").is_some_and(V::truth); self.engine("communication", &obj! {"protocol" => "bb84", "qubits" => num(0)?, "eavesdropper" => e})? }
            "qaoa_maxcut" => {
                let k = num(0)? as usize;
                if !(2..=12).contains(&k) { return self.fail("SQ-050", "2 to 12 vertices"); }
                let mut h = vec![];
                if let Some(V::List(es)) = a.get(1) { for e in es { if let V::List(e) = e { let (x, y) = (e.first().map_or(Ok(0.0), V::num)? as usize, e.get(1).map_or(Ok(0.0), V::num)? as usize); let w: String = (0..k).rev().map(|q| if q == x || q == y { 'Z' } else { 'I' }).collect(); h.push(J::Arr(vec![J::from(w), J::from(1.0)])); } } }
                self.engine("qaoa_hamiltonian", &obj! {"qubits" => k, "hamiltonian" => J::Arr(h), "layers" => key("p").map_or(Ok(1.0), V::num)?})?
            }
            "write_json" => { let f = a.first().map(V::text).unwrap_or_default(); self.files.insert(f, a.get(1).cloned().unwrap_or(V::Null)); V::Null }
            "read_json" => { let f = a.first().map(V::text).unwrap_or_default(); match self.files.get(&f) { Some(v) => v.clone(), None => return self.fail("SQ-060", format!("'{f}' was not written by this program; programs cannot read files from disk")) } }
            "len" => V::Num(match a.first() { Some(V::Str(s)) => s.chars().count(), Some(V::Sdk(s)) => return Ok(V::Sdk(s.clone())), Some(v) => self.items(v.clone())?.len(), None => 0 } as f64),
            "sum" | "min" | "max" => { let v = if a.len() == 1 { self.items(a[0].clone())? } else { a.clone() }; let x = v.iter().map(V::num).collect::<R<Vec<_>>>()?; if x.is_empty() && n != "sum" { return self.fail("SQ-004", format!("{n} of nothing")); } V::Num(match n { "sum" => x.iter().sum(), "min" => x.iter().copied().fold(f64::INFINITY, f64::min), _ => x.iter().copied().fold(f64::NEG_INFINITY, f64::max) }) }
            "range" => { let x = (0..a.len()).map(num).collect::<R<Vec<_>>>()?; let (s, e, d) = match x[..] { [e] => (0.0, e, 1.0), [s, e] => (s, e, 1.0), [s, e, d] if d != 0.0 => (s, e, d), _ => return self.fail("SQ-035", "range takes 1 to 3 numbers and a non-zero step") }; let k = ((e - s) / d).ceil().max(0.0); if k > 100_000.0 { return self.fail("SQ-035", "the range is too long"); } V::List((0..k as usize).map(|i| V::Num(s + i as f64 * d)).collect()) }
            "map" | "filter" => { let (l, f) = if matches!(a.first(), Some(V::List(_))) { (a[0].clone(), a.get(1).cloned()) } else { (a.get(1).cloned().unwrap_or(V::Null), a.first().cloned()) }; let f = f.ok_or("SQ-020: a function is needed")?; let mut o = vec![]; for x in self.items(l)? { let y = self.call_fn(&f, vec![x.clone()])?; if n == "map" { o.push(y); } else if y.truth() { o.push(x); } } V::List(o) }
            "list" => V::List(self.items(a.first().cloned().unwrap_or(V::List(vec![])))?),
            "sorted" => { let mut v = self.items(a.first().cloned().unwrap_or(V::Null))?; v.sort_by(|x, y| match (x, y) { (V::Num(p), V::Num(q)) => p.total_cmp(q), _ => x.text().cmp(&y.text()) }); V::List(v) }
            "enumerate" => V::List(self.items(a.first().cloned().unwrap_or(V::Null))?.into_iter().enumerate().map(|(i, x)| V::List(vec![V::Num(i as f64), x])).collect()),
            "zip" => { let (x, y) = (self.items(a.first().cloned().unwrap_or(V::Null))?, self.items(a.get(1).cloned().unwrap_or(V::Null))?); V::List(x.into_iter().zip(y).map(|(p, q)| V::List(vec![p, q])).collect()) }
            "str" => V::Str(a.first().map(V::text).unwrap_or_default()), "int" => V::Num(num(0)?.trunc()), "float" => V::Num(num(0)?), "round" => { let d = 10f64.powi(num(1).unwrap_or(0.0) as i32); V::Num((num(0)? * d).round() / d) }
            "abs" => one(f64::abs)?, "sqrt" => one(f64::sqrt)?, "sin" => one(f64::sin)?, "cos" => one(f64::cos)?, "tan" => one(f64::tan)?, "exp" => one(f64::exp)?, "log" => one(f64::ln)?, "floor" => one(f64::floor)?, "ceil" => one(f64::ceil)?,
            r if REPORTS.contains(&r) => { *self.reports.entry(r.into()).or_insert(0) += 1; V::Sdk(r.into()) }
            r if r.starts_with("qec_") || r.starts_with("logical_") || matches!(r, "vqe_h2" | "hhl_solve" | "shor_factor" | "amplitude_estimation" | "quantum_counting" | "variational_classifier") => { *self.missing.entry(r.into()).or_insert(0) += 1; V::Sdk(r.into()) }
            other => return self.fail("SQ-020", format!("unknown function '{other}'")),
        })
    }
}
fn evaluate(src: &str, execute: bool) -> R<(Vec<L>, Run)> {
    let ast = parse(src)?;
    let mut r = Run { env: vec![HashMap::new()], blocks: vec![], open: false, out: vec![], files: HashMap::new(), missing: BTreeMap::new(), reports: BTreeMap::new(), steps: 0, line: 1, execute, seed: 1, calls: 0 };
    r.body(&ast)?;
    Ok((ast, r))
}
/// The circuit of a program with exactly one simulate block, for the importer.
pub fn circuit(src: &str) -> R<(Circuit, Vec<usize>, Vec<String>)> {
    let (_, mut r) = evaluate(src, false)?;
    if let Some(m) = r.missing.keys().next() { return Err(format!("SQ-021: '{m}' is a run-time SDK call that cannot be written as a circuit")); }
    if r.blocks.len() != 1 { return Err(format!("SQ-030: expected one simulate block, found {}", r.blocks.len())); }
    let b = r.blocks.remove(0);
    if !b.noise.is_empty() { return Err("SQ-021: noise channels cannot be written as gates".into()); }
    Ok((b.circuit, b.lines, r.out.iter().map(|_| "W003: print() is output, not part of the circuit".to_string()).take(1).collect()))
}

/// Parse, compile and optionally run a program, and say which calls it could not honour.
fn run_sq(a: &J) -> R {
    let execute = a.b_or("run", true);
    let (ast, r) = evaluate(a.s("source")?, execute)?;
    let status = if !r.missing.is_empty() { "skip" } else if !r.reports.is_empty() { "pass_with_notes" } else { "pass" };
    let list = |m: &BTreeMap<String, usize>| m.keys().cloned().collect::<Vec<_>>();
    let circuits: Vec<J> = r.blocks.iter().map(|b| { let text = b.circuit.to_json(); obj! {"circuit" => if b.circuit.ops.len() <= 2000 { Some(text) } else { None }, "operations" => b.circuit.ops.len(), "source_lines" => b.lines.clone(), "noise" => J::Arr(b.noise.iter().map(|n| obj! {"before_operation" => n.at, "qubit" => n.q, "kind" => n.kind, "strength" => n.p}).collect()), "settings" => b.settings.clone()} }).collect();
    Ok(obj! {"status" => status, "output" => r.out, "circuits" => J::Arr(circuits), "syntax_tree" => tree(&ast), "sdk_calls_not_run" => list(&r.missing), "sdk_reports_not_available" => list(&r.reports), "executed" => execute, "host_access" => false})
}

pub const OPS: &[Op] = &[
    Op { name: "run_sq", group: "Interop", summary: "Parse, compile and run a .sq program in a sandbox, with its syntax tree and source map", run: run_sq,
        ids: "CMP-013 G-07 G-30", partial: "", example: r#"{"source":"simulate(3, seed=7) {\n  let q = quantum_register(3)\n  H(q[0])\n  for i in range(2) { CNOT(q[i], q[i + 1]) }\n  print(measure_all(q, shots=100))\n}"}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn sq(src: &str) -> Result<J, String> { crate::call("run_sq", &crate::obj! {"source" => src}) }
    fn out(src: &str) -> String { sq(src).unwrap().arr("output").unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect::<Vec<_>>().join("|") }
    #[test]
    fn run_sq__golden_programs() {
        let r = ex("run_sq");
        assert_eq!(r.s("status").unwrap(), "pass");
        assert_eq!(r.arr("circuits").unwrap()[0].uints("source_lines").unwrap(), vec![3, 4, 4]);
        assert_eq!(out("let xs = [1,2,3,4,5,6]\nlet sq = xs |> map(fn(x) => x * x)\nlet big = sq |> filter(fn(x) => x > 10)\nlet total = big |> sum\nprint(sq)\nprint(total)"), "[1,4,9,16,25,36]|77");
        assert_eq!(out("fn energy(t) {\n  return -cos(t) + 0.5 * t\n}\nprint([energy(x * 0) for x in range(3)])\nprint(min([3, 1, 2]), 2 ** 3 ** 1, -2 ** 2, 7 // 2, 7 % 4)"), "[-1,-1,-1]|1 8 -4 3 3");
        assert_eq!(out("let d = {\"a\": [1, 2], \"b\": null}\nd[\"c\"] = 3\nwrite_json(\"x.json\", d)\nprint(read_json(\"x.json\"))\nlet n = 0\nwhile n < 5 { n += 2\n if n == 4 { break } }\nprint(n, \"a\" in d)"), r#"{"a":[1,2],"b":null,"c":3}|4 true"#);
        // blocks, both spellings, and a wide register
        let wide = sq("simulate(150, engine=\"sharded\") {\n q = quantum_register(150)\n shard A [0..9]\n B = shard(\"B\", 10, 19)\n apply X on A\n apply_block(\"X\", B)\n apply CNOT on q[0], q[149] bridge_mode=sparse\n print(engine_nnz())\n}").unwrap();
        assert_eq!(wide.arr("circuits").unwrap()[0].f("operations").unwrap(), 21.0);
        assert_eq!(wide.arr("output").unwrap()[0].as_str(), Some("1"));
        // amplitude damping of |1> by 0.3 leaves 0.7
        assert!(out("simulate(1) { X(0); noise_amplitude_damping(0, 0.3); print(probabilities()) }").contains("\"1\":0.7"));
    }
    #[test]
    fn run_sq__no_host_access_and_clear_errors() {
        for (src, code) in [("print(process)", "SQ-009"), ("import os", "SQ-004"), ("open(\"x\")", "SQ-020"), ("read_json(\"C:/secret.json\")", "SQ-060"), ("x = [].constructor", "SQ-009"), ("simulate(2) { H(5) }", "SQ-014"), ("H(0)", "SQ-030"), ("simulate(2) { CNOT(0, 0) }", "SQ-015"), ("while true { x = 1 }", "SQ-040"), ("fn f(x) { return f(x) }\nf(1)", "SQ-041"), ("let a = \"x", "SQ-001"), ("simulate(2) { H(0)", "SQ-002")] {
            let e = sq(src).unwrap_err();
            assert!(e.starts_with(code), "{src}: {e}");
        }
        assert!(sq("print(1)\nlet b = nope + 1").unwrap_err().contains("line 2"));
        assert_eq!(sq("let r = shor_factor(15)\nprint(r)").unwrap().s("status").unwrap(), "skip");
    }
}
