//! Industry benchmarks on synthetic held-out instances. Each case has a domain model with its own
//! constraints, a named classical baseline, and a quantum-route model that is solved by simulation on
//! this computer. Settings are tuned on training instances only. Nothing here ran on quantum hardware.
use crate::json::{J, R};
use crate::num::{c, solve, Mat, Rng};
use crate::opt::{exact, simplex, to_qubo, Model, Qubo};
use crate::{obj, Op};
use std::collections::BTreeMap;
use std::time::Instant;

const LE: u8 = 0;
const GE: u8 = 1;
const EQ: u8 = 2;
type V = Vec<f64>;
fn ri(r: &mut Rng, lo: usize, hi: usize) -> f64 { (lo + r.below(hi - lo + 1)) as f64 }
fn ris(r: &mut Rng, n: usize, lo: usize, hi: usize) -> V { (0..n).map(|_| ri(r, lo, hi)).collect() }
/// Mean with a 95% interval from Student's t.
pub fn interval(v: &[f64]) -> (f64, f64, f64) {
    let n = v.len() as f64;
    if v.is_empty() { return (f64::NAN, f64::NAN, f64::NAN); }
    let m = v.iter().sum::<f64>() / n;
    if v.len() < 2 { return (m, f64::NEG_INFINITY, f64::INFINITY); }
    let sd = (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / (n - 1.0)).sqrt();
    const T: [f64; 10] = [12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];
    let t = T.get(v.len() - 2).copied().unwrap_or(1.96 + 2.4 / (n - 1.0));
    (m, m - t * sd / n.sqrt(), m + t * sd / n.sqrt())
}
fn ci_json(v: &[f64]) -> J { let (m, l, h) = interval(v); obj! {"mean" => m, "interval95" => if l.is_finite() { J::from(vec![l, h]) } else { J::Null }, "instances" => v.len()} }

// ── discrete cases ──────────────────────────────────────────────────────────
struct Inst { m: Model, named: Option<f64> }
fn one_hot(m: &mut Model, name: &str, v: &[usize], sense: u8) { m.con(name, v.iter().map(|i| (*i, 1.0)).collect(), sense, 1.0); }
fn assign(cost: &[V], cap: &[f64], load: &[f64], what: (&str, &str)) -> Model {
    let k = cap.len();
    let mut m = Model::default();
    for (t, r) in cost.iter().enumerate() { for (j, w) in r.iter().enumerate() { m.var(format!("{} {t} → {} {j}", what.0, what.1), *w); } }
    for t in 0..cost.len() { one_hot(&mut m, &format!("{} {t} placed once", what.0), &(0..k).map(|j| t * k + j).collect::<Vec<_>>(), EQ); }
    for j in 0..k { m.con(format!("{} {j} capacity", what.1), (0..cost.len()).map(|t| (t * k + j, load[t])).collect(), LE, cap[j]); }
    m
}
fn pick(n: usize, what: &str, w: &[f64], maximize: bool) -> Model { let mut m = Model { maximize, ..Model::default() }; for i in 0..n { m.var(format!("{what} {i}"), w[i]); } m }
fn cover(r: &mut Rng, sites: usize, areas: usize, budget: f64, reach: f64, cost: Option<&[f64]>, what: (&str, &str)) -> Model {
    let mut m = Model { maximize: true, ..Model::default() };
    let p = |r: &mut Rng| (r.f64(), r.f64());
    let s: Vec<_> = (0..sites).map(|_| p(r)).collect();
    for i in 0..sites { m.var(format!("{} {i}", what.0), cost.map_or(0.0, |c| -c[i])); }
    for a in 0..areas { let q = p(r); let y = m.var(format!("{} {a} covered", what.1), ri(r, 2, 9)); let mut row = vec![(y, 1.0)]; row.extend((0..sites).filter(|i| (s[*i].0 - q.0).hypot(s[*i].1 - q.1) < reach).map(|i| (i, -1.0))); m.con(format!("{} {a} needs a nearby {}", what.1, what.0), row, LE, 0.0); }
    m.con(format!("{} budget", what.0), (0..sites).map(|i| (i, 1.0)).collect(), LE, budget);
    m
}
fn facility(r: &mut Rng, sites: usize, cust: usize, cap: usize, what: (&str, &str)) -> Model {
    let mut m = Model::default();
    for s in 0..sites { let w = ri(r, 6, 14); m.var(format!("open {} {s}", what.0), w); }
    let load = ris(r, cust, 1, 3);
    for q in 0..cust { for s in 0..sites { let w = ri(r, 1, 9) * load[q]; m.var(format!("{} {q} → {} {s}", what.1, what.0), w); } }
    let x = |q: usize, s: usize| sites + q * sites + s;
    for q in 0..cust { one_hot(&mut m, &format!("{} {q} served", what.1), &(0..sites).map(|s| x(q, s)).collect::<Vec<_>>(), EQ); }
    for s in 0..sites { let mut row: Vec<_> = (0..cust).map(|q| (x(q, s), load[q])).collect(); row.push((s, -(cap as f64))); m.con(format!("{} {s} capacity when open", what.0), row, LE, 0.0); }
    m
}
/// Jobs in periods with precedence: x[j][t], each at most (or exactly) once.
fn phased(value: &dyn Fn(usize, usize) -> f64, jobs: usize, periods: usize, cap: f64, load: &[f64], pred: &[(usize, usize)], sense: u8, maximize: bool, what: &str) -> Model {
    let mut m = Model { maximize, ..Model::default() };
    for j in 0..jobs { for t in 0..periods { m.var(format!("{what} {j} in period {t}"), value(j, t)); } }
    for j in 0..jobs { one_hot(&mut m, &format!("{what} {j} once"), &(0..periods).map(|t| j * periods + t).collect::<Vec<_>>(), sense); }
    for t in 0..periods { m.con(format!("period {t} capacity"), (0..jobs).map(|j| (j * periods + t, load[j])).collect(), LE, cap); }
    for &(a, b) in pred { for t in 0..periods { let mut row: Vec<_> = (0..=t).map(|s| (b * periods + s, 1.0)).collect(); row.extend((0..t).map(|s| (a * periods + s, -1.0))); m.con(format!("{what} {a} before {b} by period {t}"), row, LE, 0.0); } }
    m
}
fn permutations(n: usize) -> Vec<Vec<usize>> { if n == 0 { return vec![vec![]]; } let mut o = vec![]; for p in permutations(n - 1) { for k in 0..n { let mut q = p.clone(); q.insert(k, n - 1); o.push(q); } } o }

pub const CASES: &[(&str, &str, &str, &str)] = &[
    ("collateral_allocation", "IND-005", "funding cost", "MILP by branch and bound"), ("settlement_netting", "IND-006", "settled value", "MILP by branch and bound"),
    ("reinsurance_allocation", "IND-011", "premium plus expected retained loss", "stochastic programming, extensive form"), ("trade_execution", "IND-008", "impact plus timing risk", "convex execution schedule (Almgren–Chriss type)"),
    ("treatment_resources", "IND-023", "staffing plus expected waiting", "stochastic programming, extensive form"), ("clinical_sites", "IND-025", "weeks of start-up work", "MILP by branch and bound"),
    ("process_flowsheet", "IND-031", "energy minus yield value", "MINLP by exact enumeration"), ("mine_production", "IND-035", "net present value", "MILP by branch and bound"),
    ("unit_commitment", "IND-037", "generation cost", "MILP by branch and bound"), ("storage_dispatch", "IND-040", "operating cost", "MILP by branch and bound"),
    ("grid_restoration", "IND-041", "weighted outage time", "shortest path over restored-line sets"), ("carbon_capture_network", "IND-044", "network cost", "MILP by branch and bound"),
    ("pipeline_scheduling", "IND-046", "pumping energy cost", "MINLP by exact enumeration"), ("refinery_blending", "IND-048", "margin", "linear program"),
    ("charging_coordination", "IND-052", "peak load", "MILP by branch and bound"), ("cargo_loading", "IND-054", "payload", "MILP by branch and bound"),
    ("crew_pairing", "IND-057", "crew cost", "column generation bound"), ("lot_sizing", "IND-061", "set-up plus holding cost", "MILP by branch and bound"),
    ("robot_tasks", "IND-062", "cycle time", "MILP by branch and bound"), ("factory_layout", "IND-064", "handling cost", "quadratic assignment by exhaustive search"),
    ("container_stowage", "IND-066", "rehandles", "MILP by branch and bound"), ("warehouse_picking", "IND-067", "walking distance", "2-opt route"),
    ("network_design", "IND-068", "landed cost", "MILP by branch and bound"), ("inventory_positioning", "IND-069", "expected holding and shortage cost", "stochastic programming, extensive form"),
    ("assortment", "IND-071", "margin", "MILP by branch and bound"), ("promotion_planning", "IND-072", "incremental margin", "MILP by branch and bound"),
    ("shelf_allocation", "IND-074", "profit", "MILP by branch and bound"), ("fulfillment_assignment", "IND-075", "delivery cost", "minimum-cost flow (network linear program)"),
    ("spectrum_assignment", "IND-076", "interference", "saturation-degree graph colouring"), ("network_routing", "IND-077", "latency", "multi-commodity flow relaxation"),
    ("cell_placement", "IND-078", "covered demand less cost", "MILP by branch and bound"), ("crop_planning", "IND-086", "yield value", "MILP by branch and bound"),
    ("food_formulation", "IND-089", "ingredient cost", "linear program"), ("irrigation", "IND-090", "yield value less pumping", "MILP by branch and bound"),
    ("emergency_placement", "IND-092", "covered demand", "MILP by branch and bound"), ("site_logistics", "IND-097", "delay cost", "MILP by branch and bound"),
    ("facility_allocation", "IND-098", "occupancy cost", "MILP by branch and bound"), ("sensor_placement", "IND-105", "covered demand", "MILP by branch and bound"),
    ("abatement_portfolio", "IND-106", "abatement cost", "MILP by branch and bound"), ("advertising_allocation", "IND-110", "incremental return", "marginal-return rule (optimal for concave returns)"),
];

fn instance(case: &str, r: &mut Rng) -> R<Inst> {
    let mut named = None;
    let m = match case {
        "collateral_allocation" => {
            let load = ris(r, 5, 1, 4);
            let rate = ris(r, 3, 1, 9);
            let cost: Vec<V> = load.iter().map(|a| rate.iter().map(|q| a * (q + ri(r, 0, 3))).collect()).collect();
            let total: f64 = load.iter().sum();
            let mut m = assign(&cost, &[(total * 0.6).ceil(), (total * 0.5).ceil(), (total * 0.5).ceil()], &load, ("obligation", "pool"));
            m.con("at most two obligations in the cash pool", (0..5).map(|t| (t * 3, 1.0)).collect(), LE, 2.0);
            m
        }
        "settlement_netting" => {
            let v = ris(r, 10, 1, 9);
            let ends: Vec<(usize, usize)> = (0..10).map(|_| { let a = r.below(4); (a, (a + 1 + r.below(3)) % 4) }).collect();
            let mut m = pick(10, "settle trade", &v, true);
            for p in 0..4 { let cash = ri(r, 2, 8); m.con(format!("participant {p} liquidity"), (0..10).filter(|i| ends[*i].0 == p || ends[*i].1 == p).map(|i| (i, if ends[i].0 == p { v[i] } else { -v[i] })).collect(), LE, cash); }
            m
        }
        "reinsurance_allocation" | "treatment_resources" => {
            // first-stage choices, then shortfall bits in every scenario
            let (n, s) = (4, 4);
            let size = ris(r, n, 2, 5);
            let mut m = Model::default();
            let unit = if case == "treatment_resources" { "open extra clinic" } else { "buy layer" };
            for (i, w) in size.iter().enumerate() { let q = 2.0 * w + ri(r, 0, 4); m.var(format!("{unit} {i}"), q); }
            for k in 0..s { let loss = ri(r, 4, 14); let mut row: Vec<_> = (0..n).map(|i| (i, size[i])).collect(); for b in 0..4 { let w = f64::from(1 << b); let y = m.var(format!("scenario {k} shortfall bit {b}"), 5.0 * w / s as f64); row.push((y, w)); } m.con(format!("scenario {k} is covered or paid for"), row, GE, loss); }
            m.con("commitment limit", (0..n).map(|i| (i, 1.0)).collect(), LE, 3.0);
            m
        }
        "trade_execution" => {
            let (n, total) = (4, 6.0);
            let (eta, risk) = (ri(r, 2, 5), ri(r, 1, 3) / 4.0);
            let vol: V = ris(r, n, 1, 3);
            // cost = Σ eta/vol_t q_t² + risk Σ (inventory after t)²
            let quad = |i: usize, j: usize| (if i == j { eta / vol[i] } else { 0.0 }) + risk * (n - i.max(j)) as f64;
            let lin = |i: usize| -2.0 * risk * total * (n - i) as f64;
            let mut m = Model::default();
            for i in 0..n { for b in 0..2 { let w = f64::from(1 << b); m.var(format!("slice {i} size bit {b}"), lin(i) * w + quad(i, i) * w * w); } }
            for i in 0..n { m.pair(2 * i, 2 * i + 1, 4.0 * quad(i, i)); for j in i + 1..n { for a in 0..2 { for b in 0..2 { m.pair(2 * i + a, 2 * j + b, 2.0 * quad(i, j) * f64::from(1 << (a + b))); } } } }
            m.con("order is completed", (0..n).flat_map(|i| [(2 * i, 1.0), (2 * i + 1, 2.0)]).collect(), EQ, total);
            // the continuous optimum from the stationarity conditions
            let mut k = Mat::zeros(n + 1, n + 1);
            for i in 0..n { for j in 0..n { k.set(i, j, c(2.0 * quad(i, j), 0.0)); } k.set(i, n, c(1.0, 0.0)); k.set(n, i, c(1.0, 0.0)); }
            let mut b: Vec<_> = (0..n).map(|i| c(-lin(i), 0.0)).collect();
            b.push(c(total, 0.0));
            if let Some(q) = solve(&k, &b) { named = Some((0..n).map(|i| lin(i) * q[i].re + (0..n).map(|j| quad(i, j) * q[i].re * q[j].re).sum::<f64>()).sum()); }
            m
        }
        "clinical_sites" => { let (w, rate) = (ris(r, 10, 2, 9), ris(r, 10, 1, 6)); let mut m = pick(10, "activate site", &w, false); m.con("enrolment target", (0..10).map(|i| (i, rate[i])).collect(), GE, (rate.iter().sum::<f64>() * 0.5).floor()); for g in 0..3 { m.con(format!("region {g} represented"), (g..10).step_by(3).map(|i| (i, 1.0)).collect(), GE, 1.0); } m }
        "process_flowsheet" => {
            let mut m = Model::default();
            for u in 0..3 { for k in 0..3 { let w = ri(r, 3, 12) - 4.0 * k as f64; m.var(format!("unit {u} setting {k}"), w); } }
            for u in 0..3 { one_hot(&mut m, &format!("unit {u} has one setting"), &[3 * u, 3 * u + 1, 3 * u + 2], EQ); }
            for a in 0..9 { for b in a + 1..9 { if a / 3 != b / 3 { let w = ri(r, 0, 8) - 4.0; m.pair(a, b, w); } } }
            m.con("temperature load", (0..9).map(|v| (v, (v % 3) as f64)).collect(), LE, 4.0);
            m
        }
        "mine_production" => { let v = ris(r, 6, 3, 12); let w = ris(r, 6, 1, 3); phased(&|j, t| v[j] * 0.9f64.powi(t as i32) - 2.0, 6, 3, 4.0, &w, &[(0, 3), (1, 3), (1, 4), (2, 5)], LE, true, "block") }
        "unit_commitment" => {
            let (u, t) = (3, 4);
            let cap = [5.0 + ri(r, 0, 3), 4.0 + ri(r, 0, 2), 3.0];
            let mut m = Model::default();
            for i in 0..u { let w = cap[i] * ri(r, 2, 5); for s in 0..t { m.var(format!("unit {i} on in {s}"), w); } }
            for i in 0..u { let w = ri(r, 4, 12); for s in 0..t { m.var(format!("unit {i} starts in {s}"), w); } }
            for s in 0..t { let d = ri(r, 3, 8); m.con(format!("demand and reserve in {s}"), (0..u).map(|i| (i * t + s, cap[i])).collect(), GE, d + 1.0); }
            for i in 0..u { for s in 0..t { let mut row = vec![(i * t + s, 1.0), (u * t + i * t + s, -1.0)]; if s > 0 { row.push((i * t + s - 1, -1.0)); } m.con(format!("unit {i} start logic {s}"), row, LE, 0.0); } }
            m
        }
        "storage_dispatch" => {
            let n = 7;
            let p = ris(r, n, 2, 12);
            let mut m = Model::default();
            for q in &p { m.var("charge", *q); }
            for q in &p { m.var("discharge", -0.85 * q); }
            for t in 0..n { one_hot(&mut m, &format!("one mode in hour {t}"), &[t, n + t], LE); let soc = |s: f64| -> Vec<(usize, f64)> { (0..=t).flat_map(|k| [(k, s), (n + k, -s)]).collect() }; m.con(format!("not empty after hour {t}"), soc(1.0), GE, 0.0); m.con(format!("not over full after hour {t}"), soc(1.0), LE, 2.0); }
            m
        }
        "grid_restoration" => {
            let n = 5;
            let w = ris(r, n, 1, 9);
            let parent: Vec<Option<usize>> = (0..n).map(|i| if i == 0 { None } else if r.chance(0.3) { None } else { Some(r.below(i)) }).collect();
            let pred: Vec<_> = (0..n).filter_map(|i| parent[i].map(|p| (p, i))).collect();
            let mut best = vec![f64::INFINITY; 1 << n];
            best[0] = 0.0;
            for s in 0..1usize << n { if best[s].is_finite() { for i in 0..n { if s >> i & 1 == 0 && parent[i].is_none_or(|p| s >> p & 1 == 1) { let t = s | 1 << i; best[t] = best[t].min(best[s] + w[i] * f64::from(s.count_ones() + 1)); } } } }
            named = Some(best[(1 << n) - 1]);
            phased(&|j, t| w[j] * (t + 1) as f64, n, n, 1.0, &[1.0; 5], &pred, EQ, false, "line")
        }
        "carbon_capture_network" => facility(r, 3, 4, 6, ("storage site", "source")),
        "pipeline_scheduling" => {
            let t = 4;
            let p = ris(r, t, 1, 5);
            let mut m = Model::default();
            for s in 0..t { for l in 0..4 { m.var(format!("period {s} flow level {l}"), p[s] * (l * l * l) as f64); } }
            for s in 0..t { one_hot(&mut m, &format!("period {s} has one level"), &(0..4).map(|l| s * 4 + l).collect::<Vec<_>>(), EQ); }
            let vol = |to: usize| -> Vec<(usize, f64)> { (0..to).flat_map(|s| (1..4).map(move |l| (s * 4 + l, l as f64))).collect() };
            m.con("delivered volume", vol(t), GE, ri(r, 5, 8));
            m.con("tank level after two periods", vol(2), LE, 5.0);
            m
        }
        "refinery_blending" | "food_formulation" => {
            // batch sizes in whole units against the continuous linear program
            let (n, total, blend) = (4, 10.0, case == "refinery_blending");
            let (cost, q1, q2) = (ris(r, n, 2, 9), ris(r, n, 1, 9), ris(r, n, 1, 6));
            let (s1, s2) = ((q1.iter().sum::<f64>() / n as f64).floor(), (q2.iter().sum::<f64>() / n as f64).ceil());
            let w: V = cost.iter().map(|x| if blend { 12.0 - x } else { *x }).collect();
            let mut m = Model { maximize: blend, ..Model::default() };
            for i in 0..n { for b in 0..3 { m.var(format!("component {i} amount bit {b}"), w[i] * f64::from(1 << b)); } }
            let row = |f: &dyn Fn(usize) -> f64| -> Vec<(usize, f64)> { (0..n).flat_map(|i| (0..3).map(move |b| (i, b))).map(|(i, b)| (3 * i + b, f(i) * f64::from(1 << b))).collect() };
            m.con("batch size", row(&|_| 1.0), EQ, total);
            m.con(if blend { "octane" } else { "protein" }, row(&|i| q1[i]), GE, s1 * total);
            m.con(if blend { "sulphur" } else { "salt" }, row(&|i| q2[i]), LE, s2 * total);
            let mut rows = vec![(vec![1.0; n], EQ, total), (q1.clone(), GE, s1 * total), (q2.clone(), LE, s2 * total)];
            for i in 0..n { let mut e = vec![0.0; n]; e[i] = 1.0; rows.push((e, LE, 7.0)); }
            let sign = if blend { -1.0 } else { 1.0 };
            named = simplex(&w.iter().map(|x| sign * x).collect::<V>(), &rows).ok().map(|x| sign * x.1);
            m
        }
        "charging_coordination" => {
            let (v, t) = (5, 4);
            let kw = ris(r, v, 1, 3);
            let base = ris(r, t, 0, 4);
            let mut m = Model::default();
            for i in 0..v { for s in 0..t { m.var(format!("vehicle {i} charges in {s}"), 0.0); } }
            for b in 0..4 { m.var(format!("peak bit {b}"), f64::from(1 << b)); }
            for i in 0..v { let e = ri(r, 1, 2); m.con(format!("vehicle {i} energy"), (0..t).map(|s| (i * t + s, 1.0)).collect(), EQ, e); }
            for s in 0..t { let mut row: Vec<_> = (0..v).map(|i| (i * t + s, kw[i])).collect(); row.extend((0..4).map(|b| (v * t + b, -f64::from(1 << b)))); m.con(format!("peak covers slot {s}"), row, LE, -base[s]); }
            m
        }
        "cargo_loading" => { let w = ris(r, 8, 1, 7); let mut m = Model { maximize: true, ..Model::default() }; for (i, x) in w.iter().enumerate() { for h in ["fore", "aft"] { m.var(format!("item {i} {h}"), *x); } } for i in 0..8 { one_hot(&mut m, &format!("item {i} in one hold"), &[2 * i, 2 * i + 1], LE); } for h in 0..2 { m.con(format!("hold {h} limit"), (0..8).map(|i| (2 * i + h, w[i])).collect(), LE, 12.0); } let bal: Vec<_> = (0..8).flat_map(|i| [(2 * i, w[i]), (2 * i + 1, -w[i])]).collect(); m.con("balance aft", bal.clone(), LE, 2.0); m.con("balance fore", bal, GE, -2.0); m }
        "crew_pairing" => {
            let n = 6usize;
            let start: V = (0..n).map(|i| 2.0 * i as f64 + r.f64()).collect();
            let sets: Vec<Vec<usize>> = (1usize..1 << n).filter(|s| s.count_ones() <= 3).map(|s| (0..n).filter(|i| s >> i & 1 == 1).collect::<Vec<_>>()).filter(|v| v.windows(2).all(|w| start[w[1]] - start[w[0]] >= 1.8) && start[v[v.len() - 1]] - start[v[0]] <= 7.0).collect();
            let cost: V = sets.iter().map(|v| (6.0 + start[v[v.len() - 1]] - start[v[0]] + r.f64()).round()).collect();
            let mut m = Model::default();
            for (s, w) in sets.iter().zip(&cost) { m.var(format!("pairing {s:?}"), *w); }
            for f in 0..n { m.con(format!("flight {f} crewed once"), sets.iter().enumerate().filter(|s| s.1.contains(&f)).map(|s| (s.0, 1.0)).collect(), EQ, 1.0); }
            // column generation: solve the dual over known pairings, add the most violated one, repeat
            let mut cols: Vec<usize> = (0..sets.len()).filter(|i| sets[*i].len() == 1).collect();
            loop {
                let rows: Vec<_> = cols.iter().map(|k| ((0..n).map(|f| if sets[*k].contains(&f) { 1.0 } else { 0.0 }).collect::<V>(), LE, cost[*k])).collect();
                let (pi, val) = simplex(&vec![-1.0; n], &rows)?;
                named = Some(-val);
                let Some((k, red)) = (0..sets.len()).map(|k| (k, cost[k] - sets[k].iter().map(|f| pi[*f]).sum::<f64>())).min_by(|a, b| a.1.total_cmp(&b.1)) else { break };
                if red > -1e-9 { break; }
                cols.push(k);
            }
            m
        }
        "lot_sizing" => {
            let n = 5;
            let d = ris(r, n, 1, 6);
            let mut m = Model::default();
            for t in 0..n { let w = ri(r, 5, 15); m.var(format!("set up in {t}"), w); }
            let mut at = BTreeMap::new();
            for t in 0..n { for s in t..n { at.insert((t, s), m.var(format!("make demand {s} in {t}"), d[s] * (s - t) as f64)); } }
            for s in 0..n { one_hot(&mut m, &format!("demand {s} met"), &(0..=s).map(|t| at[&(t, s)]).collect::<Vec<_>>(), EQ); }
            for t in 0..n { let mut row: Vec<_> = (t..n).map(|s| (at[&(t, s)], d[s])).collect(); row.push((t, -12.0)); m.con(format!("capacity in {t}"), row, LE, 0.0); }
            m
        }
        "robot_tasks" => { let mut m = Model::default(); let w: Vec<V> = (0..6).map(|_| ris(r, 3, 1, 6)).collect(); for t in 0..6 { for k in 0..3 { m.var(format!("task {t} on robot {k}"), 0.0); } } for b in 0..4 { m.var(format!("cycle bit {b}"), f64::from(1 << b)); } for t in 0..6 { one_hot(&mut m, &format!("task {t} done once"), &[3 * t, 3 * t + 1, 3 * t + 2], EQ); } for k in 0..3 { let mut row: Vec<_> = (0..6).map(|t| (3 * t + k, w[t][k])).collect(); row.extend((0..4).map(|b| (18 + b, -f64::from(1 << b)))); m.con(format!("robot {k} within the cycle"), row, LE, 0.0); } m }
        "factory_layout" | "warehouse_picking" => {
            let n = 4;
            let p: Vec<(f64, f64)> = (0..=n).map(|_| (ri(r, 0, 9), ri(r, 0, 9))).collect();
            let dist = |a: usize, b: usize| (p[a].0 - p[b].0).abs() + (p[a].1 - p[b].1).abs();
            let flow: Vec<V> = (0..n).map(|_| ris(r, n, 0, 5)).collect();
            let tour = case == "warehouse_picking";
            let price = |q: &[usize]| -> f64 { if tour { dist(n, q[0]) + dist(q[n - 1], n) + q.windows(2).map(|w| dist(w[0], w[1])).sum::<f64>() } else { (0..n).map(|a| (0..n).filter(|b| *b != a).map(|b| flow[a][b] * dist(q[a], q[b])).sum::<f64>()).sum() } };
            let mut m = Model::default();
            for a in 0..n { for k in 0..n { m.var(if tour { format!("shelf {a} at stop {k}") } else { format!("machine {a} at place {k}") }, if tour && (k == 0 || k == n - 1) { dist(n, a) } else { 0.0 }); } }
            for a in 0..n { one_hot(&mut m, &format!("item {a} once"), &(0..n).map(|k| a * n + k).collect::<Vec<_>>(), EQ); one_hot(&mut m, &format!("place {a} once"), &(0..n).map(|k| k * n + a).collect::<Vec<_>>(), EQ); }
            for a in 0..n { for b in 0..n { if a != b { if tour { for k in 0..n - 1 { m.pair(a * n + k, b * n + k + 1, dist(a, b)); } } else { for k in 0..n { for l in 0..n { if k != l { m.pair(a * n + k, b * n + l, flow[a][b] * dist(k, l)); } } } } } } }
            named = if tour { let mut q: Vec<usize> = (0..n).collect(); loop { let mut better = false; for i in 0..n { for j in i + 1..n { let mut t = q.clone(); t[i..=j].reverse(); if price(&t) < price(&q) - 1e-9 { q = t; better = true; } } } if !better { break; } } Some(price(&q)) } else { permutations(n).iter().map(|q| price(q)).min_by(f64::total_cmp) };
            m
        }
        "container_stowage" => {
            // two stacks of two tiers: slot 0,1 bottom, 2,3 top
            let (n, w, port) = (4, ris(r, 4, 1, 9), ris(r, 4, 1, 4));
            let mut m = Model::default();
            for i in 0..n { for s in 0..n { let q = ri(r, 0, 2) / 4.0; m.var(format!("container {i} in slot {s}"), q); } }
            for i in 0..n { one_hot(&mut m, &format!("container {i} once"), &(0..n).map(|s| i * n + s).collect::<Vec<_>>(), EQ); one_hot(&mut m, &format!("slot {i} once"), &(0..n).map(|s| s * n + i).collect::<Vec<_>>(), EQ); }
            for i in 0..n { for j in 0..n { if i != j { for s in 0..2 { if port[j] < port[i] { m.pair(i * n + s + 2, j * n + s, 3.0); } if w[i] > w[j] + 4.0 { m.con(format!("{i} is too heavy above {j}"), vec![(i * n + s + 2, 1.0), (j * n + s, 1.0)], LE, 1.0); } } } } }
            m
        }
        "network_design" => facility(r, 3, 5, 7, ("hub", "market")),
        "inventory_positioning" => { let mut m = Model::default(); for s in 0..4 { let d = ris(r, 8, 0, 3); for l in 0..4 { m.var(format!("site {s} stock {l}"), d.iter().map(|x| { let g = l as f64 - x; if g > 0.0 { g } else { -4.0 * g } }).sum::<f64>() / 8.0); } } for s in 0..4 { one_hot(&mut m, &format!("site {s} has one level"), &(0..4).map(|l| 4 * s + l).collect::<Vec<_>>(), EQ); } m.con("total stock", (0..16).map(|v| (v, (v % 4) as f64)).collect(), LE, 6.0); m }
        "assortment" => { let (v, w) = (ris(r, 12, 3, 12), ris(r, 12, 1, 4)); let mut m = pick(12, "list product", &v, true); m.con("space", w.iter().copied().enumerate().collect(), LE, 14.0); for _ in 0..10 { let i = r.below(12); let q = -ri(r, 1, 4); m.pair(i, (i + 1 + r.below(11)) % 12, q); } m }
        "promotion_planning" => { let mut m = Model { maximize: true, ..Model::default() }; let w = ris(r, 5, 1, 4); for p in 0..5 { for t in 0..3 { let v = ri(r, 1, 9); m.var(format!("promote {p} in week {t}"), v); } } for p in 0..5 { one_hot(&mut m, &format!("product {p} once"), &[3 * p, 3 * p + 1, 3 * p + 2], LE); } for t in 0..3 { m.con(format!("week {t} slots"), (0..5).map(|p| (3 * p + t, 1.0)).collect(), LE, 2.0); } m.con("budget", (0..15).map(|v| (v, w[v / 3])).collect(), LE, 9.0); m }
        "shelf_allocation" => { let mut m = Model { maximize: true, ..Model::default() }; let w = ris(r, 5, 1, 3); for _ in 0..5 { let v = ri(r, 3, 9); for f in 1..4 { m.var(format!("{f} facings"), (v * f64::from(f).sqrt() * 10.0).round() / 10.0); } } for p in 0..5 { one_hot(&mut m, &format!("product {p} one layout"), &[3 * p, 3 * p + 1, 3 * p + 2], LE); } m.con("shelf width", (0..15).map(|v| (v, w[v / 3] * (v % 3 + 1) as f64)).collect(), LE, 13.0); m }
        "fulfillment_assignment" => {
            let (o, h) = (6, 3);
            let cost: Vec<V> = (0..o).map(|_| ris(r, h, 1, 9)).collect();
            let mut rows: Vec<(V, u8, f64)> = (0..o).map(|t| ((0..o * h).map(|v| if v / h == t { 1.0 } else { 0.0 }).collect(), EQ, 1.0)).collect();
            rows.extend((0..h).map(|k| ((0..o * h).map(|v| if v % h == k { 1.0 } else { 0.0 }).collect::<V>(), LE, 3.0)));
            named = Some(simplex(&cost.concat(), &rows)?.1);
            assign(&cost, &[3.0; 3], &[1.0; 6], ("order", "warehouse"))
        }
        "spectrum_assignment" => {
            let (n, k) = (6, 3);
            let mut w = vec![vec![0.0; n]; n];
            for i in 0..n { for j in 0..i { if r.chance(0.6) { let q = ri(r, 1, 9); w[i][j] = q; w[j][i] = q; } } }
            let mut m = Model::default();
            for i in 0..n { for q in 0..k { m.var(format!("cell {i} on channel {q}"), 0.0); } }
            for i in 0..n { one_hot(&mut m, &format!("cell {i} has one channel"), &(0..k).map(|q| i * k + q).collect::<Vec<_>>(), EQ); for j in 0..i { for q in 0..k { m.pair(i * k + q, j * k + q, w[i][j]); } } }
            let mut col = vec![usize::MAX; n];
            for _ in 0..n { let sat = |i: usize| (0..n).filter(|j| w[i][*j] > 0.0 && col[*j] != usize::MAX).map(|j| col[j]).collect::<std::collections::BTreeSet<_>>().len(); let i = (0..n).filter(|i| col[*i] == usize::MAX).max_by_key(|i| (sat(*i), w[*i].iter().filter(|x| **x > 0.0).count())).unwrap_or(0); let price = |q: usize| (0..n).filter(|j| col[*j] == q).map(|j| w[i][j]).sum::<f64>(); col[i] = (0..k).min_by(|a, b| price(*a).total_cmp(&price(*b))).unwrap_or(0); }
            named = Some((0..n).map(|i| (0..i).filter(|j| col[i] == col[*j]).map(|j| w[i][j]).sum::<f64>()).sum());
            m
        }
        "network_routing" => {
            let (d, p, l) = (5, 3, 6);
            let load = ris(r, d, 1, 4);
            let paths: Vec<Vec<usize>> = (0..d * p).map(|v| { let mut q = vec![v % p * 2, v % p * 2 + r.below(2)]; if r.chance(0.4) { q.push(r.below(l)); } q.sort_unstable(); q.dedup(); q }).collect();
            let w: V = (0..d * p).map(|v| load[v / p] * paths[v].iter().map(|e| 1.0 + (*e % 3) as f64).sum::<f64>()).collect();
            let mut m = pick(d * p, "demand path", &w, false);
            for t in 0..d { one_hot(&mut m, &format!("demand {t} routed"), &(0..p).map(|k| t * p + k).collect::<Vec<_>>(), EQ); }
            for e in 0..l { m.con(format!("link {e} capacity"), (0..d * p).filter(|v| paths[*v].contains(&e)).map(|v| (v, load[v / p])).collect(), LE, 8.0); }
            let rows: Vec<(V, u8, f64)> = m.cons.iter().map(|q| { let mut a = vec![0.0; d * p]; for (i, w) in &q.a { a[*i] += w; } (a, q.sense, q.rhs) }).collect();
            named = simplex(&w, &rows).ok().map(|x| x.1);
            m
        }
        "cell_placement" => { let w = ris(r, 6, 1, 4); cover(r, 6, 8, 3.0, 0.4, Some(&w), ("mast", "district")) }
        "crop_planning" => { let mut m = Model { maximize: true, ..Model::default() }; let water = ris(r, 3, 1, 4); for f in 0..5 { for k in 0..3 { let v = ri(r, 2, 9); m.var(format!("field {f} crop {k}"), v); } } for f in 0..5 { one_hot(&mut m, &format!("field {f} one crop"), &[3 * f, 3 * f + 1, 3 * f + 2], LE); let k = r.below(3); m.con(format!("field {f} rotation"), vec![(3 * f + k, 1.0)], LE, 0.0); } m.con("water", (0..15).map(|v| (v, water[v % 3])).collect(), LE, 9.0); for k in 0..3 { m.con(format!("crop {k} diversity"), (0..5).map(|f| (3 * f + k, 1.0)).collect(), LE, 2.0); } m }
        "irrigation" => { let (f, d) = (4, 4); let gain = ris(r, f, 3, 9); let evap = ris(r, d, 1, 4); let mut m = Model { maximize: true, ..Model::default() }; for i in 0..f { for t in 0..d { m.var(format!("water field {i} on day {t}"), gain[i] - evap[t]); } } for i in 0..f { let need = ri(r, 1, 3); m.con(format!("field {i} need"), (0..d).map(|t| (i * d + t, 1.0)).collect(), LE, need); } for t in 0..d { m.con(format!("pump capacity day {t}"), (0..f).map(|i| (i * d + t, 1.0)).collect(), LE, 2.0); } m }
        "emergency_placement" => cover(r, 6, 9, 2.0, 0.4, None, ("station", "zone")),
        "sensor_placement" => cover(r, 8, 9, 3.0, 0.35, None, ("sensor", "habitat")),
        "site_logistics" => { let (d, t) = (5, 4); let want: Vec<usize> = (0..d).map(|_| r.below(t)).collect(); let w = ris(r, d, 1, 5); let cost: Vec<V> = (0..d).map(|i| (0..t).map(|s| w[i] * (s as f64 - want[i] as f64).abs()).collect()).collect(); let mut m = assign(&cost, &[2.0; 4], &[1.0; 5], ("delivery", "slot")); for s in 0..t { m.con(format!("one crane lift in slot {s}"), vec![(s, 1.0), (t + s, 1.0)], LE, 1.0); } m }
        "facility_allocation" => { let cost: Vec<V> = (0..5).map(|_| ris(r, 3, 1, 9)).collect(); let load = ris(r, 5, 1, 3); let cap = (load.iter().sum::<f64>() / 3.0).ceil() + 2.0; let mut m = assign(&cost, &[cap; 3], &load, ("team", "floor")); for _ in 0..3 { let (a, q) = (r.below(4), ri(r, 1, 4)); for f in 0..3 { m.pair(3 * a + f, 3 * (a + 1) + f, -q); } } m }
        "abatement_portfolio" => { let (w, cut) = (ris(r, 10, 2, 12), ris(r, 10, 1, 6)); let mut m = pick(10, "measure", &w, false); m.con("reduction target", cut.iter().copied().enumerate().collect(), GE, (cut.iter().sum::<f64>() * 0.45).floor()); for i in 0..3 { one_hot(&mut m, &format!("measures {} and {} exclude each other", 2 * i, 2 * i + 1), &[2 * i, 2 * i + 1], LE); } m }
        "advertising_allocation" => {
            let (n, budget) = (4, 6);
            let a: V = ris(r, n, 4, 15);
            let gain = |i: usize, l: usize| a[i] * (1.0 - 0.6f64.powi(l as i32));
            let mut m = Model { maximize: true, ..Model::default() };
            for i in 0..n { for l in 0..4 { m.var(format!("channel {i} spend {l}"), gain(i, l)); } }
            for i in 0..n { one_hot(&mut m, &format!("channel {i} one level"), &(0..4).map(|l| 4 * i + l).collect::<Vec<_>>(), EQ); }
            m.con("budget", (0..16).map(|v| (v, (v % 4) as f64)).collect(), LE, budget as f64);
            let mut at = vec![0; n];
            for _ in 0..budget { if let Some(i) = (0..n).filter(|i| at[*i] < 3).max_by(|x, y| (gain(*x, at[*x] + 1) - gain(*x, at[*x])).total_cmp(&(gain(*y, at[*y] + 1) - gain(*y, at[*y])))) { at[i] += 1; } }
            named = Some((0..n).map(|i| gain(i, at[i])).sum());
            m
        }
        o => return Err(format!("unknown use case '{o}'; use cases: {}", CASES.iter().map(|x| x.0).collect::<Vec<_>>().join(", "))),
    };
    Ok(Inst { m, named })
}
/// Single-flip annealing on a QUBO with incremental fields.
pub fn qubo_anneal(q: &Qubo, sweeps: usize, restarts: usize, rng: &mut Rng) -> Vec<u8> {
    let n = q.n;
    let mut diag = vec![0.0; n];
    let mut near: Vec<Vec<(usize, f64)>> = vec![vec![]; n];
    for (&(i, j), &w) in &q.q { if i == j { diag[i] += w; } else if w != 0.0 { near[i].push((j, w)); near[j].push((i, w)); } }
    let hot = (0..n).map(|i| diag[i].abs().max(near[i].iter().map(|x| x.1.abs()).fold(0.0, f64::max))).fold(1e-9, f64::max);
    let mut best = (f64::INFINITY, vec![0; n]);
    for _ in 0..restarts {
        let mut x: Vec<u8> = (0..n).map(|_| u8::from(rng.chance(0.5))).collect();
        let mut field: V = (0..n).map(|i| diag[i] + near[i].iter().map(|(j, w)| w * f64::from(x[*j])).sum::<f64>()).collect();
        let mut e = q.value(&x);
        for s in 0..sweeps {
            let temp = hot * 1e-3f64.powf(s as f64 / sweeps as f64);
            for i in 0..n { let d = if x[i] == 1 { -field[i] } else { field[i] }; if d <= 0.0 || rng.f64() < (-d / temp).exp() { let g = if x[i] == 1 { -1.0 } else { 1.0 }; x[i] ^= 1; e += d; for (j, w) in &near[i] { field[*j] += g * w; } if e < best.0 - 1e-12 { best = (e, x.clone()); } } }
        }
    }
    best.1
}

fn industry_benchmark(a: &J) -> R {
    let case = a.s("use_case")?;
    let info = CASES.iter().find(|x| x.0 == case).ok_or_else(|| format!("unknown use case '{case}'; use cases: {}", CASES.iter().map(|x| x.0).collect::<Vec<_>>().join(", ")))?;
    let count = a.u_max("instances", 10, 40)?.max(2);
    let seed = a.u_max("seed", 1, 1_000_000)? as u64;
    let sweeps = a.u_max("sweeps", 200, 2000)?.max(10);
    let started = Instant::now();
    // training seeds are odd, held-out seeds even; instances without a feasible answer are redrawn and counted
    let mut redrawn = 0;
    let mut draw = |base: u64| -> R<(Inst, crate::opt::Solution)> { for k in 0..200 { let i = instance(case, &mut Rng::new(seed * 1_000_003 + base * 211 + k * 7919))?; let s = exact(&i.m, 3_000_000); if s.feasible { return Ok((i, s)); } redrawn += 1; } Err("no feasible instance was found".into()) };
    let mut rng = Rng::new(seed ^ 0x51);
    let route = |m: &Model, f: f64, rng: &mut Rng| -> R<(Vec<u8>, usize, f64)> { let t = Instant::now(); let scale = m.linear.iter().chain(m.quad.values()).map(|x| x.abs()).fold(1.0, f64::max); let q = to_qubo(m, Some(f * scale))?; let x = qubo_anneal(&q, sweeps, 4, rng)[..m.names.len()].to_vec(); Ok((x, q.n, t.elapsed().as_secs_f64() * 1e3)) };
    let worse = |m: &Model, v: f64, best: f64| (if m.maximize { best - v } else { v - best }) / best.abs().max(1.0);
    let mut tuned = (f64::INFINITY, 1.0);
    for f in [0.5, 1.0, 2.0, 4.0] { let mut s = 0.0; for k in 0..3 { let (i, e) = draw(2 * k + 1)?; let (x, ..) = route(&i.m, f, &mut rng)?; s += if i.m.feasible(&x) { worse(&i.m, i.m.value(&x), e.value) } else { 1.0 }; } if s < tuned.0 { tuned = (s, f); } }
    let (mut gaps, mut base_v, mut named_gap, mut rows, mut q_ms, mut b_ms, mut bits, mut proven, mut violated) = (vec![], vec![], vec![], vec![], 0.0, 0.0, 0, true, 0);
    for k in 0..count as u64 {
        let (i, e) = draw(2 * k + 2)?;
        let (x, n, ms) = route(&i.m, tuned.1, &mut rng)?;
        let ok = i.m.feasible(&x);
        let broken: Vec<String> = i.m.cons.iter().filter(|q| Model::violation(q, &x) > 1e-9).map(|q| q.name.clone()).collect();
        let v = i.m.value(&x);
        if ok { gaps.push(worse(&i.m, v, e.value)); } else { violated += 1; }
        if let Some(b) = i.named { named_gap.push(worse(&i.m, b, e.value)); }
        base_v.push(e.value); q_ms += ms; b_ms += e.ms; bits += n; proven &= e.optimal;
        rows.push(obj! {"exact" => e.value, "named_baseline" => i.named, "quantum_route" => if ok { Some(v) } else { None }, "broken_constraints" => broken, "decisions" => i.m.names.len(), "constraints" => i.m.cons.len(), "qubits" => n});
    }
    let n = count as f64;
    let (_, lo, hi) = interval(&gaps);
    let verdict = if violated == count { "the quantum route found no feasible answer; use the classical baseline" } else if violated > 0 || lo > 1e-9 { "the classical baseline is better on these instances" } else if hi <= 1e-9 { "both reach the same objective; the classical baseline also proves it" } else { "no reliable difference on these instances" };
    Ok(obj! {"use_case" => case, "metric" => info.2, "instances" => obj! {"kind" => "synthetic, held out", "count" => count, "tuning_instances" => 3, "redrawn_as_infeasible" => redrawn, "seed" => seed as usize},
        "baseline" => obj! {"name" => info.3, "objective" => ci_json(&base_v), "proven_optimal" => proven, "mean_ms" => b_ms / n, "named_method_gap" => if named_gap.is_empty() { J::Null } else { ci_json(&named_gap) }},
        "quantum_route" => obj! {"method" => "QUBO with simulated annealing on this computer; no quantum hardware or QPU time", "penalty_factor" => tuned.1, "feasible_rate" => 1.0 - violated as f64 / n, "relative_gap" => if gaps.is_empty() { J::Null } else { ci_json(&gaps) }, "mean_ms" => q_ms / n, "mean_qubits" => bits as f64 / n},
        "cost" => obj! {"amount" => 0.0, "currency" => "USD", "note" => "local run; no provider was used"}, "end_to_end_ms" => started.elapsed().as_secs_f64() * 1e3, "verdict" => verdict, "results" => J::Arr(rows)})
}

// ── amplitude estimation for risk measures ──────────────────────────────────
/// Maximum-likelihood amplitude estimation on ideal Grover statistics. Returns (estimate, oracle calls).
fn mlae(a: f64, depth: usize, shots: usize, rng: &mut Rng) -> (f64, usize) {
    let th = a.clamp(0.0, 1.0).sqrt().asin();
    let plan: Vec<usize> = std::iter::once(0).chain((0..depth).map(|k| 1 << k)).collect();
    let hits: Vec<(f64, f64)> = plan.iter().map(|m| { let k = (2 * m + 1) as f64; let p = (k * th).sin().powi(2); (k, (0..shots).filter(|_| rng.chance(p)).count() as f64) }).collect();
    let like = |t: f64| -> f64 { hits.iter().map(|(k, h)| { let p = (k * t).sin().powi(2).clamp(1e-12, 1.0 - 1e-12); h * p.ln() + (shots as f64 - h) * (1.0 - p).ln() }).sum() };
    let grid = 40 * (1 << depth);
    let half = std::f64::consts::FRAC_PI_2;
    let mut best = (0..=grid).map(|i| half * i as f64 / grid as f64).max_by(|x, y| like(*x).total_cmp(&like(*y))).unwrap_or(0.0);
    let mut step = half / grid as f64;
    while step > 1e-12 { if like(best + step) > like(best) { best += step; } else if like(best - step) > like(best) { best -= step; } else { step *= 0.5; } }
    (best.sin().powi(2), plan.iter().map(|m| shots * (2 * m + 1)).sum())
}
fn phi(x: f64) -> f64 { // normal distribution function by continued series
    if x < -8.0 { return 0.0; } if x > 8.0 { return 1.0; }
    let (mut s, mut t, mut k) = (x, x, 3.0);
    while t.abs() > 1e-17 * s.abs().max(1e-300) { t *= x * x / k; s += t; k += 2.0; if k > 400.0 { break; } }
    0.5 + s * (-x * x / 2.0).exp() / (2.0 * std::f64::consts::PI).sqrt()
}
fn radical(mut i: usize, b: usize) -> f64 { let (mut f, mut r) = (1.0, 0.0); while i > 0 { f /= b as f64; r += f * (i % b) as f64; i /= b; } r }
fn inv_phi(p: f64) -> f64 { let (mut a, mut b) = (-8.0, 8.0); for _ in 0..60 { let m = (a + b) / 2.0; if phi(m) < p { a = m; } else { b = m; } } (a + b) / 2.0 }

fn risk_benchmark(a: &J) -> R {
    let case = a.s("use_case")?;
    let count = a.u_max("instances", 12, 40)?.max(3);
    let bits = a.u_max("grid_qubits", 6, 10)?.max(3);
    let depth = a.u_max("depth", 6, 9)?.max(1);
    let shots = a.u_max("shots", 64, 1000)?.max(8);
    let mut rng = Rng::new(a.u_max("seed", 1, 1_000_000)? as u64);
    let cells = 1usize << bits;
    let t0 = Instant::now();
    let (mut qe, mut ce, mut de, mut signed, mut calls, mut rows, mut named) = (vec![], vec![], vec![], vec![], 0, vec![], vec![]);
    let (metric, baseline, second) = match case { "derivative_pricing" => ("call price", "Monte Carlo", "quasi-Monte Carlo (van der Corput)"), "market_var" => ("tail probability at the 99% loss level", "historical simulation", "Monte Carlo"), "counterparty_exposure" => ("expected positive exposure", "Monte Carlo", "quasi-Monte Carlo (van der Corput)"), "catastrophe_tail" => ("expected loss above the attachment point", "Monte Carlo", "quasi-Monte Carlo (van der Corput)"), "reserve_estimate" => ("ultimate reserve", "chain ladder", "Monte Carlo"), o => return Err(format!("unknown use case '{o}'; use derivative_pricing, market_var, counterparty_exposure, catastrophe_tail or reserve_estimate")) };
    for _ in 0..count {
        // the quantity is E[f(Z)] for a standard normal Z, discretised on the register's grid
        let (mu, sd, k) = (rng.range(-0.1, 0.1), rng.range(0.15, 0.4), rng.range(0.9, 1.15));
        let f: Box<dyn Fn(f64) -> f64> = match case { "derivative_pricing" => Box::new(move |z| ((sd * z - sd * sd / 2.0).exp() - k).max(0.0)), "market_var" => Box::new(move |z| f64::from(u8::from(z > 2.326 + mu))), "counterparty_exposure" => Box::new(move |z| (mu + sd * z).max(0.0)), "catastrophe_tail" => Box::new(move |z| ((3.0 * sd * z + mu).exp() - 1.5 * k).clamp(0.0, 10.0)), _ => Box::new(move |z| (1.0 + mu + 0.5 * sd * z).max(0.0)) };
        let truth = match case { "derivative_pricing" => { let d = (-k.ln() + sd * sd / 2.0) / sd; phi(d) - k * phi(d - sd) } "market_var" => 1.0 - phi(2.326 + mu), _ => { let n = 200_000; (0..n).map(|i| { let z = -8.0 + 16.0 * (i as f64 + 0.5) / n as f64; f(z) * (-z * z / 2.0).exp() }).sum::<f64>() * 16.0 / n as f64 / (2.0 * std::f64::consts::PI).sqrt() } };
        let z: V = (0..cells).map(|i| -4.0 + 8.0 * (i as f64 + 0.5) / cells as f64).collect();
        let w: V = z.iter().map(|x| phi(x + 4.0 / cells as f64) - phi(x - 4.0 / cells as f64)).collect();
        let total: f64 = w.iter().sum();
        let top = z.iter().map(|x| f(*x)).fold(1e-12, f64::max);
        let amp = z.iter().zip(&w).map(|(x, p)| f(*x) * p).sum::<f64>() / total / top;
        let (est, n) = mlae(amp, depth, shots, &mut rng);
        calls = n;
        let mc = (0..n).map(|_| f(rng.normal())).sum::<f64>() / n as f64;
        let other = if case == "reserve_estimate" {
            // chain ladder on a simulated triangle whose development follows the same mean
            let mut tri = vec![]; for _ in 0..6 { let base = 1.0 + 0.1 * rng.normal(); tri.push((base, base * (1.0 + mu + 0.5 * sd * rng.normal()).max(0.0))); } let ratio = tri.iter().map(|x| x.1).sum::<f64>() / tri.iter().map(|x| x.0).sum::<f64>(); ratio
        } else if case == "market_var" { let h: V = (0..500).map(|_| f(rng.normal())).collect(); h.iter().sum::<f64>() / 500.0 } else { (1..=n).map(|i| f(inv_phi(radical(i, 2)))).sum::<f64>() / n as f64 };
        qe.push((est * top - truth).abs()); ce.push((mc - truth).abs()); de.push((amp * top - truth).abs()); named.push((other - truth).abs()); signed.push((est * top - truth).abs() - (mc - truth).abs());
        rows.push(obj! {"reference" => truth, "amplitude_estimation" => est * top, "monte_carlo" => mc, "other_classical" => other, "grid_error" => (amp * top - truth).abs()});
    }
    let (_, lo, hi) = interval(&signed);
    let (bm, sm) = if matches!(case, "market_var" | "reserve_estimate") { (&named, &ce) } else { (&ce, &named) };
    Ok(obj! {"use_case" => case, "metric" => metric, "instances" => obj! {"kind" => "synthetic, held out", "count" => count}, "oracle_calls_per_estimate" => calls,
        "quantum_route" => obj! {"method" => "maximum-likelihood amplitude estimation on ideal, noise-free measurement statistics", "absolute_error" => ci_json(&qe), "grid_error" => ci_json(&de), "grid_qubits" => bits, "state_loading" => "a real device must also load the distribution for every oracle call; that cost is not in this comparison"},
        "baseline" => obj! {"name" => baseline, "absolute_error" => ci_json(bm)}, "second_baseline" => obj! {"name" => second, "absolute_error" => ci_json(sm)},
        "verdict" => if hi < 0.0 { "fewer oracle calls than Monte Carlo for the same error in this ideal model; this is not a hardware advantage" } else if lo > 0.0 { "Monte Carlo is more accurate at the same number of samples" } else { "no reliable difference at this number of samples" },
        "constraints" => "estimates stay inside the payoff range", "cost" => obj! {"amount" => 0.0, "currency" => "USD", "note" => "local run; no provider was used"}, "end_to_end_ms" => t0.elapsed().as_secs_f64() * 1e3, "results" => J::Arr(rows)})
}
/// Iterative amplitude estimation with a confidence interval, on the real Grover circuit's state.
fn iterative_amplitude(a: &J) -> R {
    let n = a.u_max("qubits", 4, 12)?.max(1);
    let marked = a.uints("marked")?;
    let dim = 1usize << n;
    if marked.is_empty() || marked.iter().any(|x| *x >= dim) { return Err("marked states must fit the register".into()); }
    let eps = a.f_or("precision", 0.01)?.clamp(1e-4, 0.4);
    let alpha = a.f_or("failure_probability", 0.05)?.clamp(1e-6, 0.5);
    let shots = a.u_max("shots", 100, 10_000)?.max(10);
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let mark: std::collections::HashSet<usize> = marked.iter().copied().collect();
    let mut v = vec![1.0 / (dim as f64).sqrt(); dim];
    let mut powers = vec![mark.iter().map(|i| v[*i] * v[*i]).sum::<f64>()];
    // success probability after k Grover steps, from the state itself
    let mut prob = |k: usize| { while powers.len() <= k { for i in &mark { v[*i] = -v[*i]; } let m = 2.0 * v.iter().sum::<f64>() / dim as f64; v.iter_mut().for_each(|x| *x = m - *x); powers.push(mark.iter().map(|i| v[*i] * v[*i]).sum()); } powers[k] };
    let half = std::f64::consts::FRAC_PI_2;
    let rounds_max = ((half / (4.0 * eps)).log(3.0)).ceil().max(1.0) as usize + 1;
    let (mut lo, mut hi, mut k, mut calls, mut rounds) = (0.0f64, half, 0usize, 0usize, vec![]);
    while (hi.sin().powi(2) - lo.sin().powi(2)) / 2.0 > eps && rounds.len() < 60 {
        // the largest odd multiple that keeps the interval inside one quadrant
        let mut big = ((half / (hi - lo)) as usize).max(1);
        let next = loop { let m = if big % 2 == 0 { big - 1 } else { big }; if (m as f64 * lo / half).floor() == ((m as f64 * hi / half) - 1e-12).floor() { break (m - 1) / 2; } if m <= 1 { break 0; } big = m - 2; };
        if next > k { k = next; }
        let p = prob(k);
        let (mut h, mut s) = (0usize, 0usize);
        let m = (2 * k + 1) as f64;
        let quad = (m * (lo + hi) / 2.0 / half).floor();
        for _ in 0..40 {
            for _ in 0..shots { h += usize::from(rng.chance(p)); }
            s += shots; calls += shots * (2 * k + 1);
            let q = h as f64 / s as f64;
            let w = ((2.0 * rounds_max as f64 / alpha).ln() / (2.0 * s as f64)).sqrt();
            let ang = |q: f64| q.clamp(0.0, 1.0).sqrt().asin();
            let (mut x, mut y) = (ang(q - w), ang(q + w));
            if quad as i64 % 2 != 0 { (x, y) = (half - y, half - x); }
            let (nl, nh) = ((quad * half + x) / m, (quad * half + y) / m);
            lo = lo.max(nl); hi = hi.min(nh);
            if hi <= lo { return Err("the measurement results contradict each other; use another seed or more shots".into()); }
            if (hi.sin().powi(2) - lo.sin().powi(2)) / 2.0 <= eps || (half / (hi - lo)) as usize >= 3 * (2 * k + 1) { break; }
        }
        rounds.push(obj! {"grover_steps" => k, "shots" => s, "success_rate" => h as f64 / s as f64});
    }
    let (al, ah) = (lo.sin().powi(2), hi.sin().powi(2));
    let truth = marked.len() as f64 / dim as f64;
    Ok(obj! {"estimate" => (al + ah) / 2.0, "interval" => vec![al, ah], "confidence" => 1.0 - alpha, "exact" => truth, "error" => ((al + ah) / 2.0 - truth).abs(), "oracle_calls" => calls, "classical_samples_for_same_interval" => ((2.0 / alpha).ln() / (2.0 * eps * eps)).ceil(), "largest_grover_power" => k, "rounds" => J::Arr(rounds), "encoding" => format!("uniform superposition on {n} qubits with a phase oracle; no phase-estimation register"), "gate_estimate" => obj! {"grover_step_two_qubit_gates" => (marked.len() + 1) * 6 * n, "note" => "linear-ancilla multi-controlled gates"}})
}

// ── continuous problems ─────────────────────────────────────────────────────
type F<'a> = &'a dyn Fn(&[f64]) -> f64;
/// Quadratic model on a shrinking box, minimised as a QUBO with two bits per variable.
fn hybrid(f: F, d: usize, budget: usize, rng: &mut Rng) -> (V, f64, usize) {
    let mut x = vec![0.5; d];
    let mut fx = f(&x);
    let (mut rad, mut used) = (0.5, 1);
    while used + 2 * d + d * (d - 1) / 2 < budget && rad > 1e-4 {
        let h = rad * 0.5;
        let at = |x: &V, m: &[(usize, f64)]| { let mut y = x.clone(); for (i, s) in m { y[*i] = (y[*i] + s).clamp(0.0, 1.0); } f(&y) };
        let (up, dn): (V, V) = (0..d).map(|i| (at(&x, &[(i, h)]), at(&x, &[(i, -h)]))).unzip();
        let g: V = (0..d).map(|i| (up[i] - dn[i]) / (2.0 * h)).collect();
        let hd: V = (0..d).map(|i| (up[i] + dn[i] - 2.0 * fx) / (h * h)).collect();
        used += 2 * d + d * (d - 1) / 2;
        let mut q = Qubo { n: 2 * d, q: BTreeMap::new(), offset: 0.0, slack: 0, penalty: 0.0 };
        // step = rad·(b0 + 2 b1 − 1.5)/1.5 in every coordinate
        let (s, o) = (rad / 1.5, -rad);
        let mut add = |i: usize, j: usize, w: f64| *q.q.entry((i.min(j), i.max(j))).or_insert(0.0) += w;
        for i in 0..d { for a in 0..2 { let w = s * f64::from(1 << a); add(2 * i + a, 2 * i + a, g[i] * w + hd[i] * (w * w / 2.0 + o * w)); } add(2 * i, 2 * i + 1, hd[i] * 2.0 * s * s); }
        for i in 0..d { for j in 0..i { let cr = (at(&x, &[(i, h), (j, h)]) - up[i] - up[j] + fx) / (h * h); for a in 0..2 { let wa = s * f64::from(1 << a); add(2 * i + a, 2 * i + a, cr * wa * o); add(2 * j + a, 2 * j + a, cr * wa * o); for b in 0..2 { add(2 * i + a, 2 * j + b, cr * wa * s * f64::from(1 << b)); } } } }
        let b = qubo_anneal(&q, 60, 2, rng);
        let y: V = (0..d).map(|i| (x[i] + o + s * (f64::from(b[2 * i]) + 2.0 * f64::from(b[2 * i + 1]))).clamp(0.0, 1.0)).collect();
        let fy = f(&y);
        used += 1;
        if fy < fx - 1e-12 { x = y; fx = fy; } else { for i in 0..d { for (v, s) in [(up[i], h), (dn[i], -h)] { if v < fx { fx = v; x[i] = (x[i] + s).clamp(0.0, 1.0); fx = f(&x); used += 1; } } } rad *= 0.5; }
    }
    (x, fx, used)
}
/// Projected descent with numerical gradients and backtracking.
fn descend(f: F, d: usize, budget: usize) -> (V, f64, usize) {
    let mut x = vec![0.5; d];
    let (mut fx, mut used, mut t) = (f(&x), 1, 0.5);
    while used + 2 * d < budget && t > 1e-9 {
        let g: V = (0..d).map(|i| { let mut y = x.clone(); let (a, b) = ((x[i] + 1e-5).min(1.0), (x[i] - 1e-5).max(0.0)); y[i] = a; let p = f(&y); y[i] = b; (p - f(&y)) / (a - b) }).collect();
        used += 2 * d;
        let n = g.iter().map(|x| x * x).sum::<f64>().sqrt().max(1e-12);
        loop { let y: V = x.iter().zip(&g).map(|(a, b)| (a - t * b / n).clamp(0.0, 1.0)).collect(); let fy = f(&y); used += 1; if fy < fx - 1e-14 { x = y; fx = fy; t *= 2.0; break; } t *= 0.5; if t < 1e-9 || used >= budget { break; } }
    }
    (x, fx, used)
}
fn evolve(f: F, d: usize, budget: usize, rng: &mut Rng) -> (V, f64, usize) {
    let mut p: Vec<(f64, V)> = (0..12).map(|_| { let x: V = (0..d).map(|_| rng.f64()).collect(); (f(&x), x) }).collect();
    let mut used = 12;
    while used < budget { let (a, b, k) = (rng.below(12), rng.below(12), rng.below(12)); let i = rng.below(12); let cut = rng.below(d); let y: V = (0..d).map(|j| if j == cut || rng.chance(0.7) { (p[a].1[j] + 0.6 * (p[b].1[j] - p[k].1[j])).clamp(0.0, 1.0) } else { p[i].1[j] }).collect(); let fy = f(&y); used += 1; if fy <= p[i].0 { p[i] = (fy, y); } }
    let b = p.into_iter().min_by(|a, b| a.0.total_cmp(&b.0)).unwrap_or((f64::NAN, vec![]));
    (b.1, b.0, used)
}
/// Gaussian-process search with expected improvement.
fn bayes(f: F, d: usize, budget: usize, rng: &mut Rng) -> (V, f64, usize) {
    let mut xs: Vec<V> = (0..2 * d + 2).map(|i| (0..d).map(|j| radical(i + 1, [2, 3, 5, 7, 11, 13][j % 6])).collect()).collect();
    let mut ys: V = xs.iter().map(|x| f(x)).collect();
    let ker = |a: &V, b: &V| (-a.iter().zip(b).map(|(p, q)| (p - q) * (p - q)).sum::<f64>() / (2.0 * 0.09 * d as f64)).exp();
    while ys.len() < budget {
        let n = ys.len();
        let mean = ys.iter().sum::<f64>() / n as f64;
        let sd = (ys.iter().map(|y| (y - mean).powi(2)).sum::<f64>() / n as f64).sqrt().max(1e-9);
        let mut k = Mat::zeros(n, n);
        for i in 0..n { for j in 0..n { k.set(i, j, c(ker(&xs[i], &xs[j]) + if i == j { 1e-6 } else { 0.0 }, 0.0)); } }
        let mut inv = Mat::zeros(n, n);
        for j in 0..n { let e: Vec<_> = (0..n).map(|i| c(f64::from(u8::from(i == j)), 0.0)).collect(); if let Some(s) = solve(&k, &e) { for i in 0..n { inv.set(i, j, s[i]); } } }
        let al: V = (0..n).map(|i| (0..n).map(|j| inv.at(i, j).re * (ys[j] - mean) / sd).sum()).collect();
        let best = (ys.iter().copied().fold(f64::INFINITY, f64::min) - mean) / sd;
        let lead = xs[(0..n).min_by(|a, b| ys[*a].total_cmp(&ys[*b])).unwrap_or(0)].clone();
        let pickx = (0..300).map(|t| -> V { if t % 3 == 0 { lead.iter().map(|v| (v + 0.05 * rng.normal()).clamp(0.0, 1.0)).collect() } else { (0..d).map(|_| rng.f64()).collect() } }).map(|x| { let q: V = xs.iter().map(|y| ker(&x, y)).collect(); let m: f64 = q.iter().zip(&al).map(|(a, b)| a * b).sum(); let v = (1.0 - (0..n).map(|i| q[i] * (0..n).map(|j| inv.at(i, j).re * q[j]).sum::<f64>()).sum::<f64>()).max(1e-12).sqrt(); let z = (best - m) / v; ((best - m) * phi(z) + v * (-z * z / 2.0).exp() / 2.5066, x) }).max_by(|a, b| a.0.total_cmp(&b.0)).map(|x| x.1).unwrap_or(lead);
        ys.push(f(&pickx)); xs.push(pickx);
    }
    let b = (0..ys.len()).min_by(|a, b| ys[*a].total_cmp(&ys[*b])).unwrap_or(0);
    (xs[b].clone(), ys[b], ys.len())
}
/// Central composite design with a least-squares quadratic surface.
fn designed(f: F, d: usize) -> (V, f64, usize) {
    let mut xs = vec![vec![0.5; d]];
    for i in 0..d { for v in [0.0, 1.0] { let mut x = vec![0.5; d]; x[i] = v; xs.push(x); } }
    for s in 0..1usize << d { xs.push((0..d).map(|i| if s >> i & 1 == 1 { 0.85 } else { 0.15 }).collect()); }
    let ys: V = xs.iter().map(|x| f(x)).collect();
    let feat = |x: &[f64]| -> V { let mut v = vec![1.0]; v.extend(x); for i in 0..d { for j in 0..=i { v.push(x[i] * x[j]); } } v };
    let k = feat(&xs[0]).len();
    let rows: Vec<V> = xs.iter().map(|x| feat(x)).collect();
    let mut g = Mat::zeros(k, k);
    for i in 0..k { for j in 0..k { g.set(i, j, c(rows.iter().map(|r| r[i] * r[j]).sum::<f64>() + if i == j { 1e-8 } else { 0.0 }, 0.0)); } }
    let w = solve(&g, &(0..k).map(|i| c(rows.iter().zip(&ys).map(|(r, y)| r[i] * y).sum(), 0.0)).collect::<Vec<_>>()).unwrap_or_default();
    let surface = |x: &[f64]| feat(x).iter().zip(&w).map(|(a, b)| a * b.re).sum::<f64>();
    let (x, ..) = descend(&surface, d, 2000);
    let fx = f(&x);
    let b = (0..ys.len()).min_by(|a, b| ys[*a].total_cmp(&ys[*b])).unwrap_or(0);
    if ys[b] < fx { (xs[b].clone(), ys[b], ys.len() + 1) } else { (x, fx, ys.len() + 1) }
}
type Goal = Box<dyn Fn(&[f64]) -> f64>;
/// Objective on the unit box, its dimension, and the largest constraint violation at a point.
fn continuous_case(case: &str, r: &mut Rng) -> R<(Goal, usize, Goal)> {
    let none = || -> Goal { Box::new(|_| 0.0) };
    let u = |r: &mut Rng, n: usize, a: f64, b: f64| -> V { (0..n).map(|_| r.range(a, b)).collect() };
    Ok(match case {
        "radiotherapy" => { let d = 5; let m: Vec<V> = (0..8).map(|_| u(r, d, 0.0, 1.0)).collect(); let m2 = m.clone(); let dose = |m: &Vec<V>, x: &[f64]| -> V { m.iter().map(|r| r.iter().zip(x).map(|(a, b)| a * b).sum()).collect() }; (Box::new(move |x| dose(&m, x).iter().enumerate().map(|(i, v)| if i < 5 { (v - 1.2).powi(2) } else { 8.0 * (v - 1.0).max(0.0).powi(2) + 0.2 * v * v }).sum()), d, Box::new(move |x| dose(&m2, x)[5..].iter().map(|v| (v - 1.6).max(0.0)).fold(0.0, f64::max))) }
        "polymer_formulation" | "process_recipe" => { let d = 3; let (t, w) = (u(r, d, 0.15, 0.85), u(r, d, 2.0, 6.0)); let k = r.range(0.1, 0.4); (Box::new(move |x| x.iter().zip(&t).zip(&w).map(|((x, t), w)| w * (x - t).powi(2)).sum::<f64>() + k * (9.0 * (x[0] - t[0]) * (x[1] - 0.3)).sin() * x[2]), d, none()) }
        "drug_formulation" => { let d = 3; let t = u(r, d, 0.2, 0.8); let k = r.range(-1.0, 1.0); (Box::new(move |x| x.iter().zip(&t).map(|(x, t)| 2.0 * (x - t).powi(2)).sum::<f64>() + k * x[0] * x[1] + 0.2 * (x[0] + x[1] + x[2] - 1.8).max(0.0)), d, Box::new(|x| (x.iter().sum::<f64>() - 2.8).max(0.0))) }
        "mineral_processing" => { let (a, b, e) = (r.range(2.0, 5.0), r.range(0.4, 0.8), r.range(0.1, 0.3)); (Box::new(move |x| { let rec = 1.0 - (-a * (0.2 + x[0]) * (0.3 + x[1])).exp(); let grade = 1.0 - b * x[1] * x[1]; e * (1.0 + 2.0 * x[0]).powf(1.5) - 2.0 * rec * grade + 5.0 * (0.55 - grade).max(0.0) }), 2, Box::new(move |x| (0.5 - (1.0 - b * x[1] * x[1])).max(0.0))) }
        "power_flow" => {
            // three buses; two generators set power and voltage, Gauss–Seidel solves the network
            let (p, q) = (r.range(0.8, 1.4), r.range(0.2, 0.5));
            let (c1, c2) = (r.range(1.0, 2.0), r.range(0.5, 1.5));
            let flow = move |x: &[f64]| -> (f64, f64, f64) { let (g2, v1, v2) = (1.2 * x[0], 0.95 + 0.1 * x[1], 0.95 + 0.1 * x[2]); let y = c(1.0, -8.0); let (mut e2, mut e3) = (c(v2, 0.0), c(1.0, 0.0)); let e1 = c(v1, 0.0); for _ in 0..80 { let i2 = (e2 - e1) * y + (e2 - e3) * y; let q2 = (e2 * i2.conj()).im; let s = c(g2, -q2) * e2.conj().inv(); e2 = (s + (e1 + e3) * y) * (y.scale(2.0)).inv(); e2 = e2.scale(v2 / e2.abs()); let l = c(-p, q) * e3.conj().inv(); e3 = (l + (e1 + e2) * y) * (y.scale(2.0)).inv(); } let s1 = e1 * ((e1 - e2) * y + (e1 - e3) * y).conj(); let line = ((e1 - e3) * y).abs().max(((e2 - e3) * y).abs()); (s1.re, e3.abs(), line) };
            (Box::new(move |x| { let (g1, v, l) = flow(x); let g2 = 1.2 * x[0]; c1 * g1 * g1 + c1 * g1 + c2 * g2 * g2 + 1.2 * g2 + 200.0 * ((0.95 - v).max(0.0).powi(2) + (v - 1.05).max(0.0).powi(2) + (l - 1.2).max(0.0).powi(2)) }), 3, Box::new(move |x| { let (_, v, l) = flow(x); (0.95 - v).max(v - 1.05).max(l - 1.2).max(0.0) }))
        }
        "water_distribution" => { let (d, p) = (u(r, 4, 0.5, 1.0), u(r, 4, 0.5, 2.0)); let d2 = d.clone(); let short = |d: &V, x: &[f64]| -> f64 { let mut tank = 0.5; let mut s = 0.0f64; for (q, x) in d.iter().zip(x) { tank += 1.3 * x - q; s = s.max(0.2 - tank).max(tank - 1.2); } s.max(0.0) }; (Box::new(move |x| x.iter().zip(&p).map(|(x, p)| p * x.powi(3)).sum::<f64>() + 30.0 * short(&d, x)), 4, Box::new(move |x| short(&d2, x))) }
        "building_energy" | "data_center_cooling" => {
            // thermal model over six steps; the first keeps comfort, the second caps temperature with a cubic fan
            let hot = case == "data_center_cooling";
            let (w, p) = (u(r, 6, 0.4, 1.0), u(r, 6, 0.5, 2.0));
            let (w2, p2) = (w.clone(), p);
            let temp = move |w: &V, x: &[f64]| -> V { let mut t = 0.6; w.iter().zip(x).map(|(w, x)| { t = 0.8 * t + 0.3 * w - 0.35 * x + 0.12; t }).collect() };
            (Box::new(move |x| { let t = temp(&w, x); if hot { x.iter().map(|x| x.powi(3)).sum::<f64>() + 25.0 * t.iter().map(|t| (t - 0.85).max(0.0).powi(2)).sum::<f64>() } else { x.iter().zip(&p2).map(|(x, p)| 0.3 * p * x).sum::<f64>() + 6.0 * t.iter().map(|t| (t - 0.6).powi(2)).sum::<f64>() } }), 6, Box::new(move |x| temp(&w2, x).iter().map(|t| (t - 1.0).max(0.0)).fold(0.0, f64::max)))
        }
        "composite_layup" => { let (l, s) = (r.range(0.6, 1.4), r.range(0.3, 0.9)); (Box::new(move |x| { let mut stiff = 0.0; let mut shear = 0.0; for (i, v) in x.iter().enumerate() { let a = (v * 3.999).floor() * std::f64::consts::FRAC_PI_4; let z = ((x.len() - i) as f64).powi(3) - ((x.len() - i - 1) as f64).powi(3); stiff += z * (l * a.cos().powi(4) + 0.1); shear += z * s * (a.sin() * a.cos()).powi(2) * 4.0; } let n = (x.len() as f64).powi(3); -(stiff / n).min(shear / n * 1.5) }), 5, none()) }
        "conformer_search" => { let (a, b, k) = (u(r, 3, 0.5, 1.5), u(r, 3, 0.0, 1.0), r.range(0.3, 0.9)); (Box::new(move |x| { let t: V = x.iter().map(|v| v * std::f64::consts::TAU).collect(); (0..3).map(|i| a[i] * (1.0 + (3.0 * t[i] + b[i]).cos())).sum::<f64>() + k * ((t[0] - t[1]).cos() + (t[1] - t[2]).cos()) }), 3, none()) }
        "history_matching" => { let t = u(r, 3, 0.2, 0.8); let model = |x: &[f64]| -> V { (0..8).map(|k| { let s = k as f64 * 0.4; (0.5 + x[0]) * (-(0.2 + x[1]) * s).exp() + 0.5 * x[2] * s / (1.0 + s) }).collect() }; let data: V = model(&t).iter().map(|v| v + 0.01 * r.normal()).collect(); (Box::new(move |x| model(x).iter().zip(&data).map(|(a, b)| (a - b).powi(2) / 1e-4).sum::<f64>() / 8.0), 3, none()) }
        o => return Err(format!("unknown use case '{o}'; use cases: {}", CONT.iter().map(|x| x.0).collect::<Vec<_>>().join(", "))),
    })
}
const CONT: &[(&str, &str, &str)] = &[("radiotherapy", "dose penalty", "convex optimisation (projected gradient)"), ("polymer_formulation", "distance from property target", "Bayesian optimisation"), ("process_recipe", "negative yield", "Bayesian optimisation"), ("drug_formulation", "instability plus cost", "design of experiments with a response surface"), ("mineral_processing", "energy less recovery value", "gradient process optimiser"), ("power_flow", "generation cost with network limits", "AC optimal power flow (penalty gradient)"), ("water_distribution", "pumping cost with tank limits", "gradient hydraulic optimiser"), ("building_energy", "energy plus discomfort", "model predictive control"), ("data_center_cooling", "fan energy with temperature limit", "model predictive control"), ("composite_layup", "negative laminate strength", "evolutionary search"), ("conformer_search", "torsion energy", "multi-start conformer search"), ("history_matching", "normalised data mismatch", "ensemble Kalman filter")];
fn control_benchmark(a: &J) -> R {
    let case = a.s("use_case")?;
    let info = CONT.iter().find(|x| x.0 == case).ok_or_else(|| format!("unknown use case '{case}'; use cases: {}", CONT.iter().map(|x| x.0).collect::<Vec<_>>().join(", ")))?;
    let count = a.u_max("instances", 10, 30)?.max(3);
    let budget = a.u_max("evaluations", 200, 1000)?.max(40);
    let seed = a.u_max("seed", 1, 1_000_000)? as u64;
    let t0 = Instant::now();
    let (mut bv, mut hv, mut diff, mut bt, mut ht, mut vio, mut rows) = (vec![], vec![], vec![], 0.0, 0.0, 0, vec![]);
    for k in 0..count as u64 {
        let mut rng = Rng::new(seed * 7_000_003 + k);
        let (f, d, broken) = continuous_case(case, &mut rng)?;
        let budget = if matches!(case, "polymer_formulation" | "process_recipe") { budget.min(40) } else { budget };
        let t = Instant::now();
        let mut minima = None;
        let base = match case {
            "polymer_formulation" | "process_recipe" => bayes(&*f, d, budget, &mut rng),
            "drug_formulation" => designed(&*f, d),
            "composite_layup" => evolve(&*f, d, budget, &mut rng),
            "conformer_search" => { let (mut best, mut used, mut set): ((V, f64), usize, Vec<V>) = ((vec![], f64::INFINITY), 0, vec![]); for _ in 0..8 { let s: V = (0..d).map(|_| rng.f64()).collect(); let g = |x: &[f64]| f(&x.iter().zip(&s).map(|(a, b)| (a + b) % 1.0).collect::<V>()); let (x, v, n) = descend(&g, d, budget / 8); let x: V = x.iter().zip(&s).map(|(a, b)| (a + b) % 1.0).collect(); used += n; if set.iter().all(|y: &V| y.iter().zip(&x).any(|(a, b)| { let q = (a - b).abs(); q.min(1.0 - q) > 0.05 })) { set.push(x.clone()); } if v < best.1 { best = (x, v); } } minima = Some(set.len()); (best.0, best.1, used) }
            "history_matching" => { // ensemble smoother with several assimilation steps on the residual
                let n = 20; let mut e: Vec<V> = (0..n).map(|_| (0..d).map(|_| rng.f64()).collect()).collect(); let mut used = 0;
                for _ in 0..(budget / n).max(2) { let y: V = e.iter().map(|x| f(x)).collect(); used += n; let mut o: Vec<usize> = (0..n).collect(); o.sort_by(|a, b| y[*a].total_cmp(&y[*b])); let m: V = (0..d).map(|j| o[..n / 2].iter().map(|i| e[*i][j]).sum::<f64>() / (n / 2) as f64).collect(); let s: V = (0..d).map(|j| (o[..n / 2].iter().map(|i| (e[*i][j] - m[j]).powi(2)).sum::<f64>() / (n / 2) as f64).sqrt()).collect(); let keep = e[o[0]].clone(); e = (0..n).map(|i| if i == 0 { keep.clone() } else { (0..d).map(|j| (m[j] + 1.1 * s[j] * rng.normal()).clamp(0.0, 1.0)).collect() }).collect(); }
                let b = e[0].clone(); let v = f(&b); (b, v, used + 1) }
            _ => descend(&*f, d, budget),
        };
        bt += t.elapsed().as_secs_f64() * 1e3;
        let t = Instant::now();
        let hy = hybrid(&*f, d, budget, &mut rng);
        ht += t.elapsed().as_secs_f64() * 1e3;
        vio += usize::from(broken(&hy.0) > 0.02);
        diff.push(hy.1 - base.1); bv.push(base.1); hv.push(hy.1);
        rows.push(obj! {"baseline" => base.1, "hybrid" => hy.1, "baseline_evaluations" => base.2, "hybrid_evaluations" => hy.2, "baseline_violation" => broken(&base.0), "hybrid_violation" => broken(&hy.0), "distinct_minima" => minima});
    }
    let (_, lo, hi) = interval(&diff);
    Ok(obj! {"use_case" => case, "metric" => info.1, "lower_is_better" => true, "instances" => obj! {"kind" => "synthetic, held out", "count" => count, "seed" => seed as usize}, "baseline" => obj! {"name" => info.2, "objective" => ci_json(&bv), "mean_ms" => bt / count as f64},
        "quantum_route" => obj! {"method" => "local quadratic model solved as a QUBO by simulated annealing on this computer; no quantum hardware", "objective" => ci_json(&hv), "mean_ms" => ht / count as f64, "constraint_violations" => vio}, "difference" => ci_json(&diff),
        "verdict" => if lo > 0.0 { "the classical baseline is better on these instances" } else if hi < 0.0 { "the hybrid search is better than this baseline on these instances; it ran on a classical computer" } else { "no reliable difference on these instances" }, "cost" => obj! {"amount" => 0.0, "currency" => "USD", "note" => "local run; no provider was used"}, "end_to_end_ms" => t0.elapsed().as_secs_f64() * 1e3, "results" => J::Arr(rows)})
}
/// Linear systems from inversion and flow problems: polynomial inverse against a classical solver.
fn field_benchmark(a: &J) -> R {
    let case = a.s("use_case")?;
    let n = a.u_max("size", 16, 64)?.max(4);
    let count = a.u_max("instances", 6, 20)?.max(3);
    let degree = a.u_max("degree", 60, 2000)?.max(2);
    let mut rng = Rng::new(a.u_max("seed", 1, 1_000_000)? as u64);
    let t0 = Instant::now();
    let (mut qe, mut ce, mut rows, mut mq, mut mc) = (vec![], vec![], vec![], 0.0, 0.0);
    let base = match case { "seismic_inversion" => "adjoint-state conjugate gradients", "engine_flow" => "tridiagonal finite-difference flow solver", o => return Err(format!("unknown use case '{o}'; use seismic_inversion or engine_flow")) };
    for _ in 0..count {
        let peclet = rng.range(0.1, 0.8);
        let m: Vec<V> = if case == "engine_flow" { (0..n).map(|i| (0..n).map(|j| if i == j { 2.0 } else if j + 1 == i { -1.0 - peclet } else if i + 1 == j { -1.0 + peclet } else { 0.0 }).collect()).collect() } else { (0..n).map(|i| (0..n).map(|j| { let x = i as f64 - j as f64; (1.0 - x * x / 2.0) * (-x * x / 4.0).exp() + if i == j { 0.6 } else { 0.0 } }).collect()).collect() };
        let truth: V = (0..n).map(|i| (i as f64 / n as f64 * 6.0 + rng.f64()).sin()).collect();
        let mul = |m: &Vec<V>, x: &V, t: bool| -> V { (0..n).map(|i| (0..n).map(|j| if t { m[j][i] } else { m[i][j] } * x[j]).sum()).collect() };
        let b = mul(&m, &truth, false);
        let dotv = |a: &V, b: &V| a.iter().zip(b).map(|(x, y)| x * y).sum::<f64>();
        let err = |x: &V| (x.iter().zip(&truth).map(|(a, b)| (a - b).powi(2)).sum::<f64>() / dotv(&truth, &truth)).sqrt();
        let t = Instant::now();
        let classical = if case == "engine_flow" { let (mut cp, mut dp) = (vec![0.0; n], vec![0.0; n]); for i in 0..n { let lo = if i > 0 { m[i][i - 1] } else { 0.0 }; let q = m[i][i] - lo * if i > 0 { cp[i - 1] } else { 0.0 }; cp[i] = if i + 1 < n { m[i][i + 1] / q } else { 0.0 }; dp[i] = (b[i] - lo * if i > 0 { dp[i - 1] } else { 0.0 }) / q; } for i in (0..n - 1).rev() { dp[i] -= cp[i] * dp[i + 1]; } dp } else { let mut x = vec![0.0; n]; let mut r = mul(&m, &b, true); let mut p = r.clone(); let mut rr = dotv(&r, &r); for _ in 0..4 * n { let ap = mul(&m, &p, false); let al = rr / dotv(&ap, &ap).max(1e-300); let g = mul(&m, &ap, true); for i in 0..n { x[i] += al * p[i]; r[i] -= al * g[i]; } let nr = dotv(&r, &r); if nr < 1e-26 { break; } for i in 0..n { p[i] = r[i] + nr / rr * p[i]; } rr = nr; } x };
        mc += t.elapsed().as_secs_f64() * 1e3;
        let t = Instant::now();
        // Chebyshev series of 1/x on [1/κ, 1] applied through the block-encoded normal equations
        let g: Vec<V> = (0..n).map(|i| (0..n).map(|j| (0..n).map(|k| m[k][i] * m[k][j]).sum()).collect()).collect();
        let (ev, _) = crate::num::eigh(&Mat::real(n, n, &g.concat()));
        let (l, h) = (ev[0].max(1e-14), ev[n - 1]);
        let kappa = (h / l).sqrt();
        let rhs = mul(&m, &b, true);
        let (mid, half) = ((h + l) / 2.0, (h - l) / 2.0);
        let sigma = mid / half;
        let mut x: V = vec![0.0; n];
        let (mut res, mut rho) = (rhs.clone(), 1.0 / sigma);
        let mut step: V = res.iter().map(|v| v / mid).collect();
        for _ in 0..degree / 2 { for i in 0..n { x[i] += step[i]; } let q = mul(&g, &step, false); for i in 0..n { res[i] -= q[i]; } let nr = 1.0 / (2.0 * sigma - rho); for i in 0..n { step[i] = nr * rho * step[i] + 2.0 * nr / half * res[i]; } rho = nr; }
        mq += t.elapsed().as_secs_f64() * 1e3;
        let nx = dotv(&x, &x).sqrt();
        let p = (nx * l.sqrt() / dotv(&b, &b).sqrt()).powi(2).min(1.0);
        qe.push(err(&x)); ce.push(err(&classical));
        rows.push(obj! {"condition_number" => kappa, "polynomial_error" => qe[qe.len() - 1], "classical_error" => ce[ce.len() - 1], "success_probability" => p});
    }
    let better = interval(&qe).0 > 10.0 * interval(&ce).0;
    Ok(obj! {"use_case" => case, "metric" => "relative reconstruction error", "instances" => obj! {"kind" => "synthetic, held out", "count" => count}, "baseline" => obj! {"name" => base, "error" => ci_json(&ce), "mean_ms" => mc / count as f64},
        "quantum_route" => obj! {"method" => "polynomial inverse as used by quantum linear solvers, evaluated with matrices on this computer", "error" => ci_json(&qe), "block_encoding_queries" => degree, "qubits" => (n as f64).log2().ceil() as usize + 2, "readout_measurements_for_1_percent" => n * 10_000, "mean_ms" => mq / count as f64},
        "verdict" => if better { "the classical solver is more accurate and returns the whole field directly" } else { "same accuracy; the classical solver returns the whole field, a quantum device only samples from it" }, "constraints" => "the field satisfies the discretised equations to the stated error", "cost" => obj! {"amount" => 0.0, "currency" => "USD", "note" => "local run; no provider was used"}, "end_to_end_ms" => t0.elapsed().as_secs_f64() * 1e3, "results" => J::Arr(rows)})
}

pub const OPS: &[Op] = &[
    Op { name: "industry_benchmark", group: "Industry", summary: "Forty planning problems: QUBO route against an exact or named classical baseline on held-out instances", run: industry_benchmark,
        ids: "IND-005 IND-006 IND-008 IND-011 IND-023 IND-025 IND-031 IND-035 IND-037 IND-040 IND-041 IND-044 IND-046 IND-048 IND-052 IND-054 IND-057 IND-061 IND-062 IND-064 IND-066 IND-067 IND-068 IND-069 IND-071 IND-072 IND-074 IND-075 IND-076 IND-077 IND-078 IND-086 IND-089 IND-090 IND-092 IND-097 IND-098 IND-105 IND-106 IND-110 V2-144", partial: "", example: r#"{"use_case":"unit_commitment","instances":4,"sweeps":60}"# },
    Op { name: "risk_benchmark", group: "Industry", summary: "Pricing, tail risk, exposure and reserves: amplitude estimation against sampling baselines", run: risk_benchmark,
        ids: "IND-002 IND-004 IND-007 IND-009 IND-013", partial: "AR-291", example: r#"{"use_case":"derivative_pricing","instances":4,"depth":4}"# },
    Op { name: "iterative_amplitude", group: "Algorithms", summary: "Iterative amplitude estimation with a confidence interval and no phase register", run: iterative_amplitude,
        ids: "AR-038", partial: "", example: r#"{"qubits":5,"marked":[3,11,17],"precision":0.01}"# },
    Op { name: "control_benchmark", group: "Industry", summary: "Continuous design and control problems: hybrid QUBO search against a named classical method", run: control_benchmark,
        ids: "IND-017 IND-020 IND-026 IND-030 IND-036 IND-038 IND-045 IND-055 IND-083 IND-094 IND-096 IND-108", partial: "", example: r#"{"use_case":"building_energy","instances":3,"evaluations":80}"# },
    Op { name: "field_benchmark", group: "Industry", summary: "Seismic inversion and flow fields: polynomial inverse against adjoint and finite-difference solvers", run: field_benchmark,
        ids: "IND-047 IND-056", partial: "", example: r#"{"use_case":"engine_flow","size":8,"instances":3}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn call(o: &str, a: J) -> J { crate::call(o, &a).unwrap_or_else(|e| panic!("{o} {a}: {e}")) }
    fn at<'a>(j: &'a J, p: &str) -> &'a J { p.split('/').fold(j, |j, k| j.get(k).unwrap_or_else(|| panic!("no {k} in {j}"))) }
    fn f(j: &J, p: &str) -> f64 { at(j, p).as_f64().unwrap_or_else(|| panic!("{p}")) }
    #[test]
    fn industry_benchmark__every_case_is_solved_and_compared() {
        std::thread::scope(|s| {
            for part in CASES.chunks(CASES.len().div_ceil(4)) { s.spawn(move || for case in part {
                let r = call("industry_benchmark", obj! {"use_case" => case.0, "instances" => 4, "sweeps" => 100});
                assert!(at(&r, "baseline").b_or("proven_optimal", false), "{}", case.0);
                assert_eq!(f(&r, "baseline/objective/instances"), 4.0);
                // the proven optimum can never be beaten, by the quantum route or by a feasible named method
                if at(&r, "quantum_route/relative_gap") != &J::Null { assert!(f(&r, "quantum_route/relative_gap/mean") >= -1e-9, "{}", case.0); }
                assert!(f(&r, "end_to_end_ms") > 0.0 && f(&r, "cost/amount") == 0.0 && r.s("verdict").is_ok());
                for x in r.arr("results").unwrap() { let ok = x.get("quantum_route").unwrap() != &J::Null; assert_eq!(ok, x.arr("broken_constraints").unwrap().is_empty()); }
            }); }
        });
    }
    #[test]
    fn industry_benchmark__named_methods_agree_with_the_optimum() {
        // these named baselines are exact for their problem class, so they must match branch and bound
        for case in ["factory_layout", "fulfillment_assignment", "grid_restoration", "advertising_allocation"] { let r = call("industry_benchmark", obj! {"use_case" => case, "instances" => 6, "sweeps" => 20}); let g = at(&r, "baseline/named_method_gap"); assert!(f(g, "mean").abs() < 1e-9, "{case} {g}"); }
        // relaxations and bounds are never worse than the integer optimum
        for case in ["refinery_blending", "food_formulation", "network_routing", "crew_pairing", "trade_execution"] { let r = call("industry_benchmark", obj! {"use_case" => case, "instances" => 6, "sweeps" => 20}); assert!(f(&r, "baseline/named_method_gap/mean") <= 1e-9, "{case}"); }
        for case in ["warehouse_picking", "spectrum_assignment"] { let r = call("industry_benchmark", obj! {"use_case" => case, "instances" => 6, "sweeps" => 20}); assert!(f(&r, "baseline/named_method_gap/mean") >= -1e-9, "{case}"); }
    }
    #[test]
    fn risk_benchmark__errors_against_the_reference() {
        for case in ["derivative_pricing", "market_var", "counterparty_exposure", "catastrophe_tail", "reserve_estimate"] {
            let r = call("risk_benchmark", obj! {"use_case" => case, "instances" => 8, "grid_qubits" => 8});
            assert!(f(&r, "quantum_route/absolute_error/mean") < 0.05 && f(&r, "baseline/absolute_error/mean") < 0.2, "{case} {}", at(&r, "quantum_route"));
        }
        // more oracle calls shrink the estimation error faster than sampling does
        let e = |d: usize| { let mut g = Rng::new(5); let v: V = (0..60).map(|_| (mlae(0.3, d, 64, &mut g).0 - 0.3).abs()).collect(); interval(&v).0 };
        assert!(e(7) < e(3) / 6.0, "{} {}", e(7), e(3));
        assert!((phi(1.0) - 0.841_344_746).abs() < 1e-8);
    }
    #[test]
    fn iterative_amplitude__interval_holds_the_truth() {
        let mut inside = 0;
        for s in 0..20 { if let Ok(r) = crate::call("iterative_amplitude", &obj! {"qubits" => 5, "marked" => vec![3, 11, 17], "precision" => 0.005, "seed" => s}) { let i = r.floats("interval").unwrap(); inside += usize::from(i[0] <= 3.0 / 32.0 && 3.0 / 32.0 <= i[1]); assert!((i[1] - i[0]) / 2.0 <= 0.005 + 1e-12 && f(&r, "oracle_calls") < f(&r, "classical_samples_for_same_interval")); } }
        assert!(inside >= 18, "{inside}");
    }
    #[test]
    fn control_benchmark__every_case_runs_with_both_methods() {
        for case in CONT { let r = call("control_benchmark", obj! {"use_case" => case.0, "instances" => 3, "evaluations" => 160}); assert!(f(&r, "baseline/objective/mean").is_finite() && f(&r, "quantum_route/objective/mean").is_finite() && r.s("verdict").is_ok(), "{}", case.0); for x in r.arr("results").unwrap() { assert!(x.f("hybrid_evaluations").unwrap() <= 175.0); } }
        // a convex bowl is solved by both searches
        let bowl = |x: &[f64]| x.iter().map(|v| (v - 0.3).powi(2)).sum::<f64>();
        assert!(descend(&bowl, 4, 400).1 < 1e-8 && hybrid(&bowl, 4, 400, &mut Rng::new(1)).1 < 1e-3);
    }
    #[test]
    fn field_benchmark__error_falls_with_degree() {
        for case in ["seismic_inversion", "engine_flow"] { let e = |d: usize| f(&call("field_benchmark", obj! {"use_case" => case, "degree" => d, "instances" => 3, "size" => 12}), "quantum_route/error/mean"); let (a, b) = (e(10), e(400)); assert!(b < a && b < 1e-3, "{case} {a} {b}"); }
        assert!(f(&ex("field_benchmark"), "baseline/error/mean") < 1e-9);
    }
}
