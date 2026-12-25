# Git rules: how to avoid merge and commit trouble

## One-time setup
```sh
git config core.hooksPath .githooks
git config pull.rebase true
git config core.autocrlf false
```
`.gitattributes` stores every file byte for byte, so Windows does not rewrite line endings (the supply-chain
digest depends on the bytes).

## Every piece of work
```sh
git switch main
git pull --rebase
git switch -c feat/<short-name>        # one branch per step in the plan
# ... work ...
node scripts/validate.mjs
git add <the files you changed>        # never "git add -A" without reading "git status"
git commit -m "feat(area): what changed and why"
git pull --rebase origin main
git push -u origin feat/<short-name>   # then open a pull request and merge
```
Commit prefixes: `feat`, `fix`, `test`, `docs`, `refactor`, `chore`.

## Never
- `git push --force` to `main`, or `--no-verify`.
- Commit `data/`, `workspace/`, `jobs/`, `rust/target/`, `rust/bin/`, `.env`, any key.
- Two people or agents editing the same file on two branches at once.

## Generated files: do not merge by hand
`docs/SUPPLY_CHAIN.json`, `docs/SUPPLY_CHAIN.md`, `docs/SBOM.cdx.json`, `docs/counts.json`, `docs/ENGINE_API.md`,
`docs/RTM.json`, `docs/RTM.md`, `docs/COVERAGE.csv`, `docs/COVERAGE_SUMMARY.md`, `python/sqv_functions.py`,
the counts block in `README.md`, and `reports/*.xlsx`.

On a conflict in one of them, take either side and regenerate:
```sh
git checkout --theirs docs/SUPPLY_CHAIN.json
node scripts/project_files.mjs
node scripts/supply_chain.mjs
```

## Files most likely to conflict
`rust/src/lib.rs` (module list), `src/flow/catalog.js`, `public/app/main.js` (sidebar and routes),
`tests/run_all.js`, `scripts/status_notes.json`. Add one line, keep others' lines, pull before you push.

## Undo safely
`git restore <file>` (drops uncommitted edits to that file: check `git diff` first) or `git revert <commit>`.

## Validation rewrites some files
`validate.mjs` refreshes timestamps in a few `docs/*.json` and `*.md` reports. Commit them with your work only if
they belong to it; otherwise `git restore docs` (check `git status` first). Run it after `build_engine.mjs`: a fresh
clone has no `rust/bin`.
