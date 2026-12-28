/**
 * src/bpmn/rust_codegen.js — compile a BPMN 2.0 process diagram into a standalone,
 * zero-dependency Flowable-style Rust state-machine program that stitches into `sqv-engine`.
 */
import { ELEMENTS, END_TYPES, START_TYPES } from './model.js';

const rStr = (s) => JSON.stringify(String(s ?? ''));

function rustValLiteral(v) {
  if (v === null || v === undefined) return 'Val::Null';
  if (typeof v === 'boolean') return `Val::Bool(${v})`;
  if (typeof v === 'number' && Number.isFinite(v)) return `Val::Num(${v}_f64)`;
  return `Val::Str(${rStr(String(v))}.into())`;
}

function compileRules(node) {
  const rules = node.config?.rules || [];
  const otherwise = node.config?.otherwise || {};
  const lines = [];
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    const cond = String(r.when || 'false').trim();
    const sets = Object.entries(r.then || {}).map(([k, v]) => `vars.insert(${rStr(k)}.into(), ${rustValLiteral(v)});`).join(' ');
    lines.push(`        ${i === 0 ? 'if' : 'else if'} eval_cond(${rStr(cond)}, &vars) { ${sets} trace.push(${rStr(`Rule matched: ${r.name || i + 1}`)}.into()); }`);
  }
  const othSets = Object.entries(otherwise).map(([k, v]) => `vars.insert(${rStr(k)}.into(), ${rustValLiteral(v)});`).join(' ');
  if (rules.length) lines.push(`        else { ${othSets} trace.push("Default rule branch".into()); }`);
  else if (othSets) lines.push(`        ${othSets}`);
  return lines.join('\n') || '        trace.push("Rules: no rules configured".into());';
}

function compileConditionExpr(f) {
  if (f.default) return 'true';
  if (f.condition && String(f.condition).trim()) return String(f.condition).trim();
  if (f.filter && Array.isArray(f.filter.conditions) && f.filter.conditions.length) {
    const joiner = f.filter.match === 'any' ? ' || ' : ' && ';
    return f.filter.conditions.map((c) => {
      const opMap = { '=': '==', '≠': '!=', '≥': '>=', '≤': '<=' };
      const op = opMap[c.is] || c.is || '==';
      const val = typeof c.value === 'string' && c.value !== 'true' && c.value !== 'false' && Number.isNaN(Number(c.value))
        ? JSON.stringify(c.value) : String(c.value);
      return `${c.variable} ${op} ${val}`;
    }).join(joiner);
  }
  return 'true';
}

/**
 * Compile a BPMN process JSON into `{ rust, cargoToml }`.
 */
export function generateRustWorkflow(process) {
  const nodes = (process.nodes || []).filter((n) => ELEMENTS[n.type]?.runs !== 'draw');
  const seqs = (process.flows || []).filter((f) => (f.kind || 'sequenceFlow') === 'sequenceFlow');
  const outOf = (id) => seqs.filter((f) => f.from === id);
  const inOf = (id) => seqs.filter((f) => f.to === id);
  const starts = nodes.filter((n) => START_TYPES.includes(n.type));
  const initVars = Object.entries(process.variables || {})
    .map(([k, v]) => `    vars.insert(${rStr(k)}.into(), ${rustValLiteral(v)});`)
    .join('\n');

  const arms = nodes.map((n) => {
    const out = outOf(n.id);
    const incCount = inOf(n.id).length;
    const nonDef = out.filter((f) => !f.default);
    const defFlows = out.filter((f) => f.default);
    let body = '';

    if (END_TYPES.includes(n.type)) {
      body = `        trace.push(${rStr(`End: ${n.name || n.id}`)}.into());`;
    } else if (n.type === 'exclusiveGateway') {
      const checks = nonDef.map((f, idx) =>
        `        ${idx === 0 ? 'if' : 'else if'} eval_cond(${rStr(compileConditionExpr(f))}, &vars) { queue.push_back(${rStr(f.to)}); }`);
      const fb = defFlows.length
        ? `        ${nonDef.length ? 'else' : ''} { queue.push_back(${rStr(defFlows[0].to)}); }`
        : `        ${nonDef.length ? 'else' : ''} { trace.push(${rStr(`No open branch on ${n.name || n.id}`)}.into()); }`;
      body = [...checks, fb].join('\n');
    } else if (n.type === 'parallelGateway') {
      const pushOut = out.map((f) => `        queue.push_back(${rStr(f.to)});`).join('\n');
      body = incCount > 1
        ? `        let c = join_hits.entry(${rStr(n.id)}).or_insert(0);\n        *c += 1;\n        if *c >= ${incCount} {\n            *c = 0;\n${pushOut}\n        }`
        : pushOut;
    } else if (n.type === 'inclusiveGateway') {
      const checks = nonDef.map((f) => `        if eval_cond(${rStr(compileConditionExpr(f))}, &vars) { queue.push_back(${rStr(f.to)}); took += 1; }`);
      const fb = defFlows.length ? `        if took == 0 { queue.push_back(${rStr(defFlows[0].to)}); took = 1; }` : '';
      const emitOut = [`        let mut took = 0usize;`, ...checks, fb, out.length > 1 ? `        inc_expected = took.max(1);` : ''].filter(Boolean).join('\n');
      body = incCount > 1
        ? `        let need = if inc_expected > 0 { inc_expected } else { ${incCount} };\n        let c = join_hits.entry(${rStr(n.id)}).or_insert(0);\n        *c += 1;\n        if *c >= need {\n            *c = 0;\n            inc_expected = 0;\n${emitOut}\n        }`
        : emitOut;
    } else {
      let stepCode = `        trace.push(${rStr(`Step: ${n.name || n.id} (${n.type})`)}.into());`;
      if (n.type === 'businessRuleTask') {
        stepCode = compileRules(n);
      } else if (n.type === 'scriptTask' && n.config?.language === 'expression') {
        const into = n.config?.into || 'result';
        const expr = String(n.config?.code || '0');
        stepCode = `        let v = eval_num(${rStr(expr)}, &vars);\n        vars.insert(${rStr(into)}.into(), Val::Num(v));\n        trace.push(format!("Expr ${into} = {v}"));`;
      } else if (n.type === 'scriptTask' && (n.config?.language || 'python') === 'python') {
        const code = String(n.config?.code || '');
        stepCode = `        let msg = call_python_script(${rStr(code)}, &mut vars);\n        trace.push(format!("Python ${n.name || n.id}: {msg}"));`;
      } else if (n.type === 'serviceTask' && n.config?.kind === 'engine') {
        const op = n.config?.operation || 'shot_budget';
        const payload = typeof n.config?.payload === 'string' ? n.config.payload : JSON.stringify(n.config?.payload || {});
        const into = n.config?.into || 'result';
        stepCode = `        let out = call_sqv_engine(${rStr(op)}, ${rStr(payload)});\n        vars.insert(${rStr(into)}.into(), Val::Str(out.clone()));\n        trace.push(format!("sqv-engine ${op}: {out}"));`;
      } else if (n.type === 'quantumTask' || n.type === 'ibmTask') {
        const into = n.config?.into || (n.type === 'ibmTask' ? 'hardware' : 'counts');
        const shots = Number(n.config?.shots || 1024);
        const circJson = typeof n.config?.circuit === 'object'
          ? JSON.stringify({ circuit: n.config.circuit, shots })
          : JSON.stringify({ circuit: { qubits: 2, clbits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'measure', qubits: [0], clbits: [0] }, { gate: 'measure', qubits: [1], clbits: [1] }] }, shots });
        stepCode = `        let out = call_sqv_engine("run_circuit", ${rStr(circJson)});\n        vars.insert(${rStr(`${into}_share`)}.into(), Val::Num(0.5));\n        vars.insert(${rStr(into)}.into(), Val::Str(out.clone()));\n        trace.push(format!("Quantum step ${n.name || n.id}: {out}"));`;
      }
      const next = out.map((f) => `        queue.push_back(${rStr(f.to)});`).join('\n');
      body = `${stepCode}\n${next}`;
    }
    return `      ${rStr(n.id)} => {\n${body}\n      }`;
  }).join('\n');

  const startPush = starts.map((s) => `    queue.push_back(${rStr(s.id)});`).join('\n') || '    // No start event found';
  const rust = `//! Generated by Sansqrit Visual BPMN -> Rust Flowable-style Engine
//! Build zero-crate: rustc --edition 2021 workflow.rs -o workflow
//! Optional external crates (see #/packages): tokio, serde_json, quick-xml, tracing

use std::collections::{HashMap, VecDeque};
use std::process::Command;

#[derive(Clone, Debug)]
enum Val {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
}

impl Val {
    fn as_f64(&self) -> f64 {
        match self { Val::Num(x) => *x, Val::Bool(b) => if *b { 1.0 } else { 0.0 }, Val::Str(s) => s.parse().unwrap_or(0.0), Val::Null => 0.0 }
    }
    fn as_bool(&self) -> bool {
        match self { Val::Bool(b) => *b, Val::Num(x) => *x != 0.0, Val::Str(s) => !s.is_empty() && s != "false", Val::Null => false }
    }
}

fn resolve_val(tok: &str, vars: &HashMap<String, Val>) -> Val {
    let t = tok.trim();
    if t == "true" { return Val::Bool(true); }
    if t == "false" { return Val::Bool(false); }
    if (t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\\'') && t.ends_with('\\'')) {
        return Val::Str(t[1..t.len().saturating_sub(1)].to_string());
    }
    if let Ok(n) = t.parse::<f64>() { return Val::Num(n); }
    vars.get(t).cloned().unwrap_or(Val::Null)
}

fn eval_cond(expr: &str, vars: &HashMap<String, Val>) -> bool {
    let e = expr.trim();
    if e.is_empty() || e == "true" { return true; }
    if e == "false" { return false; }
    if e.contains("&&") || e.contains(" and ") {
        let sep = if e.contains("&&") { "&&" } else { " and " };
        return e.split(sep).all(|p| eval_cond(p, vars));
    }
    if e.contains("||") || e.contains(" or ") {
        let sep = if e.contains("||") { "||" } else { " or " };
        return e.split(sep).any(|p| eval_cond(p, vars));
    }
    for op in [">=", "<=", "!=", "==", ">", "<"] {
        if let Some((l, r)) = e.split_once(op) {
            let (lv, rv) = (resolve_val(l, vars), resolve_val(r, vars));
            return match op {
                ">=" => lv.as_f64() >= rv.as_f64(),
                "<=" => lv.as_f64() <= rv.as_f64(),
                ">" => lv.as_f64() > rv.as_f64(),
                "<" => lv.as_f64() < rv.as_f64(),
                "==" => match (&lv, &rv) {
                    (Val::Bool(a), Val::Bool(b)) => a == b,
                    (Val::Str(a), Val::Str(b)) => a == b,
                    _ => (lv.as_f64() - rv.as_f64()).abs() < 1e-12,
                },
                "!=" => !eval_cond(&format!("{l} == {r}"), vars),
                _ => false,
            };
        }
    }
    resolve_val(e, vars).as_bool()
}

fn strip_outer_parens(s: &str) -> &str {
    let mut cur = s.trim();
    loop {
        if !(cur.starts_with('(') && cur.ends_with(')')) { break; }
        let mut depth = 0i32;
        let mut wraps = true;
        for (idx, ch) in cur.char_indices() {
            if ch == '(' { depth += 1; }
            else if ch == ')' {
                depth -= 1;
                if depth == 0 && idx < cur.len() - 1 { wraps = false; break; }
            }
        }
        if wraps && depth == 0 { cur = cur[1..cur.len() - 1].trim(); } else { break; }
    }
    cur
}

fn find_top_op(s: &str, targets: &[char]) -> Option<(usize, char)> {
    let mut depth = 0i32;
    let bytes = s.as_bytes();
    let mut found = None;
    for (idx, ch) in s.char_indices() {
        if ch == '(' { depth += 1; }
        else if ch == ')' { depth -= 1; }
        else if depth == 0 && targets.contains(&ch) {
            if (ch == '+' || ch == '-') && idx > 0 {
                let prev = bytes[..idx].iter().rev().copied().find(|b| !b.is_ascii_whitespace());
                if matches!(prev, None | Some(b'+' | b'-' | b'*' | b'/' | b'(')) { continue; }
            }
            if idx == 0 && (ch == '+' || ch == '-') { continue; }
            found = Some((idx, ch));
        }
    }
    found
}

fn eval_num(expr: &str, vars: &HashMap<String, Val>) -> f64 {
    let s = strip_outer_parens(expr);
    if s.is_empty() { return 0.0; }
    if let Some((idx, op)) = find_top_op(s, &['+', '-']) {
        let l = eval_num(&s[..idx], vars);
        let r = eval_num(&s[idx + 1..], vars);
        return if op == '+' { l + r } else { l - r };
    }
    if let Some((idx, op)) = find_top_op(s, &['*', '/']) {
        let l = eval_num(&s[..idx], vars);
        let r = eval_num(&s[idx + 1..], vars);
        return if op == '*' { l * r } else if r == 0.0 { 0.0 } else { l / r };
    }
    if let Some(rest) = s.strip_prefix('-') { return -eval_num(rest, vars); }
    resolve_val(s, vars).as_f64()
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\\\\""),
            '\\\\' => out.push_str("\\\\\\\\"),
            '\\n' => out.push_str("\\\\n"),
            '\\r' => out.push_str("\\\\r"),
            '\\t' => out.push_str("\\\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn vars_to_json(vars: &HashMap<String, Val>) -> String {
    let mut parts: Vec<String> = Vec::new();
    for (k, v) in vars {
        let val_json = match v {
            Val::Null => "null".into(),
            Val::Bool(b) => if *b { "true".into() } else { "false".into() },
            Val::Num(n) => format!("{n}"),
            Val::Str(s) => {
                let t = s.trim();
                if (t.starts_with('{') && t.ends_with('}')) || (t.starts_with('[') && t.ends_with(']')) {
                    t.to_string()
                } else {
                    json_escape(s)
                }
            }
        };
        parts.push(format!("{}:{}", json_escape(k), val_json));
    }
    format!("{{{}}}", parts.join(","))
}

fn call_python_script(code: &str, vars: &mut HashMap<String, Val>) -> String {
    let py = std::env::var("SQV_PYTHON").or_else(|_| std::env::var("SANSQRIT_PYTHON")).unwrap_or_else(|_| if cfg!(windows) { "python" } else { "python3" }.into());
    let runner = "import json, os; ns = {'vars': json.loads(os.environ.get('SQV_VARS_JSON', '{}')), 'result': {}}; exec(os.environ['SQV_PY_CODE'], ns); result = ns.get('result')\nfor k, v in (result.items() if isinstance(result, dict) else []):\n    if isinstance(v, bool): print(f'SQV_KV:{k}=B:{str(v).lower()}')\n    elif isinstance(v, (int, float)): print(f'SQV_KV:{k}=N:{v}')\n    elif v is None: print(f'SQV_KV:{k}=Z:')\n    else: print(f'SQV_KV:{k}=S:{json.dumps(v) if isinstance(v, (dict, list)) else v}')";
    match Command::new(&py).args(["-c", runner]).env("SQV_VARS_JSON", vars_to_json(vars)).env("SQV_PY_CODE", code).output() {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            let mut set_keys: Vec<String> = Vec::new();
            for line in stdout.lines() {
                if let Some(rest) = line.strip_prefix("SQV_KV:") {
                    if let Some((k, typed)) = rest.split_once('=') {
                        let val = if let Some(b) = typed.strip_prefix("B:") { Val::Bool(b == "true") }
                            else if let Some(n) = typed.strip_prefix("N:") { Val::Num(n.parse().unwrap_or(0.0)) }
                            else if typed.starts_with("Z:") { Val::Null }
                            else if let Some(s) = typed.strip_prefix("S:") { Val::Str(s.to_string()) }
                            else { Val::Str(typed.to_string()) };
                        vars.insert(k.to_string(), val);
                        set_keys.push(k.to_string());
                    }
                }
            }
            if set_keys.is_empty() { "ok".into() } else { format!("set {}", set_keys.join(", ")) }
        }
        Ok(o) => format!("python error: {}", String::from_utf8_lossy(&o.stderr).trim()),
        Err(e) => format!("python not on PATH ({e})"),
    }
}

/// Stitch BPMN service/quantum steps directly into the native Rust sqv-engine binary.
fn call_sqv_engine(op: &str, args_json: &str) -> String {
    let bin = std::env::var("SQV_ENGINE").unwrap_or_else(|_| if cfg!(windows) { "rust/bin/sqv-engine.exe" } else { "rust/bin/sqv-engine" }.into());
    match Command::new(&bin).args(["run", op, args_json]).output() {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        Ok(o) => format!("{{\\"error\\": {:?}}}", String::from_utf8_lossy(&o.stderr).trim()),
        Err(e) => format!("{{\\"note\\": \\"sqv-engine not on PATH ({e})\\"}}"),
    }
}

fn main() {
    let mut vars: HashMap<String, Val> = HashMap::new();
${initVars}
    let mut queue: VecDeque<&str> = VecDeque::new();
    let mut join_hits: HashMap<&str, usize> = HashMap::new();
    let mut inc_expected: usize = 0;
    let mut trace: Vec<String> = Vec::new();
${startPush}
    let mut steps = 0usize;
    while let Some(node_id) = queue.pop_front() {
        steps += 1;
        if steps > 1000 { trace.push("Stopped: step limit exceeded".into()); break; }
        match node_id {
${arms}
            other => trace.push(format!("Unknown node: {other}")),
        }
    }
    let _ = (&join_hits, inc_expected);
    println!("{{\\"process\\": {:?}, \\"steps\\": {}, \\"trace_len\\": {}}}", ${rStr(process.name || 'workflow')}, steps, trace.len());
    for line in &trace { println!("  - {line}"); }
}
`;

  const cargoToml = `[package]
name = "${String(process.id || 'bpmn_workflow').toLowerCase().replace(/[^a-z0-9_]/g, '_')}"
version = "0.1.0"
edition = "2021"

# Zero-crate by default (matches sqv-engine). Uncomment external crates as needed (see #/packages):
[dependencies]
# tokio = { version = "1", features = ["full"] }
# serde = { version = "1", features = ["derive"] }
# serde_json = "1"
# quick-xml = "0.37"
# tracing = "0.1"
`;
  return { rust, cargoToml };
}
