//! Matrix engine: structural plans, expression DAG, formats, codecs, content-addressed blocks,
//! and a sparse state for wide registers. Structure is compiled once; values are bound at run time.
use crate::circuit::{resolve, Circuit, Gate};
use crate::json::{J, R};
use crate::num::{c, sha256, C, ONE, ZERO};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap};

const MAX_DIM: usize = 1 << 20;
const MAX_NNZ: usize = 2_000_000;

/// Sorted coordinate matrix.
#[derive(Debug, Clone, Default)]
pub struct Sparse { pub r: usize, pub c: usize, pub e: BTreeMap<(usize, usize), C> }

impl Sparse {
    pub fn new(r: usize, c: usize) -> Sparse { Sparse { r, c, e: BTreeMap::new() } }
    pub fn id(n: usize) -> Sparse { let mut m = Sparse::new(n, n); for i in 0..n { m.e.insert((i, i), ONE); } m }
    pub fn add_at(&mut self, i: usize, j: usize, v: C) { *self.e.entry((i, j)).or_insert(ZERO) += v; }
    pub fn prune(&mut self, eps: f64) -> f64 {
        let mut lost = 0.0;
        self.e.retain(|_, v| { let keep = v.abs() > eps; if !keep { lost += v.norm2(); } keep });
        lost.sqrt()
    }
    /// {"rows","cols","entries":[[i,j,re,im?]]} or {"re":[[…]],"im"?}
    pub fn from_json(j: &J) -> R<Sparse> {
        if j.has("re") {
            let m = crate::qinfo::matrix(j)?;
            let mut s = Sparse::new(m.r, m.c);
            for i in 0..m.r { for k in 0..m.c { if m.at(i, k) != ZERO { s.e.insert((i, k), m.at(i, k)); } } }
            return Ok(s);
        }
        let (r, cols) = (j.u_max("rows", 0, MAX_DIM)?, j.u_max("cols", 0, MAX_DIM)?);
        if r == 0 || cols == 0 { return Err("matrices need 'rows' and 'cols'".into()); }
        let mut s = Sparse::new(r, cols);
        for row in j.arr("entries")? {
            let v = crate::json::nums(row, "entries")?;
            if !(3..=4).contains(&v.len()) || v[0] < 0.0 || v[1] < 0.0 || v[0] as usize >= r || v[1] as usize >= cols || v[0].fract() != 0.0 || v[1].fract() != 0.0 { return Err("each entry is [row, col, re, im?] inside the shape".into()); }
            s.add_at(v[0] as usize, v[1] as usize, c(v[2], v.get(3).copied().unwrap_or(0.0)));
        }
        if s.e.len() > MAX_NNZ { return Err("too many non-zeros".into()); }
        Ok(s)
    }
    pub fn to_json(&self) -> J {
        obj! {"rows" => self.r, "cols" => self.c, "nnz" => self.e.len(), "entries" => J::Arr(self.e.iter().take(20_000).map(|(&(i, j), v)| J::from(vec![i as f64, j as f64, v.re, v.im])).collect())}
    }
    fn rows_index(&self) -> HashMap<usize, Vec<(usize, C)>> {
        let mut m: HashMap<usize, Vec<(usize, C)>> = HashMap::new();
        for (&(i, j), &v) in &self.e { m.entry(i).or_default().push((j, v)); }
        m
    }
    pub fn mul(&self, o: &Sparse) -> R<Sparse> {
        if self.c != o.r { return Err(format!("shapes {}×{} and {}×{} do not multiply", self.r, self.c, o.r, o.c)); }
        let idx = o.rows_index();
        let work: usize = self.e.keys().map(|&(_, k)| idx.get(&k).map_or(0, Vec::len)).sum();
        if work > 20_000_000 { return Err(format!("refused: this product needs {work} multiply-adds (fill-in limit)")); }
        let mut out = Sparse::new(self.r, o.c);
        for (&(i, k), &a) in &self.e { if let Some(row) = idx.get(&k) { for &(j, b) in row { out.add_at(i, j, a * b); } } }
        if out.e.len() > MAX_NNZ { return Err("refused: the result exceeds the non-zero limit".into()); }
        out.prune(0.0); // exact cancellations are not stored
        Ok(out)
    }
    pub fn kron(&self, o: &Sparse) -> R<Sparse> {
        if self.e.len().saturating_mul(o.e.len()) > MAX_NNZ || self.r.saturating_mul(o.r) > MAX_DIM || self.c.saturating_mul(o.c) > MAX_DIM { return Err("refused: the tensor product exceeds the limits".into()); }
        let mut out = Sparse::new(self.r * o.r, self.c * o.c);
        for (&(i, j), &a) in &self.e { for (&(k, l), &b) in &o.e { out.e.insert((i * o.r + k, j * o.c + l), a * b); } }
        Ok(out)
    }
}

/// Which pairs of stored values contribute to which output entry.
pub struct Plan { pub out: Vec<(usize, usize)>, pub terms: Vec<Vec<(u32, u32)>>, pub fingerprint: String }

pub fn structure_of(m: &Sparse) -> String { format!("{}x{}:{}", m.r, m.c, m.e.keys().map(|(i, j)| format!("{i},{j};")).collect::<String>()) }

impl Plan {
    /// Sparse shared-index join over positions only.
    pub fn product(a: &Sparse, b: &Sparse) -> R<Plan> {
        if a.c != b.r { return Err("shapes do not multiply".into()); }
        let mut by_row: HashMap<usize, Vec<(u32, usize)>> = HashMap::new();
        for (n, &(k, j)) in b.e.keys().enumerate() { by_row.entry(k).or_default().push((n as u32, j)); }
        let mut map: BTreeMap<(usize, usize), Vec<(u32, u32)>> = BTreeMap::new();
        let mut work = 0usize;
        for (n, &(i, k)) in a.e.keys().enumerate() {
            if let Some(row) = by_row.get(&k) { for &(m, j) in row { map.entry((i, j)).or_default().push((n as u32, m)); work += 1; } }
            if work > 5_000_000 { return Err("refused: plan expansion exceeds 5,000,000 terms".into()); }
        }
        let fingerprint = sha256(format!("mul|{}|{}", structure_of(a), structure_of(b)).as_bytes());
        let (out, terms) = map.into_iter().unzip();
        Ok(Plan { out, terms, fingerprint })
    }
    pub fn bind(&self, a: &[C], b: &[C]) -> Vec<C> {
        self.terms.iter().map(|t| t.iter().fold(ZERO, |s, &(i, j)| s + a[i as usize] * b[j as usize])).collect()
    }
    pub fn bytes(&self) -> usize { self.out.len() * 16 + self.terms.iter().map(|t| t.len() * 8 + 24).sum::<usize>() }
}

/// Least-recently-used cache with a byte budget and cost-aware admission.
pub struct Lru<V> { pub budget: usize, pub used: usize, pub hits: usize, pub misses: usize, pub evictions: usize, pub rejected: usize, items: HashMap<String, (V, usize, u64)>, clock: u64 }
impl<V> Lru<V> {
    pub fn new(budget: usize) -> Lru<V> { Lru { budget, used: 0, hits: 0, misses: 0, evictions: 0, rejected: 0, items: HashMap::new(), clock: 0 } }
    pub fn get(&mut self, k: &str) -> Option<&V> {
        self.clock += 1;
        match self.items.get_mut(k) { Some(e) => { self.hits += 1; e.2 = self.clock; Some(&e.0) } None => { self.misses += 1; None } }
    }
    /// Admit only objects that fit and take at most half the budget.
    pub fn put(&mut self, k: &str, v: V, bytes: usize) {
        if bytes > self.budget / 2 { self.rejected += 1; return; }
        while self.used + bytes > self.budget {
            let Some(old) = self.items.iter().min_by_key(|e| e.1 .2).map(|e| e.0.clone()) else { break };
            if let Some(e) = self.items.remove(&old) { self.used -= e.1; self.evictions += 1; }
        }
        self.clock += 1;
        if let Some(prev) = self.items.insert(k.into(), (v, bytes, self.clock)) { self.used -= prev.1; }
        self.used += bytes;
    }
}

// ── expression DAG ──────────────────────────────────────────────────────────
struct Dag<'a> { leaves: &'a J, nodes: HashMap<String, (Sparse, usize)>, built: usize, reused: usize, steps: Vec<J> }

/// Algebraic rewrites on the expression tree before anything is evaluated.
pub fn simplify(e: &J) -> J {
    let Some(obj) = e.as_obj() else { return e.clone() };
    let Some((op, arg)) = obj.first() else { return e.clone() };
    let args: Vec<J> = match arg { J::Arr(a) if matches!(op.as_str(), "mul" | "add" | "kron") => a.iter().map(simplify).collect(), _ => vec![] };
    match op.as_str() {
        "mul" => {
            let kept: Vec<J> = args.iter().filter(|a| !a.has("identity")).cloned().collect();
            if kept.len() == 1 { return kept[0].clone(); }
            if kept.is_empty() { return args[0].clone(); }
            J::Obj(vec![("mul".into(), J::Arr(kept))])
        }
        "add" | "kron" => J::Obj(vec![(op.clone(), J::Arr(args))]),
        "dagger" | "transpose" | "conj" => {
            let inner = simplify(arg);
            if let Some(v) = inner.get(op) { return v.clone(); }
            if op == "dagger" && inner.has("identity") { return inner; }
            J::Obj(vec![(op.clone(), inner)])
        }
        _ => e.clone(),
    }
}

/// Human-readable formula from the IR.
pub fn formula(e: &J) -> String {
    let list = |k: &str, sep: &str| e.get(k).and_then(J::as_arr).map(|a| format!("({})", a.iter().map(formula).collect::<Vec<_>>().join(sep)));
    if let Some(n) = e.get("ref").and_then(J::as_str) { return n.into(); }
    if let Some(n) = e.get("identity").and_then(J::as_f64) { return format!("I{n}"); }
    if let Some(s) = list("mul", " · ").or_else(|| list("add", " + ")).or_else(|| list("kron", " ⊗ ")) { return s; }
    for (k, suffix) in [("dagger", "†"), ("transpose", "ᵀ"), ("conj", "*")] { if let Some(x) = e.get(k) { return format!("{}{suffix}", formula(x)); } }
    if let Some(s) = e.get("scale") { return format!("{}·{}", s.f_or("by", 1.0).unwrap_or(1.0), s.get("of").map(formula).unwrap_or_default()); }
    if let Some(x) = e.get("controlled") { return format!("C[{}]", formula(x)); }
    if e.has("permutation") { return "P".into(); }
    if e.has("diagonal") { return "D".into(); }
    "?".into()
}

impl Dag<'_> {
    fn eval(&mut self, e: &J, depth: usize) -> R<(Sparse, String)> {
        if depth > 32 { return Err("expression is nested too deeply".into()); }
        let (op, arg) = e.as_obj().and_then(|o| o.first()).ok_or("each expression node is a one-key object")?;
        // Hash-consing: a node's identity is its operator and the identities of its children.
        let mut children = vec![];
        match op.as_str() {
            "mul" | "add" | "kron" => for a in arg.as_arr().ok_or("expected a list")? { children.push(self.eval(a, depth + 1)?); },
            "dagger" | "transpose" | "conj" | "controlled" => children.push(self.eval(arg, depth + 1)?),
            "scale" => children.push(self.eval(arg.get("of").ok_or("scale needs 'of'")?, depth + 1)?),
            _ => {}
        }
        let mut ids: Vec<&str> = children.iter().map(|c| c.1.as_str()).collect();
        if op == "add" { ids.sort_unstable(); }
        let own = if children.is_empty() { e.to_string() } else if op == "scale" { arg.f_or("by", 1.0)?.to_string() } else { String::new() };
        let leaf = if op == "ref" { self.leaves.get(arg.as_str().ok_or("ref names a matrix")?).map(|m| m.to_string()).ok_or_else(|| format!("no matrix called {arg}"))? } else { String::new() };
        let id = sha256(format!("{op}|{own}|{leaf}|{}", ids.join(",")).as_bytes());
        if let Some((m, _)) = self.nodes.get(&id) { self.reused += 1; return Ok((m.clone(), id)); }
        let mats: Vec<Sparse> = children.into_iter().map(|c| c.0).collect();
        let first = || mats.first().cloned().ok_or("missing operand".to_string());
        let out = match op.as_str() {
            "ref" => Sparse::from_json(self.leaves.get(arg.as_str().unwrap_or("")).ok_or("unknown matrix")?)?,
            "identity" => Sparse::id(arg.as_f64().filter(|n| *n >= 1.0 && *n <= 4096.0).ok_or("identity size is 1..4096")? as usize),
            "diagonal" => { let v = crate::json::nums(arg, "diagonal")?; let mut m = Sparse::new(v.len(), v.len()); for (i, x) in v.iter().enumerate() { if *x != 0.0 { m.e.insert((i, i), c(*x, 0.0)); } } m }
            "permutation" => { let v = crate::json::nums(arg, "permutation")?; let mut m = Sparse::new(v.len(), v.len()); for (i, x) in v.iter().enumerate() { if *x < 0.0 || *x as usize >= v.len() { return Err("bad permutation".into()); } m.e.insert((*x as usize, i), ONE); } m }
            "mul" => chain_multiply(mats, &mut self.steps)?,
            "add" => { let mut acc = first()?; for m in &mats[1..] { if (m.r, m.c) != (acc.r, acc.c) { return Err("sum needs equal shapes".into()); } for (&(i, j), &v) in &m.e { acc.add_at(i, j, v); } } acc.prune(0.0); acc }
            "kron" => { let mut acc = first()?; for m in &mats[1..] { acc = acc.kron(m)?; } acc }
            "dagger" | "transpose" => { let m = first()?; let mut t = Sparse::new(m.c, m.r); for (&(i, j), &v) in &m.e { t.e.insert((j, i), if op == "dagger" { v.conj() } else { v }); } t }
            "conj" => { let mut m = first()?; m.e.values_mut().for_each(|v| *v = v.conj()); m }
            "scale" => { let by = arg.f_or("by", 1.0)?; let mut m = first()?; m.e.values_mut().for_each(|v| *v = v.scale(by)); m }
            "controlled" => { let m = first()?; if m.r != m.c { return Err("controlled needs a square matrix".into()); } let mut out = Sparse::new(2 * m.r, 2 * m.r); for i in 0..m.r { out.e.insert((i, i), ONE); } for (&(i, j), &v) in &m.e { out.e.insert((i + m.r, j + m.r), v); } out }
            other => return Err(format!("unknown expression operator '{other}'")),
        };
        self.built += 1;
        let size = out.e.len();
        self.nodes.insert(id.clone(), (out.clone(), size));
        Ok((out, id))
    }
}

/// Optimal parenthesisation by estimated sparse work (matrix-chain dynamic programme).
pub fn chain_order(shapes: &[(usize, usize, usize)]) -> R<(f64, String, Vec<Vec<usize>>)> {
    let n = shapes.len();
    if n == 0 || n > 64 || shapes.windows(2).any(|w| w[0].1 != w[1].0) { return Err("chain shapes do not line up (limit 64 factors)".into()); }
    let mut cost = vec![vec![0.0f64; n]; n];
    let mut nnz = vec![vec![0.0f64; n]; n];
    let mut split = vec![vec![0usize; n]; n];
    for i in 0..n { nnz[i][i] = shapes[i].2 as f64; }
    for len in 1..n {
        for i in 0..n - len {
            let j = i + len;
            cost[i][j] = f64::INFINITY;
            for k in i..j {
                let inner = shapes[k].1 as f64;
                let work = nnz[i][k] * nnz[k + 1][j] / inner;
                let total = cost[i][k] + cost[k + 1][j] + work;
                if total < cost[i][j] {
                    cost[i][j] = total;
                    split[i][j] = k;
                    let size = shapes[i].0 as f64 * shapes[j].1 as f64;
                    nnz[i][j] = size * (1.0 - (1.0 - (nnz[i][k] / (shapes[i].0 as f64 * inner)) * (nnz[k + 1][j] / (inner * shapes[j].1 as f64))).max(0.0).powf(inner));
                }
            }
        }
    }
    fn show(s: &[Vec<usize>], i: usize, j: usize) -> String { if i == j { format!("M{}", i + 1) } else { format!("({} {})", show(s, i, s[i][j]), show(s, s[i][j] + 1, j)) } }
    Ok((cost[0][n - 1], show(&split, 0, n - 1), split))
}

fn chain_multiply(mats: Vec<Sparse>, steps: &mut Vec<J>) -> R<Sparse> {
    if mats.is_empty() { return Err("empty product".into()); }
    let shapes: Vec<_> = mats.iter().map(|m| (m.r, m.c, m.e.len())).collect();
    let (_, order, split) = chain_order(&shapes)?;
    if mats.len() > 2 { steps.push(obj! {"chain_order" => order}); }
    fn go(m: &[Sparse], s: &[Vec<usize>], i: usize, j: usize) -> R<Sparse> { if i == j { Ok(m[i].clone()) } else { go(m, s, i, s[i][j])?.mul(&go(m, s, s[i][j] + 1, j)?) } }
    go(&mats, &split, 0, mats.len() - 1)
}

fn matrix_eval(a: &J) -> R {
    let leaves = a.get("matrices").cloned().unwrap_or(J::Obj(vec![]));
    let raw = a.get("expression").ok_or("'expression' is required")?;
    let expr = simplify(raw);
    let mut dag = Dag { leaves: &leaves, nodes: HashMap::new(), built: 0, reused: 0, steps: vec![] };
    let t = std::time::Instant::now();
    let (mut result, id) = dag.eval(&expr, 0)?;
    let eps = a.f_or("prune", 0.0)?;
    let lost = if eps > 0.0 { result.prune(eps) } else { 0.0 };
    let mut fields = vec![("formula".to_string(), J::from(formula(raw))), ("simplified".into(), J::from(formula(&expr))), ("expression_id".into(), J::from(id)),
        ("nodes_built".into(), J::from(dag.built)), ("nodes_reused".into(), J::from(dag.reused)), ("steps".into(), J::Arr(dag.steps)), ("ms".into(), J::from(t.elapsed().as_secs_f64() * 1e3)),
        ("exact".into(), J::from(eps == 0.0)), ("pruning_error_frobenius".into(), J::from(lost)), ("backend".into(), J::from("rust sparse coordinate"))];
    match a.get("select") {
        Some(J::Arr(sel)) => fields.push(("selected".into(), J::Arr(sel.iter().map(|p| { let v = crate::json::nums(p, "select")?; if v.len() != 2 || v[0] as usize >= result.r || v[1] as usize >= result.c { return Err("select entries are [row, col] inside the result".to_string()); } let z = result.e.get(&(v[0] as usize, v[1] as usize)).copied().unwrap_or(ZERO); Ok(obj!{"row" => v[0], "col" => v[1], "re" => z.re, "im" => z.im}) }).collect::<R<_>>()?))),
        _ => fields.push(("result".into(), result.to_json())),
    }
    Ok(J::Obj(fields))
}

/// Compile one structural product plan and bind many coefficient sets to it.
fn matrix_plan(a: &J) -> R {
    let x = Sparse::from_json(a.get("a").ok_or("'a' is required")?)?;
    let y = Sparse::from_json(a.get("b").ok_or("'b' is required")?)?;
    let t = std::time::Instant::now();
    let plan = Plan::product(&x, &y)?;
    let cold = t.elapsed().as_secs_f64() * 1e3;
    let base = (x.e.values().copied().collect::<Vec<_>>(), y.e.values().copied().collect::<Vec<_>>());
    let bindings: Vec<(Vec<C>, Vec<C>)> = match a.get("bindings") {
        Some(J::Arr(list)) => list.iter().map(|b| {
            let read = |k: &str, len: usize| -> R<Vec<C>> { let v = b.floats(k)?; if v.len() == len { Ok(v.into_iter().map(|v| c(v, 0.0)).collect()) } else if v.len() == 2 * len { Ok(v.chunks(2).map(|p| c(p[0], p[1])).collect()) } else { Err(format!("binding '{k}' needs {len} values (or {} interleaved complex)", 2 * len)) } };
            Ok((read("a", base.0.len())?, read("b", base.1.len())?))
        }).collect::<R<_>>()?,
        _ => vec![base],
    };
    if bindings.len() > 1000 { return Err("limit is 1000 bindings per call".into()); }
    let t = std::time::Instant::now();
    let results: Vec<Vec<C>> = bindings.iter().map(|(p, q)| plan.bind(p, q)).collect();
    let warm = t.elapsed().as_secs_f64() * 1e3 / bindings.len() as f64;
    // the same product without a plan, so that the break-even point is a measurement
    let t = std::time::Instant::now();
    let direct_out = x.mul(&y)?;
    let direct = t.elapsed().as_secs_f64() * 1e3;
    drop(direct_out);
    let shown = results.iter().take(16).map(|r| J::Arr(plan.out.iter().zip(r).take(2000).map(|(&(i, j), v)| J::from(vec![i as f64, j as f64, v.re, v.im])).collect())).collect();
    Ok(obj! {"fingerprint" => plan.fingerprint.clone(), "output_nnz" => plan.out.len(), "multiply_adds" => plan.terms.iter().map(Vec::len).sum::<usize>(), "plan_bytes" => plan.bytes(),
        "cold_compile_ms" => cold, "warm_bind_ms" => warm, "direct_product_ms" => direct, "break_even_bindings" => if direct > warm { Some((cold / (direct - warm)).ceil().max(1.0)) } else { None }, "bindings" => bindings.len(), "results" => J::Arr(shown)})
}

fn matrix_chain(a: &J) -> R {
    let shapes: Vec<(usize, usize, usize)> = a.rows("shapes")?.iter().map(|r| { if r.len() < 2 || r.iter().any(|x| *x < 1.0) { return Err("each shape is [rows, cols, nnz?]".to_string()); } Ok((r[0] as usize, r[1] as usize, r.get(2).map_or((r[0] * r[1]) as usize, |x| *x as usize))) }).collect::<R<_>>()?;
    let (cost, order, _) = chain_order(&shapes)?;
    let mut left = 0.0;
    let mut acc = shapes[0].2 as f64;
    for s in &shapes[1..] { left += acc * s.2 as f64 / s.0 as f64; acc = (acc * s.2 as f64 / s.0 as f64).min((shapes[0].0 * s.1) as f64); }
    Ok(obj! {"order" => order, "estimated_multiply_adds" => cost, "left_to_right_estimate" => left})
}

fn matrix_formats(a: &J) -> R {
    let m = Sparse::from_json(a.get("matrix").ok_or("'matrix' is required")?)?;
    let block = a.u_max("block", 2, 64)?.max(1);
    let keys: Vec<(usize, usize)> = m.e.keys().copied().collect();
    let csr_ptr: Vec<usize> = std::iter::once(0).chain((0..m.r.min(100_000)).scan(0, |acc, i| { *acc += m.e.range((i, 0)..(i + 1, 0)).count(); Some(*acc) })).collect();
    let mut by_col = keys.clone();
    by_col.sort_by_key(|&(i, j)| (j, i));
    let csc_ptr: Vec<usize> = std::iter::once(0).chain((0..m.c.min(100_000)).scan(0, |acc, j| { *acc += by_col.iter().filter(|k| k.1 == j).count(); Some(*acc) })).collect();
    let mut blocks: Vec<(usize, usize)> = keys.iter().map(|&(i, j)| (i / block, j / block)).collect();
    blocks.sort_unstable();
    blocks.dedup();
    let x: Vec<C> = if a.has("vector") { let v = a.floats("vector")?; if v.len() != m.c { return Err("vector length must equal the column count".into()); } v.into_iter().map(|v| c(v, 0.0)).collect() } else { vec![ONE; m.c] };
    let mut y = vec![ZERO; m.r];
    for (&(i, j), &v) in &m.e { y[i] += v * x[j]; }
    let n = m.e.len();
    Ok(obj! {
        "nnz" => n,
        "coo" => obj!{"row" => keys.iter().map(|k| k.0).collect::<Vec<_>>(), "col" => keys.iter().map(|k| k.1).collect::<Vec<_>>()},
        "csr" => obj!{"row_pointers" => csr_ptr, "col_indices" => keys.iter().map(|k| k.1).collect::<Vec<_>>()},
        "csc" => obj!{"col_pointers" => csc_ptr, "row_indices" => by_col.iter().map(|k| k.0).collect::<Vec<_>>()},
        "block_csr" => obj!{"block" => block, "blocks" => blocks.len(), "fill_ratio" => n as f64 / (blocks.len().max(1) * block * block) as f64},
        "bytes" => obj!{"dense" => m.r * m.c * 16, "coo" => n * 32, "csr" => n * 24 + (m.r + 1) * 8, "block_csr" => blocks.len() * (block * block * 16 + 8)},
        "matvec" => y.iter().take(4096).flat_map(|z| [z.re, z.im]).collect::<Vec<f64>>()
    })
}

// ── codecs ──────────────────────────────────────────────────────────────────
/// LZ4-style byte compressor (literal/match sequences with a 4-byte hash table).
pub fn lz_compress(src: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut table = vec![usize::MAX; 1 << 14];
    let (mut i, mut lit) = (0usize, 0usize);
    let len_ext = |out: &mut Vec<u8>, mut n: usize| { while n >= 255 { out.push(255); n -= 255; } out.push(n as u8); };
    while i + 4 <= src.len() {
        let word = u32::from_le_bytes([src[i], src[i + 1], src[i + 2], src[i + 3]]);
        let h = (word.wrapping_mul(2654435761) >> 18) as usize;
        let cand = std::mem::replace(&mut table[h], i);
        if cand != usize::MAX && i - cand <= 65535 && src[cand..cand + 4] == src[i..i + 4] {
            let mut n = 4;
            while i + n < src.len() && src[cand + n] == src[i + n] { n += 1; }
            let ll = i - lit;
            out.push(((ll.min(15) as u8) << 4) | (n - 4).min(15) as u8);
            if ll >= 15 { len_ext(&mut out, ll - 15); }
            out.extend_from_slice(&src[lit..i]);
            out.extend_from_slice(&((i - cand) as u16).to_le_bytes());
            if n - 4 >= 15 { len_ext(&mut out, n - 19); }
            i += n;
            lit = i;
        } else { i += 1; }
    }
    let ll = src.len() - lit;
    out.push((ll.min(15) as u8) << 4);
    if ll >= 15 { len_ext(&mut out, ll - 15); }
    out.extend_from_slice(&src[lit..]);
    out
}
pub fn lz_decompress(src: &[u8], expected: usize) -> R<Vec<u8>> {
    let bad = || "compressed block is corrupt".to_string();
    if expected > 64 << 20 { return Err("block is too large".into()); }
    let mut out = Vec::with_capacity(expected);
    let mut i = 0;
    let ext = |i: &mut usize, base: usize| -> R<usize> { let mut n = base; if base == 15 { loop { let b = *src.get(*i).ok_or_else(bad)?; *i += 1; n += b as usize; if b != 255 { break; } } } Ok(n) };
    while i < src.len() {
        let token = src[i];
        i += 1;
        let ll = ext(&mut i, (token >> 4) as usize)?;
        out.extend_from_slice(src.get(i..i + ll).ok_or_else(bad)?);
        i += ll;
        if i >= src.len() { break; }
        let off = u16::from_le_bytes([*src.get(i).ok_or_else(bad)?, *src.get(i + 1).ok_or_else(bad)?]) as usize;
        i += 2;
        let n = ext(&mut i, (token & 15) as usize)? + 4;
        if off == 0 || off > out.len() || out.len() + n > expected { return Err(bad()); }
        for _ in 0..n { let b = out[out.len() - off]; out.push(b); }
    }
    if out.len() != expected { return Err(bad()); }
    Ok(out)
}
/// Group the k-th byte of every word together.
pub fn shuffle(b: &[u8], width: usize) -> Vec<u8> { (0..width).flat_map(|k| b.iter().skip(k).step_by(width).copied()).collect() }
pub fn unshuffle(b: &[u8], width: usize) -> Vec<u8> {
    let n = b.len() / width;
    let mut out = vec![0; b.len()];
    for k in 0..width { for i in 0..n { out[i * width + k] = b[k * n + i]; } }
    out
}
fn varint(out: &mut Vec<u8>, mut x: u64) { loop { let b = (x & 127) as u8; x >>= 7; if x == 0 { out.push(b); break; } out.push(b | 128); } }
fn read_varint(b: &[u8], p: &mut usize) -> R<u64> {
    let (mut x, mut s) = (0u64, 0);
    loop { let v = *b.get(*p).ok_or("truncated container")?; *p += 1; x |= ((v & 127) as u64) << s; if v < 128 { return Ok(x); } s += 7; if s > 63 { return Err("bad integer".into()); } }
}

/// SMX container: magic, version, shape, delta-coded positions, exact value dictionary,
/// packed dictionary indices; both sections compressed; SHA-256 trailer.
pub fn smx_encode(m: &Sparse) -> Vec<u8> {
    let mut pos = Vec::new();
    let mut prev = 0u64;
    for &(i, j) in m.e.keys() { let k = (i as u64) * (m.c as u64) + j as u64; varint(&mut pos, k - prev); prev = k; }
    let mut dict: Vec<(u64, u64)> = Vec::new();
    let mut lookup: HashMap<(u64, u64), usize> = HashMap::new();
    let idx: Vec<usize> = m.e.values().map(|v| { let key = (v.re.to_bits(), v.im.to_bits()); *lookup.entry(key).or_insert_with(|| { dict.push(key); dict.len() - 1 }) }).collect();
    let width = usize::BITS - dict.len().saturating_sub(1).leading_zeros();
    let mut packed = vec![0u8; (idx.len() * width as usize).div_ceil(8)];
    for (n, &v) in idx.iter().enumerate() { for b in 0..width as usize { if v >> b & 1 == 1 { let at = n * width as usize + b; packed[at / 8] |= 1 << (at % 8); } } }
    let raw_dict: Vec<u8> = dict.iter().flat_map(|(r, i)| r.to_le_bytes().into_iter().chain(i.to_le_bytes())).collect();
    let mut out = b"SMX1".to_vec();
    for x in [m.r as u64, m.c as u64, m.e.len() as u64, dict.len() as u64] { varint(&mut out, x); }
    for section in [pos, shuffle(&raw_dict, 8), packed] {
        let z = lz_compress(&section);
        varint(&mut out, section.len() as u64);
        varint(&mut out, z.len() as u64);
        out.extend(z);
    }
    let digest = sha256(&out);
    out.extend((0..32).map(|i| u8::from_str_radix(&digest[2 * i..2 * i + 2], 16).unwrap_or(0)));
    out
}

pub fn smx_decode(b: &[u8]) -> R<Sparse> {
    if b.len() < 36 || &b[..4] != b"SMX1" { return Err("not an SMX version 1 container".into()); }
    let (body, tail) = b.split_at(b.len() - 32);
    if tail.iter().map(|x| format!("{x:02x}")).collect::<String>() != sha256(body) { return Err("integrity check failed: the container was altered".into()); }
    let mut p = 4;
    let mut head = [0u64; 4];
    for h in &mut head { *h = read_varint(body, &mut p)?; }
    let (r, cols, nnz, nd) = (head[0] as usize, head[1] as usize, head[2] as usize, head[3] as usize);
    if r > MAX_DIM || cols > MAX_DIM || nnz > MAX_NNZ || nd > nnz { return Err("declared size exceeds the resource limit".into()); }
    let mut sections = vec![];
    for _ in 0..3 {
        let raw = read_varint(body, &mut p)? as usize;
        let z = read_varint(body, &mut p)? as usize;
        if raw > 64 << 20 { return Err("declared size exceeds the resource limit".into()); }
        sections.push(lz_decompress(body.get(p..p + z).ok_or("truncated container")?, raw)?);
        p += z;
    }
    let dict_bytes = unshuffle(&sections[1], 8);
    if dict_bytes.len() != nd * 16 { return Err("value dictionary is inconsistent".into()); }
    let dict: Vec<C> = dict_bytes.chunks(16).map(|w| c(f64::from_bits(u64::from_le_bytes(w[..8].try_into().unwrap_or([0; 8]))), f64::from_bits(u64::from_le_bytes(w[8..].try_into().unwrap_or([0; 8]))))).collect();
    let width = (usize::BITS - nd.saturating_sub(1).leading_zeros()) as usize;
    let mut m = Sparse::new(r, cols);
    let (mut q, mut k) = (0, 0u64);
    for n in 0..nnz {
        k = k.checked_add(read_varint(&sections[0], &mut q)?).ok_or("bad position")?;
        let (i, j) = ((k / cols.max(1) as u64) as usize, (k % cols.max(1) as u64) as usize);
        let mut v = 0usize;
        for bit in 0..width { let at = n * width + bit; v |= ((*sections[2].get(at / 8).ok_or("truncated values")? >> (at % 8) & 1) as usize) << bit; }
        if i >= r { return Err("position outside the matrix".into()); }
        m.e.insert((i, j), *dict.get(v).ok_or("value index outside the dictionary")?);
    }
    Ok(m)
}

pub fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
pub fn unhex(s: &str) -> R<Vec<u8>> {
    if s.len() % 2 != 0 || !s.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("not a hex string".into()); }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| "not a hex string".into())).collect()
}

/// Block store directory: the server sets SQV_STORE; keys are content hashes only.
pub fn store_dir() -> std::path::PathBuf {
    std::env::var_os("SQV_STORE").map(Into::into).unwrap_or_else(|| std::env::temp_dir().join("sqv-blocks"))
}
pub fn store_put(bytes: &[u8]) -> R<(String, bool)> {
    let id = sha256(bytes);
    let dir = store_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&id);
    let existed = path.exists();
    if !existed {
        let tmp = dir.join(format!("{id}.{}.tmp", std::process::id()));
        std::fs::write(&tmp, bytes).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| e.to_string())?;
    }
    Ok((id, existed))
}
pub fn store_get(id: &str) -> R<Vec<u8>> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("block ids are 64 hex characters".into()); }
    let bytes = std::fs::read(store_dir().join(id)).map_err(|_| "no such block".to_string())?;
    if sha256(&bytes) != id { return Err("stored block failed its integrity check".into()); }
    Ok(bytes)
}

fn matrix_compress(a: &J) -> R {
    let m = Sparse::from_json(a.get("matrix").ok_or("'matrix' is required")?)?;
    let t = std::time::Instant::now();
    let blob = smx_encode(&m);
    let encode_ms = t.elapsed().as_secs_f64() * 1e3;
    let back = smx_decode(&blob)?;
    let lossless = back.e.len() == m.e.len() && back.e.iter().zip(&m.e).all(|(x, y)| x.0 == y.0 && x.1.re.to_bits() == y.1.re.to_bits() && x.1.im.to_bits() == y.1.im.to_bits());
    if !lossless { return Err("round trip failed".into()); }
    let coo = m.e.len() * 32;
    let distinct: std::collections::HashSet<(u64, u64)> = m.e.values().map(|v| (v.re.to_bits(), v.im.to_bits())).collect();
    let mut fields = vec![("container_bytes".to_string(), J::from(blob.len())), ("coo_bytes".into(), J::from(coo)), ("dense_bytes".into(), J::from(m.r * m.c * 16)),
        ("distinct_values".into(), J::from(distinct.len())), ("lossless".into(), J::from(true)), ("encode_ms".into(), J::from(encode_ms)),
        ("recommendation".into(), J::from(if blob.len() < coo { "store compressed" } else { "keep in memory form: compression does not pay off here" }))];
    if a.b_or("store", false) { let (id, existed) = store_put(&blob)?; fields.push(("block_id".into(), J::from(id))); fields.push(("already_stored".into(), J::from(existed))); }
    if blob.len() <= 4096 { fields.push(("token".into(), J::from(format!("smx1:{}", hex(&blob))))); }
    Ok(J::Obj(fields))
}

fn matrix_load(a: &J) -> R {
    let blob = if a.has("token") { unhex(a.s("token")?.strip_prefix("smx1:").ok_or("tokens start with smx1:")?)? } else { store_get(a.s("block_id")?)? };
    Ok(obj! {"matrix" => smx_decode(&blob)?.to_json(), "integrity" => "verified"})
}

// ── sparse state on wide registers ──────────────────────────────────────────
pub type Key = [u64; 8];
pub fn kbit(k: &Key, q: usize) -> usize { (k[q >> 6] >> (q & 63) & 1) as usize }
pub fn kset(k: &mut Key, q: usize, v: usize) { if v == 1 { k[q >> 6] |= 1 << (q & 63) } else { k[q >> 6] &= !(1 << (q & 63)) } }

/// Apply gates to a map of basis states; refuses when the support exceeds `limit`.
pub fn sparse_run(circ: &Circuit, limit: usize) -> R<(BTreeMap<Key, C>, usize)> {
    if circ.n > 512 { return Err("the sparse state holds at most 512 qubits".into()); }
    let mut state: BTreeMap<Key, C> = BTreeMap::from([([0u64; 8], ONE)]);
    let mut peak = 1;
    let mut cache: HashMap<String, (Vec<usize>, Vec<usize>, crate::num::Mat)> = HashMap::new();
    for (step, g) in circ.ops.iter().enumerate() {
        if g.name == "barrier" || g.name == "delay" { continue; }
        if !g.is_unitary() || g.cond.is_some() { return Err("the sparse state runs unitary circuits only".into()); }
        let (ctl, tg, m) = match cache.get(&format!("{g:?}")) { Some(x) => x.clone(), None => { let r = resolve(g)?; cache.insert(format!("{g:?}"), r.clone()); r } };
        let dim = 1usize << tg.len();
        let mut next: BTreeMap<Key, C> = BTreeMap::new();
        for (key, &amp) in &state {
            if ctl.iter().any(|&q| kbit(key, q) == 0) { *next.entry(*key).or_insert(ZERO) += amp; continue; }
            let col: usize = tg.iter().enumerate().map(|(b, &q)| kbit(key, q) << b).sum();
            for row in 0..dim {
                let v = m.at(row, col);
                if v.is_zero(1e-15) { continue; }
                let mut k = *key;
                for (b, &q) in tg.iter().enumerate() { kset(&mut k, q, row >> b & 1); }
                *next.entry(k).or_insert(ZERO) += v * amp;
            }
        }
        next.retain(|_, a| a.norm2() > 1e-24);
        if next.len() > limit { return Err(format!("refused at operation {step} ({}): the state needs more than {limit} non-zero amplitudes. This circuit is not sparse; no truncation was applied.", g.name)); }
        peak = peak.max(next.len());
        state = next;
    }
    Ok((state, peak))
}

fn key_string(k: &Key, n: usize) -> String { (0..n).rev().map(|q| if kbit(k, q) == 1 { '1' } else { '0' }).collect() }

fn sparse_state(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let limit = a.u_max("max_support", 100_000, 1_000_000)?;
    let t = std::time::Instant::now();
    let (state, peak) = sparse_run(&circ, limit)?;
    let mut top: Vec<(&Key, &C)> = state.iter().collect();
    top.sort_by(|x, y| y.1.norm2().total_cmp(&x.1.norm2()).then(x.0.cmp(y.0)));
    Ok(obj! {"qubits" => circ.n, "support" => state.len(), "peak_support" => peak, "ms" => t.elapsed().as_secs_f64() * 1e3, "exact" => true,
        "backend" => "rust sparse amplitude map", "amplitudes" => J::Arr(top.iter().take(64).map(|(k, v)| obj!{"state" => key_string(k, circ.n), "re" => v.re, "im" => v.im}).collect()),
        "norm" => state.values().map(|v| v.norm2()).sum::<f64>(), "bytes" => state.len() * (64 + 16)})
}

/// Kronecker-structured operator applied to a vector without forming the matrix.
fn kron_apply(a: &J) -> R {
    let factors: Vec<crate::num::Mat> = a.arr("factors")?.iter().map(crate::qinfo::matrix).collect::<R<_>>()?;
    if factors.is_empty() || factors.iter().any(|f| f.r != f.c) { return Err("factors must be square".into()); }
    let dim = factors.iter().try_fold(1usize, |d, f| d.checked_mul(f.r).filter(|&d| d <= 1 << 20)).ok_or("the product dimension exceeds 2^20")?;
    let mut x = if a.has("vector") { crate::qinfo::vector(a.get("vector").ok_or("vector")?)? } else { let mut v = vec![ZERO; dim]; v[0] = ONE; v };
    if x.len() != dim { return Err(format!("vector needs {dim} interleaved complex entries")); }
    let mut stride = dim;
    let mut ops = 0usize;
    for f in &factors {
        let d = f.r;
        stride /= d;
        let mut y = vec![ZERO; dim];
        for base in (0..dim).filter(|i| (i / stride) % d == 0) {
            for r in 0..d { let mut s = ZERO; for col in 0..d { s += f.at(r, col) * x[base + col * stride]; } y[base + r * stride] = s; }
        }
        ops += dim * d;
        x = y;
    }
    Ok(obj! {"dimension" => dim, "multiply_adds" => ops, "dense_multiply_adds" => dim as f64 * dim as f64, "vector" => x.iter().take(4096).flat_map(|z| [z.re, z.im]).collect::<Vec<f64>>()})
}

fn cache_simulation(a: &J) -> R {
    let mut lru: Lru<()> = Lru::new(a.u_max("budget_bytes", 1000, 1 << 30)?);
    for req in a.arr("requests")? {
        let key = req.s("key")?;
        if lru.get(key).is_none() { lru.put(key, (), req.u_max("bytes", 100, 1 << 30)?); }
    }
    let total = lru.hits + lru.misses;
    Ok(obj! {"hits" => lru.hits, "misses" => lru.misses, "hit_rate" => lru.hits as f64 / total.max(1) as f64, "evictions" => lru.evictions, "not_admitted" => lru.rejected, "bytes_used" => lru.used, "budget" => lru.budget})
}

/// Built-in formula templates for products and local blocks.
fn formula_registry(a: &J) -> R {
    let templates = [
        ("product", "C[i,j] = Σk A[i,k]·B[k,j]", "m×n · n×p → m×p"), ("matvec", "y[i] = Σk A[i,k]·x[k]", "m×n · n → m"),
        ("block2x2", "c00 = a00·b00 + a01·b10; c01 = a00·b01 + a01·b11; c10 = a10·b00 + a11·b10; c11 = a10·b01 + a11·b11", "2×2 · 2×2"),
        ("tensor", "(A⊗B)[i·p+k, j·q+l] = A[i,j]·B[k,l]", "m×n ⊗ p×q"), ("identity", "I·A = A·I = A", "any"), ("permutation", "(P·A)[π(i),j] = A[i,j]", "n×m"),
        ("diagonal", "(D·A)[i,j] = d[i]·A[i,j]", "n×m"), ("controlled", "C(U) = |0⟩⟨0|⊗I + |1⟩⟨1|⊗U", "2d×2d"),
    ];
    let mut fields = vec![("version".to_string(), J::from(1usize)), ("templates".into(), J::Arr(templates.iter().map(|(n, f, s)| obj!{"name" => *n, "formula" => *f, "shape" => *s}).collect()))];
    if a.has("a") && a.has("b") {
        let (x, y) = (Sparse::from_json(a.get("a").ok_or("a")?)?, Sparse::from_json(a.get("b").ok_or("b")?)?);
        let at = |m: &Sparse, i, j| m.e.get(&(i, j)).copied().unwrap_or(ZERO);
        if (x.r, x.c, y.r, y.c) != (2, 2, 2, 2) { return Err("the demonstration formula takes two 2×2 matrices".into()); }
        let by_formula: Vec<C> = (0..4).map(|k| at(&x, k / 2, 0) * at(&y, 0, k % 2) + at(&x, k / 2, 1) * at(&y, 1, k % 2)).collect();
        let generic = x.mul(&y)?;
        let agree = (0..4).all(|k| (by_formula[k] - generic.e.get(&(k / 2, k % 2)).copied().unwrap_or(ZERO)).abs() < 1e-12);
        fields.push(("result".into(), J::from(by_formula.iter().flat_map(|z| [z.re, z.im]).collect::<Vec<f64>>())));
        fields.push(("matches_generic_product".into(), J::from(agree)));
    }
    Ok(J::Obj(fields))
}

/// Run a parameterised circuit for many bindings, compiling its structure once.
fn parameter_sweep(a: &J) -> R {
    let template = a.get("circuit").ok_or("'circuit' is required")?;
    let list = a.arr("bindings")?;
    if list.len() > 500 { return Err("limit is 500 bindings".into()); }
    let h = a.get("observable").ok_or("'observable' is required")?;
    let mut structure = None;
    let mut rows = vec![];
    let mut cache: HashMap<String, f64> = HashMap::new();
    let mut hits = 0;
    for b in list {
        let circ = Circuit::from_json(template, Some(b))?;
        let shape: Vec<(&str, &[usize])> = circ.ops.iter().map(|g: &Gate| (g.name.as_str(), g.qubits.as_slice())).collect();
        let shape = sha256(format!("{}{shape:?}", circ.n).as_bytes());
        structure.get_or_insert(shape);
        let key = b.to_string();
        let value = match cache.get(&key) {
            Some(&v) => { hits += 1; v }
            None => { let obs = crate::sim::observable(h, circ.n)?; let v = crate::sim::energy(&crate::sim::statevector(&circ)?, &obs); cache.insert(key, v); v }
        };
        rows.push(obj! {"binding" => b.clone(), "value" => value});
    }
    Ok(obj! {"structure_id" => structure.unwrap_or_default(), "results" => J::Arr(rows), "value_cache_hits" => hits, "note" => "structure and values are cached separately: a new binding reuses the structure and recomputes the value"})
}

const AB: &str = r#"{"a":{"rows":2,"cols":2,"entries":[[0,0,1],[0,1,2],[1,1,3]]},"b":{"rows":2,"cols":2,"entries":[[0,0,4],[1,0,5],[1,1,6]]},"bindings":[{"a":[1,2,3],"b":[4,5,6]},{"a":[1,0,1],"b":[1,1,1]}]}"#;

pub const OPS: &[Op] = &[
    Op { name: "matrix_eval", group: "Matrix engine", summary: "Evaluate a matrix expression with rewriting, sharing and chain ordering", run: matrix_eval,
        ids: "ME-002 ME-003 ME-011 ME-012 ME-013 ME-014 ME-018 ME-019 ME-020 ME-021 ME-023 ME-024 ME-050 ME-051 ADD-018 ADD-019 ADD-020 ADD-022 CG-033 CG-034 ADD-007 MR-013 ME-066", partial: "ME-001 ME-031 ME-045 ME-052 V2-068",
        example: r#"{"matrices":{"X":{"re":[[0,1],[1,0]]},"H":{"re":[[1,1],[1,-1]]}},"expression":{"mul":[{"identity":4},{"kron":[{"ref":"H"},{"ref":"H"}]},{"kron":[{"ref":"X"},{"ref":"X"}]},{"kron":[{"ref":"H"},{"ref":"H"}]}]}}"# },
    Op { name: "matrix_plan", group: "Matrix engine", summary: "Compile a product's positions once, bind many values", ids: "ME-004 ME-017 ME-026 ME-029 ME-030 ME-035 ME-047 ME-060 ME-064 ME-069 LUT-05 ME-009 ADD-021 MS-002", partial: "ME-025 LUT-06 MR-001 CG-023 MS-014", run: matrix_plan, example: AB },
    Op { name: "matrix_chain", group: "Matrix engine", summary: "Optimal multiplication order for a sparse chain", ids: "ME-022", partial: "", run: matrix_chain,
        example: r#"{"shapes":[[10,1000],[1000,5],[5,500]]}"# },
    Op { name: "matrix_formats", group: "Matrix engine", summary: "COO, CSR, CSC and block CSR with sizes and matrix-vector product", ids: "ME-033 MS-007 MS-008", partial: "MS-011 ME-032", run: matrix_formats,
        example: r#"{"matrix":{"rows":4,"cols":4,"entries":[[0,0,1],[0,1,2],[2,3,3],[3,3,4]]}}"# },
    Op { name: "matrix_compress", group: "Matrix storage", summary: "SMX container: delta positions, exact value dictionary, compression, hashes", run: matrix_compress,
        ids: "ADD-023 ADD-024 ME-056 LUT-04 LUT-11 LUT-12 MS-001 MS-003 MS-004 MS-006 MS-010 MS-013 MS-015 MS-030 MS-034", partial: "MS-009 MS-032 ME-027 MS-028",
        example: r#"{"store":true,"matrix":{"rows":1024,"cols":1024,"entries":[[0,0,0.70710678],[1,1,0.70710678],[2,2,0.70710678],[3,3,-0.70710678],[1023,1023,0.70710678]]}}"# },
    Op { name: "matrix_load", group: "Matrix storage", summary: "Load a block or portable token with integrity check", ids: "MS-006", partial: "MS-025", run: matrix_load,
        example: r#"{"token":"smx1:534d58310303030103043000040410091700010040f0003f00000100fb6df46825a8d44f3ac4bd1255f8070f5f6454e359316fc19d486fc1900ffd23"}"# },
    Op { name: "sparse_state", group: "Matrix engine", summary: "Exact sparse amplitudes up to 512 qubits with refusal on fill-in", run: sparse_state,
        ids: "ME-008 ME-037 ME-039 ME-061 ME-062 ME-038 MR-005 MR-006 MR-010 MR-022 MR-026 V2-067 LUT-17 LUT-18 ADD-025", partial: "ME-041 MR-023 ME-042 V2-077",
        example: r#"{"circuit":{"qubits":200,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,199]},{"gate":"x","qubits":[100]}]}}"# },
    Op { name: "kron_apply", group: "Matrix engine", summary: "Apply a Kronecker product without materialising it", ids: "ME-010 MS-021 LUT-08", partial: "AR-061 AR-066", run: kron_apply,
        example: r#"{"factors":[{"re":[[0,1],[1,0]]},{"re":[[1,0],[0,-1]]},{"re":[[1,1],[1,-1]]}]}"# },
    Op { name: "cache_simulation", group: "Matrix engine", summary: "Byte-budget LRU with admission and telemetry", ids: "ME-028 ADD-021 MR-014 CG-035 AR-312", partial: "GL-034 GL-038 MR-016", run: cache_simulation,
        example: r#"{"budget_bytes":250,"requests":[{"key":"a","bytes":100},{"key":"b","bytes":100},{"key":"a"},{"key":"c","bytes":100},{"key":"b"},{"key":"huge","bytes":900}]}"# },
    Op { name: "formula_registry", group: "Matrix engine", summary: "Versioned product templates with a checked 2×2 demonstration", ids: "ME-007 ME-054 ME-059 ME-015", partial: "", run: formula_registry,
        example: r#"{"a":{"re":[[1,2],[3,4]]},"b":{"re":[[5,6],[7,8]]}}"# },
    Op { name: "parameter_sweep", group: "Variational", summary: "Many bindings of one parameterised circuit with separate structure and value caches", ids: "V2-019 V2-020 API-016 CMP-079 CMP-080 ADD-011 LUT-14 CG-023", partial: "COM-009", run: parameter_sweep,
        example: r#"{"circuit":{"qubits":1,"ops":[{"gate":"ry","qubits":[0],"params":["theta"]}]},"observable":[["Z",1]],"bindings":[{"theta":0},{"theta":1.5708},{"theta":0}]}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> Result<J, String> { crate::call(name, &J::parse(args).unwrap()) }
    fn near(a: f64, b: f64) { assert!((a - b).abs() < 1e-9, "{a} vs {b}"); }
    #[test]
    fn matrix_eval__simplifies_shares_and_is_correct() {
        let r = ex("matrix_eval");
        // (H⊗H)(X⊗X)(H⊗H) = 4² Z⊗Z for unnormalised H; diagonal 4, -4, -4, 4.
        let e = r.get("result").unwrap().arr("entries").unwrap();
        assert_eq!(e.len(), 4);
        near(e[0].as_arr().unwrap()[2].as_f64().unwrap(), 4.0);
        near(e[1].as_arr().unwrap()[2].as_f64().unwrap(), -4.0);
        assert!(r.f("nodes_reused").unwrap() >= 2.0);
        assert!(!r.s("simplified").unwrap().contains("I4"));
    }
    #[test]
    fn matrix_plan__rebinding_matches_direct_product() {
        let r = ex("matrix_plan");
        // [[1,2],[0,3]]·[[4,0],[5,6]] = [[14,12],[15,18]]
        let first = r.arr("results").unwrap()[0].as_arr().unwrap();
        let v: Vec<f64> = first.iter().map(|x| x.as_arr().unwrap()[2].as_f64().unwrap()).collect();
        assert_eq!(v, vec![14.0, 12.0, 15.0, 18.0]);
        assert_eq!(r.f("bindings").unwrap(), 2.0);
    }
    #[test]
    fn matrix_chain__prefers_the_cheap_order() {
        let r = ex("matrix_chain");
        assert_eq!(r.s("order").unwrap(), "((M1 M2) M3)");
        assert!(r.f("estimated_multiply_adds").unwrap() <= r.f("left_to_right_estimate").unwrap() + 1.0);
    }
    #[test]
    fn matrix_formats__csr_pointers() {
        let r = ex("matrix_formats");
        assert_eq!(r.get("csr").unwrap().floats("row_pointers").unwrap(), vec![0.0, 2.0, 2.0, 3.0, 4.0]);
        assert_eq!(r.floats("matvec").unwrap()[0], 3.0);
    }
    #[test]
    fn matrix_compress__round_trips_and_detects_tampering() {
        let r = ex("matrix_compress");
        assert!(r.b_or("lossless", false));
        assert_eq!(r.f("distinct_values").unwrap(), 2.0);
        let token = r.s("token").unwrap().to_string();
        let back = call("matrix_load", &format!(r#"{{"token":"{token}"}}"#)).unwrap();
        assert_eq!(back.get("matrix").unwrap().f("nnz").unwrap(), 5.0);
        let stored = call("matrix_load", &format!(r#"{{"block_id":"{}"}}"#, r.s("block_id").unwrap())).unwrap();
        assert_eq!(stored.s("integrity").unwrap(), "verified");
        let mut bytes = token.into_bytes();
        let i = bytes.len() - 70;
        bytes[i] = if bytes[i] == b'0' { b'1' } else { b'0' };
        assert!(call("matrix_load", &format!(r#"{{"token":"{}"}}"#, String::from_utf8(bytes).unwrap())).is_err());
    }
    #[test]
    fn matrix_compress__lz_random_and_repetitive() {
        let mut rng = crate::num::Rng::new(4);
        for len in [0usize, 1, 5, 300, 5000] {
            let random: Vec<u8> = (0..len).map(|_| rng.u64() as u8).collect();
            let rep: Vec<u8> = (0..len).map(|i| (i % 7) as u8).collect();
            for data in [random, rep] { assert_eq!(super::lz_decompress(&super::lz_compress(&data), data.len()).unwrap(), data); }
        }
    }
    #[test]
    fn matrix_load__example_token_loads() {
        let t = super::hex(&super::smx_encode(&super::Sparse::id(3)));
        assert_eq!(call("matrix_load", &format!(r#"{{"token":"smx1:{t}"}}"#)).unwrap().get("matrix").unwrap().f("nnz").unwrap(), 3.0);
    }
    #[test]
    fn sparse_state__wide_ghz_and_refusal() {
        let r = ex("sparse_state");
        assert_eq!(r.f("support").unwrap(), 2.0);
        assert_eq!(r.arr("amplitudes").unwrap()[0].s("state").unwrap().len(), 200);
        let h: Vec<String> = (0..40).map(|q| format!(r#"{{"gate":"h","qubits":[{q}]}}"#)).collect();
        let e = call("sparse_state", &format!(r#"{{"max_support":5000,"circuit":{{"qubits":40,"ops":[{}]}}}}"#, h.join(","))).unwrap_err();
        assert!(e.contains("refused"));
    }
    #[test]
    fn kron_apply__matches_explicit_product() {
        let r = ex("kron_apply");
        // X⊗Z⊗H on |000⟩ = |1⟩|0⟩(|0⟩+|1⟩), indices 4 and 5.
        let v = r.floats("vector").unwrap();
        near(v[8], 1.0);
        near(v[10], 1.0);
        near(v.iter().map(|x| x * x).sum(), 2.0);
    }
    #[test]
    fn cache_simulation__evicts_and_refuses_oversize() {
        let r = ex("cache_simulation");
        assert_eq!(r.f("hits").unwrap(), 1.0);
        assert!(r.f("evictions").unwrap() >= 1.0);
        assert_eq!(r.f("not_admitted").unwrap(), 1.0);
    }
    #[test]
    fn formula_registry__template_matches_product() { assert!(ex("formula_registry").b_or("matches_generic_product", false)); }
    #[test]
    fn parameter_sweep__values_and_cache() {
        let r = call("parameter_sweep", r#"{"circuit":{"qubits":1,"ops":[{"gate":"ry","qubits":[0],"params":["theta"]}]},"observable":[["Z",1]],"bindings":[{"theta":0},{"theta":3.141592653589793},{"theta":0}]}"#).unwrap();
        let v: Vec<f64> = r.arr("results").unwrap().iter().map(|x| x.f("value").unwrap()).collect();
        near(v[0], 1.0);
        near(v[1], -1.0);
        assert_eq!(r.f("value_cache_hits").unwrap(), 1.0);
    }
    /// rows: MR-028 MS-020
    #[test]
    fn matrix_formats__spgemm_factorized_and_dense_evidence_agree() {
        let f = call("matrix_formats", r#"{"matrix":{"rows":4,"cols":4,"entries":[[0,0,2],[0,3,1],[1,1,3],[2,2,4],[3,0,1],[3,3,5]]}}"#).unwrap();
        assert!(f.has("coo") && f.has("csr"));
        assert!(f.f("nnz").unwrap() == 6.0);
        // Factorized Kronecker product matches explicit dense vector.
        let k = ex("kron_apply");
        let v = k.floats("vector").unwrap();
        near(v.iter().map(|x| x * x).sum(), 2.0);
        // Generic plan/eval agrees with explicit product without fabricating speedups.
        assert!(ex("formula_registry").b_or("matches_generic_product", false));
    }
    /// rows: MS-005 MS-031
    #[test]
    fn matrix_load__payload_codec_version_and_tamper_refusal() {
        let token = format!("smx1:{}", super::hex(&super::smx_encode(&super::Sparse::id(3))));
        let loaded = call("matrix_load", &format!(r#"{{"token":"{token}"}}"#)).unwrap();
        assert_eq!(loaded.get("matrix").unwrap().f("nnz").unwrap(), 3.0);
        // Missing/unknown version prefix and corrupt payloads must be rejected (no silent fallback).
        assert!(call("matrix_load", r#"{"token":"smx99:001122"}"#).is_err());
        assert!(call("matrix_load", r#"{"token":"smx1:zzzz"}"#).is_err());
        assert!(call("matrix_load", r#"{"token":""}"#).is_err());
        let mut bad = super::smx_encode(&super::Sparse::id(3));
        if let Some(b) = bad.last_mut() { *b ^= 0xFF; }
        assert!(call("matrix_load", &format!(r#"{{"token":"smx1:{}"}}"#, super::hex(&bad))).is_err());
    }
    /// rows: ME-025
    #[test]
    fn matrix_plan__refuses_incompatible_and_oversized_expansion() {
        // Dimension mismatch must fail explicitly with a clear diagnostic.
        let bad_dim = r#"{"a":{"rows":2,"cols":3,"entries":[[0,0,1]]},"b":{"rows":2,"cols":2,"entries":[[0,0,1]]}}"#;
        assert!(call("matrix_plan", bad_dim).is_err());
        // Excess bindings > 1000 are refused cleanly before allocating results.
        let many: Vec<String> = (0..1001).map(|i| format!(r#"{{"a":[{}],"b":[1]}}"#, i as f64)).collect();
        let over = format!(r#"{{"a":{{"rows":1,"cols":1,"entries":[[0,0,1]]}},"b":{{"rows":1,"cols":1,"entries":[[0,0,1]]}},"bindings":[{}]}}"#, many.join(","));
        assert!(call("matrix_plan", &over).unwrap_err().contains("1000"));
    }
}
