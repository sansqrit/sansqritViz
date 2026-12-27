//! Q821 — Logical-Level Post-Selection Yield vs Fidelity Trade-Off
//! Group: 2026 Frontier: Below-Threshold QEC & Logical Qubit Fleets
//! Blocks: 22 | Target: line-5-directed | Noise: superconducting-like | SDK Export: qasm3
//! Build zero-crate: rustc --edition 2021 Q821.rs -o Q821
//! Run: SQV_ENGINE=rust/bin/sqv-engine.exe ./Q821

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
    let total = 3usize;
    println!("Running quantum pipeline {} ({} blocks, {} native engine stages)", "Q821", 22, total);
    let (s0, r0) = run_sqv("qec_code", "{\"code\":\"surface\",\"distance\":3}");
    println!("  [step 1] qec_code (ok={s0}) => {} bytes", r0.len());
    if s0 { ok += 1; } else { eprintln!("    err: {}", r0); }
    let (s1, r1) = run_sqv("resource_estimate", "{\"logical_qubits\":100,\"t_count\":1000000,\"physical_error\":0.001}");
    println!("  [step 2] resource_estimate (ok={s1}) => {} bytes", r1.len());
    if s1 { ok += 1; } else { eprintln!("    err: {}", r1); }
    let (s2, r2) = run_sqv("readout_mitigation", "{\"p01\":0.02,\"p10\":0.05,\"counts\":{\"10\":30,\"11\":450,\"00\":480,\"01\":40}}");
    println!("  [step 3] readout_mitigation (ok={s2}) => {} bytes", r2.len());
    if s2 { ok += 1; } else { eprintln!("    err: {}", r2); }
    println!("{{\"id\": {:?}, \"blocks\": 22, \"stages_ok\": {}, \"stages_total\": {}}}", "Q821", ok, total);
}
