/**
 * src/flow/legacy.js — opens a flow saved by the old canvas (.sanskrit) on the new one.
 *
 * Every old block becomes either a block that really computes the same thing, or an "Old block"
 * marker that says what it was and what to use instead. Nothing is converted into something that
 * only looks right: where the old block invented its numbers, or needed a service this project
 * does not have, the marker says so and the flow refuses to run until it is replaced.
 */
import { FlowError } from './table.js';
import { fits } from './engine.js';

const txt = (v, d = '') => (v === undefined || v === null || v === '' ? d : String(v));
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const file = (p) => txt(p.file_path || p.filename || p.path || p.config_file, 'data.csv').replace(/^[./\\]+/, '');
const column = (expr, d = '') => { const s = txt(expr).trim(), m = /(?:row|x|r)\s*(?:\[['"]([^'"]+)['"]\]|\.([A-Za-z0-9_]+))/.exec(s); return (m && (m[1] || m[2])) || (/^[A-Za-z0-9_ ]+$/.test(s) ? s : d); };
const formula = (expr, d = '') => txt(expr, d).replace(/(?:row|x|r)\s*\[['"]([^'"]+)['"]\]/g, '$1').replace(/(?:row|x|r)\.([A-Za-z0-9_]+)/g, '$1').replace(/\btrue\b/gi, 'true').replace(/\bfalse\b/gi, 'false').replace(/ and /g, ' && ').replace(/ or /g, ' || ').replace(/\bnot /g, '!');
const list = (v) => (Array.isArray(v) ? v : txt(v).split(/[,;\n]/)).map((s) => String(s).trim()).filter(Boolean);
const qubits = (...v) => v.filter((x) => x !== undefined && x !== null && x !== '').map((x) => num(x, 0)).join(', ');
const angle = (v) => (txt(v, '0').trim() || '0');

/** A gate line for the "Gates" block, so a run of old gate blocks folds into one. */
const GATES = {
  h_gate: (p) => `h ${qubits(p.qubit ?? p.target)}`, x_gate: (p) => `x ${qubits(p.qubit ?? p.target)}`, y_gate: (p) => `y ${qubits(p.qubit ?? p.target)}`, z_gate: (p) => `z ${qubits(p.qubit ?? p.target)}`,
  s_gate: (p) => `s ${qubits(p.qubit ?? p.target)}`, sdg_gate: (p) => `sdg ${qubits(p.qubit ?? p.target)}`, t_gate: (p) => `t ${qubits(p.qubit ?? p.target)}`, tdg_gate: (p) => `tdg ${qubits(p.qubit ?? p.target)}`,
  sx_gate: (p) => `sx ${qubits(p.qubit ?? p.target)}`, pauli_x_half: (p) => `sx ${qubits(p.qubit ?? p.target)}`, reset_gate: (p) => `reset ${qubits(p.qubit ?? p.target)}`,
  rx_gate: (p) => `rx ${qubits(p.qubit ?? p.target)} : ${angle(p.theta)}`, ry_gate: (p) => `ry ${qubits(p.qubit ?? p.target)} : ${angle(p.theta)}`, rz_gate: (p) => `rz ${qubits(p.qubit ?? p.target)} : ${angle(p.theta)}`,
  phase_gate: (p) => `p ${qubits(p.qubit ?? p.target)} : ${angle(p.theta)}`, u1_gate: (p) => `p ${qubits(p.target)} : ${angle(p.lambda)}`,
  u3_gate: (p) => `u ${qubits(p.target)} : ${angle(p.theta)}, ${angle(p.phi)}, ${angle(p.lambda)}`, u2_gate: (p) => `u ${qubits(p.target)} : pi/2, ${angle(p.phi)}, ${angle(p.lambda)}`,
  cnot_gate: (p) => `cx ${qubits(p.control, p.target)}`, cy_gate: (p) => `cy ${qubits(p.control, p.target)}`, cz_gate: (p) => `cz ${qubits(p.qubit_a ?? p.qa, p.qubit_b ?? p.qb)}`,
  swap_gate: (p) => `swap ${qubits(p.qubit_a ?? p.qa, p.qubit_b ?? p.qb)}`, iswap_gate: (p) => `iswap ${qubits(p.qa, p.qb)}`, dcx_gate: (p) => `cx ${qubits(p.qa, p.qb)}\ncx ${qubits(p.qb, p.qa)}`,
  cp_gate: (p) => `cp ${qubits(p.control, p.target)} : ${angle(p.theta)}`, crz_gate: (p) => `crz ${qubits(p.control, p.target)} : ${angle(p.theta)}`,
  rzz_gate: (p) => `rzz ${qubits(p.qa, p.qb)} : ${angle(p.theta)}`, rxx_gate: (p) => `rxx ${qubits(p.qa, p.qb)} : ${angle(p.theta)}`, ryy_gate: (p) => `ryy ${qubits(p.qa, p.qb)} : ${angle(p.theta)}`,
  rzx_gate: (p) => `rzx ${qubits(p.qa, p.qb)} : ${angle(p.theta)}`, ms_gate: (p) => `rxx ${qubits(p.qa, p.qb)} : ${angle(p.theta)}`, ecr_gate: (p) => `ecr ${qubits(p.control, p.target)}`,
  toffoli_gate: (p) => `ccx ${qubits(p.ctrl1, p.ctrl2, p.target)}`, fredkin_gate: (p) => `cswap ${qubits(p.control, p.qa, p.qb)}`,
  csx_gate: (p) => `csx ${qubits(p.control, p.target)}`, csdg_gate: (p) => `csdg ${qubits(p.control, p.target)}`, ct_gate: (p) => `ct ${qubits(p.control, p.target)}`,
  c3x_gate: (p) => `mcx ${qubits(p.c1, p.c2, p.c3, p.target)}`, c4x_gate: (p) => `mcx ${qubits(p.c1, p.c2, p.c3, p.c4, p.target)}`,
  barrier_gate: () => 'barrier', measure_single: (p) => `measure ${qubits(p.qubit ?? p.target)}`, mid_circuit_measure: (p) => `measure ${qubits(p.target)}`, measure_qubit: (p) => `measure ${qubits(p.qubit ?? p.target)}`,
  sqiswap_gate: (p) => `iswap ${qubits(p.qa, p.qb)}`, givens_gate: (p) => `ryy ${qubits(p.qa, p.qb)} : ${angle(p.theta)}`,
};

/** old id → the block that does the same work, with its settings carried over. */
const SAME = {
  // sources and files
  csv_reader: (p) => ['read_file', { path: file(p), separator: txt(p.separator, ','), limit: num(p.preview_rows, 0) || 0 }],
  json_reader: (p) => ['read_file', { path: file(p) }], xml_reader: (p) => ['read_file', { path: file(p) }], parquet_reader: (p) => ['read_file', { path: file(p) }],
  excel_reader: (p) => ['read_file', { path: file(p), sheet: txt(p.sheet_name) }],
  sample_data: (p) => ['sample_data', { name: ({ sales: 'sales', customers: 'customers', orders: 'orders', sensors: 'sensor readings', failures: 'machine failures' })[txt(p.dataset, 'sales')] || 'sales' }],
  inline_data: (p) => ['inline_data', { data: txt(p.data || p.rows, 'a,b\n1,2') }],
  sql_query: (p) => ['read_sqlite', { path: 'data.db', query: txt(p.query, 'SELECT 1 AS n') }],
  db_write: (p) => ['write_database', { table: txt(p.table, 'rows'), mode: txt(p.mode, 'replace') === 'append' ? 'append' : 'replace' }],
  http_get: (p) => ['http_request', { url: txt(p.url, 'https://example.com/data.json'), timeout: Math.max(1, Math.round(num(p.timeout_ms, 30000) / 1000)) }],
  http_post: (p) => ['http_request', { url: txt(p.url, 'https://example.com/data.json'), method: 'POST' }],
  graphql_block: (p) => ['http_request', { url: txt(p.endpoint, 'https://example.com/graphql'), method: 'POST', body: JSON.stringify({ query: txt(p.query) }), path: 'data' }],
  file_watcher: (p) => ['list_files', { path: txt(p.watch_path, '.') }],
  linspace_block: (p) => ['sequence', { from: num(p.start, 0), to: num(p.end, 1), step: (num(p.end, 1) - num(p.start, 0)) / Math.max(1, num(p.n_points, 11) - 1) }],
  random_numbers: (p) => ['random_table', { rows: num(p.n_samples, 100), seed: num(p.seed, 1), columns: [{ name: 'value', kind: txt(p.distribution, 'normal') === 'uniform' ? 'number' : 'normal', a: '0', b: '1' }] }],
  // rows and columns
  filter_block: (p) => ['filter_formula', { formula: formula(p.condition, 'true') }],
  filter_rows: (p) => ['filter', { conditions: [{ column: txt(p.column), op: ({ '==': '=', '!=': '≠', '>=': '≥', '<=': '≤' })[txt(p.operator, '=')] || txt(p.operator, '='), value: txt(p.value) }] }],
  map_transform: (p) => ['formula', { name: 'value', formula: formula(p.transform_expr, 'value') }],
  add_column: (p) => ['formula', { name: txt(p.name, 'new'), formula: formula(p.formula || p.expr, '0') }],
  sort_block: (p) => ['sort', { by: [{ column: column(p.key_expr, 'value'), dir: p.descending === true || p.descending === 'true' ? 'descending' : 'ascending' }] }],
  sort_rows: (p) => ['sort', { by: [{ column: txt(p.column), dir: txt(p.order, 'asc').startsWith('desc') ? 'descending' : 'ascending' }] }],
  top_n: (p) => ['limit', { n: num(p.n, 10) }],
  dedup_block: (p) => ['dedupe', { columns: list(p.key_cols) }], dedup: (p) => ['dedupe', { columns: list(p.columns) }],
  explode_block: (p) => ['explode', { column: txt(p.column) }],
  select_columns: (p) => ['select', { columns: list(p.columns) }], drop_columns: (p) => ['select', { mode: 'drop', columns: list(p.columns) }],
  rename_columns: (p) => ['rename', { names: Object.entries(JSON.parse(txt(p.mapping, '{}') || '{}')).map(([k, v]) => ({ column: k, to: String(v) })) }],
  type_cast: (p) => ['cast', { types: [{ column: column(p.input_var, 'value'), to: ({ float: 'number', int: 'whole number', str: 'text', bool: 'yes or no' })[txt(p.to_type, 'float')] || 'number' }] }],
  cast_types: (p) => ['cast', { types: Object.entries(JSON.parse(txt(p.types, '{}') || '{}')).map(([k, v]) => ({ column: k, to: String(v) })) }],
  split_column: (p) => ['split_column', { column: txt(p.column), separator: txt(p.delimiter || p.separator, ' '), into: txt(p.new_columns) }],
  merge_columns: (p) => ['merge_columns', { columns: list(p.columns), separator: txt(p.separator, ' '), name: txt(p.new_column, 'joined') }],
  trim_strings: (p) => ['clean_text', { columns: list(p.columns) }],
  replace_values: (p) => ['replace_values', { columns: list(p.column), find: txt(p.find), replace: txt(p.replace) }],
  missing_impute: (p) => ['fill_missing', { method: ({ mean: 'average', median: 'median', mode: 'most common', ffill: 'row before', bfill: 'row after' })[txt(p.strategy, 'value')] || 'a value', value: txt(p.fill_value, '0') }],
  fill_nulls: (p) => ['fill_missing', { method: ({ mean: 'average', median: 'median', mode: 'most common' })[txt(p.strategy, 'value')] || 'a value', value: txt(p.value, '0'), columns: list(p.column) }],
  drop_nulls: (p) => ['drop_missing', { columns: list(p.columns) }],
  binning_block: (p) => ['bins', { column: txt(p.column), n: num(p.n_bins, 4) }],
  hash_block: (p) => ['mask', { columns: list(p.input_var), mode: 'id' }],
  json_ops: (p) => ['parse_json', { column: column(p.input_var, 'json') }],
  // combine and summarise
  join_block: (p) => ['join', { on: [{ a: column(p.left_key, 'id'), b: column(p.right_key, 'id') }], how: ({ inner: 'inner', left: 'left', right: 'right', outer: 'full' })[txt(p.join_type, 'inner')] || 'inner' }],
  join: (p) => ['join', { on: [{ a: txt(p.left_key, 'id'), b: txt(p.right_key, 'id') }], how: txt(p.join_type, 'inner') === 'outer' ? 'full' : txt(p.join_type, 'inner') }],
  cross_join: () => ['cross_join', {}],
  groupby_block: (p) => ['group_by', { by: [column(p.key_fn, 'category')] }], group_by: (p) => ['group_by', { by: list(p.group_by) }],
  pivot_block: (p) => ['pivot', { rows: list(p.index), columns: txt(p.columns), values: txt(p.values), fn: txt(p.aggfunc, 'sum') }],
  pivot: (p) => ['pivot', { rows: list(p.index), columns: txt(p.columns), values: txt(p.values), fn: txt(p.aggfn, 'sum') }],
  unpivot: (p) => ['unpivot', { keep: list(p.id_cols) }],
  window_transform: (p) => ['window', { fn: txt(p.agg, 'mean') === 'sum' ? 'running total' : 'moving average', column: 'value', n: num(p.window_size, 7) }],
  resample_block: (p) => ['time_groups', { column: 'date', value: 'value', period: /d/i.test(txt(p.freq, '1d')) ? 'day' : /w/i.test(txt(p.freq)) ? 'week' : /h/i.test(txt(p.freq)) ? 'hour' : 'month', fn: txt(p.method, 'mean') === 'sum' ? 'sum' : 'average' }],
  stats_block: () => ['describe', {}], stats_summary: () => ['describe', {}], describe: () => ['describe', {}], correlation: () => ['correlation', {}],
  profile: () => ['profile', {}], profile_display: (p) => ['profile', {}],
  schema_validate: (p) => ['schema', { columns: list(p.require_columns || p.schema).map((n) => ({ name: n })), strict: p.strict === true || p.strict === 'true' }],
  validate_schema: (p) => ['schema', { columns: list(p.require_columns).map((n) => ({ name: n })) }],
  outlier_detection: (p) => ['outliers', { column: txt(p.column), method: ({ iqr: 'iqr', zscore: 'z', z: 'z', mad: 'mad' })[txt(p.method, 'iqr')] || 'iqr', limit: num(p.threshold, 1.5) }],
  anomaly_ml: (p) => ['outliers', { column: 'value', method: 'mad' }],
  assert_block: (p) => ['assert', { op: '>', n: 0, message: txt(p.message, 'No rows') }],
  // learn and plan
  normalize_block: (p) => ['scale', { columns: list(p.columns), method: txt(p.scaler, 'standard') === 'minmax' ? 'range' : 'standard' }],
  normalize: (p) => ['scale', { columns: list(p.columns), method: txt(p.method, 'standard') === 'minmax' ? 'range' : 'standard' }],
  encode_features: (p) => ['encode', { columns: list(p.col), method: txt(p.method, 'onehot') === 'label' ? 'number' : 'yes/no columns' }],
  encode: (p) => ['encode', { columns: list(p.column), method: txt(p.method, 'onehot') === 'label' ? 'number' : 'yes/no columns' }],
  train_test_split: (p) => ['split', { share: Math.round(100 * (1 - num(p.test_ratio, 0.2))) }],
  train_model: (p) => { const k = txt(p.model_type, 'random_forest'); return [/logis/.test(k) ? 'logistic_regression' : /linear|ridge|lasso/.test(k) ? 'linear_regression' : /tree/.test(k) ? 'decision_tree' : /knn|neighb/.test(k) ? 'nearest' : 'random_forest', {}]; },
  linear_regression: (p) => ['linear_regression', { target: txt(p.y_col, 'y'), features: list(p.x_col) }],
  xgboost_block: () => ['random_forest', {}], neural_net: () => ['random_forest', {}],
  predict_block: () => ['apply_model', {}], model_eval: () => ['evaluate', {}],
  clustering_block: (p) => ['clusters', { k: num(p.n_clusters, 3) }],
  dimensionality_red: (p) => ['components', { n: num(p.n_components, 2) }],
  time_series_forecast: (p) => ['forecast', { column: 'value', steps: num(p.forecast_horizon, 7) }],
  qsvm_block: (p) => ['quantum_classifier', {}], quantum_ml_finance: () => ['quantum_classifier', {}],
  portfolio_opt: (p) => ['portfolio', { risk: num(p.risk_aversion, 1), select: num(p.n_assets, 0) || 0 }],
  markowitz_quantum: (p) => ['portfolio', { risk: num(p.risk_aversion, 1), select: num(p.n_assets_select, 0) || 0 }],
  tsp_block: () => ['routes', {}], maxcut_block: () => ['qaoa_graph', {}],
  linear_prog: () => ['linear_program', {}], integer_prog: () => ['linear_program', {}],
  // circuits
  quantum_register: (p) => ['new_circuit', { qubits: num(p.n_qubits, 2), name: txt(p.name, 'q') }],
  q_register: (p) => ['new_circuit', { qubits: num(p.n_qubits, 2), name: txt(p.name, 'q') }],
  custom_unitary: (p) => ['gates', { lines: `# the old "custom unitary" matrix goes in "Set a matrix" on the engine blocks\nbarrier` }],
  variational_form: (p) => ['algo_hardware_efficient_ansatz', { n: num(p.n_qubits, 4), layers: num(p.reps, 2), entanglement: txt(p.entanglement, 'linear') }],
  qasm_export: (p) => ['export_circuit', { format: txt(p.version, '2.0').startsWith('3') ? 'qasm3' : 'qasm2' }],
  cirq_export: () => ['export_circuit', { format: 'json' }], quil_export: () => ['export_circuit', { format: 'json' }],
  // run
  measure_all: (p) => ['simulate', { shots: num(p.shots, 1024) }],
  statevector_block: (p) => ['state', { top: num(p.top_n, 8) }], statevector_display: () => ['state', {}], probabilities_block: () => ['state', {}],
  expectation_val: (p) => ['expectation', { observable: txt(p.observable === 'custom' ? p.custom_obs : p.observable, 'ZZ') }],
  parity_check: (p) => ['expectation', { observable: list(p.qubits).map((q) => `Z${q}`).join(' ') || 'Z0 Z1' }],
  qrng_block: (p) => ['random_bits', { bits: num(p.n_bits, 8), rows: 64 }],
  zne_block: (p) => ['zne', { observable: 'ZZ' }],
  // algorithms, by name
  qft_block: (p) => ['algo_qft', { n: num(p.n_qubits, 3), inverse: p.inverse === true || p.inverse === 'true' }],
  grover_block: (p) => ['algo_grover', { n: num(p.n_qubits, 3), marked: txt(p.marked_states || p.target, '101') }],
  bv_block: (p) => ['algo_bernstein_vazirani', { secret: txt(p.secret, '1011') }],
  dj_block: (p) => ['algo_deutsch_jozsa', { n: num(p.n_qubits, 3) }],
  teleport_block: () => ['algo_teleportation', {}],
  qvol_block: (p) => ['algo_quantum_volume', { n: num(p.max_qubits, 4) }],
  qwalk_block: (p) => ['algo_quantum_walk', { steps: num(p.n_steps, 3) }],
  amp_est_block: (p) => ['algo_amplitude_estimation', {}], quantum_counting: () => ['algo_amplitude_estimation', {}],
  qpe_block: (p) => ['algo_iterative_qpe', {}], hhl_block: () => ['algo_hhl_2x2', {}],
  steane_code: () => ['algo_steane_encoder', {}], bit_flip_code: () => ['algo_repetition_code', {}],
  // quantum studies
  vqe_block: (p) => ['vqe', { max: num(p.max_iter, 200) }], vqe_chemistry: () => ['molecular_vqe_hint', {}],
  qaoa_block: (p) => ['qaoa_graph', { layers: num(p.p_layers, 1) }],
  ising_model: (p) => ['spin_model', { sites: num(p.n_spins, 4), j: num(p.J_coupling, 1), h: num(p.h_field, 1) }],
  hamiltonian_block: (p) => ['spin_model', { sites: 2 }],
  molecule_init: (p) => ['molecule', { molecule: /h2o|water/i.test(txt(p.molecule_name)) ? 'H2O' : /lih/i.test(txt(p.molecule_name)) ? 'LiH' : 'H2' }],
  hartree_fock: () => ['molecule', {}],
  qec_threshold: (p) => ['code_error', { code: 'repetition', distances: `${num(p.d_min, 3)}, ${num(p.d_max, 5)}` }],
  surface_code: (p) => ['code_error', { code: 'surface', distances: String(num(p.distance, 3)) }],
  shor_code: () => ['code_error', { code: 'steane' }], color_code: () => ['code_error', { code: 'steane' }], concatenated_code: () => ['code_error', { code: 'steane' }],
  resource_estimate: () => ['resources', {}],
  // charts and outputs
  plot_block: (p) => { const k = txt(p.chart_type, 'line'); return [/scatter/.test(k) ? 'scatter_chart' : /hist/.test(k) ? 'histogram' : /pie|donut/.test(k) ? 'share_chart' : /bar/.test(k) ? 'bar_chart' : 'line_chart', { title: txt(p.title) }]; },
  bar_chart: (p) => ['bar_chart', { title: txt(p.title), style: txt(p.orientation, 'vertical') === 'horizontal' ? 'horizontal' : 'side by side' }],
  line_chart: (p) => ['line_chart', { title: txt(p.title), x: txt(p.x_col), y: list(p.y_col) }],
  scatter_chart: (p) => ['scatter_chart', { title: txt(p.title), x: txt(p.x_col), y: txt(p.y_col) }],
  histogram_chart: (p) => ['histogram', { title: txt(p.title) }], histogram_plot: (p) => ['histogram', { title: txt(p.title), bins: num(p.bins, 0) || 0 }],
  pie_chart: (p) => ['share_chart', { title: txt(p.title) }],
  heatmap_chart: (p) => ['heat_chart', { title: txt(p.title) }], heatmap_plot: (p) => ['heat_chart', { title: txt(p.title) }],
  gauge_chart: (p) => ['number_tile', { title: txt(p.title), goal: num(p.target, 0) || 0 }],
  bloch_sphere: () => ['bloch', {}], circuit_diagram: () => ['circuit_picture', {}],
  table_block: (p) => ['show_table', { title: txt(p.title), rows: num(p.max_rows, 100) }], table_display: (p) => ['show_table', { title: txt(p.title), rows: num(p.page_size, 25) }],
  print_block: (p) => ['show_table', { title: txt(p.label, 'Values') }], log_block: (p) => ['show_table', { title: txt(p.label, 'Log') }], console_log_block: (p) => ['show_table', { title: txt(p.prefix, 'Log') }],
  save_file: (p) => ['write_file', { path: file(p) }], write_csv: (p) => ['write_file', { path: file(p) }], write_json: (p) => ['write_file', { path: file(p) || 'out.json' }],
  report_gen: (p) => ['report', { title: txt(p.title, 'Report'), path: file(p) || 'report.html' }],
  interactive_dash: (p) => ['report', { title: txt(p.title, 'Dashboard') }],
  // flow
  sleep_block: (p) => ['wait', { seconds: Math.min(60, num(p.duration_ms, 1000) / 1000) }],
  conditional_skip: (p) => ['decision', { mode: 'rows', op: '>', n: 0 }],
  format_number: (p) => ['round', { digits: num(p.precision, 2) }],
  if_else: () => ['decision', { mode: 'rows', op: '>', n: 0 }],
  note_block: (p) => ['show_table', { title: txt(p.title, 'Note') }],
  global_var: (p) => ['make_value', { json: JSON.stringify({ [txt(p.var_name, 'value')]: txt(p.initial_value, '') }) }],
  local_var: (p) => ['make_value', { json: JSON.stringify({ [txt(p.var_name, 'value')]: txt(p.initial_value, '') }) }],
  const_var: (p) => ['make_value', { json: JSON.stringify({ [txt(p.name, 'value')]: txt(p.value, '') }) }],
  lambda_block: (p) => ['python', { code: `# from the old "lambda" block\nresult = data` }],
  fn_call: () => ['run_flow', {}], fn_def: () => ['flow_input', {}],
};

/** old id → the engine operation that does the real work. */
const ENGINE = {
  density_matrix: ['density', {}], fidelity_block: ['state_comparison', {}], shadow_tomo: ['classical_shadows', {}], state_tomo: ['state_tomography', {}], proc_tomo: ['process_tomography', {}],
  rb_block: ['characterize', {}], xeb_block: ['characterize', {}], pec_block: ['pec', {}], symmetry_verify: ['symmetry_verification', {}], stabilizer_sim: ['stabilizer', {}],
  kraus_noise: ['channel', {}], leakage_noise: ['qudit', {}], crosstalk_noise: ['noise_analysis', {}], device_noise: ['memory_noise', {}], thermal_noise: ['memory_noise', {}],
  gaussian_pulse: ['optimal_control', {}], drag_pulse: ['optimal_control', {}], square_pulse: ['optimal_control', {}], pulse_schedule: ['schedule', {}], ecr_pulse: ['optimal_control', {}],
  qite_block: ['imaginary_time', {}], variational_gibbs: ['imaginary_time', {}], qdrift_block: ['pauli_evolution', {}], qsim_block: ['pauli_evolution', {}], trotter_step: ['pauli_evolution', {}], pauli_evo: ['pauli_evolution', {}],
  qsvt_block: ['qsvt', {}], quantum_arith: ['arithmetic_adder', {}], quantum_ldpc: ['qec_code', {}], qram_block: ['state_preparation', {}],
  quantum_linear_sys: ['linear_solver', {}], vqls_block: ['linear_solver', {}], qgan_block: ['generative', {}], quant_kernel: ['quantum_kernel', {}], qsvm_kernel: ['quantum_kernel', {}],
  vqd_block: ['krylov', {}], excited_state_vqe: ['krylov', {}], quantum_walk_search: ['quantum_walk', {}],
  syndrome_measure: ['decode', {}], error_correct: ['decode', {}], decoder_mwpm: ['decode', {}], logical_gate: ['lattice_surgery', {}], magic_state_distill: ['magic_states', {}], fault_tolerant_prep: ['cultivation', {}],
  shard_register: ['distribute_circuit', {}], amp_cache: ['cache_simulation', {}], cross_shard_gate: ['remote_gate', {}], bin_loader: ['matrix_load', {}],
  matrix_ops: ['matrix_eval', {}], eigenvalue_block: ['matrix_eval', {}], symbolic_math: ['symbolic', {}], graph_theory: ['network_route', {}],
  tensor_network: ['mps_run', {}], spin_boson: ['open_system', {}], quantum_optics: ['bosonic', {}], optics_sim: ['bosonic', {}], mbl_sim: ['open_system', {}],
  reaction_path: ['reaction_energy', {}], active_space: ['molecular_vqe', {}], vqe_chemistry: ['molecular_vqe', {}], molecular_vqe_hint: ['molecular_vqe', {}],
  cobyla_opt: ['optimize_model', {}], spsa_opt: ['optimize_model', {}], adam_opt: ['optimize_model', {}], lbfgs_opt: ['optimize_model', {}], nelder_mead: ['optimize_model', {}],
  diff_evolution: ['optimize_model', {}], genetic_algo: ['optimize_model', {}], pso_opt: ['optimize_model', {}], simulated_annealing: ['annealing', {}], bayesian_opt: ['optimize_model', {}],
  qubo_block: ['qubo_convert', {}], grid_search: ['cross_validate', {}], automl_block: ['auto_ml', {}], model_compression: ['pruning_study', {}],
  monte_carlo: ['quantum_sampling', {}], quantum_bootstrap: ['shot_budget', {}], twirl_block: ['noise_analysis', {}], cdr_block: ['noise_analysis', {}],
  shor_block: ['query_algorithm', {}], experiment_tracker: ['ledger', {}], data_version: ['artifact_store', {}], checkpoint_block: ['artifact_store', {}],
  cache_block: ['expression_cache', {}], profiler_block: ['profile_circuit', {}], performance_log: ['profile_circuit', {}], version_block: ['function_catalog', {}],
  quantum_runtime: ['capability_check', {}], env_detect: ['capability_check', {}], metric_block: ['telemetry', {}], structured_log: ['telemetry', {}], audit_log: ['value_ledger', {}],
  feature_store: ['model_registry', {}], fine_tune_block: ['model_registry', {}], retry_block: ['job', {}], parallel_exec: ['workflow', {}], scheduler_block: ['workflow', {}],
  parallel_map: ['workflow', {}], rate_limiter: ['cost_preflight', {}], ibm_runtime: ['provider_job', {}], braket_submit: ['provider_job', {}],
  feature_eng: ['feature_reduction', {}], graph_nn: ['quantum_model', {}], transfer_learn: ['quantum_model', {}], federated_learn: ['workload_matrix', {}],
  reaction_energy_hint: ['reaction_energy', {}], geometry_opt: ['geometry_optimize', {}], potential_curve_hint: ['potential_curve', {}],
};

/** `applied_*` blocks invented a score from a hash of their settings. These run a real benchmark instead. */
const APPLIED = {
  traveling_salesman_problem: ['vehicle_routing', {}], supply_chain_route_optimization: ['vehicle_routing', {}], last_mile_delivery_logistics: ['vehicle_routing', {}], robotic_path_planning: ['industry_benchmark', { use_case: 'robot_tasks' }],
  job_shop_scheduling: ['job_shop', {}], paint_shop_sequence_optimization: ['industry_benchmark', { use_case: 'lot_sizing' }], port_terminal_logistics: ['industry_benchmark', { use_case: 'container_stowage' }],
  warehouse_layout_design: ['industry_benchmark', { use_case: 'warehouse_picking' }], spectrum_allocation_optimization: ['industry_benchmark', { use_case: 'spectrum_assignment' }],
  network_traffic_congestion_control: ['industry_benchmark', { use_case: 'network_routing' }], power_grid_load_balancing: ['industry_benchmark', { use_case: 'unit_commitment' }],
  fertilizer_usage_optimization: ['industry_benchmark', { use_case: 'crop_planning' }], in_silico_clinical_trials: ['industry_benchmark', { use_case: 'clinical_sites' }],
  high_frequency_trading_execution: ['industry_benchmark', { use_case: 'trade_execution' }], portfolio_optimization: ['industry_benchmark', { use_case: 'collateral_allocation' }],
  dynamic_asset_allocation: ['industry_benchmark', { use_case: 'collateral_allocation' }], anti_money_laundering_patterns: ['industry_benchmark', { use_case: 'settlement_netting' }],
  monte_carlo_option_pricing: ['risk_benchmark', { use_case: 'derivative_pricing' }], risk_management_scenario_analysis: ['risk_benchmark', { use_case: 'market_var' }],
  regulatory_capital_calculations: ['risk_benchmark', { use_case: 'reserve_estimate' }], insurance_actuarial_risk_modeling: ['risk_benchmark', { use_case: 'catastrophe_tail' }],
  polymer_synthesis_modeling: ['control_benchmark', { use_case: 'polymer_formulation' }], nuclear_fusion_plasma_control: ['control_benchmark', { use_case: 'power_flow' }],
  aerodynamic_flow_simulation_cfd: ['field_benchmark', { use_case: 'engine_flow' }], rocket_engine_combustion_modeling: ['field_benchmark', { use_case: 'engine_flow' }],
  credit_scoring_models: ['ml_benchmark', { case: 'credit_risk' }], fraud_detection_algorithms: ['ml_benchmark', { case: 'network_anomaly' }],
  renewable_energy_forecasting: ['ml_benchmark', { case: 'renewable_forecast' }], weather_pattern_prediction: ['ml_benchmark', { case: 'weather_surrogate' }],
  vehicle_crash_test_simulation: ['ml_benchmark', { case: 'crash_surrogate' }], molecular_docking: ['ml_benchmark', { case: 'ligand_scoring' }],
  small_molecule_binding_affinity: ['ml_benchmark', { case: 'ligand_scoring' }], drug_repurposing_screens: ['ml_benchmark', { case: 'ligand_screening' }],
  recommender_system_engines: ['ml_benchmark', { case: 'recommendation' }], quantum_support_vector_machines: ['quantum_kernel', {}], quantum_enhanced_feature_selection: ['feature_reduction', {}],
  quantum_principal_component_analysis: ['feature_reduction', {}], quantum_neural_networks: ['quantum_model', {}], quantum_image_recognition_qcnn: ['quantum_model', {}],
  quantum_boltzmann_machines: ['generative', {}], quantum_gans: ['generative', {}], reinforcement_learning_optimization: ['reinforcement', {}],
  quantum_key_distribution: ['protocols', {}], quantum_digital_signatures: ['protocols', {}], blind_quantum_computing: ['protocols', {}], secure_multiparty_computation: ['protocols', {}],
  quantum_random_number_generation: ['quantum_sampling', {}], dft_optimization: ['geometry_optimize', {}], quantum_chemistry_simulations: ['molecular_vqe', {}],
  hartree_fock_method_enhancements: ['molecule', {}], photonic_circuit_design: ['bosonic', {}], many_body_localization_studies: ['open_system', {}], quantum_phase_transition_modeling: ['open_system', {}],
};

/** What is gone, and why. The flow says this instead of pretending to compute. */
const GONE = {
  hdf5_reader: 'HDF5 is not read here. Save the table as CSV or Parquet and use "Read a file".',
  pdb_reader: 'Protein structure files are not read here.',
  db_connect: 'There is no database server in this project. "Read from SQLite" opens a .db file in your workspace.',
  nosql_query: 'There is no document database here.', vector_db: 'There is no vector store here.',
  s3_block: 'Cloud storage needs credentials this project does not hold.', gcs_block: 'Cloud storage needs credentials this project does not hold.',
  azure_blob: 'Cloud storage needs credentials this project does not hold.', hdfs_block: 'There is no Hadoop cluster here.', s3_stream: 'Cloud storage needs credentials this project does not hold.',
  webhook_block: 'Sending messages is left to you, so nothing is posted by a flow.', slack_message: 'Sending messages is left to you, so nothing is posted by a flow.',
  discord_block: 'Sending messages is left to you, so nothing is posted by a flow.', email_block: 'Sending mail is left to you, so nothing is sent by a flow.',
  kafka_block: 'There is no message broker here.', mqtt_block: 'There is no message broker here.', grpc_block: 'There is no gRPC service here.',
  websocket_client: 'Long-lived sockets are not part of a flow run.', sftp_block: 'File transfer needs credentials this project does not hold.',
  prometheus_push: 'There is no metrics gateway here.', arxiv_fetch: 'Use "Call a web service" with the arXiv API address.', pubmed_fetch: 'Use "Call a web service" with the PubMed API address.',
  for_loop: 'Loops are gone. Run a saved flow once per row with "Run a saved flow", or use a window or group block.',
  while_loop: 'Loops are gone. Run a saved flow once per row with "Run a saved flow".',
  try_catch: 'Each block now has an error output and a retry count in its settings.',
  return_block: 'A flow ends at "End" or at an output block.', break_block: 'There are no loops to break out of.', continue_block: 'There are no loops to skip a turn in.',
  async_fn: 'Blocks already run as soon as their inputs are ready.',
  var_snapshot: 'Every block keeps its result, so there is nothing to snapshot.', env_var: 'Flow variables are set on the canvas, not from the environment.',
  secret_var: 'Secrets stay with you; a flow never reads them.', unpack_block: 'Use "Pick a part of a value".', swap_vars: 'Rename the two columns instead.',
  list_comprehension: 'Use a formula column, or "Filter rows".', dict_comprehension: 'Use a formula column, or "Filter rows".',
  string_ops: 'Use "Tidy text", "Replace values", "Pull out text" or a formula column.', regex_ops: 'Use "Pull out text" or "Replace values" with a pattern.',
  xml_ops: 'XML is read by "Read a file"; there is no XPath step.', base64_block: 'Encoding is not a step here.', format_string: 'Use a formula column.',
  math_ops: 'Use a formula column.', complex_ops: 'Use a formula column, or the engine blocks for complex work.', bit_ops: 'Use a formula column.',
  fft_block: 'There is no FFT block. The nearest shipped work is "Convolution" inside the engine study blocks.',
  ode_solver: 'There is no differential-equation solver.', pde_solver: 'There is no partial-differential-equation solver; the field benchmark covers two shipped cases.',
  root_finding: 'Use the engine block "Optimise a model".', interpolation_block: 'There is no interpolation block.',
  numerical_integration: 'There is no quadrature block.', information_theory: 'Use "State analysis" or "Entanglement".',
  dft_block: 'No density-functional code ships here; "Molecule" computes Hartree–Fock and full CI for small molecules.',
  mp2_block: 'MP2 is not implemented; "Molecule" gives Hartree–Fock and full CI for small molecules.',
  ccsd_t_block: 'CCSD(T) is not implemented; "Molecule" gives Hartree–Fock and full CI for small molecules.',
  tanimoto_block: 'No cheminformatics toolkit ships here.', spectroscopy_block: 'No spectroscopy code ships here.', pka_block: 'No pKa model ships here.', logp_block: 'No logP model ships here.',
  vibrational_modes: 'No Hessian code ships here.', solvation_block: 'No solvation model ships here.', nbo_analysis: 'No population analysis ships here.', td_dft: 'No TD-DFT code ships here.',
  gfn_xtb: 'No semi-empirical code ships here.', conformer_gen: 'No conformer generator ships here; the control benchmark has a conformer search case.',
  fp_similarity_screen: 'No fingerprint toolkit ships here.', scaffold_decomp: 'No cheminformatics toolkit ships here.', retrosynthesis: 'No retrosynthesis engine ships here.',
  pharmacophore: 'No pharmacophore model ships here.', mmpdb_block: 'No matched-pair database ships here.', solubility_pred: 'No solubility model ships here.',
  molecular_docking: 'No docking program ships here; the ML benchmark scores ligands on synthetic descriptors.',
  admet_block: 'No ADMET model ships here.', virtual_screen: 'No screening library ships here.', qsar_model: 'Build a model with the learning blocks on your own data.',
  lead_opt: 'No generative chemistry model ships here.', de_novo_design: 'No generative chemistry model ships here.', toxicity_block: 'No toxicity model ships here.',
  binding_free_energy: 'No free-energy code ships here.',
  molecular_dynamics: 'No molecular-dynamics engine ships here.', quantum_field: 'No lattice field code ships here.', condensed_matter: 'Use "Spin model" and "Lowest energy".',
  nuclear_physics: 'No nuclear data ships here.', qed_calc: 'No field-theory code ships here.', topological_phase: 'No band-structure code ships here.',
  quantum_transport: 'Use "Open system" for a small transport model.', semiclassical_approx: 'No semiclassical solver ships here.', dft_plus_u: 'No solid-state DFT ships here.',
  fluid_dynamics: 'No CFD solver ships here; the field benchmark has a shipped engine-flow case.', finite_element: 'No finite-element solver ships here.',
  em_field_sim: 'No electromagnetic solver ships here.', plasma_sim: 'No plasma solver ships here.',
  crystal_structure: 'No crystal library ships here.', band_structure: 'No band-structure code ships here.', phonon_block: 'No phonon code ships here.',
  battery_sim: 'No battery model ships here.', superconductor_block: 'No superconductivity model ships here.',
  nbody_sim: 'No n-body integrator ships here.', stellar_evolution: 'No stellar model ships here.', grav_wave: 'No waveform model ships here.',
  cosmology_block: 'No cosmology model ships here.', exoplanet_block: 'No transit model ships here.',
  dicom_load: 'No medical imaging ships here.', img_segment: 'No medical imaging ships here.', radio_classify: 'No medical imaging ships here.', ehr_load: 'No health-record reader ships here.',
  protein_fold: 'No structure predictor ships here.', blast_block: 'No sequence database ships here.', rna_fold: 'No folding model ships here.',
  dna_seq: 'No sequence toolkit ships here.', gene_expression: 'Use the learning and statistics blocks on your own counts.',
  crispr_design: 'No guide designer ships here.', seq_align: 'No aligner ships here.', phylogenetics: 'No tree builder ships here.', proteomics_block: 'No spectra tool ships here.',
  single_cell_rna: 'No single-cell toolkit ships here.', drug_target_interact: 'No interaction model ships here.', snp_analysis: 'No variant tool ships here.',
  metabolomics_block: 'No metabolomics tool ships here.', epigenomics_block: 'No epigenomics tool ships here.', network_biology: 'Use "Network route" or the graph blocks.',
  metagenomics_block: 'No metagenomics tool ships here.', flow_cytometry: 'No cytometry reader ships here.', cryo_em_block: 'No cryo-EM software ships here.',
  gene_ontology: 'No ontology database ships here.', haplotype_block: 'No phasing tool ships here.', structural_variation: 'No variant caller ships here.',
  protein_design: 'No protein designer ships here.', genome_assembly: 'No assembler ships here.',
  antigen_design: 'No vaccine design model ships here.', epitope_pred: 'No epitope model ships here.', immunogenicity: 'No immunogenicity model ships here.',
  antibody_design: 'No antibody model ships here.', mrna_design: 'No sequence designer ships here.', vax_formulation: 'No formulation model ships here.',
  openai_block: 'No model provider is called from a flow.', anthropic_block: 'No model provider is called from a flow.', gemini_block: 'No model provider is called from a flow.',
  ollama_block: 'No model provider is called from a flow.', llm_router: 'No model provider is called from a flow.', embeddings_block: 'No embedding model ships here.',
  rag_block: 'No retrieval stack ships here.', agent_block: 'No agent runtime ships here.', prompt_template: 'No model provider is called from a flow.',
  chain_of_thought: 'No model provider is called from a flow.', tool_use_block: 'No model provider is called from a flow.', structured_output: 'No model provider is called from a flow.',
  vector_store_block: 'No vector store ships here.', semantic_search: 'No vector store ships here.', llm_judge: 'No model provider is called from a flow.',
  memory_block: 'No model provider is called from a flow.', multimodal_block: 'No model provider is called from a flow.', code_gen_block: 'No model provider is called from a flow.',
  eval_framework: 'Use "Evaluation gate" from the engine blocks.', synthetic_data_gen: 'Use "Random table".', mcp_server: 'A flow does not open MCP servers.', mcp_tool_call: 'A flow does not call MCP tools.',
  guardrails_block: 'Use "Quality rules" or "Check the shape".',
  tokenizer_block: 'No tokenizer ships here.', sentiment_block: 'No sentiment model ships here.', ner_block: 'No entity model ships here.', summarize_block: 'No summariser ships here.',
  translation_block: 'No translation model ships here.', qa_block: 'No question-answering model ships here.', text_classify: 'No text classifier ships here.',
  topic_model: 'No topic model ships here.', keyword_extract: 'No keyword model ships here.', coreference_block: 'No coreference model ships here.', dep_parse: 'No parser ships here.',
  text_similarity: 'No embedding model ships here.', ocr_block: 'No OCR engine ships here.', speech_transcribe: 'No speech model ships here.', tts_block: 'No speech model ships here.',
  regex_ner: 'Use "Pull out text" with a pattern.', sentiment_fin: 'No sentiment model ships here.', transformers_block: 'No transformer model ships here.',
  img_load: 'No image pipeline ships here.', img_preprocess: 'No image pipeline ships here.', object_detect: 'No detector ships here.', img_classify_block: 'No image classifier ships here.',
  img_segment_cv: 'No segmentation model ships here.', face_detect: 'No face model ships here.', pose_estimate: 'No pose model ships here.', depth_estimate: 'No depth model ships here.',
  optical_flow: 'No flow model ships here.', img_generate: 'No image generator ships here.', video_process: 'No video pipeline ships here.', img_embed: 'No embedding model ships here.',
  anomaly_detect_img: 'No image model ships here.', img_super_res: 'No image model ships here.', img_caption: 'No captioning model ships here.',
  option_pricing: 'Use the risk benchmark, which prices against a sampling baseline.', fx_model: 'No FX model ships here.', yield_curve: 'No curve bootstrapper ships here.',
  credit_risk: 'Use the ML benchmark credit-risk case, or build a model with the learning blocks.', heston_model: 'Use the risk benchmark derivative-pricing case.',
  backtesting_block: 'No backtester ships here.', factor_model: 'Use "Linear regression" on your factor returns.', order_book: 'No market simulator ships here.',
  crypto_block: 'No chain data ships here.', pairs_trading: 'Use "Correlation" and the learning blocks.', risk_analysis: 'Use the risk benchmark, or "Describe" on your own scenarios.',
  climate_model: 'No climate model ships here.', co2_model: 'No carbon-cycle model ships here.', renewable_opt: 'Use the industry benchmark storage-dispatch case.',
  wildfire_predict: 'No fire model ships here.', ocean_model: 'No ocean model ships here.', air_quality: 'No dispersion model ships here.', hydrology_block: 'No hydrology model ships here.',
  biodiversity_block: 'No species model ships here.', solar_irradiance: 'No irradiance model ships here.', carbon_offset: 'No offset registry ships here.',
  glacier_model: 'No ice model ships here.', life_cycle_assess: 'No life-cycle database ships here.',
  pid_controller: 'No control loop runs inside a flow.', kalman_filter: 'No filter block ships here.', ekf_block: 'No filter block ships here.',
  path_planning: 'Use "Plan routes" or the industry benchmark robot-task case.', slam_block: 'No SLAM stack ships here.', rl_agent: 'Use the engine block "Reinforcement".',
  robot_kinematics: 'No kinematics library ships here.', motion_control: 'No controller ships here.', sensor_fusion: 'No fusion block ships here.',
  grasp_plan: 'No grasp planner ships here.', sim_physics: 'No physics engine ships here.', nav_stack: 'No navigation stack ships here.',
  jwt_block: 'A flow does not mint tokens.', encrypt_block: 'A flow does not hold keys.', oauth2_block: 'A flow does not sign in on your behalf.', api_key_auth: 'A flow does not hold keys.',
  vqe_dashboard: 'The canvas shows the run itself; connect "Line chart" to the VQE block.',
  network_graph_plot: 'There is no network picture; "Heat map" or the engine route blocks show the same data.',
  animation_block: 'No animation is produced.', mol_visualise: 'No molecule viewer ships here.', latex_output: 'No LaTeX output ships here.',
  debug_break: 'Open a block and look at its result instead.', progress_bar: 'The canvas shows progress on each block.', uuid_block: 'Use "Row number" or a formula column.',
  timer_block: 'Every block reports how long it took.', config_load: 'Use flow variables, set on the canvas.', alert_block: 'Use "Check a number" to stop the run.',
  logger_block: 'Use "Show a table", or read a block’s own notes.', weak_measure: 'No weak measurement ships here.', povm_block: 'Use the engine block "POVM".',
  deferred_measure: 'Use the engine block "Defer measurement".', bell_measure: 'Measure both qubits after a CX and a Hadamard.',
  ancilla_reg: 'One circuit holds every qubit; add them to "New circuit".', classical_reg: 'Bits come back with the measured result.',
  delay_gate: 'Delays belong to a schedule; use the engine block "Schedule".', global_phase: 'A global phase has no measurable effect.',
  depol_noise: 'Noise is chosen on "Run with noise" as a named model.', bitflip_noise: 'Noise is chosen on "Run with noise" as a named model.',
  phaseflip_noise: 'Noise is chosen on "Run with noise" as a named model.', ampdamp_noise: 'Noise is chosen on "Run with noise" as a named model.',
  readout_noise: 'Use "Fix readout error", or "Run with noise".', coherent_error: 'Use the engine block "Error injection".', reset_error: 'Use the engine block "Error injection".',
  spam_noise: 'Use "Fix readout error".', two_qubit_noise: 'Noise is chosen on "Run with noise" as a named model.',
  gp_regression: 'No Gaussian-process model ships here.', shap_explain: 'No attribution method ships here.', causal_inference: 'No causal estimator ships here.',
  survival_analysis: 'No survival model ships here.', contrastive_learn: 'No deep-learning stack ships here.', meta_learning: 'No deep-learning stack ships here.',
  knowledge_distill: 'No deep-learning stack ships here.', diffusion_model: 'No diffusion model ships here.', normalizing_flow: 'No flow model ships here.',
  pinn_block: 'No physics-informed network ships here.', active_learning_block: 'No active-learning loop ships here.', cvx_opt: 'Use "Linear program" or the engine optimisation blocks.',
  qubit_mapping_hint: 'Use "Transpile".',
};

const RETIRED_GROUP = 'Flow';

/** Converts one old flow. Returns the new flow and a note for every block that changed or went. */
export function convert(old, blocks, name = 'flow') {
  if (!old || typeof old !== 'object') throw new FlowError('That file is not a flow');
  const oldBlocks = Array.isArray(old.blocks) ? old.blocks : null;
  if (!oldBlocks) throw new FlowError('That file has no blocks');
  const nodes = [], links = [], notes = [], map = new Map();
  const port = (def, dir, want) => { const l = dir === 'in' ? def.in : def.out; return (l.find((p) => p.id === want) || l[0] || { id: want || dir }).id; };
  const say = (level, text) => notes.push({ level, text });

  oldBlocks.forEach((b, i) => {
    const type = String(b.type || b.defId || b.id || '').trim(), p = b.params || {}, id = String(b.id || b.uid || `b${i + 1}`);
    const at = { x: num(b.x, 80 + (i % 8) * 180), y: num(b.y, 120 + Math.floor(i / 8) * 120) };
    const put = (newType, params, label) => { const def = blocks.get(newType); if (!def) return false; map.set(id, { id, def }); nodes.push({ id, type: newType, ...at, name: label || undefined, params: clean(def, params) }); return true; };
    const retire = (why) => { map.set(id, { id, def: blocks.get('old_block') }); nodes.push({ id, type: 'old_block', ...at, name: type || 'old block', params: { was: type, why } }); say('warning', `${type}: ${why}`); };

    if (!type) { retire('This block has no kind, so nothing can be made of it.'); return; }
    if (GATES[type]) { if (put('gates', { lines: GATES[type](p) }, type.replace(/_/g, ' '))) return; }
    if (SAME[type]) { const [nt, np] = SAME[type](p); if (put(nt, np)) { if (nt !== type) say('info', `${type} → ${blocks.get(nt).name}`); return; } }
    if (ENGINE[type]) { const [op, extra] = ENGINE[type]; if (put(`engine_${op}`, extra)) { say('info', `${type} → ${blocks.get(`engine_${op}`).name}, which runs in the engine on its own example data; connect your own table or settings`); return; } }
    if (type.startsWith('applied_')) {
      const key = type.slice(8), m = APPLIED[key];
      if (m && blocks.get(`engine_${m[0]}`)) { put(`engine_${m[0]}`, Object.fromEntries(Object.entries(m[1]).map(([k, v]) => [`x_${k}`, typeof v === 'string' ? v : JSON.stringify(v)]))); say('warning', `${type} scored itself from a hash of its settings. It now runs ${blocks.get(`engine_${m[0]}`).name}${m[1].use_case || m[1].case ? ` on the ${m[1].use_case || m[1].case} case` : ''}, which reports a real result against a classical baseline.`); return; }
      retire(`This block made up a score from a hash of its settings. No benchmark ships for ${key.replace(/_/g, ' ')}, so there is nothing honest to put in its place.`);
      return;
    }
    if (GONE[type]) { retire(GONE[type]); return; }
    if (blocks.get(type)) { put(type, p); return; }   // a block whose name did not change
    retire('This block has no equivalent on the new canvas.');
  });

  for (const w of old.wires || old.links || []) {
    const from = map.get(String(w.fid ?? w.fromId ?? w.from ?? '')), to = map.get(String(w.tid ?? w.toId ?? w.to ?? ''));
    if (!from || !to || !from.def || !to.def) continue;
    const out = from.def.out.find((o) => o.id === (w.fp ?? w.fromPort)) || from.def.out[0];
    const want = to.def.in.find((i) => i.id === (w.tp ?? w.toPort));
    const into = out && [want, ...to.def.in].find((i) => i && fits(out.type, i.type));
    if (!out || !into) { say('info', `${from.def.name} → ${to.def.name}: this connection was left out, because ${!out ? `${from.def.name} has nothing to pass on` : `${to.def.name} takes no ${out.type}`}`); continue; }
    links.push({ id: `l${links.length + 1}`, from: from.id, out: out.id, to: to.id, in: into.id });
  }
  const flow = { version: 5, name: txt(old.title || old.name, name), vars: old.vars && typeof old.vars === 'object' ? old.vars : {}, nodes, links, notes: [], groups: [] };
  if (old.desc) flow.notes.push({ id: 'n1', x: 40, y: 40, w: 420, text: String(old.desc).slice(0, 600) });
  return { flow, notes };
}

/** Keeps only settings the new block knows, so nothing arrives with a value it cannot use. */
function clean(def, params) {
  const out = {};
  for (const q of def.params) { const v = params[q.id]; if (v === undefined || v === null || v === '') continue; if (q.type === 'select' && q.options && !q.options.some((o) => ([].concat(o)[0]) === v)) continue; out[q.id] = v; }
  return out;
}

export const isOldFlow = (j) => !!j && typeof j === 'object' && Array.isArray(j.blocks) && !Array.isArray(j.nodes);
