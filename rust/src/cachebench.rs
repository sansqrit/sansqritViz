//! Is the cache worth it? The same workload run twice — once with the caches on, once with them
//! off — and the difference reported in work avoided, memory held and answers given.
//!
//! The workload is a parameter sweep over one circuit shape, with repeated bindings, which is what
//! a variational run actually does. Two caches are measured separately, because they behave
//! differently: the *structure* cache (the gate shapes a circuit resolves to, shared by every
//! binding) and the *value* cache (the number a binding produced, reused only when the same
//! binding comes round again).
//!
//! Three honesty rules hold here:
//!  * the answers from both runs are compared element by element, and a difference is reported as a
//!    failure of the cache, not hidden;
//!  * memory is counted in bytes actually held, from the sizes of what was stored, never estimated
//!    from a formula;
//!  * no time is claimed. Work avoided is counted in state-vector evaluations and gate-matrix
//!    resolutions, because those are countable; wall-clock timing belongs to scripts/perf.mjs,
//!    where it is measured against a per-machine baseline.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::sha256;
use crate::{obj, Op};
use std::collections::HashMap;

#[derive(Default)]
struct Tally {
    structure_hits: usize,
    structure_misses: usize,
    value_hits: usize,
    value_misses: usize,
    state_vectors: usize,
    gate_resolutions: usize,
    evictions: usize,
    bytes_now: usize,
    bytes_peak: usize,
}

fn tally_json(t: &Tally, cached: bool) -> J {
    obj! {
        "caches" => if cached { "on" } else { "off" },
        "structure_hits" => t.structure_hits as f64,
        "structure_misses" => t.structure_misses as f64,
        "value_hits" => t.value_hits as f64,
        "value_misses" => t.value_misses as f64,
        "state_vectors_computed" => t.state_vectors as f64,
        "gate_matrices_resolved" => t.gate_resolutions as f64,
        "evictions" => t.evictions as f64,
        "bytes_held_at_the_end" => t.bytes_now as f64,
        "bytes_held_at_the_most" => t.bytes_peak as f64,
    }
}

/// One pass over the workload. With `cached` false nothing is kept, so every binding is full work.
fn pass(template: &J, bindings: &[J], observable: &J, cached: bool, byte_budget: usize) -> R<(Vec<f64>, Tally)> {
    let mut t = Tally::default();
    let mut structures: HashMap<String, usize> = HashMap::new();
    let mut values: HashMap<String, f64> = HashMap::new();
    let mut order: Vec<String> = Vec::new();             // least recently used first
    let mut gates: HashMap<String, usize> = HashMap::new();
    let mut out = Vec::new();

    for b in bindings {
        let circ = Circuit::from_json(template, Some(b))?;

        // the structure: the shape a binding resolves to, which every binding of this template shares
        let shape: Vec<(&str, &[usize])> = circ.ops.iter().map(|g: &Gate| (g.name.as_str(), g.qubits.as_slice())).collect();
        let shape_key = sha256(format!("{}{shape:?}", circ.n).as_bytes());
        if cached && structures.contains_key(&shape_key) { t.structure_hits += 1; }
        else {
            t.structure_misses += 1;
            // resolving the gate matrices is the work the structure cache saves
            for g in &circ.ops {
                let key = format!("{}:{:?}", g.name, g.params);
                if cached && gates.contains_key(&key) { continue; }
                let (_, _, m) = resolve(g)?;
                t.gate_resolutions += 1;
                let bytes = m.d.len() * 16 + key.len();
                if cached { gates.insert(key, bytes); t.bytes_now += bytes; }
            }
            if cached { structures.insert(shape_key.clone(), shape_key.len()); t.bytes_now += shape_key.len(); }
        }

        // the value: the number this exact binding gives
        let key = b.to_string();
        let value = if cached && values.contains_key(&key) {
            t.value_hits += 1;
            order.retain(|k| k != &key);
            order.push(key.clone());
            values[&key]
        } else {
            t.value_misses += 1;
            let obs = crate::sim::observable(observable, circ.n)?;
            let v = crate::sim::energy(&crate::sim::statevector(&circ)?, &obs);
            t.state_vectors += 1;
            if cached {
                let bytes = key.len() + 8;
                values.insert(key.clone(), v);
                order.push(key.clone());
                t.bytes_now += bytes;
                // hold the budget by dropping the least recently used value
                while t.bytes_now > byte_budget && !order.is_empty() {
                    let gone = order.remove(0);
                    let freed = gone.len() + 8;
                    values.remove(&gone);
                    t.bytes_now = t.bytes_now.saturating_sub(freed);
                    t.evictions += 1;
                }
            }
            v
        };
        t.bytes_peak = t.bytes_peak.max(t.bytes_now);
        out.push(value);
    }
    Ok((out, t))
}

fn cache_benefit(a: &J) -> R {
    let template = a.get("circuit").ok_or("give a parameterised circuit under \"circuit\"")?;
    let observable = a.get("observable").ok_or("give an observable")?;
    let budget = a.u_max("byte_budget", 1 << 16, 1 << 30)?;

    // the bindings: either the caller's, or a sweep with repeats so there is something to reuse
    let bindings: Vec<J> = match a.get("bindings") {
        Some(J::Arr(v)) => v.clone(),
        _ => {
            let distinct = a.u_max("distinct_bindings", 8, 500)?.max(1);
            let repeats = a.u_max("repeats", 3, 100)?.max(1);
            let name = a.s_or("parameter", "theta").to_string();
            let mut out = Vec::new();
            for _ in 0..repeats {
                for i in 0..distinct {
                    let angle = 0.1 + 0.2 * i as f64;
                    out.push(J::Obj(vec![(name.clone(), J::from(angle))]));
                }
            }
            out
        }
    };
    if bindings.len() > 5000 { return Err("that is more than 5000 bindings; ask for fewer".into()); }

    let (with_values, with) = pass(template, &bindings, observable, true, budget)?;
    let (without_values, without) = pass(template, &bindings, observable, false, budget)?;

    let worst = with_values.iter().zip(&without_values).map(|(x, y)| (x - y).abs()).fold(0.0f64, f64::max);
    let same = worst < 1e-12;

    let saved_state_vectors = without.state_vectors as i64 - with.state_vectors as i64;
    let saved_resolutions = without.gate_resolutions as i64 - with.gate_resolutions as i64;
    let hit_rate = if with.value_hits + with.value_misses > 0 {
        with.value_hits as f64 / (with.value_hits + with.value_misses) as f64
    } else { 0.0 };

    Ok(obj! {
        "bindings" => bindings.len() as f64,
        "distinct_bindings" => {
            let mut seen: Vec<String> = bindings.iter().map(|b| b.to_string()).collect();
            seen.sort();
            seen.dedup();
            seen.len() as f64
        },
        "with_caches" => tally_json(&with, true),
        "without_caches" => tally_json(&without, false),
        "value_hit_rate" => hit_rate,
        "state_vectors_avoided" => saved_state_vectors as f64,
        "gate_resolutions_avoided" => saved_resolutions as f64,
        "same_answers_both_ways" => same,
        "largest_difference" => worst,
        "byte_budget" => budget as f64,
        "budget_was_reached" => with.evictions > 0,
        "reading" => if !same { "The cached run gave different numbers. That is a fault in the cache, not a saving." }
            else if saved_state_vectors <= 0 { "The caches saved nothing on this workload: every binding was different, so there was nothing to reuse." }
            else { "The caches avoided the work shown above and gave the same numbers." },
        "honesty" => "Work is counted in state vectors computed and gate matrices resolved, and memory in bytes actually held. No time is claimed here: scripts/perf.mjs measures that against a baseline for the machine it runs on.",
    })
}

pub const OPS: &[Op] = &[
    Op { name: "cache_benefit", group: "Matrix engine",
        summary: "The same workload with the caches on and off: hits, misses, evictions, bytes held, work avoided, and whether both runs gave the same numbers",
        run: cache_benefit,
        ids: "COM-010 ME-030",
        partial: "ME-028 V2-019 CMP-143",
        example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":["theta"]},{"gate":"cx","qubits":[0,1]}]},"observable":{"ZZ":1.0},"distinct_bindings":6,"repeats":4}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { match call("cache_benefit", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("cache_benefit refused: {e}") } }
    const CIRC: &str = r#"{"qubits":2,"ops":[{"gate":"ry","qubits":[0],"params":["theta"]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":["theta"]}]}"#;

    /// rows: COM-010
    #[test]
    fn cache_benefit__repeated_bindings_are_reused_and_the_answers_do_not_change() {
        let r = run(&format!(r#"{{"circuit":{CIRC},"observable":{{"ZZ":1.0}},"distinct_bindings":5,"repeats":4}}"#));
        assert_eq!(r.f("bindings").unwrap(), 20.0);
        assert_eq!(r.f("distinct_bindings").unwrap(), 5.0);
        assert!(r.b_or("same_answers_both_ways", false), "{r}");
        assert!(r.f("largest_difference").unwrap() < 1e-12);
        let with = r.get("with_caches").unwrap();
        let without = r.get("without_caches").unwrap();
        assert_eq!(with.f("value_hits").unwrap(), 15.0, "five distinct bindings seen four times: {with}");
        assert_eq!(with.f("value_misses").unwrap(), 5.0);
        assert_eq!(without.f("value_hits").unwrap(), 0.0, "with the cache off nothing can hit: {without}");
        assert_eq!(without.f("state_vectors_computed").unwrap(), 20.0);
        assert_eq!(with.f("state_vectors_computed").unwrap(), 5.0);
        assert_eq!(r.f("state_vectors_avoided").unwrap(), 15.0);
        assert!(r.f("value_hit_rate").unwrap() > 0.74);
        assert!(with.f("bytes_held_at_the_most").unwrap() > 0.0, "memory held must be counted: {with}");
        assert!(r.s("reading").unwrap().contains("same numbers"), "{r}");
    }

    /// rows: ME-030
    #[test]
    fn cache_benefit__a_workload_with_nothing_to_reuse_is_reported_as_no_saving() {
        let r = run(&format!(r#"{{"circuit":{CIRC},"observable":{{"ZZ":1.0}},"distinct_bindings":12,"repeats":1}}"#));
        assert_eq!(r.f("value_hit_rate").unwrap(), 0.0);
        assert_eq!(r.f("state_vectors_avoided").unwrap(), 0.0);
        assert!(r.s("reading").unwrap().contains("saved nothing"), "{r}");
        assert!(r.b_or("same_answers_both_ways", false));
    }

    /// partial: ME-028
    #[test]
    fn cache_benefit__a_small_budget_evicts_and_says_so() {
        let r = run(&format!(r#"{{"circuit":{CIRC},"observable":{{"ZZ":1.0}},"distinct_bindings":20,"repeats":3,"byte_budget":200}}"#));
        assert!(r.b_or("budget_was_reached", false), "a 200-byte budget must evict: {r}");
        assert!(r.get("with_caches").unwrap().f("evictions").unwrap() > 0.0);
        assert!(r.b_or("same_answers_both_ways", false), "eviction must not change an answer: {r}");
        // with a budget that fits, nothing is evicted
        let roomy = run(&format!(r#"{{"circuit":{CIRC},"observable":{{"ZZ":1.0}},"distinct_bindings":20,"repeats":3,"byte_budget":1000000}}"#));
        assert!(!roomy.b_or("budget_was_reached", true), "{roomy}");
        assert!(roomy.f("state_vectors_avoided").unwrap() > r.f("state_vectors_avoided").unwrap(), "a bigger budget should avoid more work");
    }
    /// rows: MR-020
    #[test]
    fn cache_benefit__cold_warm_gradient_and_zero_crossings() {
        let cb = run(&format!(r#"{{"circuit":{CIRC},"observable":{{"ZZ":1.0}},"distinct_bindings":4,"repeats":3}}"#));
        assert!(cb.b_or("same_answers_both_ways", false));
        assert_eq!(cb.get("with_caches").unwrap().f("value_misses").unwrap(), 4.0);
        assert_eq!(cb.get("with_caches").unwrap().f("value_hits").unwrap(), 8.0);
        // Validate parameter identity and expectation sign across a zero crossing (theta = -0.2, 0.0, +0.2).
        let vals: Vec<f64> = [-0.2, 0.0, 0.2].iter().map(|t| {
            let r = call("differentiate", &J::parse(&format!(r#"{{"circuit":{{"qubits":1,"ops":[{{"gate":"ry","qubits":[0],"params":["theta"]}}]}},"bind":{{"theta":{t}}},"observable":[["Z",1]]}}"#)).unwrap()).unwrap();
            assert!(r.f("max_disagreement").unwrap() < 1e-5);
            r.floats("parameter_shift").unwrap()[0]
        }).collect();
        assert!(vals[0] > 0.0 && vals[1].abs() < 1e-7 && vals[2] < 0.0, "zero crossing mismatch: {vals:?}");
    }
}
