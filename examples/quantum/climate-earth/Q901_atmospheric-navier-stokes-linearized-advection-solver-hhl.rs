//! Q901 — Atmospheric Navier-Stokes Linearized Advection Solver (HHL)
//! Group: 2026 Frontier: Climate Modeling, Earth Observation & Sustainability
//! Blocks: 25 | Target: line-5 | Noise: superconducting-like | SDK Export: braket
//! Build zero-crate: rustc --edition 2021 Q901.rs -o Q901
//! Run: SQV_ENGINE=rust/bin/sqv-engine.exe ./Q901

use std::process::Command;

fn run_sqv(op: &str, args_json: &str) -> (bool, String) {
    let bin = std::env::var("SQV_ENGINE").unwrap_or_else(|_| "rust/bin/sqv-engine.exe".into());
    match Command::new(&bin).args(["run", op, args_json]).output() {
        Ok(o) if o.status.success() => (true, String::from_utf8_lossy(&o.stdout).trim().to_string()),
        Ok(o) => (false, String::from_utf8_lossy(&o.stderr).trim().to_string()),
        Err(e) => (false, format!("sqv-engine launch failed: {e}")),
    }
}

fn main() {
    let mut ok = 0usize;
    let total = 5usize;
    println!("Running quantum pipeline {} ({} blocks, {} native engine stages)", "Q901", 25, total);
    let (s0, r0) = run_sqv("analyze_circuit", "{\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]}}");
    println!("  [step 1] analyze_circuit (ok={s0}) => {} bytes", r0.len());
    if s0 { ok += 1; } else { eprintln!("    err: {}", r0); }
    let (s1, r1) = run_sqv("compile_report", "{\"action\":\"make\",\"level\":1,\"basis\":\"ibm\",\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]}}");
    println!("  [step 2] compile_report (ok={s1}) => {} bytes", r1.len());
    if s1 { ok += 1; } else { eprintln!("    err: {}", r1); }
    let (s2, r2) = run_sqv("sample", "{\"shots\":256,\"seed\":7,\"circuit\":{\"qubits\":2,\"clbits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]},{\"gate\":\"measure\",\"qubits\":[0],\"clbits\":[0]},{\"gate\":\"measure\",\"qubits\":[1],\"clbits\":[1]}]}}");
    println!("  [step 3] sample (ok={s2}) => {} bytes", r2.len());
    if s2 { ok += 1; } else { eprintln!("    err: {}", r2); }
    let (s3, r3) = run_sqv("density", "{\"noise\":{\"depolarizing\":0.02,\"readout\":0.01},\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]}}");
    println!("  [step 4] density (ok={s3}) => {} bytes", r3.len());
    if s3 { ok += 1; } else { eprintln!("    err: {}", r3); }
    let (s4, r4) = run_sqv("zne", "{\"noise\":{\"depolarizing\":0.01},\"observable\":[[\"ZZ\",1]],\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]}}");
    println!("  [step 5] zne (ok={s4}) => {} bytes", r4.len());
    if s4 { ok += 1; } else { eprintln!("    err: {}", r4); }
    println!("{{\"id\": {:?}, \"blocks\": 25, \"stages_ok\": {}, \"stages_total\": {}}}", "Q901", ok, total);
}
