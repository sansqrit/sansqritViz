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
  const starts = nodes.filter((n) => START_TYPES.includes(n.type));
  const initVars = Object.entries(process.variables || {})
    .map(([k, v]) => `    vars.insert(${rStr(k)}.into(), ${rustValLiteral(v)});`)
    .join('\n');

  const arms = nodes.map((n) => {
    const out = outOf(n.id);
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
      body = out.map((f) => `        queue.push_back(${rStr(f.to)});`).join('\n');
    } else if (n.type === 'inclusiveGateway') {
      const checks = nonDef.map((f) => `        if eval_cond(${rStr(compileConditionExpr(f))}, &vars) { queue.push_back(${rStr(f.to)}); took += 1; }`);
      const fb = defFlows.length ? `        if took == 0 { queue.push_back(${rStr(defFlows[0].to)}); }` : '';
      body = [`        let mut took = 0usize;`, ...checks, fb].filter(Boolean).join('\n');
    } else {
      let stepCode = `        trace.push(${rStr(`Step: ${n.name || n.id} (${n.type})`)}.into());`;
      if (n.type === 'businessRuleTask') {
        stepCode = compileRules(n);
      } else if (n.type === 'scriptTask' && n.config?.language === 'expression') {
        const into = n.config?.into || 'result';
        const expr = String(n.config?.code || '0');
        stepCode = `        let v = eval_num(${rStr(expr)}, &vars);\n        vars.insert(${rStr(into)}.into(), Val::Num(v));\n        trace.push(format!("Expr ${into} = {v}"));`;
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

fn eval_num(expr: &str, vars: &HashMap<String, Val>) -> f64 {
    let ops: [(&str, fn(f64, f64) -> f64); 4] = [
        ("+", |a, b| a + b),
        ("-", |a, b| a - b),
        ("*", |a, b| a * b),
        ("/", |a, b| if b == 0.0 { 0.0 } else { a / b }),
    ];
    for (op, f) in ops {
        if let Some((l, r)) = expr.split_once(op) {
            return f(resolve_val(l, vars).as_f64(), resolve_val(r, vars).as_f64());
        }
    }
    resolve_val(expr, vars).as_f64()
}

/// Stitch BPMN service/quantum steps directly into the native Rust sqv-engine binary.
fn call_sqv_engine(op: &str, args_json: &str) -> String {
    let bin = std::env::var("SQV_ENGINE").unwrap_or_else(|_| "rust/bin/sqv-engine.exe".into());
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
