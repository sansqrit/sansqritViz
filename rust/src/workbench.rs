//! Day-to-day project services: diagram files, pilot briefs, drafted problems, experiments, provider-neutral
//! jobs with fault injection, secrets, approvals, value tracking, retention and opt-in telemetry.
//! Providers here are mock-ups that run on this computer; nothing is sent anywhere.
use crate::json::{J, R};
use crate::num::{sha256, Rng};
use crate::platform::{canonical, features, hmac, now, run_named, space, stable, VERSION};
use crate::{obj, Op};
use std::collections::BTreeMap;

type Db = Vec<(String, J)>;
fn load(a: &J, name: &str) -> R<Db> { let p = space(a)?.join(name); match std::fs::read_to_string(&p) { Err(_) => Ok(vec![]), Ok(s) => J::parse(&s).ok().and_then(|j| j.as_obj().map(<[_]>::to_vec)).ok_or_else(|| format!("{name} is damaged; nothing was changed")) } }
fn save(a: &J, name: &str, db: &Db) -> R<()> { let p = space(a)?.join(name); let t = p.with_extension("tmp"); std::fs::write(&t, J::Obj(db.clone()).to_string()).and_then(|()| std::fs::rename(&t, &p)).map_err(|e| e.to_string()) }
fn set(o: &mut Db, k: &str, v: impl Into<J>) { let v = v.into(); match o.iter_mut().find(|x| x.0 == k) { Some(x) => x.1 = v, None => o.push((k.into(), v)) } }
fn fields(j: &J) -> Db { j.as_obj().map(<[_]>::to_vec).unwrap_or_default() }
fn clock(a: &J) -> R<f64> { a.f_or("now", now() as f64) }

// ── diagram files ───────────────────────────────────────────────────────────
enum Shape { Line(f64, f64, f64, f64), Rect(f64, f64, f64, f64), Dot(f64, f64, f64, bool), Text(f64, f64, String) }
/// Read back the drawing primitives of our own SVG, so every file format shows the same picture.
fn shapes(svg: &str) -> (f64, f64, Vec<Shape>) {
    let attr = |t: &str, k: &str| t.split_once(&format!(" {k}=\"")).and_then(|x| x.1.split_once('"')).map(|x| x.0.to_string());
    let n = |t: &str, k: &str| attr(t, k).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
    let mut out = vec![];
    let (mut w, mut h) = (0.0, 0.0);
    for part in svg.split('<').skip(1) {
        let (tag, rest) = part.split_once('>').unwrap_or((part, ""));
        if tag.starts_with("svg") { w = n(tag, "width"); h = n(tag, "height"); }
        else if tag.starts_with("line") { out.push(Shape::Line(n(tag, "x1"), n(tag, "y1"), n(tag, "x2"), n(tag, "y2"))); }
        else if tag.starts_with("rect") { out.push(Shape::Rect(n(tag, "x"), n(tag, "y"), n(tag, "width"), n(tag, "height"))); }
        else if tag.starts_with("circle") { out.push(Shape::Dot(n(tag, "cx"), n(tag, "cy"), n(tag, "r"), attr(tag, "fill").as_deref() == Some("#333"))); }
        else if tag.starts_with("path") { let d = attr(tag, "d").unwrap_or_default(); let v: Vec<f64> = d.split(|c: char| !(c.is_ascii_digit() || c == '.')).filter_map(|x| x.parse().ok()).collect(); if v.len() == 6 { out.push(Shape::Line(v[0], v[1], v[0], v[1] + v[2])); out.push(Shape::Line(v[3], v[4], v[3] + v[5], v[4])); } }
        else if tag.starts_with("text") { let s = rest.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&"); let mid = attr(tag, "text-anchor").as_deref() == Some("middle"); let x = n(tag, "x") - if mid { s.chars().count() as f64 * 3.6 } else { 0.0 }; out.push(Shape::Text(x, n(tag, "y"), s)); }
    }
    (w, h, out)
}
fn pdf(w: f64, h: f64, v: &[Shape]) -> Vec<u8> {
    let mut c = String::from("0.2 G 0.8 w\n");
    for s in v { match s {
        Shape::Line(a, b, x, y) => c += &format!("{a} {} m {x} {} l S\n", h - b, h - y),
        Shape::Rect(x, y, a, b) => c += &format!("0.93 0.95 1 rg {x} {} {a} {b} re B\n", h - y - b),
        Shape::Dot(x, y, r, full) => { let (y, k) = (h - y, r * 0.5523); c += &format!("{} rg {} {y} m {} {} {} {} {x} {} c {} {} {} {} {} {y} c {} {} {} {} {x} {} c {} {} {} {} {} {y} c B\n", if *full { "0.2 0.2 0.2" } else { "1 1 1" }, x + r, x + r, y + k, x + k, y + r, y + r, x - k, y + r, x - r, y + k, x - r, x - r, y - k, x - k, y - r, y - r, x + k, y - r, x + r, y - k, x + r); }
        Shape::Text(x, y, s) => { let t: String = s.chars().map(|c| if c == '×' { 'x' } else if c.is_ascii() { c } else { '?' }).collect::<String>().replace('\\', "\\\\").replace('(', "\\(").replace(')', "\\)"); c += &format!("0 g BT /F1 12 Tf {x} {} Td ({t}) Tj ET\n", h - y); }
    } }
    let objs = ["<</Type/Catalog/Pages 2 0 R>>".to_string(), "<</Type/Pages/Kids[3 0 R]/Count 1>>".into(), format!("<</Type/Page/Parent 2 0 R/MediaBox[0 0 {w} {h}]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>"), format!("<</Length {}>>\nstream\n{c}endstream", c.len()), "<</Type/Font/Subtype/Type1/BaseFont/Courier>>".into()];
    let mut out = String::from("%PDF-1.4\n");
    let mut at = vec![];
    for (i, o) in objs.iter().enumerate() { at.push(out.len()); out += &format!("{} 0 obj\n{o}\nendobj\n", i + 1); }
    let x = out.len();
    out += &format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1);
    for a in at { out += &format!("{a:010} 00000 n \n"); }
    out += &format!("trailer\n<</Size {}/Root 1 0 R>>\nstartxref\n{x}\n%%EOF\n", objs.len() + 1);
    out.into_bytes()
}
/// 5×7 glyphs, one byte per column, lowest bit at the top.
const FONT: &str = "0:3E5149453E 1:00427F4000 2:4261514946 3:2141454B31 4:1814127F10 5:2745454539 6:3C4A494930 7:0171090503 8:3649494936 9:064949291E A:7E1111117E B:7F49494936 C:3E41414122 D:7F4141221C E:7F49494941 F:7F09090901 G:3E4149497A H:7F0808087F I:00417F4100 J:2040413F01 K:7F08142241 L:7F40404040 M:7F020C027F N:7F0408107F O:3E4141413E P:7F09090906 Q:3E4151215E R:7F09192946 S:4649494931 T:01017F0101 U:3F4040403F V:1F2040201F W:3F4038403F X:6314081463 Y:0708700807 Z:6151494543 q:081414187C |:00007F0000 >:0041221408 ×:2214081422";
struct Image { w: usize, h: usize, px: Vec<u8> }
impl Image {
    fn dot(&mut self, x: f64, y: f64, v: u8) { let (x, y) = (x.round(), y.round()); if x >= 0.0 && y >= 0.0 && (x as usize) < self.w && (y as usize) < self.h { self.px[y as usize * self.w + x as usize] = v; } }
    fn paint(&mut self, v: &[Shape], k: f64) {
        for s in v { match s {
            Shape::Line(a, b, x, y) => { let n = ((x - a).abs().max((y - b).abs()) * k).ceil().max(1.0); for i in 0..=n as usize { let t = i as f64 / n; let (px, py) = ((a + (x - a) * t) * k, (b + (y - b) * t) * k); self.dot(px, py, 90); self.dot(px + f64::from(a == x), py + f64::from(b == y), 90); } }
            Shape::Rect(x, y, a, b) => for j in 0..=(b * k) as usize { for i in 0..=(a * k) as usize { let edge = i < 2 || j < 2 || i + 2 > (a * k) as usize || j + 2 > (b * k) as usize; self.dot(x * k + i as f64, y * k + j as f64, if edge { 60 } else { 240 }); } },
            Shape::Dot(x, y, r, full) => { let q = (r * k) as i64; for j in -q..=q { for i in -q..=q { let d = ((i * i + j * j) as f64).sqrt(); if d <= r * k { self.dot(x * k + i as f64, y * k + j as f64, if *full || d > r * k - 2.0 { 50 } else { 255 }); } } } }
            Shape::Text(x, y, s) => for (n, ch) in s.chars().enumerate() { let ch = if ch == 'q' { ch } else { ch.to_ascii_uppercase() }; let Some(g) = FONT.split(' ').find(|g| g.starts_with(ch)).and_then(|g| g.split_once(':')) else { continue }; for col in 0..5 { let bits = u8::from_str_radix(&g.1[2 * col..2 * col + 2], 16).unwrap_or(0); for row in 0..7 { if bits >> row & 1 == 1 { for (i, j) in [(0, 0), (1, 0), (0, 1), (1, 1)] { self.dot((x + n as f64 * 7.2 + 1.0) * k + (col * 2 + i) as f64, (y - 7.0) * k + (row * 2 + j) as f64, 0); } } } } },
        } }
    }
    /// Grey 8-bit PNG with stored (uncompressed) blocks.
    fn png(&self) -> Vec<u8> {
        let crc = |d: &[u8]| !d.iter().fold(u32::MAX, |c, b| (0..8).fold(c ^ u32::from(*b), |c, _| if c & 1 == 1 { c >> 1 ^ 0xEDB8_8320 } else { c >> 1 }));
        let raw: Vec<u8> = self.px.chunks(self.w).flat_map(|r| std::iter::once(0).chain(r.iter().copied())).collect();
        let mut z = vec![0x78, 1];
        let n = raw.chunks(65535).count();
        for (i, b) in raw.chunks(65535).enumerate() { z.push(u8::from(i + 1 == n)); z.extend((b.len() as u16).to_le_bytes()); z.extend((!(b.len() as u16)).to_le_bytes()); z.extend(b); }
        let (a, b) = raw.iter().fold((1u32, 0u32), |(a, b), x| { let a = (a + u32::from(*x)) % 65521; (a, (a + b) % 65521) });
        z.extend((b << 16 | a).to_be_bytes());
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut head = vec![];
        head.extend((self.w as u32).to_be_bytes()); head.extend((self.h as u32).to_be_bytes()); head.extend([8, 0, 0, 0, 0]);
        for (t, d) in [(b"IHDR", head), (b"IDAT", z), (b"IEND", vec![])] { out.extend((d.len() as u32).to_be_bytes()); let mut c = t.to_vec(); c.extend(d); let k = crc(&c); out.extend(c); out.extend(k.to_be_bytes()); }
        out
    }
}
fn diagram_file(a: &J) -> R {
    let d = crate::call("draw_circuit", a)?;
    let svg = d.s("svg")?;
    let (w, h, v) = shapes(svg);
    let count = |f: fn(&Shape) -> bool| v.iter().filter(|s| f(s)).count();
    let kind = a.s_or("format", "png");
    let (bytes, mime) = match kind { "svg" => (svg.as_bytes().to_vec(), "image/svg+xml"), "pdf" => (pdf(w, h, &v), "application/pdf"), "png" => { let k = 2.0; let mut m = Image { w: (w * k) as usize, h: (h * k) as usize, px: vec![255; (w * k) as usize * (h * k) as usize] }; if m.px.len() > 20_000_000 { return Err("the picture would be too large; use svg or pdf".into()); } m.paint(&v, k); (m.png(), "image/png") } o => return Err(format!("unknown format '{o}'; use svg, pdf or png")) };
    Ok(obj! {"format" => kind, "mime" => mime, "width" => w, "height" => h, "bytes" => bytes.len(), "sha256" => sha256(&bytes), "base64" => crate::columnar::b64(&bytes), "gate_boxes" => count(|s| matches!(s, Shape::Rect(..))), "control_dots" => count(|s| matches!(s, Shape::Dot(_, _, _, true))), "targets" => count(|s| matches!(s, Shape::Dot(_, _, _, false))), "note" => "a picture only; it cannot be turned back into a circuit"})
}

// ── business onboarding ─────────────────────────────────────────────────────
fn pilot_brief(a: &J) -> R {
    let need = [("problem", "What decision or calculation should improve?"), ("owner", "Who owns the result?"), ("baseline", "What is used today, and how good is it?"), ("metric", "Which number decides success?"), ("target", "What value must that number reach?"), ("data", "Which data is available, and who may use it?"), ("constraints", "What must always hold?"), ("budget", "What may the pilot cost?"), ("deadline", "When must it finish? (YYYY-MM-DD)"), ("stop_rule", "When do you stop if it does not work?")];
    let b = a.get("brief").ok_or("'brief' is required")?;
    let empty = |v: Option<&J>| match v { None | Some(J::Null) => true, Some(J::Str(s)) => s.trim().len() < 2 || ["tbd", "todo", "n/a", "unknown", "?"].contains(&s.trim().to_lowercase().as_str()), Some(J::Arr(x)) => x.is_empty(), Some(J::Obj(x)) => x.is_empty(), _ => false };
    let open: Vec<J> = need.iter().filter(|x| empty(b.get(x.0))).map(|x| obj! {"field" => x.0, "question" => x.1}).collect();
    let mut problems = vec![];
    if b.get("target").is_some_and(|t| !empty(Some(t)) && t.as_f64().is_none()) { problems.push("'target' must be a number, or nobody can say whether it was reached"); }
    if b.get("budget").is_some_and(|t| !empty(Some(t)) && t.as_f64().is_none_or(|x| x < 0.0)) { problems.push("'budget' must be a number of zero or more"); }
    if b.get("deadline").and_then(J::as_str).is_some_and(|d| !empty(b.get("deadline")) && (d.len() != 10 || d.split('-').filter_map(|x| x.parse::<u32>().ok()).count() != 3)) { problems.push("'deadline' is written YYYY-MM-DD"); }
    let size = b.f_or("binary_variables", 0.0)?;
    let ready = open.is_empty() && problems.is_empty();
    Ok(obj! {"accepted" => ready, "missing" => J::Arr(open.clone()), "problems" => problems, "answered" => need.len() - open.len(), "questions" => need.len(), "advice" => if size > 0.0 && size <= 60.0 { "this size is solved exactly by classical methods in moments; a quantum run would be for learning, not for a better answer" } else { "run the classical baseline first and keep its result as the number to beat" }})
}
/// Draft a selection model from plain sentences. The grammar is fixed; anything not understood is listed.
fn problem_draft(a: &J) -> R {
    let text = a.s("text")?;
    if text.len() > 10_000 { return Err("the description is longer than 10,000 characters".into()); }
    let (mut items, mut assumed, mut ignored, mut sense): (Vec<(String, f64, f64)>, Vec<String>, Vec<String>, Option<&str>) = (vec![], vec![], vec![], None);
    let (mut lo, mut hi, mut cap, mut min_value): (Vec<(f64, String)>, Vec<(f64, String)>, Vec<(f64, String)>, Vec<(f64, String)>) = (vec![], vec![], vec![], vec![]);
    let mut pairs: Vec<(String, String, bool, String)> = vec![];
    for s in text.split(['.', '\n', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        // a decimal number may have been split at its point, so numbers are whole or written with a comma-free fraction
        let low = s.to_lowercase();
        let nums: Vec<f64> = low.split(|c: char| !(c.is_ascii_digit())).filter_map(|x| x.parse().ok()).collect();
        let n = nums.first().copied();
        let word = |w: &str| low.split(|c: char| !c.is_alphanumeric()).any(|x| x == w);
        let mut used = false;
        if low.contains("maximi") { if sense == Some("min") { return Err(format!("contradiction: '{s}' asks to maximise after an earlier request to minimise")); } sense = Some("max"); used = true; }
        if low.contains("minimi") { if sense == Some("max") { return Err(format!("contradiction: '{s}' asks to minimise after an earlier request to maximise")); } sense = Some("min"); used = true; }
        if word("costs") && nums.len() >= 2 && (word("returns") || word("earns") || word("saves")) { items.push((s.split_whitespace().next().unwrap_or("item").to_string(), nums[nums.len() - 1], nums[nums.len() - 2])); used = true; }
        else if (word("not") || word("excludes")) && (word("with") || word("excludes")) { let c: Vec<String> = s.split(|c: char| !c.is_alphanumeric()).filter(|w| items.iter().any(|i| i.0.eq_ignore_ascii_case(w))).map(String::from).collect(); if c.len() == 2 { pairs.push((c[0].clone(), c[1].clone(), false, s.into())); used = true; } }
        else if word("needs") || word("requires") { let c: Vec<String> = s.split(|c: char| !c.is_alphanumeric()).filter(|w| items.iter().any(|i| i.0.eq_ignore_ascii_case(w))).map(String::from).collect(); if c.len() == 2 { pairs.push((c[0].clone(), c[1].clone(), true, s.into())); used = true; } }
        else if let Some(n) = n {
            let money = word("budget") || word("spend") || word("cost");
            if word("return") || word("earn") { if low.contains("at least") { min_value.push((n, s.into())); used = true; } }
            else if low.contains("at most") || low.contains("no more than") || low.contains("up to") || (money && !low.contains("at least")) { if money { cap.push((n, s.into())) } else { hi.push((n, s.into())) } used = true; }
            else if low.contains("at least") { lo.push((n, s.into())); used = true; }
            else if low.contains("exactly") { lo.push((n, s.into())); hi.push((n, s.into())); used = true; }
        }
        if !used { ignored.push(s.to_string()); }
    }
    if items.is_empty() { return Err("no items were found. Write one per sentence: 'Alpha costs 40 and returns 70.'".into()); }
    let k = items.len();
    if k > 40 { return Err("up to 40 items are drafted".into()); }
    let tight = |v: &[(f64, String)], low: bool| v.iter().cloned().reduce(|a, b| if (a.0 < b.0) == low { b } else { a });
    let (l, h, c, m) = (tight(&lo, true), tight(&hi, false), tight(&cap, false), tight(&min_value, true));
    if let (Some(l), Some(h)) = (&l, &h) { if l.0 > h.0 { return Err(format!("contradiction: '{}' cannot hold together with '{}'", l.1, h.1)); } }
    if let Some(l) = &l { if l.0 > k as f64 { return Err(format!("contradiction: '{}' asks for more than the {k} items described", l.1)); } if let Some(c) = &c { let mut v: Vec<f64> = items.iter().map(|i| i.2).collect(); v.sort_by(f64::total_cmp); let least: f64 = v.iter().take(l.0 as usize).sum(); if least > c.0 { return Err(format!("contradiction: '{}' costs at least {least}, but '{}'", l.1, c.1)); } } }
    let sense = sense.unwrap_or_else(|| { assumed.push("no goal was stated; the total return is maximised".into()); "max" });
    if c.is_none() { assumed.push("no budget was stated; spending is not limited".into()); }
    assumed.push("each item is chosen fully or not at all".into());
    assumed.push("costs and returns simply add up".into());
    if sense == "min" { assumed.push("'minimise' refers to the total cost".into()); }
    let at = |n: &str| items.iter().position(|i| i.0.eq_ignore_ascii_case(n)).unwrap_or(0);
    let sum = |f: &dyn Fn(usize) -> f64| J::Arr((0..k).map(|i| J::from(vec![i as f64, f(i)])).collect());
    let mut cons = vec![];
    for (v, op, name, cost) in [(&l, ">=", "minimum count", 0), (&h, "<=", "maximum count", 0), (&c, "<=", "budget", 1), (&m, ">=", "minimum return", 2)] { if let Some((x, s)) = v { cons.push(obj! {"name" => name, "terms" => sum(&|i| [1.0, items[i].2, items[i].1][cost]), "op" => op, "rhs" => *x, "from" => s.as_str()}); } }
    for (x, y, need, s) in &pairs { cons.push(obj! {"name" => format!("{x} {} {y}", if *need { "needs" } else { "excludes" }), "terms" => J::Arr(vec![J::from(vec![at(x) as f64, 1.0]), J::from(vec![at(y) as f64, if *need { -1.0 } else { 1.0 }])]), "op" => "<=", "rhs" => if *need { 0.0 } else { 1.0 }, "from" => s.as_str()}); }
    let model = obj! {"sense" => sense, "variables" => items.iter().map(|i| i.0.clone()).collect::<Vec<_>>(), "objective" => obj! {"linear" => items.iter().map(|i| if sense == "max" { i.1 } else { i.2 }).collect::<Vec<_>>()}, "constraints" => J::Arr(cons)};
    let e = crate::opt::exact(&crate::opt::Model::from_json(&model)?, 2_000_000);
    if e.x.is_empty() || !crate::opt::Model::from_json(&model)?.feasible(&e.x) { return Err("contradiction: no choice of items satisfies all of the sentences together".into()); }
    Ok(obj! {"model" => model, "assumptions" => assumed, "not_understood" => ignored.clone(), "needs_review" => true, "ready" => ignored.is_empty(), "check_solution" => obj! {"chosen" => items.iter().zip(&e.x).filter(|x| *x.1 == 1).map(|x| x.0 .0.clone()).collect::<Vec<_>>(), "objective" => e.value, "proven_optimal" => e.optimal}, "note" => "a draft from fixed sentence patterns; confirm every line before using it"})
}

// ── experiments ─────────────────────────────────────────────────────────────
fn experiment(a: &J) -> R {
    let mut db = load(a, "experiments.json")?;
    let hash = |r: &J| sha256(canonical(&stable(r)).as_bytes());
    match a.s_or("action", "list") {
        "run" => {
            let (f, args) = (a.s("function")?, a.get("arguments").cloned().unwrap_or(J::Obj(vec![])));
            let r = run_named(f, &args)?;
            let text = canonical(&stable(&r));
            let (art, _) = crate::matrix::store_put(text.as_bytes())?;
            let id = format!("run-{}", db.len() + 1);
            let metrics: Vec<(String, J)> = r.as_obj().unwrap_or(&[]).iter().filter(|x| x.1.as_f64().is_some()).take(40).cloned().collect();
            let rec = obj! {"name" => a.s_or("name", f), "function" => f, "arguments" => args.clone(), "seed" => args.get("seed").cloned(), "tags" => a.get("tags").cloned(), "artifact" => art, "result_sha256" => sha256(text.as_bytes()), "metrics" => J::Obj(metrics), "engine_version" => VERSION, "platform" => format!("{} {}", std::env::consts::OS, std::env::consts::ARCH), "created" => now() as f64};
            db.push((id.clone(), rec.clone()));
            save(a, "experiments.json", &db)?;
            Ok(obj! {"id" => id, "record" => rec})
        }
        "replay" => { let id = a.s("id")?; let r = &db.iter().find(|x| x.0 == id).ok_or("no such run")?.1; let again = run_named(r.s("function")?, r.get("arguments").unwrap_or(&J::Null))?; let h = hash(&again); Ok(obj! {"id" => id, "identical" => h == r.s("result_sha256")?, "result_sha256" => h, "same_engine_version" => r.s_or("engine_version", "") == VERSION}) }
        "artifact" => { let id = a.s("id")?; let r = &db.iter().find(|x| x.0 == id).ok_or("no such run")?.1; let b = crate::matrix::store_get(r.s("artifact")?)?; Ok(obj! {"id" => id, "intact" => sha256(&b) == r.s("result_sha256")?, "result" => J::parse(&String::from_utf8_lossy(&b))?}) }
        "compare" => { let ids = a.arr("ids")?; let mut rows = vec![]; for i in ids { let i = i.as_str().ok_or("'ids' are texts")?; let r = &db.iter().find(|x| x.0 == i).ok_or_else(|| format!("no run '{i}'"))?.1; rows.push(obj! {"id" => i, "function" => r.s_or("function", ""), "seed" => r.get("seed").cloned(), "metrics" => r.get("metrics").cloned()}); } Ok(obj! {"runs" => J::Arr(rows)}) }
        "list" => { let t = a.s_or("tag", ""); Ok(obj! {"runs" => J::Arr(db.iter().filter(|x| t.is_empty() || x.1.get("tags").and_then(J::as_arr).is_some_and(|v| v.iter().any(|y| y.as_str() == Some(t)))).map(|(k, r)| obj! {"id" => k.as_str(), "name" => r.s_or("name", ""), "function" => r.s_or("function", ""), "created" => r.get("created").cloned(), "result_sha256" => r.s_or("result_sha256", "")}).collect())}) }
        o => Err(format!("unknown action '{o}'; use run, replay, artifact, compare or list")),
    }
}

// ── provider-neutral jobs ───────────────────────────────────────────────────
struct Provider<'a> { j: &'a J, name: &'a str }
impl Provider<'_> {
    fn refusal(&self, c: &crate::circuit::Circuit) -> R<Option<String>> {
        let f = features(c);
        if f.n > self.j.u_max("qubits", 0, 100_000)? { return Ok(Some(format!("needs {} qubits, it has {}", f.n, self.j.u_max("qubits", 0, 100_000)?))); }
        let mid = c.ops.iter().enumerate().any(|(i, g)| g.cond.is_some() || g.name == "reset" || g.name == "measure" && c.ops[i + 1..].iter().any(|h| h.name != "barrier" && h.qubits.contains(&g.qubits[0])));
        if mid && !self.j.b_or("mid_circuit", false) { return Ok(Some("no mid-circuit operations".into())); }
        if let Some(b) = self.j.get("gates").and_then(J::as_arr) { if let Some(g) = c.ops.iter().find(|g| g.is_unitary() && !b.iter().any(|x| x.as_str() == Some(&g.name))) { return Ok(Some(format!("gate '{}' is not native", g.name))); } }
        Ok(None)
    }
    fn price(&self, shots: usize) -> R<f64> { let p = self.j.f_or("price_per_shot", 0.0)?; let t = self.j.f_or("price_per_task", 0.0)?; if p < 0.0 || t < 0.0 { return Err("prices cannot be negative".into()); } Ok(p * shots as f64 + t) }
    fn wait(&self) -> R<f64> { self.j.f_or("queue_ticks", 0.0) }
}
/// One job, any provider. The mock providers can be told to fail, so recovery and billing can be tested.
fn provider_job(a: &J) -> R {
    let mut db = load(a, "provider_jobs.json")?;
    let mut remote = load(a, "mock_cloud.json")?;
    let act = a.s_or("action", "submit");
    if act == "list" { return Ok(obj! {"jobs" => J::Arr(db.iter().map(|(k, v)| obj! {"key" => k.as_str(), "state" => v.s_or("state", ""), "provider" => v.s_or("provider", ""), "charged" => v.f_or("charged", 0.0).unwrap_or(0.0)}).collect())}); }
    let key = a.s("key")?.to_string();
    let log = |r: &mut Db, s: &str, why: &str| { let t = r.iter().find(|x| x.0 == "tick").and_then(|x| x.1.as_f64()).unwrap_or(0.0); let mut h = r.iter().find(|x| x.0 == "history").and_then(|x| x.1.as_arr().map(<[_]>::to_vec)).unwrap_or_default(); h.push(obj! {"tick" => t, "state" => s, "detail" => why}); set(r, "history", J::Arr(h)); set(r, "state", s); };
    let charged = |remote: &Db| -> f64 { remote.iter().filter(|x| x.1.s_or("key", "") == key).map(|x| x.1.f_or("charged", 0.0).unwrap_or(0.0)).sum() };
    let stored = db.iter().find(|x| x.0 == key).map(|x| fields(&x.1));
    if act == "status" { return stored.map(J::Obj).ok_or_else(|| "no such job".into()); }
    if act == "cancel" {
        let mut r = stored.ok_or("no such job")?;
        let st = J::Obj(r.clone()).s_or("state", "").to_string();
        if ["done", "failed", "cancelled", "refused"].contains(&st.as_str()) { return Err(format!("the job is {st}; it cannot be cancelled")); }
        // not started: nothing is owed. Running: the shots already taken stay on the bill.
        let share = if st == "running" { a.f_or("shots_done_share", 0.5)?.clamp(0.0, 1.0) } else { 0.0 };
        let mut refund = 0.0;
        for x in remote.iter_mut().filter(|x| x.1.s_or("key", "") == key) { let mut f = fields(&x.1); let paid = x.1.f_or("charged", 0.0)?; let q = x.1.f_or("quote", 0.0)?; let owe = q * share; refund += paid - owe; set(&mut f, "charged", owe); set(&mut f, "cancelled", true); x.1 = J::Obj(f); }
        log(&mut r, "cancelled", if share > 0.0 { "while running; completed shots are charged" } else { "before it started; nothing is charged" });
        set(&mut r, "charged", charged(&remote)); set(&mut r, "refund", refund);
        db.retain(|x| x.0 != key); db.push((key.clone(), J::Obj(r.clone())));
        save(a, "mock_cloud.json", &remote)?; save(a, "provider_jobs.json", &db)?;
        return Ok(J::Obj(r));
    }
    if act != "submit" && act != "resume" { return Err(format!("unknown action '{act}'; use submit, resume, status, cancel or list")); }
    let mut r = match stored {
        Some(r) => { let j = J::Obj(r.clone()); if act == "submit" && a.has("circuit") && sha256(canonical(a.get("circuit").unwrap_or(&J::Null)).as_bytes()) != j.s_or("circuit_sha256", "") { return Err("this key belongs to a different circuit".into()); } if ["done", "failed", "cancelled", "refused"].contains(&j.s_or("state", "")) { return Ok(j); } r }
        None => { if act == "resume" { return Err("no such job".into()); } let c = a.get("circuit").ok_or("'circuit' is required")?; let mut r: Db = vec![("circuit".into(), c.clone()), ("circuit_sha256".into(), J::from(sha256(canonical(c).as_bytes()))), ("shots".into(), J::from(a.u_max("shots", 1000, 100_000)?)), ("seed".into(), J::from(a.u_max("seed", 1, u32::MAX as usize)?)), ("providers".into(), J::Arr(a.arr("providers")?.to_vec())), ("budget".into(), J::from(a.f_or("budget", 0.0)?)), ("deadline".into(), a.get("deadline_ticks").cloned().unwrap_or(J::Null)), ("approval_above".into(), a.get("approval_above").cloned().unwrap_or(J::Null)), ("failover".into(), J::from(a.b_or("failover", true))), ("tick".into(), J::from(0.0))]; log(&mut r, "created", ""); r }
    };
    if let Some(w) = a.get("approved_by").and_then(J::as_str) { set(&mut r, "approved_by", w); }
    let me = J::Obj(r.clone());
    let circ = crate::circuit::Circuit::from_json(me.get("circuit").ok_or("damaged")?, None)?;
    let shots = me.u_max("shots", 0, 100_000)?;
    let crash = a.s_or("crash_after", "").to_string();
    let budget = me.f_or("budget", 0.0)?;
    let deadline = me.get("deadline").and_then(J::as_f64).unwrap_or(f64::INFINITY);
    let mut keep = |r: &Db, remote: &Db, db: &mut Db| -> R<()> { db.retain(|x| x.0 != key); db.push((key.clone(), J::Obj(r.clone()))); save(a, "mock_cloud.json", remote)?; save(a, "provider_jobs.json", db) };
    let list = me.arr("providers")?.to_vec();
    let mut order: Vec<Provider> = vec![];
    let mut excluded = vec![];
    for p in &list { let q = Provider { j: p, name: p.s("name")? }; let (cost, wait) = (q.price(shots)?, q.wait()?); match q.refusal(&circ)? { Some(w) => excluded.push(obj! {"provider" => q.name, "reason" => w}), None if cost > budget => excluded.push(obj! {"provider" => q.name, "reason" => format!("costs {cost}, the budget is {budget}")}), None if wait >= deadline => excluded.push(obj! {"provider" => q.name, "reason" => format!("queue of {wait} ticks misses the deadline of {deadline}")}), None => order.push(q) } }
    order.sort_by(|x, y| x.price(shots).unwrap_or(0.0).total_cmp(&y.price(shots).unwrap_or(0.0)).then(x.wait().unwrap_or(0.0).total_cmp(&y.wait().unwrap_or(0.0))));
    set(&mut r, "excluded", J::Arr(excluded.clone()));
    if order.is_empty() { log(&mut r, "refused", "no provider can take the job within the limits; nothing was submitted"); set(&mut r, "charged", 0.0); keep(&r, &remote, &mut db)?; return Ok(J::Obj(r)); }
    if me.s_or("state", "") == "created" { log(&mut r, "validated", &format!("{} provider(s) can run it", order.len())); set(&mut r, "quote", order[0].price(shots)?); }
    let limit = me.get("approval_above").and_then(J::as_f64).unwrap_or(f64::INFINITY);
    if order[0].price(shots)? > limit && !r.iter().any(|x| x.0 == "approved_by") { log(&mut r, "awaiting_approval", &format!("the quote is above {limit}")); keep(&r, &remote, &mut db)?; return Ok(J::Obj(r)); }
    let mut tick = J::Obj(r.clone()).f_or("tick", 0.0)?;
    let mut spent = charged(&remote);
    let fail = me.b_or("failover", true);
    for (n, p) in order.iter().enumerate() {
        let rid = format!("{}/{}", p.name, &sha256(format!("{}|{key}", p.name).as_bytes())[..12]);
        if n > 0 && !fail { break; }
        let cost = p.price(shots)?;
        if remote.iter().any(|x| x.0 == rid && x.1.b_or("failed", false)) { continue; }
        if tick + p.wait()? >= deadline { log(&mut r, "skipped", &format!("{} would miss the deadline", p.name)); continue; }
        if !remote.iter().any(|x| x.0 == rid) {
            if spent + cost > budget { log(&mut r, "skipped", &format!("{} would exceed the budget", p.name)); continue; }
            if p.j.b_or("outage", false) { tick += 1.0; set(&mut r, "tick", tick); log(&mut r, "retrying", &format!("{} did not answer", p.name)); continue; }
            // the provider records the key first, so a repeated submission returns the same job
            remote.push((rid.clone(), obj! {"key" => key.as_str(), "quote" => cost, "charged" => cost, "submitted" => tick}));
            set(&mut r, "provider", p.name); set(&mut r, "remote_id", rid.as_str());
            log(&mut r, "submitted", p.name);
            if crash == "submitted" { set(&mut r, "charged", charged(&remote)); keep(&r, &remote, &mut db)?; return Ok(J::Obj(r)); }
            if p.j.b_or("reply_lost", false) { log(&mut r, "retrying", "the reply was lost; the same key was sent again and matched the same remote job"); }
        }
        log(&mut r, "queued", &format!("{} ticks", p.wait()?));
        if crash == "queued" { set(&mut r, "charged", charged(&remote)); keep(&r, &remote, &mut db)?; return Ok(J::Obj(r)); }
        tick += p.wait()?; set(&mut r, "tick", tick);
        log(&mut r, "running", "");
        if crash == "running" { set(&mut r, "charged", charged(&remote)); keep(&r, &remote, &mut db)?; return Ok(J::Obj(r)); }
        if p.j.b_or("fails", false) { if let Some(x) = remote.iter_mut().find(|x| x.0 == rid) { let mut f = fields(&x.1); set(&mut f, "charged", 0.0); set(&mut f, "failed", true); x.1 = J::Obj(f); } spent = charged(&remote); log(&mut r, "provider_failed", &format!("{} failed the job and refunded it", p.name)); continue; }
        let res = crate::call("run_circuit", &obj! {"circuit" => circ.to_json(), "shots" => shots, "seed" => me.u_max("seed", 1, u32::MAX as usize)?});
        match res { Err(e) => { log(&mut r, "failed", &e); } Ok(x) => { set(&mut r, "result", obj! {"counts" => x.get("counts").cloned(), "method" => x.get("method").cloned()}); tick += 1.0; set(&mut r, "tick", tick); log(&mut r, "done", if tick > deadline { "after the deadline" } else { "" }); } }
        set(&mut r, "charged", charged(&remote));
        set(&mut r, "simulated_provider", true);
        keep(&r, &remote, &mut db)?;
        return Ok(J::Obj(r));
    }
    log(&mut r, "failed", "every suitable provider failed, or the deadline or budget would be missed");
    set(&mut r, "charged", charged(&remote));
    keep(&r, &remote, &mut db)?;
    Ok(J::Obj(r))
}
/// Run one exported job on several backends and compare the outcomes.
fn job_portability(a: &J) -> R {
    let circ = crate::ops_sim::circuit_of(a)?;
    let shots = a.u_max("shots", 4000, 50_000)?.max(100);
    let mut names: Vec<String> = a.get("methods").and_then(J::as_arr).map(|v| v.iter().filter_map(J::as_str).map(String::from).collect()).unwrap_or_default();
    let bundle = obj! {"circuit" => circ.to_json(), "shots" => shots, "seed" => a.u_max("seed", 1, u32::MAX as usize)?};
    if names.is_empty() { names = ["statevector", "sparse", "mps", "stabilizer", "density"].iter().filter(|m| crate::call("plan_method", &obj! {"circuit" => circ.to_json(), "method" => **m}).is_ok_and(|r| r.b_or("accepted", false))).map(|s| s.to_string()).collect(); }
    if names.len() < 2 { return Err("fewer than two backends can run this circuit".into()); }
    let mut runs: Vec<(String, BTreeMap<String, usize>)> = vec![];
    for (i, m) in names.iter().enumerate() { let mut rng = Rng::new(bundle.u_max("seed", 1, u32::MAX as usize)? as u64 + i as u64); runs.push((m.clone(), crate::assurance::execute(&circ, m, shots, &mut rng)?.0)); }
    let mut rows = vec![];
    let mut worst: f64 = 0.0;
    for (m, c) in &runs[1..] { let keys: std::collections::BTreeSet<&String> = c.keys().chain(runs[0].1.keys()).collect(); let (n1, n2) = (c.values().sum::<usize>() as f64, runs[0].1.values().sum::<usize>() as f64); let tv = keys.iter().map(|k| (*c.get(*k).unwrap_or(&0) as f64 / n1 - *runs[0].1.get(*k).unwrap_or(&0) as f64 / n2).abs()).sum::<f64>() / 2.0; let allowed = 2.0 * (keys.len() as f64 / shots as f64).sqrt(); worst = worst.max(tv / allowed); rows.push(obj! {"backend" => m.as_str(), "distance_to_first" => tv, "allowed_by_sampling" => allowed}); }
    Ok(obj! {"bundle" => bundle.clone(), "bundle_sha256" => sha256(canonical(&bundle).as_bytes()), "backends" => names, "comparisons" => J::Arr(rows), "portable" => worst <= 1.0})
}

// ── secrets, approvals, value, retention, telemetry ─────────────────────────
fn unhex(s: &str) -> Vec<u8> { (0..s.len() / 2).filter_map(|i| u8::from_str_radix(s.get(2 * i..2 * i + 2)?, 16).ok()).collect() }
fn hexs(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }
/// PBKDF2-HMAC-SHA256, one 32-byte block.
pub fn pbkdf2(pass: &[u8], salt: &[u8], rounds: usize) -> Vec<u8> { let mut s = salt.to_vec(); s.extend([0, 0, 0, 1]); let mut u = unhex(&hmac(pass, &s)); let mut t = u.clone(); for _ in 1..rounds { u = unhex(&hmac(pass, &u)); for (a, b) in t.iter_mut().zip(&u) { *a ^= b; } } t }
fn seal(key: &[u8], nonce: &[u8], data: &[u8]) -> Vec<u8> { data.chunks(32).enumerate().flat_map(|(i, c)| { let mut m = b"enc".to_vec(); m.extend(nonce); m.extend((i as u64).to_be_bytes()); let k = unhex(&hmac(key, &m)); c.iter().zip(k).map(|(a, b)| a ^ b).collect::<Vec<_>>() }).collect() }
/// Encrypted named secrets. Values never appear in an answer; workflows hold only the name.
fn secrets_vault(a: &J) -> R {
    let pass = match a.get("passphrase").and_then(J::as_str) { Some(p) => p.to_string(), None => std::env::var("SQV_VAULT_KEY").map_err(|_| "set SQV_VAULT_KEY (or pass 'passphrase')")? };
    if pass.len() < 12 { return Err("the passphrase needs at least 12 characters".into()); }
    let mut db = load(a, "vault.json")?;
    let rounds = a.u_max("rounds", 20_000, 1_000_000)?.max(1000);
    let open = |rec: &J| -> R<Vec<u8>> { let v = rec.arr("versions")?.last().cloned().ok_or("the secret has no value")?; let k = pbkdf2(pass.as_bytes(), &unhex(v.s("salt")?), v.u_max("rounds", 0, 1_000_000)?.max(1)); let data = unhex(v.s("data")?); if hmac(&k, format!("mac{}{}", v.s("salt")?, v.s("data")?).as_bytes()) != v.s("tag")? { return Err("wrong passphrase, or the vault was changed".into()); } Ok(seal(&k, &unhex(v.s("salt")?), &data)) };
    let name = a.s_or("name", "").to_string();
    let find = |db: &Db| db.iter().position(|x| x.0 == name).ok_or_else(|| format!("no secret '{name}'"));
    match a.s_or("action", "list") {
        "list" => Ok(obj! {"secrets" => J::Arr(db.iter().map(|(k, v)| obj! {"name" => k.as_str(), "version" => v.arr("versions").map_or(0, <[_]>::len), "changed" => v.get("changed").cloned()}).collect())}),
        "set" | "rotate" => {
            let v = a.s("value")?;
            if name.is_empty() || v.is_empty() || v.len() > 4000 { return Err("a secret has a name and 1 to 4000 characters".into()); }
            let old = db.iter().find(|x| x.0 == name).map(|x| x.1.clone());
            if let Some(o) = &old { open(o)?; }
            let salt = sha256(format!("{:?}|{:?}|{name}|{}", std::time::SystemTime::now(), std::thread::current().id(), std::process::id()).as_bytes())[..32].to_string();
            let k = pbkdf2(pass.as_bytes(), &unhex(&salt), rounds);
            let data = hexs(&seal(&k, &unhex(&salt), v.as_bytes()));
            let tag = hmac(&k, format!("mac{salt}{data}").as_bytes());
            // the previous value is dropped on rotation, only its number is kept
            let n = old.as_ref().and_then(|o| o.f_or("count", 0.0).ok()).unwrap_or(0.0) + 1.0;
            db.retain(|x| x.0 != name);
            let label = name.clone(); db.push((label, obj! {"versions" => J::Arr(vec![obj! {"salt" => salt, "rounds" => rounds, "data" => data, "tag" => tag}]), "count" => n, "changed" => now() as f64}));
            save(a, "vault.json", &db)?;
            let reference = format!("secret://{name}"); Ok(obj! {"name" => name, "version" => n, "reference" => reference})
        }
        "sign" => { let i = find(&db)?; let s = open(&db[i].1)?; Ok(obj! {"reference" => format!("secret://{name}"), "version" => db[i].1.f_or("count", 0.0)?, "signature" => hmac(&s, a.s("message")?.as_bytes())}) }
        "delete" => { let i = find(&db)?; db.remove(i); save(a, "vault.json", &db)?; Ok(obj! {"deleted" => name}) }
        o => Err(format!("unknown action '{o}'; use list, set, rotate, sign or delete. Reading a value back is not offered.")),
    }
}
fn approval_inbox(a: &J) -> R {
    let mut db = load(a, "approvals.json")?;
    let t = clock(a)?;
    match a.s_or("action", "list") {
        "list" => Ok(obj! {"requests" => J::Arr(db.iter().map(|(k, v)| { let mut f = fields(v); set(&mut f, "id", k.as_str()); J::Obj(f) }).collect()), "waiting" => db.iter().filter(|x| x.1.s_or("state", "") == "waiting").count()}),
        "request" => { let kind = a.s("kind")?; let p = a.get("payload").cloned().ok_or("'payload' is the exact change to approve")?; let risk = a.s_or("risk", "normal"); if !["low", "normal", "high"].contains(&risk) { return Err("'risk' is low, normal or high".into()); } if risk == "high" && a.get("review").and_then(J::as_obj).is_none_or(|r| !["intended_use", "limits", "test_results"].iter().all(|k| r.iter().any(|x| x.0 == *k && x.1.as_str().is_some_and(|s| s.trim().len() > 3)))) { return Err("a high-risk change needs a documented review with intended_use, limits and test_results".into()); } let id = format!("ap-{}", db.len() + 1); db.push((id.clone(), obj! {"kind" => kind, "requested_by" => a.s("by")?, "risk" => risk, "payload_sha256" => sha256(canonical(&p).as_bytes()), "payload" => p, "review" => a.get("review").cloned(), "state" => "waiting", "expires" => t + a.f_or("valid_hours", 72.0)? * 3600.0, "decisions" => J::Arr(vec![])})); save(a, "approvals.json", &db)?; Ok(obj! {"id" => id, "state" => "waiting"}) }
        d @ ("approve" | "reject") => { let id = a.s("id")?; let by = a.s("by")?; let e = db.iter_mut().find(|x| x.0 == id).ok_or("no such request")?; if e.1.s_or("state", "") != "waiting" { return Err(format!("the request is already {}", e.1.s_or("state", ""))); } if t > e.1.f_or("expires", 0.0)? { return Err("the request has expired".into()); } if by == e.1.s_or("requested_by", "") { return Err("the requester cannot decide their own request".into()); } let mut f = fields(&e.1); let mut ds = e.1.arr("decisions")?.to_vec(); if ds.iter().any(|x| x.s_or("by", "") == by) { return Err("this person already decided".into()); } ds.push(obj! {"by" => by, "decision" => d, "time" => t, "note" => a.s_or("note", "")}); let need = if e.1.s_or("risk", "") == "high" { 2 } else { 1 }; let state = if d == "reject" { "rejected" } else if ds.len() >= need { "approved" } else { "waiting" }; set(&mut f, "decisions", J::Arr(ds)); set(&mut f, "state", state); e.1 = J::Obj(f); save(a, "approvals.json", &db)?; Ok(obj! {"id" => id, "state" => state, "approvals_needed" => need}) }
        // a write is released once, and only for exactly the payload that was approved
        "release" => { let id = a.s("id")?; let p = a.get("payload").ok_or("'payload' is required")?; let e = db.iter_mut().find(|x| x.0 == id).ok_or("no such request")?; let st = e.1.s_or("state", "").to_string(); let why = if st != "approved" { Some(format!("the request is {st}")) } else if t > e.1.f_or("expires", 0.0)? { Some("the approval has expired".into()) } else if sha256(canonical(p).as_bytes()) != e.1.s_or("payload_sha256", "") { Some("the payload differs from what was approved".into()) } else { None }; if let Some(w) = why { return Ok(obj! {"released" => false, "reason" => w}); } let mut f = fields(&e.1); set(&mut f, "state", "released"); e.1 = J::Obj(f); save(a, "approvals.json", &db)?; Ok(obj! {"released" => true}) }
        o => Err(format!("unknown action '{o}'")),
    }
}
/// Forecast and realised value are kept apart; a realised entry needs evidence.
fn value_ledger(a: &J) -> R {
    let mut db = load(a, "value.json")?;
    if a.s_or("action", "report") == "add" {
        let kind = a.s("type")?;
        if kind != "forecast" && kind != "realized" { return Err("'type' is forecast or realized".into()); }
        if kind == "realized" && a.get("evidence").and_then(J::as_str).is_none_or(|e| e.trim().len() < 5) { return Err("a realised amount needs 'evidence', such as an invoice or report number".into()); }
        let id = format!("v{}", db.len() + 1);
        db.push((id.clone(), obj! {"project" => a.s("project")?, "type" => kind, "amount" => a.f("amount")?, "cost" => a.f_or("cost", 0.0)?, "period" => a.s("period")?, "evidence" => a.get("evidence").cloned(), "recorded" => now() as f64}));
        save(a, "value.json", &db)?;
        return Ok(obj! {"id" => id});
    }
    let mut p: BTreeMap<String, [f64; 3]> = BTreeMap::new();
    for (_, v) in &db { let e = p.entry(v.s("project")?.into()).or_default(); let i = usize::from(v.s("type")? == "realized"); e[i] += v.f("amount")?; e[2] += v.f_or("cost", 0.0)?; }
    Ok(obj! {"projects" => J::Arr(p.iter().map(|(k, v)| obj! {"project" => k.as_str(), "forecast_value" => v[0], "realized_value" => v[1], "cost" => v[2], "realized_net" => v[1] - v[2], "realized_share_of_forecast" => (v[0] > 0.0).then(|| v[1] / v[0])}).collect()), "forecast_total" => p.values().map(|v| v[0]).sum::<f64>(), "realized_total" => p.values().map(|v| v[1]).sum::<f64>(), "note" => "the two totals are never added together"})
}
/// List, export, expire or erase what is stored for one tenant.
fn tenant_admin(a: &J) -> R {
    if !a.has("tenant") { return Err("'tenant' is required".into()); }
    let dir = space(a)?;
    let mut files = vec![];
    fn walk(d: &std::path::Path, out: &mut Vec<std::path::PathBuf>) { for e in std::fs::read_dir(d).into_iter().flatten().flatten() { let p = e.path(); if e.file_type().is_ok_and(|t| t.is_dir()) { walk(&p, out); } else { out.push(p); } } }
    walk(&dir, &mut files);
    files.sort();
    let name = |p: &std::path::Path| p.strip_prefix(&dir).unwrap_or(p).to_string_lossy().replace('\\', "/");
    let exp = load(a, "experiments.json")?;
    let arts = |v: &Db| -> Vec<String> { v.iter().filter_map(|x| x.1.get("artifact").and_then(J::as_str).map(String::from)).collect() };
    // an artifact may be shared; it goes only when no other tenant still refers to it
    let others = || -> Vec<String> { let mut v = vec![]; for e in std::fs::read_dir(dir.parent().unwrap_or(&dir)).into_iter().flatten().flatten() { if e.path() != dir { if let Some(J::Obj(o)) = std::fs::read_to_string(e.path().join("experiments.json")).ok().and_then(|s| J::parse(&s).ok()) { v.extend(arts(&o)); } } } v };
    let drop_art = |ids: Vec<String>, keep: &[String]| -> usize { let o = others(); let mut n = 0; for i in ids { if !o.contains(&i) && !keep.contains(&i) && i.len() == 64 && i.bytes().all(|b| b.is_ascii_hexdigit()) && std::fs::remove_file(crate::matrix::store_dir().join(&i)).is_ok() { n += 1; } } n };
    match a.s_or("action", "list") {
        "list" => Ok(obj! {"files" => J::Arr(files.iter().map(|p| obj! {"name" => name(p), "bytes" => std::fs::metadata(p).map_or(0, |m| m.len()) as f64}).collect()), "derived_artifacts" => exp.len()}),
        "expire" => { let days = a.f("retention_days")?; if days < 0.0 { return Err("'retention_days' is zero or more".into()); } let limit = clock(a)? - days * 86400.0; let (old, new): (Db, Db) = exp.into_iter().partition(|x| x.1.f_or("created", 0.0).unwrap_or(0.0) < limit); let n = drop_art(arts(&old), &arts(&new)); if !old.is_empty() { save(a, "experiments.json", &new)?; } Ok(obj! {"expired_records" => old.len(), "erased_artifacts" => n, "kept_records" => new.len()}) }
        "erase" => { if a.s_or("confirm", "") != a.s("tenant")? { return Err("repeat the tenant's name in 'confirm' to erase everything stored for it".into()); } let n = drop_art(arts(&exp), &[]); std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?; Ok(obj! {"erased_files" => files.len(), "erased_artifacts" => n}) }
        o => Err(format!("unknown action '{o}'; use list, expire or erase")),
    }
}
/// Off unless switched on; stores step names and counts on this computer and nothing else.
fn telemetry(a: &J) -> R {
    let steps = ["opened", "sample_run", "own_data", "first_verified_result", "shared"];
    let mut db = load(a, "telemetry.json")?;
    let on = db.iter().any(|x| x.0 == "enabled" && x.1 == J::from(true));
    match a.s_or("action", "status") {
        "enable" => { set(&mut db, "enabled", true); save(a, "telemetry.json", &db)?; }
        "disable" => { db = vec![("enabled".into(), J::from(false))]; save(a, "telemetry.json", &db)?; }
        "record" => { let s = a.s("step")?; if !steps.contains(&s) { return Err(format!("steps are {}", steps.join(", "))); } let extra: Vec<&String> = a.as_obj().unwrap_or(&[]).iter().map(|x| &x.0).filter(|k| !["action", "step", "tenant"].contains(&k.as_str())).collect(); if !extra.is_empty() { return Err(format!("telemetry takes a step name only; '{}' was not stored", extra[0])); } if !on { return Ok(obj! {"recorded" => false, "enabled" => false}); } let n = db.iter().find(|x| x.0 == s).and_then(|x| x.1.as_f64()).unwrap_or(0.0); set(&mut db, s, n + 1.0); save(a, "telemetry.json", &db)?; return Ok(obj! {"recorded" => true, "enabled" => true}); }
        "status" => {}
        o => return Err(format!("unknown action '{o}'")),
    }
    let v: Vec<f64> = steps.iter().map(|s| db.iter().find(|x| x.0 == *s).and_then(|x| x.1.as_f64()).unwrap_or(0.0)).collect();
    Ok(obj! {"enabled" => db.iter().any(|x| x.0 == "enabled" && x.1 == J::from(true)), "funnel" => J::Arr(steps.iter().zip(&v).map(|(s, n)| obj! {"step" => *s, "count" => *n, "share_of_opened" => (v[0] > 0.0).then(|| n / v[0])}).collect()), "stored_fields" => "step names and counts", "sent_anywhere" => false})
}

const BELL: &str = r#"{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}"#;
pub const OPS: &[Op] = &[
    Op { name: "diagram_file", group: "Interop", summary: "Circuit picture as an SVG, PNG or PDF file", run: diagram_file, ids: "CMP-130", partial: "", example: r#"{"format":"pdf","circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "pilot_brief", group: "Industry", summary: "Check that a pilot brief can be judged, and ask for what is missing", run: pilot_brief, ids: "REV-001", partial: "", example: r#"{"brief":{"problem":"Route 12 vans","owner":"Fleet","baseline":"manual plan","metric":"km per day","target":900,"data":"orders 2026","constraints":"driver hours","budget":10000,"deadline":"2027-03-31"}}"# },
    Op { name: "problem_draft", group: "Industry", summary: "Draft a selection model from plain sentences, with assumptions and contradictions", run: problem_draft, ids: "REV-003", partial: "", example: r#"{"text":"Maximize the total return. Alpha costs 40 and returns 70. Beta costs 30 and returns 50. Gamma costs 20 and returns 25. The budget is 60. Choose at most 2 projects. Alpha does not go with Gamma."}"# },
    Op { name: "experiment", group: "Governance", summary: "Track runs with arguments, seeds and artifacts, and replay them", run: experiment, ids: "V2-159 QML-052", partial: "", example: r#"{"action":"list","tenant":"example"}"# },
    Op { name: "provider_job", group: "Governance", summary: "Provider-neutral job lifecycle on mock providers: quotes, limits, failover, resume, cancel", run: provider_job,
        ids: "V2-155 V2-156 COM-007 GL-028 GL-029 GL-030 REV-012 REV-013 REV-022 REV-026", partial: "", example: r#"{"action":"list","tenant":"example"}"# },
    Op { name: "job_portability", group: "Execution", summary: "Replay one job bundle on several backends and compare the outcomes", run: job_portability, ids: "REV-014 GL-105", partial: "", example: r#"{"shots":1000,"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]}}"# },
    Op { name: "secrets_vault", group: "Governance", summary: "Encrypted named secrets with rotation; values are never returned", run: secrets_vault, ids: "DATA-053 GL-081", partial: "", example: r#"{"action":"list","tenant":"example","passphrase":"example passphrase"}"# },
    Op { name: "approval_inbox", group: "Governance", summary: "Requests, four-eyes decisions and one-time release of exactly what was approved", run: approval_inbox, ids: "REV-010 COM-030", partial: "", example: r#"{"action":"list","tenant":"example"}"# },
    Op { name: "value_ledger", group: "Governance", summary: "Forecast and realised value, kept apart", run: value_ledger, ids: "REV-025", partial: "", example: r#"{"action":"report","tenant":"example"}"# },
    Op { name: "tenant_admin", group: "Governance", summary: "List, expire or erase one tenant's data and derived artifacts", run: tenant_admin, ids: "DATA-060 COM-026", partial: "", example: r#"{"action":"list","tenant":"example"}"# },
    Op { name: "telemetry", group: "Governance", summary: "Opt-in local onboarding counts without payloads", run: telemetry, ids: "REV-032 GL-099", partial: "", example: r#"{"action":"status","tenant":"example"}"# },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::run_example as ex;
    fn call(o: &str, a: &str) -> J { crate::call(o, &J::parse(a).unwrap()).unwrap_or_else(|e| panic!("{o}: {e}")) }
    fn err(o: &str, a: &str) -> String { crate::call(o, &J::parse(a).unwrap()).err().unwrap_or_else(|| panic!("{o} accepted {a}")) }
    fn at<'a>(j: &'a J, p: &str) -> &'a J { p.split('/').fold(j, |j, k| k.parse::<usize>().ok().and_then(|i| j.as_arr().and_then(|a| a.get(i))).or_else(|| j.get(k)).unwrap_or_else(|| panic!("no {k} in {j}"))) }
    fn tenant(n: &str) -> String { format!("{n}-{}", std::process::id()) }
    fn erase(t: &str) { call("tenant_admin", &format!(r#"{{"tenant":"{t}","action":"erase","confirm":"{t}"}}"#)); }
    #[test]
    fn diagram_file__matches_circuit_structure() {
        let c = r#"{"qubits":3,"clbits":1,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"ccx","qubits":[0,1,2]},{"gate":"rz","qubits":[2],"params":[0.3]},{"gate":"measure","qubits":[2],"clbits":[0]}]}"#;
        for f in ["svg", "pdf", "png"] {
            let r = call("diagram_file", &format!(r#"{{"format":"{f}","circuit":{c}}}"#));
            assert_eq!((r.f("gate_boxes").unwrap(), r.f("control_dots").unwrap(), r.f("targets").unwrap()), (3.0, 3.0, 2.0));
            let b = crate::engineering::base64(r.s("base64").unwrap()).unwrap();
            match f {
                "pdf" => { let t = String::from_utf8(b).unwrap(); assert!(t.starts_with("%PDF-1.4") && t.contains("(H) Tj") && t.contains("(RZ) Tj") && t.contains("(M) Tj")); let x: usize = t.split("startxref\n").nth(1).unwrap().lines().next().unwrap().parse().unwrap(); assert!(t[x..].starts_with("xref")); }
                "png" => {
                    assert_eq!(&b[..8], b"\x89PNG\r\n\x1a\n");
                    let (w, h) = (u32::from_be_bytes(b[16..20].try_into().unwrap()) as usize, u32::from_be_bytes(b[20..24].try_into().unwrap()) as usize);
                    let len = u32::from_be_bytes(b[33..37].try_into().unwrap()) as usize;
                    let raw = crate::engineering::inflate(&b[43..41 + len - 4], 1 << 24).unwrap();
                    assert_eq!(raw.len(), h * (w + 1));
                    let px = |x: usize, y: usize| raw[2 * y * (w + 1) + 1 + 2 * x];
                    // first column: a box on q0; second: a filled dot on q0 and an open target on q1
                    assert!(px(44, 15) == 240 && px(116, 25) == 50 && px(122, 70) == 255 && px(60, 105) == 90 && px(5, 100) == 255);
                }
                _ => assert!(b.starts_with(b"<svg")),
            }
        }
        err("diagram_file", &format!(r#"{{"format":"gif","circuit":{BELL}}}"#));
    }
    #[test]
    fn pilot_brief__incomplete_is_rejected() {
        let r = ex("pilot_brief");
        assert!(!r.b_or("accepted", true) && at(&r, "missing/0/field").as_str() == Some("stop_rule"));
        let full = |t: &str| call("pilot_brief", &format!(r#"{{"brief":{{"problem":"Route vans","owner":"Fleet","baseline":"manual","metric":"km","target":{t},"data":"orders","constraints":"hours","budget":10,"deadline":"2027-03-31","stop_rule":"no gain after 6 weeks"}}}}"#));
        assert!(full("900").b_or("accepted", false) && !full(r#""better""#).b_or("accepted", true) && !full(r#""TBD""#).b_or("accepted", true));
    }
    #[test]
    fn problem_draft__contradictions_and_assumptions() {
        let r = ex("problem_draft");
        assert!(r.b_or("ready", false) && at(&r, "check_solution/objective").as_f64() == Some(75.0), "{r}");
        assert_eq!(at(&r, "check_solution/chosen").to_string(), r#"["Beta","Gamma"]"#);
        assert!(!r.arr("assumptions").unwrap().is_empty());
        let base = "Alpha costs 40 and returns 70. Beta costs 30 and returns 50. ";
        for t in ["Choose at least 3 projects.", "Choose at least 2 projects. Choose at most 1 project.", "Choose at least 2 projects. The budget is 50.", "Maximize the return. Minimize the return.", "The budget is 35. Return at least 60."] { assert!(err("problem_draft", &format!(r#"{{"text":"{base}{t}"}}"#)).contains("contradiction"), "{t}"); }
        let v = call("problem_draft", &format!(r#"{{"text":"{base}Please be fair to everyone."}}"#));
        assert!(!v.b_or("ready", true) && at(&v, "not_understood/0").as_str() == Some("Please be fair to everyone"));
    }
    #[test]
    fn experiment__replay_and_artifacts() {
        let t = tenant("exp");
        let e = call("experiment", &format!(r#"{{"tenant":"{t}","action":"run","function":"sample","tags":["bell"],"arguments":{{"circuit":{BELL},"shots":100,"seed":5}}}}"#));
        let id = e.s("id").unwrap().to_string();
        let go = |x: &str| call("experiment", &format!(r#"{{"tenant":"{t}","action":"{x}","id":"{id}","ids":["{id}"],"tag":"bell"}}"#));
        assert!(go("replay").b_or("identical", false) && go("artifact").b_or("intact", false));
        assert_eq!(at(&go("compare"), "runs/0/seed").as_f64(), Some(5.0));
        assert_eq!(go("list").arr("runs").unwrap().len(), 1);
        erase(&t);
        assert_eq!(call("experiment", &format!(r#"{{"tenant":"{t}"}}"#)).arr("runs").unwrap().len(), 0);
        erase(&t);
    }
    #[test]
    fn provider_job__states_limits_failover_and_billing() {
        let t = tenant("job");
        let go = |key: &str, rest: &str| call("provider_job", &format!(r#"{{"tenant":"{t}","key":"{key}","circuit":{BELL},"shots":100,{rest}}}"#));
        let states = |r: &J| r.arr("history").unwrap().iter().map(|x| x.s("state").unwrap().to_string()).collect::<Vec<_>>();
        let p = |name: &str, price: f64, extra: &str| format!(r#"{{"name":"{name}","qubits":5,"price_per_shot":{price},"queue_ticks":3{extra}}}"#);
        let ok = go("a", &format!(r#""budget":10,"providers":[{},{}]"#, p("dear", 0.05, ""), p("cheap", 0.01, "")));
        assert_eq!(states(&ok), ["created", "validated", "submitted", "queued", "running", "done"]);
        assert!(ok.s("provider").unwrap() == "cheap" && ok.f("charged").unwrap() == 1.0 && at(&ok, "result/counts").as_obj().unwrap().len() == 2);
        // a finished job is not run or charged again
        assert_eq!(go("a", r#""budget":10,"providers":[]"#).f("charged").unwrap(), 1.0);
        assert!(err("provider_job", &format!(r#"{{"tenant":"{t}","key":"a","circuit":{{"qubits":1,"ops":[]}},"providers":[]}}"#)).contains("different circuit"));
        // limits are checked before anything is submitted
        for (k, x) in [("b", format!(r#""budget":0.5,"providers":[{}]"#, p("x", 0.01, ""))), ("c", format!(r#""budget":9,"deadline_ticks":3,"providers":[{}]"#, p("x", 0.01, ""))), ("d", r#""budget":9,"providers":[{"name":"x","qubits":1}]"#.to_string()), ("d2", format!(r#""budget":9,"providers":[{}]"#, p("x", 0.0, r#","gates":["rz"]"#)))] { let r = go(k, &x); assert!(r.s("state").unwrap() == "refused" && r.f("charged").unwrap() == 0.0 && r.arr("excluded").unwrap().len() == 1 && r.get("remote_id").is_none(), "{r}"); }
        // outage, failure with refund, lost reply: one result, one charge
        let r = go("e", &format!(r#""budget":9,"providers":[{},{},{}]"#, p("down", 0.01, r#","outage":true"#), p("bad", 0.02, r#","fails":true"#), p("good", 0.03, r#","reply_lost":true"#)));
        assert!(r.s("state").unwrap() == "done" && r.s("provider").unwrap() == "good" && r.f("charged").unwrap() == 3.0, "{r}");
        assert_eq!(states(&r).iter().filter(|s| *s == "done").count(), 1);
        let none = go("f", &format!(r#""budget":9,"failover":false,"providers":[{},{}]"#, p("bad", 0.01, r#","fails":true"#), p("good", 0.03, "")));
        assert!(none.s("state").unwrap() == "failed" && none.f("charged").unwrap() == 0.0);
        // interrupted at every point, then resumed: still one charge
        for (i, s) in ["submitted", "queued", "running"].iter().enumerate() {
            let k = format!("g{i}");
            let r = go(&k, &format!(r#""budget":9,"crash_after":"{s}","providers":[{}]"#, p("x", 0.02, "")));
            assert!(r.s("state").unwrap() == *s && r.get("result").is_none());
            let r = call("provider_job", &format!(r#"{{"tenant":"{t}","key":"{k}","action":"resume"}}"#));
            assert!(r.s("state").unwrap() == "done" && r.f("charged").unwrap() == 2.0);
        }
        // approval above a threshold, then cancellation before and during the run
        let r = go("h", &format!(r#""budget":9,"approval_above":1,"providers":[{}]"#, p("x", 0.02, "")));
        assert!(r.s("state").unwrap() == "awaiting_approval" && r.get("remote_id").is_none());
        assert_eq!(call("provider_job", &format!(r#"{{"tenant":"{t}","key":"h","action":"resume","approved_by":"lead"}}"#)).s("state").unwrap(), "done");
        assert!(err("provider_job", &format!(r#"{{"tenant":"{t}","key":"h","action":"cancel"}}"#)).contains("done"));
        for (k, s, owe) in [("i", "queued", 0.0), ("j", "running", 1.0)] { go(k, &format!(r#""budget":9,"crash_after":"{s}","providers":[{}]"#, p("x", 0.02, ""))); let r = call("provider_job", &format!(r#"{{"tenant":"{t}","key":"{k}","action":"cancel"}}"#)); assert!(r.s("state").unwrap() == "cancelled" && r.f("charged").unwrap() == owe && r.f("refund").unwrap() == 2.0 - owe); }
        // local provider without a price runs with no budget at all
        assert_eq!(go("k", &format!(r#""providers":[{}]"#, p("local", 0.0, ""))).f("charged").unwrap(), 0.0);
        erase(&t);
    }
    #[test]
    fn job_portability__two_backends_agree() { let r = ex("job_portability"); assert!(r.b_or("portable", false) && r.arr("backends").unwrap().len() >= 4, "{r}"); }
    #[test]
    fn secrets_vault__rotation_and_no_disclosure() {
        assert_eq!(hexs(&pbkdf2(b"password", b"salt", 2)), "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43");
        let t = tenant("vault");
        let go = |pass: &str, rest: &str| crate::call("secrets_vault", &J::parse(&format!(r#"{{"tenant":"{t}","passphrase":"{pass}","rounds":1000,"name":"api",{rest}}}"#)).unwrap());
        let p = "correct horse battery";
        go(p, r#""action":"set","value":"first-key-123""#).unwrap();
        // the workflow only ever names the secret
        let step = r#""action":"sign","message":"hello""#;
        let one = go(p, step).unwrap();
        assert_eq!(one.s("signature").unwrap(), hmac(b"first-key-123", b"hello"));
        go(p, r#""action":"rotate","value":"second-key-456""#).unwrap();
        assert_eq!(go(p, step).unwrap().s("signature").unwrap(), hmac(b"second-key-456", b"hello"));
        assert!(go("another passphrase", step).is_err() && go("short", step).is_err() && go(p, r#""action":"get""#).is_err());
        let file = std::fs::read_to_string(space(&obj! {"tenant" => t.as_str()}).unwrap().join("vault.json")).unwrap();
        assert!(!file.contains("first-key") && !file.contains(&hexs(b"second-key-456")) && !go(p, r#""action":"list""#).unwrap().to_string().contains("second"));
        erase(&t);
    }
    #[test]
    fn approval_inbox__blocks_unapproved_changed_and_repeated_writes() {
        let t = tenant("inbox");
        let go = |x: &str| crate::call("approval_inbox", &J::parse(&format!(r#"{{"tenant":"{t}",{x}}}"#)).unwrap());
        go(r#""action":"request","kind":"writeback","by":"ana","payload":{"rows":3},"now":0"#).unwrap();
        let rel = |p: &str| go(&format!(r#""action":"release","id":"ap-1","payload":{p},"now":10"#)).unwrap().b_or("released", false);
        assert!(!rel(r#"{"rows":3}"#));
        assert!(go(r#""action":"approve","id":"ap-1","by":"ana","now":5"#).unwrap_err().contains("own"));
        go(r#""action":"approve","id":"ap-1","by":"ben","now":5"#).unwrap();
        assert!(!rel(r#"{"rows":4}"#) && rel(r#"{"rows":3}"#) && !rel(r#"{"rows":3}"#));
        let high = r#""action":"request","kind":"deploy model","by":"ana","risk":"high","payload":{"model":"m"},"now":0"#;
        assert!(go(high).unwrap_err().contains("review"));
        go(&format!(r#"{high},"review":{{"intended_use":"triage support","limits":"adults only","test_results":"auc 0.8 on 2026 data"}}"#)).unwrap();
        assert_eq!(go(r#""action":"approve","id":"ap-2","by":"ben","now":5"#).unwrap().s("state").unwrap(), "waiting");
        assert!(go(r#""action":"approve","id":"ap-2","by":"ben","now":5"#).is_err());
        assert_eq!(go(r#""action":"approve","id":"ap-2","by":"cam","now":5"#).unwrap().s("state").unwrap(), "approved");
        assert!(!go(r#""action":"release","id":"ap-2","payload":{"model":"m"},"now":1e9"#).unwrap().b_or("released", true));
        erase(&t);
    }
    #[test]
    fn value_ledger__forecast_is_not_realized() {
        let t = tenant("value");
        let add = |x: &str| crate::call("value_ledger", &J::parse(&format!(r#"{{"tenant":"{t}","action":"add","project":"vans","period":"2026-Q4",{x}}}"#)).unwrap());
        add(r#""type":"forecast","amount":1000"#).unwrap();
        assert!(add(r#""type":"realized","amount":200"#).is_err());
        add(r#""type":"realized","amount":200,"cost":50,"evidence":"invoice 118""#).unwrap();
        let r = call("value_ledger", &format!(r#"{{"tenant":"{t}"}}"#));
        assert_eq!((r.f("forecast_total").unwrap(), r.f("realized_total").unwrap(), at(&r, "projects/0/realized_net").as_f64()), (1000.0, 200.0, Some(150.0)));
        erase(&t);
    }
    #[test]
    fn tenant_admin__expiry_removes_records_and_derived_artifacts() {
        let (t, u) = (tenant("keep-a"), tenant("keep-b"));
        let run = |t: &str, m: f64| at(&call("experiment", &format!(r#"{{"tenant":"{t}","action":"run","function":"unit_convert","arguments":{{"values":[{m}],"from":"km","to":"m"}}}}"#)), "record/artifact").as_str().unwrap().to_string();
        let salt = f64::from(std::process::id()) + 0.25;
        let (shared, own) = (run(&t, salt), run(&t, salt + 1.0));
        assert_eq!(run(&u, salt), shared);
        let later = now() as f64 + 40.0 * 86400.0;
        assert_eq!(call("tenant_admin", &format!(r#"{{"tenant":"{t}","action":"expire","retention_days":60,"now":{later}}}"#)).f("expired_records").unwrap(), 0.0);
        let r = call("tenant_admin", &format!(r#"{{"tenant":"{t}","action":"expire","retention_days":30,"now":{later}}}"#));
        assert_eq!((r.f("expired_records").unwrap(), r.f("erased_artifacts").unwrap()), (2.0, 1.0));
        assert!(crate::matrix::store_get(&own).is_err() && crate::matrix::store_get(&shared).is_ok());
        assert!(err("tenant_admin", &format!(r#"{{"tenant":"{t}","action":"erase"}}"#)).contains("confirm"));
        erase(&t); erase(&u);
        assert!(crate::matrix::store_get(&shared).is_err());
    }
    #[test]
    fn telemetry__opt_in_without_payloads() {
        let t = tenant("tele");
        let go = |x: &str| crate::call("telemetry", &J::parse(&format!(r#"{{"tenant":"{t}",{x}}}"#)).unwrap());
        assert!(!go(r#""action":"record","step":"opened""#).unwrap().b_or("recorded", true));
        go(r#""action":"enable""#).unwrap();
        go(r#""action":"record","step":"opened""#).unwrap(); go(r#""action":"record","step":"opened""#).unwrap(); go(r#""action":"record","step":"sample_run""#).unwrap();
        assert!(go(r#""action":"record","step":"opened","email":"x""#).is_err());
        assert_eq!(at(&go(r#""action":"status""#).unwrap(), "funnel/1/share_of_opened").as_f64(), Some(0.5));
        let f = std::fs::read_to_string(space(&obj! {"tenant" => t.as_str()}).unwrap().join("telemetry.json")).unwrap();
        assert!(!f.contains("email"));
        assert!(!go(r#""action":"disable""#).unwrap().b_or("enabled", true));
        erase(&t);
    }
}
