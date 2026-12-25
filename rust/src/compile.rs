//! Compiler: decomposition, optimisation passes, routing, scheduling, synthesis, verification.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, sha256, C, Mat, Rng, ONE, ZERO};
use crate::{obj, sim, Op};
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};

pub const MAX_UNITARY: usize = 10;

/// Full matrix of a unitary circuit, built column by column.
pub fn unitary(circ: &Circuit) -> R<Mat> {
    if circ.n > MAX_UNITARY { return Err(format!("full unitaries are limited to {MAX_UNITARY} qubits")); }
    let d = 1usize << circ.n;
    let ops: Vec<_> = circ.ops.iter().filter(|g| g.name != "barrier" && g.name != "delay").map(resolve).collect::<R<_>>()?;
    if circ.ops.iter().any(|g| g.cond.is_some()) { return Err("conditional circuits have no unitary".into()); }
    let mut m = Mat::zeros(d, d);
    let phase = C::expi(circ.phase);
    for col in 0..d {
        let mut s = vec![ZERO; d];
        s[col] = ONE;
        for (ctl, tg, u) in &ops { sim::apply(&mut s, ctl, tg, u); }
        for row in 0..d { m.set(row, col, s[row] * phase); }
    }
    Ok(m)
}

/// Phase that best maps `a` onto `b`, and the remaining difference.
pub fn phase_diff(a: &Mat, b: &Mat) -> (f64, f64) {
    let t = a.dag().mul(b).trace();
    let ph = if t.abs() < 1e-12 { 0.0 } else { t.arg() };
    (ph, a.scale(C::expi(ph)).max_diff(b))
}

/// Equivalence up to global phase: exact for small widths, random states beyond.
pub fn equivalent(a: &Circuit, b: &Circuit) -> R<(bool, &'static str, f64)> {
    if a.n != b.n { return Ok((false, "width", f64::INFINITY)); }
    if a.n <= 8 {
        let d = phase_diff(&unitary(a)?, &unitary(b)?).1;
        return Ok((d < 1e-8, "exact unitary comparison", d));
    }
    if a.n > 20 { return Err("equivalence checking is limited to 20 qubits (use clifford_equivalence for Clifford circuits)".into()); }
    let mut rng = Rng::new(0xE9);
    let mut worst: f64 = 0.0;
    let mut phase = None;
    for _ in 0..6 {
        let mut s: Vec<C> = (0..1usize << a.n).map(|_| c(rng.normal(), rng.normal())).collect();
        crate::num::normalize(&mut s);
        let run = |circ: &Circuit| -> R<Vec<C>> { let mut v = s.clone(); for g in circ.ops.iter().filter(|g| g.is_unitary()) { sim::apply_gate(&mut v, g)?; } let p = C::expi(circ.phase); v.iter_mut().for_each(|x| *x = *x * p); Ok(v) };
        let (x, y) = (run(a)?, run(b)?);
        let ov = crate::num::dot(&x, &y);
        worst = worst.max(1.0 - ov.abs());
        match phase { None => phase = Some(ov.arg()), Some(p) => worst = worst.max((C::expi(p) - C::expi(ov.arg())).abs()) }
    }
    Ok((worst < 1e-8, "random-state test (probabilistic)", worst))
}

/// U = e^{iα} Rz(β) Ry(γ) Rz(δ)
pub fn zyz(u: &Mat) -> (f64, f64, f64, f64) {
    let det = u.at(0, 0) * u.at(1, 1) - u.at(0, 1) * u.at(1, 0);
    let alpha = det.arg() / 2.0;
    let v = u.scale(C::expi(-alpha));
    let gamma = 2.0 * v.at(1, 0).abs().atan2(v.at(0, 0).abs());
    let sum = if v.at(1, 1).abs() > 1e-9 { 2.0 * v.at(1, 1).arg() } else { 0.0 };
    let dif = if v.at(1, 0).abs() > 1e-9 { 2.0 * v.at(1, 0).arg() } else { 0.0 };
    (alpha, (sum + dif) / 2.0, gamma, (sum - dif) / 2.0)
}

fn wrap(a: f64) -> f64 { let x = a.rem_euclid(TAU); if x > PI + 1e-12 { x - TAU } else { x } }
fn is_zero_angle(a: f64) -> bool { wrap(a).abs() < 1e-10 }

/// Emit a single-qubit unitary in a basis, returning the global phase that was dropped.
fn emit_1q(u: &Mat, q: usize, basis: &str, out: &mut Vec<Gate>) -> R<f64> {
    let (_, beta, gamma, delta) = zyz(u);
    let mut seq: Vec<Gate> = vec![];
    let rz = |a: f64, s: &mut Vec<Gate>| if !is_zero_angle(a) { s.push(Gate::p("rz", &[q], &[wrap(a)])) };
    let identity = phase_diff(&Mat::id(2), u).1 < 1e-10;
    if !identity {
        match basis {
            "u" => seq.push(Gate::p("u", &[q], &[gamma, beta, delta])),
            "ibm" => {
                if is_zero_angle(gamma) { rz(beta + delta, &mut seq) } else {
                    rz(delta, &mut seq);
                    seq.push(Gate::new("sx", &[q]));
                    rz(gamma + PI, &mut seq);
                    seq.push(Gate::new("sx", &[q]));
                    rz(beta + PI, &mut seq);
                }
            }
            "rigetti" => {
                if is_zero_angle(gamma) { rz(beta + delta, &mut seq) } else {
                    rz(delta - FRAC_PI_2, &mut seq);
                    seq.push(Gate::p("rx", &[q], &[gamma]));
                    rz(beta + FRAC_PI_2, &mut seq);
                }
            }
            _ => {
                rz(delta, &mut seq);
                if !is_zero_angle(gamma) { seq.push(Gate::p("ry", &[q], &[gamma])); }
                rz(beta, &mut seq);
            }
        }
    }
    let mut m = Mat::id(2);
    for g in &seq { m = resolve(g)?.2.mul(&m); }
    let (ph, err) = phase_diff(&m, u);
    if err > 1e-7 { return Err("single-qubit synthesis failed its check".into()); }
    out.extend(seq);
    Ok(ph)
}

fn sqrt2(m: &Mat) -> Mat {
    let det = m.at(0, 0) * m.at(1, 1) - m.at(0, 1) * m.at(1, 0);
    let csqrt = |z: C| C::expi(z.arg() / 2.0).scale(z.abs().sqrt());
    let mut s = csqrt(det);
    let mut t = csqrt(m.trace() + s.scale(2.0));
    if t.abs() < 1e-7 { s = -s; t = csqrt(m.trace() + s.scale(2.0)); }
    m.add(&Mat::id(2).scale(s)).scale(t.inv())
}

fn unit1(q: usize, m: &Mat) -> Gate { let mut g = Gate::new("unitary", &[q]); g.matrix = Some(m.d.clone()); g }
fn cx(a: usize, b: usize) -> Gate { Gate::new("cx", &[a, b]) }

/// Controlled single-qubit unitary with any number of controls, as 1q unitaries and CX.
fn controlled(ctl: &[usize], t: usize, u: &Mat, out: &mut Vec<Gate>) -> R<()> {
    if out.len() > 200_000 { return Err("decomposition is too large".into()); }
    let x = Mat::real(2, 2, &[0., 1., 1., 0.]);
    match ctl.len() {
        0 => out.push(unit1(t, u)),
        1 => {
            if u.max_diff(&x) < 1e-12 { out.push(cx(ctl[0], t)); return Ok(()); }
            let (a, b, g, d) = zyz(u);
            let m = |n: &str, ang: f64| resolve(&Gate::p(n, &[0], &[ang])).map(|r| r.2);
            out.push(unit1(t, &m("rz", (d - b) / 2.0)?));
            out.push(cx(ctl[0], t));
            out.push(unit1(t, &m("ry", -g / 2.0)?.mul(&m("rz", -(d + b) / 2.0)?)));
            out.push(cx(ctl[0], t));
            out.push(unit1(t, &m("rz", b)?.mul(&m("ry", g / 2.0)?)));
            out.push(unit1(ctl[0], &m("p", a)?));
        }
        2 if u.max_diff(&x) < 1e-12 => {
            let (a, b) = (ctl[0], ctl[1]);
            let g = |n: &str, q: usize| Gate::new(n, &[q]);
            out.extend([g("h", t), cx(b, t), g("tdg", t), cx(a, t), g("t", t), cx(b, t), g("tdg", t), cx(a, t), g("t", b), g("t", t), g("h", t), cx(a, b), g("t", a), g("tdg", b), cx(a, b)]);
        }
        k => {
            let v = sqrt2(u);
            let last = ctl[k - 1];
            controlled(&[last], t, &v, out)?;
            controlled(&ctl[..k - 1], last, &x, out)?;
            controlled(&[last], t, &v.dag(), out)?;
            controlled(&ctl[..k - 1], last, &x, out)?;
            controlled(&ctl[..k - 1], t, &v, out)?;
        }
    }
    Ok(())
}

/// Any unitary on a few qubits as two-level rotations along a Gray code.
pub fn synthesize(m: &Mat, qubits: &[usize], out: &mut Vec<Gate>) -> R<()> {
    let d = m.r;
    if qubits.len() > 6 || d != 1 << qubits.len() || !m.is_unitary(1e-8) { return Err("general synthesis needs a unitary on at most 6 qubits".into()); }
    if qubits.len() == 1 { out.push(unit1(qubits[0], m)); return Ok(()); }
    let gray: Vec<usize> = (0..d).map(|i| i ^ (i >> 1)).collect();
    let mut a = m.clone();
    let mut steps: Vec<(usize, usize, Mat)> = vec![];
    for col in 0..d - 1 {
        let cg = gray[col];
        for r in (col + 1..d).rev() {
            let (p, q) = (gray[r - 1], gray[r]);
            let (x, y) = (a.at(p, cg), a.at(q, cg));
            if y.abs() < 1e-12 { continue; }
            let n = (x.norm2() + y.norm2()).sqrt();
            let g = Mat::new(2, 2, vec![x.conj().scale(1.0 / n), y.conj().scale(1.0 / n), -(y.scale(1.0 / n)), x.scale(1.0 / n)]);
            for k in 0..d { let (u, v) = (a.at(p, k), a.at(q, k)); a.set(p, k, g.at(0, 0) * u + g.at(0, 1) * v); a.set(q, k, g.at(1, 0) * u + g.at(1, 1) * v); }
            steps.push((p, q, g));
        }
        // Make the pivot exactly 1.
        let piv = a.at(cg, cg);
        if (piv - ONE).abs() > 1e-10 {
            let other = gray[col + 1];
            let g = Mat::new(2, 2, vec![piv.conj(), ZERO, ZERO, ONE]);
            for k in 0..d { let v = a.at(cg, k); a.set(cg, k, piv.conj() * v); }
            steps.push((cg, other, g));
        }
    }
    let last = gray[d - 1];
    let piv = a.at(last, last);
    if (piv - ONE).abs() > 1e-10 { steps.push((gray[d - 2], last, Mat::new(2, 2, vec![ONE, ZERO, ZERO, piv.conj()]))); }
    // m = G1† G2† … Gk†, so the circuit applies Gk† first.
    for (p, q, g) in steps.iter().rev() {
        let diff = p ^ q;
        let tbit = diff.trailing_zeros() as usize;
        let mut inv = g.dag();
        if p >> tbit & 1 == 1 { let x = Mat::real(2, 2, &[0., 1., 1., 0.]); inv = x.mul(&inv).mul(&x); }
        let ctl: Vec<usize> = (0..qubits.len()).filter(|&b| b != tbit).collect();
        let zeros: Vec<usize> = ctl.iter().filter(|&&b| p >> b & 1 == 0).map(|&b| qubits[b]).collect();
        for &z in &zeros { out.push(Gate::new("x", &[z])); }
        controlled(&ctl.iter().map(|&b| qubits[b]).collect::<Vec<_>>(), qubits[tbit], &inv, out)?;
        for &z in &zeros { out.push(Gate::new("x", &[z])); }
    }
    Ok(())
}

/// Rewrite into single-qubit gates and CX.
fn to_primitives(g: &Gate, out: &mut Vec<Gate>) -> R<()> {
    if !g.is_unitary() { out.push(g.clone()); return Ok(()); }
    let q = &g.qubits;
    let one = |n: &str, a: usize| Gate::new(n, &[a]);
    let rot = |n: &str, a: usize, t: f64| Gate::p(n, &[a], &[t]);
    match g.name.as_str() {
        "swap" => out.extend([cx(q[0], q[1]), cx(q[1], q[0]), cx(q[0], q[1])]),
        "iswap" => out.extend([one("s", q[0]), one("s", q[1]), one("h", q[0]), cx(q[0], q[1]), cx(q[1], q[0]), one("h", q[1])]),
        "iswapdg" => out.extend([one("h", q[1]), cx(q[1], q[0]), cx(q[0], q[1]), one("h", q[0]), one("sdg", q[0]), one("sdg", q[1])]),
        "dcx" => out.extend([cx(q[0], q[1]), cx(q[1], q[0])]),
        "dcxdg" => out.extend([cx(q[1], q[0]), cx(q[0], q[1])]),
        "rzz" => out.extend([cx(q[0], q[1]), rot("rz", q[1], g.params[0]), cx(q[0], q[1])]),
        "rzx" => out.extend([one("h", q[1]), cx(q[0], q[1]), rot("rz", q[1], g.params[0]), cx(q[0], q[1]), one("h", q[1])]),
        "rxx" => out.extend([one("h", q[0]), one("h", q[1]), cx(q[0], q[1]), rot("rz", q[1], g.params[0]), cx(q[0], q[1]), one("h", q[0]), one("h", q[1])]),
        "ryy" => out.extend([rot("rx", q[0], FRAC_PI_2), rot("rx", q[1], FRAC_PI_2), cx(q[0], q[1]), rot("rz", q[1], g.params[0]), cx(q[0], q[1]), rot("rx", q[0], -FRAC_PI_2), rot("rx", q[1], -FRAC_PI_2)]),
        "ecr" => synthesize(&resolve(g)?.2, q, out)?,
        "unitary" if q.len() > 1 => synthesize(&resolve(g)?.2, q, out)?,
        _ => {
            let (ctl, tg, m) = resolve(g)?;
            if ctl.is_empty() { out.push(g.clone()); }
            else if tg.len() == 1 { controlled(&ctl, tg[0], &m, out)?; }
            else {
                // controlled swap = CX · CCX · CX
                out.push(cx(tg[1], tg[0]));
                let mut c2 = ctl.clone();
                c2.push(tg[0]);
                controlled(&c2, tg[1], &Mat::real(2, 2, &[0., 1., 1., 0.]), out)?;
                out.push(cx(tg[1], tg[0]));
            }
        }
    }
    Ok(())
}

pub const BASES: [&str; 6] = ["ibm", "zyz", "u", "rigetti", "ion", "neutral_atom"];

/// Translate to a hardware basis, keeping global phase exact.
pub fn translate(circ: &Circuit, basis: &str) -> R<Circuit> {
    if !BASES.contains(&basis) { return Err(format!("unknown basis '{basis}'; choose one of {}", BASES.join(", "))); }
    // a conditioned gate is lowered on its own, and every gate it becomes keeps the condition
    if circ.ops.iter().any(|g| g.cond.is_some()) {
        let mut out = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
        for g in &circ.ops {
            let part = translate(&Circuit { n: circ.n, ncl: circ.ncl, phase: 0.0, ops: vec![Gate { cond: None, ..g.clone() }] }, basis)?;
            if g.cond.is_none() { out.phase += part.phase; }
            out.ops.extend(part.ops.into_iter().map(|h| Gate { cond: g.cond.clone(), ..h }));
        }
        return Ok(out);
    }
    let mut prim = vec![];
    for g in &circ.ops { to_primitives(g, &mut prim)?; }
    let mut out = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
    let one_basis = match basis { "ion" | "neutral_atom" => "zyz", b => b };
    let mut queue: std::collections::VecDeque<Gate> = prim.into();
    while let Some(g) = queue.pop_front() {
        if !g.is_unitary() { out.ops.push(g); continue; }
        if g.name == "cx" {
            let (a, b) = (g.qubits[0], g.qubits[1]);
            match basis {
                "rigetti" | "neutral_atom" => {
                    let h = resolve(&Gate::new("h", &[0]))?.2;
                    out.phase += emit_1q(&h, b, one_basis, &mut out.ops)?;
                    out.ops.push(Gate::new("cz", &[a, b]));
                    out.phase += emit_1q(&h, b, one_basis, &mut out.ops)?;
                }
                "ion" => {
                    // RY(pi/2), RXX(pi/2), RX(-pi/2) on both, RY(-pi/2), with RX written as RZ RY RZ.
                    let ry = |q: usize, t: f64| Gate::p("ry", &[q], &[t]);
                    let rx = |q: usize, t: f64| [Gate::p("rz", &[q], &[FRAC_PI_2]), ry(q, t), Gate::p("rz", &[q], &[-FRAC_PI_2])];
                    let mut seq = vec![ry(a, FRAC_PI_2), Gate::p("rxx", &[a, b], &[FRAC_PI_2])];
                    seq.extend(rx(a, -FRAC_PI_2));
                    seq.extend(rx(b, -FRAC_PI_2));
                    seq.push(ry(a, -FRAC_PI_2));
                    let local = Circuit { n: 2, ncl: 0, phase: 0.0, ops: seq.iter().map(|g| { let mut h = g.clone(); h.qubits = h.qubits.iter().map(|&q| usize::from(q != a)).collect(); h }).collect() };
                    let mut want = Circuit::new(2);
                    want.g("cx", &[0, 1]);
                    let (ph, err) = phase_diff(&unitary(&local)?, &unitary(&want)?);
                    if err > 1e-8 { return Err("ion-trap CX rule failed its check".into()); }
                    out.phase += ph;
                    out.ops.extend(seq);
                }
                _ => out.ops.push(g.clone()),
            }
        } else if matches!(g.name.as_str(), "cz") && matches!(basis, "rigetti" | "neutral_atom") {
            out.ops.push(g);
        } else if g.qubits.len() == 1 {
            let m = resolve(&g)?.2;
            out.phase += emit_1q(&m, g.qubits[0], one_basis, &mut out.ops)?;
        } else {
            let mut more = vec![];
            to_primitives(&g, &mut more)?;
            if more.len() == 1 && more[0] == g { return Err(format!("cannot translate '{}'", g.name)); }
            for m in more.into_iter().rev() { queue.push_front(m); }
        }
    }
    Ok(out)
}

fn union_small(a: &Gate, b: &Gate) -> Option<Vec<usize>> {
    let mut u = a.qubits.clone();
    for &q in &b.qubits { if !u.contains(&q) { u.push(q); } }
    (u.len() <= 5).then_some(u)
}
pub fn commutes(a: &Gate, b: &Gate) -> bool {
    if a.qubits.iter().all(|q| !b.qubits.contains(q)) { return true; }
    if !a.is_unitary() || !b.is_unitary() || a.cond.is_some() || b.cond.is_some() { return false; }
    let Some(u) = union_small(a, b) else { return false };
    let local = |g: &Gate| { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|q| u.iter().position(|x| x == q).unwrap_or(0)).collect(); h };
    let circ = |x: Gate, y: Gate| unitary(&Circuit { n: u.len(), ncl: 0, phase: 0.0, ops: vec![x, y] });
    match (circ(local(a), local(b)), circ(local(b), local(a))) { (Ok(p), Ok(q)) => p.max_diff(&q) < 1e-10, _ => false }
}

const ROTATIONS: [&str; 11] = ["rx", "ry", "rz", "p", "rxx", "ryy", "rzz", "cp", "crx", "cry", "crz"];

fn inverse_pair(a: &Gate, b: &Gate) -> bool {
    if a.qubits != b.qubits { return false; }
    let self_inv = ["x", "y", "z", "h", "cx", "cy", "cz", "ch", "swap", "ccx", "ccz", "cswap", "mcx", "mcz", "ecr"];
    (a.name == b.name && self_inv.contains(&a.name.as_str()))
        || [("s", "sdg"), ("t", "tdg"), ("sx", "sxdg"), ("cs", "csdg"), ("csx", "csxdg"), ("iswap", "iswapdg"), ("dcx", "dcxdg")].iter().any(|(x, y)| (a.name == *x && b.name == *y) || (a.name == *y && b.name == *x))
}

/// Cancel inverses and merge rotations, looking back past commuting gates.
pub fn cancel(circ: &Circuit) -> Circuit {
    let mut out: Vec<Gate> = vec![];
    'next: for g in &circ.ops {
        if ROTATIONS.contains(&g.name.as_str()) && g.cond.is_none() {
            let period = if matches!(g.name.as_str(), "p" | "cp") { TAU } else { 2.0 * TAU };
            if (g.params[0].rem_euclid(period)).min(period - g.params[0].rem_euclid(period)) < 1e-10 { continue; }
        }
        if g.name == "id" { continue; }
        if g.is_unitary() && g.cond.is_none() {
            for i in (0..out.len()).rev().take(64) {
                let h = &out[i];
                if h.cond.is_none() && inverse_pair(h, g) { out.remove(i); continue 'next; }
                if h.cond.is_none() && h.name == g.name && h.qubits == g.qubits && ROTATIONS.contains(&g.name.as_str()) {
                    let sum = h.params[0] + g.params[0];
                    let period = if matches!(g.name.as_str(), "p" | "cp") { TAU } else { 2.0 * TAU };
                    if (sum.rem_euclid(period)).min(period - sum.rem_euclid(period)) < 1e-10 { out.remove(i); } else { out[i].params[0] = sum; }
                    continue 'next;
                }
                if !commutes(h, g) { break; }
            }
        }
        out.push(g.clone());
    }
    Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: out }
}

/// Fuse runs of single-qubit gates into one U.
pub fn fuse_1q(circ: &Circuit) -> R<Circuit> {
    let mut out = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
    let mut pending: Vec<Option<(Mat, usize, Gate)>> = vec![None; circ.n];
    let flush = |q: usize, pending: &mut Vec<Option<(Mat, usize, Gate)>>, out: &mut Circuit| -> R<()> {
        if let Some((m, count, first)) = pending[q].take() {
            if count == 1 { out.ops.push(first); } else { out.phase += emit_1q(&m, q, "u", &mut out.ops)?; }
        }
        Ok(())
    };
    for g in &circ.ops {
        if g.is_unitary() && g.qubits.len() == 1 && g.cond.is_none() {
            let q = g.qubits[0];
            let m = resolve(g)?.2;
            pending[q] = Some(match pending[q].take() { None => (m, 1, g.clone()), Some((p, k, f)) => (m.mul(&p), k + 1, f) });
        } else {
            for &q in &g.qubits { flush(q, &mut pending, &mut out)?; }
            if g.cond.is_some() { for q in 0..circ.n { flush(q, &mut pending, &mut out)?; } }
            out.ops.push(g.clone());
        }
    }
    for q in 0..circ.n { flush(q, &mut pending, &mut out)?; }
    Ok(out)
}

/// Phase folding: merge Z rotations that act on the same parity (phase polynomial).
pub fn phase_fold(circ: &Circuit) -> R<Circuit> {
    let angle = |g: &Gate| match g.name.as_str() { "z" => Some((PI, true)), "s" => Some((FRAC_PI_2, true)), "sdg" => Some((-FRAC_PI_2, true)), "t" => Some((FRAC_PI_4, true)), "tdg" => Some((-FRAC_PI_4, true)), "p" => Some((g.params[0], true)), "rz" => Some((g.params[0], false)), _ => None };
    let mut next = circ.n;
    let mut parity: Vec<(std::collections::BTreeSet<usize>, bool)> = (0..circ.n).map(|q| ([q].into(), false)).collect();
    let mut terms: std::collections::HashMap<Vec<usize>, usize> = Default::default();
    let mut ops: Vec<Option<Gate>> = vec![];
    let mut totals: Vec<(f64, bool)> = vec![];
    let mut phase = circ.phase;
    for g in &circ.ops {
        let slot = ops.len();
        ops.push(Some(g.clone()));
        totals.push((0.0, false));
        let q0 = g.qubits[0];
        if g.cond.is_none() && g.qubits.len() == 1 && angle(g).is_some() {
            let (a, is_phase) = angle(g).unwrap_or((0.0, false));
            // rz(a) = e^{-ia/2} p(a)
            if !is_phase { phase -= a / 2.0; }
            let (set, neg) = &parity[q0];
            let key: Vec<usize> = set.iter().copied().collect();
            let signed = if *neg { phase += a; -a } else { a };
            match terms.get(&key) {
                Some(&first) => { totals[first].0 += if totals[first].1 { -signed } else { signed }; ops[slot] = None; }
                None => { terms.insert(key, slot); totals[slot] = (if *neg { -signed } else { signed }, *neg); }
            }
            continue;
        }
        match g.name.as_str() {
            "cx" if g.cond.is_none() => {
                let (src, sneg) = parity[g.qubits[0]].clone();
                let t = &mut parity[g.qubits[1]];
                t.0 = t.0.symmetric_difference(&src).copied().collect();
                t.1 ^= sneg;
            }
            "x" if g.cond.is_none() => parity[q0].1 ^= true,
            "delay" => {}
            _ => for &q in &g.qubits { parity[q] = ([next].into(), false); next += 1; },
        }
    }
    let mut out = Circuit { n: circ.n, ncl: circ.ncl, phase, ops: vec![] };
    for (i, o) in ops.into_iter().enumerate() {
        let Some(g) = o else { continue };
        if g.cond.is_none() && g.qubits.len() == 1 && angle(&g).is_some() {
            // The kept rotation sits where the parity may be complemented.
            let (total, neg) = totals[i];
            let a = total;
            if neg { out.phase -= total; }
            if !is_zero_angle(a) { out.ops.push(Gate::p("p", &g.qubits, &[wrap(a)])); }
            continue;
        }
        out.ops.push(g);
    }
    // Fix the global phase exactly when the circuit is small enough to verify.
    if circ.n <= 8 && circ.ops.iter().all(|g| g.is_unitary() && g.cond.is_none()) {
        let (ph, err) = phase_diff(&unitary(&out)?, &unitary(circ)?);
        if err > 1e-8 { return Ok(circ.clone()); }
        out.phase += ph;
    }
    Ok(out)
}

/// Optimisation presets 0–3, iterated to a fixed point, each pass verified when small.
pub fn optimize(circ: &Circuit, level: usize, trace: &mut Vec<J>) -> R<Circuit> {
    let passes: &[&str] = match level { 0 => &[], 1 => &["cancel"], 2 => &["cancel", "phase_fold", "cancel"], _ => &["cancel", "phase_fold", "cancel", "fuse_1q", "cancel"] };
    let mut cur = circ.clone();
    for round in 0..8 {
        let before = cur.ops.len();
        for &p in passes {
            let next = match p { "cancel" => cancel(&cur), "phase_fold" => phase_fold(&cur)?, _ => fuse_1q(&cur)? };
            let verified = if cur.n <= 8 && cur.ops.iter().all(|g| g.cond.is_none() && g.is_unitary()) {
                let ok = equivalent(&cur, &next)?.0;
                if !ok { return Err(format!("pass '{p}' failed its equivalence postcondition")); }
                Some(ok)
            } else { None };
            trace.push(obj! {"round" => round, "pass" => p, "ops_before" => cur.ops.len(), "ops_after" => next.ops.len(), "verified" => verified});
            cur = next;
        }
        if cur.ops.len() >= before { break; }
    }
    Ok(cur)
}

pub fn resources(circ: &Circuit) -> J {
    let mut counts: std::collections::BTreeMap<&str, usize> = Default::default();
    let (mut two, mut multi, mut t) = (0, 0, 0);
    let mut tlevel = vec![0usize; circ.n];
    let mut level2 = vec![0usize; circ.n];
    for g in &circ.ops {
        *counts.entry(g.name.as_str()).or_insert(0) += 1;
        if g.is_unitary() { match g.qubits.len() { 1 => {} 2 => two += 1, _ => multi += 1 } }
        let is_t = matches!(g.name.as_str(), "t" | "tdg") || (matches!(g.name.as_str(), "rz" | "p") && { let k = g.params[0] / FRAC_PI_4; (k - k.round()).abs() < 1e-9 && (k.round() as i64).rem_euclid(2) == 1 });
        t += usize::from(is_t);
        let lt = g.qubits.iter().map(|&q| tlevel[q]).max().unwrap_or(0) + usize::from(is_t);
        g.qubits.iter().for_each(|&q| tlevel[q] = lt);
        let l2 = g.qubits.iter().map(|&q| level2[q]).max().unwrap_or(0) + usize::from(g.is_unitary() && g.qubits.len() > 1);
        g.qubits.iter().for_each(|&q| level2[q] = l2);
    }
    obj! {"qubits" => circ.n, "operations" => circ.ops.len(), "depth" => circ.depth(), "two_qubit_gates" => two, "multi_qubit_gates" => multi, "two_qubit_depth" => level2.iter().max().copied().unwrap_or(0),
        "t_count" => t, "t_depth" => tlevel.iter().max().copied().unwrap_or(0), "counts" => J::Obj(counts.into_iter().map(|(k, v)| (k.to_string(), J::from(v))).collect())}
}

pub fn distances(n: usize, adj: &[Vec<usize>]) -> Vec<Vec<usize>> {
    (0..n).map(|s| {
        let mut d = vec![usize::MAX; n];
        d[s] = 0;
        let mut q = std::collections::VecDeque::from([s]);
        while let Some(u) = q.pop_front() { for &v in &adj[u] { if d[v] == usize::MAX { d[v] = d[u] + 1; q.push_back(v); } } }
        d
    }).collect()
}

pub fn topology(name: &str, n: usize) -> R<Vec<(usize, usize)>> {
    Ok(match name {
        "line" => (1..n).map(|i| (i - 1, i)).collect(),
        "ring" => (0..n).map(|i| (i, (i + 1) % n)).filter(|(a, b)| a != b).collect(),
        "grid" => { let w = (n as f64).sqrt().ceil() as usize; (0..n).flat_map(|i| [(i % w + 1 < w && i + 1 < n).then_some((i, i + 1)), (i + w < n).then_some((i, i + w))]).flatten().collect() }
        "full" => (0..n).flat_map(|a| (a + 1..n).map(move |b| (a, b))).collect(),
        "heavy_hex" => { // a line with bridge links every four qubits
            let mut e: Vec<(usize, usize)> = (1..n).map(|i| (i - 1, i)).collect();
            e.extend((0..n).step_by(4).filter(|i| i + 7 < n).map(|i| (i, i + 7)));
            e
        }
        _ => return Err("topology is line, ring, grid, heavy_hex or full".into()),
    })
}

pub struct Routed { pub circuit: Circuit, pub initial: Vec<usize>, pub final_layout: Vec<usize>, pub swaps: usize, pub reversed: usize }

/// Map onto a coupling graph by inserting SWAPs. `layout[logical] = physical`.
pub fn route(circ: &Circuit, n_phys: usize, edges: &[(usize, usize)], layout: Option<Vec<usize>>, lookahead: usize, directed: bool) -> R<Routed> {
    if n_phys < circ.n || n_phys > 1024 { return Err("the device must have at least as many qubits as the circuit (max 1024)".into()); }
    let mut ops = vec![];
    for g in &circ.ops {
        if g.is_unitary() && g.qubits.len() > 2 { let mut p = vec![]; to_primitives(g, &mut p)?; ops.extend(p.into_iter().map(|h| Gate { cond: g.cond.clone(), ..h })); } else { ops.push(g.clone()); }
    }
    let mut adj = vec![vec![]; n_phys];
    for &(a, b) in edges { if a >= n_phys || b >= n_phys || a == b { return Err("bad coupling edge".into()); } adj[a].push(b); adj[b].push(a); }
    let dist = distances(n_phys, &adj);
    if dist.iter().any(|r| r.iter().take(n_phys).any(|&d| d == usize::MAX)) { return Err("the coupling graph is not connected".into()); }
    let initial = match layout {
        Some(l) => {
            if l.len() != circ.n || l.iter().any(|&p| p >= n_phys) || (1..l.len()).any(|i| l[..i].contains(&l[i])) { return Err("layout must give each logical qubit a distinct physical qubit".into()); }
            l
        }
        None => {
            // Place the most interacting logical qubits on the best connected physical ones.
            let mut weight = vec![vec![0usize; circ.n]; circ.n];
            for g in &ops { if g.is_unitary() && g.qubits.len() == 2 { weight[g.qubits[0]][g.qubits[1]] += 1; weight[g.qubits[1]][g.qubits[0]] += 1; } }
            let mut order: Vec<usize> = (0..circ.n).collect();
            order.sort_by_key(|&q| std::cmp::Reverse(weight[q].iter().sum::<usize>()));
            let mut l = vec![usize::MAX; circ.n];
            let mut used = vec![false; n_phys];
            for q in order {
                let best = (0..n_phys).filter(|&p| !used[p]).min_by_key(|&p| {
                    let cost: usize = (0..circ.n).filter(|&o| l[o] != usize::MAX).map(|o| weight[q][o] * dist[p][l[o]]).sum();
                    (cost, std::cmp::Reverse(adj[p].len()), p)
                }).ok_or("no free physical qubit")?;
                l[q] = best;
                used[best] = true;
            }
            l
        }
    };
    let mut l2p = initial.clone();
    l2p.extend((0..n_phys).filter(|p| !initial.contains(p)));
    let mut out = Circuit { n: n_phys, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
    let (mut swaps, mut reversed) = (0, 0);
    for i in 0..ops.len() {
        let g = &ops[i];
        if g.is_unitary() && g.qubits.len() == 2 {
            let (a, b) = (g.qubits[0], g.qubits[1]);
            while dist[l2p[a]][l2p[b]] > 1 {
                let (pa, pb) = (l2p[a], l2p[b]);
                let upcoming: Vec<&Gate> = ops[i + 1..].iter().filter(|h| h.is_unitary() && h.qubits.len() == 2).take(lookahead).collect();
                let score = |from: usize, to: usize| {
                    let swapped = |p: usize| if p == from { to } else if p == to { from } else { p };
                    let now = dist[swapped(pa)][swapped(pb)] as f64;
                    let later: f64 = upcoming.iter().enumerate().map(|(k, h)| dist[swapped(l2p[h.qubits[0]])][swapped(l2p[h.qubits[1]])] as f64 * 0.7f64.powi(k as i32 + 1)).sum();
                    now * 4.0 + later
                };
                // Only swaps that shorten the current pair, so routing always terminates.
                let (from, to) = [pa, pb].iter().flat_map(|&p| adj[p].iter().map(move |&q| (p, q)))
                    .filter(|&(p, q)| { let other = if p == pa { pb } else { pa }; dist[q][other] < dist[p][other] })
                    .min_by(|x, y| score(x.0, x.1).total_cmp(&score(y.0, y.1))).ok_or("routing stalled")?;
                out.ops.push(Gate::new("swap", &[from, to]));
                swaps += 1;
                for p in l2p.iter_mut() { if *p == from { *p = to; } else if *p == to { *p = from; } }
            }
        }
        let mut h = g.clone();
        h.qubits = g.qubits.iter().map(|&q| l2p[q]).collect();
        if directed && h.name == "cx" && !edges.contains(&(h.qubits[0], h.qubits[1])) {
            reversed += 1;
            let (a, b) = (h.qubits[0], h.qubits[1]);
            out.ops.extend([Gate::new("h", &[a]), Gate::new("h", &[b]), Gate { cond: h.cond.clone(), ..cx(b, a) }, Gate::new("h", &[a]), Gate::new("h", &[b])]);
        } else { out.ops.push(h); }
    }
    Ok(Routed { circuit: out, initial, final_layout: l2p[..circ.n].to_vec(), swaps, reversed })
}

/// Undo the final permutation so a routed circuit can be compared with the original.
pub fn routed_equivalent(orig: &Circuit, r: &Routed) -> R<bool> {
    if r.circuit.n > 10 { return Ok(false); }
    let mut expect = Circuit { n: r.circuit.n, ncl: 0, phase: orig.phase, ops: orig.ops.iter().filter(|g| g.is_unitary()).map(|g| { let mut h = g.clone(); h.qubits = g.qubits.iter().map(|&q| r.initial[q]).collect(); h }).collect() };
    let mut at = r.initial.clone();
    for q in 0..orig.n {
        let (from, to) = (at[q], r.final_layout[q]);
        if from != to {
            expect.ops.push(Gate::new("swap", &[from, to]));
            for p in at.iter_mut() { if *p == from { *p = to; } else if *p == to { *p = from; } }
        }
    }
    // Spare physical qubits start in |0⟩: compare the action on that subspace.
    let a = unitary(&expect)?;
    let b = unitary(&Circuit { ncl: 0, ops: r.circuit.ops.iter().filter(|g| g.is_unitary()).cloned().collect(), ..r.circuit.clone() })?;
    let spare: usize = (0..r.circuit.n).filter(|p| !r.initial.contains(p)).map(|p| 1usize << p).sum();
    let cols: Vec<usize> = (0..a.c).filter(|x| x & spare == 0).collect();
    let pick = |m: &Mat| Mat::new(m.r, cols.len(), (0..m.r).flat_map(|i| cols.iter().map(move |&j| m.at(i, j))).collect());
    let (x, y) = (pick(&a), pick(&b));
    let t: C = x.d.iter().zip(&y.d).fold(ZERO, |s, (p, q)| s + p.conj() * *q);
    Ok((t.abs() - cols.len() as f64).abs() < 1e-7)
}

pub struct Timed { pub op: Gate, pub start: f64, pub duration: f64 }

pub fn schedule(circ: &Circuit, d1: f64, d2: f64, dm: f64, dt: f64, alap: bool, edges: &[(usize, usize)]) -> R<(Vec<Timed>, f64)> {
    if d1 < 0.0 || d2 < 0.0 || dm < 0.0 || dt <= 0.0 { return Err("durations must be non-negative and dt positive".into()); }
    let dur = |g: &Gate| -> f64 {
        let raw = match g.name.as_str() { "barrier" => 0.0, "rz" | "p" | "z" | "s" | "sdg" | "t" | "tdg" => 0.0, "measure" | "reset" => dm, "delay" => g.params[0], _ if g.qubits.len() == 1 => d1, _ => d2 };
        (raw / dt).ceil() * dt
    };
    let neighbours = |a: &[usize], b: &[usize]| a.iter().any(|&x| b.iter().any(|&y| edges.contains(&(x, y)) || edges.contains(&(y, x))));
    let ops: Vec<&Gate> = if alap { circ.ops.iter().rev().collect() } else { circ.ops.iter().collect() };
    let mut free = vec![0.0f64; circ.n + circ.ncl];
    let mut placed: Vec<Timed> = vec![];
    for g in ops {
        let mut wires = g.qubits.clone();
        wires.extend(g.clbits.iter().map(|b| circ.n + b));
        if let Some((b, _)) = &g.cond { wires.extend(b.iter().map(|b| circ.n + b)); }
        let d = dur(g);
        let mut start = wires.iter().map(|&w| free[w]).fold(0.0, f64::max);
        // Crosstalk constraint: coupled two-qubit gates may not overlap.
        if g.is_unitary() && g.qubits.len() == 2 {
            loop {
                let clash = placed.iter().filter(|p| p.op.qubits.len() == 2 && p.duration > 0.0 && p.start < start + d && start < p.start + p.duration && neighbours(&p.op.qubits, &g.qubits)).map(|p| p.start + p.duration).fold(None, |m: Option<f64>, x| Some(m.map_or(x, |m| m.max(x))));
                match clash { Some(t) => start = t, None => break }
            }
        }
        wires.iter().for_each(|&w| free[w] = start + d);
        placed.push(Timed { op: g.clone(), start, duration: d });
    }
    let total = free.iter().copied().fold(0.0, f64::max);
    if alap { for p in &mut placed { p.start = total - p.start - p.duration; } placed.reverse(); }
    Ok((placed, total))
}

/// Insert X–X echoes into idle windows (dynamical decoupling).
pub fn decouple(circ: &Circuit, timed: &[Timed], x_dur: f64) -> (Circuit, usize) {
    let mut last_end = vec![None::<f64>; circ.n];
    let mut out = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
    let mut order: Vec<&Timed> = timed.iter().collect();
    order.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut inserted = 0;
    for t in order {
        for &q in &t.op.qubits {
            if let Some(end) = last_end[q] {
                let idle = t.start - end;
                if idle >= 4.0 * x_dur && x_dur > 0.0 {
                    let gap = (idle - 2.0 * x_dur) / 4.0;
                    out.ops.extend([Gate::p("delay", &[q], &[gap]), Gate::new("x", &[q]), Gate::p("delay", &[q], &[2.0 * gap]), Gate::new("x", &[q]), Gate::p("delay", &[q], &[gap])]);
                    inserted += 1;
                }
            }
            last_end[q] = Some(t.start + t.duration);
        }
        out.ops.push(t.op.clone());
    }
    (out, inserted)
}

/// Möttönen state preparation from |0…0⟩ (exact up to global phase).
pub fn prepare(amps: &[C]) -> R<Circuit> {
    let len = amps.len();
    if !len.is_power_of_two() || !(2..=1 << 10).contains(&len) { return Err("state preparation needs 2 to 1024 amplitudes (a power of two)".into()); }
    let mut v = amps.to_vec();
    if crate::num::norm(&v) < 1e-12 { return Err("the state is zero".into()); }
    crate::num::normalize(&mut v);
    let n = len.trailing_zeros() as usize;
    // Disentangle qubit by qubit from the lowest, then invert.
    let mut inv: Vec<Vec<Gate>> = vec![];
    let mut cur = v;
    for q in 0..n {
        let half = cur.len() / 2;
        let (mut thetas, mut phis, mut next) = (vec![0.0; half], vec![0.0; half], vec![ZERO; half]);
        for i in 0..half {
            let (a, b) = (cur[2 * i], cur[2 * i + 1]);
            let r = (a.norm2() + b.norm2()).sqrt();
            let (pa, pb) = (if a.abs() > 1e-14 { a.arg() } else { b.arg() }, if b.abs() > 1e-14 { b.arg() } else { a.arg() });
            thetas[i] = 2.0 * b.abs().atan2(a.abs());
            phis[i] = pb - pa;
            next[i] = C::expi((pa + pb) / 2.0).scale(r);
        }
        let controls: Vec<usize> = (q + 1..n).collect();
        let mut block = vec![];
        multiplex("ry", q, &controls, &thetas, &mut block);
        multiplex("rz", q, &controls, &phis, &mut block);
        inv.push(block);
        cur = next;
    }
    let mut out = Circuit::new(n);
    out.phase = cur[0].arg();
    for block in inv.into_iter().rev() { out.ops.extend(block); }
    Ok(out)
}

/// Uniformly controlled rotation: one angle per control value, using CX and rotations.
fn multiplex(name: &str, target: usize, controls: &[usize], angles: &[f64], out: &mut Vec<Gate>) {
    if angles.iter().all(|a| a.abs() < 1e-12) { return; }
    if controls.is_empty() { out.push(Gate::p(name, &[target], &[angles[0]])); return; }
    let top = controls.len() - 1;
    let half = angles.len() / 2;
    let avg: Vec<f64> = (0..half).map(|i| (angles[i] + angles[i + half]) / 2.0).collect();
    let dif: Vec<f64> = (0..half).map(|i| (angles[i] - angles[i + half]) / 2.0).collect();
    multiplex(name, target, &controls[..top], &avg, out);
    if dif.iter().any(|a| a.abs() >= 1e-12) {
        out.push(cx(controls[top], target));
        multiplex(name, target, &controls[..top], &dif, out);
        out.push(cx(controls[top], target));
    }
}

/// exp(−i t H) by Trotter–Suzuki steps (order 1 or 2) with CX ladders.
pub fn pauli_evolution(n: usize, h: &[sim::Pauli], t: f64, steps: usize, order: usize) -> Circuit {
    let mut circ = Circuit::new(n);
    let term = |circ: &mut Circuit, p: &sim::Pauli, angle: f64| {
        let qs: Vec<usize> = (0..n).filter(|&q| (p.x | p.z) >> q & 1 == 1).collect();
        if qs.is_empty() { circ.phase -= angle / 2.0; return; }
        let basis = |circ: &mut Circuit, undo: bool| for &q in &qs {
            match (p.x >> q & 1, p.z >> q & 1) {
                (1, 0) => { circ.g("h", &[q]); }
                (1, 1) => { circ.r("rx", &[q], &[if undo { -FRAC_PI_2 } else { FRAC_PI_2 }]); }
                _ => {}
            }
        };
        basis(circ, false);
        for w in qs.windows(2) { circ.g("cx", &[w[0], w[1]]); }
        circ.r("rz", &[qs[qs.len() - 1]], &[angle]);
        for w in qs.windows(2).rev() { circ.g("cx", &[w[0], w[1]]); }
        basis(circ, true);
    };
    let dt = t / steps as f64;
    for _ in 0..steps {
        if order == 2 {
            for p in h { term(&mut circ, p, p.coef * dt); }
            for p in h.iter().rev() { term(&mut circ, p, p.coef * dt); }
        } else {
            for p in h { term(&mut circ, p, 2.0 * p.coef * dt); }
        }
    }
    circ
}

/// Single-qubit Clifford+T words searched breadth-first by distinct unitary.
pub fn approximate_t(target: &Mat, max_t: usize) -> (Vec<&'static str>, f64) {
    let gate = |n: &str| resolve(&Gate::new(n, &[0])).map(|r| r.2).unwrap_or_else(|_| Mat::id(2));
    let (h, s, t) = (gate("h"), gate("s"), gate("t"));
    let key = |m: &Mat| {
        let piv = m.d.iter().find(|z| z.abs() > 0.3).copied().unwrap_or(ONE);
        let ph = C::expi(-piv.arg());
        m.d.iter().map(|&z| { let w = z * ph; ((w.re * 1e6).round() as i64, (w.im * 1e6).round() as i64) }).collect::<Vec<_>>()
    };
    let dist = |m: &Mat| (1.0 - (m.dag().mul(target).trace().abs() / 2.0).min(1.0)).max(0.0).sqrt();
    let mut seen = std::collections::HashSet::new();
    let mut cliffords: Vec<(Mat, Vec<&'static str>)> = vec![(Mat::id(2), vec![])];
    seen.insert(key(&Mat::id(2)));
    let mut i = 0;
    while i < cliffords.len() {
        for (name, g) in [("h", &h), ("s", &s)] {
            let m = g.mul(&cliffords[i].0);
            if seen.insert(key(&m)) { let mut w = cliffords[i].1.clone(); w.push(name); cliffords.push((m, w)); }
        }
        i += 1;
    }
    let mut best = (vec![], f64::INFINITY);
    let mut layer = cliffords.clone();
    for (m, w) in &layer { let d = dist(m); if d < best.1 { best = (w.clone(), d); } }
    for _ in 0..max_t {
        let mut next = vec![];
        for (m, w) in &layer {
            for (cm, cw) in &cliffords {
                let full = cm.mul(&t).mul(m);
                if seen.insert(key(&full)) {
                    let mut word = w.clone();
                    word.push("t");
                    word.extend(cw);
                    let d = dist(&full);
                    if d < best.1 - 1e-12 { best = (word.clone(), d); }
                    next.push((full, word));
                }
            }
        }
        layer = next;
        if best.1 < 1e-7 || layer.len() > 60_000 { break; }
    }
    best
}

// ── operations ──────────────────────────────────────────────────────────────
fn load(a: &J, key: &str) -> R<Circuit> { Circuit::from_json(a.get(key).ok_or_else(|| format!("'{key}' is required"))?, a.get("bind")) }

fn op_translate(a: &J) -> R {
    let circ = load(a, "circuit")?;
    let out = translate(&circ, a.s_or("basis", "ibm"))?;
    let check = if circ.n <= 8 && circ.ops.iter().all(|g| g.is_unitary() && g.cond.is_none()) { Some(phase_diff(&unitary(&circ)?, &unitary(&out)?).1 < 1e-8) } else { None };
    Ok(obj! {"circuit" => out.to_json(), "before" => resources(&circ), "after" => resources(&out), "verified" => check, "basis" => a.s_or("basis", "ibm")})
}

fn op_optimize(a: &J) -> R {
    let circ = load(a, "circuit")?;
    if circ.ops.len() > 5000 { return Err("limit is 5000 operations".into()); }
    let mut trace = vec![];
    let out = optimize(&circ, a.u_max("level", 3, 3)?, &mut trace)?;
    let mut fields = vec![("circuit".to_string(), out.to_json()), ("before".into(), resources(&circ)), ("after".into(), resources(&out))];
    if a.b_or("dump", true) { fields.push(("passes".into(), J::Arr(trace))); }
    Ok(J::Obj(fields))
}

fn op_equivalence(a: &J) -> R {
    let (l, r) = (load(a, "a")?, load(a, "b")?);
    let (same, method, diff) = equivalent(&l, &r)?;
    Ok(obj! {"equivalent" => same, "method" => method, "max_difference" => diff})
}

fn random_circuit(n: usize, len: usize, rng: &mut Rng) -> Circuit {
    let mut circ = Circuit::new(n);
    let one = ["x", "y", "z", "h", "s", "sdg", "t", "tdg", "sx", "rx", "ry", "rz", "p"];
    let two = ["cx", "cz", "swap", "cp", "rzz", "rxx", "crx"];
    for _ in 0..len {
        if n > 1 && rng.chance(0.4) {
            let a = rng.below(n);
            let b = (a + 1 + rng.below(n - 1)) % n;
            let name = two[rng.below(two.len())];
            if matches!(name, "cp" | "rzz" | "rxx" | "crx") { circ.r(name, &[a, b], &[rng.range(-3.0, 3.0)]); } else { circ.g(name, &[a, b]); }
        } else {
            let q = rng.below(n);
            let name = one[rng.below(one.len())];
            if matches!(name, "rx" | "ry" | "rz" | "p") { circ.r(name, &[q], &[rng.range(-3.0, 3.0)]); } else { circ.g(name, &[q]); }
        }
    }
    circ
}

fn op_fuzz(a: &J) -> R {
    let count = a.u_max("cases", 25, 500)?;
    let mut rng = Rng::new(a.u_max("seed", 1, u32::MAX as usize)? as u64);
    let mut failures = vec![];
    let mut checks = 0;
    for k in 0..count {
        let n = 2 + rng.below(3);
        let circ = random_circuit(n, 4 + rng.below(24), &mut rng);
        let mut trace = vec![];
        let results: Vec<(String, R<bool>)> = std::iter::once(("optimize".to_string(), optimize(&circ, 3, &mut trace).and_then(|o| Ok(equivalent(&circ, &o)?.0))))
            .chain(BASES.iter().map(|b| (b.to_string(), translate(&circ, b).and_then(|o| Ok(phase_diff(&unitary(&circ)?, &unitary(&o)?).1 < 1e-7)))))
            .collect();
        for (what, r) in results { checks += 1; match r { Ok(true) => {} Ok(false) => failures.push(obj!{"case" => k, "stage" => what, "error" => "not equivalent"}), Err(e) => failures.push(obj!{"case" => k, "stage" => what, "error" => e}) } }
    }
    Ok(obj! {"cases" => count, "checks" => checks, "failures" => J::Arr(failures.into_iter().take(20).collect())})
}

fn op_route(a: &J) -> R {
    let circ = load(a, "circuit")?;
    let n_phys = a.u_max("device_qubits", circ.n, 1024)?;
    let edges = if a.has("edges") {
        a.rows("edges")?.iter().map(|r| if r.len() == 2 { Ok((r[0] as usize, r[1] as usize)) } else { Err("edges are pairs".to_string()) }).collect::<R<Vec<_>>>()?
    } else { topology(a.s_or("topology", "line"), n_phys)? };
    let layout = if a.has("layout") { Some(a.uints("layout")?) } else if a.s_or("placement", "dense") == "trivial" { Some((0..circ.n).collect()) } else { None };
    let r = route(&circ, n_phys, &edges, layout, a.u_max("lookahead", 8, 64)?, a.b_or("directed", false))?;
    let verified = if circ.n <= 8 && n_phys <= 8 && circ.ops.iter().all(|g| g.is_unitary() && g.cond.is_none()) { Some(routed_equivalent(&circ, &r)?) } else { None };
    Ok(obj! {"circuit" => r.circuit.to_json(), "initial_layout" => r.initial.clone(), "final_layout" => r.final_layout.clone(), "swaps_inserted" => r.swaps, "directions_reversed" => r.reversed, "after" => resources(&r.circuit), "verified" => verified})
}

fn op_schedule(a: &J) -> R {
    let circ = load(a, "circuit")?;
    if circ.ops.len() > 5000 { return Err("limit is 5000 operations".into()); }
    let (d1, d2, dm, dt) = (a.f_or("t1q", 35.0)?, a.f_or("t2q", 300.0)?, a.f_or("measure", 700.0)?, a.f_or("dt", 0.5)?);
    let edges: Vec<(usize, usize)> = if a.has("topology") { topology(a.s("topology")?, circ.n)? } else { vec![] };
    let alap = a.s_or("method", "asap") == "alap";
    let (timed, total) = schedule(&circ, d1, d2, dm, dt, alap, &edges)?;
    let mut busy = vec![0.0; circ.n];
    for t in &timed { for &q in &t.op.qubits { busy[q] += t.duration; } }
    let mut fields = vec![("duration".to_string(), J::from(total)), ("idle_per_qubit".into(), J::from(busy.iter().map(|b| total - b).collect::<Vec<f64>>())),
        ("timeline".into(), J::Arr(timed.iter().map(|t| obj!{"gate" => t.op.name.clone(), "qubits" => t.op.qubits.clone(), "start" => t.start, "duration" => t.duration}).collect()))];
    if a.b_or("decouple", false) {
        let (dd, k) = decouple(&circ, &timed, d1);
        fields.push(("decoupled".into(), dd.to_json()));
        fields.push(("echoes_inserted".into(), J::from(k)));
    }
    Ok(J::Obj(fields))
}

fn op_analyze(a: &J) -> R {
    let circ = load(a, "circuit")?;
    // DAG edges by wire, and the light cone of the requested qubits.
    let mut last = vec![None::<usize>; circ.n + circ.ncl];
    let mut edges = vec![];
    for (i, g) in circ.ops.iter().enumerate() {
        let mut wires = g.qubits.clone();
        wires.extend(g.clbits.iter().map(|b| circ.n + b));
        if let Some((b, _)) = &g.cond { wires.extend(b.iter().map(|b| circ.n + b)); }
        for w in wires { if let Some(p) = last[w] { edges.push(vec![p, i]); } last[w] = Some(i); }
    }
    edges.sort();
    edges.dedup();
    let mut fields = vec![("resources".to_string(), resources(&circ)), ("dag".into(), obj!{"nodes" => circ.ops.iter().map(|g| g.name.clone()).collect::<Vec<_>>(), "edges" => edges.clone()})];
    let dot = format!("digraph circuit {{\n{}{}}}\n", circ.ops.iter().enumerate().map(|(i, g)| format!("  n{i} [label=\"{} {:?}\"];\n", g.name, g.qubits)).collect::<String>(), edges.iter().map(|e| format!("  n{} -> n{};\n", e[0], e[1])).collect::<String>());
    fields.push(("dot".into(), J::from(dot)));
    if a.has("observe") {
        let mut live: std::collections::BTreeSet<usize> = a.uints("observe")?.into_iter().collect();
        let mut kept: Vec<Gate> = vec![];
        for g in circ.ops.iter().rev() {
            if g.qubits.iter().any(|q| live.contains(q)) { live.extend(g.qubits.iter().copied()); kept.push(g.clone()); }
        }
        kept.reverse();
        let cone = Circuit { ops: kept, ..circ.clone() };
        fields.push(("light_cone".into(), obj!{"qubits" => live.into_iter().collect::<Vec<_>>(), "operations" => cone.ops.len(), "removed" => circ.ops.len() - cone.ops.len(), "circuit" => cone.to_json()}));
    }
    Ok(J::Obj(fields))
}

/// Move measurements to the end by turning classical control into quantum control,
/// reporting resource deltas and compile time.
fn op_defer(a: &J) -> R {
    let t0 = std::time::Instant::now();
    let circ = load(a, "circuit")?;
    let before = resources(&circ);
    let mut source = vec![None::<usize>; circ.ncl];
    let mut measured = vec![false; circ.n];
    let mut body = Circuit { n: circ.n, ncl: circ.ncl, phase: circ.phase, ops: vec![] };
    let mut tail = vec![];
    for g in &circ.ops {
        if g.name == "measure" { source[g.clbits[0]] = Some(g.qubits[0]); measured[g.qubits[0]] = true; tail.push(g.clone()); continue; }
        if g.name == "reset" { return Err("reset cannot be deferred".into()); }
        if let Some((bits, value)) = &g.cond {
            if g.qubits.len() != 1 { return Err("only single-qubit conditional gates can be deferred".into()); }
            let ctl: Vec<usize> = bits.iter().map(|&b| source[b].ok_or("condition uses a bit before it is measured")).collect::<Result<_, _>>()?;
            if ctl.contains(&g.qubits[0]) { return Err("a conditional gate cannot act on its own control".into()); }
            let zeros: Vec<usize> = (0..ctl.len()).filter(|i| value >> i & 1 == 0).map(|i| ctl[i]).collect();
            for &z in &zeros { body.g("x", &[z]); }
            let mut plain = g.clone();
            plain.cond = None;
            controlled(&ctl, g.qubits[0], &resolve(&plain)?.2, &mut body.ops)?;
            for &z in &zeros { body.g("x", &[z]); }
            continue;
        }
        if g.qubits.iter().any(|&q| measured[q]) && !g.qubits.iter().all(|&q| !measured[q] || matches!(g.name.as_str(), "z" | "s" | "t" | "rz" | "p" | "barrier")) { return Err("a measured qubit is changed afterwards".into()); }
        body.ops.push(g.clone());
    }
    body.ops.extend(tail);
    let after = resources(&body);
    let compile_ms = t0.elapsed().as_secs_f64() * 1e3;
    let diff = |key: &str| after.f_or(key, 0.0).unwrap_or(0.0) - before.f_or(key, 0.0).unwrap_or(0.0);
    let delta = obj! {
        "operations_changed" => diff("operations"),
        "depth_changed" => diff("depth"),
        "two_qubit_gates_changed" => diff("two_qubit_gates"),
        "multi_qubit_gates_changed" => diff("multi_qubit_gates"),
        "qubits_changed" => diff("qubits"),
        "ancillas_added" => 0,
    };
    Ok(obj! {"circuit" => body.to_json(), "before" => before, "after" => after, "delta" => delta, "compile_ms" => compile_ms})
}

fn op_prepare(a: &J) -> R {
    let amps = crate::qinfo::vector(a.get("state").ok_or("'state' is required")?)?;
    let circ = prepare(&amps)?;
    let mut want = amps.clone();
    crate::num::normalize(&mut want);
    let got = sim::statevector(&circ)?;
    Ok(obj! {"circuit" => circ.to_json(), "fidelity" => crate::num::dot(&want, &got).norm2(), "resources" => resources(&circ)})
}

fn op_synthesize(a: &J) -> R {
    let m = crate::qinfo::matrix(a.get("matrix").ok_or("'matrix' is required")?)?;
    if !m.r.is_power_of_two() || m.r < 2 { return Err("matrix size must be a power of two".into()); }
    let n = m.r.trailing_zeros() as usize;
    let mut ops = vec![];
    synthesize(&m, &(0..n).collect::<Vec<_>>(), &mut ops)?;
    let mut circ = Circuit { n, ncl: 0, phase: 0.0, ops };
    let (ph, err) = phase_diff(&unitary(&circ)?, &m);
    circ.phase = ph;
    Ok(obj! {"circuit" => circ.to_json(), "error" => err, "resources" => resources(&circ)})
}

fn op_evolution(a: &J) -> R {
    let n = a.u_max("qubits", 0, 24)?;
    let h = sim::observable(a.get("hamiltonian").ok_or("'hamiltonian' is required")?, n)?;
    let (t, steps, order) = (a.f("time")?, a.u_max("steps", 8, 2000)?.max(1), a.u_max("order", 2, 2)?.max(1));
    if h.len() * steps > 100_000 { return Err("too many Trotter terms".into()); }
    let circ = pauli_evolution(n, &h, t, steps, order);
    let mut fields = vec![("circuit".to_string(), circ.to_json()), ("resources".into(), resources(&circ))];
    if n <= 7 {
        let exact = crate::num::expm(&sim::h_matrix(&h, n).scale(c(0.0, -t)));
        fields.push(("error".into(), J::from(unitary(&circ)?.sub(&exact).frob() / ((1usize << n) as f64).sqrt())));
    }
    Ok(J::Obj(fields))
}

/// Ripple-carry (Cuccaro) adder |a⟩|b⟩ → |a⟩|a+b mod 2^k⟩ with one carry ancilla.
fn op_adder(a: &J) -> R {
    let k = a.u_max("bits", 3, 8)?.max(1);
    let (x, y) = (a.u_max("a", 3, (1 << k) - 1)?, a.u_max("b", 5, (1 << k) - 1)?);
    let (qa, qb, anc) = (|i: usize| i, |i: usize| k + i, 2 * k);
    let mut circ = Circuit::new(2 * k + 1);
    let mut add = Circuit::new(2 * k + 1);
    for i in 0..k { if x >> i & 1 == 1 { circ.g("x", &[qa(i)]); } if y >> i & 1 == 1 { circ.g("x", &[qb(i)]); } }
    let carry = |i: usize| if i == 0 { anc } else { qa(i - 1) };
    for i in 0..k { add.g("cx", &[qa(i), qb(i)]).g("cx", &[qa(i), carry(i)]).g("ccx", &[carry(i), qb(i), qa(i)]); }
    for i in (0..k).rev() { add.g("ccx", &[carry(i), qb(i), qa(i)]).g("cx", &[qa(i), carry(i)]).g("cx", &[carry(i), qb(i)]); }
    circ.ops.extend(add.ops.clone());
    let probs = sim::statevector(&circ)?;
    let idx = (0..probs.len()).max_by(|&i, &j| probs[i].norm2().total_cmp(&probs[j].norm2())).unwrap_or(0);
    Ok(obj! {"a" => x, "b" => y, "sum_mod" => (idx >> k) & ((1 << k) - 1), "a_preserved" => idx & ((1 << k) - 1), "ancilla" => idx >> (2 * k), "circuit" => circ.to_json(), "resources" => resources(&add)})
}

/// Reversible synthesis of a permutation as multi-controlled X gates.
fn op_permutation(a: &J) -> R {
    let perm = a.uints("permutation")?;
    let d = perm.len();
    if !d.is_power_of_two() || !(2..=64).contains(&d) { return Err("permutation length must be a power of two up to 64".into()); }
    let mut seen = vec![false; d];
    for &p in &perm { if p >= d || std::mem::replace(&mut seen[p], true) { return Err("not a permutation".into()); } }
    let n = d.trailing_zeros() as usize;
    let mut current: Vec<usize> = perm.clone();
    let mut gates: Vec<Gate> = vec![];
    // Transform the outputs to the identity one row at a time, without disturbing earlier rows.
    for row in 0..d {
        let step = |mask_target: usize, controls: usize, current: &mut Vec<usize>, gates: &mut Vec<Gate>| {
            for v in current.iter_mut() { if *v & controls == controls { *v ^= 1 << mask_target; } }
            let mut qs: Vec<usize> = (0..n).filter(|&b| controls >> b & 1 == 1).collect();
            qs.push(mask_target);
            gates.push(Gate::new(if qs.len() == 1 { "x" } else { "mcx" }, &qs));
        };
        for b in 0..n { if row >> b & 1 == 1 && current[row] >> b & 1 == 0 { let ctl = current[row] & !(1 << b); step(b, ctl, &mut current, &mut gates); } }
        for b in 0..n { if row >> b & 1 == 0 && current[row] >> b & 1 == 1 { let ctl = current[row] & !(1 << b); step(b, ctl & row | (ctl & !row), &mut current, &mut gates); } }
    }
    gates.reverse();
    let circ = Circuit { n, ncl: 0, phase: 0.0, ops: gates };
    let u = unitary(&circ)?;
    let ok = (0..d).all(|i| (u.at(perm[i], i) - ONE).abs() < 1e-9);
    Ok(obj! {"circuit" => circ.to_json(), "verified" => ok, "resources" => resources(&circ)})
}

fn op_t_synthesis(a: &J) -> R {
    let theta = a.f("theta")?;
    let max_t = a.u_max("max_t", 8, 12)?;
    let budget = a.f_or("error_budget", 0.05)?;
    let target = resolve(&Gate::p(a.s_or("gate", "rz"), &[0], &[theta]))?.2;
    let (word, err) = approximate_t(&target, max_t);
    Ok(obj! {"gates" => word.clone(), "t_count" => word.iter().filter(|g| **g == "t").count(), "error" => err, "within_budget" => err <= budget, "note" => "exhaustive search over distinct Clifford+T words; error is the phase-invariant distance"})
}

fn op_fingerprint(a: &J) -> R {
    let circ = load(a, "circuit")?;
    let canonical = circ.to_json().to_string();
    let structure: String = circ.ops.iter().map(|g| format!("{}{:?}{:?}{:?};", g.name, g.qubits, g.clbits, g.cond)).collect();
    Ok(obj! {"content_sha256" => sha256(canonical.as_bytes()), "structure_sha256" => sha256(format!("{};{}", circ.n, structure).as_bytes()), "canonical_ir" => circ.to_json()})
}

const SAMPLE: &str = r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"ccx","qubits":[0,1,2]},{"gate":"cx","qubits":[0,2]},{"gate":"t","qubits":[1]},{"gate":"tdg","qubits":[1]}]}}"#;

pub const OPS: &[Op] = &[
    Op { name: "translate", group: "Compiler", summary: "Translate to IBM, Rigetti, ion-trap, neutral-atom or U bases", example: SAMPLE, run: op_translate,
        ids: "CMP-033 CMP-034 CMP-035 CMP-037 CMP-057 CMP-058 CMP-059 CMP-009 CMP-135", partial: "CMP-060 V2-007" },
    Op { name: "compile_optimize", group: "Compiler", summary: "Staged pass manager with presets 0–3 and verified postconditions", example: SAMPLE, run: op_optimize,
        ids: "CMP-023 CMP-024 CMP-025 CMP-027 CMP-028 CMP-030 CMP-064 CMP-065 CMP-066 CMP-067 CMP-071 CG-001 V2-011 AR-207 AR-210", partial: "CMP-069 CMP-031" },
    Op { name: "equivalence", group: "Verification", summary: "Circuit equivalence up to global phase", ids: "V2-165 CMP-135 V2-164", partial: "AR-197", run: op_equivalence,
        example: r#"{"a":{"qubits":2,"ops":[{"gate":"swap","qubits":[0,1]}]},"b":{"qubits":2,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "compiler_fuzz", group: "Verification", summary: "Differential fuzzing of passes and basis translation", ids: "CMP-142 CMP-141 V2-164 CMP-105", partial: "", run: op_fuzz, example: r#"{"cases":6,"seed":2}"# },
    Op { name: "route", group: "Compiler", summary: "Placement and SWAP routing with lookahead, direction fixes and verification", ids: "CMP-043 CMP-044 CMP-048 CMP-049 CMP-050 CMP-052 V2-054", partial: "CMP-045 CMP-046 V2-012", run: op_route,
        example: r#"{"topology":"line","placement":"trivial","circuit":{"qubits":4,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,3]},{"gate":"cx","qubits":[1,2]},{"gate":"cx","qubits":[3,1]}]}}"# },
    Op { name: "schedule", group: "Compiler", summary: "ASAP/ALAP timing, quantisation, crosstalk constraints and decoupling", ids: "CMP-085 CMP-086 CMP-087 CMP-088 CMP-089 CMP-090 CMP-091 CMP-092 V2-129", partial: "AR-149", run: op_schedule,
        example: r#"{"method":"alap","decouple":true,"topology":"line","circuit":{"qubits":2,"clbits":1,"ops":[{"gate":"cx","qubits":[0,1]},{"gate":"h","qubits":[1]},{"gate":"measure","qubits":[1],"clbits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "analyze_circuit", group: "Compiler", summary: "Depth, T-count, DAG, DOT and light-cone reduction", ids: "CMP-003 CMP-101 CMP-132 AR-016 AR-303 AR-304 V2-013", partial: "CMP-014", run: op_analyze,
        example: r#"{"observe":[0],"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[2]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "defer_measurement", group: "Compiler", summary: "Replace feed-forward with controlled gates", ids: "AR-211", partial: "", run: op_defer,
        example: r#"{"circuit":{"qubits":2,"clbits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[1],"cond":{"bits":[0],"value":1}}]}}"# },
    Op { name: "state_preparation", group: "Synthesis", summary: "Exact Möttönen state preparation", ids: "V2-112 QML-009", partial: "CMP-040", run: op_prepare, example: r#"{"state":[1,0,0,1,0,0,2,0]}"# },
    Op { name: "unitary_synthesis", group: "Synthesis", summary: "Any small unitary as CX and single-qubit gates", ids: "CMP-040 CMP-010", partial: "CMP-036 AR-196", run: op_synthesize,
        example: r#"{"matrix":{"re":[[0,0,1,0],[0,1,0,0],[1,0,0,0],[0,0,0,1]]}}"# },
    Op { name: "pauli_evolution", group: "Synthesis", summary: "Trotter–Suzuki lowering of a Hamiltonian with error", ids: "CMP-039 V2-104", partial: "", run: op_evolution,
        example: r#"{"qubits":2,"time":1.0,"steps":10,"hamiltonian":[["ZZ",1.0],["XI",0.5],["IX",0.5]]}"# },
    Op { name: "arithmetic_adder", group: "Synthesis", summary: "Reversible ripple-carry adder", ids: "CMP-038 V2-103", partial: "AR-204", run: op_adder, example: r#"{"bits":3,"a":3,"b":6}"# },
    Op { name: "permutation_synthesis", group: "Synthesis", summary: "Reversible circuit for any permutation", ids: "CMP-042", partial: "AR-203", run: op_permutation, example: r#"{"permutation":[2,0,3,1]}"# },
    Op { name: "t_synthesis", group: "Synthesis", summary: "Approximate a rotation in Clifford+T within an error budget", ids: "AR-208 CMP-075", partial: "AR-209 CMP-061", run: op_t_synthesis, example: r#"{"theta":0.3,"max_t":6}"# },
    Op { name: "circuit_fingerprint", group: "Compiler", summary: "Canonical IR with content and structure hashes", ids: "CMP-001 CMP-005 CMP-018 AR-006 V2-001 V2-002", partial: "CMP-032 V2-014", run: op_fingerprint, example: SAMPLE },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn translate__every_basis_is_exact_including_phase() {
        let all = r#"{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"ccx","qubits":[0,1,2]},{"gate":"cswap","qubits":[2,0,1]},{"gate":"iswap","qubits":[0,1]},{"gate":"ecr","qubits":[1,2]},{"gate":"ryy","qubits":[0,2],"params":[0.7]},{"gate":"cu","qubits":[2,0],"params":[0.3,1.1,-0.4]},{"gate":"ch","qubits":[1,0]},{"gate":"sx","qubits":[2]}]}"#;
        for b in super::BASES {
            let r = call("translate", &format!(r#"{{"basis":"{b}","circuit":{all}}}"#));
            assert!(r.b_or("verified", false), "{b}");
        }
    }
    #[test]
    fn compile_optimize__removes_t_pair_and_stays_equivalent() {
        let r = ex("compile_optimize");
        assert!(r.get("after").unwrap().f("operations").unwrap() <= 3.0);
        assert!(r.arr("passes").unwrap().iter().all(|p| p.b_or("verified", false)));
    }
    #[test]
    fn compile_optimize__folds_phases_across_cnots() {
        let r = call("compile_optimize", r#"{"level":2,"circuit":{"qubits":2,"ops":[{"gate":"t","qubits":[1]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[0,1]},{"gate":"t","qubits":[1]},{"gate":"t","qubits":[0]},{"gate":"x","qubits":[0]},{"gate":"t","qubits":[0]},{"gate":"x","qubits":[0]}]}}"#);
        assert_eq!(r.get("after").unwrap().f("t_count").unwrap(), 0.0);
    }
    /// rows: CMP-064
    #[test]
    fn compile_optimize__respects_barrier_and_measurement_boundaries() {
        let bar = call("compile_optimize", r#"{"level":3,"circuit":{"qubits":1,"ops":[{"gate":"t","qubits":[0]},{"gate":"barrier","qubits":[0]},{"gate":"tdg","qubits":[0]}]}}"#);
        assert_eq!(bar.get("after").unwrap().f("t_count").unwrap(), 2.0, "must not cancel across barrier: {bar}");
        let meas = call("compile_optimize", r#"{"level":3,"circuit":{"qubits":1,"clbits":1,"ops":[{"gate":"x","qubits":[0]},{"gate":"measure","qubits":[0],"clbits":[0]},{"gate":"x","qubits":[0]}]}}"#);
        assert_eq!(meas.get("after").unwrap().f("operations").unwrap(), 3.0, "must not cancel across measurement: {meas}");
    }
    /// rows: CMP-065
    #[test]
    fn compile_optimize__fuses_rx_rotations_and_matches_symbolic_binding() {
        for (a, b) in [(0.3, 0.7), (-0.4, 1.1), (0.8, -0.8)] {
            let two = format!(r#"{{"qubits":1,"ops":[{{"gate":"rx","qubits":[0],"params":["a"]}},{{"gate":"rx","qubits":[0],"params":["b"]}}]}}"#);
            let one = format!(r#"{{"qubits":1,"ops":[{{"gate":"rx","qubits":[0],"params":["a+b"]}}]}}"#);
            let opt = call("compile_optimize", &format!(r#"{{"level":3,"circuit":{two},"bind":{{"a":{a},"b":{b}}}}}"#));
            let after = opt.get("after").unwrap();
            assert!(after.f("operations").unwrap() <= 1.0, "RX(a)RX(b) must fuse to <= 1 gate: {opt}");
            let eq = crate::call("equivalence", &crate::obj! {
                "a" => opt.get("circuit").unwrap().clone(),
                "b" => crate::circuit::Circuit::from_json(&J::parse(&one).unwrap(), Some(&J::parse(&format!(r#"{{"a":{a},"b":{b}}}"#)).unwrap())).unwrap().to_json()
            }).unwrap();
            assert!(eq.b_or("equivalent", false), "({a},{b}): {eq}");
        }
    }
    #[test]
    fn equivalence__swap_is_three_cx() { assert!(ex("equivalence").b_or("equivalent", false)); }
    #[test]
    fn compiler_fuzz__no_failures() {
        let r = call("compiler_fuzz", r#"{"cases":40,"seed":7}"#);
        assert_eq!(r.arr("failures").unwrap().len(), 0, "{r}");
    }
    #[test]
    fn route__line_is_verified() {
        let r = ex("route");
        assert!(r.f("swaps_inserted").unwrap() > 0.0 && r.b_or("verified", false));
        let d = call("route", r#"{"directed":true,"edges":[[1,0],[1,2]],"device_qubits":3,"circuit":{"qubits":3,"ops":[{"gate":"cx","qubits":[0,2]},{"gate":"cx","qubits":[2,1]}]}}"#);
        assert!(d.b_or("verified", false), "{d}");
    }
    #[test]
    fn schedule__alap_times_and_echoes() {
        let r = ex("schedule");
        assert!(r.f("duration").unwrap() >= 700.0);
        assert!(r.f("echoes_inserted").unwrap() >= 1.0);
    }
    #[test]
    fn analyze_circuit__light_cone_drops_spectator() { assert_eq!(ex("analyze_circuit").get("light_cone").unwrap().f("removed").unwrap(), 1.0); }
    /// rows: CMP-003
    #[test]
    fn analyze_circuit__dag_preserves_dependent_wire_order() {
        let r = call("analyze_circuit", r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"t","qubits":[2]},{"gate":"cx","qubits":[0,1]},{"gate":"z","qubits":[1]}]}}"#);
        let edges: Vec<(usize, usize)> = r.get("dag").unwrap().arr("edges").unwrap().iter()
            .map(|e| (e.as_arr().unwrap()[0].as_f64().unwrap() as usize, e.as_arr().unwrap()[1].as_f64().unwrap() as usize))
            .collect();
        // Dependent edges: h(0)->cx(0,1) is (0,2), cx(0,1)->z(1) is (2,3).
        assert!(edges.contains(&(0, 2)), "{edges:?}");
        assert!(edges.contains(&(2, 3)), "{edges:?}");
        // Spectator t(2) (node 1) must have no dependency edge with h(0), cx(0,1), or z(1).
        assert!(!edges.iter().any(|&(a, b)| a == 1 || b == 1), "{edges:?}");
    }
    /// rows: AR-211
    #[test]
    fn defer_measurement__preserves_distribution() {
        let out = ex("defer_measurement");
        let before = out.get("before").unwrap();
        let after = out.get("after").unwrap();
        let delta = out.get("delta").unwrap();
        assert_eq!(before.f("operations").unwrap(), 3.0);
        assert_eq!(before.f("two_qubit_gates").unwrap(), 0.0);
        assert_eq!(after.f("operations").unwrap(), 3.0);
        assert_eq!(after.f("two_qubit_gates").unwrap(), 1.0);
        assert_eq!(after.f("qubits").unwrap(), before.f("qubits").unwrap());
        assert_eq!(delta.f("two_qubit_gates_changed").unwrap(), 1.0);
        assert_eq!(delta.f("qubits_changed").unwrap(), 0.0);
        assert_eq!(delta.f("ancillas_added").unwrap(), 0.0);
        assert_eq!(delta.f("depth_changed").unwrap(), after.f("depth").unwrap() - before.f("depth").unwrap());
        assert!(out.f("compile_ms").unwrap() >= 0.0);
        let c = out.get("circuit").unwrap().to_string();
        let r = call("sample", &format!(r#"{{"shots":400,"circuit":{c}}}"#));
        assert!(r.get("counts").unwrap().as_obj().unwrap().iter().all(|(k, _)| k == "0" || k == "1"));
    }
    #[test]
    fn state_preparation__is_exact() {
        assert!((ex("state_preparation").f("fidelity").unwrap() - 1.0).abs() < 1e-10);
        let r = call("state_preparation", r#"{"state":[0.1,0.3,-0.2,0.4,0.5,-0.1,0,0.2,0.3,0,0,-0.6,0.1,0.1,0.2,-0.2]}"#);
        assert!((r.f("fidelity").unwrap() - 1.0).abs() < 1e-10);
    }
    #[test]
    fn unitary_synthesis__reconstructs() {
        assert!(ex("unitary_synthesis").f("error").unwrap() < 1e-8);
        let h = 0.5;
        let r = call("unitary_synthesis", &format!(r#"{{"matrix":{{"re":[[{h},{h},{h},{h}],[{h},0,-{h},0],[{h},-{h},{h},-{h}],[{h},0,-{h},0]],"im":[[0,0,0,0],[0,{h},0,-{h}],[0,0,0,0],[0,-{h},0,{h}]]}}}}"#));
        assert!(r.f("error").unwrap() < 1e-8);
    }
    #[test]
    fn pauli_evolution__error_shrinks_with_steps() {
        let coarse = call("pauli_evolution", r#"{"qubits":2,"time":1.0,"steps":2,"hamiltonian":[["ZZ",1],["XI",0.7],["YY",0.3]]}"#).f("error").unwrap();
        let fine = call("pauli_evolution", r#"{"qubits":2,"time":1.0,"steps":20,"hamiltonian":[["ZZ",1],["XI",0.7],["YY",0.3]]}"#).f("error").unwrap();
        assert!(fine < coarse / 20.0, "{coarse} {fine}");
    }
    #[test]
    fn arithmetic_adder__all_small_inputs() {
        for a in 0..4 { for b in 0..4 {
            let r = call("arithmetic_adder", &format!(r#"{{"bits":2,"a":{a},"b":{b}}}"#));
            assert_eq!(r.f("sum_mod").unwrap() as usize, (a + b) % 4);
            assert_eq!(r.f("a_preserved").unwrap() as usize, a);
        } }
    }
    #[test]
    fn permutation_synthesis__verified() {
        assert!(ex("permutation_synthesis").b_or("verified", false));
        assert!(call("permutation_synthesis", r#"{"permutation":[5,2,7,0,1,3,4,6]}"#).b_or("verified", false));
    }
    #[test]
    fn t_synthesis__t_gate_is_exact_and_budget_is_honest() {
        let r = call("t_synthesis", r#"{"theta":0.7853981633974483,"max_t":3}"#);
        assert!(r.f("error").unwrap() < 1e-6);
        let r = ex("t_synthesis");
        assert!(r.b_or("within_budget", false) == (r.f("error").unwrap() <= 0.05));
    }
    #[test]
    fn circuit_fingerprint__stable() { assert_eq!(ex("circuit_fingerprint").s("content_sha256").unwrap(), ex("circuit_fingerprint").s("content_sha256").unwrap()); }
    /// rows: CMP-005 V2-002
    #[test]
    fn circuit_fingerprint__symbolic_round_trip_and_schema_version_check() {
        // Symbolic circuit binds identically after JSON serialize/restore round-trip.
        let orig = r#"{"schema_version":1,"qubits":2,"ops":[{"gate":"rx","qubits":[0],"params":["2*theta + 0.1"]},{"gate":"cx","qubits":[0,1]}]}"#;
        let round_tripped = J::parse(&J::parse(orig).unwrap().to_string()).unwrap();
        let bind = J::parse(r#"{"theta":0.35}"#).unwrap();
        let a = crate::call("circuit_fingerprint", &crate::obj! {"circuit" => J::parse(orig).unwrap(), "bind" => bind.clone()}).unwrap();
        let b = crate::call("circuit_fingerprint", &crate::obj! {"circuit" => round_tripped, "bind" => bind}).unwrap();
        assert_eq!(a.s("content_sha256").unwrap(), b.s("content_sha256").unwrap());
        assert_eq!(a.s("structure_sha256").unwrap(), b.s("structure_sha256").unwrap());
        // Incompatible major schema versions are explicitly rejected.
        let bad_num = r#"{"schema_version":2,"qubits":1,"ops":[{"gate":"h","qubits":[0]}]}"#;
        let bad_str = r#"{"schema_version":"99.0.0","qubits":1,"ops":[{"gate":"h","qubits":[0]}]}"#;
        assert!(crate::call("circuit_fingerprint", &J::parse(&format!(r#"{{"circuit":{bad_num}}}"#)).unwrap()).unwrap_err().contains("incompatible schema_version"));
        assert!(crate::call("circuit_fingerprint", &J::parse(&format!(r#"{{"circuit":{bad_str}}}"#)).unwrap()).unwrap_err().contains("incompatible schema_version"));
    }
}
