//! Data layer: parsing, schema inference, contracts, mapping, cleaning, units, lineage, leakage
//! checks, privacy masking, sparse matrix construction and deterministic stream processing.
use crate::json::{J, R};
use crate::num::{sha256, Rng};
use crate::{obj, Op};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

const MAX_ROWS: usize = 100_000;

#[derive(Debug, Clone, Default)]
pub struct Table { pub cols: Vec<String>, pub rows: Vec<Vec<J>> }

impl Table {
    pub fn col(&self, name: &str) -> R<usize> { self.cols.iter().position(|c| c == name).ok_or_else(|| format!("no column '{name}'; columns are {}", self.cols.join(", "))) }
    pub fn records(&self, limit: usize) -> J { J::Arr(self.rows.iter().take(limit).map(|r| J::Obj(self.cols.iter().cloned().zip(r.iter().cloned()).collect())).collect()) }
    fn summary(&self) -> Vec<(String, J)> { vec![("columns".into(), J::from(self.cols.clone())), ("row_count".into(), J::from(self.rows.len())), ("rows".into(), self.records(500))] }
}

fn cell(text: &str) -> J {
    let t = text.trim();
    if t.is_empty() { return J::Null; }
    if t.eq_ignore_ascii_case("true") { return J::from(true); }
    if t.eq_ignore_ascii_case("false") { return J::from(false); }
    // keep identifiers such as 007 as text
    let leading_zero = t.len() > 1 && t.starts_with('0') && !t.starts_with("0.");
    match t.parse::<f64>() { Ok(v) if v.is_finite() && !leading_zero => J::from(v), _ => J::from(text) }
}

/// RFC 4180 delimited text with a header row.
pub fn parse_delimited(text: &str, sep: char) -> R<Table> {
    let mut rows: Vec<Vec<(String, bool)>> = vec![];
    let mut row = vec![];
    let (mut field, mut quoted, mut was_quoted) = (String::new(), false, false);
    let mut it = text.trim_start_matches('\u{feff}').chars().peekable();
    while let Some(c) = it.next() {
        if quoted {
            if c == '"' { if it.peek() == Some(&'"') { field.push('"'); it.next(); } else { quoted = false; } } else { field.push(c); }
        } else if c == '"' && field.is_empty() { quoted = true; was_quoted = true; }
        else if c == sep { row.push((std::mem::take(&mut field), std::mem::take(&mut was_quoted))); }
        else if c == '\n' { row.push((std::mem::take(&mut field), std::mem::take(&mut was_quoted))); rows.push(std::mem::take(&mut row)); if rows.len() > MAX_ROWS + 1 { return Err(format!("more than {MAX_ROWS} rows")); } }
        else if c != '\r' { field.push(c); }
    }
    if quoted { return Err("a quoted field is never closed".into()); }
    if !field.is_empty() || !row.is_empty() || was_quoted { row.push((field, was_quoted)); rows.push(row); }
    if rows.is_empty() { return Err("no header row".into()); }
    let cols: Vec<String> = rows.remove(0).into_iter().map(|c| c.0.trim().to_string()).collect();
    if cols.iter().collect::<HashSet<_>>().len() != cols.len() || cols.iter().any(String::is_empty) { return Err("column names must be present and unique".into()); }
    let mut out = vec![];
    for (i, r) in rows.into_iter().enumerate() {
        if r.len() == 1 && r[0].0.is_empty() { continue; }
        if r.len() != cols.len() { return Err(format!("row {} has {} fields, the header has {}", i + 2, r.len(), cols.len())); }
        out.push(r.into_iter().map(|(v, q)| if q { J::from(v) } else { cell(&v) }).collect());
    }
    Ok(Table { cols, rows: out })
}

fn from_records(items: &[J]) -> R<Table> {
    let mut t = Table::default();
    let mut index: HashMap<String, usize> = HashMap::new();
    for (i, item) in items.iter().enumerate() {
        let o = item.as_obj().ok_or_else(|| format!("record {i} is not an object"))?;
        let mut row = vec![J::Null; t.cols.len()];
        for (k, v) in o {
            let at = *index.entry(k.clone()).or_insert_with(|| { t.cols.push(k.clone()); t.cols.len() - 1 });
            if at >= row.len() { row.resize(at + 1, J::Null); }
            row[at] = v.clone();
        }
        t.rows.push(row);
        if t.rows.len() > MAX_ROWS { return Err(format!("more than {MAX_ROWS} rows")); }
    }
    let width = t.cols.len();
    t.rows.iter_mut().for_each(|r| r.resize(width, J::Null));
    Ok(t)
}

/// {"csv": "..."} | {"tsv": "..."} | {"ndjson": "..."} | {"records": [..]} | {"json": "..."}
pub fn load(a: &J) -> R<Table> {
    if a.has("csv") { return parse_delimited(a.s("csv")?, a.s_or("delimiter", ",").chars().next().unwrap_or(',')); }
    if a.has("tsv") { return parse_delimited(a.s("tsv")?, '\t'); }
    if a.has("ndjson") {
        let items: Vec<J> = a.s("ndjson")?.lines().enumerate().filter(|(_, l)| !l.trim().is_empty()).map(|(i, l)| J::parse(l).map_err(|e| format!("line {}: {e}", i + 1))).collect::<R<_>>()?;
        return from_records(&items);
    }
    if a.has("json") { let j = J::parse(a.s("json")?)?; return from_records(j.as_arr().or_else(|| j.get("records").and_then(J::as_arr)).ok_or("JSON must be a list of records")?); }
    if a.has("records") { return from_records(a.arr("records")?); }
    Err("give data as 'csv', 'tsv', 'ndjson', 'json' or 'records'".into())
}

pub fn to_csv(t: &Table) -> String {
    let quote = |s: String| {
        // a leading =, +, - or @ would be run as a formula by spreadsheets
        let s = if s.starts_with(['=', '@']) || (s.starts_with(['+', '-']) && s.parse::<f64>().is_err()) { format!("'{s}") } else { s };
        if s.contains([',', '"', '\n', '\r']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s }
    };
    let text = |v: &J| match v { J::Null => String::new(), J::Str(s) => s.clone(), other => other.to_string() };
    std::iter::once(t.cols.iter().map(|c| quote(c.clone())).collect::<Vec<_>>().join(",")).chain(t.rows.iter().map(|r| r.iter().map(|v| quote(text(v))).collect::<Vec<_>>().join(","))).collect::<Vec<_>>().join("\r\n") + "\r\n"
}

fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 10 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'-' && b[5..7].iter().all(u8::is_ascii_digit) && b[7] == b'-' && b[8..10].iter().all(u8::is_ascii_digit)
        && (1..=12).contains(&s[5..7].parse::<u32>().unwrap_or(0)) && (1..=31).contains(&s[8..10].parse::<u32>().unwrap_or(0))
}
fn kind_of(v: &J) -> Option<&'static str> {
    Some(match v { J::Null => return None, J::Bool(_) => "boolean", J::Num(x) => if x.fract() == 0.0 { "integer" } else { "number" }, J::Str(s) => if is_date(s) { "date" } else { "string" }, _ => "object" })
}

pub fn infer_schema(t: &Table) -> Vec<J> {
    t.cols.iter().enumerate().map(|(i, name)| {
        let mut kinds: BTreeMap<&str, usize> = BTreeMap::new();
        let mut distinct = HashSet::new();
        let mut nums = vec![];
        let mut missing = 0;
        for r in &t.rows {
            match kind_of(&r[i]) { None => missing += 1, Some(k) => { *kinds.entry(k).or_insert(0) += 1; distinct.insert(r[i].to_string()); if let Some(x) = r[i].as_f64() { nums.push(x); } } }
        }
        let ty = match kinds.keys().copied().collect::<Vec<_>>().as_slice() { [] => "unknown", [one] => one, ["integer", "number"] => "number", _ => "mixed" };
        let n = t.rows.len() - missing;
        obj! {"name" => name.clone(), "type" => ty, "missing" => missing, "distinct" => distinct.len(), "nullable" => missing > 0, "unique" => missing == 0 && distinct.len() == n && n > 1,
            "min" => nums.iter().cloned().reduce(f64::min), "max" => nums.iter().cloned().reduce(f64::max), "mean" => (!nums.is_empty()).then(|| nums.iter().sum::<f64>() / nums.len() as f64),
            "categories" => (ty == "string" && distinct.len() <= 12 && distinct.len() * 2 <= n).then(|| { let mut c: Vec<String> = t.rows.iter().filter_map(|r| r[i].as_str().map(String::from)).collect::<HashSet<_>>().into_iter().collect(); c.sort(); c })}
    }).collect()
}

fn quality(t: &Table) -> Vec<J> {
    let mut issues = vec![];
    let mut add = |sev: &str, col: Option<&str>, msg: String| issues.push(obj! {"severity" => sev, "column" => col.map(String::from), "message" => msg});
    let dup = t.rows.len() - t.rows.iter().map(|r| J::Arr(r.clone()).to_string()).collect::<HashSet<_>>().len();
    if dup > 0 { add("warning", None, format!("{dup} duplicate row(s)")); }
    if t.rows.is_empty() { add("error", None, "the table is empty".into()); }
    for (i, s) in infer_schema(t).iter().enumerate() {
        let name = t.cols[i].as_str();
        let missing = s.f_or("missing", 0.0).unwrap_or(0.0);
        if missing > 0.0 { add(if missing > t.rows.len() as f64 * 0.2 { "error" } else { "warning" }, Some(name), format!("{missing} missing value(s)")); }
        if s.s_or("type", "") == "mixed" { add("error", Some(name), "mixed types".into()); }
        if s.f_or("distinct", 0.0).unwrap_or(0.0) == 1.0 && t.rows.len() > 1 { add("info", Some(name), "constant column".into()); }
        let v: Vec<f64> = t.rows.iter().filter_map(|r| r[i].as_f64()).collect();
        if v.len() >= 8 {
            let mut s = v.clone();
            s.sort_by(f64::total_cmp);
            let (q1, q3) = (s[s.len() / 4], s[3 * s.len() / 4]);
            let out = v.iter().filter(|&&x| x < q1 - 3.0 * (q3 - q1) || x > q3 + 3.0 * (q3 - q1)).count();
            if out > 0 { add("warning", Some(name), format!("{out} extreme value(s) beyond 3 inter-quartile ranges")); }
        }
    }
    issues
}

fn data_profile(a: &J) -> R {
    let t = load(a)?;
    let issues = quality(&t);
    let text = J::Arr(t.rows.iter().map(|r| J::Arr(r.clone())).collect()).to_string();
    Ok(obj! {"row_count" => t.rows.len(), "columns" => t.cols.clone(), "schema" => J::Arr(infer_schema(&t)), "issues" => J::Arr(issues), "preview" => t.records(20), "content_sha256" => sha256(format!("{}|{text}", t.cols.join(",")).as_bytes())})
}

/// Check rows against a declared contract, and report schema changes against it.
fn data_contract(a: &J) -> R {
    let t = load(a)?;
    let contract = a.arr("contract")?;
    let mut violations = vec![];
    let mut declared = HashSet::new();
    let mut add = |row: Option<usize>, col: &str, rule: &str, msg: String| if violations.len() < 500 { violations.push(obj! {"row" => row, "column" => col, "rule" => rule, "message" => msg}); };
    let mut breaking = vec![];
    for c in contract {
        let name = c.s("name")?;
        declared.insert(name.to_string());
        let Ok(i) = t.col(name) else { if c.b_or("required", true) { add(None, name, "required", "column is missing".into()); breaking.push(format!("column '{name}' was removed")); } continue };
        let ty = c.s_or("type", "");
        let mut seen = HashSet::new();
        for (r, row) in t.rows.iter().enumerate() {
            let v = &row[i];
            let Some(k) = kind_of(v) else { if !c.b_or("nullable", false) { add(Some(r), name, "not_null", "value is missing".into()); } continue };
            if !ty.is_empty() && !(k == ty || (ty == "number" && k == "integer") || (ty == "string" && k == "date")) { add(Some(r), name, "type", format!("expected {ty}, found {k}")); continue; }
            if let Some(x) = v.as_f64() {
                if c.has("min") && x < c.f("min")? { add(Some(r), name, "min", format!("{x} is below the minimum")); }
                if c.has("max") && x > c.f("max")? { add(Some(r), name, "max", format!("{x} is above the maximum")); }
            }
            if let Some(allowed) = c.get("values").and_then(J::as_arr) { if !allowed.contains(v) { add(Some(r), name, "values", format!("{v} is not an allowed value")); } }
            if c.b_or("unique", false) && !seen.insert(v.to_string()) { add(Some(r), name, "unique", format!("{v} appears twice")); }
        }
        let actual = infer_schema(&t)[i].s_or("type", "").to_string();
        if !ty.is_empty() && actual != ty && !(ty == "number" && actual == "integer") && !(ty == "string" && actual == "date") { breaking.push(format!("column '{name}' changed type from {ty} to {actual}")); }
    }
    let added: Vec<String> = t.cols.iter().filter(|c| !declared.contains(*c)).cloned().collect();
    Ok(obj! {"passed" => violations.is_empty(), "violations" => J::Arr(violations), "schema_evolution" => obj!{"added_columns" => added, "breaking_changes" => breaking.clone(), "compatible" => breaking.is_empty()}})
}

fn words(s: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    let mut cur = String::new();
    for c in s.chars() {
        if !c.is_alphanumeric() { if !cur.is_empty() { out.insert(std::mem::take(&mut cur)); } continue; }
        if c.is_uppercase() && cur.chars().last().is_some_and(char::is_lowercase) { out.insert(std::mem::take(&mut cur)); }
        cur.extend(c.to_lowercase());
    }
    if !cur.is_empty() { out.insert(cur); }
    out
}
fn similarity(a: &str, b: &str) -> f64 {
    let (x, y) = (words(a), words(b));
    let common = x.intersection(&y).count() as f64;
    let jaccard = common / x.union(&y).count().max(1) as f64;
    let flat = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
    let (p, q) = (flat(a), flat(b));
    if p == q { 1.0 } else if p.contains(&q) || q.contains(&p) { jaccard.max(0.7) } else { jaccard }
}

/// Suggest which columns fill which required fields, and ask for the ones that cannot be filled.
fn column_mapping(a: &J) -> R {
    let t = load(a)?;
    let schema = infer_schema(&t);
    let chosen = a.get("mapping");
    let mut used = HashSet::new();
    let mut fields = vec![];
    let mut missing = vec![];
    let mut mapping = vec![];
    for f in a.arr("fields")? {
        let name = f.s("name")?;
        let ty = f.s_or("type", "");
        let fits = |i: usize| ty.is_empty() || { let k = schema[i].s_or("type", ""); k == ty || (ty == "number" && k == "integer") };
        let explicit = chosen.and_then(|m| m.get(name)).and_then(J::as_str);
        let pick = match explicit {
            Some(c) => Some((t.col(c)?, 1.0)),
            None => t.cols.iter().enumerate().filter(|(i, c)| !used.contains(i) && fits(*i) && similarity(name, c) >= 0.3).map(|(i, c)| (i, similarity(name, c))).max_by(|x, y| x.1.total_cmp(&y.1)),
        };
        match pick {
            Some((i, score)) => { used.insert(i); mapping.push((name.to_string(), J::from(t.cols[i].clone()))); fields.push(obj! {"field" => name, "column" => t.cols[i].clone(), "confidence" => score, "confirmed_by_user" => explicit.is_some(), "type_ok" => fits(i)}); }
            None if f.b_or("required", true) => missing.push(obj! {"field" => name, "type" => ty, "question" => format!("Which column holds '{name}'? {}", f.s_or("description", "")), "choices" => t.cols.iter().enumerate().filter(|(i, _)| fits(*i)).map(|x| x.1.clone()).collect::<Vec<_>>()}),
            None => {}
        }
    }
    Ok(obj! {"mapping" => J::Obj(mapping), "fields" => J::Arr(fields), "missing_inputs" => J::Arr(missing.clone()), "ready" => missing.is_empty()})
}

// ── units ───────────────────────────────────────────────────────────────────
const UNITS: &[(&str, &str, f64, f64)] = &[
    // unit, dimension, factor to base, offset
    ("m", "length", 1.0, 0.0), ("km", "length", 1000.0, 0.0), ("cm", "length", 0.01, 0.0), ("mm", "length", 0.001, 0.0), ("mi", "length", 1609.344, 0.0), ("ft", "length", 0.3048, 0.0), ("in", "length", 0.0254, 0.0), ("angstrom", "length", 1e-10, 0.0), ("bohr", "length", 5.29177210903e-11, 0.0),
    ("kg", "mass", 1.0, 0.0), ("g", "mass", 0.001, 0.0), ("t", "mass", 1000.0, 0.0), ("lb", "mass", 0.45359237, 0.0),
    ("s", "time", 1.0, 0.0), ("ms", "time", 0.001, 0.0), ("us", "time", 1e-6, 0.0), ("ns", "time", 1e-9, 0.0), ("min", "time", 60.0, 0.0), ("h", "time", 3600.0, 0.0), ("day", "time", 86400.0, 0.0),
    ("J", "energy", 1.0, 0.0), ("kJ", "energy", 1000.0, 0.0), ("kWh", "energy", 3.6e6, 0.0), ("MWh", "energy", 3.6e9, 0.0), ("eV", "energy", 1.602176634e-19, 0.0), ("hartree", "energy", 4.3597447222071e-18, 0.0), ("kcal/mol", "energy", 6.947695e-21, 0.0),
    ("W", "power", 1.0, 0.0), ("kW", "power", 1000.0, 0.0), ("MW", "power", 1e6, 0.0),
    ("K", "temperature", 1.0, 0.0), ("degC", "temperature", 1.0, 273.15), ("degF", "temperature", 5.0 / 9.0, 459.67),
    ("B", "information", 1.0, 0.0), ("kB", "information", 1000.0, 0.0), ("MB", "information", 1e6, 0.0), ("GB", "information", 1e9, 0.0), ("GiB", "information", 1073741824.0, 0.0),
];

/// Convert between units of the same dimension; currencies need caller-supplied, dated rates.
pub fn convert_value(x: f64, from: &str, to: &str, rates: Option<&J>) -> R<f64> {
    if from == to { return Ok(x); }
    let find = |u: &str| UNITS.iter().find(|e| e.0 == u);
    match (find(from), find(to)) {
        (Some(a), Some(b)) if a.1 == b.1 => Ok((x + a.3) * a.2 / b.2 - b.3),
        (Some(a), Some(b)) => Err(format!("cannot convert {} ({}) to {} ({})", from, a.1, to, b.1)),
        _ => {
            let r = rates.ok_or_else(|| format!("unknown unit '{from}' or '{to}'; for currencies pass rates with a date and source"))?;
            if !r.has("date") || !r.has("source") { return Err("currency rates need 'date' and 'source' so the conversion can be traced".into()); }
            let base = r.s("base")?;
            let rate = |c: &str| -> R<f64> { if c == base { Ok(1.0) } else { r.get("per_base").and_then(|p| p.get(c)).and_then(J::as_f64).filter(|v| *v > 0.0).ok_or_else(|| format!("no rate for '{c}'")) } };
            Ok(x / rate(from)? * rate(to)?)
        }
    }
}

fn unit_convert(a: &J) -> R {
    let (from, to) = (a.s("from")?, a.s("to")?);
    let values = a.floats("values")?;
    let out: Vec<f64> = values.iter().map(|&v| convert_value(v, from, to, a.get("rates"))).collect::<R<_>>()?;
    let currency = !UNITS.iter().any(|u| u.0 == from);
    Ok(obj! {"values" => out, "from" => from, "to" => to, "provenance" => if currency { let r = a.get("rates").cloned().unwrap_or(J::Null); obj!{"kind" => "currency", "date" => r.s_or("date", ""), "source" => r.s_or("source", "")} } else { obj!{"kind" => "physical unit", "source" => "SI definitions"} }})
}

// ── transforms with lineage ─────────────────────────────────────────────────
fn fingerprint(t: &Table) -> String { sha256(to_csv(t).as_bytes()) }

fn apply_step(t: &mut Table, step: &J, note: &mut Vec<(String, J)>) -> R<()> {
    let op = step.s("op")?;
    match op {
        "select" => {
            let keep: Vec<usize> = step.arr("columns")?.iter().map(|c| t.col(c.as_str().unwrap_or(""))).collect::<R<_>>()?;
            t.rows = t.rows.iter().map(|r| keep.iter().map(|&i| r[i].clone()).collect()).collect();
            t.cols = keep.iter().map(|&i| t.cols[i].clone()).collect();
        }
        "rename" => { let i = t.col(step.s("from")?)?; let to = step.s("to")?; if t.cols.iter().any(|c| c == to) { return Err(format!("column '{to}' already exists")); } t.cols[i] = to.into(); }
        "filter" => {
            let i = t.col(step.s("column")?)?;
            let cmp = step.s("compare")?;
            let v = step.get("value").cloned().unwrap_or(J::Null);
            let test = |x: &J| -> bool {
                match (cmp, x.as_f64(), v.as_f64()) {
                    ("==", _, _) => *x == v, ("!=", _, _) => *x != v,
                    (">", Some(a), Some(b)) => a > b, (">=", Some(a), Some(b)) => a >= b, ("<", Some(a), Some(b)) => a < b, ("<=", Some(a), Some(b)) => a <= b,
                    ("not_null", _, _) => *x != J::Null, _ => false,
                }
            };
            if !["==", "!=", ">", ">=", "<", "<=", "not_null"].contains(&cmp) { return Err(format!("unknown comparison '{cmp}'")); }
            t.rows.retain(|r| test(&r[i]));
        }
        "fill_missing" => {
            let i = t.col(step.s("column")?)?;
            let method = step.s_or("method", "constant");
            let mut present: Vec<f64> = t.rows.iter().filter_map(|r| r[i].as_f64()).collect();
            present.sort_by(f64::total_cmp);
            let value = match method {
                "constant" => step.get("value").cloned().ok_or("fill_missing needs 'value'")?,
                "mean" => J::from(present.iter().sum::<f64>() / present.len().max(1) as f64),
                "median" => J::from(if present.is_empty() { 0.0 } else { (present[(present.len() - 1) / 2] + present[present.len() / 2]) / 2.0 }),
                "drop" => J::Null,
                "forward" => J::Null,
                other => return Err(format!("unknown fill method '{other}'")),
            };
            let mut filled = 0usize;
            let before = t.rows.len();
            if method == "drop" { t.rows.retain(|r| r[i] != J::Null); }
            else {
                let mut last = J::Null;
                for r in &mut t.rows { if r[i] == J::Null { let with = if method == "forward" { last.clone() } else { value.clone() }; if with != J::Null { r[i] = with; filled += 1; } } else { last = r[i].clone(); } }
            }
            note.push(("filled".into(), J::from(filled)));
            note.push(("dropped".into(), J::from(before - t.rows.len())));
        }
        "dedupe" => {
            let keys: Vec<usize> = match step.get("columns").and_then(J::as_arr) { Some(c) => c.iter().map(|c| t.col(c.as_str().unwrap_or(""))).collect::<R<_>>()?, None => (0..t.cols.len()).collect() };
            let mut seen = HashSet::new();
            t.rows.retain(|r| seen.insert(J::Arr(keys.iter().map(|&i| match &r[i] { J::Str(s) => J::from(s.trim().to_lowercase()), v => v.clone() }).collect()).to_string()));
        }
        "convert_unit" => {
            let i = t.col(step.s("column")?)?;
            let (from, to) = (step.s("from")?, step.s("to")?);
            for r in &mut t.rows { if let Some(x) = r[i].as_f64() { r[i] = J::from(convert_value(x, from, to, step.get("rates"))?); } }
        }
        "scale" => {
            let i = t.col(step.s("column")?)?;
            let v: Vec<f64> = t.rows.iter().filter_map(|r| r[i].as_f64()).collect();
            let (lo, hi) = (v.iter().cloned().fold(f64::INFINITY, f64::min), v.iter().cloned().fold(f64::NEG_INFINITY, f64::max));
            let mean = v.iter().sum::<f64>() / v.len().max(1) as f64;
            let sd = (v.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / v.len().max(1) as f64).sqrt();
            let zscore = step.s_or("method", "minmax") == "zscore";
            for r in &mut t.rows { if let Some(x) = r[i].as_f64() { r[i] = J::from(if zscore { if sd > 0.0 { (x - mean) / sd } else { 0.0 } } else if hi > lo { (x - lo) / (hi - lo) } else { 0.0 }); } }
            note.push(("fitted".into(), if zscore { obj!{"mean" => mean, "std" => sd} } else { obj!{"min" => lo, "max" => hi} }));
        }
        "one_hot" => {
            let i = t.col(step.s("column")?)?;
            let mut cats: Vec<String> = t.rows.iter().filter(|r| r[i] != J::Null).map(|r| r[i].as_str().map_or_else(|| r[i].to_string(), String::from)).collect::<HashSet<_>>().into_iter().collect();
            cats.sort();
            if cats.len() > 64 { return Err("one-hot is limited to 64 categories".into()); }
            let base = t.cols[i].clone();
            for r in &mut t.rows { let v = r[i].as_str().map_or_else(|| r[i].to_string(), String::from); for c in &cats { r.push(J::from(usize::from(*c == v))); } r.remove(i); }
            t.cols.extend(cats.iter().map(|c| format!("{base}={c}")));
            t.cols.remove(i);
        }
        "sort" => {
            let i = t.col(step.s("column")?)?;
            t.rows.sort_by(|a, b| match (a[i].as_f64(), b[i].as_f64()) { (Some(x), Some(y)) => x.total_cmp(&y), _ => a[i].to_string().cmp(&b[i].to_string()) });
            if step.b_or("descending", false) { t.rows.reverse(); }
        }
        "mask" => {
            let i = t.col(step.s("column")?)?;
            let salt = step.s("salt").map_err(|_| "mask needs a 'salt' so tokens cannot be guessed".to_string())?;
            for r in &mut t.rows { if r[i] != J::Null { r[i] = J::from(format!("id_{}", &sha256(format!("{salt}|{}", r[i]).as_bytes())[..16])); } }
        }
        other => return Err(format!("unknown transform '{other}'")),
    }
    Ok(())
}

/// Ordered transforms; every step records row counts and content hashes.
fn data_pipeline(a: &J) -> R {
    let mut t = load(a)?;
    let steps = a.arr("steps")?;
    if steps.len() > 100 { return Err("limit is 100 steps".into()); }
    let source = fingerprint(&t);
    let mut lineage = vec![];
    for (i, step) in steps.iter().enumerate() {
        let (rows_in, input) = (t.rows.len(), fingerprint(&t));
        let mut note = vec![];
        apply_step(&mut t, step, &mut note).map_err(|e| format!("step {}: {e}", i + 1))?;
        let mut entry = vec![("step".to_string(), J::from(i + 1)), ("definition".into(), step.clone()), ("rows_in".into(), J::from(rows_in)), ("rows_out".into(), J::from(t.rows.len())), ("input_sha256".into(), J::from(input)), ("output_sha256".into(), J::from(fingerprint(&t)))];
        if let J::Obj(o) = step { if o.iter().any(|(k, _)| k == "salt") { entry[1].1 = J::Obj(o.iter().filter(|(k, _)| k != "salt").cloned().collect()); } }
        entry.extend(note);
        lineage.push(J::Obj(entry));
    }
    let mut out = t.summary();
    out.push(("lineage".into(), J::Arr(lineage)));
    out.push(("source_sha256".into(), J::from(source)));
    out.push(("output_sha256".into(), J::from(fingerprint(&t))));
    match a.s_or("output", "records") {
        "csv" => out.push(("csv".into(), J::from(to_csv(&t)))),
        "ndjson" => out.push(("ndjson".into(), J::from(t.rows.iter().map(|r| J::Obj(t.cols.iter().cloned().zip(r.iter().cloned()).collect()).to_string()).collect::<Vec<_>>().join("\n")))),
        _ => {}
    }
    Ok(J::Obj(out))
}

/// Find information that lets a model see the answer: shared rows or groups, time overlap, proxy columns.
fn leakage_check(a: &J) -> R {
    let t = load(a)?;
    let target = t.col(a.s("target")?)?;
    let split = t.col(a.s("split_column")?)?;
    let is_test = |r: &Vec<J>| r[split].as_str() == Some(a.s_or("test_value", "test"));
    let mut findings = vec![];
    let mut add = |kind: &str, msg: String| findings.push(obj! {"kind" => kind, "message" => msg});
    let features: Vec<usize> = (0..t.cols.len()).filter(|&i| i != target && i != split).collect();
    let group = if a.has("group_column") { Some(t.col(a.s("group_column")?)?) } else { None };
    let time = if a.has("time_column") { Some(t.col(a.s("time_column")?)?) } else { None };
    let key = |r: &Vec<J>| J::Arr(features.iter().filter(|&&i| Some(i) != group && Some(i) != time).map(|&i| r[i].clone()).collect()).to_string();
    let train: HashSet<String> = t.rows.iter().filter(|r| !is_test(r)).map(key).collect();
    let dup = t.rows.iter().filter(|r| is_test(r) && train.contains(&key(r))).count();
    if dup > 0 { add("duplicate_rows", format!("{dup} test row(s) have the same features as a training row")); }
    if let Some(g) = group {
        let tg: HashSet<String> = t.rows.iter().filter(|r| !is_test(r)).map(|r| r[g].to_string()).collect();
        let shared = t.rows.iter().filter(|r| is_test(r) && tg.contains(&r[g].to_string())).count();
        if shared > 0 { add("group_overlap", format!("{shared} test row(s) belong to a group also in training")); }
    }
    if let Some(c) = time {
        let last_train = t.rows.iter().filter(|r| !is_test(r)).filter_map(|r| r[c].as_str()).max();
        let early = t.rows.iter().filter(|r| is_test(r)).filter(|r| r[c].as_str() <= last_train).count();
        if early > 0 { add("time_overlap", format!("{early} test row(s) are not later than the last training row")); }
    }
    for &i in &features {
        if Some(i) == group || Some(i) == time { continue; }
        let mut map: HashMap<String, HashSet<String>> = HashMap::new();
        for r in &t.rows { map.entry(r[i].to_string()).or_default().insert(r[target].to_string()); }
        let distinct_targets = t.rows.iter().map(|r| r[target].to_string()).collect::<HashSet<_>>().len();
        if distinct_targets > 1 && map.len() * 2 <= t.rows.len() && map.values().all(|v| v.len() == 1) { add("proxy_column", format!("column '{}' determines the target exactly", t.cols[i])); }
    }
    Ok(obj! {"clean" => findings.is_empty(), "findings" => J::Arr(findings), "train_rows" => t.rows.iter().filter(|r| !is_test(r)).count(), "test_rows" => t.rows.iter().filter(|r| is_test(r)).count()})
}

/// Detect likely personal data by name and pattern; values are never echoed.
fn privacy_scan(a: &J) -> R {
    let t = load(a)?;
    let email = |s: &str| s.split_once('@').is_some_and(|(l, d)| !l.is_empty() && d.contains('.') && !s.contains(' '));
    let digits = |s: &str| s.chars().filter(char::is_ascii_digit).count();
    let phone = |s: &str| (8..=15).contains(&digits(s)) && s.chars().all(|c| c.is_ascii_digit() || " +-().".contains(c)) && !is_date(s) && s.contains([' ', '+', '-', '(']);
    let card = |s: &str| { let d: Vec<u32> = s.chars().filter_map(|c| c.to_digit(10)).collect(); (13..=19).contains(&d.len()) && s.chars().all(|c| c.is_ascii_digit() || c == ' ' || c == '-') && d.iter().rev().enumerate().map(|(i, &v)| if i % 2 == 1 { let x = 2 * v; if x > 9 { x - 9 } else { x } } else { v }).sum::<u32>() % 10 == 0 };
    let mut out = vec![];
    for (i, name) in t.cols.iter().enumerate() {
        let n = name.to_lowercase();
        let by_name = ["name", "email", "phone", "address", "ssn", "passport", "birth", "account", "iban", "patient"].iter().find(|k| n.contains(*k));
        let values: Vec<&str> = t.rows.iter().filter_map(|r| r[i].as_str()).collect();
        let hit = |f: &dyn Fn(&str) -> bool| values.iter().filter(|v| f(v)).count();
        let found = [("email", hit(&email)), ("payment card", hit(&card)), ("phone", hit(&phone))].into_iter().find(|x| x.1 * 2 > values.len().max(1) || x.1 > 2);
        if by_name.is_some() || found.is_some() { out.push(obj! {"column" => name.clone(), "reason" => found.map(|f| format!("{} of {} values look like a {}", f.1, values.len(), f.0)).unwrap_or_else(|| "column name suggests personal data".into()), "suggested_step" => obj!{"op" => "mask", "column" => name.clone(), "salt" => "<choose a secret>"}}); }
    }
    Ok(obj! {"personal_data_columns" => J::Arr(out.clone()), "clean" => out.is_empty(), "note" => "pattern detection can miss data; review before sharing"})
}

/// COO matrix from an edge list or key/key/value columns, with the label dictionaries.
fn sparse_from_table(a: &J) -> R {
    let t = load(a)?;
    let (r, c) = (t.col(a.s("row_column")?)?, t.col(a.s("col_column")?)?);
    let v = if a.has("value_column") { Some(t.col(a.s("value_column")?)?) } else { None };
    let shared = a.b_or("symmetric", false);
    let mut rows: Vec<String> = vec![];
    let mut cols: Vec<String> = vec![];
    let (mut ri, mut ci): (HashMap<String, usize>, HashMap<String, usize>) = Default::default();
    let mut entries: BTreeMap<(usize, usize), f64> = BTreeMap::new();
    let id = |label: String, map: &mut HashMap<String, usize>, list: &mut Vec<String>| *map.entry(label.clone()).or_insert_with(|| { list.push(label); list.len() - 1 });
    for (k, row) in t.rows.iter().enumerate() {
        if row[r] == J::Null || row[c] == J::Null { return Err(format!("row {} has a missing key", k + 1)); }
        let text = |x: &J| x.as_str().map_or_else(|| x.to_string(), String::from);
        let value = match v { Some(v) => row[v].as_f64().ok_or_else(|| format!("row {}: value is not numeric", k + 1))?, None => 1.0 };
        let i = id(text(&row[r]), &mut ri, &mut rows);
        let j = if shared { id(text(&row[c]), &mut ri, &mut rows) } else { id(text(&row[c]), &mut ci, &mut cols) };
        *entries.entry((i, j)).or_insert(0.0) += value;
        if shared && i != j { *entries.entry((j, i)).or_insert(0.0) += value; }
    }
    if shared { cols = rows.clone(); }
    let density = entries.len() as f64 / (rows.len() * cols.len()).max(1) as f64;
    Ok(obj! {"matrix" => obj!{"rows" => rows.len(), "cols" => cols.len(), "entries" => J::Arr(entries.iter().map(|(&(i, j), &v)| J::from(vec![i as f64, j as f64, v])).collect())}, "row_labels" => rows, "col_labels" => cols, "density" => density, "recommended_format" => if density > 0.25 { "dense" } else { "csr" }})
}

/// Deterministic event-time processing: watermark, windows, late and duplicate events,
/// bounded queue, checkpoints and replay.
fn stream_process(a: &J) -> R {
    let events = a.arr("events")?;
    if events.len() > 50_000 { return Err("limit is 50,000 events".into()); }
    let size = a.f("window")?;
    let slide = a.f_or("slide", size)?;
    let lateness = a.f_or("allowed_lateness", 0.0)?;
    if size <= 0.0 || slide <= 0.0 || size / slide > 1000.0 { return Err("window and slide must be positive".into()); }
    let capacity = a.u_max("queue_capacity", 1000, 100_000)?.max(1);
    let rate = a.u_max("process_per_arrival", 1, 1000)?;
    let every = a.u_max("checkpoint_every", 100, 100_000)?.max(1);
    let trigger_value = if a.has("trigger_above") { Some(a.f("trigger_above")?) } else { None };
    let start = a.u_max("resume_offset", 0, events.len())?;
    let mut windows: BTreeMap<i64, (f64, usize)> = BTreeMap::new();
    let mut seen = HashSet::new();
    let mut queue: VecDeque<usize> = VecDeque::new();
    let (mut watermark, mut late, mut duplicates, mut processed, mut max_queue, mut throttled) = (f64::NEG_INFINITY, 0, 0, 0usize, 0, 0);
    let mut checkpoints = vec![];
    let mut emitted = vec![];
    let mut handle = |i: usize| -> R<()> {
        let e = &events[i];
        let (time, value) = (e.f("time")?, e.f_or("value", 1.0)?);
        processed += 1;
        let id = e.get("id").map(|x| x.to_string()).unwrap_or_else(|| format!("#{i}"));
        if !seen.insert(id) { duplicates += 1; return Ok(()); }
        if time + lateness < watermark { late += 1; return Ok(()); }
        watermark = watermark.max(time);
        let mut s = ((time - size) / slide).floor() as i64 + 1;
        while s as f64 * slide <= time { let w = windows.entry(s).or_insert((0.0, 0)); w.0 += value; w.1 += 1; s += 1; }
        let ready: Vec<i64> = windows.keys().copied().take_while(|&k| k as f64 * slide + size + lateness <= watermark).collect();
        for k in ready { if let Some((sum, count)) = windows.remove(&k) { emitted.push(obj! {"start" => k as f64 * slide, "end" => k as f64 * slide + size, "sum" => sum, "count" => count, "triggered" => trigger_value.map(|t| sum > t)}); } }
        if processed % every == 0 { checkpoints.push(obj! {"offset" => i + 1, "watermark" => watermark, "open_windows" => windows.len()}); }
        Ok(())
    };
    for i in start..events.len() {
        // back-pressure: the producer waits while the queue is full
        while queue.len() >= capacity { throttled += 1; if let Some(j) = queue.pop_front() { handle(j)?; } }
        queue.push_back(i);
        max_queue = max_queue.max(queue.len());
        for _ in 0..rate { if let Some(j) = queue.pop_front() { handle(j)?; } }
    }
    while let Some(j) = queue.pop_front() { handle(j)?; }
    for (k, (sum, count)) in &windows { emitted.push(obj! {"start" => *k as f64 * slide, "end" => *k as f64 * slide + size, "sum" => *sum, "count" => *count, "triggered" => trigger_value.map(|t| *sum > t), "final_flush" => true}); }
    Ok(obj! {"windows" => J::Arr(emitted), "late_events" => late, "duplicate_events" => duplicates, "processed" => processed, "watermark" => watermark, "max_queue_depth" => max_queue, "backpressure_waits" => throttled, "checkpoints" => J::Arr(checkpoints), "delivery" => "events are de-duplicated by id, so a replay gives the same result"})
}

/// Small datasets generated by this engine, free to use (CC0), with their seed.
fn sample_datasets(a: &J) -> R {
    let list = [("assignment", "tasks, resources and costs"), ("demand", "daily demand series with a weekly cycle"), ("two_moons", "2-feature classification"), ("edges", "weighted undirected graph")];
    let Some(name) = a.get("name").and_then(J::as_str) else { return Ok(obj! {"datasets" => J::Arr(list.iter().map(|(n, d)| obj!{"name" => *n, "about" => *d, "license" => "CC0-1.0", "origin" => "synthetic, generated by this engine"}).collect())}) };
    let n = a.u_max("size", 40, 5000)?.max(2);
    let seed = a.u_max("seed", 1, u32::MAX as usize)? as u64;
    let mut rng = Rng::new(seed);
    let mut t = Table::default();
    match name {
        "assignment" => { t.cols = ["task", "resource", "cost"].map(String::from).to_vec(); for i in 0..n { t.rows.push(vec![J::from(format!("task{}", i / 3)), J::from(format!("res{}", i % 3)), J::from((rng.range(1.0, 20.0)).round())]); } }
        "demand" => { t.cols = ["day", "demand"].map(String::from).to_vec(); for i in 0..n { let v = 100.0 + 20.0 * (i as f64 / 7.0 * std::f64::consts::TAU).sin() + 5.0 * rng.normal(); t.rows.push(vec![J::from(i), J::from(v.max(0.0).round())]); } }
        "two_moons" => { t.cols = ["x1", "x2", "label"].map(String::from).to_vec(); for i in 0..n { let l = i % 2; let a = rng.range(0.0, std::f64::consts::PI); let (x, y) = if l == 0 { (a.cos(), a.sin()) } else { (1.0 - a.cos(), 0.5 - a.sin()) }; t.rows.push(vec![J::from(x + 0.08 * rng.normal()), J::from(y + 0.08 * rng.normal()), J::from(l)]); } }
        "edges" => { t.cols = ["from", "to", "weight"].map(String::from).to_vec(); let nodes = (n as f64).sqrt().ceil() as usize + 2; while t.rows.len() < n.min(nodes * (nodes - 1) / 2) { let (a, b) = (rng.below(nodes), rng.below(nodes)); if a < b && !t.rows.iter().any(|r| r[0] == J::from(a) && r[1] == J::from(b)) { t.rows.push(vec![J::from(a), J::from(b), J::from(rng.range(1.0, 10.0).round())]); } } }
        other => return Err(format!("no sample called '{other}'")),
    }
    Ok(obj! {"name" => name, "license" => "CC0-1.0", "origin" => "synthetic", "seed" => seed as usize, "row_count" => t.rows.len(), "csv" => to_csv(&t)})
}

const PEOPLE: &str = r#"{"csv":"id,email,weight_lb,city\n007,a@example.com,150,Pune\n008,b@example.com,,Pune\n009,c@example.com,180,Delhi\n009,c@example.com,180,Delhi\n"}"#;

pub const OPS: &[Op] = &[
    Op { name: "data_profile", group: "Data", summary: "Read CSV, TSV, JSON or NDJSON; infer the schema and report quality issues", run: data_profile,
        ids: "DATA-001 DATA-003 DATA-005 DATA-018 DATA-022", partial: "DATA-027 COM-014",
        example: r#"{"csv":"id,qty,when\n007,3,2026-01-02\n008,,2026-01-03\n008,,2026-01-03\n"}"# },
    Op { name: "data_contract", group: "Data", summary: "Validate against a declared contract and report schema evolution", ids: "DATA-019 DATA-050", partial: "", run: data_contract,
        example: r#"{"csv":"id,qty\na,3\nb,-1\nb,2\n","contract":[{"name":"id","type":"string","unique":true},{"name":"qty","type":"integer","min":0},{"name":"site","required":true}]}"# },
    Op { name: "column_mapping", group: "Data", summary: "Map columns to required fields and ask for what is missing", ids: "DATA-020 GL-001 GL-006", partial: "REV-001", run: column_mapping,
        example: r#"{"csv":"TaskName,unit_cost\nx,3\n","fields":[{"name":"task name"},{"name":"cost","type":"number"},{"name":"capacity","type":"number","description":"Units per resource."}]}"# },
    Op { name: "unit_convert", group: "Data", summary: "Physical units, and currencies with dated caller-supplied rates", ids: "DATA-023 GL-003 GL-076", partial: "", run: unit_convert,
        example: r#"{"from":"degC","to":"degF","values":[0,100]}"# },
    Op { name: "data_pipeline", group: "Data", summary: "Transform steps with missing-value handling, encoding, masking, lineage and export", run: data_pipeline,
        ids: "DATA-021 DATA-024 DATA-025 DATA-031 DATA-057 V2-172", partial: "DATA-026 DATA-052 V2-173",
        example: r#"{"csv":"id,email,weight_lb,city\n007,a@example.com,150,Pune\n008,b@example.com,,Pune\n009,c@example.com,180,Delhi\n009,c@example.com,180,Delhi\n","steps":[{"op":"dedupe"},{"op":"fill_missing","column":"weight_lb","method":"median"},{"op":"convert_unit","column":"weight_lb","from":"lb","to":"kg"},{"op":"mask","column":"email","salt":"s3cret"},{"op":"one_hot","column":"city"}],"output":"csv"}"# },
    Op { name: "leakage_check", group: "Data", summary: "Duplicate, group, time and proxy leakage between train and test", ids: "DATA-036 GL-067 V2-173 QML-002", partial: "QML-004", run: leakage_check,
        example: r#"{"target":"y","split_column":"set","group_column":"customer","csv":"customer,x,code,y,set\na,1,p,1,train\nb,2,q,0,train\nc,3,p,1,train\nd,4,q,0,train\na,1,p,1,test\n"}"# },
    Op { name: "privacy_scan", group: "Data", summary: "Detect likely personal data without echoing values", ids: "DATA-026", partial: "QML-058", run: privacy_scan, example: PEOPLE },
    Op { name: "sparse_from_table", group: "Data", summary: "Sparse matrix construction from records", ids: "DATA-030", partial: "DATA-032 COM-016", run: sparse_from_table,
        example: r#"{"csv":"from,to,weight\na,b,2\nb,c,1\na,b,1\n","row_column":"from","col_column":"to","value_column":"weight","symmetric":true}"# },
    Op { name: "stream_process", group: "Data", summary: "Event-time windows, lateness, back-pressure, checkpoints and replay", run: stream_process,
        ids: "DATA-043 DATA-044 DATA-045 DATA-046 DATA-048 DATA-051", partial: "DATA-059",
        example: r#"{"window":10,"allowed_lateness":2,"trigger_above":5,"checkpoint_every":2,"events":[{"id":1,"time":1,"value":2},{"id":2,"time":4,"value":4},{"id":2,"time":4,"value":4},{"id":3,"time":15,"value":1},{"id":4,"time":3,"value":9},{"id":5,"time":31,"value":1}]}"# },
    Op { name: "sample_datasets", group: "Data", summary: "Licensed synthetic sample data", ids: "GL-092", partial: "", run: sample_datasets, example: r#"{"name":"two_moons","size":20}"# },
];

#[cfg(test)]
mod tests {
    use crate::{json::J, run_example as ex};
    fn call(name: &str, args: &str) -> J { crate::call(name, &J::parse(args).unwrap()).unwrap() }
    #[test]
    fn data_profile__types_and_duplicates() {
        let r = ex("data_profile");
        let s = r.arr("schema").unwrap();
        assert_eq!(s[0].s("type").unwrap(), "string"); // leading zeros stay text
        assert_eq!(s[1].s("type").unwrap(), "integer");
        assert_eq!(s[2].s("type").unwrap(), "date");
        assert!(r.to_string().contains("duplicate row"));
        for src in [r#"{"ndjson":"{\"a\":1}\n{\"b\":2}\n"}"#, r#"{"json":"[{\"a\":1},{\"b\":2}]"}"#, r#"{"records":[{"a":1},{"b":2}]}"#, r#"{"tsv":"a\tb\n1\t\n\t2\n"}"#] {
            assert_eq!(call("data_profile", src).f("row_count").unwrap(), 2.0, "{src}");
        }
    }
    #[test]
    fn data_profile__quoted_csv_round_trip() {
        let t = super::parse_delimited("a,b\n\"x,y\",\"say \"\"hi\"\"\"\n=1+1,-2\n", ',').unwrap();
        assert_eq!(t.rows[0][0].as_str(), Some("x,y"));
        let out = super::to_csv(&t);
        assert!(out.contains("'=1+1") && out.contains(",-2"));
        assert!(super::parse_delimited("a,b\n1\n", ',').is_err());
    }
    #[test]
    fn data_contract__reports_every_rule() {
        let r = ex("data_contract");
        assert!(!r.b_or("passed", true));
        let text = r.to_string();
        for rule in ["unique", "min", "required"] { assert!(text.contains(rule), "{rule}"); }
        assert!(!r.get("schema_evolution").unwrap().b_or("compatible", true));
    }
    #[test]
    fn column_mapping__maps_and_asks() {
        let r = ex("column_mapping");
        assert_eq!(r.get("mapping").unwrap().s("cost").unwrap(), "unit_cost");
        assert_eq!(r.arr("missing_inputs").unwrap()[0].s("field").unwrap(), "capacity");
    }
    #[test]
    fn unit_convert__temperature_and_currency() {
        let r = ex("unit_convert").floats("values").unwrap();
        assert!((r[0] - 32.0).abs() < 1e-9 && (r[1] - 212.0).abs() < 1e-9);
        assert!(super::convert_value(1.0, "kg", "m", None).is_err());
        let rates = J::parse(r#"{"base":"USD","per_base":{"XYZ":2},"date":"2026-01-01","source":"test"}"#).unwrap();
        assert_eq!(super::convert_value(10.0, "USD", "XYZ", Some(&rates)).unwrap(), 20.0);
        assert!(super::convert_value(10.0, "USD", "XYZ", Some(&J::parse(r#"{"base":"USD","per_base":{"XYZ":2}}"#).unwrap())).is_err());
    }
    #[test]
    fn data_pipeline__steps_lineage_and_masking() {
        let r = ex("data_pipeline");
        assert_eq!(r.f("row_count").unwrap(), 3.0);
        let csv = r.s("csv").unwrap();
        assert!(!csv.contains("example.com") && csv.contains("city=Pune"));
        let l = r.arr("lineage").unwrap();
        assert_eq!(l.len(), 5);
        assert_eq!(l[0].s("output_sha256").unwrap(), l[1].s("input_sha256").unwrap());
        assert!(!J::Arr(l.to_vec()).to_string().contains("s3cret"));
    }
    #[test]
    fn leakage_check__finds_duplicates_groups_and_proxies() {
        let text = ex("leakage_check").to_string();
        for k in ["duplicate_rows", "group_overlap", "proxy_column"] { assert!(text.contains(k), "{k}: {text}"); }
    }
    #[test]
    fn privacy_scan__flags_email_without_echo() {
        let r = ex("privacy_scan");
        assert!(!r.b_or("clean", true));
        assert!(!r.to_string().contains("a@example.com"));
    }
    #[test]
    fn sparse_from_table__symmetric_sum() {
        let r = ex("sparse_from_table");
        let m = r.get("matrix").unwrap();
        assert_eq!(m.f("rows").unwrap(), 3.0);
        assert_eq!(m.arr("entries").unwrap()[0].as_arr().unwrap()[2].as_f64().unwrap(), 3.0);
    }
    #[test]
    fn stream_process__late_duplicate_and_replay() {
        let r = ex("stream_process");
        assert_eq!(r.f("duplicate_events").unwrap(), 1.0);
        assert_eq!(r.f("late_events").unwrap(), 1.0);
        assert_eq!(r.arr("windows").unwrap()[0].f("sum").unwrap(), 6.0);
        assert!(!r.arr("checkpoints").unwrap().is_empty());
    }
    #[test]
    fn sample_datasets__deterministic() {
        assert_eq!(ex("sample_datasets").s("csv").unwrap(), ex("sample_datasets").s("csv").unwrap());
        assert_eq!(call("sample_datasets", "{}").arr("datasets").unwrap().len(), 4);
    }
    /// rows: DATA-027
    #[test]
    fn data_profile__bounds_oversized_fixture_memory() {
        let mut big = String::from("a,b\n");
        for i in 0..100_005 {
            use std::fmt::Write;
            let _ = writeln!(big, "{i},1");
        }
        let err = crate::call("data_profile", &crate::obj! {"csv" => big}).unwrap_err();
        assert!(err.contains("100000 rows"), "{err}");
    }
}
