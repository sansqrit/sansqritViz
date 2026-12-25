# Boilerplate

## Dependencies
- JavaScript: Node standard library only. `package.json` has no dependencies.
- Rust: **no crates**. `rust/Cargo.toml` `[dependencies]` stays empty; use `json.rs`, `num.rs`, `linalg.rs`.
- Python: the kernel and client use the standard library; NumPy, SciPy and pyarrow are optional, for tests and SDK calls.

## New Rust operation (in an existing module)
```rust
fn my_op(a: &J) -> R {
    let n = a.u_max("n", 4, 20)?;                 // default 4, refuse above 20
    Ok(obj! {"n" => n})
}
// add to this module's OPS list
Op { name: "my_op", group: "Platform", summary: "One line", ids: "ROW-001", partial: "", run: my_op,
    example: r#"{"n":3}"# },

// in the module's tests
/// rows: ROW-001
#[test]
fn my_op__refuses_too_large() {
    assert!(call("my_op", r#"{"n":99}"#).is_err());
}
```
A new module also needs `pub mod name;` and `name::OPS` in `registry()` in `rust/src/lib.rs`.
Use `partial:` for rows only partly covered. Then: `node scripts/build_engine.mjs`,
`node scripts/project_files.mjs`, `node scripts/coverage.mjs`, `node scripts/rtm.mjs`.
(`coverage.mjs` needs the catalog CSV: pass its path or set `SQV_CATALOG`. The CSV is not in this repository.)

## New flow block (`src/flow/blocks/output.js`, `data.js`, ...)
```js
{ id: 'my_block', name: 'My block', group: 'Rows', icon: 'filter', about: 'What it does, in one sentence.',
  shape: 'task', in: IN, out: OUT, params: [P.col('x', 'Column')],
  run: async (c) => {
    const t = c.in.in;                       // { columns, rows }
    if (!t.rows.length) throw new FlowError('The table has no rows');
    return { out: t };
  } }
```
Copy the shape from a neighbouring block; `src/flow/catalog.js` collects them.

## New page (`public/app/pages/mypage.js`, route `#/mypage`)
```js
import { h, btn, mount } from '../ui.js';

export default {
  async mount(el, ctx) {
    const body = h('div', { class: 'page-scroll' });
    el.append(h('div', { class: 'page-head' }, h('h1', 'My page')), body);
    mount(body, btn('Do it', { onClick: () => ctx.nav('home') }));
  },
};
```
Add `{ id: 'mypage', label: 'My page', icon: 'catalog' }` to the sidebar list in `public/app/main.js`.

## New JavaScript test
```js
import assert from 'node:assert/strict';
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, e.message); } }
await test('says what it proves', () => assert.equal(1 + 1, 2));
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
```
Add the file to `tests/run_all.js`.

## New server route
Add it in `src/server/api_v4.js` (or a new `api_*.js` it calls). Writes need the session token and same origin:
copy an existing POST handler. Add a test that a cross-origin request is refused.
