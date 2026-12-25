//! The algorithm library, with its wiring on show.
//!
//! A library of named algorithms is where a quantum tool is most tempting to fake. "Grover search"
//! and "VQE" can each be a page of code that prints a plausible number without ever touching a
//! state vector, and nobody notices until someone depends on it.
//!
//! So this operation does two things for every algorithm the engine offers. It says which core the
//! algorithm actually runs on — the simulator, the Clifford path, the chemistry integrals — and it
//! runs an end-to-end example whose answer is known for an independent reason: brute force over
//! every assignment, a phase chosen in advance, a direct linear solve, full configuration
//! interaction on the same Hamiltonian. The algorithm has to agree with that reference, or it is
//! reported as failing.
//!
//! It also carries the scale honestly. Several of these are teaching-scale: they are exact and
//! right, and they are small, and saying so is not a disclaimer but the truth. An algorithm that
//! is demonstrated on four qubits is labelled as demonstrated on four qubits.

use crate::json::{J, R};
use crate::{obj, Op};

/// What each algorithm is, what it runs on, and how big an instance it is honestly shown at.
struct Entry {
    name: &'static str,
    operation: &'static str,
    routes_through: &'static str,
    scale: &'static str,
    reference: &'static str,
}

const LIBRARY: &[Entry] = &[
    Entry { name: "Grover search", operation: "grover", routes_through: "the state-vector core: the oracle and diffusion are real gates on a real state", scale: "teaching scale — the oracle is built from the clauses, so the instance has to be small enough to build", reference: "brute force over every assignment" },
    Entry { name: "Phase estimation", operation: "phase_estimation", routes_through: "the state-vector core, with an inverse QFT on the counting register", scale: "teaching scale — the counting register sets the resolution", reference: "the phase chosen in advance" },
    Entry { name: "Amplitude estimation", operation: "amplitude_estimation", routes_through: "the state-vector core, with Grover operators between the counting bits", scale: "teaching scale — exact amplitudes, no sampling", reference: "the exact amplitude, counted directly" },
    Entry { name: "QAOA on a Z Hamiltonian", operation: "qaoa_hamiltonian", routes_through: "the state-vector core, with the cost layer applied as real ZZ rotations", scale: "teaching scale — a few qubits, a few layers", reference: "exhaustive enumeration of every bitstring" },
    Entry { name: "Variational eigensolver", operation: "vqe", routes_through: "the state-vector core, with gradients from the same circuits that are measured", scale: "teaching scale — exact expectation values, small Hamiltonians", reference: "exact diagonalisation of the same Hamiltonian" },
    Entry { name: "Quantum walk", operation: "quantum_walk", routes_through: "the state-vector core: coin and shift as unitaries", scale: "teaching scale — a line of positions, not a general graph", reference: "the classical random walk on the same line" },
    Entry { name: "Linear systems", operation: "linear_solver", routes_through: "the classical linear algebra in this engine, which is what the honest version of this is", scale: "classical, and labelled as such — no quantum speedup is claimed or implied", reference: "a direct solve of the same system" },
];

fn f(v: Option<&J>) -> f64 { v.and_then(|x| x.as_f64()).unwrap_or(f64::NAN) }

/// Run one algorithm end to end and compare it with something that knows the answer already.
fn validate(entry: &Entry) -> (bool, J) {
    match entry.operation {
        // a CNF with exactly one satisfying assignment: the circuit has to find it, and the
        // brute-force list in the same answer has to agree that it is the only one
        "grover" => {
            let out = match crate::call("grover", &J::parse(r#"{"variables":3,"clauses":[[1,1,1],[2,2,2],[3,3,3]]}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            let solutions = out.get("solutions").and_then(|s| s.as_arr()).map(|a| a.len()).unwrap_or(0);
            let found = out.get("most_likely_is_marked").map(|v| v == &J::Bool(true)).unwrap_or(false);
            let p = f(out.get("success_probability"));
            let guess = f(out.get("random_guess_probability"));
            let ok = found && solutions == 1 && p >= guess - 1e-9;
            (ok, obj! {"answer" => out.get("most_likely").cloned().unwrap_or(J::Null), "solutions_by_brute_force" => solutions,
                "success_probability" => p, "a_random_guess_would_be" => guess, "agrees_with_reference" => ok})
        }
        // a phase that sits exactly on the counting grid has to come back exactly
        "phase_estimation" => {
            let out = match crate::call("phase_estimation", &J::parse(r#"{"phase":0.3125,"counting_qubits":4}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            let got = f(out.get("phase"));
            let prob = f(out.get("probability"));
            let ok = (got - 0.3125).abs() < 1e-9 && prob > 0.99;
            (ok, obj! {"phase_asked_for" => 0.3125, "phase_recovered" => got, "probability" => prob, "resolution" => f(out.get("resolution")), "agrees_with_reference" => ok})
        }
        // the estimate has to land inside the interval the method itself quotes
        "amplitude_estimation" => {
            let out = match crate::call("amplitude_estimation", &J::parse(r#"{"qubits":4,"marked":[3],"counting_qubits":6}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            let (est, exact, bound) = (f(out.get("estimate")), f(out.get("exact")), f(out.get("error_bound")));
            let ok = (est - exact).abs() <= bound + 1e-12;
            (ok, obj! {"estimate" => est, "exact_amplitude" => exact, "error" => (est - exact).abs(), "its_own_error_bound" => bound,
                "inside_its_own_bound" => ok, "agrees_with_reference" => ok})
        }
        // max-cut on a 4-cycle: QAOA against every bitstring enumerated
        "qaoa_hamiltonian" => {
            let out = match crate::call("qaoa_hamiltonian", &J::parse(r#"{"qubits":4,"hamiltonian":[["IIZZ",1],["IZZI",1],["ZZII",1],["ZIIZ",1]],"layers":2,"per_term_angles":true}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            // the exact optimum of this Hamiltonian, by enumeration, computed here and not taken on trust
            let terms: [(usize, usize); 4] = [(0, 1), (1, 2), (2, 3), (3, 0)];
            let mut best = f64::INFINITY;
            for bits in 0..16u32 {
                let z = |q: usize| if bits >> q & 1 == 1 { -1.0 } else { 1.0 };
                let e: f64 = terms.iter().map(|&(a, b)| z(a) * z(b)).sum();
                best = best.min(e);
            }
            let got = f(out.get("expected_cost"));
            let its_own = f(out.get("exact_minimum"));
            let p_optimum = f(out.get("probability_of_optimum"));
            let guess = f(out.get("uniform_guess_probability"));
            // the enumeration done here has to agree with the minimum the operation quotes, the
            // variational cost may never sit below the true optimum, and the optimum has to be more
            // likely than a coin toss would make it
            let ok = got.is_finite() && (its_own - best).abs() < 1e-9 && got >= best - 1e-9 && got <= best + 0.1 && p_optimum > guess;
            (ok, obj! {"qaoa_expected_cost" => got, "exact_optimum_by_enumeration" => best, "optimum_the_operation_quoted" => its_own,
                "gap_above_the_optimum" => got - best, "probability_of_the_optimum" => p_optimum, "a_uniform_guess_would_be" => guess,
                "agrees_with_reference" => ok,
                "note" => "QAOA reaching the optimum on a four-qubit cycle is expected, and proves the wiring rather than any advantage; a cost below the enumerated optimum would mean the energy is being computed wrongly"})
        }
        // VQE against exact diagonalisation of the very same Hamiltonian
        "vqe" => {
            let out = match crate::call("vqe", &J::parse(r#"{"qubits":2,"hamiltonian":[["ZZ",1],["XI",0.5],["IX",0.5]],"layers":2,"iterations":200}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            let got = f(out.get("energy"));
            let exact = f(out.get("exact_ground_energy"));
            let ok = got.is_finite() && exact.is_finite() && got >= exact - 1e-6 && got - exact < 0.05;
            (ok, obj! {"vqe_energy" => got, "exact_diagonalisation" => exact, "above_the_true_ground_state_by" => got - exact,
                "agrees_with_reference" => ok, "note" => "a variational energy may never go below the exact one; if it does, something is wrong"})
        }
        // the quantum walk spreads faster than the classical one, which is the whole point
        "quantum_walk" => {
            let out = match crate::call("quantum_walk", &J::parse(r#"{"kind":"coined","steps":60}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            let q = f(out.get("standard_deviation"));
            let c = f(out.get("classical_standard_deviation"));
            let total = f(out.get("total"));
            let ok = q > c * 2.0 && (total - 1.0).abs() < 1e-6;
            (ok, obj! {"quantum_spread" => q, "classical_spread" => c, "ratio" => q / c, "probability_total" => total,
                "agrees_with_reference" => ok, "note" => "after n steps the quantum walk spreads like n and the classical one like sqrt(n); the state also still has to be normalised"})
        }
        // and the classical solver against a direct solve
        "linear_solver" => {
            let out = match crate::call("linear_solver", &J::parse(r#"{"problem":"solve","matrix":[[2,1],[1,3]],"b":[1,0]}"#).unwrap()) { Ok(v) => v, Err(e) => return (false, obj! {"refused" => e}) };
            // 2x+y=1, x+3y=0  ->  x = 3/5, y = -1/5
            let got: Vec<f64> = out.get("solution").or(out.get("x")).and_then(|v| v.as_arr()).map(|xs| xs.iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect()).unwrap_or_default();
            let want = [0.6, -0.2];
            let ok = got.len() == 2 && got.iter().zip(want).all(|(g, w)| (g - w).abs() < 1e-8);
            (ok, obj! {"solution" => J::Arr(got.iter().map(|v| J::from(*v)).collect()), "direct_solve" => J::Arr(want.iter().map(|v| J::from(*v)).collect()),
                "agrees_with_reference" => ok})
        }
        other => (false, obj! {"refused" => format!("no end-to-end example is wired up for {other}")}),
    }
}

fn algorithm_library(a: &J) -> R {
    let action = a.s_or("action", "validate");
    let only = a.get("algorithm").and_then(|v| v.as_str()).map(|s| s.to_string());

    if action == "list" {
        return Ok(obj! {
            "algorithms" => J::Arr(LIBRARY.iter().map(|e| obj! {"name" => e.name, "operation" => e.operation, "routes_through" => e.routes_through, "scale" => e.scale, "checked_against" => e.reference}).collect()),
            "count" => LIBRARY.len(),
            "honesty" => "Every algorithm here runs on this engine's own core; none of them prints a stored answer. Where an entry says teaching scale, that is the size it has been shown at, not a size limit of the idea."
        });
    }
    if action != "validate" { return Err(format!("action is list or validate, not '{action}'")); }

    let mut rows = vec![];
    let mut passed = 0usize;
    let mut failed = vec![];
    for e in LIBRARY {
        if let Some(name) = &only { if name != e.operation && name != e.name { continue; } }
        let (ok, detail) = validate(e);
        if ok { passed += 1; } else { failed.push(e.operation); }
        rows.push(obj! {
            "name" => e.name, "operation" => e.operation, "routes_through" => e.routes_through,
            "scale" => e.scale, "checked_against" => e.reference,
            "passed" => ok, "evidence" => detail
        });
    }
    if rows.is_empty() { return Err(format!("no algorithm called '{}' is in the library; run with action 'list' to see them", only.unwrap_or_default())); }

    // Nothing in the library may describe itself as more than it is: every entry states the core it
    // runs on and the scale it was shown at, and the one classical entry says so in those words.
    let all_labelled = LIBRARY.iter().all(|e| !e.routes_through.is_empty() && !e.scale.is_empty());
    let classical_marked = LIBRARY.iter().filter(|e| e.operation == "linear_solver").all(|e| e.scale.contains("classical"));

    Ok(obj! {
        "checked" => rows.len(), "passed" => passed, "failed" => J::Arr(failed.iter().map(|s| J::from(*s)).collect()),
        "results" => J::Arr(rows),
        "every_entry_states_its_core_and_scale" => all_labelled,
        "classical_entries_are_marked_classical" => classical_marked,
        "reading" => if passed == LIBRARY.len() || (only.is_some() && failed.is_empty()) {
            "every algorithm checked ran on the engine core and agreed with an answer worked out another way".to_string()
        } else { format!("{} of {} algorithms did not agree with their reference: {}", failed.len(), passed + failed.len(), failed.join(", ")) },
        "honesty" => "Each reference here is independent of the algorithm it checks: brute force, a phase chosen in advance, enumeration, exact diagonalisation, or a direct solve. No timing is reported and no advantage is claimed."
    })
}

pub const OPS: &[Op] = &[Op {
    name: "algorithm_library",
    group: "Algorithms",
    summary: "Every named algorithm with the engine core it actually runs on, validated end to end against an answer worked out another way",
    run: algorithm_library,
    ids: "ME-049",
    partial: "V2-090 GL-040 REV-028 CMP-152",
    example: r#"{"action":"validate"}"#,
}];

#[cfg(test)]
mod tests {
    use super::*;
    fn run(args: &str) -> J { match crate::call("algorithm_library", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("algorithm_library refused: {e}") } }

    /// rows: ME-049
    #[test]
    fn algorithm_library__every_algorithm_agrees_with_an_independent_reference() {
        let r = run(r#"{"action":"validate"}"#);
        let failed = r.get("failed").unwrap().as_arr().unwrap();
        assert!(failed.is_empty(), "these algorithms did not match their reference: {:?}\n{:?}", failed, r.get("results"));
        assert_eq!(r.get("checked").unwrap(), &J::from(LIBRARY.len()));
        assert_eq!(r.get("passed").unwrap(), &J::from(LIBRARY.len()));
        for row in r.get("results").unwrap().as_arr().unwrap() {
            assert_eq!(row.get("passed").unwrap(), &J::Bool(true), "{row:?}");
            // the evidence has to be a comparison, not a bare claim
            assert!(row.get("evidence").unwrap().get("agrees_with_reference").is_some(), "{row:?}");
            assert!(!row.get("routes_through").unwrap().as_str().unwrap().is_empty());
        }
    }

    /// rows: ME-049
    #[test]
    fn algorithm_library__nothing_is_labelled_as_more_than_it_is() {
        let r = run(r#"{"action":"validate"}"#);
        assert_eq!(r.get("every_entry_states_its_core_and_scale").unwrap(), &J::Bool(true));
        assert_eq!(r.get("classical_entries_are_marked_classical").unwrap(), &J::Bool(true));
        let listed = run(r#"{"action":"list"}"#);
        let algs = listed.get("algorithms").unwrap().as_arr().unwrap();
        assert_eq!(algs.len(), LIBRARY.len());
        // the classical solver must not be sold as a quantum one
        let linear = algs.iter().find(|e| e.get("operation").unwrap().as_str().unwrap() == "linear_solver").unwrap();
        assert!(linear.get("scale").unwrap().as_str().unwrap().contains("no quantum speedup is claimed"), "{linear:?}");
        // and every entry names a real operation of this engine
        for e in algs {
            let op = e.get("operation").unwrap().as_str().unwrap();
            assert!(crate::registry().iter().any(|o| o.name == op), "{op} is listed in the library but is not an operation");
        }
    }

    /// partial: V2-090
    #[test]
    fn algorithm_library__one_algorithm_can_be_checked_on_its_own() {
        let r = run(r#"{"action":"validate","algorithm":"grover"}"#);
        assert_eq!(r.get("checked").unwrap(), &J::from(1usize));
        let row = &r.get("results").unwrap().as_arr().unwrap()[0];
        assert_eq!(row.get("operation").unwrap().as_str().unwrap(), "grover");
        assert_eq!(row.get("evidence").unwrap().get("solutions_by_brute_force").unwrap(), &J::from(1usize));
        let err = crate::call("algorithm_library", &J::parse(r#"{"action":"validate","algorithm":"teleportation"}"#).unwrap()).unwrap_err();
        assert!(err.contains("is in the library"), "{err}");
        let err2 = crate::call("algorithm_library", &J::parse(r#"{"action":"inspect"}"#).unwrap()).unwrap_err();
        assert!(err2.contains("action is list or validate"), "{err2}");
    }
}
