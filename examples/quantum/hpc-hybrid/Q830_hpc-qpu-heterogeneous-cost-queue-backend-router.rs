//! Q830 — HPC-QPU Heterogeneous Cost & Queue Backend Router
//! Group: 2026 Frontier: Hybrid QPU + HPC Quantum-Centric Supercomputing
//! Blocks: 23 | Target: line-5-directed | Noise: trapped-ion-like | SDK Export: pennylane
//! Build zero-crate: rustc --edition 2021 Q830.rs -o Q830
//! Run: SQV_ENGINE=rust/bin/sqv-engine.exe ./Q830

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
    println!("Running quantum pipeline {} ({} blocks, {} native engine stages)", "Q830", 23, total);
    let (s0, r0) = run_sqv("backend_choice", "{\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]},\"shots\":2000,\"prefer\":\"cheapest\",\"today\":\"2026-01-20\",\"devices\":[{\"name\":\"sim-A\",\"qubits\":5,\"basis\":[\"rz\",\"sx\",\"cx\"],\"calibrated_at\":1799990000}],\"tariffs\":[{\"provider\":\"example\",\"device\":\"sim-A\",\"per_shot\":0.001,\"per_task\":0.2,\"read\":\"2026-01-02\",\"source\":\"contract\",\"queue_minutes\":4}],\"budget\":{\"max_spend\":10}}");
    println!("  [step 1] backend_choice (ok={s0}) => {} bytes", r0.len());
    if s0 { ok += 1; } else { eprintln!("    err: {}", r0); }
    let (s1, r1) = run_sqv("sample", "{\"shots\":512,\"seed\":3,\"circuit\":{\"qubits\":2,\"clbits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]},{\"gate\":\"measure\",\"qubits\":[0],\"clbits\":[0]},{\"gate\":\"measure\",\"qubits\":[1],\"clbits\":[1]}]}}");
    println!("  [step 2] sample (ok={s1}) => {} bytes", r1.len());
    if s1 { ok += 1; } else { eprintln!("    err: {}", r1); }
    let (s2, r2) = run_sqv("expectation", "{\"observable\":[[\"ZZ\",1]],\"circuit\":{\"qubits\":2,\"ops\":[{\"gate\":\"h\",\"qubits\":[0]},{\"gate\":\"cx\",\"qubits\":[0,1]}]}}");
    println!("  [step 3] expectation (ok={s2}) => {} bytes", r2.len());
    if s2 { ok += 1; } else { eprintln!("    err: {}", r2); }
    println!("{{\"id\": {:?}, \"blocks\": 23, \"stages_ok\": {}, \"stages_total\": {}}}", "Q830", ok, total);
}
