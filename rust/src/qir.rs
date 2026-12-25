//! QIR: write a circuit as base-profile QIR, read it back, check it against the profile, and run it.
//!
//! What is written here is LLVM IR text in the QIR base profile: an entry-point `main` that calls
//! `__quantum__qis__*__body` for the gates, `__quantum__qis__mz__body` for the measurements and
//! `__quantum__rt__result_record_output` for the results it hands back. The reader takes that text
//! and gives a circuit again, so the round trip can be checked here rather than asserted.
//!
//! This project does not produce LLVM bitcode and does not link an LLVM toolchain; the text form is
//! what travels. "Runs" below means this engine's own simulator executes the parsed circuit.
use crate::circuit::{alias, Circuit, Gate};
use crate::json::{J, R};
use crate::sim::{sample, Noise};
use crate::{obj, Op};

/// The QIS calls this project writes and reads, with the gate each one means.
const QIS: &[(&str, &str, usize, usize)] = &[
    // (QIR name, our gate, qubits, angles)
    ("h", "h", 1, 0), ("x", "x", 1, 0), ("y", "y", 1, 0), ("z", "z", 1, 0),
    ("s", "s", 1, 0), ("s__adj", "sdg", 1, 0), ("t", "t", 1, 0), ("t__adj", "tdg", 1, 0),
    ("sx", "sx", 1, 0), ("reset", "reset", 1, 0),
    ("rx", "rx", 1, 1), ("ry", "ry", 1, 1), ("rz", "rz", 1, 1),
    ("cnot", "cx", 2, 0), ("cx", "cx", 2, 0), ("cz", "cz", 2, 0), ("swap", "swap", 2, 0),
    ("ccx", "ccx", 3, 0),
];

fn qis_for(gate: &str) -> Option<&'static (&'static str, &'static str, usize, usize)> {
    QIS.iter().find(|(_, ours, _, _)| *ours == gate)
}

fn qubit(i: usize) -> String { format!("%Qubit* inttoptr (i64 {i} to %Qubit*)") }

/// Write the circuit as base-profile QIR text.
pub fn to_qir(circ: &Circuit, module: &str) -> R<String> {
    let mut body = String::new();
    let mut results = 0usize;
    let mut measured: Vec<(usize, usize)> = vec![];
    let mut seen_measure = false;
    for g in circ.ops.iter() {
        let name = alias(&g.name);
        if name == "barrier" || name == "delay" { continue; }
        if name == "measure" {
            seen_measure = true;
            let r = g.clbits.first().copied().unwrap_or(results);
            results = results.max(r + 1);
            measured.push((g.qubits[0], r));
            body.push_str(&format!("  call void @__quantum__qis__mz__body({}, %Result* inttoptr (i64 {} to %Result*))\n", qubit(g.qubits[0]), r));
            continue;
        }
        if seen_measure { return Err("the base profile puts every measurement at the end; this circuit has a gate after one".into()); }
        let found = qis_for(name).ok_or_else(|| format!("'{name}' has no base-profile QIS call; compile it to h, x, y, z, s, t, sx, rx, ry, rz, cx, cz, swap or ccx first"))?;
        if g.params.len() != found.3 { return Err(format!("'{name}' takes {} angle(s)", found.3)); }
        let mut args: Vec<String> = g.params.iter().map(|p| format!("double {p:.17e}")).collect();
        args.extend(g.qubits.iter().map(|q| qubit(*q)));
        body.push_str(&format!("  call void @__quantum__qis__{}__body({})\n", found.0, args.join(", ")));
    }
    for (_, r) in measured.iter() {
        body.push_str(&format!("  call void @__quantum__rt__result_record_output(%Result* inttoptr (i64 {r} to %Result*), i8* null)\n"));
    }
    let mut declarations: Vec<String> = vec![];
    for (qir_name, ours, qubits, angles) in QIS.iter() {
        if circ.ops.iter().any(|g| alias(&g.name) == *ours) {
            let mut types: Vec<String> = (0..*angles).map(|_| "double".to_string()).collect();
            types.extend((0..*qubits).map(|_| "%Qubit*".to_string()));
            declarations.push(format!("declare void @__quantum__qis__{qir_name}__body({})", types.join(", ")));
        }
    }
    if !measured.is_empty() {
        declarations.push("declare void @__quantum__qis__mz__body(%Qubit*, %Result*)".into());
        declarations.push("declare void @__quantum__rt__result_record_output(%Result*, i8*)".into());
    }
    declarations.sort();
    declarations.dedup();
    Ok(format!(
"; ModuleID = '{module}'
source_filename = \"{module}\"
; written by the Sansqrit engine as QIR base profile, text form

%Qubit = type opaque
%Result = type opaque

define void @main() #0 {{
entry:
{body}  ret void
}}

{}
attributes #0 = {{ \"entry_point\" \"output_labeling_schema\" \"qir_profiles\"=\"base_profile\" \"required_num_qubits\"=\"{}\" \"required_num_results\"=\"{}\" }}
", declarations.join("\n"), circ.n, results.max(circ.ncl)))
}

fn between<'a>(text: &'a str, open: &str, close: &str) -> Option<&'a str> {
    let a = text.find(open)? + open.len();
    let rest = &text[a..];
    let b = rest.find(close)?;
    Some(&rest[..b])
}

/// Read base-profile QIR text back into a circuit.
pub fn from_qir(text: &str) -> R<(Circuit, Vec<String>)> {
    let mut notes = vec![];
    let qubits: usize = between(text, "\"required_num_qubits\"=\"", "\"")
        .ok_or("this file does not say how many qubits it needs (required_num_qubits)")?
        .parse().map_err(|_| "required_num_qubits is not a number".to_string())?;
    if !text.contains("\"entry_point\"") { notes.push("no entry_point attribute: this is not an entry module".to_string()); }
    let results: usize = between(text, "\"required_num_results\"=\"", "\"").and_then(|s| s.parse().ok()).unwrap_or(0);
    let mut circ = Circuit::new(qubits);
    circ.ncl = results.max(qubits);
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with("call void @__quantum__") { continue; }
        let name = between(line, "@__quantum__", "(").ok_or("a call with no name")?;
        let open = line.find('(').map(|i| i + 1).unwrap_or(0);
        let close = line.rfind(')').unwrap_or(line.len());
        let args = if close > open { &line[open..close] } else { "" };
        let ids: Vec<usize> = args.split("inttoptr (i64 ").skip(1).filter_map(|p| p.split_whitespace().next()).filter_map(|p| p.parse().ok()).collect();
        let angles: Vec<f64> = args.split(',').filter_map(|p| p.trim().strip_prefix("double ")).filter_map(|p| p.trim().parse().ok()).collect();
        if name.starts_with("rt__result_record_output") { continue; }
        if name.starts_with("rt__") { continue; }
        let call = name.strip_prefix("qis__").ok_or_else(|| format!("'{name}' is not a QIS call"))?;
        let short = call.strip_suffix("__body").unwrap_or(call);
        if short == "mz" {
            let q = *ids.first().ok_or("mz with no qubit")?;
            let r = ids.get(1).copied().unwrap_or(0);
            circ.measure(q, r);
            continue;
        }
        let found = QIS.iter().find(|(qir, _, _, _)| *qir == short).ok_or_else(|| format!("'{short}' is not a QIS call this project reads"))?;
        if ids.len() != found.2 { return Err(format!("{short} takes {} qubit(s), the file gives {}", found.2, ids.len())); }
        if angles.len() != found.3 { return Err(format!("{short} takes {} angle(s), the file gives {}", found.3, angles.len())); }
        if ids.iter().any(|q| *q >= qubits) { return Err(format!("{short} names a qubit beyond the {qubits} this module declares")); }
        circ.ops.push(Gate::p(found.1, &ids, &angles));
    }
    Ok((circ, notes))
}

/// What the base profile asks of a module, checked one point at a time.
fn conformance(text: &str, circ: &Circuit) -> Vec<(String, bool, String)> {
    let mut out = vec![];
    let mut say = |name: &str, ok: bool, detail: String| out.push((name.to_string(), ok, detail));
    say("entry point is marked", text.contains("\"entry_point\""), "the base profile needs one entry function".into());
    say("profile is named", text.contains("base_profile"), "qir_profiles=\"base_profile\"".into());
    say("qubit count is declared", text.contains("required_num_qubits"), format!("{} qubits", circ.n));
    say("no branching", !text.lines().any(|l| l.trim_start().starts_with("br ") || l.contains(" phi ")), "the base profile forbids control flow inside the entry point".into());
    let first_measure = circ.ops.iter().position(|g| alias(&g.name) == "measure");
    let gate_after = first_measure.map(|i| circ.ops[i..].iter().any(|g| g.is_unitary())).unwrap_or(false);
    say("measurements are last", !gate_after, "no gate may follow a measurement".into());
    let measured = circ.ops.iter().filter(|g| alias(&g.name) == "measure").count();
    let recorded = text.lines().filter(|l| l.trim_start().starts_with("call void @__quantum__rt__result_record_output")).count();
    say("every result is recorded", measured == 0 || measured == recorded, format!("{measured} measured, {recorded} recorded"));
    say("only known QIS calls", !text.lines().any(|l| l.trim().starts_with("call void @__quantum__qis__") &&
        !QIS.iter().any(|(q, _, _, _)| l.contains(&format!("qis__{q}__body"))) && !l.contains("qis__mz__body")), "every call maps to a gate".into());
    out
}

fn qir(a: &J) -> R {
    match a.s_or("action", "round_trip") {
        "write" | "round_trip" | "run" => {
            let circ = Circuit::from_json(a.get("circuit").ok_or("give a circuit")?, a.get("bind"))?;
            let text = to_qir(&circ, a.s_or("module", "sansqrit"))?;
            let (back, notes) = from_qir(&text)?;
            let checks = conformance(&text, &back);
            let same_shape = back.n == circ.n && back.ops.len() == circ.ops.iter().filter(|g| !matches!(alias(&g.name), "barrier" | "delay")).count();
            let mut out = vec![
                ("qir".to_string(), J::from(text.clone())),
                ("bytes".to_string(), J::from(text.len() as f64)),
                ("read_back".to_string(), back.to_json()),
                ("round_trip".to_string(), obj! {
                    "same_qubits_and_gates" => same_shape,
                    "gates" => back.ops.len() as f64,
                    "notes" => J::Arr(notes.iter().map(|n| J::from(n.clone())).collect()),
                }),
                ("conformance".to_string(), J::Arr(checks.iter().map(|(n, ok, d)| obj! { "check" => n.clone(), "passes" => *ok, "about" => d.clone() }).collect())),
                ("form".to_string(), J::from("LLVM IR text, QIR base profile; this project writes no bitcode and links no LLVM")),
            ];
            if a.s_or("action", "round_trip") == "run" || a.b_or("run", false) {
                let shots = a.u_max("shots", 1024, 1 << 20)?;
                let seed = a.f_or("seed", 1.0)? as u64;
                let mut measured = back.clone();
                if !measured.ops.iter().any(|g| alias(&g.name) == "measure") { for q in 0..measured.n { measured.measure(q, q); } }
                let from_qir_counts = sample(&measured, shots, seed, &Noise::default())?;
                let mut native = circ.clone();
                if !native.ops.iter().any(|g| alias(&g.name) == "measure") { for q in 0..native.n { native.measure(q, q); } }
                let native_counts = sample(&native, shots, seed, &Noise::default())?;
                let identical = from_qir_counts == native_counts;
                out.push(("run".to_string(), obj! {
                    "shots" => shots as f64,
                    "counts" => J::Obj(from_qir_counts.iter().map(|(k, v)| (k.clone(), J::from(*v as f64))).collect()),
                    "same_as_running_the_circuit_directly" => identical,
                    "where" => "this engine's own simulator, on this computer",
                }));
            }
            Ok(J::Obj(out))
        }
        "read" => {
            let text = a.s("qir")?;
            let (circ, notes) = from_qir(text)?;
            let checks = conformance(text, &circ);
            Ok(obj! {
                "circuit" => circ.to_json(), "qubits" => circ.n as f64, "gates" => circ.ops.len() as f64,
                "notes" => J::Arr(notes.iter().map(|n| J::from(n.clone())).collect()),
                "conformance" => J::Arr(checks.iter().map(|(n, ok, d)| obj! { "check" => n.clone(), "passes" => *ok, "about" => d.clone() }).collect()),
            })
        }
        other => Err(format!("action is write, read, round_trip or run, not '{other}'")),
    }
}

pub const OPS: &[Op] = &[
    Op { name: "qir", group: "Interop",
        summary: "Write and read QIR base-profile text, check it against the profile, and run what was read",
        run: qir,
        ids: "CG-011 GL-108",
        partial: "CMP-121 CMP-124",
        example: r#"{"action":"run","circuit":{"qubits":2,"clbits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.5]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"measure","qubits":[1],"clbits":[1]}]},"shots":512,"seed":7}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { call("qir", &J::parse(args).unwrap()).unwrap() }

    /// rows: CG-011 GL-108
    #[test]
    fn qir__round_trips_and_runs_the_same() {
        let r = crate::run_example("qir");
        let text = r.s("qir").unwrap();
        assert!(text.contains("__quantum__qis__h__body"));
        assert!(text.contains("__quantum__qis__cnot__body") || text.contains("__quantum__qis__cx__body"));
        assert!(text.contains("result_record_output"));
        assert!(text.contains("\"required_num_qubits\"=\"2\""));
        assert!(r.get("round_trip").unwrap().b_or("same_qubits_and_gates", false), "{r}");
        for c in r.arr("conformance").unwrap() { assert!(c.b_or("passes", false), "{c}"); }
        assert!(r.get("run").unwrap().b_or("same_as_running_the_circuit_directly", false), "{r}");
    }

    /// rows: GL-108
    #[test]
    fn qir__reads_a_module_and_refuses_a_broken_one() {
        let written = run(r#"{"action":"write","circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cz","qubits":[0,1]}]}}"#);
        let text = written.s("qir").unwrap().to_string();
        let read = call("qir", &J::Obj(vec![("action".into(), J::from("read")), ("qir".into(), J::from(text.clone()))])).unwrap();
        assert_eq!(read.f("qubits").unwrap(), 2.0);
        assert_eq!(read.f("gates").unwrap(), 2.0);
        // a call this project does not know is named, not guessed at
        let broken = text.replace("qis__cz__body", "qis__wobble__body");
        let e = call("qir", &J::Obj(vec![("action".into(), J::from("read")), ("qir".into(), J::from(broken))]));
        assert!(e.is_err() && format!("{e:?}").contains("wobble"), "{e:?}");
        // and a module with no qubit count is refused rather than assumed
        let headless = text.replace("required_num_qubits", "something_else");
        assert!(call("qir", &J::Obj(vec![("action".into(), J::from("read")), ("qir".into(), J::from(headless))])).is_err());
    }

    /// rows: CG-011
    #[test]
    fn qir__base_profile_rules_are_enforced() {
        // a gate after a measurement is not base profile, and the writer says so
        let e = call("qir", &J::parse(r#"{"circuit":{"qubits":1,"clbits":1,"ops":[{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"h","qubits":[0]}]}}"#).unwrap());
        assert!(e.is_err(), "{e:?}");
        // a gate with no QIS call is named rather than dropped
        let e2 = call("qir", &J::parse(r#"{"circuit":{"qubits":2,"ops":[{"gate":"iswap","qubits":[0,1]}]}}"#).unwrap());
        assert!(format!("{e2:?}").contains("iswap"), "{e2:?}");
    }
}
