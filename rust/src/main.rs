//! `sqv-engine list` · `sqv-engine run <op> [json]` · `sqv-engine serve` (one JSON request per line).
use sqv_engine::json::J;
use sqv_engine::obj;
use std::io::{BufRead, Read, Write};

const MAX_REQUEST: usize = 16 * 1024 * 1024;

fn reply(id: J, r: Result<J, String>) -> J {
    match r {
        Ok(v) => obj! {"id" => id, "ok" => true, "result" => v},
        Err(e) => obj! {"id" => id, "ok" => false, "error" => e},
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("list") => println!("{}", sqv_engine::catalog()),
        Some("run") if args.len() > 1 => {
            let text = args.get(2).cloned().unwrap_or_else(|| {
                let mut s = String::new();
                let _ = std::io::stdin().take(MAX_REQUEST as u64).read_to_string(&mut s);
                s
            });
            match J::parse(if text.trim().is_empty() { "{}" } else { &text }).and_then(|a| sqv_engine::call(&args[1], &a)) {
                Ok(v) => println!("{v}"),
                Err(e) => { eprintln!("{e}"); std::process::exit(1); }
            }
        }
        Some("serve") => {
            std::panic::set_hook(Box::new(|_| {}));
            let stdout = std::io::stdout();
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() { continue; }
                let out = if line.len() > MAX_REQUEST { reply(J::Null, Err("request is too large".into())) } else {
                    match J::parse(&line) {
                        Ok(req) => {
                            let id = req.get("id").cloned().unwrap_or(J::Null);
                            let empty = J::Obj(vec![]);
                            reply(id, req.s("op").map(String::from).and_then(|op| sqv_engine::call(&op, req.get("args").unwrap_or(&empty))))
                        }
                        Err(e) => reply(J::Null, Err(e)),
                    }
                };
                let mut h = stdout.lock();
                if writeln!(h, "{out}").and_then(|_| h.flush()).is_err() { break; }
            }
        }
        _ => {
            eprintln!("usage: sqv-engine list | run <operation> [json] | serve");
            std::process::exit(2);
        }
    }
}
