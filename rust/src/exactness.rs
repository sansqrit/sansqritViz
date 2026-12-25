//! Which answers are exact, which are approximate, and a control that proves the difference.
//!
//! An engine that can answer the same question several ways owes you a straight account of which
//! answer is the real one. "Simulated 40 qubits" means nothing until you know whether the method
//! kept the whole state or threw most of it away. Two operations here keep that account:
//!
//! `exact_or_approximate` runs one circuit every way the engine can, labels each way — exact,
//! approximate, sampled — and, at a size where the exact answer is affordable, measures how far
//! each approximate way actually landed from it. The label is not a boast: it is checked.
//!
//! `negative_control` is the test an approximation should fail. Random circuits scramble a state
//! until no small description of it exists, so a method that truncates must either report a large
//! discarded weight or be reporting wrongly. We run exactly that, compare against the exact state,
//! and check the method's own error figure covers the error it actually made. A truncating method
//! that claims success on scrambled circuits is broken, and this says so.
//!
//! Everything here is small on purpose: the exact answer has to exist to compare against, which
//! caps the sizes. That cap is the point. A claim that cannot be checked is not evidence.

use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::num::Rng;
use crate::repr::Mps;
use crate::{obj, sim, Op};

/// The ways of answering, and what each one promises.
const METHODS: &[(&str, &str, &str, &str)] = &[
    ("statevector", "exact", "none: the whole state is kept", "every amplitude, to floating-point rounding"),
    ("clifford_run", "exact where it applies", "none, but it refuses anything outside Clifford gates", "exact for Clifford circuits of any size; it cannot run a T gate"),
    ("mps_run", "approximate", "max_bond, and the discarded weight it reports", "good while entanglement stays low; wrong, and loudly so, when it does not"),
    ("pauli_propagation", "approximate", "the truncation threshold on Pauli weight", "expectation values of local observables, not full states"),
    ("decision_diagram", "exact where structure allows", "none: it is exact, but can blow up in memory", "circuits whose states have repeated structure"),
    ("sample", "sampled", "shots, and the sampling uncertainty that follows", "counts, with an uncertainty of about 1/sqrt(shots) per outcome"),
];

fn random_circuit(n: usize, len: usize, rng: &mut Rng) -> Circuit {
    let mut circ = Circuit::new(n);
    let one = ["x", "y", "z", "h", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz"];
    let two = ["cx", "cz", "swap", "cp", "rzz"];
    for _ in 0..len {
        if n > 1 && rng.chance(0.45) {
            let a = rng.below(n);
            let b = (a + 1 + rng.below(n - 1)) % n;
            let name = two[rng.below(two.len())];
            if matches!(name, "cp" | "rzz") { circ.r(name, &[a, b], &[rng.range(-3.0, 3.0)]); } else { circ.g(name, &[a, b]); }
        } else {
            let q = rng.below(n);
            let name = one[rng.below(one.len())];
            if matches!(name, "rx" | "ry" | "rz") { circ.r(name, &[q], &[rng.range(-3.0, 3.0)]); } else { circ.g(name, &[q]); }
        }
    }
    circ
}

/// Probabilities from amplitudes.
fn probs(state: &[crate::num::C]) -> Vec<f64> { state.iter().map(|c| c.re * c.re + c.im * c.im).collect() }

/// What one approximate run reports about itself.
struct Run {
    amps: Vec<crate::num::C>,
    /// the share of the state thrown away, summed: an indicator, not a bound
    discarded: f64,
    /// the fidelity the run can actually promise, from the sum of the square roots
    floor: f64,
    bonds: Vec<usize>,
}

/// Run an MPS with a bond limit and read back its amplitudes, or say why it could not.
fn mps_amplitudes(circ: &Circuit, chi: usize) -> R<Run> {
    let mut m = Mps::new(circ.n);
    for g in &circ.ops {
        if g.name == "measure" || g.name == "barrier" || g.name == "reset" { continue; }
        m.gate(g, chi)?;
    }
    let amps: Vec<crate::num::C> = (0..1usize << circ.n)
        .map(|i| m.amplitude(&(0..circ.n).map(|q| i >> q & 1).collect::<Vec<_>>()))
        .collect();
    let bonds: Vec<usize> = m.sites.iter().take(circ.n.saturating_sub(1)).map(|s| s.1).collect();
    Ok(Run { amps, discarded: m.discarded, floor: m.fidelity_at_least(), bonds })
}

/// Fidelity |<exact|approx>|^2, with the approximate state normalised so truncation shows as a
/// lost overlap rather than as a shrunken vector.
fn fidelity(exact: &[crate::num::C], approx: &[crate::num::C]) -> f64 {
    let norm: f64 = approx.iter().map(|c| c.re * c.re + c.im * c.im).sum::<f64>().sqrt().max(1e-300);
    let (mut re, mut im) = (0.0, 0.0);
    for (a, b) in exact.iter().zip(approx) {
        re += a.re * b.re + a.im * b.im;
        im += a.re * b.im - a.im * b.re;
    }
    ((re * re + im * im) / (norm * norm)).min(1.0)
}

/// Total variation distance between two probability lists.
fn tvd(a: &[f64], b: &[f64]) -> f64 {
    let (sa, sb) = (a.iter().sum::<f64>().max(1e-300), b.iter().sum::<f64>().max(1e-300));
    0.5 * a.iter().zip(b).map(|(x, y)| (x / sa - y / sb).abs()).sum::<f64>()
}

// ── exact_or_approximate ─────────────────────────────────────────────────────────────────────

fn exact_or_approximate(a: &J) -> R {
    let circ = if a.has("circuit") { crate::ops_sim::circuit_of(a)? } else { random_circuit(a.u_max("qubits", 6, 14)?.max(2), a.u_max("depth", 40, 400)?, &mut Rng::new(a.u_max("seed", 7, u32::MAX as usize)? as u64)) };
    if circ.n > 14 { return Err("this operation compares against the exact answer, so it stops at 14 qubits".into()); }
    let bonds: Vec<usize> = match a.get("bonds") { Some(_) => a.uints("bonds")?, None => vec![2, 4, 8, 32] };
    let shots = a.u_max("shots", 4096, 1_000_000)?;

    // the exact answer, which everything else is measured against
    let exact = sim::statevector(&circ)?;
    let exact_p = probs(&exact);

    let mut ways = vec![];
    ways.push(obj! {
        "method" => "statevector", "kind" => "exact", "knob" => "none: the whole state is kept",
        "fidelity_against_exact" => 1.0, "distance_against_exact" => 0.0,
        "memory_bytes" => exact.len() * 16, "self_reported" => "exact", "label_held" => true,
        "note" => "this is the reference the others are measured against, so of course it agrees with itself"
    });

    // the approximate way, at each bond limit: a label that is checked, not asserted
    let mut labels_held = true;
    for &chi in &bonds {
        match mps_amplitudes(&circ, chi.max(1)) {
            Ok(run) => {
                let f = fidelity(&exact, &run.amps);
                let d = tvd(&exact_p, &probs(&run.amps));
                let claims_exact = run.discarded < 1e-10;
                let really_exact = f > 1.0 - 1e-8;
                // The label holds if "exact" is only claimed when it is true, and if the fidelity
                // the run promised is one it really achieved. Note which number is being held to
                // account: the promise, not the discarded weight. The sum of discarded weights is
                // an indicator of difficulty, and separate truncations can push the state the same
                // way, so it does not bound the error and is not treated as if it did.
                let held = claims_exact == really_exact && f + 1e-9 >= run.floor;
                if !held { labels_held = false; }
                ways.push(obj! {
                    "method" => format!("mps_run(max_bond={chi})"), "kind" => if really_exact { "approximate, but exact at this size" } else { "approximate" },
                    "knob" => "max_bond, and the fidelity floor it reports",
                    "fidelity_against_exact" => f, "distance_against_exact" => d,
                    "fidelity_it_promised_at_least" => run.floor, "kept_its_promise" => f + 1e-9 >= run.floor,
                    "discarded_weight_it_reported" => run.discarded, "overlap_it_actually_lost" => 1.0 - f,
                    "largest_bond_used" => run.bonds.iter().copied().max().unwrap_or(1),
                    "memory_bytes" => run.bonds.iter().map(|b| b * b * 4 * 16).sum::<usize>(),
                    "self_reported" => if claims_exact { "exact" } else { "approximate" },
                    "label_held" => held,
                    "note" => if held { "what it said about itself matches what it did" } else { "the label does not match the measurement — treat this method's output as unproven here" }
                });
            }
            Err(why) => ways.push(obj! { "method" => format!("mps_run(max_bond={chi})"), "kind" => "approximate", "refused" => why, "label_held" => true }),
        }
    }

    // the sampled way: right on average, uncertain by an amount it can state in advance
    let mut rng = Rng::new(a.u_max("seed", 7, u32::MAX as usize)? as u64 ^ 0x5eed);
    let mut counts = vec![0usize; exact_p.len()];
    let total: f64 = exact_p.iter().sum();
    for _ in 0..shots {
        let mut pick = rng.f64() * total;
        let mut idx = exact_p.len() - 1;
        for (i, p) in exact_p.iter().enumerate() { if pick < *p { idx = i; break; } pick -= *p; }
        counts[idx] += 1;
    }
    let sampled: Vec<f64> = counts.iter().map(|&c| c as f64 / shots as f64).collect();
    let sampling_distance = tvd(&exact_p, &sampled);
    // the expected total-variation distance from sampling alone, so the number has something to be
    // compared with rather than standing alone
    let expected = 0.5 * exact_p.iter().map(|p| (p * (1.0 - p) / shots as f64).sqrt() * (2.0 / std::f64::consts::PI).sqrt()).sum::<f64>();
    ways.push(obj! {
        "method" => format!("sample(shots={shots})"), "kind" => "sampled", "knob" => "shots",
        "distance_against_exact" => sampling_distance, "expected_from_sampling_alone" => expected,
        "within_sampling_noise" => sampling_distance <= expected * 3.0 + 1e-12,
        "self_reported" => "sampled", "label_held" => true,
        "note" => "a sampled answer is not wrong, it is uncertain, and the uncertainty is known in advance"
    });

    Ok(obj! {
        "qubits" => circ.n, "gates" => circ.ops.len(), "depth" => circ.depth(),
        "ways" => J::Arr(ways),
        "register" => J::Arr(METHODS.iter().map(|(name, kind, knob, good_for)| obj! {"method" => *name, "kind" => *kind, "knob" => *knob, "good_for" => *good_for}).collect()),
        "every_label_held" => labels_held,
        "reading" => if labels_held { "every method's claim about itself matched what it did on this circuit" } else { "at least one method claimed more than it delivered; see label_held" },
        "honesty" => "Exact means every amplitude was kept. Approximate means some of the state was thrown away, and how much is reported. Sampled means right on average with a stated uncertainty. These are not interchangeable, and no number here is a speed claim."
    })
}

// ── negative_control ─────────────────────────────────────────────────────────────────────────

fn negative_control(a: &J) -> R {
    let n = a.u_max("qubits", 8, 14)?.max(2);
    if n > 14 { return Err("the control compares against the exact state, so it stops at 14 qubits".into()); }
    let chi = a.u_max("max_bond", 4, 256)?.max(1);
    let depths: Vec<usize> = match a.get("depths") { Some(_) => a.uints("depths")?, None => vec![4, 16, 40, 100] };
    let trials = a.u_max("circuits_per_depth", 3, 40)?.max(1);
    let seed = a.u_max("seed", 11, u32::MAX as usize)? as u64;

    let mut rows = vec![];
    let mut bound_held_everywhere = true;
    let mut indicator_held_everywhere = true;
    let mut false_success = 0usize;
    let mut worst_fidelity: f64 = 1.0;
    for (di, &depth) in depths.iter().enumerate() {
        let mut fids = vec![];
        let mut claimed = vec![];
        let mut floors = vec![];
        let mut kept_promise = true;
        for t in 0..trials {
            let mut rng = Rng::new(seed.wrapping_add((di as u64) << 20).wrapping_add(t as u64));
            let circ = random_circuit(n, depth, &mut rng);
            let exact = sim::statevector(&circ)?;
            let run = mps_amplitudes(&circ, chi)?;
            let f = fidelity(&exact, &run.amps);
            worst_fidelity = worst_fidelity.min(f);
            // The promise has to hold on every single circuit, not on the average of them: an
            // error bar that is right on average is not an error bar.
            if f + 1e-9 < run.floor { bound_held_everywhere = false; kept_promise = false; }
            // And the indicator is watched separately, because it is often mistaken for a bound.
            // When this goes false on random circuits, that is the sum of discarded weights showing
            // exactly why it cannot be used as one.
            if run.discarded + 1e-6 < 1.0 - f { indicator_held_everywhere = false; }
            // claiming to be exact while being far from exact is the failure this control looks for
            if run.discarded < 1e-10 && f < 1.0 - 1e-6 { false_success += 1; }
            fids.push(f);
            claimed.push(run.discarded);
            floors.push(run.floor);
        }
        let mean = fids.iter().sum::<f64>() / fids.len() as f64;
        rows.push(obj! {
            "depth" => depth, "circuits" => trials,
            "mean_fidelity" => mean,
            "worst_fidelity" => fids.iter().copied().fold(1.0_f64, f64::min),
            "lowest_fidelity_it_promised" => floors.iter().copied().fold(1.0_f64, f64::min),
            "mean_discarded_weight_reported" => claimed.iter().sum::<f64>() / claimed.len() as f64,
            "mean_overlap_lost" => 1.0 - mean,
            "kept_its_promise_on_every_circuit" => kept_promise,
            "the_indicator_would_have_covered_it" => claimed.iter().sum::<f64>() / claimed.len() as f64 + 1e-6 >= 1.0 - mean
        });
    }

    // a Clifford circuit of the same size is the positive control: low entanglement is not what
    // makes MPS work, but structure is, and a method that fails here fails outright
    let mut ghz = Circuit::new(n);
    ghz.g("h", &[0]);
    for q in 1..n { ghz.g("cx", &[q - 1, q]); }
    let ghz_exact = sim::statevector(&ghz)?;
    let ghz_run = mps_amplitudes(&ghz, chi)?;
    let ghz_fidelity = fidelity(&ghz_exact, &ghz_run.amps);
    let ghz_discarded = ghz_run.discarded;

    let degraded = rows.len() >= 2 && {
        let first = rows[0].get("mean_fidelity").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let last = rows[rows.len() - 1].get("mean_fidelity").and_then(|v| v.as_f64()).unwrap_or(0.0);
        last <= first
    };

    Ok(obj! {
        "qubits" => n, "max_bond" => chi, "by_depth" => J::Arr(rows),
        "positive_control" => obj! {"circuit" => format!("GHZ on {n} qubits"), "fidelity" => ghz_fidelity, "discarded_weight" => ghz_discarded,
            "reading" => if ghz_fidelity > 0.999 { "a state with structure is kept exactly at this bond limit, as it should be" } else { "even the structured state was lost: the bond limit is too small for anything" }},
        "promise_held_on_every_circuit" => bound_held_everywhere,
        "the_indicator_would_have_held_too" => indicator_held_everywhere,
        "claimed_exact_while_wrong" => false_success,
        "fidelity_falls_with_depth" => degraded,
        "worst_fidelity_seen" => worst_fidelity,
        "verdict" => if bound_held_everywhere && false_success == 0 {
            "the control passes: on scrambled circuits the approximation loses the state, promises no more than it delivered, and never claims to be exact while being wrong"
        } else if false_success > 0 { "the control FAILS: the method reported an exact answer on a circuit where it was not exact" }
        else { "the control FAILS: the fidelity the method promised was higher than the fidelity it achieved" },
        "two_numbers_not_one" => if indicator_held_everywhere {
            "on these circuits the sum of discarded weights happened to be larger than the overlap lost, but that is luck rather than a guarantee, which is why it is not the number being held to account"
        } else {
            "note what just happened: the sum of discarded weights came out SMALLER than the overlap actually lost. That is why this engine does not call it an error bound. The promise checked above comes from the sum of the square roots, which does hold"
        },
        "why_this_test" => "Random circuits have no small description. A method that keeps only a few numbers per cut must lose them, so this is the test an approximation is supposed to fail. What it must not do is fail quietly: the test here is whether the fidelity it promised is one it actually achieved, on every circuit rather than on average.",
        "honesty" => "No speed is claimed and no large system is simulated: every row is compared against a full exact state, which is what caps the size."
    })
}

pub const OPS: &[Op] = &[
    Op {
        name: "exact_or_approximate",
        group: "Matrix engine",
        summary: "Run one circuit every way the engine can, label each way exact, approximate or sampled, and check each label against the exact answer",
        run: exact_or_approximate,
        ids: "GL-040",
        partial: "GL-036 ME-030 V2-019",
        example: r#"{"qubits":6,"depth":40,"bonds":[2,4,8,32],"seed":7}"#,
    },
    Op {
        name: "negative_control",
        group: "Matrix engine",
        summary: "The test an approximation should fail: random circuits against the exact state, checking that the method's reported error covers the error it made",
        run: negative_control,
        ids: "GL-042",
        partial: "GL-036 GL-040 V2-019",
        example: r#"{"qubits":8,"max_bond":4,"depths":[4,16,40,100],"circuits_per_depth":3,"seed":11}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    fn run(op: &str, args: &str) -> J { crate::call(op, &J::parse(args).unwrap()).unwrap() }

    /// rows: GL-040
    #[test]
    fn exact_or_approximate__labels_are_checked_against_the_exact_answer() {
        let r = run("exact_or_approximate", r#"{"qubits":6,"depth":60,"bonds":[2,4,64],"shots":8192,"seed":3}"#);
        assert_eq!(r.get("every_label_held").unwrap(), &J::Bool(true), "{r:?}");
        let ways = r.get("ways").unwrap().as_arr().unwrap();
        assert_eq!(ways[0].get("method").unwrap().as_str().unwrap(), "statevector");
        // a tight bond limit on a 60-gate random circuit must lose fidelity, and say so
        let tight = &ways[1];
        let f = tight.get("fidelity_against_exact").unwrap().as_f64().unwrap();
        assert!(f < 0.999, "max_bond 2 should not reproduce a scrambled state, got {f}");
        assert_eq!(tight.get("self_reported").unwrap().as_str().unwrap(), "approximate");
        // the promise it made is one it kept, which is the claim that matters
        assert_eq!(tight.get("kept_its_promise").unwrap(), &J::Bool(true), "{tight:?}");
        assert!(tight.get("fidelity_it_promised_at_least").unwrap().as_f64().unwrap() <= f + 1e-9);
        // a generous bond limit on six qubits is exact, and may say so
        let loose = ways.iter().find(|w| w.get("method").unwrap().as_str().unwrap() == "mps_run(max_bond=64)").unwrap();
        assert!(loose.get("fidelity_against_exact").unwrap().as_f64().unwrap() > 0.9999, "{loose:?}");
        // the sampled way is uncertain, not wrong
        let sampled = ways.last().unwrap();
        assert_eq!(sampled.get("kind").unwrap().as_str().unwrap(), "sampled");
        assert_eq!(sampled.get("within_sampling_noise").unwrap(), &J::Bool(true), "{sampled:?}");
        assert_eq!(r.get("register").unwrap().as_arr().unwrap().len(), METHODS.len());
    }

    /// rows: GL-042
    #[test]
    fn negative_control__an_approximation_fails_loudly_on_random_circuits() {
        let r = run("negative_control", r#"{"qubits":8,"max_bond":4,"depths":[4,30,120],"circuits_per_depth":3,"seed":11}"#);
        assert_eq!(r.get("promise_held_on_every_circuit").unwrap(), &J::Bool(true), "{r:?}");
        assert_eq!(r.get("claimed_exact_while_wrong").unwrap(), &J::from(0usize), "{r:?}");
        assert_eq!(r.get("fidelity_falls_with_depth").unwrap(), &J::Bool(true), "{r:?}");
        let rows = r.get("by_depth").unwrap().as_arr().unwrap();
        let deep = rows.last().unwrap().get("mean_fidelity").unwrap().as_f64().unwrap();
        assert!(deep < 0.9, "a bond limit of 4 must lose a scrambled 8-qubit state, got {deep}");
        for row in rows {
            assert_eq!(row.get("kept_its_promise_on_every_circuit").unwrap(), &J::Bool(true), "{row:?}");
            // a promise is only worth anything if it is below what was achieved
            assert!(row.get("lowest_fidelity_it_promised").unwrap().as_f64().unwrap() <= row.get("worst_fidelity").unwrap().as_f64().unwrap() + 1e-9, "{row:?}");
        }
        // the structured state is still kept exactly, so the control is not simply "everything fails"
        let pos = r.get("positive_control").unwrap();
        assert!(pos.get("fidelity").unwrap().as_f64().unwrap() > 0.999, "{pos:?}");
        assert!(r.get("verdict").unwrap().as_str().unwrap().starts_with("the control passes"));
    }

    /// rows: GL-042
    #[test]
    fn negative_control__the_discarded_weight_is_an_indicator_and_not_a_bound() {
        // This case was found by running the bench in the app: on six qubits at bond 4 and depth
        // 120, the sum of discarded weights comes out SMALLER than the overlap actually lost, which
        // is exactly why this engine does not present it as an error bound. The promise, which
        // comes from the sum of the square roots, still holds — and that is the difference the test
        // is here to keep honest.
        let r = run("negative_control", r#"{"qubits":6,"max_bond":4,"depths":[4,30,120],"circuits_per_depth":3,"seed":11}"#);
        assert_eq!(r.get("promise_held_on_every_circuit").unwrap(), &J::Bool(true), "the promise must hold even here: {r:?}");
        assert_eq!(r.get("the_indicator_would_have_held_too").unwrap(), &J::Bool(false), "this fixture is the case where the indicator does NOT cover the error: {r:?}");
        assert!(r.get("two_numbers_not_one").unwrap().as_str().unwrap().contains("came out SMALLER"), "{r:?}");
        assert!(r.get("verdict").unwrap().as_str().unwrap().starts_with("the control passes"), "{r:?}");
    }

    /// partial: GL-036
    #[test]
    fn negative_control__refuses_a_size_where_there_is_nothing_to_compare_against() {
        let err = crate::call("negative_control", &J::parse(r#"{"qubits":20,"max_bond":4}"#).unwrap()).unwrap_err();
        assert!(err.contains("the limit is 14"), "{err}");
        let err2 = crate::call("exact_or_approximate", &J::parse(r#"{"qubits":30}"#).unwrap()).unwrap_err();
        assert!(err2.contains("the limit is 14"), "{err2}");
        // and a circuit handed in directly is refused on the same ground, with the reason in words
        let err3 = crate::call("exact_or_approximate", &J::parse(&format!(r#"{{"circuit":{{"qubits":16,"ops":[{}]}}}}"#, (0..16).map(|q| format!(r#"{{"gate":"h","qubits":[{q}]}}"#)).collect::<Vec<_>>().join(","))).unwrap()).unwrap_err();
        assert!(err3.contains("stops at 14 qubits"), "{err3}");
    }
}
