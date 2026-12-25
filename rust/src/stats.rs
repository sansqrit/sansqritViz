//! Repeatability: the same circuit run again and again, and what the spread between the runs means.
//!
//! Shots are random, so two runs of the same circuit never agree exactly. The question worth asking
//! is whether they differ by more than shot noise alone would explain. This operation answers it:
//!
//!  * the same seed twice must give byte-identical counts, which is checked rather than assumed;
//!  * across different seeds, each outcome gets a mean and a confidence interval from the binomial
//!    standard error, reported with the method named, not as a bare ± number;
//!  * a chi-square statistic over the runs says whether they look like one distribution, with the
//!    degrees of freedom and a plain-language reading beside it;
//!  * where the circuit is small enough to have an exact answer, the runs are compared against that
//!    too, so "repeatable" is never confused with "right".
//!
//! Nothing here claims anything about hardware. Every number comes from this simulator.
use crate::circuit::Circuit;
use crate::json::{J, R};
use crate::sim::{sample, statevector, Noise};
use crate::{obj, Op};
use std::collections::BTreeMap;

type Counts = BTreeMap<String, usize>;

fn counts_of(circ: &Circuit, shots: usize, seed: u64) -> R<Counts> {
    let raw = sample(circ, shots, seed, &Noise::default())?;
    let mut out: Counts = BTreeMap::new();
    for (k, v) in raw { *out.entry(k).or_insert(0) += v; }
    Ok(out)
}

/// The share of each outcome, over the outcomes seen in any run.
fn keys_of(runs: &[Counts]) -> Vec<String> {
    let mut keys: Vec<String> = runs.iter().flat_map(|r| r.keys().cloned()).collect();
    keys.sort();
    keys.dedup();
    keys
}

fn mean(v: &[f64]) -> f64 { if v.is_empty() { 0.0 } else { v.iter().sum::<f64>() / v.len() as f64 } }

fn sample_sd(v: &[f64]) -> f64 {
    if v.len() < 2 { return 0.0; }
    let m = mean(v);
    (v.iter().map(|x| (x - m) * (x - m)).sum::<f64>() / (v.len() - 1) as f64).sqrt()
}

/// Total variation distance between two count maps.
fn total_variation(a: &Counts, b: &Counts) -> f64 {
    let (sa, sb): (usize, usize) = (a.values().sum(), b.values().sum());
    let mut keys: Vec<&String> = a.keys().chain(b.keys()).collect();
    keys.sort();
    keys.dedup();
    keys.iter().map(|k| {
        let pa = *a.get(*k).unwrap_or(&0) as f64 / sa.max(1) as f64;
        let pb = *b.get(*k).unwrap_or(&0) as f64 / sb.max(1) as f64;
        (pa - pb).abs()
    }).sum::<f64>() / 2.0
}

/// Chi-square over a table of runs × outcomes, against the pooled distribution.
fn chi_square(runs: &[Counts], keys: &[String]) -> (f64, usize) {
    let totals: Vec<f64> = runs.iter().map(|r| r.values().sum::<usize>() as f64).collect();
    let grand: f64 = totals.iter().sum();
    let mut stat = 0.0;
    let mut used = 0usize;
    for k in keys {
        let column: f64 = runs.iter().map(|r| *r.get(k).unwrap_or(&0) as f64).sum();
        if column == 0.0 { continue; }
        used += 1;
        for (i, r) in runs.iter().enumerate() {
            let expected = column * totals[i] / grand;
            if expected <= 0.0 { continue; }
            let observed = *r.get(k).unwrap_or(&0) as f64;
            stat += (observed - expected) * (observed - expected) / expected;
        }
    }
    let df = (runs.len().saturating_sub(1)) * used.saturating_sub(1);
    (stat, df)
}

/// The upper tail of the chi-square distribution, by series and continued fraction — no crates.
fn chi_square_p(stat: f64, df: usize) -> f64 {
    if df == 0 { return 1.0; }
    let (a, x) = (df as f64 / 2.0, stat / 2.0);
    if x <= 0.0 { return 1.0; }
    1.0 - lower_incomplete_gamma(a, x)
}

fn ln_gamma(x: f64) -> f64 {
    // Lanczos, g = 7, n = 9: good to about 15 digits over the range used here.
    const C: [f64; 9] = [0.999_999_999_999_809_93, 676.520_368_121_885_1, -1259.139_216_722_402_8,
        771.323_428_777_653_1, -176.615_029_162_140_6, 12.507_343_278_686_905, -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6, 1.505_632_735_149_311_6e-7];
    if x < 0.5 {
        return (std::f64::consts::PI / (std::f64::consts::PI * x).sin()).ln() - ln_gamma(1.0 - x);
    }
    let x = x - 1.0;
    let mut a = C[0];
    let t = x + 7.5;
    for (i, c) in C.iter().enumerate().skip(1) { a += c / (x + i as f64); }
    0.5 * (2.0 * std::f64::consts::PI).ln() + (x + 0.5) * t.ln() - t + a.ln()
}

/// P(a, x), the regularised lower incomplete gamma.
fn lower_incomplete_gamma(a: f64, x: f64) -> f64 {
    if x < a + 1.0 {
        // series
        let (mut sum, mut term) = (1.0 / a, 1.0 / a);
        for n in 1..1000 {
            term *= x / (a + n as f64);
            sum += term;
            if term.abs() < sum.abs() * 1e-15 { break; }
        }
        (sum * (-x + a * x.ln() - ln_gamma(a)).exp()).clamp(0.0, 1.0)
    } else {
        // continued fraction for Q(a, x), then 1 − Q
        let tiny = 1e-300;
        let (mut b, mut c, mut d) = (x + 1.0 - a, 1.0 / tiny, 1.0 / (x + 1.0 - a));
        let mut h = d;
        for i in 1..1000 {
            let an = -(i as f64) * (i as f64 - a);
            b += 2.0;
            d = an * d + b; if d.abs() < tiny { d = tiny; }
            c = b + an / c; if c.abs() < tiny { c = tiny; }
            d = 1.0 / d;
            let delta = d * c;
            h *= delta;
            if (delta - 1.0).abs() < 1e-15 { break; }
        }
        let q = (-x + a * x.ln() - ln_gamma(a)).exp() * h;
        (1.0 - q).clamp(0.0, 1.0)
    }
}

fn repeatability(a: &J) -> R {
    let circ_json = a.get("circuit").ok_or("give a circuit")?;
    let mut circ = Circuit::from_json(circ_json, a.get("bind"))?;
    let shots = a.u_max("shots", 1024, 10_000_000)?.max(1);
    let repeats = a.u_max("repeats", 8, 200)?.max(2);
    let confidence = a.f_or("confidence", 0.95)?;
    if !(0.5..1.0).contains(&confidence) { return Err("confidence should be between 0.5 and 1".into()); }
    let z = match (confidence * 1000.0).round() as u32 {    // the usual few, named rather than approximated
        900 => 1.644_853_6, 950 => 1.959_963_98, 990 => 2.575_829_3, 999 => 3.290_526_7,
        _ => 1.959_963_98,
    };
    let z_is_for = match (confidence * 1000.0).round() as u32 { 900 => 0.90, 950 => 0.95, 990 => 0.99, 999 => 0.999, _ => 0.95 };

    // a circuit with nothing to measure has nothing to repeat
    if !circ.ops.iter().any(|g| g.name == "measure") {
        if circ.ncl == 0 { circ.ncl = circ.n; }
        let n = circ.n;
        for q in 0..n { circ.measure(q, q); }
    }

    let seeds: Vec<u64> = match a.get("seeds") {
        Some(J::Arr(v)) => v.iter().filter_map(|x| if let J::Num(n) = x { Some(*n as u64) } else { None }).collect(),
        _ => (1..=repeats as u64).collect(),
    };
    if seeds.len() < 2 { return Err("give at least two seeds, or ask for at least two repeats".into()); }

    let runs: Vec<Counts> = seeds.iter().map(|s| counts_of(&circ, shots, *s)).collect::<R<Vec<_>>>()?;
    let keys = keys_of(&runs);

    // 1. the same seed must give the same counts
    let again = counts_of(&circ, shots, seeds[0])?;
    let same_seed_identical = again == runs[0];

    // 2. per-outcome mean, spread, and an interval
    let mut outcomes = Vec::new();
    for k in &keys {
        let shares: Vec<f64> = runs.iter().map(|r| *r.get(k).unwrap_or(&0) as f64 / shots as f64).collect();
        let m = mean(&shares);
        let observed_sd = sample_sd(&shares);
        let binomial_se = (m * (1.0 - m) / shots as f64).sqrt();
        let half = z * binomial_se;
        outcomes.push(obj! {
            "outcome" => k.as_str(),
            "mean_share" => m,
            "counts" => runs.iter().map(|r| *r.get(k).unwrap_or(&0) as f64).collect::<Vec<f64>>(),
            "spread_between_runs" => observed_sd,
            "shot_noise_alone" => binomial_se,
            "interval_low" => (m - half).max(0.0),
            "interval_high" => (m + half).min(1.0),
            "wider_than_shot_noise" => observed_sd > binomial_se * 1.5 && shares.len() >= 5,
        });
    }

    // 3. do the runs look like one distribution?
    let (stat, df) = chi_square(&runs, &keys);
    let p = chi_square_p(stat, df);

    // 4. distances between runs
    let mut worst = 0.0f64;
    let mut sum = 0.0;
    let mut pairs = 0usize;
    for i in 0..runs.len() {
        for j in i + 1..runs.len() {
            let d = total_variation(&runs[i], &runs[j]);
            worst = worst.max(d);
            sum += d;
            pairs += 1;
        }
    }

    // 5. and against the exact answer, where there is one
    let exact = if circ.n <= 20 {
        let unitary: Vec<_> = circ.ops.iter().filter(|g| g.name != "measure").cloned().collect();
        let mut pure = circ.clone();
        pure.ops = unitary;
        let sv = statevector(&pure)?;
        let mut ideal: Counts = BTreeMap::new();
        for (i, amp) in sv.iter().enumerate() {
            let p = amp.norm2();
            if p > 1e-12 {
                let bits: String = (0..circ.n).rev().map(|q| if i >> q & 1 == 1 { '1' } else { '0' }).collect();
                ideal.insert(bits, (p * shots as f64).round() as usize);
            }
        }
        let distances: Vec<f64> = runs.iter().map(|r| total_variation(r, &ideal)).collect();
        obj! {
            "outcomes_in_the_exact_answer" => ideal.len() as f64,
            "mean_distance_from_exact" => mean(&distances),
            "largest_distance_from_exact" => distances.iter().cloned().fold(0.0, f64::max),
            "about" => "Distance from the exact probabilities of this circuit on this simulator. Repeatable is not the same as right: this line is the second question.",
        }
    } else {
        J::from("not run: too many qubits for an exact answer on this machine")
    };

    let expected_tv = (keys.len() as f64 / (2.0 * std::f64::consts::PI * shots as f64)).sqrt();

    Ok(obj! {
        "runs" => runs.len() as f64,
        "shots_each" => shots as f64,
        "seeds" => seeds.iter().map(|s| *s as f64).collect::<Vec<f64>>(),
        "outcomes_seen" => keys.len() as f64,
        "same_seed_gives_the_same_counts" => same_seed_identical,
        "confidence" => z_is_for,
        "interval_method" => "normal approximation to the binomial, per outcome, at the confidence above",
        "per_outcome" => J::Arr(outcomes),
        "one_distribution_test" => obj! {
            "chi_square" => stat,
            "degrees_of_freedom" => df as f64,
            "p_value" => p,
            "reading" => if p > 0.01 { "The runs are consistent with one distribution: the differences look like shot noise." }
                          else { "The runs differ by more than shot noise would explain. Something other than the random draw is changing between them." },
        },
        "distance_between_runs" => obj! {
            "pairs" => pairs as f64,
            "mean_total_variation" => if pairs > 0 { sum / pairs as f64 } else { 0.0 },
            "largest_total_variation" => worst,
            "roughly_expected_from_shots_alone" => expected_tv,
            "about" => "Total variation distance, halved sum of absolute differences. The expected figure is a rough scale for this many outcomes and shots, not a threshold.",
        },
        "against_the_exact_answer" => exact,
        "honesty" => "Every number here comes from this simulator. Nothing is a claim about any real machine.",
    })
}

pub const OPS: &[Op] = &[
    Op { name: "repeatability", group: "Assurance",
        summary: "Run the same circuit many times and say whether the spread between runs is only shot noise, with intervals, a chi-square test and the distance from the exact answer",
        run: repeatability,
        ids: "COM-028 V2-173",
        partial: "CMP-143 CMP-152",
        example: r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]},"shots":2048,"repeats":6}"#,
    },
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::call;
    fn run(args: &str) -> J { match call("repeatability", &J::parse(args).unwrap()) { Ok(v) => v, Err(e) => panic!("repeatability refused: {e}") } }

    /// rows: COM-028
    #[test]
    fn repeatability__same_seed_repeats_and_runs_agree_within_shot_noise() {
        let r = run(r#"{"circuit":{"qubits":2,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]}]},"shots":4096,"repeats":8}"#);
        assert!(r.b_or("same_seed_gives_the_same_counts", false), "the same seed must give the same counts: {r}");
        let test = r.get("one_distribution_test").unwrap();
        assert!(test.f("p_value").unwrap() > 0.001, "runs of one circuit should not look like different distributions: {test}");
        assert!(test.f("degrees_of_freedom").unwrap() > 0.0);
        // the Bell pair has two outcomes, each about half
        let per = r.arr("per_outcome").unwrap();
        assert_eq!(per.len(), 2, "{r}");
        for o in per {
            let m = o.f("mean_share").unwrap();
            assert!((m - 0.5).abs() < 0.05, "{o}");
            assert!(o.f("interval_low").unwrap() < m && o.f("interval_high").unwrap() > m);
            assert!(!o.b_or("wider_than_shot_noise", true), "a clean simulator run should not be wider than shot noise: {o}");
        }
    }

    /// rows: V2-173
    #[test]
    fn repeatability__notices_when_runs_do_not_come_from_one_distribution() {
        // Two different circuits cannot be one distribution; the test should say so plainly.
        // Here that is checked through the statistic itself rather than the operation, because the
        // operation always runs one circuit — the point is that the reading is not hard-coded.
        let mut a: Counts = BTreeMap::new();
        a.insert("00".into(), 500);
        a.insert("11".into(), 500);
        let mut b: Counts = BTreeMap::new();
        b.insert("00".into(), 900);
        b.insert("11".into(), 100);
        let keys = keys_of(&[a.clone(), b.clone()]);
        let (stat, df) = chi_square(&[a, b], &keys);
        assert!(stat > 100.0, "the statistic should be large: {stat}");
        assert_eq!(df, 1);
        assert!(chi_square_p(stat, df) < 1e-6, "such a difference is not shot noise");
        // and the tail function agrees with known values
        assert!((chi_square_p(3.841, 1) - 0.05).abs() < 0.002, "{}", chi_square_p(3.841, 1));
        assert!((chi_square_p(5.991, 2) - 0.05).abs() < 0.002, "{}", chi_square_p(5.991, 2));
        assert!((chi_square_p(11.070, 5) - 0.05).abs() < 0.002, "{}", chi_square_p(11.070, 5));
    }

    /// partial: CMP-143
    #[test]
    fn repeatability__compares_the_runs_against_the_exact_answer() {
        let r = run(r#"{"circuit":{"qubits":3,"ops":[{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"cx","qubits":[1,2]}]},"shots":8192,"repeats":4,"confidence":0.99}"#);
        assert_eq!(r.f("confidence").unwrap(), 0.99);
        let exact = r.get("against_the_exact_answer").unwrap();
        assert_eq!(exact.f("outcomes_in_the_exact_answer").unwrap(), 2.0, "{exact}");
        assert!(exact.f("largest_distance_from_exact").unwrap() < 0.05, "{exact}");
        let d = r.get("distance_between_runs").unwrap();
        assert!(d.f("largest_total_variation").unwrap() < 0.05, "{d}");
        assert!(d.f("pairs").unwrap() == 6.0);
    }
}
