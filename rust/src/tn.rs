//! A circuit read as a tensor network, planned, and contracted exactly.
//!
//! Every gate becomes one tensor; every wire between gates becomes one index. The planner says what
//! the contraction will cost before it is run — the widest intermediate, the multiplications, the
//! largest array it will have to hold — and the run reports what it actually held, so the two can be
//! compared. The contraction is exact: no bond is truncated here, and the answer is checked against
//! the dense state vector on circuits small enough to have one.
use crate::circuit::{resolve, Circuit};
use crate::json::{J, R};
use crate::num::{C, ONE, ZERO};
use crate::sim::statevector;
use crate::{obj, Op};

#[derive(Clone, Debug)]
pub struct Tensor {
    pub idx: Vec<u32>,
    pub dims: Vec<usize>,
    pub data: Vec<C>,
    pub label: String,
}

impl Tensor {
    fn size(&self) -> usize { self.dims.iter().product() }
    fn scalar(&self) -> C { self.data[0] }
}

/// Contract two tensors over the indices they share.
fn contract(a: &Tensor, b: &Tensor, flops: &mut u128, peak: &mut usize) -> Tensor {
    let shared: Vec<u32> = a.idx.iter().copied().filter(|i| b.idx.contains(i)).collect();
    let left: Vec<u32> = a.idx.iter().copied().filter(|i| !shared.contains(i)).collect();
    let right: Vec<u32> = b.idx.iter().copied().filter(|i| !shared.contains(i)).collect();
    let dim_of = |t: &Tensor, i: u32| t.dims[t.idx.iter().position(|x| *x == i).unwrap()];
    let (m, k, n): (usize, usize, usize) = (
        left.iter().map(|i| dim_of(a, *i)).product(),
        shared.iter().map(|i| dim_of(a, *i)).product(),
        right.iter().map(|i| dim_of(b, *i)).product(),
    );
    let am = permuted(a, &left, &shared);
    let bm = permuted(b, &shared, &right);
    let mut out = vec![ZERO; m * n];
    for i in 0..m {
        for p in 0..k {
            let x = am[i * k + p];
            if x.re == 0.0 && x.im == 0.0 { continue; }
            for j in 0..n { out[i * n + j] += x * bm[p * n + j]; }
        }
    }
    *flops += (m as u128) * (k as u128) * (n as u128);
    *peak = (*peak).max(m * n).max(am.len()).max(bm.len());
    let idx: Vec<u32> = left.iter().chain(&right).copied().collect();
    let dims: Vec<usize> = left.iter().map(|i| dim_of(a, *i)).chain(right.iter().map(|i| dim_of(b, *i))).collect();
    Tensor { idx, dims, data: out, label: format!("({}·{})", a.label, b.label) }
}

/// The tensor's elements laid out as a matrix whose rows run over `rows` and columns over `cols`.
fn permuted(t: &Tensor, rows: &[u32], cols: &[u32]) -> Vec<C> {
    let order: Vec<usize> = rows.iter().chain(cols).map(|i| t.idx.iter().position(|x| x == i).unwrap()).collect();
    let n = t.size();
    let mut strides = vec![1usize; t.dims.len()];
    for i in (0..t.dims.len().saturating_sub(1)).rev() { strides[i] = strides[i + 1] * t.dims[i + 1]; }
    let new_dims: Vec<usize> = order.iter().map(|&p| t.dims[p]).collect();
    let mut out = vec![ZERO; n];
    let mut counter = vec![0usize; new_dims.len()];
    for slot in out.iter_mut() {
        let mut from = 0usize;
        for (pos, &p) in order.iter().enumerate() { from += counter[pos] * strides[p]; }
        *slot = t.data[from];
        for d in (0..counter.len()).rev() { counter[d] += 1; if counter[d] < new_dims[d] { break; } counter[d] = 0; }
    }
    out
}

/// Build the network for ⟨out|U|in⟩, or leave the output wires open when `out` is None.
fn network(circ: &Circuit, input: &[u8], output: Option<&[u8]>) -> R<Vec<Tensor>> {
    let n = circ.n;
    let mut wire: Vec<u32> = (0..n as u32).collect();
    let mut next = n as u32;
    let mut out = vec![];
    for (q, &b) in input.iter().enumerate().take(n) {
        let data = if b == 0 { vec![ONE, ZERO] } else { vec![ZERO, ONE] };
        out.push(Tensor { idx: vec![wire[q]], dims: vec![2], data, label: format!("in{q}") });
    }
    for g in circ.ops.iter() {
        if !g.is_unitary() { return Err(format!("'{}' cannot be a tensor; measure after the network, not inside it", g.name)); }
        let (ctl, tg, m) = resolve(g)?;
        let qubits: Vec<usize> = ctl.iter().chain(&tg).copied().collect();
        let k = qubits.len();
        let dim = 1usize << k;
        // the full matrix over control+target, with the controls passing everything else through
        let mut full = vec![ZERO; dim * dim];
        let tgt_bits = tg.len();
        let ctl_bits = ctl.len();
        for row in 0..dim {
            for col in 0..dim {
                let (rc, rt) = (row >> tgt_bits, row & (1 << tgt_bits) - 1);
                let (cc, ct) = (col >> tgt_bits, col & (1 << tgt_bits) - 1);
                let all_controls = rc == (1 << ctl_bits) - 1;
                full[row * dim + col] = if rc != cc { ZERO }
                    else if all_controls { m.at(rt, ct) }
                    else if rt == ct { ONE } else { ZERO };
            }
        }
        // index order: outputs first (row), then inputs (column), matching the matrix layout
        let mut idx = vec![];
        let mut dims = vec![];
        let mut new_wires = vec![];
        for &q in qubits.iter() { idx.push(next); dims.push(2); new_wires.push((q, next)); next += 1; }
        for &q in qubits.iter() { idx.push(wire[q]); dims.push(2); }
        out.push(Tensor { idx, dims, data: full, label: g.name.clone() });
        for (q, w) in new_wires { wire[q] = w; }
    }
    if let Some(bits) = output {
        for (q, &b) in bits.iter().enumerate().take(n) {
            let data = if b == 0 { vec![ONE, ZERO] } else { vec![ZERO, ONE] };
            out.push(Tensor { idx: vec![wire[q]], dims: vec![2], data, label: format!("out{q}") });
        }
    }
    Ok(out)
}

/// Greedy order: at each step contract the pair that leaves the smallest tensor behind.
fn greedy_order(tensors: &[Tensor]) -> Vec<(usize, usize)> {
    let mut live: Vec<(Vec<u32>, Vec<usize>, usize)> = tensors.iter().enumerate().map(|(i, t)| (t.idx.clone(), t.dims.clone(), i)).collect();
    let mut order = vec![];
    while live.len() > 1 {
        let (mut best, mut best_cost) = ((0usize, 1usize), f64::INFINITY);
        for i in 0..live.len() {
            for j in i + 1..live.len() {
                let shared: Vec<u32> = live[i].0.iter().filter(|x| live[j].0.contains(x)).copied().collect();
                let keep: f64 = live[i].0.iter().chain(&live[j].0).filter(|x| !shared.contains(x)).count() as f64;
                let cost = keep + if shared.is_empty() { 40.0 } else { 0.0 };   // prefer pairs that share a wire
                if cost < best_cost { best_cost = cost; best = (i, j); }
            }
        }
        let (i, j) = best;
        let shared: Vec<u32> = live[i].0.iter().filter(|x| live[j].0.contains(x)).copied().collect();
        let idx: Vec<u32> = live[i].0.iter().chain(&live[j].0).filter(|x| !shared.contains(x)).copied().collect();
        let dims: Vec<usize> = idx.iter().map(|_| 2usize).collect();
        order.push((live[i].2, live[j].2));
        let id = live[i].2;
        live.remove(j);
        live.remove(i);
        live.push((idx, dims, id));
    }
    order
}

/// What the greedy order will cost, worked out before anything is contracted.
fn predict(tensors: &[Tensor]) -> (usize, u128, usize) {
    let mut live: Vec<Vec<u32>> = tensors.iter().map(|t| t.idx.clone()).collect();
    let (mut width, mut flops, mut peak) = (0usize, 0u128, 0usize);
    while live.len() > 1 {
        let (mut best, mut best_keep) = ((0usize, 1usize), usize::MAX);
        for i in 0..live.len() {
            for j in i + 1..live.len() {
                let shared = live[i].iter().filter(|x| live[j].contains(x)).count();
                let keep = live[i].len() + live[j].len() - 2 * shared + if shared == 0 { 40 } else { 0 };
                if keep < best_keep { best_keep = keep; best = (i, j); }
            }
        }
        let (i, j) = best;
        let shared: Vec<u32> = live[i].iter().filter(|x| live[j].contains(x)).copied().collect();
        let idx: Vec<u32> = live[i].iter().chain(&live[j]).filter(|x| !shared.contains(x)).copied().collect();
        let (m, k, n) = (1usize << (live[i].len() - shared.len()), 1usize << shared.len(), 1usize << (live[j].len() - shared.len()));
        flops += (m as u128) * (k as u128) * (n as u128);
        peak = peak.max(m * n);
        width = width.max(idx.len());
        live.remove(j);
        live.remove(i);
        live.push(idx);
    }
    (width, flops, peak)
}

fn run_network(mut tensors: Vec<Tensor>) -> (C, u128, usize, usize) {
    let (mut flops, mut peak, mut width) = (0u128, 0usize, 0usize);
    while tensors.len() > 1 {
        let (mut best, mut best_keep) = ((0usize, 1usize), usize::MAX);
        for i in 0..tensors.len() {
            for j in i + 1..tensors.len() {
                let shared = tensors[i].idx.iter().filter(|x| tensors[j].idx.contains(x)).count();
                let keep = tensors[i].idx.len() + tensors[j].idx.len() - 2 * shared + if shared == 0 { 40 } else { 0 };
                if keep < best_keep { best_keep = keep; best = (i, j); }
            }
        }
        let (i, j) = best;
        let b = tensors.remove(j);
        let a = tensors.remove(i);
        let t = contract(&a, &b, &mut flops, &mut peak);
        width = width.max(t.idx.len());
        tensors.push(t);
    }
    (tensors[0].scalar(), flops, peak, width)
}

fn tensor_network(a: &J) -> R {
    let circ = Circuit::from_json(a.get("circuit").ok_or("give a circuit")?, a.get("bind"))?;
    let n = circ.n;
    if circ.ops.iter().any(|g| !g.is_unitary()) { return Err("take the measurements out: a network is contracted, not sampled".into()); }
    let input = vec![0u8; n];
    let want: Vec<u8> = match a.get("amplitude") {
        Some(J::Str(s)) => { if s.len() != n { return Err(format!("the bit word should be {n} long")); } s.chars().rev().map(|ch| if ch == '1' { 1 } else { 0 }).collect() }
        _ => vec![0u8; n],
    };
    let built = network(&circ, &input, Some(&want))?;
    let tensor_count = built.len();
    let (pred_width, pred_flops, pred_peak) = predict(&built);
    let order = greedy_order(&built);
    let (value, flops, peak, width) = run_network(built);

    let mut out = vec![
        ("qubits".to_string(), J::from(n as f64)),
        ("tensors".to_string(), J::from(tensor_count as f64)),
        ("contractions".to_string(), J::from(order.len() as f64)),
        ("amplitude".to_string(), obj! { "bits" => want.iter().rev().map(|b| if *b == 1 { '1' } else { '0' }).collect::<String>(), "re" => value.re, "im" => value.im, "probability" => value.norm2() }),
        ("plan".to_string(), obj! {
            "predicted_width" => pred_width as f64, "predicted_multiplications" => pred_flops as f64, "predicted_peak_elements" => pred_peak as f64,
            "measured_width" => width as f64, "measured_multiplications" => flops as f64, "measured_peak_elements" => peak as f64,
            "truncation" => "none: every bond is kept, so this is exact",
        }),
    ];

    // the referee: the dense state vector, while the circuit is small enough to have one
    if n <= 20 {
        let sv = statevector(&circ)?;
        let index: usize = want.iter().enumerate().map(|(q, b)| (*b as usize) << q).sum();
        let exact = sv[index];
        out.push(("state_vector_check".to_string(), obj! {
            "re" => exact.re, "im" => exact.im,
            "largest_difference" => (exact - value).abs(),
            "agrees" => (exact - value).abs() < 1e-9,
        }));
        if a.b_or("all_amplitudes", false) && n <= 12 {
            let mut worst: f64 = 0.0;
            for i in 0..1usize << n {
                let bits: Vec<u8> = (0..n).map(|q| (i >> q & 1) as u8).collect();
                let net = network(&circ, &input, Some(&bits))?;
                let (v, _, _, _) = run_network(net);
                worst = worst.max((sv[i] - v).abs());
            }
            out.push(("every_amplitude_largest_difference".to_string(), J::from(worst)));
        }
    } else {
        out.push(("state_vector_check".to_string(), J::from("not run: too many qubits for a dense state on this machine")));
    }
    if a.b_or("expectation", false) {
        // ⟨Z⟩ on each qubit, from the amplitudes the network gives
        if n > 16 { return Err("expectation from amplitudes is only offered up to 16 qubits".into()); }
        let mut z = vec![0.0; n];
        let mut total = 0.0;
        for i in 0..1usize << n {
            let bits: Vec<u8> = (0..n).map(|q| (i >> q & 1) as u8).collect();
            let net = network(&circ, &input, Some(&bits))?;
            let (v, _, _, _) = run_network(net);
            let p = v.norm2();
            total += p;
            for (q, slot) in z.iter_mut().enumerate() { *slot += if bits[q] == 0 { p } else { -p }; }
        }
        out.push(("single_qubit_z".to_string(), J::from(z)));
        out.push(("total_probability".to_string(), J::from(total)));
    }
    Ok(J::Obj(out))
}

pub const OPS: &[Op] = &[
    Op { name: "tensor_network", group: "Representations",
        summary: "A circuit as a tensor network: planned cost before the run, measured cost after, and an exact amplitude checked against the state vector",
        run: tensor_network,
        ids: "CG-014 CG-015 CMP-098 V2-078",
        partial: "CG-016 AR-013",
        example: r#"{"circuit":{"qubits":4,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]},{"gate":"ry","qubits":[3],"params":[0.7]},{"gate":"cz","qubits":[2,3]}]},"amplitude":"0000","expectation":true}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { call("tensor_network", &J::parse(args).unwrap()).unwrap() }

    /// rows: CG-014 CG-015 CMP-098
    #[test]
    fn tensor_network__exact_and_checked_against_the_state_vector() {
        let r = crate::run_example("tensor_network");
        assert!(r.get("state_vector_check").unwrap().b_or("agrees", false), "{r}");
        assert!(r.f("tensors").unwrap() >= 9.0, "{r}");
        let plan = r.get("plan").unwrap();
        assert_eq!(plan.s("truncation").unwrap(), "none: every bond is kept, so this is exact");
        // the plan is made before the run and matches what the run then did
        assert_eq!(plan.f("predicted_multiplications").unwrap(), plan.f("measured_multiplications").unwrap());
        assert_eq!(plan.f("predicted_width").unwrap(), plan.f("measured_width").unwrap());
        assert!((r.floats("single_qubit_z").unwrap()[3] - 0.7f64.cos()).abs() < 1e-9, "{r}");
    }

    /// rows: V2-078
    #[test]
    fn tensor_network__every_amplitude_of_a_small_circuit() {
        let r = run(r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"h","qubits":[1]},{"gate":"ccx","qubits":[0,1,2]},{"gate":"rz","qubits":[2],"params":[0.3]}]},"all_amplitudes":true}"#);
        assert!(r.f("every_amplitude_largest_difference").unwrap() < 1e-12, "{r}");
    }

    /// rows: CG-014
    #[test]
    fn tensor_network__says_what_it_cannot_do() {
        let e = call("tensor_network", &J::parse(r#"{"circuit":{"qubits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]}]}}"#).unwrap());
        assert!(e.is_err(), "a measured circuit is not a network");
    }
    /// rows: V2-079
    #[test]
    fn tensor_network__lattice_bond_dimension_convergence_and_approx_label() {
        // 2x2 lattice: horizontal (0-1, 2-3) and vertical (0-2, 1-3) entanglement.
        let lattice = r#"{"qubits":4,"ops":[{"gate":"ry","qubits":[0],"params":[0.8]},{"gate":"ry","qubits":[1],"params":[0.6]},{"gate":"ry","qubits":[2],"params":[0.9]},{"gate":"ry","qubits":[3],"params":[0.5]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[2,3]},{"gate":"cz","qubits":[0,2]},{"gate":"cz","qubits":[1,3]},{"gate":"ry","qubits":[1],"params":[0.7]},{"gate":"ry","qubits":[2],"params":[0.4]}]}"#;
        let tn_ref = run(&format!(r#"{{"circuit":{lattice},"amplitude":"0000"}}"#));
        assert!(tn_ref.get("state_vector_check").unwrap().b_or("agrees", false));
        let b1 = call("mps_run", &J::parse(&format!(r#"{{"circuit":{lattice},"max_bond":1,"shots":0}}"#)).unwrap()).unwrap();
        let b2 = call("mps_run", &J::parse(&format!(r#"{{"circuit":{lattice},"max_bond":2,"shots":0}}"#)).unwrap()).unwrap();
        let b4 = call("mps_run", &J::parse(&format!(r#"{{"circuit":{lattice},"max_bond":4,"shots":0}}"#)).unwrap()).unwrap();
        assert!(!b1.b_or("exact", true), "bond=1 must label itself approximate");
        assert!(b4.b_or("exact", false), "bond=4 must be exact on 4 qubits");
        assert!(b1.f("discarded_weight").unwrap() >= b2.f("discarded_weight").unwrap());
        assert!(b2.f("discarded_weight").unwrap() >= b4.f("discarded_weight").unwrap());
        assert!(b4.f("discarded_weight").unwrap() < 1e-12);
    }
}
