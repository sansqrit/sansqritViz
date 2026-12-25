# Instructions for the Gemini model

You are continuing Sansqrit Visual. Follow this file exactly.

## Read only this, in this order (saves tokens)

1. This file.
2. `reports/Sansqrit_Gemini_Plan.xlsx`, sheet **Next steps**. Do the steps in number order, one at a time.
   If you cannot open .xlsx, read `docs/handoff/NEXT_STEPS.md` (the same list).
3. `README.md` "Architecture" and "Where everything is", only to locate files.
4. `docs/handoff/GIT_RULES.md` before your first commit.
5. `docs/handoff/TEMPLATES.md` when you add an operation, block, page or test.

Do not read all of `HANDOFF.md`, `docs/COVERAGE.csv`, `docs/RTM.json` or `rust/src` up front. Search for what you need.

## Rules that are not negotiable

1. No fake output, no silent fallback, no invented speed-up. Label approximate and emulated results.
2. Say what you did not test. "Implemented" means a test checks the row's **acceptance text**, not only that some test passes.
3. No npm packages, no Rust crates.
4. No real IBM or model-provider call, no paid service, no download without the owner saying yes.
5. Never print, log or commit a key or token. `data/`, `workspace/`, `jobs/` are never committed.
6. This repository is **public**. Check what you add.
7. Never edit generated files by hand (list in `docs/handoff/GIT_RULES.md`).

## Before EVERY push: validate everything

```sh
node scripts/build_engine.mjs
node scripts/validate.mjs
```

Push only when it ends with `VALIDATION PASSED`. Then also check by hand:

- [ ] Each row you marked implemented: read its acceptance text, then read the test. Does the test check that text?
- [ ] Every UI change: open the page in a browser, use it, check the console for errors.
- [ ] `git status` and `git diff --cached --stat` show only files you meant to change.
- [ ] Your report to the owner lists what was not checked.

If anything fails, do not push and do not weaken the test. Fix it, or report it.

## Setup on a new machine

```sh
git clone https://github.com/sansqrit/sansqritViz
cd sansqritViz
git config core.hooksPath .githooks      # validation then runs on every push
node scripts/build_engine.mjs
npm start
```

Environment variables: `SANSQRIT_SDK_SRC` (folder holding the `sansqrit` package; it is not in this repository),
`SANSQRIT_PYTHON` (a Python with NumPy and SciPy), `SQV_PYTHON`, `SQV_ENGINE`, `CARGO_TARGET_DIR`
(use a short path on Windows), `PORT`.

## Known traps

- Windows PowerShell 5.1 `Get-Content`/`Set-Content` damage UTF-8. Edit files with your editor or Node.
- Gates are upper case in the SDK (`c.H(0)`, `c.CNOT(0, 1)`); `e.nnz` is a property.
- After changing any file run `node scripts/supply_chain.mjs` (it records a digest of every file).
- A test name in Rust is `operation__what_it_proves`; coverage reads the `/// rows:` comment above it.
- Very long folder paths make one bridge check report NOT VERIFIED on Windows.
