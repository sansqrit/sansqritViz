//! Q938 — SWIFT & CBDC Cross-Border Interbank PQC Migration Risk
//! Group: 2026 Frontier: Post-Quantum Cryptography & Zero-Trust Defense
//! Blocks: 23 | Target: ring-12 | Noise: trapped-ion-like | SDK Export: qasm2
//! Build zero-crate: rustc --edition 2021 Q938.rs -o Q938
//! Run: SQV_ENGINE=rust/bin/sqv-engine.exe ./Q938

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
    println!("Running quantum pipeline {} ({} blocks, {} native engine stages)", "Q938", 23, total);
    let (s0, r0) = run_sqv("risk_benchmark", "{\"use_case\":\"derivative_pricing\",\"instances\":4,\"depth\":4}");
    println!("  [step 1] risk_benchmark (ok={s0}) => {} bytes", r0.len());
    if s0 { ok += 1; } else { eprintln!("    err: {}", r0); }
    let (s1, r1) = run_sqv("sample", "{\"shots\":512,\"seed\":3,\"circuit\":{\"qubits\":2,\"clbits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]},{\"gate\":\"measure\",\"qubits\":[0],\"clbits\":[0]},{\"gate\":\"measure\",\"qubits\":[1],\"clbits\":[1]}]}}");
    println!("  [step 2] sample (ok={s1}) => {} bytes", r1.len());
    if s1 { ok += 1; } else { eprintln!("    err: {}", r1); }
    let (s2, r2) = run_sqv("expectation", "{\"observable\":[[\"ZZ\",1]],\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]}}");
    println!("  [step 3] expectation (ok={s2}) => {} bytes", r2.len());
    if s2 { ok += 1; } else { eprintln!("    err: {}", r2); }
    println!("{{\"id\": {:?}, \"blocks\": 23, \"stages_ok\": {}, \"stages_total\": {}}}", "Q938", ok, total);
}
