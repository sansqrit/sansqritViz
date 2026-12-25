//! A compilation report you can hand to someone else and they can check.
//!
//! Compiling a circuit changes it. A report says what changed, what the compiler claims about the
//! change, and gives enough for a reader to test the claim themselves rather than take it on trust:
//! the circuit as it went in, the circuit as it came out, the passes that ran, and a hash over both.
//!
//! `make` produces the report. `verify` takes one back and re-checks it: the hash, and the claim
//! that the two circuits do the same thing. If either circuit in the report has been edited since,
//! the hash no longer matches and `verify` says so, which is the point of having it.
//!
//! The equivalence claim is exact where the circuit is small enough to build both unitaries
//! (7 qubits or fewer). Above that the check is a sample of random states, and the report says
//! "sampled", never "proved" — a sample that agrees is evidence, not a proof.
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::{sha256, C};
use crate::num::Rng;
use crate::{obj, Op};

const EXACT_UP_TO: usize = 7;

/// The unitary, column by column: apply the circuit to each basis state.
fn columns(circ: &Circuit) -> R<Vec<Vec<C>>> {
    let dim = 1usize << circ.n;
    let mut cols = Vec::with_capacity(dim);
    for j in 0..dim {
        let mut state = vec![C { re: 0.0, im: 0.0 }; dim];
        state[j] = C { re: 1.0, im: 0.0 };
        for g in &circ.ops {
            if g.name == "measure" || g.name == "reset" || g.name == "barrier" { continue; }
            crate::sim::apply_gate(&mut state, g)?;
        }
        cols.push(state);
    }
    Ok(cols)
}

/// Largest difference between two circuits' action, after taking out one global phase.
fn difference(a: &Circuit, b: &Circuit, sampled: usize) -> R<(f64, bool, usize)> {
    if a.n != b.n { return Err(format!("the two circuits use {} and {} qubits, so they cannot be compared", a.n, b.n)); }
    let dim = 1usize << a.n;
    if a.n <= EXACT_UP_TO {
        let (ca, cb) = (columns(a)?, columns(b)?);
        // one global phase, taken from the largest entry of the first column that has one
        let mut phase = C { re: 1.0, im: 0.0 };
        'outer: for j in 0..dim {
            for i in 0..dim {
                if ca[j][i].norm2() > 1e-12 {
                    let (x, y) = (cb[j][i], ca[j][i]);
                    let d = y.norm2();
                    phase = C { re: (x.re * y.re + x.im * y.im) / d, im: (x.im * y.re - x.re * y.im) / d };
                    break 'outer;
                }
            }
        }
        let mut worst = 0.0f64;
        for j in 0..dim {
            for i in 0..dim {
                let want = C { re: ca[j][i].re * phase.re - ca[j][i].im * phase.im, im: ca[j][i].re * phase.im + ca[j][i].im * phase.re };
                let d = C { re: cb[j][i].re - want.re, im: cb[j][i].im - want.im };
                worst = worst.max(d.norm2().sqrt());
            }
        }
        return Ok((worst, true, dim));
    }
    // too big to build: compare what random states turn into
    let mut rng = Rng::new(20_261_224);
    let mut worst = 0.0f64;
    for _ in 0..sampled {
        let mut sa: Vec<C> = (0..dim).map(|_| C { re: rng.f64() - 0.5, im: rng.f64() - 0.5 }).collect();
        let norm: f64 = sa.iter().map(|z| z.norm2()).sum::<f64>().sqrt();
        for z in sa.iter_mut() { z.re /= norm; z.im /= norm; }
        let mut sb = sa.clone();
        for g in &a.ops { if g.name != "measure" && g.name != "reset" && g.name != "barrier" { crate::sim::apply_gate(&mut sa, g)?; } }
        for g in &b.ops { if g.name != "measure" && g.name != "reset" && g.name != "barrier" { crate::sim::apply_gate(&mut sb, g)?; } }
        // compare the probabilities, which no global phase can change
        let d = sa.iter().zip(&sb).map(|(x, y)| (x.norm2() - y.norm2()).abs()).fold(0.0f64, f64::max);
        worst = worst.max(d);
    }
    Ok((worst, false, sampled))
}

fn canonical(source: &J, compiled: &J, basis: &str, level: usize) -> String {
    sha256(format!("{source}|{compiled}|{basis}|{level}").as_bytes())
}

fn make(a: &J) -> R {
    let source = a.get("circuit").ok_or("give a circuit")?.clone();
    let level = a.u_max("level", 2, 3)?;
    let basis = a.s_or("basis", "ibm").to_string();
    let src = Circuit::from_json(&source, None)?;
    if src.n > 12 { return Err("this report builds and compares circuits up to 12 qubits".into()); }

    let compiled_out = crate::call("compile_optimize", &obj! {
        "level" => level as f64, "basis" => basis.as_str(), "circuit" => source.clone(),
    })?;
    let compiled = compiled_out.get("circuit").ok_or("the compiler returned no circuit")?.clone();
    let out = Circuit::from_json(&compiled, None)?;
    let (worst, exact, checked) = difference(&src, &out, 64)?;
    let equal = worst < 1e-9;
    let measured = src.ops.iter().filter(|g| g.name == "measure" || g.name == "reset").count()
        + out.ops.iter().filter(|g| g.name == "measure" || g.name == "reset").count();

    let before = compiled_out.get("before").cloned().unwrap_or(J::Null);
    let after = compiled_out.get("after").cloned().unwrap_or(J::Null);
    let change = |key: &str| -> J {
        match (before.f(key), after.f(key)) {
            (Ok(b), Ok(af)) => obj! { "before" => b, "after" => af, "change" => af - b },
            _ => J::Null,
        }
    };

    Ok(obj! {
        "kind" => "compilation report",
        "basis" => basis.as_str(),
        "level" => level as f64,
        "source" => source.clone(),
        "compiled" => compiled.clone(),
        "before" => before.clone(),
        "after" => after.clone(),
        "changed" => obj! {
            "operations" => change("operations"),
            "depth" => change("depth"),
            "two_qubit_gates" => change("two_qubit_gates"),
            "t_count" => change("t_count"),
        },
        "gate_counts_before" => before.get("counts").cloned().unwrap_or(J::Null),
        "gate_counts_after" => after.get("counts").cloned().unwrap_or(J::Null),
        "passes" => compiled_out.get("passes").cloned().unwrap_or(J::Arr(vec![])),
        "equivalence" => obj! {
            "same" => equal,
            "largest_difference" => worst,
            "how" => if exact { "both unitaries were built and compared entry by entry, up to one global phase: this is a proof at this size" }
                else { "the two circuits were run on random states and their outcome probabilities compared: this is a sample, not a proof" },
            "exact" => exact,
            "states_or_entries_checked" => checked as f64,
            "measurements_left_out" => measured as f64,
            "what_was_not_checked" => if measured > 0 {
                J::from(format!("{measured} measurement or reset operations were skipped: this check covers the unitary part of the circuit, not where the measurements sit"))
            } else { J::Null },
        },
        "report_sha256" => canonical(&source, &compiled, &basis, level),
        "claim" => if equal { "the compiled circuit does the same thing as the one that went in, as far as the check above goes" }
            else { "the compiled circuit does NOT match the one that went in; do not use it" },
        "how_to_check" => "run this operation again with {\"action\":\"verify\",\"report\":<this object>}: it re-computes the hash and re-runs the equivalence check",
    })
}

fn verify(a: &J) -> R {
    let r = a.get("report").ok_or("give the report back under \"report\"")?;
    let source = r.get("source").ok_or("the report has no source circuit")?.clone();
    let compiled = r.get("compiled").ok_or("the report has no compiled circuit")?.clone();
    let basis = r.s("basis").unwrap_or("ibm").to_string();
    let level = r.f("level").unwrap_or(2.0) as usize;
    let claimed = r.s("report_sha256").unwrap_or("").to_string();
    let recomputed = canonical(&source, &compiled, &basis, level);
    let hash_matches = claimed == recomputed;

    let src = Circuit::from_json(&source, None)?;
    let out = Circuit::from_json(&compiled, None)?;
    let (worst, exact, checked) = difference(&src, &out, 64)?;
    let equal = worst < 1e-9;
    let claimed_same = r.get("equivalence").map(|e| e.b_or("same", false)).unwrap_or(false);

    Ok(obj! {
        "hash_matches" => hash_matches,
        "hash_in_the_report" => claimed.as_str(),
        "hash_recomputed" => recomputed.as_str(),
        "equivalence_now" => obj! { "same" => equal, "largest_difference" => worst, "exact" => exact, "states_or_entries_checked" => checked as f64 },
        "report_claimed" => claimed_same,
        "stands" => hash_matches && equal && claimed_same == equal,
        "reading" => if !hash_matches { "The hash does not match what is in the report: one of the two circuits has been edited since the report was written." }
            else if !equal { "The hash matches, but the two circuits do not do the same thing. The report's claim is false." }
            else if claimed_same != equal { "The check agrees with itself but not with what the report claimed." }
            else { "The report stands: the hash matches and the claim still checks out." },
    })
}

fn compile_report(a: &J) -> R {
    match a.s_or("action", "make") {
        "make" => make(a),
        "verify" => verify(a),
        other => Err(format!("\"{other}\" is not an action here: make or verify")),
    }
}

pub const OPS: &[Op] = &[
    Op { name: "compile_report", group: "Compiler",
        summary: "A compilation report with the circuit in, the circuit out, the passes that ran and a hash — and a verify action that re-checks it",
        run: compile_report,
        ids: "CMP-148 CMP-015",
        partial: "AR-214 CMP-152 REV-028",
        example: r#"{"action":"make","level":3,"basis":"ibm","circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[2]},{"gate":"swap","qubits":[1,2]}]}}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { match call("compile_report", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("compile_report refused: {e}") } }
    const CIRC: &str = r#"{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[2]},{"gate":"swap","qubits":[1,2]}]}"#;

    /// rows: CMP-148
    #[test]
    fn compile_report__says_what_changed_and_proves_the_circuit_still_does_the_same_thing() {
        let r = run(&format!(r#"{{"level":3,"basis":"ibm","circuit":{CIRC}}}"#));
        let eq = r.get("equivalence").unwrap();
        assert!(eq.b_or("same", false), "{eq}");
        assert!(eq.b_or("exact", false), "three qubits is small enough for a proof: {eq}");
        assert!(eq.s("how").unwrap().contains("proof"));
        assert!(eq.f("largest_difference").unwrap() < 1e-9);
        let changed = r.get("changed").unwrap();
        assert!(changed.get("operations").unwrap().f("change").unwrap() < 0.0, "the two h gates cancel: {changed}");
        assert!(!r.arr("passes").unwrap().is_empty(), "the passes that ran are listed: {r}");
        assert!(r.get("gate_counts_before").unwrap().get("h").is_some(), "{r}");
        assert_eq!(r.s("report_sha256").unwrap().len(), 64);
        assert!(r.s("claim").unwrap().contains("same thing"));
    }

    /// rows: CMP-015
    #[test]
    fn compile_report__verify_catches_a_report_whose_circuit_was_edited() {
        let made = run(&format!(r#"{{"level":2,"basis":"ibm","circuit":{CIRC}}}"#));
        let good = call("compile_report", &obj! { "action" => "verify", "report" => made.clone() }).unwrap();
        assert!(good.b_or("hash_matches", false), "{good}");
        assert!(good.b_or("stands", false), "{good}");
        assert!(good.s("reading").unwrap().contains("stands"));

        // now bend the compiled circuit in the report: an extra x gate changes what it does
        let compiled = made.get("compiled").unwrap();
        let mut ops = compiled.arr("ops").unwrap().to_vec();
        ops.push(J::parse(r#"{"gate":"x","qubits":[0]}"#).unwrap());
        let bent_compiled = obj! { "qubits" => compiled.f("qubits").unwrap(), "clbits" => compiled.f_or("clbits", 0.0).unwrap(), "ops" => J::Arr(ops) };
        let bent = obj! {
            "source" => made.get("source").unwrap().clone(),
            "compiled" => bent_compiled,
            "basis" => made.s("basis").unwrap(),
            "level" => made.f("level").unwrap(),
            "report_sha256" => made.s("report_sha256").unwrap(),
            "equivalence" => made.get("equivalence").unwrap().clone(),
        };
        let checked = call("compile_report", &obj! { "action" => "verify", "report" => bent }).unwrap();
        assert!(!checked.b_or("hash_matches", true), "the hash must not match an edited circuit: {checked}");
        assert!(!checked.b_or("stands", true));
        assert!(checked.s("reading").unwrap().contains("edited"), "{checked}");
    }

    /// partial: AR-214
    #[test]
    fn compile_report__a_bigger_circuit_is_checked_by_sampling_and_says_so() {
        let mut ops = vec![];
        for q in 0..9 { ops.push(format!(r#"{{"gate":"h","qubits":[{q}]}}"#)); }
        for q in 0..8 { ops.push(format!(r#"{{"gate":"cx","qubits":[{q},{}]}}"#, q + 1)); }
        let big = format!(r#"{{"qubits":9,"ops":[{}]}}"#, ops.join(","));
        let r = run(&format!(r#"{{"level":1,"basis":"ibm","circuit":{big}}}"#));
        let eq = r.get("equivalence").unwrap();
        assert!(!eq.b_or("exact", true), "nine qubits is past the exact limit: {eq}");
        assert!(eq.s("how").unwrap().contains("sample, not a proof"));
        assert!(eq.b_or("same", false), "{eq}");
        assert_eq!(eq.f("states_or_entries_checked").unwrap(), 64.0);
        // and a circuit past the size this report handles is refused rather than half-checked
        assert!(call("compile_report", &J::parse(r#"{"circuit":{"qubits":14,"ops":[{"gate":"h","qubits":[0]}]}}"#).unwrap()).is_err());
    }
}
