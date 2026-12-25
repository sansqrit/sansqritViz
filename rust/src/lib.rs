//! Sansqrit native engine. Every operation declares the catalog rows it satisfies;
//! a row counts as implemented only while a test named `<operation>__...` passes.
#![allow(non_snake_case, clippy::needless_range_loop)]

#[cfg(test)]
mod claims;
pub mod json;
pub mod num;
pub mod circuit;
pub mod sim;
pub mod stab;
pub mod ops_sim;
pub mod qinfo;
pub mod compile;
pub mod matrix;
pub mod opt;
pub mod ft;
pub mod study;
pub mod mlbench;
pub mod passes;
pub mod workbench;
pub mod assurance;
pub mod industry;
pub mod chem;
pub mod formats;
pub mod symbolic;
pub mod script;
pub mod columnar;
pub mod engineering;
pub mod learning;
pub mod compiler;
pub mod network;
pub mod dynamics;
pub mod linalg;
pub mod repr;
pub mod qec;
pub mod platform;
pub mod data;
pub mod interop;
pub mod algo;
pub mod grad;
pub mod tn;
pub mod qir;
pub mod calib;
pub mod stats;
pub mod routing;
pub mod cachebench;
pub mod decompose;
pub mod report;
pub mod exactness;
pub mod library;

use json::{J, R};

#[global_allocator]
static HEAP: study::Counting = study::Counting;

pub struct Op {
    pub name: &'static str,
    pub group: &'static str,
    pub summary: &'static str,
    /// Catalog IDs whose acceptance this operation meets (space separated).
    pub ids: &'static str,
    /// Catalog IDs it only partly covers.
    pub partial: &'static str,
    pub example: &'static str,
    pub run: fn(&J) -> R,
}

pub fn registry() -> Vec<&'static Op> {
    [ops_sim::OPS, qinfo::OPS, compile::OPS, matrix::OPS, opt::OPS, algo::OPS, interop::OPS, data::OPS, platform::OPS, qec::OPS, repr::OPS, linalg::OPS, dynamics::OPS, network::OPS, compiler::OPS, learning::OPS, engineering::OPS, columnar::OPS, script::OPS, symbolic::OPS, formats::OPS, chem::OPS, industry::OPS, assurance::OPS, workbench::OPS, passes::OPS, mlbench::OPS, study::OPS, ft::OPS, grad::OPS, tn::OPS, qir::OPS, calib::OPS, stats::OPS, routing::OPS, cachebench::OPS, decompose::OPS, report::OPS, exactness::OPS, library::OPS].iter().flat_map(|m| m.iter()).collect()
}

/// Run one operation; a panic inside it is reported as an error, never as a result.
pub fn call(name: &str, args: &J) -> R {
    let op = registry().into_iter().find(|o| o.name == name).ok_or_else(|| format!("unknown operation '{name}'"))?;
    std::panic::catch_unwind(|| (op.run)(args)).unwrap_or_else(|e| {
        let msg = e.downcast_ref::<String>().cloned().or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
        Err(format!("internal error in {name}: {msg}"))
    })
}

pub fn run_example(name: &str) -> J {
    let op = registry().into_iter().find(|o| o.name == name).expect("operation exists");
    call(name, &J::parse(op.example).expect("example is valid JSON")).unwrap_or_else(|e| panic!("{name}: {e}"))
}

pub fn catalog() -> J {
    J::Arr(registry().iter().map(|o| obj! {
        "name" => o.name, "group" => o.group, "summary" => o.summary,
        "ids" => o.ids.split_whitespace().map(String::from).collect::<Vec<_>>(),
        "partial" => o.partial.split_whitespace().map(String::from).collect::<Vec<_>>(),
        "example" => J::parse(o.example).unwrap_or(J::Null)
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_example_runs() {
        for op in registry() {
            let args = J::parse(op.example).unwrap_or_else(|e| panic!("{}: {e}", op.name));
            call(op.name, &args).unwrap_or_else(|e| panic!("{}: {e}", op.name));
        }
    }
    #[test]
    fn operation_names_are_unique() {
        let mut n: Vec<_> = registry().iter().map(|o| o.name).collect();
        let len = n.len();
        n.sort_unstable();
        n.dedup();
        assert_eq!(n.len(), len);
    }
}
