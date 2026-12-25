//! Choosing where to run: which of your machines can take this circuit, inside the budget you set.
//!
//! This does not invent a provider list, a price or a queue. You pass the machines you have access
//! to, and the tariffs you were given; each one is checked against the circuit by the same
//! capability rules used elsewhere (`capability_check`) and priced by the same tariff rules
//! (`cost_preflight`). A machine with no tariff of yours is reported as "price unknown" and is only
//! chosen if you say that is acceptable.
//!
//! What comes back: every machine with a yes or no and the reasons, the one that was chosen, the
//! rule that chose it, and what it would cost if you supplied the numbers to say so.
use crate::json::{J, R};
use crate::{obj, Op};

fn device_of(d: &J) -> J {
    // the shape capability_check wants, taken from whatever the caller called things
    let mut out = vec![];
    for (from, to) in [("qubits", "qubits"), ("basis_gates", "basis_gates"), ("basis", "basis_gates"),
                       ("feed_forward", "feed_forward"), ("mid_circuit_measurement", "mid_circuit_measurement"),
                       ("calibrated_at", "calibrated_at"), ("coupling", "coupling")] {
        if let Some(v) = d.get(from) { out.push((to.to_string(), v.clone())); }
    }
    J::Obj(out)
}

fn backend_choice(a: &J) -> R {
    let circuit = a.get("circuit").ok_or("give a circuit")?.clone();
    let devices = a.arr("devices")?;
    if devices.is_empty() { return Err("give at least one machine under \"devices\"".into()); }
    let shots = a.u_max("shots", 1024, 1 << 24)?;
    let budget = a.get("budget").cloned().unwrap_or(J::Obj(vec![]));
    let max_spend = budget.f("max_spend").ok();
    let max_queue = budget.f("max_queue_minutes").ok();
    let max_stale_hours = budget.f("max_calibration_age_hours").ok();
    let allow_unpriced = budget.b_or("allow_machines_without_a_price", true);
    let prefer = a.s_or("prefer", "cheapest").to_string();
    let now = a.f_or("now_epoch_seconds", 0.0)?;
    let today = a.s_or("today", "").to_string();

    // one quote table for every machine that has a tariff of yours
    let tariffs: Vec<J> = a.get("tariffs").and_then(J::as_arr).map(|v| v.to_vec()).unwrap_or_default();
    let quotes: Vec<J> = if tariffs.is_empty() { vec![] } else {
        let mut args = vec![("shots".to_string(), J::from(shots as f64)), ("tariffs".to_string(), J::Arr(tariffs.clone()))];
        if !today.is_empty() { args.push(("today".to_string(), J::from(today.as_str()))); }
        if let Some(cap) = max_spend { args.push(("spend_cap".to_string(), J::from(cap))); }
        let priced = crate::call("cost_preflight", &J::Obj(args))?;
        priced.get("quotes").and_then(J::as_arr).map(|v| v.to_vec()).unwrap_or_default()
    };
    let quote_for = |name: &str| quotes.iter().find(|q| q.s("device").map(|d| d == name).unwrap_or(false)).cloned();

    let mut considered = Vec::new();
    for d in devices {
        let name = d.s("name").or_else(|_| d.s("device")).unwrap_or("unnamed").to_string();
        let mut why_not: Vec<J> = Vec::new();

        // 1. can it take the circuit at all?
        let mut check_args = vec![("device".to_string(), device_of(d)), ("circuit".to_string(), circuit.clone())];
        if now > 0.0 { check_args.push(("now_epoch_seconds".to_string(), J::from(now))); }
        let check = crate::call("capability_check", &J::Obj(check_args))?;
        let accepted = check.b_or("accepted", false);
        if !accepted {
            for b in check.get("blockers").and_then(J::as_arr).unwrap_or(&[]) {
                if let J::Str(s) = b { why_not.push(J::from(s.as_str())); }
            }
        }
        let age = check.f("calibration_age_hours").ok();
        if let (Some(limit), Some(age)) = (max_stale_hours, age) {
            if age > limit { why_not.push(J::from(format!("its calibration is {age:.0} hours old and you allow at most {limit:.0}"))); }
        }

        // 2. does it fit the money and the wait?
        let quote = quote_for(&name);
        let amount = quote.as_ref().and_then(|q| q.f("amount").ok());
        let queue = quote.as_ref().and_then(|q| q.f("queue_minutes").ok()).or_else(|| d.f("queue_minutes").ok());
        match (amount, max_spend) {
            (Some(x), Some(cap)) if x > cap => why_not.push(J::from(format!("the estimate is {x:.2} and your cap is {cap:.2}"))),
            (None, Some(_)) if !allow_unpriced => why_not.push(J::from("you gave no tariff for this machine, and you asked not to use machines without a price")),
            _ => {}
        }
        if let (Some(q), Some(limit)) = (queue, max_queue) {
            if q > limit { why_not.push(J::from(format!("the queue is {q:.0} minutes and you allow at most {limit:.0}"))); }
        }
        if quote.as_ref().map(|q| q.b_or("stale", false)).unwrap_or(false) {
            why_not.push(J::from("the tariff you gave for this machine is older than the window cost_preflight accepts"));
        }

        considered.push(obj! {
            "name" => name.as_str(),
            "usable" => why_not.is_empty(),
            "why_not" => J::Arr(why_not),
            "qubits" => d.f_or("qubits", 0.0)?,
            "gates_to_translate" => check.get("gates_to_translate").cloned().unwrap_or(J::Arr(vec![])),
            "calibration_age_hours" => age.map(J::from).unwrap_or(J::Null),
            "estimate" => amount.map(J::from).unwrap_or(J::Null),
            "estimate_currency" => quote.as_ref().and_then(|q| q.s("currency").ok().map(J::from)).unwrap_or(J::Null),
            "queue_minutes" => queue.map(J::from).unwrap_or(J::Null),
            "price_known" => amount.is_some(),
        });
    }

    // 3. choose, by the rule the caller asked for
    let usable: Vec<&J> = considered.iter().filter(|c| c.b_or("usable", false)).collect();
    let pick = match prefer.as_str() {
        "cheapest" => usable.iter().filter(|c| c.b_or("price_known", false))
            .min_by(|x, y| x.f("estimate").unwrap_or(f64::MAX).partial_cmp(&y.f("estimate").unwrap_or(f64::MAX)).unwrap())
            .or_else(|| usable.first()).copied(),
        "fastest" => usable.iter()
            .min_by(|x, y| x.f("queue_minutes").unwrap_or(f64::MAX).partial_cmp(&y.f("queue_minutes").unwrap_or(f64::MAX)).unwrap())
            .or_else(|| usable.first()).copied(),
        "fewest_translations" => usable.iter()
            .min_by_key(|c| c.get("gates_to_translate").and_then(J::as_arr).map(|v| v.len()).unwrap_or(usize::MAX))
            .copied(),
        "most_qubits" => usable.iter()
            .max_by(|x, y| x.f_or("qubits", 0.0).unwrap_or(0.0).partial_cmp(&y.f_or("qubits", 0.0).unwrap_or(0.0)).unwrap())
            .copied(),
        other => return Err(format!("\"{other}\" is not a rule this knows: cheapest, fastest, fewest_translations or most_qubits")),
    };

    let why = match prefer.as_str() {
        "cheapest" => "the lowest estimate from the tariffs you gave; a machine with no tariff was only considered if nothing priced was usable",
        "fastest" => "the shortest queue you reported; a machine with no queue figure counts as unknown and comes last",
        "fewest_translations" => "the fewest gates that have to be rewritten for its basis",
        _ => "the most qubits among the usable machines",
    };

    Ok(obj! {
        "circuit_qubits" => circuit.f_or("qubits", 0.0)?,
        "shots" => shots as f64,
        "machines_considered" => considered.len() as f64,
        "usable" => usable.len() as f64,
        "considered" => J::Arr(considered.clone()),
        "chosen" => pick.cloned().unwrap_or(J::Null),
        "chosen_by" => why,
        "refused" => J::Arr(considered.iter().filter(|c| !c.b_or("usable", false)).cloned().collect()),
        "honesty" => "Nothing was submitted and nothing was billed. Prices and queues are the ones you supplied; a machine without a tariff of yours is reported as price unknown, never guessed.",
    })
}

pub const OPS: &[Op] = &[
    Op { name: "backend_choice", group: "Execution",
        summary: "Choose where to run from the machines you have, inside the budget you set: capability, calibration age, your tariffs and your queue limits, with the reason for every refusal",
        run: backend_choice,
        ids: "COM-008 V2-158",
        partial: "GL-023 GL-025 CMP-047",
        example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]},"shots":2000,"prefer":"cheapest","today":"2026-01-20","devices":[{"name":"sim-A","qubits":5,"basis":["rz","sx","cx"],"calibrated_at":1799990000},{"name":"sim-B","qubits":2,"basis":["rz","sx","cx"],"calibrated_at":1799990000}],"tariffs":[{"provider":"example","device":"sim-A","per_shot":0.001,"per_task":0.2,"read":"2026-01-02","source":"your contract","queue_minutes":4}],"budget":{"max_spend":10}}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { match call("backend_choice", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("backend_choice refused: {e}") } }

    const DEVICES: &str = r#"[
        {"name":"small","qubits":2,"basis":["rz","sx","cx"],"calibrated_at":1799990000},
        {"name":"big","qubits":20,"basis":["rz","sx","cx"],"calibrated_at":1799990000},
        {"name":"stale","qubits":20,"basis":["rz","sx","cx"],"calibrated_at":1700000000}
    ]"#;
    const CIRCUIT: &str = r#"{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]}"#;

    /// rows: COM-008
    #[test]
    fn backend_choice__refuses_machines_that_cannot_take_the_circuit_and_says_why() {
        let r = run(&format!(r#"{{"circuit":{CIRCUIT},"shots":1000,"now_epoch_seconds":1800000000,"devices":{DEVICES},"prefer":"most_qubits"}}"#));
        let by = |name: &str| r.arr("considered").unwrap().iter().find(|c| c.s("name").unwrap() == name).unwrap().clone();
        let small = by("small");
        assert!(!small.b_or("usable", true), "two qubits cannot take a three-qubit circuit: {small}");
        assert!(small.arr("why_not").unwrap().iter().any(|w| w.as_str().unwrap_or("").contains("qubit")), "{small}");
        let stale = by("stale");
        assert!(!stale.b_or("usable", true), "a year-old calibration should be refused: {stale}");
        let big = by("big");
        assert!(big.b_or("usable", false), "{big}");
        assert_eq!(r.get("chosen").unwrap().s("name").unwrap(), "big");
        assert_eq!(r.f("usable").unwrap(), 1.0);
        // the gate that has to be rewritten is named, not hidden
        assert!(big.arr("gates_to_translate").unwrap().iter().any(|g| g.as_str() == Some("h")), "{big}");
    }

    /// rows: V2-158
    #[test]
    fn backend_choice__keeps_to_the_budget_and_never_invents_a_price() {
        let args = format!(r#"{{"circuit":{CIRCUIT},"shots":2000,"today":"2026-01-20","now_epoch_seconds":1800000000,
            "devices":[{{"name":"cheap","qubits":20,"basis":["rz","sx","cx"],"calibrated_at":1799990000}},
                       {{"name":"dear","qubits":20,"basis":["rz","sx","cx"],"calibrated_at":1799990000}},
                       {{"name":"unpriced","qubits":20,"basis":["rz","sx","cx"],"calibrated_at":1799990000}}],
            "tariffs":[{{"provider":"p","device":"cheap","per_shot":0.001,"per_task":0.2,"read":"2026-01-02","source":"contract","queue_minutes":4}},
                       {{"provider":"p","device":"dear","per_shot":0.05,"per_task":1.0,"read":"2026-01-02","source":"contract","queue_minutes":1}}],
            "budget":{{"max_spend":10}},"prefer":"cheapest"}}"#);
        let r = run(&args);
        let by = |name: &str| r.arr("considered").unwrap().iter().find(|c| c.s("name").unwrap() == name).unwrap().clone();
        assert_eq!(r.get("chosen").unwrap().s("name").unwrap(), "cheap");
        assert!((by("cheap").f("estimate").unwrap() - 2.2).abs() < 1e-9, "{}", by("cheap"));
        let dear = by("dear");
        assert!(!dear.b_or("usable", true), "101 is over a cap of 10: {dear}");
        assert!(dear.arr("why_not").unwrap().iter().any(|w| w.as_str().unwrap_or("").contains("cap")), "{dear}");
        let unpriced = by("unpriced");
        assert!(matches!(unpriced.get("estimate"), Some(J::Null) | None), "a machine with no tariff must have no price: {unpriced}");
        assert!(!unpriced.b_or("price_known", true));
        assert!(unpriced.b_or("usable", false), "by default an unpriced machine may still be used: {unpriced}");
        // and when the caller says no unpriced machines, it is refused with that reason
        let strict = run(&args.replace(r#""max_spend":10"#, r#""max_spend":10,"allow_machines_without_a_price":false"#));
        let u2 = strict.arr("considered").unwrap().iter().find(|c| c.s("name").unwrap() == "unpriced").unwrap().clone();
        assert!(!u2.b_or("usable", true), "{u2}");
        assert!(r.s("honesty").unwrap().contains("never guessed"));
    }

    /// partial: GL-025
    #[test]
    fn backend_choice__chooses_by_the_rule_it_was_given() {
        let args = format!(r#"{{"circuit":{CIRCUIT},"shots":1000,"today":"2026-01-20","now_epoch_seconds":1800000000,
            "devices":[{{"name":"slow-cheap","qubits":20,"basis":["rz","sx","cx"],"calibrated_at":1799990000,"queue_minutes":90}},
                       {{"name":"quick-dear","qubits":20,"basis":["h","cx"],"calibrated_at":1799990000,"queue_minutes":2}}],
            "tariffs":[{{"provider":"p","device":"slow-cheap","per_shot":0.0001,"read":"2026-01-02","source":"contract","queue_minutes":90}},
                       {{"provider":"p","device":"quick-dear","per_shot":0.002,"read":"2026-01-02","source":"contract","queue_minutes":2}}]}}"#);
        assert_eq!(run(&args).get("chosen").unwrap().s("name").unwrap(), "slow-cheap");
        let fast = run(&args.replace(r#""shots":1000"#, r#""shots":1000,"prefer":"fastest""#));
        assert_eq!(fast.get("chosen").unwrap().s("name").unwrap(), "quick-dear");
        assert!(fast.s("chosen_by").unwrap().contains("queue"));
        let fewest = run(&args.replace(r#""shots":1000"#, r#""shots":1000,"prefer":"fewest_translations""#));
        assert_eq!(fewest.get("chosen").unwrap().s("name").unwrap(), "quick-dear", "its basis already has h and cx: {fewest}");
        assert!(call("backend_choice", &J::parse(&args.replace(r#""shots":1000"#, r#""shots":1000,"prefer":"whatever""#)).unwrap()).is_err());
    }
}
