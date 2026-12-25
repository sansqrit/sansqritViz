//! Import and export: OpenQASM 2/3, Sansqrit .sq and IR JSON parsers that never execute code,
//! and source exporters with strict and explicit lossy modes.
use crate::circuit::{alias, eval, resolve, Circuit, Gate, MAX_OPS, MAX_QUBITS};
use crate::json::{J, R};
use crate::num::sha256;
use crate::{obj, Op};
use std::collections::HashMap;
use std::f64::consts::{FRAC_PI_2, PI};

const MAX_SOURCE: usize = 1 << 20;

// ── tokens ──────────────────────────────────────────────────────────────────
#[derive(Debug, Clone)]
struct Tok { s: String, line: usize, col: usize }

fn lex(src: &str, hash_comments: bool) -> R<Vec<Tok>> {
    if src.len() > MAX_SOURCE { return Err("source is larger than 1 MB".into()); }
    let ch: Vec<char> = src.chars().collect();
    let (mut i, mut line, mut col) = (0, 1, 1);
    let mut out = vec![];
    while i < ch.len() {
        let c = ch[i];
        let at = |k: usize| ch.get(k).copied().unwrap_or('\0');
        let start = i;
        if c == '\n' { i += 1; line += 1; col = 1; continue; }
        if c.is_whitespace() { i += 1; col += 1; continue; }
        if (c == '/' && at(i + 1) == '/') || (hash_comments && c == '#') { while i < ch.len() && ch[i] != '\n' { i += 1; } continue; }
        if c == '/' && at(i + 1) == '*' {
            i += 2;
            while i < ch.len() && !(ch[i] == '*' && at(i + 1) == '/') { if ch[i] == '\n' { line += 1; col = 1; } i += 1; }
            i += 2;
            continue;
        }
        if c.is_alphabetic() || c == '_' { while i < ch.len() && (ch[i].is_alphanumeric() || ch[i] == '_') { i += 1; } }
        else if c.is_ascii_digit() || (c == '.' && at(i + 1).is_ascii_digit()) {
            while i < ch.len() && (ch[i].is_ascii_digit() || ch[i] == '.') { i += 1; }
            if matches!(at(i), 'e' | 'E') && (at(i + 1).is_ascii_digit() || matches!(at(i + 1), '+' | '-')) { i += 2; while i < ch.len() && ch[i].is_ascii_digit() { i += 1; } }
        } else if c == '"' { i += 1; while i < ch.len() && ch[i] != '"' && ch[i] != '\n' { i += 1; } if at(i) != '"' { return Err(format!("line {line}:{col}: unterminated string")); } i += 1; }
        else if (c == '-' && at(i + 1) == '>') || (matches!(c, '=' | '!' | '<' | '>') && at(i + 1) == '=') || (c == '&' && at(i + 1) == '&') || (c == '*' && at(i + 1) == '*') { i += 2; }
        else { i += 1; }
        out.push(Tok { s: ch[start..i].iter().collect(), line, col });
        col += i - start;
    }
    Ok(out)
}

struct Cursor { t: Vec<Tok>, i: usize }
impl Cursor {
    fn peek(&self) -> &str { self.t.get(self.i).map_or("", |t| t.s.as_str()) }
    fn err(&self, code: &str, msg: impl std::fmt::Display) -> String {
        let t = self.t.get(self.i.min(self.t.len().saturating_sub(1)));
        let (l, c) = t.map_or((1, 1), |t| (t.line, t.col));
        format!("{code} line {l}:{c}: {msg}")
    }
    fn next(&mut self) -> R<String> { let s = self.peek().to_string(); if s.is_empty() { return Err(self.err("E001", "unexpected end of source")); } self.i += 1; Ok(s) }
    fn eat(&mut self, s: &str) -> bool { if self.peek() == s { self.i += 1; true } else { false } }
    fn need(&mut self, s: &str) -> R<()> { if self.eat(s) { Ok(()) } else { Err(self.err("E002", format!("expected '{s}' but found '{}'", self.peek()))) } }
    fn ident(&mut self) -> R<String> { let s = self.next()?; if s.starts_with(|c: char| c.is_alphabetic() || c == '_') { Ok(s) } else { self.i -= 1; Err(self.err("E003", format!("expected a name, found '{s}'"))) } }
    /// Collect expression text up to one of the stop tokens at nesting depth 0.
    fn expr_text(&mut self, stops: &[&str]) -> R<String> {
        let mut depth = 0;
        let mut out = String::new();
        loop {
            let s = self.peek();
            if s.is_empty() { return Err(self.err("E001", "unexpected end of expression")); }
            if depth == 0 && stops.contains(&s) { return Ok(out); }
            if s == "(" || s == "[" { depth += 1; }
            if s == ")" || s == "]" { depth -= 1; }
            out.push_str(if s == "**" { "^" } else { s });
            self.i += 1;
        }
    }
    fn value(&mut self, stops: &[&str], env: &HashMap<String, f64>) -> R<f64> {
        let at = self.i;
        let text = self.expr_text(stops)?;
        eval(&text, env).map_err(|e| { self.i = at; self.err("E004", e) })
    }
    /// Skip a balanced { … } block and return the index range of its body.
    fn block(&mut self) -> R<(usize, usize)> {
        self.need("{")?;
        let start = self.i;
        let mut depth = 1;
        while depth > 0 { match self.next()?.as_str() { "{" => depth += 1, "}" => depth -= 1, _ => {} } }
        Ok((start, self.i - 1))
    }
}

#[derive(Clone)]
struct Def { params: Vec<String>, args: Vec<String>, body: (usize, usize) }

#[derive(Default)]
struct Program { qregs: HashMap<String, (usize, usize)>, cregs: HashMap<String, (usize, usize)>, n: usize, ncl: usize, ops: Vec<Gate>, lines: Vec<usize>, phase: f64, defs: HashMap<String, Def>, steps: usize }

pub struct Parsed { pub circuit: Circuit, pub lines: Vec<usize>, pub notes: Vec<String> }

impl Program {
    fn budget(&mut self, p: &Cursor) -> R<()> {
        self.steps += 1;
        if self.steps > 200_000 || self.ops.len() > MAX_OPS.min(100_000) { return Err(p.err("E010", "the program expands past the size limit")); }
        Ok(())
    }
    fn declare(&mut self, p: &Cursor, name: String, size: usize, quantum: bool) -> R<()> {
        if self.qregs.contains_key(&name) || self.cregs.contains_key(&name) { return Err(p.err("E011", format!("'{name}' is declared twice"))); }
        if size == 0 || size > MAX_QUBITS { return Err(p.err("E012", "register size out of range")); }
        if quantum { self.qregs.insert(name, (self.n, size)); self.n += size; } else { self.cregs.insert(name, (self.ncl, size)); self.ncl += size; }
        if self.n > MAX_QUBITS || self.ncl > MAX_QUBITS { return Err(p.err("E012", "too many bits")); }
        Ok(())
    }
    /// `name` or `name[expr]` resolved to bit indices.
    fn bits(&self, p: &mut Cursor, env: &HashMap<String, f64>, locals: &HashMap<String, usize>, quantum: bool) -> R<Vec<usize>> {
        let name = p.ident()?;
        if quantum { if let Some(&q) = locals.get(&name) { return Ok(vec![q]); } }
        let regs = if quantum { &self.qregs } else { &self.cregs };
        let &(start, size) = regs.get(&name).ok_or_else(|| p.err("E013", format!("unknown {} register '{name}'", if quantum { "quantum" } else { "classical" })))?;
        if p.eat("[") {
            let i = p.value(&["]"], env)?;
            p.need("]")?;
            if i < 0.0 || i.fract() != 0.0 || i as usize >= size { return Err(p.err("E014", format!("index {i} is outside {name}[{size}]"))); }
            Ok(vec![start + i as usize])
        } else { Ok((start..start + size).collect()) }
    }
    fn push(&mut self, p: &Cursor, g: Gate, line: usize) -> R<()> {
        for (k, q) in g.qubits.iter().enumerate() { if g.qubits[..k].contains(q) { return Err(p.err("E015", "the same qubit is used twice in one gate")); } }
        if g.is_unitary() { resolve(&g).map_err(|e| p.err("E016", e))?; }
        self.budget(p)?;
        self.ops.push(g);
        self.lines.push(line);
        Ok(())
    }
}

type Cond = Option<(Vec<usize>, u64)>;

struct Ctx<'a> { env: HashMap<String, f64>, locals: HashMap<String, usize>, cond: &'a Cond, depth: usize }

fn gate_name(n: &str) -> String { match n { "U" => "u".into(), "CX" => "cx".into(), other => alias(&other.to_ascii_lowercase()).to_string() } }

fn qasm_gate(p: &mut Cursor, prog: &mut Program, ctx: &Ctx, line: usize) -> R<()> {
    // modifiers: ctrl @, negctrl @, inv @, pow(k) @
    let (mut controls, mut inverse, mut power) = (0usize, false, 1i64);
    let mut negated = vec![];
    let mut name = p.ident()?;
    while matches!(name.as_str(), "ctrl" | "negctrl" | "inv" | "pow") {
        match name.as_str() {
            "inv" => inverse = !inverse,
            "pow" => { p.need("(")?; let k = p.value(&[")"], &ctx.env)?; p.need(")")?; if k.fract() != 0.0 || k.abs() > 64.0 { return Err(p.err("E020", "pow needs a small integer")); } power *= k as i64; }
            other => { let mut k = 1.0; if p.eat("(") { k = p.value(&[")"], &ctx.env)?; p.need(")")?; } if other == "negctrl" { negated.extend(controls..controls + k as usize); } controls += k as usize; }
        }
        p.need("@")?;
        name = p.ident()?;
    }
    let mut params = vec![];
    if p.eat("(") {
        if !p.eat(")") {
            loop { params.push(p.value(&[",", ")"], &ctx.env)?); if !p.eat(",") { break; } }
            p.need(")")?;
        }
    }
    // a global phase takes no qubits
    if name == "gphase" && controls == 0 && p.eat(";") {
        let sign = if inverse { -1.0 } else { 1.0 };
        prog.phase += sign * power as f64 * params.first().copied().unwrap_or(0.0);
        return Ok(());
    }
    let mut args = vec![];
    loop { args.push(prog.bits(p, &ctx.env, &ctx.locals, true)?); if !p.eat(",") { break; } }
    p.need(";")?;
    if power < 0 { inverse = !inverse; power = -power; }
    let width = args.iter().map(Vec::len).max().unwrap_or(1);
    if args.iter().any(|a| a.len() != 1 && a.len() != width) { return Err(p.err("E021", "register arguments have different sizes")); }
    for k in 0..width {
        let q: Vec<usize> = args.iter().map(|a| a[if a.len() == 1 { 0 } else { k }]).collect();
        if q.len() < controls { return Err(p.err("E022", "not enough qubits for the control modifiers")); }
        let (ctl, rest) = q.split_at(controls);
        let mut gates = vec![];
        if let Some(def) = prog.defs.get(&name).cloned() {
            if def.args.len() != rest.len() || def.params.len() != params.len() { return Err(p.err("E023", format!("{name} is used with the wrong number of arguments"))); }
            if ctx.depth > 16 { return Err(p.err("E024", "gate definitions are recursive")); }
            let mut env = ctx.env.clone();
            env.extend(def.params.iter().cloned().zip(params.iter().copied()));
            let inner = Ctx { env, locals: def.args.iter().cloned().zip(rest.iter().copied()).collect(), cond: ctx.cond, depth: ctx.depth + 1 };
            let (before, resume) = (prog.ops.len(), p.i);
            p.i = def.body.0;
            while p.i < def.body.1 { qasm_statement(p, prog, &inner)?; }
            p.i = resume;
            gates = prog.ops.split_off(before);
            prog.lines.truncate(before);
        } else {
            let mut n = gate_name(&name);
            let mut ps = params.clone();
            // qelib1 cu has a fourth parameter: a phase on the control
            if n == "cu" && ps.len() == 4 { let gamma = ps.pop().unwrap_or(0.0); let mut g = Gate::p("p", &rest[..1], &[gamma]); g.cond = ctx.cond.clone(); gates.push(g); }
            if n == "u0" { n = "id".into(); ps.clear(); }
            let want = match n.as_str() { "rx" | "ry" | "rz" | "p" | "cp" | "crx" | "cry" | "crz" | "rxx" | "ryy" | "rzz" | "rzx" | "mcp" => 1, "u2" | "r" => 2, "u" | "cu" => 3, _ => 0 };
            if ps.len() != want { return Err(p.err("E025", format!("{n} expects {want} parameter(s)"))); }
            let mut g = Gate::p(&n, rest, &ps);
            g.cond = ctx.cond.clone();
            gates.push(g);
        }
        for _ in 1..power { let again = gates.clone(); gates.extend(again); if gates.len() > 10_000 { return Err(p.err("E010", "pow expands too far")); } }
        if power == 0 { gates.clear(); }
        if inverse {
            let mut c = Circuit::new(prog.n.max(1));
            let cond = ctx.cond.clone();
            c.ops = gates.into_iter().map(|mut g| { g.cond = None; g }).collect();
            gates = c.inverse().map_err(|e| p.err("E026", e))?.ops.into_iter().map(|mut g| { g.cond = cond.clone(); g }).collect();
        }
        for mut g in gates {
            if controls > 0 {
                let (mut c2, targets, m) = resolve(&g).map_err(|e| p.err("E016", e))?;
                // controlled form of any gate: a diagonal-block unitary on targets + controls
                c2.extend_from_slice(ctl);
                let base = match g.name.as_str() { "x" | "cx" | "ccx" | "mcx" => Some("mcx"), "z" | "cz" | "ccz" | "mcz" => Some("mcz"), "p" | "cp" | "mcp" => Some("mcp"), _ => None };
                let mut all = c2.clone();
                all.extend(&targets);
                let cond = g.cond.clone();
                g = match base {
                    Some(b) => { let mut x = Gate::p(b, &all, &g.params); if all.len() == 2 { x.name = match b { "mcx" => "cx", "mcz" => "cz", _ => "cp" }.into(); } x }
                    None => {
                        if all.len() > 6 { return Err(p.err("E027", "controlled gate is too wide")); }
                        let dim = 1usize << all.len();
                        let t = targets.len();
                        let mut u = crate::num::Mat::id(dim);
                        let high = ((1usize << c2.len()) - 1) << t;
                        for i in 0..m.r { for j in 0..m.c { u.set(high | i, high | j, m.at(i, j)); } }
                        let mut q = targets.clone();
                        q.extend(&c2);
                        let mut x = Gate::new("unitary", &q);
                        x.matrix = Some(u.d);
                        x
                    }
                };
                g.cond = cond;
            }
            let flips: Vec<usize> = negated.iter().filter_map(|&i| ctl.get(i).copied()).collect();
            for &f in &flips { let mut x = Gate::new("x", &[f]); x.cond = ctx.cond.clone(); prog.push(p, x, line)?; }
            prog.push(p, g, line)?;
            for &f in &flips { let mut x = Gate::new("x", &[f]); x.cond = ctx.cond.clone(); prog.push(p, x, line)?; }
        }
    }
    Ok(())
}

fn qasm_statement(p: &mut Cursor, prog: &mut Program, ctx: &Ctx) -> R<()> {
    prog.budget(p)?;
    let line = p.t.get(p.i).map_or(0, |t| t.line);
    match p.peek() {
        "include" => {
            p.i += 1;
            let file = p.next()?;
            if !matches!(file.as_str(), "\"qelib1.inc\"" | "\"stdgates.inc\"") { return Err(p.err("E030", format!("include {file} is not allowed: only the standard gate libraries, which are built in"))); }
            p.need(";")
        }
        "qreg" | "creg" => {
            let quantum = p.next()? == "qreg";
            let name = p.ident()?;
            p.need("[")?;
            let size = p.value(&["]"], &ctx.env)? as usize;
            p.need("]")?;
            p.need(";")?;
            prog.declare(p, name, size, quantum)
        }
        "qubit" | "bit" => {
            let quantum = p.next()? == "qubit";
            let mut size = 1;
            if p.eat("[") { size = p.value(&["]"], &ctx.env)? as usize; p.need("]")?; }
            let name = p.ident()?;
            if !quantum && p.eat("=") { return Err(p.err("E031", "initialised classical registers are not supported")); }
            p.need(";")?;
            prog.declare(p, name, size, quantum)
        }
        "gate" => {
            p.i += 1;
            let name = p.ident()?;
            let mut params = vec![];
            if p.eat("(") { while !p.eat(")") { params.push(p.ident()?); p.eat(","); } }
            let mut args = vec![];
            while p.peek() != "{" { args.push(p.ident()?); p.eat(","); }
            let body = p.block()?;
            if prog.defs.len() >= 200 { return Err(p.err("E010", "too many gate definitions")); }
            prog.defs.insert(name, Def { params, args, body });
            Ok(())
        }
        "barrier" => {
            p.i += 1;
            let mut q = vec![];
            while p.peek() != ";" { q.extend(prog.bits(p, &ctx.env, &ctx.locals, true)?); if !p.eat(",") { break; } }
            p.need(";")?;
            if q.is_empty() { q = (0..prog.n).collect(); }
            q.sort_unstable();
            q.dedup();
            if q.is_empty() { return Ok(()); }
            prog.push(p, Gate::new("barrier", &q), line)
        }
        "reset" => {
            p.i += 1;
            let q = prog.bits(p, &ctx.env, &ctx.locals, true)?;
            p.need(";")?;
            for q in q { let mut g = Gate::new("reset", &[q]); g.cond = ctx.cond.clone(); prog.push(p, g, line)?; }
            Ok(())
        }
        "measure" => {
            p.i += 1;
            let q = prog.bits(p, &ctx.env, &ctx.locals, true)?;
            p.need("->")?;
            let c = prog.bits(p, &ctx.env, &ctx.locals, false)?;
            p.need(";")?;
            emit_measure(p, prog, ctx, q, c, line)
        }
        "if" => {
            p.i += 1;
            if ctx.cond.is_some() { return Err(p.err("E032", "nested conditions are not supported")); }
            p.need("(")?;
            let (mut bits, mut value) = (vec![], 0u64);
            loop {
                let negate = p.eat("!");
                let b = prog.bits(p, &ctx.env, &ctx.locals, false)?;
                let v = if p.eat("==") { match p.peek() { "true" => { p.i += 1; 1 } "false" => { p.i += 1; 0 } _ => p.value(&[")", "&&"], &ctx.env)? as u64 } } else { u64::from(!negate) };
                if b.len() > 52 || bits.len() + b.len() > 52 { return Err(p.err("E033", "condition is too wide")); }
                value |= v << bits.len();
                bits.extend(b);
                if !p.eat("&&") { break; }
            }
            p.need(")")?;
            let cond = Some((bits, value));
            let inner = Ctx { env: ctx.env.clone(), locals: ctx.locals.clone(), cond: &cond, depth: ctx.depth };
            if p.peek() == "{" {
                let (a, b) = p.block()?;
                let after = p.i;
                p.i = a;
                while p.i < b { qasm_statement(p, prog, &inner)?; }
                p.i = after;
            } else { qasm_statement(p, prog, &inner)?; }
            if p.peek() == "else" { return Err(p.err("E034", "else branches are not supported")); }
            Ok(())
        }
        "for" => {
            p.i += 1;
            if matches!(p.peek(), "int" | "uint") { p.i += 1; if p.eat("[") { p.value(&["]"], &ctx.env)?; p.need("]")?; } }
            let var = p.ident()?;
            p.need("in")?;
            p.need("[")?;
            let a = p.value(&[":"], &ctx.env)?;
            p.need(":")?;
            let mut b = p.value(&[":", "]"], &ctx.env)?;
            let mut step = 1.0;
            if p.eat(":") { step = b; b = p.value(&["]"], &ctx.env)?; }
            p.need("]")?;
            if step == 0.0 || (b - a) / step > 4096.0 { return Err(p.err("E035", "loop bounds are invalid or too large")); }
            let (start, end) = p.block()?;
            let after = p.i;
            let mut v = a;
            while (step > 0.0 && v <= b) || (step < 0.0 && v >= b) {
                let mut env = ctx.env.clone();
                env.insert(var.clone(), v);
                let inner = Ctx { env, locals: ctx.locals.clone(), cond: ctx.cond, depth: ctx.depth };
                p.i = start;
                while p.i < end { qasm_statement(p, prog, &inner)?; }
                v += step;
            }
            p.i = after;
            Ok(())
        }
        "def" | "while" | "defcal" | "extern" | "cal" | "defcalgrammar" | "box" | "switch" | "duration" | "stretch" | "complex" | "array" | "delay" => Err(p.err("E036", format!("'{}' is not supported by this importer", p.peek()))),
        _ => {
            // `c[0] = measure q[0];` or a gate call
            let save = p.i;
            let mut j = p.i + 1;
            if p.t.get(j).is_some_and(|t| t.s == "[") { while j < p.t.len() && p.t[j].s != "]" { j += 1; } j += 1; }
            if p.t.get(j).is_some_and(|t| t.s == "=") {
                let c = prog.bits(p, &ctx.env, &ctx.locals, false)?;
                p.need("=")?;
                p.need("measure")?;
                let q = prog.bits(p, &ctx.env, &ctx.locals, true)?;
                p.need(";")?;
                return emit_measure(p, prog, ctx, q, c, line);
            }
            p.i = save;
            qasm_gate(p, prog, ctx, line)
        }
    }
}

fn emit_measure(p: &Cursor, prog: &mut Program, ctx: &Ctx, q: Vec<usize>, c: Vec<usize>, line: usize) -> R<()> {
    if q.len() != c.len() { return Err(p.err("E037", "measure needs equally sized registers")); }
    for (q, c) in q.into_iter().zip(c) { let mut g = Gate::new("measure", &[q]); g.clbits = vec![c]; g.cond = ctx.cond.clone(); prog.push(p, g, line)?; }
    Ok(())
}

/// OpenQASM 2.0 and a safe subset of 3.0, with `input` parameters taken from `inputs`.
pub fn parse_qasm(src: &str, inputs: &HashMap<String, f64>) -> R<Parsed> {
    let mut p = Cursor { t: lex(src, false)?, i: 0 };
    let mut prog = Program::default();
    let mut notes = vec![];
    if p.eat("OPENQASM") {
        let v = p.next()?;
        if !matches!(v.as_str(), "2.0" | "3" | "3.0") { return Err(p.err("E040", format!("unsupported OpenQASM version {v}"))); }
        p.need(";")?;
    } else { notes.push("W001 no OPENQASM header; parsed leniently".into()); }
    let mut env: HashMap<String, f64> = HashMap::from([("pi".into(), PI), ("π".into(), PI), ("tau".into(), 2.0 * PI), ("euler".into(), std::f64::consts::E)]);
    let none = None;
    while p.i < p.t.len() {
        if matches!(p.peek(), "const" | "input") {
            let input = p.next()? == "input";
            p.ident()?;
            if p.eat("[") { p.value(&["]"], &env)?; p.need("]")?; }
            let name = p.ident()?;
            if input {
                let v = *inputs.get(&name).ok_or_else(|| p.err("E041", format!("input '{name}' has no value; pass it in 'bind'")))?;
                env.insert(name, v);
            } else {
                p.need("=")?;
                let v = p.value(&[";"], &env)?;
                env.insert(name, v);
            }
            p.need(";")?;
            continue;
        }
        let ctx = Ctx { env: env.clone(), locals: HashMap::new(), cond: &none, depth: 0 };
        qasm_statement(&mut p, &mut prog, &ctx)?;
    }
    finish(prog, notes)
}

fn finish(prog: Program, notes: Vec<String>) -> R<Parsed> {
    if prog.n == 0 { return Err("E050 the program declares no qubits".into()); }
    Ok(Parsed { circuit: Circuit { n: prog.n, ncl: prog.ncl, phase: prog.phase, ops: prog.ops }, lines: prog.lines, notes })
}

// ── Sansqrit .sq ────────────────────────────────────────────────────────────
struct Sq { prog: Program, notes: Vec<String>, env: HashMap<String, f64>, regs: HashMap<String, Vec<usize>> }

impl Sq {
    fn qubit(&self, p: &mut Cursor) -> R<Vec<usize>> {
        let name = p.ident()?;
        let reg = self.regs.get(&name).ok_or_else(|| p.err("SQ-013", format!("unknown register '{name}'")))?;
        if p.eat("[") {
            let i = p.value(&["]"], &self.env)?;
            p.need("]")?;
            if i < 0.0 || i.fract() != 0.0 || i as usize >= reg.len() { return Err(p.err("SQ-014", format!("index {i} is outside {name}"))); }
            Ok(vec![reg[i as usize]])
        } else { Ok(reg.clone()) }
    }
    fn statement(&mut self, p: &mut Cursor, depth: usize) -> R<()> {
        self.prog.budget(p)?;
        if depth > 32 { return Err(p.err("SQ-010", "blocks are nested too deeply")); }
        let line = p.t.get(p.i).map_or(0, |t| t.line);
        if p.eat(";") { return Ok(()); }
        if p.eat("for") {
            let var = p.ident()?;
            p.need("in")?;
            p.need("range")?;
            p.need("(")?;
            let mut v = vec![p.value(&[",", ")"], &self.env)?];
            while p.eat(",") { v.push(p.value(&[",", ")"], &self.env)?); }
            p.need(")")?;
            let (a, b, step) = match v.len() { 1 => (0.0, v[0], 1.0), 2 => (v[0], v[1], 1.0), _ => (v[0], v[1], v[2]) };
            if step == 0.0 || (b - a) / step > 4096.0 { return Err(p.err("SQ-035", "loop bounds are invalid or too large")); }
            let (start, end) = p.block()?;
            let after = p.i;
            let mut x = a;
            while (step > 0.0 && x < b) || (step < 0.0 && x > b) {
                self.env.insert(var.clone(), x);
                p.i = start;
                while p.i < end { self.statement(p, depth + 1)?; }
                x += step;
            }
            p.i = after;
            return Ok(());
        }
        if p.eat("let") {
            let name = p.ident()?;
            p.need("=")?;
            match p.peek() {
                "quantum_register" => {
                    p.i += 1;
                    p.need("(")?;
                    let size = p.value(&[")"], &self.env)? as usize;
                    p.need(")")?;
                    let used: usize = self.regs.values().map(Vec::len).sum();
                    if size == 0 || used + size > self.prog.n { return Err(p.err("SQ-012", "the registers exceed the simulate() qubit count")); }
                    self.regs.insert(name, (used..used + size).collect());
                }
                "probabilities" | "measure_all" | "measure" | "engine_nnz" => { self.notes.push(format!("W002 line {line}: '{name}' is a run-time result; the importer keeps only the circuit")); self.call(p, line, depth)?; }
                _ => {
                    let start = p.i;
                    let mut d = 0;
                    while p.i < p.t.len() && (d > 0 || (p.t[p.i].line == line && !matches!(p.peek(), ";" | "}"))) { if p.peek() == "(" { d += 1 } if p.peek() == ")" { d -= 1 } p.i += 1; }
                    let text: String = p.t[start..p.i].iter().map(|t| if t.s == "**" { "^" } else { t.s.as_str() }).collect();
                    let v = eval(&text, &self.env).map_err(|e| p.err("SQ-004", e))?;
                    self.env.insert(name, v);
                }
            }
            return Ok(());
        }
        self.call(p, line, depth)
    }
    fn call(&mut self, p: &mut Cursor, line: usize, depth: usize) -> R<()> {
        let name = p.ident()?;
        p.need("(")?;
        match name.as_str() {
            "print" => { let mut d = 1; while d > 0 { match p.next()?.as_str() { "(" => d += 1, ")" => d -= 1, _ => {} } } self.notes.push(format!("W003 line {line}: print() is output, not part of the circuit")); return Ok(()); }
            "probabilities" | "measure_all" | "engine_nnz" => { let mut d = 1; while d > 0 { match p.next()?.as_str() { "(" => d += 1, ")" => d -= 1, _ => {} } } return Ok(()); }
            _ => {}
        }
        let mut qubits: Vec<Vec<usize>> = vec![];
        let mut params = vec![];
        while !p.eat(")") {
            if self.regs.contains_key(p.peek()) { qubits.push(self.qubit(p)?); } else { params.push(p.value(&[",", ")"], &self.env)?); }
            p.eat(",");
        }
        let flat: Vec<usize> = qubits.iter().flatten().copied().collect();
        if name == "qft" || name == "iqft" {
            let n = flat.len();
            let mut c = Circuit::new(self.prog.n);
            for i in (0..n).rev() { c.g("h", &[flat[i]]); for j in (0..i).rev() { c.r("cp", &[flat[j], flat[i]], &[PI / (1u64 << (i - j)) as f64]); } }
            for i in 0..n / 2 { c.g("swap", &[flat[i], flat[n - 1 - i]]); }
            if name == "iqft" { c = c.inverse()?; }
            for g in c.ops { self.prog.push(p, g, line)?; }
            return Ok(());
        }
        if name == "measure" { for q in flat { let mut g = Gate::new("measure", &[q]); g.clbits = vec![self.prog.ncl]; self.prog.ncl += 1; self.prog.push(p, g, line)?; } return Ok(()); }
        let gate = gate_name(match name.as_str() { "Toffoli" => "ccx", "Fredkin" => "cswap", "CNOT" => "cx", "Phase" => "p", "SXdg" => "sxdg", "Sdg" => "sdg", "Tdg" => "tdg", "SWAP" => "swap", "iSWAP" => "iswap", other => other });
        if gate == "gphase" { self.prog.phase += params.first().copied().unwrap_or(0.0); return Ok(()); }
        if qubits.len() == 1 && depth < 33 && matches!(gate.as_str(), "h" | "x" | "y" | "z" | "s" | "t" | "sdg" | "tdg" | "sx" | "sxdg" | "rx" | "ry" | "rz" | "p" | "u") {
            for q in flat { self.prog.push(p, Gate::p(&gate, &[q], &params), line)?; }
            return Ok(());
        }
        if flat.is_empty() || qubits.iter().any(|q| q.len() != 1) { return Err(p.err("SQ-020", format!("unsupported statement or arguments: {name}(…)"))); }
        self.prog.push(p, Gate::p(&gate, &flat, &params), line)
    }
}

/// Static `.sq` programs: registers, gates, bounded `for` loops. Nothing is executed.
pub fn parse_sq(src: &str) -> R<Parsed> {
    let mut p = Cursor { t: lex(src, true)?, i: 0 };
    p.need("simulate")?;
    p.need("(")?;
    let env = HashMap::from([("pi".to_string(), PI), ("PI".to_string(), PI), ("tau".to_string(), 2.0 * PI)]);
    let n = p.value(&[",", ")"], &env)? as usize;
    let mut notes = vec![];
    while p.eat(",") { let key = p.ident()?; p.need("=")?; let v = p.expr_text(&[",", ")"])?; notes.push(format!("W004 simulate option {key}={v} is a run setting")); }
    p.need(")")?;
    if n == 0 || n > MAX_QUBITS { return Err(p.err("SQ-012", "qubit count out of range")); }
    let (start, end) = p.block()?;
    if p.i < p.t.len() { return Err(p.err("SQ-030", "code after the simulate block is not supported")); }
    let mut sq = Sq { prog: Program { n, ..Program::default() }, notes, env, regs: HashMap::new() };
    p.i = start;
    while p.i < end { sq.statement(&mut p, 0)?; }
    finish(sq.prog, sq.notes)
}

/// Read any supported format.
pub fn import(format: &str, source: &J, bind: Option<&J>) -> R<Parsed> {
    let text = || source.as_str().ok_or_else(|| "'source' must be text for this format".to_string());
    match format {
        "qasm2" | "qasm3" | "qasm" => parse_qasm(text()?, &crate::circuit::bindings(bind)?),
        // the small static parser has the most precise diagnostics; the full language covers the rest
        "sq" => parse_sq(text()?).or_else(|e| crate::script::circuit(text()?).map(|(circuit, lines, notes)| Parsed { circuit, lines, notes }).map_err(|_| e)),
        "sqir" | "json" => {
            let parsed;
            let j = match source.as_str() { Some(s) => { parsed = J::parse(s)?; &parsed } None => source };
            if j.has("sqir_version") && j.s_or("sqir_version", "") != "1.0" { return Err("unsupported SQIR version".into()); }
            let c = Circuit::from_json(j.get("circuit").unwrap_or(j), bind)?;
            let lines = vec![0; c.ops.len()];
            Ok(Parsed { circuit: c, lines, notes: vec![] })
        }
        other => Err(format!("cannot import '{other}'; importers: qasm2, qasm3, sq, sqir")),
    }
}

// ── export ──────────────────────────────────────────────────────────────────
pub struct Target { pub id: &'static str, pub label: &'static str, pub gates: &'static str, pub measure: bool, pub mid: bool, pub cond: bool, pub parse: bool }
pub const TARGETS: &[Target] = &[
    Target { id: "qasm2", label: "OpenQASM 2.0", gates: "id x y z h s sdg t tdg sx sxdg rx ry rz p u cx cy cz ch cp crx cry crz cu swap ccx cswap rxx rzz", measure: true, mid: true, cond: true, parse: true },
    Target { id: "qasm3", label: "OpenQASM 3.0", gates: "id x y z h s sdg t tdg sx sxdg rx ry rz p u cx cy cz ch cp crx cry crz cu swap ccx cswap", measure: true, mid: true, cond: true, parse: true },
    Target { id: "braket_qasm3", label: "OpenQASM 3 (Amazon Braket gate names)", gates: "x y z h s sdg t tdg sx rx ry rz p cx cy cz cp swap ccx cswap iswap rxx ryy rzz", measure: true, mid: false, cond: false, parse: false },
    Target { id: "sq", label: "Sansqrit .sq", gates: "x y z h s sdg t tdg sx sxdg rx ry rz p cx cz cp swap ccx cswap", measure: true, mid: false, cond: false, parse: true },
    Target { id: "sqir", label: "Sansqrit IR JSON", gates: "*", measure: true, mid: true, cond: true, parse: true },
    Target { id: "qiskit", label: "Qiskit Python source", gates: "id x y z h s sdg t tdg sx sxdg rx ry rz p u cx cy cz ch cp crx cry crz swap ccx cswap rxx ryy rzz iswap ecr", measure: true, mid: true, cond: true, parse: false },
    Target { id: "cirq", label: "Cirq Python source", gates: "x y z h s sdg t tdg rx ry rz p cx cz swap ccx cswap", measure: true, mid: true, cond: false, parse: false },
    Target { id: "pennylane", label: "PennyLane Python source", gates: "x y z h s t sx rx ry rz p cx cy cz cp crx cry crz swap ccx cswap", measure: true, mid: false, cond: false, parse: false },
    Target { id: "braket", label: "Amazon Braket Python source", gates: "x y z h s sdg t tdg rx ry rz p cx cy cz cp swap ccx cswap", measure: true, mid: false, cond: false, parse: false },
    Target { id: "cudaq", label: "CUDA-Q Python kernel source", gates: "x y z h s t rx ry rz p cx cz swap ccx", measure: true, mid: false, cond: false, parse: false },
    Target { id: "pytket", label: "pytket Python source", gates: "x y z h s sdg t tdg rx ry rz p cx cz swap ccx", measure: true, mid: false, cond: false, parse: false },
    Target { id: "quil", label: "Quil", gates: "x y z h s t rx ry rz p cx cz cp swap iswap ccx cswap", measure: true, mid: true, cond: true, parse: false },
    Target { id: "qsharp", label: "Q# operation", gates: "x y z h s sdg t tdg rx ry rz p cx cy cz swap ccx", measure: true, mid: false, cond: false, parse: false },
    Target { id: "qir", label: "QIR base profile (.ll)", gates: "x y z h s sdg t tdg rx ry rz cx cz swap", measure: true, mid: false, cond: false, parse: false },
    Target { id: "stim", label: "Stim", gates: "x y z h s sdg sx sxdg cx cy cz swap iswap", measure: true, mid: true, cond: true, parse: false },
];

fn target(id: &str) -> R<&'static Target> { TARGETS.iter().find(|t| t.id == id).ok_or_else(|| format!("unknown format '{id}'; formats: {}", TARGETS.iter().map(|t| t.id).collect::<Vec<_>>().join(", "))) }

/// Rewrite gates the target lacks into ones it has; refuse or (lossy) drop what cannot be expressed.
pub fn lower(circ: &Circuit, t: &Target, lossy: bool) -> R<(Circuit, Vec<String>)> {
    let mut out = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
    let mut report = vec![];
    let supported = |g: &str| t.gates == "*" || t.gates.split(' ').any(|x| x == g);
    let last_gate_on = |i: usize, q: usize| circ.ops[i + 1..].iter().all(|g| !g.qubits.contains(&q) || g.name == "barrier" || g.name == "measure");
    let cannot = |msg: String, report: &mut Vec<String>| -> R<()> { if lossy { report.push(format!("dropped: {msg}")); Ok(()) } else { Err(format!("{} cannot express {msg}. Use lossy mode to drop it explicitly.", t.label)) } };
    for (i, g) in circ.ops.iter().enumerate() {
        if g.cond.is_some() && !t.cond { cannot(format!("the classical condition on operation {i} ({})", g.name), &mut report)?; continue; }
        match g.name.as_str() {
            "barrier" => out.ops.push(g.clone()),
            "delay" => cannot(format!("the delay at operation {i}"), &mut report)?,
            "measure" => {
                if !t.mid && !last_gate_on(i, g.qubits[0]) { cannot(format!("a measurement followed by more gates (operation {i})"), &mut report)?; continue; }
                out.ops.push(g.clone());
            }
            "reset" => if t.mid && t.id != "cirq" { out.ops.push(g.clone()) } else { cannot(format!("the reset at operation {i}"), &mut report)? },
            name if supported(name) => out.ops.push(g.clone()),
            name => {
                let mut one = Circuit::new(circ.n);
                let mut bare = g.clone();
                bare.cond = None;
                one.ops.push(bare);
                if t.id == "stim" {
                    // rotations at quarter turns are Clifford
                    let k = g.params.first().map(|a| a / FRAC_PI_2);
                    let quarter = k.filter(|k| (k - k.round()).abs() < 1e-9).map(|k| (k.round() as i64).rem_euclid(4));
                    let names: Option<&[&str]> = match (name, quarter) {
                        (_, Some(0)) => Some(&[]),
                        ("rz" | "p", Some(k)) => Some([&["s"][..], &["z"], &["sdg"]][k as usize - 1]),
                        ("rx", Some(k)) => Some([&["sx"][..], &["x"], &["sxdg"]][k as usize - 1]),
                        ("ry", Some(1)) => Some(&["z", "h"]), ("ry", Some(2)) => Some(&["y"]), ("ry", Some(3)) => Some(&["h", "z"]),
                        _ => None,
                    };
                    let Some(names) = names else { return Err(format!("Stim holds Clifford circuits only: operation {i} ({name}) is not Clifford")) };
                    for n in names { let mut x = Gate::new(n, &g.qubits); x.cond = g.cond.clone(); out.ops.push(x); }
                    report.push(format!("rewrote {name} as Clifford gates (global phase ignored)"));
                    continue;
                }
                let basis = crate::compile::translate(&one, "zyz")?;
                out.phase += if g.cond.is_none() { basis.phase - one.phase } else { 0.0 };
                for mut x in basis.ops {
                    if !supported(&x.name) { return Err(format!("{} cannot express {name}: its decomposition needs {}", t.label, x.name)); }
                    x.cond = g.cond.clone();
                    out.ops.push(x);
                }
                let note = format!("decomposed {name} exactly");
                if !report.contains(&note) { report.push(note); }
            }
        }
    }
    Ok((out, report))
}

fn num(x: f64) -> String { if x == 0.0 { "0".into() } else { format!("{x}") } }
fn list(p: &[f64]) -> String { p.iter().map(|&x| num(x)).collect::<Vec<_>>().join(", ") }

fn q3(g: &Gate, braket: bool) -> String {
    let name = if braket { match g.name.as_str() { "cx" => "cnot", "p" => "phaseshift", "cp" => "cphaseshift", "sdg" => "si", "tdg" => "ti", "sx" => "v", "ccx" => "ccnot", "rxx" => "xx", "ryy" => "yy", "rzz" => "zz", n => n } } else { &g.name };
    let q = g.qubits.iter().map(|q| format!("q[{q}]")).collect::<Vec<_>>().join(", ");
    if g.params.is_empty() { format!("{name} {q};") } else { format!("{name}({}) {q};", list(&g.params)) }
}

fn emit(t: &Target, c: &Circuit) -> R<String> {
    let mut o: Vec<String> = vec![];
    let n = c.n;
    let ncl = c.ncl;
    let qs = |g: &Gate, f: &dyn Fn(usize) -> String| g.qubits.iter().map(|&q| f(q)).collect::<Vec<_>>().join(", ");
    match t.id {
        "qasm2" => {
            let split = c.ops.iter().any(|g| g.cond.as_ref().is_some_and(|(b, _)| !(b.len() == ncl && b.iter().enumerate().all(|(i, &x)| i == x))));
            o.extend(["OPENQASM 2.0;".into(), "include \"qelib1.inc\";".into(), format!("qreg q[{n}];")]);
            if split { for i in 0..ncl { o.push(format!("creg c{i}[1];")); } } else if ncl > 0 { o.push(format!("creg c[{ncl}];")); }
            let bit = |b: usize| if split { format!("c{b}[0]") } else { format!("c[{b}]") };
            for g in &c.ops {
                let line = match g.name.as_str() {
                    "measure" => format!("measure q[{}] -> {};", g.qubits[0], bit(g.clbits[0])),
                    "barrier" => format!("barrier {};", qs(g, &|q| format!("q[{q}]"))),
                    "p" => format!("u1({}) q[{}];", num(g.params[0]), g.qubits[0]),
                    "cp" => format!("cu1({}) {};", num(g.params[0]), qs(g, &|q| format!("q[{q}]"))),
                    "u" => format!("u3({}) q[{}];", list(&g.params), g.qubits[0]),
                    "cu" => format!("cu3({}) {};", list(&g.params), qs(g, &|q| format!("q[{q}]"))),
                    _ => q3(g, false),
                };
                match &g.cond {
                    None => o.push(line),
                    Some((bits, v)) if !split => o.push(format!("if(c=={v}) {line}{}", if bits.is_empty() { "" } else { "" })),
                    Some((bits, v)) if bits.len() == 1 => o.push(format!("if(c{}=={v}) {line}", bits[0])),
                    _ => return Err("OpenQASM 2 cannot express a condition on a subset of several bits".into()),
                }
            }
        }
        "qasm3" | "braket_qasm3" => {
            let braket = t.id == "braket_qasm3";
            o.push("OPENQASM 3.0;".into());
            if !braket { o.push("include \"stdgates.inc\";".into()); }
            o.push(format!("qubit[{n}] q;"));
            if ncl > 0 { o.push(format!("bit[{ncl}] c;")); }
            if c.phase.abs() > 1e-12 && !braket { o.push(format!("gphase({});", num(c.phase))); }
            for g in &c.ops {
                let line = match g.name.as_str() {
                    "measure" => format!("c[{}] = measure q[{}];", g.clbits[0], g.qubits[0]),
                    "reset" => format!("reset q[{}];", g.qubits[0]),
                    "barrier" => format!("barrier {};", qs(g, &|q| format!("q[{q}]"))),
                    "u" if !braket => format!("U({}) q[{}];", list(&g.params), g.qubits[0]),
                    "cu" => format!("cu({}, 0) {};", list(&g.params), qs(g, &|q| format!("q[{q}]"))),
                    _ => q3(g, braket),
                };
                match &g.cond {
                    None => o.push(line),
                    Some((bits, v)) => o.push(format!("if ({}) {{ {line} }}", bits.iter().enumerate().map(|(i, b)| format!("c[{b}] == {}", v >> i & 1)).collect::<Vec<_>>().join(" && "))),
                }
            }
        }
        "sq" => {
            o.extend([format!("simulate({n}) {{"), format!("    let q = quantum_register({n})")]);
            if c.phase.abs() > 1e-12 { o.push(format!("    gphase({})", num(c.phase))); }
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                let name = match g.name.as_str() { "cx" => "CNOT".into(), "ccx" => "Toffoli".into(), "cswap" => "Fredkin".into(), "swap" => "SWAP".into(), "sdg" => "Sdg".into(), "tdg" => "Tdg".into(), "sxdg" => "SXdg".into(), "sx" => "SX".into(), "p" => "Phase".into(), "cz" => "CZ".into(), "cp" => "CP".into(), "measure" => "measure".into(), x => { let mut s = x.to_string(); s[..1].make_ascii_uppercase(); s } };
                let mut args: Vec<String> = g.qubits.iter().map(|q| format!("q[{q}]")).collect();
                args.extend(g.params.iter().map(|&x| num(x)));
                o.push(format!("    {name}({})", args.join(", ")));
            }
            o.push("}".into());
        }
        "sqir" => return Ok(obj! {"sqir_version" => "1.0", "bit_order" => "little-endian", "circuit" => c.to_json()}.to_string()),
        "qiskit" => {
            o.extend(["from qiskit import QuantumCircuit".into(), "".into(), format!("qc = QuantumCircuit({n}, {ncl})")]);
            if c.phase.abs() > 1e-12 { o.push(format!("qc.global_phase = {}", num(c.phase))); }
            for g in &c.ops {
                let mut args: Vec<String> = g.params.iter().map(|&x| num(x)).collect();
                args.extend(g.qubits.iter().map(|q| q.to_string()));
                let line = match g.name.as_str() { "measure" => format!("qc.measure({}, {})", g.qubits[0], g.clbits[0]), "u" => format!("qc.u({})", args.join(", ")), name => format!("qc.{name}({})", args.join(", ")) };
                match &g.cond { None => o.push(line), Some((bits, v)) if bits.len() == 1 => o.extend([format!("with qc.if_test((qc.clbits[{}], {v})):", bits[0]), format!("    {line}")]), _ => return Err("only single-bit conditions are exported to Qiskit source".into()) }
            }
        }
        "cirq" => {
            o.extend(["import cirq".into(), "".into(), format!("q = cirq.LineQubit.range({n})"), "circuit = cirq.Circuit()".into()]);
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                let args = qs(g, &|q| format!("q[{q}]"));
                let expr = match g.name.as_str() {
                    "measure" => format!("cirq.measure({args}, key='c{}')", g.clbits[0]), "h" => format!("cirq.H({args})"), "x" => format!("cirq.X({args})"), "y" => format!("cirq.Y({args})"), "z" => format!("cirq.Z({args})"),
                    "s" => format!("cirq.S({args})"), "sdg" => format!("(cirq.S**-1)({args})"), "t" => format!("cirq.T({args})"), "tdg" => format!("(cirq.T**-1)({args})"),
                    "rx" | "ry" | "rz" => format!("cirq.{}({})({args})", g.name, num(g.params[0])), "p" => format!("cirq.ZPowGate(exponent={})({args})", num(g.params[0] / PI)),
                    "cx" => format!("cirq.CNOT({args})"), "cz" => format!("cirq.CZ({args})"), "swap" => format!("cirq.SWAP({args})"), "ccx" => format!("cirq.TOFFOLI({args})"), "cswap" => format!("cirq.FREDKIN({args})"),
                    other => return Err(format!("no Cirq mapping for {other}")),
                };
                o.push(format!("circuit.append({expr})"));
            }
        }
        "pennylane" => {
            o.extend(["import pennylane as qml".into(), "".into(), format!("dev = qml.device(\"default.qubit\", wires={n})"), "".into(), "@qml.qnode(dev)".into(), "def circuit():".into()]);
            let mut measured = vec![];
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                if g.name == "measure" { measured.push(g.qubits[0]); continue; }
                let w = if g.qubits.len() == 1 { g.qubits[0].to_string() } else { format!("[{}]", qs(g, &|q| q.to_string())) };
                let name = match g.name.as_str() { "h" => "Hadamard", "x" => "PauliX", "y" => "PauliY", "z" => "PauliZ", "s" => "S", "t" => "T", "sx" => "SX", "rx" => "RX", "ry" => "RY", "rz" => "RZ", "p" => "PhaseShift", "cx" => "CNOT", "cy" => "CY", "cz" => "CZ", "cp" => "ControlledPhaseShift", "crx" => "CRX", "cry" => "CRY", "crz" => "CRZ", "swap" => "SWAP", "ccx" => "Toffoli", "cswap" => "CSWAP", other => return Err(format!("no PennyLane mapping for {other}")) };
                let p = if g.params.is_empty() { String::new() } else { format!("{}, ", list(&g.params)) };
                o.push(format!("    qml.{name}({p}wires={w})"));
            }
            if measured.is_empty() { measured = (0..n).collect(); }
            o.push(format!("    return qml.probs(wires=[{}])", measured.iter().map(|q| q.to_string()).collect::<Vec<_>>().join(", ")));
        }
        "braket" => {
            o.extend(["from braket.circuits import Circuit".into(), "".into(), "circuit = Circuit()".into()]);
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                let name = match g.name.as_str() { "cx" => "cnot", "cy" => "cy", "p" => "phaseshift", "cp" => "cphaseshift", "sdg" => "si", "tdg" => "ti", "ccx" => "ccnot", "cswap" => "cswap", n => n };
                let mut args: Vec<String> = g.qubits.iter().map(|q| q.to_string()).collect();
                args.extend(g.params.iter().map(|&x| num(x)));
                o.push(format!("circuit.{name}({})", args.join(", ")));
            }
        }
        "cudaq" => {
            o.extend(["import cudaq".into(), "".into(), "@cudaq.kernel".into(), "def circuit():".into(), format!("    q = cudaq.qvector({n})")]);
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                let q = |i: usize| format!("q[{}]", g.qubits[i]);
                o.push(match g.name.as_str() {
                    "measure" => format!("    mz({})", q(0)), "cx" => format!("    x.ctrl({}, {})", q(0), q(1)), "cz" => format!("    z.ctrl({}, {})", q(0), q(1)), "ccx" => format!("    x.ctrl({}, {}, {})", q(0), q(1), q(2)),
                    "swap" => format!("    swap({}, {})", q(0), q(1)), "p" => format!("    r1({}, {})", num(g.params[0]), q(0)), "rx" | "ry" | "rz" => format!("    {}({}, {})", g.name, num(g.params[0]), q(0)), name => format!("    {name}({})", q(0)),
                });
            }
        }
        "pytket" => {
            o.extend(["from pytket import Circuit".into(), "".into(), format!("c = Circuit({n}, {ncl})")]);
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                let name = match g.name.as_str() { "measure" => "Measure", "cx" => "CX", "cz" => "CZ", "ccx" => "CCX", "swap" => "SWAP", "p" => "U1", "h" => "H", "x" => "X", "y" => "Y", "z" => "Z", "s" => "S", "sdg" => "Sdg", "t" => "T", "tdg" => "Tdg", "rx" => "Rx", "ry" => "Ry", "rz" => "Rz", other => return Err(format!("no pytket mapping for {other}")) };
                let mut args: Vec<String> = g.params.iter().map(|&x| num(x / PI)).collect(); // pytket angles are half-turns
                args.extend(g.qubits.iter().map(|q| q.to_string()));
                if g.name == "measure" { args.push(g.clbits[0].to_string()); }
                o.push(format!("c.{name}({})", args.join(", ")));
            }
        }
        "quil" => {
            if ncl > 0 { o.push(format!("DECLARE ro BIT[{ncl}]")); }
            for (i, g) in c.ops.iter().enumerate() {
                if g.name == "barrier" { o.push(format!("FENCE {}", g.qubits.iter().map(|q| q.to_string()).collect::<Vec<_>>().join(" "))); continue; }
                let q = g.qubits.iter().map(|q| q.to_string()).collect::<Vec<_>>().join(" ");
                let line = match g.name.as_str() {
                    "measure" => format!("MEASURE {q} ro[{}]", g.clbits[0]), "reset" => format!("RESET {q}"), "cx" => format!("CNOT {q}"), "ccx" => format!("CCNOT {q}"), "cswap" => format!("CSWAP {q}"),
                    "p" => format!("PHASE({}) {q}", num(g.params[0])), "cp" => format!("CPHASE({}) {q}", num(g.params[0])),
                    name if g.params.is_empty() => format!("{} {q}", name.to_uppercase()), name => format!("{}({}) {q}", name.to_uppercase(), list(&g.params)),
                };
                match &g.cond {
                    None => o.push(line),
                    Some((bits, v)) if bits.len() == 1 => { let jump = if *v == 1 { "JUMP-UNLESS" } else { "JUMP-WHEN" }; o.extend([format!("{jump} @skip{i} ro[{}]", bits[0]), line, format!("LABEL @skip{i}")]); }
                    _ => return Err("only single-bit conditions are exported to Quil".into()),
                }
            }
        }
        "qsharp" => {
            o.extend(["operation Circuit() : Result[] {".into(), format!("    use q = Qubit[{n}];"), format!("    mutable c = [Zero, size = {ncl}];")]);
            for g in &c.ops {
                if g.name == "barrier" { continue; }
                let q = |i: usize| format!("q[{}]", g.qubits[i]);
                o.push(match g.name.as_str() {
                    "measure" => format!("    set c w/= {} <- M({});", g.clbits[0], q(0)), "cx" => format!("    CNOT({}, {});", q(0), q(1)), "cy" => format!("    CY({}, {});", q(0), q(1)), "cz" => format!("    CZ({}, {});", q(0), q(1)),
                    "swap" => format!("    SWAP({}, {});", q(0), q(1)), "ccx" => format!("    CCNOT({}, {}, {});", q(0), q(1), q(2)), "p" => format!("    R1({}, {});", num(g.params[0]), q(0)),
                    "rx" | "ry" | "rz" => format!("    R{}({}, {});", &g.name[1..], num(g.params[0]), q(0)), "sdg" => format!("    Adjoint S({});", q(0)), "tdg" => format!("    Adjoint T({});", q(0)),
                    name => format!("    {}({});", name.to_uppercase(), q(0)),
                });
            }
            o.extend(["    ResetAll(q);".into(), "    return c;".into(), "}".into()]);
        }
        "qir" => {
            let q = |i: usize| format!("%Qubit* inttoptr (i64 {i} to %Qubit*)");
            let mut body = vec![];
            let mut used = std::collections::BTreeSet::new();
            let mut meas = vec![];
            for g in &c.ops {
                match g.name.as_str() {
                    "barrier" => {}
                    "measure" => meas.push((g.qubits[0], g.clbits[0])),
                    name => {
                        let (func, form) = match name { "cx" => ("cnot".to_string(), "body"), "sdg" => ("s".into(), "adj"), "tdg" => ("t".into(), "adj"), other => (other.into(), "body") };
                        let mut ty: Vec<&str> = g.params.iter().map(|_| "double").collect();
                        ty.extend(g.qubits.iter().map(|_| "%Qubit*"));
                        used.insert(format!("declare void @__quantum__qis__{func}__{form}({})", ty.join(", ")));
                        let mut args: Vec<String> = g.params.iter().map(|x| format!("double {x:e}")).collect();
                        args.extend(g.qubits.iter().map(|&i| q(i)));
                        body.push(format!("  call void @__quantum__qis__{func}__{form}({})", args.join(", ")));
                    }
                }
            }
            for (qb, b) in &meas { body.push(format!("  call void @__quantum__qis__mz__body({}, %Result* inttoptr (i64 {b} to %Result*))", q(*qb))); }
            if !meas.is_empty() { used.insert("declare void @__quantum__qis__mz__body(%Qubit*, %Result*)".into()); }
            o.extend(["%Qubit = type opaque".into(), "%Result = type opaque".into(), "".into(), "define void @main() #0 {".into(), "entry:".into()]);
            o.extend(body);
            o.extend(["  ret void".into(), "}".into(), "".into()]);
            o.extend(used);
            o.extend(["".into(), format!("attributes #0 = {{ \"entry_point\" \"qir_profiles\"=\"base_profile\" \"required_num_qubits\"=\"{n}\" \"required_num_results\"=\"{ncl}\" }}")]);
        }
        "stim" => {
            let mut records: Vec<usize> = vec![];
            for g in &c.ops {
                let q = g.qubits.iter().map(|q| q.to_string()).collect::<Vec<_>>().join(" ");
                if let Some((bits, v)) = &g.cond {
                    if bits.len() != 1 || *v != 1 || !matches!(g.name.as_str(), "x" | "y" | "z") { return Err("Stim feed-forward supports X, Y or Z controlled by one measured bit".into()); }
                    let pos = records.iter().rposition(|&b| b == bits[0]).ok_or("a condition reads a bit that was never measured")?;
                    o.push(format!("C{} rec[-{}] {q}", g.name.to_uppercase(), records.len() - pos));
                    continue;
                }
                o.push(match g.name.as_str() {
                    "barrier" => "TICK".into(), "measure" => { records.push(g.clbits[0]); format!("M {q}") } "reset" => format!("R {q}"), "sdg" => format!("S_DAG {q}"), "sx" => format!("SQRT_X {q}"), "sxdg" => format!("SQRT_X_DAG {q}"), name => format!("{} {q}", name.to_uppercase()),
                });
            }
        }
        other => return Err(format!("no exporter for {other}")),
    }
    Ok(o.join("\n") + "\n")
}

/// Export with lowering, a change report and (where an importer exists) a verified round trip.
pub fn export(circ: &Circuit, format: &str, lossy: bool) -> R<(String, Vec<String>, J)> {
    let t = target(format)?;
    let (low, report) = lower(circ, t, lossy)?;
    let text = emit(t, &low)?;
    let mut check = J::Null;
    if t.parse {
        let back = import(if format == "sqir" { "sqir" } else if format == "sq" { "sq" } else { "qasm" }, &J::from(text.as_str()), None)?;
        let unitary = |c: &Circuit| c.ops.iter().all(|g| (g.is_unitary() || g.name == "barrier") && g.cond.is_none());
        check = if unitary(circ) && unitary(&back.circuit) && back.circuit.n == circ.n && circ.n <= crate::compile::MAX_UNITARY {
            let (same, level, diff) = crate::compile::equivalent(circ, &back.circuit)?;
            obj! {"method" => "unitary comparison after re-import", "equivalent" => same, "level" => level, "difference" => diff}
        } else {
            let ops = |c: &Circuit| c.ops.iter().filter(|g| g.name != "barrier").count();
            obj! {"method" => "re-import only (circuit has non-unitary steps or is too wide)", "parsed" => true, "operations" => ops(&back.circuit)}
        };
    }
    Ok((text, report, check))
}

fn parsed_json(p: &Parsed) -> Vec<(String, J)> {
    vec![("circuit".into(), p.circuit.to_json()), ("qubits".into(), J::from(p.circuit.n)), ("operations".into(), J::from(p.circuit.ops.len())), ("source_lines".into(), J::from(p.lines.iter().take(5000).copied().collect::<Vec<_>>())), ("warnings".into(), J::from(p.notes.clone()))]
}

fn import_circuit(a: &J) -> R {
    let format = a.s("format")?;
    match import(format, a.get("source").ok_or("'source' is required")?, a.get("bind")) {
        Ok(p) => { let mut f = vec![("valid".to_string(), J::from(true))]; f.extend(parsed_json(&p)); Ok(J::Obj(f)) }
        Err(e) => {
            // structured diagnostic: code, line, column, message
            let mut parts = e.splitn(2, ": ");
            let head = parts.next().unwrap_or("");
            let message = parts.next().unwrap_or(&e).to_string();
            let code = head.split(' ').next().filter(|c| c.starts_with('E') || c.starts_with("SQ-")).map(String::from);
            let pos = head.split("line ").nth(1).and_then(|p| p.split_once(':'));
            Ok(obj! {"valid" => false, "diagnostic" => obj!{"code" => code.unwrap_or_else(|| "E000".into()), "line" => pos.and_then(|p| p.0.parse::<usize>().ok()), "column" => pos.and_then(|p| p.1.parse::<usize>().ok()), "message" => message, "full" => e.clone()}})
        }
    }
}

fn export_circuit(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let format = a.s("format")?;
    let (text, report, check) = export(&circ, format, a.b_or("lossy", false))?;
    Ok(obj! {"format" => format, "text" => text.clone(), "changes" => report, "verification" => check,
        "manifest" => obj!{"format" => format, "sha256" => sha256(text.as_bytes()), "bytes" => text.len(), "qubits" => circ.n, "operations" => circ.ops.len(), "bit_order" => "little-endian", "engine" => env!("CARGO_PKG_VERSION"), "lossy" => a.b_or("lossy", false)}})
}

fn convert(a: &J) -> R {
    let p = import(a.s("from")?, a.get("source").ok_or("'source' is required")?, a.get("bind"))?;
    let (text, report, check) = export(&p.circuit, a.s("to")?, a.b_or("lossy", false))?;
    Ok(obj! {"text" => text, "warnings" => p.notes, "changes" => report, "verification" => check})
}

fn formats(_: &J) -> R {
    Ok(obj! {"importers" => vec!["qasm2", "qasm3", "sq", "sqir"], "exporters" => J::Arr(TARGETS.iter().map(|t| obj!{"id" => t.id, "name" => t.label, "native_gates" => t.gates, "mid_circuit_measurement" => t.mid, "classical_conditions" => t.cond, "round_trip_checked" => t.parse,
        "kind" => if matches!(t.id, "qiskit" | "cirq" | "pennylane" | "braket" | "cudaq" | "pytket") { "source code text; the SDK is not run here" } else { "text format" }}).collect()), "modes" => vec!["strict (default): refuse anything the format cannot say", "lossy: drop it and list what was dropped"]})
}

fn gate_registry(_: &J) -> R {
    let names = "id x y z h s sdg t tdg sx sxdg rx ry rz p u u2 r swap iswap iswapdg dcx dcxdg ecr rxx ryy rzz rzx cx cy cz ch cs csdg csx csxdg cp crx cry crz cu ccx ccz cswap";
    let rows: Vec<J> = names.split(' ').map(|n| {
        let params = match n { "rx" | "ry" | "rz" | "p" | "rxx" | "ryy" | "rzz" | "rzx" | "cp" | "crx" | "cry" | "crz" => 1, "u2" | "r" => 2, "u" | "cu" => 3, _ => 0 };
        let qubits = if matches!(n, "ccx" | "ccz" | "cswap") { 3 } else if matches!(n, "swap" | "iswap" | "iswapdg" | "dcx" | "dcxdg" | "ecr" | "rxx" | "ryy" | "rzz" | "rzx") || (n.starts_with('c') && n != "ccx") { 2 } else { 1 };
        let g = Gate::p(n, &(0..qubits).collect::<Vec<_>>(), &vec![0.37; params]);
        let inverse = { let mut c = Circuit::new(qubits); c.ops.push(g.clone()); c.inverse().ok().and_then(|i| i.ops.first().map(|x| x.name.clone())) };
        let unitary = resolve(&g).map(|(_, _, m)| m.is_unitary(1e-10)).unwrap_or(false);
        obj! {"name" => n, "qubits" => qubits, "parameters" => params, "inverse" => inverse, "unitary_checked" => unitary, "clifford" => matches!(n, "id"|"x"|"y"|"z"|"h"|"s"|"sdg"|"sx"|"sxdg"|"swap"|"iswap"|"iswapdg"|"dcx"|"dcxdg"|"ecr"|"cx"|"cy"|"cz")}
    }).collect();
    Ok(obj! {"gates" => J::Arr(rows), "variable_width" => vec!["mcx", "mcz", "mcp", "unitary"], "non_unitary" => vec!["measure", "reset", "barrier", "delay"]})
}

/// Semantic checks that do not need to run the circuit, and checks against a device target.
fn validate(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let mut issues: Vec<J> = vec![];
    let mut add = |severity: &str, code: &str, op: Option<usize>, message: String| issues.push(obj! {"severity" => severity, "code" => code, "operation" => op, "message" => message});
    let mut used = vec![false; circ.n];
    let mut measured = vec![false; circ.n];
    let mut written = vec![false; circ.ncl];
    for (i, g) in circ.ops.iter().enumerate() {
        for &q in &g.qubits {
            if q >= circ.n { add("error", "V001", Some(i), format!("qubit {q} is out of range")); continue; }
            if g.name != "barrier" { used[q] = true; }
            if measured[q] && g.is_unitary() && g.cond.is_none() { add("warning", "V003", Some(i), format!("qubit {q} is used after measurement without reset")); measured[q] = false; }
            if g.name == "reset" { measured[q] = false; }
        }
        if g.params.iter().any(|p| !p.is_finite()) { add("error", "V002", Some(i), "a parameter is not finite".into()); }
        if let Some((bits, v)) = &g.cond {
            if bits.iter().any(|&b| !written.get(b).copied().unwrap_or(false)) { add("warning", "V004", Some(i), "the condition reads a bit no measurement has written".into()); }
            if bits.len() < 64 && *v >> bits.len() != 0 { add("error", "V005", Some(i), "the condition value does not fit in its bits".into()); }
        }
        if g.name == "measure" { if let (Some(m), Some(w)) = (measured.get_mut(g.qubits[0]), g.clbits.first().and_then(|&b| written.get_mut(b))) { *m = true; if *w { add("warning", "V006", Some(i), "this classical bit is overwritten".into()); } *w = true; } }
    }
    for (q, u) in used.iter().enumerate() { if !u { add("info", "V007", None, format!("qubit {q} is never used")); } }
    if let Some(t) = a.get("target") {
        let max = t.u_max("qubits", circ.n, MAX_QUBITS)?;
        if circ.n > max { add("error", "T001", None, format!("the circuit needs {} qubits, the target has {max}", circ.n)); }
        let basis: Vec<&str> = t.get("basis_gates").and_then(J::as_arr).map(|a| a.iter().filter_map(J::as_str).collect()).unwrap_or_default();
        let edges: Vec<Vec<f64>> = if t.has("coupling") { t.rows("coupling")? } else { vec![] };
        let directed = t.b_or("directed", false);
        let mid = t.b_or("mid_circuit_measurement", true);
        let ff = t.b_or("feed_forward", true);
        for (i, g) in circ.ops.iter().enumerate() {
            if matches!(g.name.as_str(), "barrier") { continue; }
            if !basis.is_empty() && g.is_unitary() && !basis.contains(&g.name.as_str()) { add("error", "T002", Some(i), format!("gate {} is not native to the target", g.name)); }
            if !edges.is_empty() && g.qubits.len() == 2 {
                let (x, y) = (g.qubits[0] as f64, g.qubits[1] as f64);
                if !edges.iter().any(|e| e.len() == 2 && ((e[0] == x && e[1] == y) || (!directed && e[0] == y && e[1] == x))) { add("error", "T003", Some(i), format!("qubits {x} and {y} are not coupled")); }
            }
            if !edges.is_empty() && g.qubits.len() > 2 { add("error", "T004", Some(i), "gates on three or more qubits must be decomposed first".into()); }
            if g.name == "measure" && !mid && circ.ops[i + 1..].iter().any(|h| h.qubits.contains(&g.qubits[0]) && h.name != "barrier") { add("error", "T005", Some(i), "mid-circuit measurement is not supported".into()); }
            if g.cond.is_some() && !ff { add("error", "T006", Some(i), "feed-forward is not supported".into()); }
        }
    }
    let errors = issues.iter().filter(|x| x.s_or("severity", "") == "error").count();
    Ok(obj! {"valid" => errors == 0, "errors" => errors, "issues" => J::Arr(issues)})
}

/// SVG drawing and a LaTeX (quantikz) source of the circuit.
fn draw_circuit(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    if circ.n > 40 || circ.ops.len() > 400 { return Err("drawing is limited to 40 qubits and 400 operations".into()); }
    let mut level = vec![0usize; circ.n];
    let mut placed = vec![];
    for g in &circ.ops {
        let (lo, hi) = (*g.qubits.iter().min().unwrap_or(&0), *g.qubits.iter().max().unwrap_or(&0));
        let col = (lo..=hi).map(|q| level[q]).max().unwrap_or(0);
        (lo..=hi).for_each(|q| level[q] = col + 1);
        placed.push((col, g));
    }
    let cols = level.iter().copied().max().unwrap_or(0);
    let (w, h) = (70 + cols * 56, 30 + circ.n * 40);
    let y = |q: usize| 25 + q * 40;
    let mut s = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" font-family=\"monospace\" font-size=\"12\">");
    for q in 0..circ.n { s += &format!("<line x1=\"40\" y1=\"{0}\" x2=\"{w}\" y2=\"{0}\" stroke=\"#888\"/><text x=\"4\" y=\"{1}\">q{q}</text>", y(q), y(q) + 4); }
    let mut latex: Vec<Vec<String>> = vec![vec!["\\qw".to_string(); cols]; circ.n];
    for (col, g) in &placed {
        let x = 60 + col * 56;
        let ctl = if g.is_unitary() { resolve(g).map(|r| r.0).unwrap_or_default() } else { vec![] };
        let targets: Vec<usize> = g.qubits.iter().copied().filter(|q| !ctl.contains(q)).collect();
        if g.qubits.len() > 1 && g.name != "barrier" { s += &format!("<line x1=\"{x}\" y1=\"{}\" x2=\"{x}\" y2=\"{}\" stroke=\"#333\"/>", y(*g.qubits.iter().min().unwrap_or(&0)), y(*g.qubits.iter().max().unwrap_or(&0))); }
        for &q in &ctl { s += &format!("<circle cx=\"{x}\" cy=\"{}\" r=\"4\" fill=\"#333\"/>", y(q)); if let Some(&t) = targets.first() { latex[q][*col] = format!("\\ctrl{{{}}}", t as i64 - q as i64); } }
        for &q in &targets {
            let yq = y(q);
            if g.name == "barrier" { s += &format!("<line x1=\"{x}\" y1=\"{}\" x2=\"{x}\" y2=\"{}\" stroke=\"#999\" stroke-dasharray=\"3\"/>", yq - 18, yq + 18); continue; }
            let xor = !ctl.is_empty() && matches!(g.name.as_str(), "cx" | "ccx" | "mcx");
            if xor { s += &format!("<circle cx=\"{x}\" cy=\"{yq}\" r=\"10\" fill=\"white\" stroke=\"#333\"/><path d=\"M{x} {}v20M{} {yq}h20\" stroke=\"#333\"/>", yq - 10, x - 10); latex[q][*col] = "\\targ{}".into(); continue; }
            let base = if ctl.is_empty() { g.name.clone() } else { g.name.trim_start_matches('c').trim_start_matches('m').to_string() };
            let label = match base.as_str() { "measure" => "M".to_string(), "reset" => "|0>".to_string(), "swap" => "×".to_string(), b => b.to_uppercase().chars().take(5).collect() };
            let fill = if g.cond.is_some() { "#fff1c2" } else { "#eef2ff" };
            s += &format!("<rect x=\"{}\" y=\"{}\" width=\"40\" height=\"26\" rx=\"4\" fill=\"{fill}\" stroke=\"#444\"/><text x=\"{x}\" y=\"{}\" text-anchor=\"middle\">{label}</text>", x - 20, yq - 13, yq + 4);
            latex[q][*col] = match g.name.as_str() { "measure" => "\\meter{}".into(), _ => format!("\\gate{{\\mathrm{{{label}}}}}") };
        }
    }
    s += "</svg>";
    let tex = format!("\\begin{{quantikz}}\n{}\n\\end{{quantikz}}", latex.iter().map(|row| format!("\\qw & {} & \\qw", row.join(" & "))).collect::<Vec<_>>().join(" \\\\\n"));
    Ok(obj! {"svg" => s, "latex" => tex, "columns" => cols})
}

const BELL_ARGS: &str = r#"{"circuit":{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]}}"#;

pub const OPS: &[Op] = &[
    Op { name: "import_circuit", group: "Interop", summary: "Parse OpenQASM 2/3, .sq or SQIR without executing anything, with line and column diagnostics", run: import_circuit,
        ids: "CMP-016 CMP-021 CMP-022 CMP-109 CMP-020 CMP-008", partial: "CMP-013 CMP-017 CMP-011 V2-006",
        example: r#"{"format":"qasm3","source":"OPENQASM 3.0;\ninclude \"stdgates.inc\";\nqubit[3] q;\nbit[3] c;\nh q[0];\nfor int i in [0:1] { cx q[i], q[i+1]; }\nc = measure q;"}"# },
    Op { name: "export_circuit", group: "Interop", summary: "Export to 15 formats with strict or explicit lossy mode, change report and manifest", run: export_circuit,
        ids: "CMP-103 CMP-106 CMP-108 CMP-110 CMP-111 CMP-113 CMP-119 CMP-120 CMP-125 CMP-126 CMP-128 V2-009 API-019 GL-009", partial: "CMP-112 CMP-115 CMP-116 CMP-117 CMP-118 CMP-122 CMP-123 CMP-129",
        example: r#"{"format":"qasm3","circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"iswap","qubits":[0,1]},{"gate":"rzx","qubits":[0,1],"params":[0.4]}]}}"# },
    Op { name: "convert", group: "Interop", summary: "Format-independent conversion with verification", ids: "CMP-104", partial: "CMP-146", run: convert,
        example: r#"{"from":"sq","to":"qasm2","source":"simulate(3) {\n  let q = quantum_register(3)\n  X(q[0])\n  qft(q)\n  print(probabilities(q))\n}"}"# },
    Op { name: "format_registry", group: "Interop", summary: "Adapter manifest: what each format can express", ids: "CMP-102", partial: "CMP-107", run: formats, example: "{}" },
    Op { name: "gate_registry", group: "Interop", summary: "Instruction registry with arity, parameters, inverses and unitarity checks", ids: "CMP-006", partial: "", run: gate_registry, example: "{}" },
    Op { name: "validate_circuit", group: "Interop", summary: "Semantic validator and target ISA validator", ids: "CMP-007 CMP-139 CMP-012 V2-045", partial: "API-018", run: validate,
        example: r#"{"target":{"qubits":5,"basis_gates":["rz","sx","x","cx"],"coupling":[[0,1],[1,2]],"feed_forward":false},"circuit":{"qubits":3,"clbits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,2]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[0]}]}}"# },
    Op { name: "draw_circuit", group: "Interop", summary: "SVG diagram and quantikz source", ids: "", partial: "CMP-130", run: draw_circuit, example: BELL_ARGS },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    use crate::circuit::Circuit;
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    fn sample() -> Circuit {
        let mut c = Circuit::new(3);
        c.g("h", &[0]).g("cx", &[0, 1]).r("rz", &[2], &[0.3]).r("cp", &[1, 2], &[0.7]).g("swap", &[0, 2]).g("sdg", &[1]).r("u", &[2], &[0.4, 0.2, 0.9]).g("iswap", &[0, 1]).r("rzx", &[2, 0], &[1.1]).g("ecr", &[1, 2]).g("mcx", &[0, 1, 2]).r("crx", &[2, 1], &[0.5]).g("sx", &[0]);
        c
    }
    #[test]
    fn import_circuit__qasm3_loop() {
        let r = ex("import_circuit");
        assert!(r.b_or("valid", false), "{r}");
        assert_eq!(r.f("operations").unwrap(), 6.0);
    }
    #[test]
    fn import_circuit__definitions_modifiers_and_conditions() {
        let src = "OPENQASM 3.0; include \"stdgates.inc\"; input float th; qubit[3] q; bit[1] c; gate g(a) x0, x1 { rz(a/2) x0; cx x0, x1; } g(th) q[0], q[1]; inv @ s q[2]; ctrl @ h q[0], q[1]; negctrl @ x q[0], q[2]; pow(2) @ t q[0]; c[0] = measure q[0]; if (c[0] == 1) { x q[1]; }";
        let p = super::parse_qasm(src, &std::collections::HashMap::from([("th".to_string(), 1.0)])).unwrap();
        assert!(p.circuit.ops.iter().any(|g| g.cond.is_some()));
        assert_eq!(p.circuit.ops[0].params, vec![0.5]);
        assert_eq!(p.circuit.ops[2].name, "sdg");
    }
    #[test]
    fn import_circuit__diagnostics_and_include_refusal() {
        let bad = call("import_circuit", r#"{"format":"qasm2","source":"OPENQASM 2.0;\nqreg q[1];\nfoo q[0];"}"#);
        let d = bad.get("diagnostic").unwrap();
        assert_eq!(d.f("line").unwrap(), 3.0);
        let inc = call("import_circuit", r#"{"format":"qasm2","source":"OPENQASM 2.0;\ninclude \"../../secret\";"}"#);
        assert_eq!(inc.get("diagnostic").unwrap().s("code").unwrap(), "E030");
        let sq = call("import_circuit", r#"{"format":"sq","source":"simulate(1) {\n let q = quantum_register(1)\n os_system(q[0])\n}"}"#);
        assert!(!sq.b_or("valid", true));
    }
    #[test]
    fn export_circuit__every_parsable_format_round_trips() {
        let c = sample();
        for f in ["qasm2", "qasm3", "sq", "sqir"] {
            let (text, _, check) = super::export(&c, f, false).unwrap();
            assert!(check.b_or("equivalent", false), "{f}: {check}\n{text}");
        }
    }
    #[test]
    fn export_circuit__every_source_target_emits() {
        let c = sample();
        for t in super::TARGETS.iter().filter(|t| t.id != "stim") {
            let (text, _, _) = super::export(&c, t.id, false).unwrap_or_else(|e| panic!("{}: {e}", t.id));
            assert!(text.len() > 40, "{}", t.id);
        }
    }
    #[test]
    fn export_circuit__strict_refuses_and_lossy_reports() {
        let dynamic = r#"{"qubits":1,"clbits":1,"ops":[{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[0],"cond":{"bits":[0],"value":1}}]}"#;
        assert!(crate::call("export_circuit", &J::parse(&format!(r#"{{"format":"cirq","circuit":{dynamic}}}"#)).unwrap()).is_err());
        let r = call("export_circuit", &format!(r#"{{"format":"cirq","lossy":true,"circuit":{dynamic}}}"#));
        assert!(!r.arr("changes").unwrap().is_empty());
        assert!(crate::call("export_circuit", &J::parse(r#"{"format":"stim","circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]}]}}"#).unwrap()).is_err());
        assert!(ex("export_circuit").get("verification").unwrap().b_or("equivalent", false));
    }
    #[test]
    fn convert__sq_qft_to_qasm() {
        let r = ex("convert");
        assert!(r.s("text").unwrap().contains("cu1"));
    }
    #[test]
    fn format_registry__lists_targets() { assert_eq!(ex("format_registry").arr("exporters").unwrap().len(), 15); }
    /// rows: CMP-102
    #[test]
    fn format_registry__capability_manifests_forbid_unsupported_fields() {
        let reg = ex("format_registry");
        assert!(reg.arr("importers").unwrap().len() >= 4);
        let exps = reg.arr("exporters").unwrap();
        let cirq = exps.iter().find(|t| t.s_or("id", "") == "cirq").unwrap();
        assert!(!cirq.b_or("classical_conditions", true));
        let stim = exps.iter().find(|t| t.s_or("id", "") == "stim").unwrap();
        assert!(stim.has("native_gates") && stim.has("kind"));
        // Strict export refuses constructs disallowed by target capability manifest.
        let dyn_c = r#"{"qubits":1,"clbits":1,"ops":[{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[0],"cond":{"bits":[0],"value":1}}]}"#;
        assert!(crate::call("export_circuit", &J::parse(&format!(r#"{{"format":"cirq","circuit":{dyn_c}}}"#)).unwrap()).is_err());
        assert!(crate::call("export_circuit", &J::parse(r#"{"format":"stim","circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]}]}}"#).unwrap()).is_err());
    }
    /// rows: CMP-141
    #[test]
    fn format_registry__fixture_manifest_records_pass_fail_unsupported_and_skip() {
        let bell = Circuit::from_json(&J::parse(r#"{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#).unwrap(), None).unwrap();
        let dyn_c = Circuit::from_json(&J::parse(r#"{"qubits":1,"clbits":1,"ops":[{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[0],"cond":{"bits":[0],"value":1}}]}"#).unwrap(), None).unwrap();
        let (mut passed, mut failed, mut unsupported, mut skipped) = (0usize, 0usize, 0usize, 0usize);
        for t in super::TARGETS.iter() {
            match super::export(&bell, t.id, false) {
                Ok(_) if t.parse => passed += 1,
                Ok(_) => skipped += 1, // source-text export without built-in parser
                Err(_) => failed += 1,
            }
            if !t.cond {
                if super::export(&dyn_c, t.id, false).is_err() { unsupported += 1; } else { failed += 1; }
            } else {
                match super::export(&dyn_c, t.id, false) { Ok(_) => passed += 1, Err(_) => unsupported += 1 }
            }
        }
        assert_eq!(failed, 0, "no unexpected export failures");
        assert!(passed >= 4 && unsupported >= 1 && skipped >= 1);
        assert_eq!(passed + failed + unsupported + skipped, super::TARGETS.len() * 2);
    }
    #[test]
    fn gate_registry__all_unitary() { assert!(ex("gate_registry").arr("gates").unwrap().iter().all(|g| g.b_or("unitary_checked", false))); }
    /// rows: CMP-006
    #[test]
    fn gate_registry__validates_arity_params_and_custom_gate() {
        // Invalid qubit arity and parameter counts produce clear errors.
        assert!(crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":2,"ops":[{"gate":"cx","qubits":[0]}]}}"#).unwrap()).unwrap_err().contains("expects 2"));
        assert!(crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0,1]}]}}"#).unwrap()).unwrap_err().contains("expects 1"));
        assert!(crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":1,"ops":[{"gate":"rx","qubits":[0]}]}}"#).unwrap()).unwrap_err().contains("expects 1 parameter"));
        assert!(crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":1,"ops":[{"gate":"h","qubits":[0],"params":[0.5]}]}}"#).unwrap()).unwrap_err().contains("expects 0 parameter"));
        // Custom gate registered declaratively without patching the core.
        let custom = r#"{"circuit":{"qubits":2,"gates":{"rot_entangle":{"qubits":2,"params":["a"],"ops":[{"gate":"ry","qubits":[0],"params":["a"]},{"gate":"cx","qubits":[0,1]}]}},"ops":[{"gate":"rot_entangle","qubits":[0,1],"params":[0.8]}]}}"#;
        let expanded = r#"{"circuit":{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":[0.8]},{"gate":"cx","qubits":[0,1]}]}}"#;
        let a = call("statevector", custom);
        let b = call("statevector", expanded);
        assert_eq!(a.floats("amplitudes").unwrap(), b.floats("amplitudes").unwrap());
        // Wrong custom gate qubit/param count rejected.
        assert!(crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":2,"gates":{"g":{"qubits":2,"params":["a"],"ops":[{"gate":"ry","qubits":[0],"params":["a"]}]}},"ops":[{"gate":"g","qubits":[0],"params":[0.5]}]}}"#).unwrap()).is_err());
        assert!(crate::call("statevector", &J::parse(r#"{"circuit":{"qubits":2,"gates":{"g":{"qubits":2,"params":["a"],"ops":[{"gate":"ry","qubits":[0],"params":["a"]}]}},"ops":[{"gate":"g","qubits":[0,1],"params":[]}]}}"#).unwrap()).is_err());
    }
    /// rows: CMP-001 V2-001
    #[test]
    fn import_circuit__dsl_and_builder_equivalent_ir_and_rejects_malformed() {
        let from_sq = call("import_circuit", r#"{"format":"sq","source":"simulate(2) {\n let q = quantum_register(2)\n H(q[0])\n CNOT(q[0], q[1])\n}"}"#);
        let sq_circ = from_sq.get("circuit").unwrap();
        let builder_circ = J::parse(r#"{"qubits":2,"clbits":0,"phase":0,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#).unwrap();
        let eq = crate::call("equivalence", &crate::obj! {"a" => sq_circ.clone(), "b" => builder_circ.clone()}).unwrap();
        assert!(eq.b_or("equivalent", false), "{eq}");
        assert_eq!(sq_circ.arr("ops").unwrap().len(), builder_circ.arr("ops").unwrap().len());
        // QFT round-trips through sqir without coercion.
        let qft = r#"{"qubits":3,"ops":[{"gate":"x","qubits":[0]},{"gate":"h","qubits":[2]},{"gate":"cp","qubits":[1,2],"params":[1.5707963267948966]},{"gate":"swap","qubits":[0,2]}]}"#;
        let exp = call("export_circuit", &format!(r#"{{"format":"sqir","circuit":{qft}}}"#));
        assert!(exp.get("verification").unwrap().b_or("equivalent", false));
        // Malformed operands fail before optimization.
        assert!(crate::call("compile_optimize", &J::parse(r#"{"circuit":{"qubits":2,"ops":[{"gate":"cx","qubits":[0,0]}]}}"#).unwrap()).is_err());
        assert!(crate::call("compile_optimize", &J::parse(r#"{"circuit":{"qubits":2,"ops":[{"gate":"bogus","qubits":[0]}]}}"#).unwrap()).is_err());
        assert!(crate::call("compile_optimize", &J::parse(r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[5]}]}}"#).unwrap()).is_err());
    }
    #[test]
    fn validate_circuit__finds_target_violations() {
        let r = ex("validate_circuit");
        let codes: Vec<&str> = r.arr("issues").unwrap().iter().filter_map(|i| i.get("code").and_then(J::as_str)).collect();
        for c in ["T002", "T003", "V003"] { assert!(codes.contains(&c), "{c} {codes:?}"); }
    }
    #[test]
    fn draw_circuit__has_wires_and_latex() {
        let r = ex("draw_circuit");
        assert!(r.s("svg").unwrap().starts_with("<svg") && r.s("latex").unwrap().contains("\\ctrl"));
    }
}
