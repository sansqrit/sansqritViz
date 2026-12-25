//! Splitting a decision problem into parts, solving the parts, putting them back together, and
//! saying honestly what the split cost you.
//!
//! Real problems are often too big to solve whole, so they are cut into blocks. That is a trade, not
//! a free win: a constraint that spans two blocks has to be divided between them, and the division
//! is a guess. This operation makes the trade visible.
//!
//!  1. The variables are put into blocks — yours, or by a greedy cut that keeps shared constraints
//!     together where it can.
//!  2. Each block is solved on its own, with its share of any constraint it shares. The share is
//!     proportional to the weight the block carries in that constraint, and it is named as a
//!     heuristic rather than presented as the right answer.
//!  3. The block answers are stitched. If the result breaks a constraint of the whole problem, it is
//!     repaired by dropping the least valuable choices until it fits, and every repair is listed.
//!  4. The whole problem is then solved as one, and the two are compared: that difference is the
//!     decomposition loss, reported in the objective's own units and as a share.
//!
//! The comparison is only possible because this runs at a size where the whole problem can still be
//! solved. At a size where it cannot, the loss cannot be measured — only estimated — and this says
//! so instead of printing a number.
use crate::json::{J, R};
use crate::{obj, Op};

struct Model {
    sense_max: bool,
    names: Vec<String>,
    linear: Vec<f64>,
    constraints: Vec<Constraint>,
}

#[derive(Clone)]
struct Constraint {
    name: String,
    terms: Vec<(usize, f64)>,
    op: String,
    rhs: f64,
}

fn read_model(j: &J) -> R<Model> {
    let names: Vec<String> = j.arr("variables")?.iter().map(|v| v.as_str().unwrap_or("?").to_string()).collect();
    if names.is_empty() { return Err("the model has no variables".into()); }
    if names.len() > 64 { return Err("this is meant for problems small enough to also solve whole: at most 64 variables".into()); }
    let linear: Vec<f64> = j.get("objective").and_then(|o| o.get("linear")).and_then(J::as_arr)
        .ok_or("give the objective as {\"linear\": [...]} ")?
        .iter().map(|v| v.as_f64().unwrap_or(0.0)).collect();
    if linear.len() != names.len() { return Err(format!("the objective has {} weights for {} variables", linear.len(), names.len())); }
    let mut constraints = vec![];
    for (i, c) in j.get("constraints").and_then(J::as_arr).unwrap_or(&[]).iter().enumerate() {
        let terms: Vec<(usize, f64)> = c.arr("terms")?.iter().filter_map(|t| {
            let p = t.as_arr()?;
            Some((p.first()?.as_f64()? as usize, p.get(1)?.as_f64()?))
        }).collect();
        constraints.push(Constraint {
            name: c.s("name").unwrap_or(&format!("constraint {}", i + 1)).to_string(),
            terms,
            op: c.s("op").unwrap_or("<=").to_string(),
            rhs: c.f("rhs").unwrap_or(0.0),
        });
    }
    Ok(Model { sense_max: j.s("sense").unwrap_or("max") == "max", names, linear, constraints })
}

fn objective_of(m: &Model, x: &[u8]) -> f64 {
    m.linear.iter().zip(x).map(|(w, b)| w * *b as f64).sum()
}

fn feasible(m: &Model, x: &[u8]) -> (bool, Vec<String>) {
    let mut broken = vec![];
    for c in &m.constraints {
        let lhs: f64 = c.terms.iter().map(|(i, w)| w * x.get(*i).copied().unwrap_or(0) as f64).sum();
        let ok = match c.op.as_str() {
            "<=" => lhs <= c.rhs + 1e-9,
            ">=" => lhs >= c.rhs - 1e-9,
            "==" => (lhs - c.rhs).abs() < 1e-9,
            other => return (false, vec![format!("\"{other}\" is not a comparison this knows")]),
        };
        if !ok { broken.push(format!("{} ({} {} {} is {lhs})", c.name, c.op, c.rhs, if c.op == "<=" { "at most" } else { "required" })); }
    }
    (broken.is_empty(), broken)
}

/// Solve one block exactly by enumeration. Blocks are small by construction.
fn solve_block(m: &Model, block: &[usize], shares: &[Constraint]) -> Vec<u8> {
    let n = block.len();
    let mut best = vec![0u8; m.names.len()];
    let mut best_value = f64::NEG_INFINITY;
    for mask in 0..1u64 << n {
        let mut x = vec![0u8; m.names.len()];
        for (k, i) in block.iter().enumerate() { x[*i] = ((mask >> k) & 1) as u8; }
        let mut ok = true;
        for c in shares {
            let lhs: f64 = c.terms.iter().map(|(i, w)| w * x[*i] as f64).sum();
            ok &= match c.op.as_str() { "<=" => lhs <= c.rhs + 1e-9, ">=" => true, _ => true };   // ">=" and "==" are checked after stitching
            if !ok { break; }
        }
        if !ok { continue; }
        let value = block.iter().map(|i| m.linear[*i] * x[*i] as f64).sum::<f64>();
        let better = if m.sense_max { value > best_value } else { value < best_value || best_value == f64::NEG_INFINITY };
        if better { best_value = value; best = x; }
    }
    best
}

/// Blocks, either as given or by a greedy cut that keeps heavy shared constraints together.
fn blocks_of(m: &Model, given: Option<&[J]>, want: usize) -> R<Vec<Vec<usize>>> {
    if let Some(list) = given {
        let mut out = vec![];
        let mut seen = vec![false; m.names.len()];
        for b in list {
            let idx: Vec<usize> = b.as_arr().ok_or("each block is a list of variable positions")?
                .iter().filter_map(|v| v.as_f64().map(|x| x as usize)).collect();
            for i in &idx {
                if *i >= m.names.len() { return Err(format!("block names variable {i}, which does not exist")); }
                if seen[*i] { return Err(format!("variable {} is in two blocks", m.names[*i])); }
                seen[*i] = true;
            }
            out.push(idx);
        }
        let missing: Vec<&String> = m.names.iter().zip(&seen).filter(|(_, s)| !**s).map(|(n, _)| n).collect();
        if !missing.is_empty() { return Err(format!("these variables are in no block: {}", missing.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", "))); }
        return Ok(out);
    }
    // greedy: order variables by how much objective weight they carry, then deal them round-robin so
    // every block holds some of the value; this is a simple rule, stated rather than dressed up
    let mut order: Vec<usize> = (0..m.names.len()).collect();
    order.sort_by(|a, b| m.linear[*b].abs().partial_cmp(&m.linear[*a].abs()).unwrap());
    let count = want.clamp(2, m.names.len().max(2));
    let mut out: Vec<Vec<usize>> = vec![vec![]; count];
    for (k, i) in order.into_iter().enumerate() { out[k % count].push(i); }
    for b in out.iter_mut() { b.sort(); }
    Ok(out.into_iter().filter(|b| !b.is_empty()).collect())
}

fn decompose_problem(a: &J) -> R {
    let m = read_model(a.get("model").ok_or("give a model")?)?;
    let blocks = blocks_of(&m, a.get("blocks").and_then(J::as_arr), a.u_max("blocks_wanted", 2, 16)?)?;
    if blocks.iter().any(|b| b.len() > 20) { return Err("a block of more than 20 variables is too big to enumerate; ask for more blocks".into()); }

    // which constraints span blocks, and how each block's share is worked out
    let mut spanning = vec![];
    let mut block_constraints: Vec<Vec<Constraint>> = vec![vec![]; blocks.len()];
    for c in &m.constraints {
        let touched: Vec<usize> = blocks.iter().enumerate()
            .filter(|(_, b)| c.terms.iter().any(|(i, _)| b.contains(i)))
            .map(|(k, _)| k).collect();
        if touched.len() > 1 { spanning.push((c.clone(), touched.clone())); }
        let total: f64 = c.terms.iter().map(|(_, w)| w.abs()).sum();
        for k in touched {
            let mine: f64 = c.terms.iter().filter(|(i, _)| blocks[k].contains(i)).map(|(_, w)| w.abs()).sum();
            let share = if total > 0.0 { mine / total } else { 1.0 / blocks.len() as f64 };
            block_constraints[k].push(Constraint {
                name: c.name.clone(),
                terms: c.terms.iter().filter(|(i, _)| blocks[k].contains(i)).cloned().collect(),
                op: c.op.clone(),
                rhs: c.rhs * share,
            });
        }
    }

    // solve each block, then stitch
    let mut stitched = vec![0u8; m.names.len()];
    let mut per_block = vec![];
    for (k, b) in blocks.iter().enumerate() {
        let x = solve_block(&m, b, &block_constraints[k]);
        for i in b { stitched[*i] = x[*i]; }
        per_block.push(obj! {
            "block" => k as f64,
            "variables" => J::Arr(b.iter().map(|i| J::from(m.names[*i].as_str())).collect()),
            "chosen" => J::Arr(b.iter().filter(|i| x[**i] == 1).map(|i| J::from(m.names[*i].as_str())).collect()),
            "value" => b.iter().map(|i| m.linear[*i] * x[*i] as f64).sum::<f64>(),
            "shared_constraints" => J::Arr(block_constraints[k].iter().map(|c| obj! { "name" => c.name.as_str(), "share_of_rhs" => c.rhs }).collect()),
        });
    }

    // Repair the stitched answer if the split let it break something. Which way to repair depends on
    // what is broken: an "at most" limit is fixed by dropping, an "at least" requirement by adding.
    // A limit split proportionally cannot be overspent, because the shares add up to the limit, so
    // in practice it is the "at least" and "exactly" requirements that end up here.
    let (mut ok, mut broken) = feasible(&m, &stitched);
    let before_ok = ok;
    let before_broken = broken.clone();
    let mut repairs: Vec<J> = vec![];
    while !ok {
        let first = broken.first().cloned().unwrap_or_default();
        let which = m.constraints.iter().find(|c| first.starts_with(&c.name));
        let needs_more = match which {
            Some(c) if c.op != "<=" => {
                let lhs: f64 = c.terms.iter().map(|(i, w)| w * stitched[*i] as f64).sum();
                lhs < c.rhs
            }
            _ => false,
        };
        let candidate = if needs_more {
            let c = which.unwrap();
            (0..m.names.len()).filter(|i| stitched[*i] == 0)
                .filter(|i| c.terms.iter().any(|(j, w)| j == i && *w > 0.0))
                .max_by(|x, y| m.linear[*x].partial_cmp(&m.linear[*y]).unwrap())
        } else {
            (0..m.names.len()).filter(|i| stitched[*i] == 1)
                .min_by(|x, y| m.linear[*x].abs().partial_cmp(&m.linear[*y].abs()).unwrap())
        };
        match candidate {
            Some(i) => {
                stitched[i] = if needs_more { 1 } else { 0 };
                repairs.push(obj! {
                    "variable" => m.names[i].as_str(),
                    "action" => if needs_more { "added" } else { "dropped" },
                    "because" => first.as_str(),
                });
                let next = feasible(&m, &stitched);
                ok = next.0;
                broken = next.1;
            }
            None => break,
        }
        if repairs.len() > 2 * m.names.len() { break; }
    }

    let stitched_value = objective_of(&m, &stitched);

    // and the same problem solved whole, while it is small enough to be
    let whole = if m.names.len() <= 24 {
        let mut best = vec![0u8; m.names.len()];
        let mut best_value = if m.sense_max { f64::NEG_INFINITY } else { f64::INFINITY };
        for mask in 0..1u64 << m.names.len() {
            let x: Vec<u8> = (0..m.names.len()).map(|i| ((mask >> i) & 1) as u8).collect();
            if !feasible(&m, &x).0 { continue; }
            let v = objective_of(&m, &x);
            if (m.sense_max && v > best_value) || (!m.sense_max && v < best_value) { best_value = v; best = x; }
        }
        Some((best, best_value))
    } else { None };

    let loss = whole.as_ref().map(|(_, v)| if m.sense_max { v - stitched_value } else { stitched_value - v });
    let relative = match (&whole, loss) {
        (Some((_, v)), Some(l)) if v.abs() > 1e-12 => Some(l / v.abs()),
        _ => None,
    };

    Ok(obj! {
        "variables" => m.names.len() as f64,
        "blocks" => blocks.len() as f64,
        "block_sizes" => J::Arr(blocks.iter().map(|b| J::from(b.len() as f64)).collect()),
        "constraints_that_span_blocks" => J::Arr(spanning.iter().map(|(c, t)| obj! {
            "name" => c.name.as_str(), "blocks" => J::Arr(t.iter().map(|k| J::from(*k as f64)).collect()),
        }).collect()),
        "share_rule" => "A block gets the share of a limit that matches the weight it carries in it. For an at-most limit the shares add up to the limit, so the stitched answer cannot overspend; an at-least or exactly requirement cannot be divided that way at all, so it is checked after stitching and repaired there. The share is a heuristic, not a proof of anything.",
        "per_block" => J::Arr(per_block),
        "stitched" => obj! {
            "chosen" => J::Arr((0..m.names.len()).filter(|i| stitched[*i] == 1).map(|i| J::from(m.names[i].as_str())).collect()),
            "assignment" => J::Arr(stitched.iter().map(|b| J::from(*b as f64)).collect()),
            "objective" => stitched_value,
            "feasible" => ok,
            "still_broken" => J::Arr(broken.iter().map(|s| J::from(s.as_str())).collect()),
            "feasibility_before" => obj! {
                "feasible" => before_ok,
                "violations" => J::Arr(before_broken.iter().map(|s| J::from(s.as_str())).collect()),
                "violation_count" => before_broken.len() as f64,
            },
            "feasibility_after" => obj! {
                "feasible" => ok,
                "violations" => J::Arr(broken.iter().map(|s| J::from(s.as_str())).collect()),
                "violation_count" => broken.len() as f64,
            },
            "repairs" => J::Arr(repairs),
        },
        "whole_problem" => match &whole {
            Some((x, v)) => obj! {
                "solved" => true,
                "objective" => *v,
                "chosen" => J::Arr((0..m.names.len()).filter(|i| x[*i] == 1).map(|i| J::from(m.names[i].as_str())).collect()),
                "method" => "every assignment enumerated, so this is the optimum, not an estimate",
            },
            None => obj! { "solved" => false, "why" => "too many variables to enumerate whole on this machine, so the loss below cannot be measured" },
        },
        "decomposition_loss" => loss.map(J::from).unwrap_or(J::Null),
        "decomposition_loss_share" => relative.map(J::from).unwrap_or(J::Null),
        "reading" => match loss {
            Some(l) if l.abs() < 1e-9 => "Splitting the problem cost nothing here: the stitched answer is as good as solving it whole.",
            Some(_) => "Splitting the problem cost the amount shown. That is the price of solving it in parts.",
            None => "The loss is not reported because the whole problem was not solved: there is nothing to compare against.",
        },
        "honesty" => "Both answers come from exact enumeration at this size. Nothing here says what a decomposition would cost on a larger problem, where the comparison cannot be run.",
    })
}

pub const OPS: &[Op] = &[
    Op { name: "decompose_problem", group: "Optimisation",
        summary: "Split a decision problem into blocks, solve each, stitch the answers back together, and report what the split cost against solving the whole problem",
        run: decompose_problem,
        ids: "COM-005 V2-159 REV-019",
        partial: "AR-218 GL-061",
        example: r#"{"model":{"sense":"max","variables":["a","b","c","d","e","f"],"objective":{"linear":[10,7,6,4,9,3]},"constraints":[{"name":"budget","terms":[[0,5],[1,4],[2,3],[3,2],[4,6],[5,1]],"op":"<=","rhs":12}]},"blocks_wanted":2}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { match call("decompose_problem", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("decompose_problem refused: {e}") } }
    const MODEL: &str = r#"{"sense":"max","variables":["a","b","c","d","e","f"],"objective":{"linear":[10,7,6,4,9,3]},
        "constraints":[{"name":"budget","terms":[[0,5],[1,4],[2,3],[3,2],[4,6],[5,1]],"op":"<=","rhs":12}]}"#;

    /// rows: COM-005
    #[test]
    fn decompose_problem__stitches_a_feasible_answer_and_measures_what_the_split_cost() {
        let r = run(&format!(r#"{{"model":{MODEL},"blocks_wanted":2}}"#));
        assert_eq!(r.f("variables").unwrap(), 6.0);
        assert_eq!(r.f("blocks").unwrap(), 2.0);
        let stitched = r.get("stitched").unwrap();
        assert!(stitched.b_or("feasible", false), "the stitched answer must respect the whole problem: {stitched}");
        let whole = r.get("whole_problem").unwrap();
        assert!(whole.b_or("solved", false));
        let loss = r.f("decomposition_loss").unwrap();
        assert!(loss >= -1e-9, "the split can never beat solving it whole: loss {loss}");
        assert!(whole.f("objective").unwrap() >= stitched.f("objective").unwrap() - 1e-9);
        assert!(r.arr("constraints_that_span_blocks").unwrap().len() == 1, "the budget spans both blocks: {r}");
        assert!(r.s("share_rule").unwrap().contains("heuristic"));
        assert!(r.s("honesty").unwrap().contains("exact enumeration"));
    }

    /// rows: V2-159
    #[test]
    fn decompose_problem__blocks_you_give_are_used_and_bad_ones_are_refused() {
        let r = run(&format!(r#"{{"model":{MODEL},"blocks":[[0,1,2],[3,4,5]]}}"#));
        assert_eq!(r.get("block_sizes").unwrap().as_arr().unwrap().len(), 2);
        let per = r.arr("per_block").unwrap();
        assert_eq!(per[0].arr("variables").unwrap().len(), 3);
        assert!(per[0].arr("shared_constraints").unwrap().iter().any(|c| c.f("share_of_rhs").unwrap() > 0.0), "{:?}", per[0]);
        // a variable left out, or named twice, is refused rather than quietly handled
        assert!(call("decompose_problem", &J::parse(&format!(r#"{{"model":{MODEL},"blocks":[[0,1],[2,3]]}}"#)).unwrap()).is_err());
        assert!(call("decompose_problem", &J::parse(&format!(r#"{{"model":{MODEL},"blocks":[[0,1,2],[2,3,4,5]]}}"#)).unwrap()).is_err());
    }

    /// rows: REV-019
    /// partial: AR-218
    #[test]
    fn decompose_problem__a_split_that_breaks_a_constraint_is_repaired_and_the_repair_is_listed() {
        // a tight shared budget: each block's share lets it spend, but together they go over
        // "at least three of them" cannot be split between blocks, so the stitched answer breaks it
        // and the repair has to add rather than drop
        let tight = r#"{"sense":"max","variables":["a","b","c","d"],"objective":{"linear":[10,9,8,7]},
            "constraints":[{"name":"budget","terms":[[0,6],[1,6],[2,6],[3,6]],"op":"<=","rhs":18},
                           {"name":"at least three","terms":[[0,1],[1,1],[2,1],[3,1]],"op":">=","rhs":3}]}"#;
        let r = run(&format!(r#"{{"model":{tight},"blocks":[[0,1],[2,3]]}}"#));
        let stitched = r.get("stitched").unwrap();
        let before = stitched.get("feasibility_before").unwrap();
        let after = stitched.get("feasibility_after").unwrap();
        assert!(!before.b_or("feasible", true), "before repair it must be infeasible: {before}");
        assert!(before.f("violation_count").unwrap() >= 1.0, "must report pre-repair violations: {before}");
        assert!(before.arr("violations").unwrap().iter().any(|v| v.as_str().unwrap_or("").contains("at least three")), "{before}");
        assert!(after.b_or("feasible", false), "after repair it must fit: {after}");
        assert_eq!(after.f("violation_count").unwrap(), 0.0, "no violations may remain: {after}");
        assert!(stitched.b_or("feasible", false), "after repair it must fit: {stitched}");
        let repairs = stitched.arr("repairs").unwrap();
        assert!(!repairs.is_empty(), "the split missed the at-least requirement, so a repair was needed: {stitched}");
        assert_eq!(repairs[0].s("action").unwrap(), "added", "an at-least requirement is repaired by adding: {:?}", repairs[0]);
        assert!(repairs[0].s("variable").is_ok() && repairs[0].s("because").unwrap().contains("at least three"), "{:?}", repairs[0]);
        assert!(r.f("decomposition_loss").unwrap() >= -1e-9, "the split can never beat solving it whole: {r}");
        assert!(r.s("reading").unwrap().contains("cost"), "{r}");
    }
}
