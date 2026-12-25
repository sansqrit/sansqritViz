/**
 * src/flow/problems500.js — 500 practical problem statements across 20 diverse domains,
 * each paired with a runnable visual Flow block solution and a compilable BPMN->Rust representation.
 */
import { generateRustWorkflow } from '../bpmn/rust_codegen.js';

function makeFlowGraph(name, about, vars, nodes, links) {
  return { version: 5, name, about, vars, nodes, links };
}

/** Build a clean linear/branching Flow + BPMN graph that validates and runs in src/flow/engine.js. */
function buildRuleFlow({ name, about, vars, rules, otherwise, expr, into, cond, yesTitle, noTitle }) {
  const nodes = [
    { id: 'n1', type: 'start', x: 60, y: 140, params: {} },
    { id: 'n2', type: 'bpmn_business_rules', x: 260, y: 140, params: { rules: JSON.stringify(rules), otherwise: JSON.stringify(otherwise) } },
    { id: 'n3', type: 'bpmn_script_task', x: 500, y: 140, params: { language: 'expression', code: expr, into, mode: 'rows' } },
    { id: 'n4', type: 'bpmn_gateway_route', x: 740, y: 140, params: { condition: cond } },
    { id: 'n5', type: 'show_table', x: 980, y: 70, params: { title: yesTitle || 'Escalated / Matched' } },
    { id: 'n6', type: 'show_table', x: 980, y: 220, params: { title: noTitle || 'Standard / Passed' } },
  ];
  const links = [
    { id: 'l1', from: 'n1', out: 'out', to: 'n2', in: 'in' },
    { id: 'l2', from: 'n2', out: 'out', to: 'n3', in: 'in' },
    { id: 'l3', from: 'n3', out: 'out', to: 'n4', in: 'in' },
    { id: 'l4', from: 'n4', out: 'yes', to: 'n5', in: 'in' },
    { id: 'l5', from: 'n4', out: 'no', to: 'n6', in: 'in' },
  ];
  return makeFlowGraph(name, about, vars, nodes, links);
}

function buildEngineFlow({ name, about, vars, operation, payload, expr, into }) {
  const nodes = [
    { id: 'n1', type: 'start', x: 60, y: 140, params: {} },
    { id: 'n2', type: 'bpmn_service_task', x: 280, y: 140, params: { kind: 'engine', operation, payload: JSON.stringify(payload), into: 'eng' } },
    { id: 'n3', type: 'bpmn_script_task', x: 540, y: 140, params: { language: 'expression', code: expr, into, mode: 'first' } },
    { id: 'n4', type: 'show_table', x: 780, y: 140, params: { title: name } },
  ];
  const links = [
    { id: 'l1', from: 'n1', out: 'out', to: 'n2', in: 'in' },
    { id: 'l2', from: 'n3', out: 'out', to: 'n4', in: 'in' },
  ];
  // n1 -> n3 carries vars, n2 runs engine op in parallel and shows table
  links.push({ id: 'l0', from: 'n1', out: 'out', to: 'n3', in: 'in' });
  nodes.push({ id: 'n5', type: 'show_table', x: 540, y: 270, params: { title: `${operation} output` } });
  links.push({ id: 'l4', from: 'n2', out: 'out', to: 'n5', in: 'in' });
  return makeFlowGraph(name, about, vars, nodes, links);
}

function buildQuantumFlow({ name, about, vars, algoType, shots, nQubits }) {
  const circNode = algoType === 'ghz'
    ? { id: 'n1', type: 'algo_ghz', x: 60, y: 140, params: { n: nQubits || 3 } }
    : { id: 'n1', type: 'algo_bell', x: 60, y: 140, params: {} };
  const nodes = [
    circNode,
    { id: 'n2', type: 'simulate', x: 300, y: 140, params: { shots: shots || 512, seed: 7 } },
    { id: 'n3', type: 'bpmn_gateway_route', x: 540, y: 140, params: { condition: 'count > 50' } },
    { id: 'n4', type: 'show_table', x: 780, y: 80, params: { title: 'Dominant States' } },
    { id: 'n5', type: 'show_table', x: 780, y: 210, params: { title: 'Tail States' } },
  ];
  const links = [
    { id: 'l1', from: 'n1', out: 'circuit', to: 'n2', in: 'circuit' },
    { id: 'l2', from: 'n2', out: 'out', to: 'n3', in: 'in' },
    { id: 'l3', from: 'n3', out: 'yes', to: 'n4', in: 'in' },
    { id: 'l4', from: 'n3', out: 'no', to: 'n5', in: 'in' },
  ];
  return makeFlowGraph(name, about, vars, nodes, links);
}

function buildSpinFlow({ name, about, vars, model, sites, j, h }) {
  const nodes = [
    { id: 'n1', type: 'spin_model', x: 60, y: 140, params: { model: model || 'ising', sites: sites || 2, j: j ?? 1, h: h ?? 1 } },
    { id: 'n2', type: 'lowest_energy', x: 300, y: 140, params: {} },
    { id: 'n3', type: 'show_table', x: 540, y: 140, params: { title: name } },
  ];
  const links = [
    { id: 'l1', from: 'n1', out: 'out', to: 'n2', in: 'in' },
    { id: 'l2', from: 'n2', out: 'out', to: 'n3', in: 'in' },
  ];
  return makeFlowGraph(name, about, vars, nodes, links);
}

/** Build a compilable BPMN 2.0 process equivalent for any problem so it compiles to Flowable-style Rust. */
function toCompilableBpmn(prob, spec) {
  const nodes = [
    { id: 'pool1', type: 'participant', name: `${prob.domain} Pool`, x: 20, y: 20, w: 720, h: 180, config: {} },
    { id: 'lane1', type: 'lane', parentId: 'pool1', name: 'Automated Execution', x: 52, y: 20, w: 688, h: 180, config: {} },
    { id: 's', type: 'startEvent', name: 'Start', x: 80, y: 92, w: 36, h: 36, config: {} },
  ];
  const flows = [];
  let prev = 's';
  if (spec.kind === 'rule') {
    nodes.push({ id: 'r', type: 'businessRuleTask', name: 'Apply Rules', x: 160, y: 70, w: 120, h: 80, config: { rules: spec.rules, otherwise: spec.otherwise } });
    nodes.push({ id: 'sc', type: 'scriptTask', name: 'Compute Output', x: 320, y: 70, w: 120, h: 80, config: { language: 'expression', code: spec.expr, into: spec.into } });
    nodes.push({ id: 'g', type: 'exclusiveGateway', name: 'Threshold?', x: 480, y: 85, w: 50, h: 50, config: {} });
    nodes.push({ id: 'e', type: 'endEvent', name: 'Done', x: 590, y: 92, w: 36, h: 36, config: {} });
    flows.push(
      { id: 'f1', kind: 'sequenceFlow', from: 's', to: 'r' },
      { id: 'f2', kind: 'sequenceFlow', from: 'r', to: 'sc' },
      { id: 'f3', kind: 'sequenceFlow', from: 'sc', to: 'g' },
      { id: 'f4', kind: 'sequenceFlow', from: 'g', to: 'e', condition: spec.cond },
      { id: 'f5', kind: 'sequenceFlow', from: 'g', to: 'e', default: true },
    );
  } else if (spec.kind === 'engine') {
    nodes.push({ id: 'svc', type: 'serviceTask', name: spec.operation, x: 180, y: 70, w: 130, h: 80, config: { kind: 'engine', operation: spec.operation, payload: spec.payload, into: 'eng' } });
    nodes.push({ id: 'sc', type: 'scriptTask', name: 'Summarize', x: 360, y: 70, w: 120, h: 80, config: { language: 'expression', code: spec.expr, into: spec.into } });
    nodes.push({ id: 'e', type: 'endEvent', name: 'Done', x: 540, y: 92, w: 36, h: 36, config: {} });
    flows.push(
      { id: 'f1', kind: 'sequenceFlow', from: 's', to: 'svc' },
      { id: 'f2', kind: 'sequenceFlow', from: 'svc', to: 'sc' },
      { id: 'f3', kind: 'sequenceFlow', from: 'sc', to: 'e' },
    );
  } else {
    nodes.push({ id: 'q', type: 'quantumTask', name: 'Quantum Step', x: 200, y: 70, w: 130, h: 80, config: { shots: spec.shots || 512, into: 'counts' } });
    nodes.push({ id: 'e', type: 'endEvent', name: 'Done', x: 420, y: 92, w: 36, h: 36, config: {} });
    flows.push({ id: 'f1', kind: 'sequenceFlow', from: 's', to: 'q' }, { id: 'f2', kind: 'sequenceFlow', from: 'q', to: 'e' });
  }
  return { version: 1, kind: 'bpmn', id: `Process_${prob.id}`, name: prob.title, variables: spec.vars || {}, nodes, flows };
}

const DOMAINS = [
  {
    domain: 'Finance & Portfolio Risk',
    topics: [
      'Equity VaR Hedge Ratio', 'Margin Call Escalation', 'FX Spread Arbitrage Gate', 'Bond Duration Rebalance', 'Credit Default Triage',
      'Options Delta Neutralizer', 'Treasury Liquidity Buffer', 'High-Frequency Slippage Cap', 'ETF Creation Basket Check', 'Crypto Volatility Circuit Breaker',
      'Repo Collateral Haircut', 'Dividend Capture Window', 'Cross-Border Settlement Fee', 'Prime Brokerage Leverage Cap', 'Sovereign Yield Curve Steepener',
      'Mortgage Prepayment Risk', 'Corporate Bond Spread Alert', 'Intraday Drawdown Stop', 'Algorithmic TWAP Slicer', 'Pension Liability Match',
      'Commodity Futures Roll', 'M&A Arbitrage Spread', 'Private Credit Covenant Check', 'AML Wire Velocity Filter', 'Portfolio Knapsack Optimizer',
    ],
    buildSpec: (i, topic) => (i % 5 === 4
      ? {
          kind: 'engine',
          operation: 'optimize_model',
          payload: { model: { sense: 'max', variables: ['asset_a', 'asset_b', 'asset_c', 'asset_d'], objective: { linear: [10 + (i % 4), 7, 6, 4] }, constraints: [{ name: 'risk_cap', terms: [[0, 5], [1, 4], [2, 3], [3, 2]], op: '<=', rhs: 8 + (i % 3) }] } },
          vars: { capital: 100000 + i * 5000, fee_bps: 12 },
          expr: 'capital * (1 - fee_bps / 10000)',
          into: 'net_capital',
          statement: `Optimize a 4-asset ${topic} allocation under a linear risk budget (<= ${8 + (i % 3)}) for $${(100000 + i * 5000).toLocaleString()} capital after ${12} bps fees.`,
        }
      : {
          kind: 'rule',
          vars: { exposure: 50000 + i * 4000, volatility: +(0.12 + (i % 6) * 0.04).toFixed(2) },
          rules: [
            { name: 'high_risk', when: 'volatility >= 0.22', then: { tier: 'hedged', hedge_pct: 0.35 } },
            { name: 'moderate', when: 'volatility >= 0.15', then: { tier: 'balanced', hedge_pct: 0.15 } },
          ],
          otherwise: { tier: 'unhedged', hedge_pct: 0.05 },
          expr: 'exposure * (1 - hedge_pct)',
          into: 'net_exposure',
          cond: 'volatility >= 0.22',
          statement: `Given portfolio exposure $${(50000 + i * 4000).toLocaleString()} and volatility ${(0.12 + (i % 6) * 0.04).toFixed(2)}, classify ${topic} risk tier, compute net exposure, and route high-volatility positions for hedging.`,
        }),
  },
  {
    domain: 'Logistics & Fleet Routing',
    topics: [
      'Last-Mile Van Dispatch', 'Cold-Chain Pharma Routing', 'Port Container Berth Slot', 'Drone Battery Swap Range', 'Cross-Dock Pallet Merge',
      'Hazmat Corridor Compliance', 'Same-Day Courier Cutoff', 'Rail Yard Switching Plan', 'Air Cargo Weight Balance', 'Reverse Logistics Returns',
      'Grocery Perishable Window', 'Fuel Surcharge Threshold', 'Toll-Avoidance Route Split', 'Warehouse Dock Congestion', 'Intermodal Transfer Delay',
      'Tire Wear Maintenance Trigger', 'Customs Manifest Hold', 'Peak Season Surge Fleet', 'Autonomous Yard Tractor', 'Regional Hub Consolidation',
      'Hospital Blood Bank Courier', 'Construction Material Drop', 'E-Bike Micro-Hub Routing', 'Border Inspection Queue', 'Multi-Stop VRP Solver',
    ],
    buildSpec: (i, topic) => (i % 5 === 4
      ? {
          kind: 'engine',
          operation: 'vehicle_routing',
          payload: { locations: [[0, 0], [2, 1], [3, 4], [-1, 3], [-3, -2], [1, -3]], demands: [0, 2, 3, 2, 4, 1], capacity: 6 + (i % 3) },
          vars: { base_cost: 420 + i * 15, fuel_idx: 1.08 },
          expr: 'base_cost * fuel_idx',
          into: 'total_cost',
          statement: `Solve capacitated ${topic} (capacity ${6 + (i % 3)}) across 5 customer stops and compute fuel-adjusted dispatch cost from $${420 + i * 15} base.`,
        }
      : {
          kind: 'rule',
          vars: { distance_km: 80 + i * 12, load_kg: 400 + (i % 5) * 250 },
          rules: [
            { name: 'heavy_long', when: 'load_kg >= 1000', then: { class: 'heavy_truck', rate: 2.4 } },
            { name: 'regional', when: 'distance_km >= 150', then: { class: 'sprinter_van', rate: 1.6 } },
          ],
          otherwise: { class: 'local_ev', rate: 1.1 },
          expr: 'distance_km * rate',
          into: 'trip_cost',
          cond: 'load_kg >= 1000',
          statement: `Assign vehicle class and per-km tariff for ${topic} with ${80 + i * 12} km distance and ${400 + (i % 5) * 250} kg payload.`,
        }),
  },
  {
    domain: 'Healthcare & Drug Discovery',
    topics: [
      'Molecular Ligand Binding', 'ICU Triage Acuity Score', 'Sepsis Early Warning', 'Radiology Queue Priority', 'Chemotherapy Dose Cap',
      'Blood Bank Compatibility', 'OR Scheduling Conflict', 'Clinical Trial Arm Split', 'Antibiotic Stewardship Rule', 'Readmission Risk Gate',
      'Insulin Titration Protocol', 'Stroke Door-to-Needle', 'Biobank Cold Storage Alert', 'Genomic Variant Filter', 'Telehealth Escalation',
      'Vaccine Cold-Chain Check', 'ER Wait-Time Diversion', 'Pathology Stain Turnaround', 'Anesthesia Risk Stratify', 'Organ Transplant Match',
      'Wearable Arrhythmia Triage', 'Dialysis Slot Allocation', 'Pharmacovigilance Signal', 'NICU Staffing Ratio', 'H2 Binding VQE Screen',
    ],
    buildSpec: (i, topic) => (i % 5 === 4
      ? {
          kind: 'engine',
          operation: 'molecular_vqe',
          payload: { atoms: [['H', 0, 0, 0], ['H', 0, 0, +(0.70 + (i % 4) * 0.04).toFixed(4)]], method: 'uccsd' },
          vars: { target_kcal: -620, dose_mg: 50 + i * 5 },
          expr: 'dose_mg * 1.25',
          into: 'adjusted_dose',
          statement: `Run UCCSD molecular VQE at bond length ${(0.70 + (i % 4) * 0.04).toFixed(4)} Å for ${topic} and compute adjusted assay dosing from ${50 + i * 5} mg.`,
        }
      : {
          kind: 'rule',
          vars: { acuity: 1 + (i % 5), heart_rate: 72 + (i % 7) * 10 },
          rules: [
            { name: 'critical', when: 'acuity >= 4', then: { ward: 'icu', sla_min: 5 } },
            { name: 'urgent', when: 'heart_rate >= 110', then: { ward: 'step_down', sla_min: 15 } },
          ],
          otherwise: { ward: 'general', sla_min: 45 },
          expr: 'sla_min * 60',
          into: 'sla_seconds',
          cond: 'acuity >= 4',
          statement: `Classify ${topic} patient routing (acuity ${1 + (i % 5)}, HR ${72 + (i % 7) * 10} bpm) into ICU/step-down/general SLA tiers.`,
        }),
  },
  {
    domain: 'Energy & Smart Grid',
    topics: [
      'Microgrid Peak Shaving', 'Solar Inverter Curtailment', 'EV Fast-Charger Load Cap', 'Battery SoC Arbitrage', 'Transformer Thermal Guard',
      'Wind Turbine Pitch Limit', 'Substation Frequency Droop', 'Demand Response Bidding', 'Hydro Spillway Gate', 'District Heating Dispatch',
      'Smart Meter Tamper Alert', 'Grid Tie-Line Congestion', 'Diesel Backup Failover', 'V2G Discharge Pricing', 'Transmission Loss Budget',
      'Data Center PUE Throttle', 'Green Hydrogen Electrolyzer', 'Subsea Cable Fault Isolate', 'Reactive Power Compensation', 'Day-Ahead Unit Commit',
      'Rooftop PV Net Metering', 'Pumped Hydro Storage Cycle', 'Black-Start Sequence', 'Carbon Intensity Dispatch', 'Grid Frequency Stabilization',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { load_mw: 120 + i * 8, soc_pct: 20 + (i % 6) * 12 },
      rules: [
        { name: 'peak_discharge', when: 'load_mw >= 220', then: { mode: 'discharge', tariff: 185 } },
        { name: 'charge_surplus', when: 'soc_pct <= 40', then: { mode: 'charge', tariff: 45 } },
      ],
      otherwise: { mode: 'standby', tariff: 90 },
      expr: 'load_mw * tariff',
      into: 'dispatch_cost',
      cond: 'load_mw >= 220',
      statement: `Control ${topic} under ${120 + i * 8} MW grid load and ${20 + (i % 6) * 12}% battery SoC, choosing discharge/charge/standby tariff.`,
    }),
  },
  {
    domain: 'Manufacturing & Job-Shop',
    topics: [
      'CNC Spindle Wear Alert', 'Wafer Fab Lot Priority', 'PCB Solder Defect Gate', 'Paint Booth Humidity Cap', 'Injection Mold Cycle Time',
      'Weld Seam Ultrasonic Pass', 'AGV Parts Replenishment', 'Cleanroom Particle Alarm', 'Steel Mill Furnace Temp', 'Packaging Line Jam Triage',
      'Battery Cell Formation', 'Turbine Blade Tolerance', '3D Print Thermal Warp', 'Conveyor Bottleneck Split', 'Supplier Lot Quarantine',
      'Torque Wrench Calibration', 'Laser Cutter Kerf Offset', 'Pharma Vial Fill Weight', 'Glass Annealing Ramp', 'Textile Dye Batch Match',
      'SMT Pick-Place Feeder', 'Foundry Pour Scheduling', 'Hydraulic Press Pressure', 'OEE Downtime Escalation', 'Job-Shop Machine Schedule',
    ],
    buildSpec: (i, topic) => (i % 5 === 4
      ? {
          kind: 'engine',
          operation: 'job_shop',
          payload: { jobs: [[[0, 3], [1, 2], [2, 2]], [[0, 2], [2, 1], [1, 4]], [[1, 4], [2, 3]]] },
          vars: { shift_hours: 8, target_units: 120 + i * 4 },
          expr: 'target_units / shift_hours',
          into: 'units_per_hour',
          statement: `Schedule 3-machine ${topic} makespan on sqv-engine and compute required hourly throughput for ${120 + i * 4} units/shift.`,
        }
      : {
          kind: 'rule',
          vars: { defect_ppm: 150 + (i % 7) * 90, temp_c: 68 + (i % 5) * 6 },
          rules: [
            { name: 'quarantine', when: 'defect_ppm >= 500', then: { action: 'hold_lot', scrap_pct: 0.12 } },
            { name: 'recalibrate', when: 'temp_c >= 85', then: { action: 'tune', scrap_pct: 0.04 } },
          ],
          otherwise: { action: 'release', scrap_pct: 0.01 },
          expr: 'defect_ppm * scrap_pct',
          into: 'weighted_risk',
          cond: 'defect_ppm >= 500',
          statement: `Evaluate ${topic} quality gate at ${150 + (i % 7) * 90} PPM defects and ${68 + (i % 5) * 6}°C process temperature.`,
        }),
  },
  {
    domain: 'Telecom & Network Routing',
    topics: [
      '5G URLLC Slice Admission', 'BGP Prefix Flap Dampening', 'CDN Edge Cache Eviction', 'Fiber Cut Reroute', 'VoIP Jitter Buffer Cap',
      'Cell Tower Power Sleep', 'MPLS Traffic Engineering', 'DDoS Scrubbing Redirect', 'Satellite Handover Trigger', 'DNS Anycast Health Gate',
      'SD-WAN WAN-Failover', 'eSIM Provisioning Retry', 'LoRaWAN Duty-Cycle Cap', 'Core Router Bufferbloat', 'Subsea Latency SLA',
      'Roaming Fraud Velocity', 'NFV Pod Scale-Out', 'Optical Wavelength Groom', 'Wi-Fi 7 Channel Width', 'Peering Congestion Split',
      'IoT MQTT Broker Shard', 'SIP Trunk Overflow', 'Quic 0-RTT Fallback', 'Packet Loss SLA Credit', 'Repeater Chain Fidelity',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { latency_ms: 12 + (i % 8) * 9, loss_pct: +(0.1 + (i % 5) * 0.4).toFixed(2) },
      rules: [
        { name: 'sla_breach', when: 'loss_pct >= 1.0', then: { route: 'backup_mpls', credit_usd: 250 } },
        { name: 'high_lat', when: 'latency_ms >= 50', then: { route: 'edge_offload', credit_usd: 50 } },
      ],
      otherwise: { route: 'primary', credit_usd: 0 },
      expr: 'latency_ms + loss_pct * 20',
      into: 'quality_penalty',
      cond: 'loss_pct >= 1.0',
      statement: `Route ${topic} traffic at ${12 + (i % 8) * 9} ms latency and ${(0.1 + (i % 5) * 0.4).toFixed(2)}% packet loss with SLA credit rules.`,
    }),
  },
  {
    domain: 'Cybersecurity & Fraud Ops',
    topics: [
      'Card Velocity Fraud Gate', 'Zero-Trust MFA Step-Up', 'Ransomware Entropy Alert', 'SSH Brute-Force Lockout', 'API Token Leak Revoke',
      'Impossible Travel Login', 'Privilege Escalation Audit', 'Phishing Link Quarantine', 'Cloud S3 Public Bucket', 'SQLi WAF Rule Trigger',
      'Insider Exfiltration Cap', 'Certificate Expiry Escalate', 'DNS Tunneling Detection', 'BGP Hijack Alert', 'Container CVE Block',
      'OAuth Scope Creep Check', 'Payment Chargeback Triage', 'Botnet Credential Stuff', 'KMS Key Rotation Gate', 'SIEM Alert Correlation',
      'Webhook HMAC Failure', 'Vendor SOC2 Compliance', 'Shadow IT SaaS Block', 'Endpoint Isolation Gate', 'RBAC Policy Check',
    ],
    buildSpec: (i, topic) => (i % 5 === 4
      ? {
          kind: 'engine',
          operation: 'policy_check',
          payload: { roles: { analyst: ['read', 'propose'], lead: ['read', 'propose', 'write'] }, user: { name: `sec_${i}`, roles: ['lead'] }, action: 'write', approval_required: ['write'], records: 20 + i },
          vars: { risk_score: 0.45 + (i % 5) * 0.12, alerts: 3 + (i % 4) },
          expr: 'risk_score * alerts',
          into: 'threat_index',
          statement: `Verify ${topic} RBAC authorization via sqv-engine policy_check across ${20 + i} records and score ${3 + (i % 4)} alerts.`,
        }
      : {
          kind: 'rule',
          vars: { risk_score: +(0.35 + (i % 6) * 0.12).toFixed(2), attempts: 2 + (i % 7) },
          rules: [
            { name: 'block', when: 'risk_score >= 0.80', then: { verdict: 'block', severity: 3 } },
            { name: 'challenge', when: 'attempts >= 5', then: { verdict: 'mfa_stepup', severity: 2 } },
          ],
          otherwise: { verdict: 'allow', severity: 1 },
          expr: 'risk_score * 100',
          into: 'risk_pct',
          cond: 'risk_score >= 0.80',
          statement: `Score ${topic} event (risk ${(0.35 + (i % 6) * 0.12).toFixed(2)}, ${2 + (i % 7)} attempts) into allow/MFA-step-up/block.`,
        }),
  },
  {
    domain: 'Retail & Dynamic Pricing',
    topics: [
      'Perishable Markdown Curve', 'Safety Stock Reorder', 'Competitor Price Match', 'Flash-Sale Cart Lock', 'Seasonal Clearance Tier',
      'Bundle Margin Guardrail', 'Store Transfer Balance', 'VIP Early Access Gate', 'Gift Card Velocity Cap', 'BOPIS Curbside Slot',
      'Supplier MOQ Split', 'Shrinkage Audit Trigger', 'Holiday Surge Staffing', 'Loyalty Point Burn Cap', 'Private Label Margin',
      'Size-Curve Replenishment', 'Dead-Stock Liquidation', 'Omnichannel Split-Ship', 'Dynamic Delivery Fee', 'Promo Stack Prevention',
      'Backorder ETA Promise', 'Wholesale Tier Rebate', 'Pop-Up Store Allocation', 'Warranty Attach Upsell', 'Markdown Elasticity Test',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { stock_days: 3 + (i % 9) * 3, margin_pct: +(0.18 + (i % 5) * 0.06).toFixed(2) },
      rules: [
        { name: 'clearance', when: 'stock_days >= 21', then: { discount: 0.25, action: 'markdown' } },
        { name: 'reorder', when: 'stock_days <= 5', then: { discount: 0.0, action: 'reorder' } },
      ],
      otherwise: { discount: 0.05, action: 'hold' },
      expr: 'margin_pct - discount',
      into: 'net_margin',
      cond: 'stock_days >= 21',
      statement: `Compute ${topic} pricing action for ${3 + (i % 9) * 3} days of inventory and ${(0.18 + (i % 5) * 0.06).toFixed(2)} gross margin.`,
    }),
  },
  {
    domain: 'Aerospace & Satellite Ops',
    topics: [
      'LEO Downlink Pass Window', 'Reaction Wheel Desaturate', 'Orbital Debris Avoidance', 'Launch Wind Shear Abort', 'Solar Array Eclipse Power',
      'Star Tracker Blindness', 'Fuel-Optimal Hohmann Burn', 'Flight Crew Duty Limit', 'Runway Crosswind Gate', 'Cargo CG Trim Balance',
      'ADS-B Trajectory Conflict', 'Thermal Blanket Heater', 'Transponder Squawk Alert', 'Cabin Pressure Relief', 'APU Maintenance Interval',
      'De-Icing Holdover Timer', 'Turbulence Reroute Fuel', 'Payload Mass Margin', 'Telemetry Packet Drop', 'Ground Station Handover',
      'Cryo Boil-Off Venting', 'Attitude Thruster Pulse', 'Airspace TFR Avoidance', 'Turnaround Gate Delay', 'LEO Constellation Sync',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { delta_v: 12 + (i % 7) * 5, power_pct: 35 + (i % 6) * 10 },
      rules: [
        { name: 'burn_now', when: 'delta_v >= 30', then: { mode: 'thruster_burn', reserve: 0.2 } },
        { name: 'conserve', when: 'power_pct <= 45', then: { mode: 'sun_point', reserve: 0.35 } },
      ],
      otherwise: { mode: 'nominal', reserve: 0.1 },
      expr: 'delta_v * (1 + reserve)',
      into: 'budgeted_dv',
      cond: 'delta_v >= 30',
      statement: `Plan ${topic} maneuver with ${12 + (i % 7) * 5} m/s delta-v and ${35 + (i % 6) * 10}% power state.`,
    }),
  },
  {
    domain: 'Quantum Chemistry & Materials',
    topics: [
      'Ising 2-Site Ground Energy', 'Ising 4-Site Spin Chain', 'Heisenberg Dimer Gap', 'XY Spin-Chain Magnet', 'Transverse Field Sweep',
      'H2 Dissociation Curve', 'LiH Dipole Ground State', 'Catalyst Activation Barrier', 'Battery Cathode Redox', 'Superconductor Pairing Gap',
      'Spin-Lattice Ring Model', 'Antiferromagnetic J-Coupling', 'Magnon Dispersion Check', 'Zeeman Splitting Shift', 'Kondo Impurity Coupling',
      'Polymer Bandgap Estimate', 'MOF CO2 Adsorption', 'Solar Dye HOMO-LUMO', 'Perovskite Defect Energy', 'Graphene Edge State',
      'Peierls Distortion Check', 'Hubbard Half-Filling', 'Spin-Orbit Coupling Gap', 'Exciton Binding Energy', 'Heisenberg 3-Site Frustrated',
    ],
    buildSpec: (i, topic) => ({
      kind: 'spin',
      model: i % 3 === 0 ? 'heisenberg' : 'ising',
      sites: 2 + (i % 3),
      j: +(0.5 + (i % 4) * 0.5).toFixed(1),
      h: +(0.5 + (i % 5) * 0.4).toFixed(1),
      vars: { sites: 2 + (i % 3) },
      statement: `Compute exact ground-state energy of ${topic} (${i % 3 === 0 ? 'Heisenberg' : 'Ising'}, ${2 + (i % 3)} sites, J=${(0.5 + (i % 4) * 0.5).toFixed(1)}, h=${(0.5 + (i % 5) * 0.4).toFixed(1)}).`,
    }),
  },
  {
    domain: 'Quantum Error Correction',
    topics: [
      'Bit-Flip Code Distance 3', 'Steane 7-Qubit Syndrome', 'Surface Code d=3 Footprint', 'Surface Code d=5 Footprint', 'Magic State T-Factory',
      'Repetition Code Threshold', 'Pauli Frame Tracking', 'Lattice Surgery CNOT', 'Readout Confusion Matrix', 'Depolarizing Error Budget',
      'Measurement Error Rounds', 'Ancilla Reset Latency', 'Logical Idle Fidelity', 'T-Count Resource Bound', 'Code Capacity Sweep',
      'Phenomenological Noise', 'Circuit-Level Threshold', 'Cultivation Yield Check', 'Bosonic Cat-Code Parity', 'LDPC Tanner Graph',
      'Decoder Latency Cap', 'Syndrome Extraction Depth', 'Fault-Tolerant Toffoli', 'Qubit Overhead Estimate', 'Zero-Noise Extrapolation',
    ],
    buildSpec: (i, topic) => (i % 4 === 3
      ? {
          kind: 'engine',
          operation: 'readout_mitigation',
          payload: { p01: 0.02, p10: 0.05, counts: { '00': 480, '11': 450, '01': 40, '10': 30 } },
          vars: { distance: 3 + (i % 3) * 2, phys_err: 0.002 },
          expr: 'distance * distance * 2 - 1',
          into: 'physical_qubits',
          statement: `Mitigate readout confusion and estimate physical qubit count (2d²-1 for d=${3 + (i % 3) * 2}) for ${topic}.`,
        }
      : {
          kind: 'rule',
          vars: { phys_err: +(0.001 + (i % 6) * 0.002).toFixed(3), distance: 3 + (i % 4) * 2 },
          rules: [
            { name: 'above_thresh', when: 'phys_err >= 0.009', then: { status: 'unsafe', next_d: 9 } },
            { name: 'increase_d', when: 'phys_err >= 0.004', then: { status: 'scale_d', next_d: 7 } },
          ],
          otherwise: { status: 'below_threshold', next_d: 3 },
          expr: 'next_d * next_d * 2',
          into: 'qubit_budget',
          cond: 'phys_err >= 0.009',
          statement: `Evaluate ${topic} at physical error rate ${(0.001 + (i % 6) * 0.002).toFixed(3)} and distance ${3 + (i % 4) * 2}, sizing logical qubit budget.`,
        }),
  },
  {
    domain: 'Quantum Machine Learning',
    topics: [
      'Bell Feature Entangler', 'GHZ 3-Qubit Classifier', 'GHZ 4-Qubit Parity', 'Quantum Kernel Matrix', 'VQC Binary Margin',
      'Barren Plateau Gradient', 'Born Machine Sampling', 'Data Re-Uploading Layer', 'Hardware-Efficient Ansatz', 'QAOA MaxCut Embedding',
      'Shot-Noise Variance Cap', 'Kernel Alignment Score', 'Amplitude Encoding Norm', 'Angle Encoding Scaling', 'Quantum Autoencoder Loss',
      'Reinforcement Policy Circuit', 'Fairness Parity Audit', 'Stream QML Inference', 'Regularized Cost Landscape', 'Swap-Test Overlap',
      'Expressibility Entropy', 'Entangling Capability', 'Readout-Mitigated VQC', 'Hybrid Adam Step', 'Quantum Anomaly Score',
    ],
    buildSpec: (i, topic) => ({
      kind: 'quantum',
      algoType: i % 2 === 0 ? 'bell' : 'ghz',
      nQubits: 3 + (i % 2),
      shots: 256 + (i % 4) * 256,
      vars: { shots: 256 + (i % 4) * 256 },
      statement: `Sample ${topic} (${i % 2 === 0 ? '2-qubit Bell' : `${3 + (i % 2)}-qubit GHZ`}, ${256 + (i % 4) * 256} shots) and filter dominant measurement bitstrings.`,
    }),
  },
  {
    domain: 'Quantum Hardware & Compilation',
    topics: [
      'IBM Basis Lowering', 'SWAP Routing Overhead', 'Line-5 Coupling Map', 'Heavy-Hex Transpiler', 'QPU Tariff Optimizer',
      'Calibration Drift Check', 'T1/T2 Decoherence Budget', 'CX Gate Depth Cap', 'Mid-Circuit Reset Sync', 'QIR Profile Validation',
      'OpenQASM 3.0 Export', 'Parameter Binding Sweep', 'Unitary Equivalence Check', 'Clifford T-Count Reduce', 'Gate Fusion Pass',
      'Pulse Schedule Duration', 'Crosstalk Mitigation', 'Emulator Twin Fidelity', 'Shot Budget Allocation', 'Queue Wait Timeout',
      'Idempotency Job Retry', 'Multi-QPU Load Balance', 'Circuit Fingerprint Hash', 'Symmetric Parity Postselect', 'Compile Verification Gate',
    ],
    buildSpec: (i, topic) => (i % 4 === 3
      ? {
          kind: 'engine',
          operation: 'backend_choice',
          payload: {
            circuit: { qubits: 2, ops: [{ gate: 'h', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }] },
            shots: 1000 + i * 100,
            prefer: 'cheapest',
            today: '2026-01-20',
            devices: [{ name: 'sim-A', qubits: 5, basis: ['rz', 'sx', 'cx'], calibrated_at: 1799990000 }],
            tariffs: [{ provider: 'example', device: 'sim-A', per_shot: 0.001, per_task: 0.2, read: '2026-01-02', source: 'contract', queue_minutes: 4 }],
            budget: { max_spend: 10 },
          },
          vars: { shots: 1000 + i * 100, max_spend: 10 },
          expr: 'shots * 0.001 + 0.2',
          into: 'est_spend',
          statement: `Select cheapest valid QPU for ${topic} (${1000 + i * 100} shots, $10 max spend) and estimate job tariff.`,
        }
      : {
          kind: 'quantum',
          algoType: 'ghz',
          nQubits: 2 + (i % 3),
          shots: 512,
          vars: { qubits: 2 + (i % 3) },
          statement: `Compile and simulate ${topic} across ${2 + (i % 3)} qubits at 512 shots, separating high-count outcomes.`,
        }),
  },
  {
    domain: 'Climate & Carbon Markets',
    topics: [
      'Carbon Offset Additionality', 'Scope-3 Freight Footprint', 'Reservoir Spillway Release', 'Wildfire Spread Risk', 'Urban Heat Island Cap',
      'Coastal Surge Barrier', 'Methane Leak Penalty', 'Reforestation Survival', 'Solar Albedo Credit', 'DAC Energy Breakeven',
      'Aquifer Drawdown Limit', 'Air Quality AQI Alert', 'Wind Wake Loss Model', 'Building HVAC Retrofit', 'Green Bond Verification',
      'Soil Carbon Sequestration', 'Ocean Acidification Index', 'Glacier Melt Runoff', 'EV Fleet Emissions Delta', 'Circular Plastics Credit',
      'Grid Marginal Emissions', 'Floodplain Insurance Gate', 'Drought Crop Indemnity', 'ESG Scope-1 Audit', 'Cap-and-Trade Auction',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { co2_tons: 100 + i * 25, price_per_ton: 45 + (i % 5) * 8 },
      rules: [
        { name: 'high_emit', when: 'co2_tons >= 450', then: { tier: 'offset_required', surcharge: 1.25 } },
        { name: 'medium', when: 'co2_tons >= 250', then: { tier: 'monitored', surcharge: 1.05 } },
      ],
      otherwise: { tier: 'compliant', surcharge: 1.0 },
      expr: 'co2_tons * price_per_ton * surcharge',
      into: 'carbon_cost',
      cond: 'co2_tons >= 450',
      statement: `Price ${topic} compliance for ${100 + i * 25} tCO2e at $${45 + (i % 5) * 8}/ton with tier surcharges.`,
    }),
  },
  {
    domain: 'Cloud & Kubernetes Orchestration',
    topics: [
      'HPA Pod Scale-Out', 'Spot Instance Preemption', 'GPU Queue Admission', 'Cold-Start Warm Pool', 'Multi-Region Failover',
      'Egress Bandwidth Cap', 'OOMKill Memory Bump', 'Canary Rollback Gate', 'DB Connection Pool Cap', 'Serverless Concurrency',
      'Log Retention Tiering', 'PVC Storage Autoexpand', 'Ingress Rate Limiter', 'Dead-Letter Queue Replay', 'Cache Hit-Ratio Alert',
      'CI Runner Queue Split', 'gRPC Deadline Budget', 'Service Mesh Circuit Break', 'Blue-Green Traffic Shift', 'KMS Envelope Cache',
      'Batch Job Bin-Packing', 'GPU MIG Partitioning', 'NAT Gateway Cost Cap', 'Trace Sampling Throttle', 'SLA Error Budget Burn',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { cpu_pct: 40 + (i % 7) * 9, queue_depth: 5 + (i % 6) * 12 },
      rules: [
        { name: 'scale_out', when: 'cpu_pct >= 80', then: { replicas: 8, tier: 'burst' } },
        { name: 'warm', when: 'queue_depth >= 40', then: { replicas: 4, tier: 'elevated' } },
      ],
      otherwise: { replicas: 2, tier: 'steady' },
      expr: 'replicas * 0.048',
      into: 'hourly_usd',
      cond: 'cpu_pct >= 80',
      statement: `Autoscale ${topic} at ${40 + (i % 7) * 9}% CPU and queue depth ${5 + (i % 6) * 12}, estimating hourly compute cost.`,
    }),
  },
  {
    domain: 'Insurance & Actuarial Pricing',
    topics: [
      'Auto Telematics Discount', 'Catastrophe Claim Triage', 'Homeowners Wildfire Tier', 'Health Deductible Split', 'Commercial Fleet Loss',
      'Workers Comp Mod Rate', 'Cyber Ransomware Rider', 'Marine Cargo Peril', 'Parametric Rain Payout', 'Life Underwriting Class',
      'Subrogation Recovery', 'Reserve Adequacy Check', 'Reinsurance Treaty Cap', 'Glass Claim Fast-Track', 'Rental Car Coverage',
      'Flood Zone Elevation', 'Travel Delay Indemnity', 'Professional Liability', 'Crop Hail Loss Adjust', 'Pet Policy Waiting Gate',
      'Fraud SIU Referral', 'Renewal Retention Cap', 'Umbrella Limit Tiering', 'Broker Commission Split', 'Loss Ratio Alert',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { claim_usd: 1500 + i * 600, loss_ratio: +(0.45 + (i % 6) * 0.08).toFixed(2) },
      rules: [
        { name: 'siu_review', when: 'loss_ratio >= 0.75', then: { track: 'adjuster_review', factor: 1.3 } },
        { name: 'standard', when: 'claim_usd >= 5000', then: { track: 'desk_audit', factor: 1.1 } },
      ],
      otherwise: { track: 'straight_through', factor: 1.0 },
      expr: 'claim_usd * factor',
      into: 'reserved_usd',
      cond: 'loss_ratio >= 0.75',
      statement: `Triage ${topic} ($${(1500 + i * 600).toLocaleString()} claim, ${(0.45 + (i % 6) * 0.08).toFixed(2)} loss ratio) and compute reserve.`,
    }),
  },
  {
    domain: 'Precision Agriculture',
    topics: [
      'Soil Moisture Irrigation', 'Nitrogen Side-Dress Rate', 'Frost Fan Activation', 'Greenhouse CO2 Injection', 'Dairy Cooling Mist',
      'Drone Fungicide Spray', 'Harvest Moisture Window', 'Grain Silo Aeration', 'Orchard Chill Hours', 'Hydroponic EC Balance',
      'Pasture Rotation Gate', 'Solar Pump Flow Control', 'Pollinator Weather Lock', 'Vineyard Deficit Irrigate', 'Poultry Barn Ventilation',
      'Seed Density Variable Rate', 'Compost Thermal Turn', 'Aquaculture Dissolved O2', 'Pesticide Drift Wind Cap', 'Tractor RTK Swath',
      'Cold Storage Ethylene', 'Silage Fermentation pH', 'Cover Crop Termination', 'Sorghum Heat Stress', 'Canal Weir Allocation',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { moisture_pct: 18 + (i % 8) * 5, temp_c: 4 + (i % 6) * 6 },
      rules: [
        { name: 'irrigate', when: 'moisture_pct <= 25', then: { valve: 'open', mm_water: 18 } },
        { name: 'frost_guard', when: 'temp_c <= 5', then: { valve: 'mist_guard', mm_water: 6 } },
      ],
      otherwise: { valve: 'closed', mm_water: 0 },
      expr: 'mm_water * 10',
      into: 'liters_per_10m2',
      cond: 'moisture_pct <= 25',
      statement: `Control ${topic} at ${18 + (i % 8) * 5}% soil moisture and ${4 + (i % 6) * 6}°C ambient temperature.`,
    }),
  },
  {
    domain: 'E-Commerce & Churn Triage',
    topics: [
      'Cart Abandonment Coupon', 'VIP Churn Win-Back', 'Return Abuse Velocity', 'Search Zero-Result Fix', 'Free-Shipping Threshold',
      'Checkout Fraud 3DS', 'Subscription Pause Offer', 'Review Spam Moderation', 'Wishlist Price-Drop Ping', 'Cross-Sell Margin Check',
      'First-Order Welcome', 'LTV Cohort Segment', 'Payment Retry Cadence', 'COD Order Verification', 'Bundle Discount Cap',
      'Referral Abuse Filter', 'Back-in-Stock Alert', 'Mobile App Push Cap', 'Loyalty Tier Upgrade', 'Flash-Drop Bot Filter',
      'Marketplace Seller SLA', 'Payout Holdback Gate', 'NPS Detractor Escalate', 'Upsell Propensity Gate', 'Gift Wrap Cutoff',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { cart_usd: 45 + i * 12, churn_prob: +(0.25 + (i % 6) * 0.12).toFixed(2) },
      rules: [
        { name: 'save_vip', when: 'churn_prob >= 0.70', then: { offer: '20_pct_credit', cost_pct: 0.2 } },
        { name: 'nudge', when: 'cart_usd >= 120', then: { offer: 'free_express', cost_pct: 0.08 } },
      ],
      otherwise: { offer: 'none', cost_pct: 0.0 },
      expr: 'cart_usd * (1 - cost_pct)',
      into: 'net_order_usd',
      cond: 'churn_prob >= 0.70',
      statement: `Select ${topic} retention offer for $${45 + i * 12} cart value and ${(0.25 + (i % 6) * 0.12).toFixed(2)} churn probability.`,
    }),
  },
  {
    domain: 'Robotics & Autonomous Systems',
    topics: [
      'LiDAR Emergency Brake', 'Battery Dock Return', 'Warehouse Tote Picker', 'Cobot Force-Torque Cap', 'AGV Corridor Yield',
      'Drone Wind Gust Abort', 'Welding Arm Path Check', 'Palletizer Grip Verify', 'Cleanroom Bot Sanitize', 'Lawn Rover Slope Lock',
      'Surgical Arm Tremor Filter', 'Quadruped Stair Gait', 'ROV Tether Tension Cap', 'Forklift Pedestrian Zone', 'Conveyor Vision Sort',
      'Bin-Picking Vacuum Loss', 'Fleet Traffic Deadlock', 'IMU Drift Recalibrate', 'Thermal Motor Derate', 'Doorway Width Clearance',
      'Charging Pad Alignment', 'E-Stop Reset Audit', 'Multi-Arm Collision Guard', 'Payload Center Shift', 'Telemetry Watchdog',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { obstacle_m: +(0.4 + (i % 7) * 0.5).toFixed(1), battery_pct: 12 + (i % 6) * 15 },
      rules: [
        { name: 'estop', when: 'obstacle_m <= 1.0', then: { cmd: 'emergency_stop', speed: 0.0 } },
        { name: 'dock', when: 'battery_pct <= 20', then: { cmd: 'return_dock', speed: 0.6 } },
      ],
      otherwise: { cmd: 'cruise', speed: 1.5 },
      expr: 'speed * 3.6',
      into: 'speed_kmh',
      cond: 'obstacle_m <= 1.0',
      statement: `Command ${topic} safety state at ${(0.4 + (i % 7) * 0.5).toFixed(1)} m clearance and ${12 + (i % 6) * 15}% battery.`,
    }),
  },
  {
    domain: 'Legal, Governance & Compliance',
    topics: [
      'GDPR Erasure SLA Gate', 'SOX Change Approval', 'NDA Renewal Escalation', 'Vendor DPA Audit', 'Export Control EAR Check',
      'HIPAA PHI Access Gate', 'PCI-DSS Key Rotation', 'SOC2 Evidence Collect', 'Contract Penalty Cap', 'Board Quorum Check',
      'Antitrust Filing Gate', 'Sanctions List Screen', 'IP Patent Annuity Due', 'Whistleblower Triage', 'ESG Supply Audit',
      'AI Act Risk Tiering', 'Cookie Consent Audit', 'Data Retention Purge', 'Subprocessor Notice', 'Incident 72h Breach Gate',
      'M&A Clean-Team Rule', 'Lobbying Gift Cap', 'Conflict of Interest', 'FOIA Redaction Check', 'ISO27001 Control Gate',
    ],
    buildSpec: (i, topic) => ({
      kind: 'rule',
      vars: { days_left: 2 + (i % 8) * 5, risk_tier: 1 + (i % 4) },
      rules: [
        { name: 'urgent_legal', when: 'days_left <= 7', then: { queue: 'general_counsel', priority: 1 } },
        { name: 'high_tier', when: 'risk_tier >= 3', then: { queue: 'compliance_board', priority: 2 } },
      ],
      otherwise: { queue: 'standard_ops', priority: 3 },
      expr: 'days_left * 24',
      into: 'hours_remaining',
      cond: 'days_left <= 7',
      statement: `Route ${topic} compliance obligation (${2 + (i % 8) * 5} days remaining, risk tier ${1 + (i % 4)}) to legal/compliance queue.`,
    }),
  },
];

let _cache = null;

/** Generate and cache all 500 practical problem statements with runnable & compilable solutions. */
export function getProblemBank() {
  if (_cache) return _cache;
  const list = [];
  let n = 0;
  for (const d of DOMAINS) {
    for (let i = 0; i < d.topics.length; i++) {
      n++;
      const id = `P${String(n).padStart(3, '0')}`;
      const topic = d.topics[i];
      const spec = d.buildSpec(i, topic);
      const difficulty = i % 3 === 0 ? 'Starter' : i % 3 === 1 ? 'Applied' : 'Advanced';
      const compileTarget = spec.kind === 'engine' ? 'Flow + sqv-engine + Rust' : spec.kind === 'quantum' || spec.kind === 'spin' ? 'Flow + Quantum + Rust' : 'Flow + BPMN + Rust';
      const title = `${topic}`;
      const about = spec.statement;
      let flow;
      if (spec.kind === 'rule') flow = buildRuleFlow({ name: title, about, ...spec });
      else if (spec.kind === 'engine') flow = buildEngineFlow({ name: title, about, ...spec });
      else if (spec.kind === 'quantum') flow = buildQuantumFlow({ name: title, about, ...spec });
      else flow = buildSpinFlow({ name: title, about, ...spec });

      list.push({
        id,
        domain: d.domain,
        title,
        statement: spec.statement,
        difficulty,
        compileTarget,
        tags: [d.domain.split(' ')[0], spec.kind, difficulty],
        flow,
        toBpmn: () => toCompilableBpmn({ id, domain: d.domain, title }, spec),
        compileRust: () => generateRustWorkflow(toCompilableBpmn({ id, domain: d.domain, title }, spec)),
      });
    }
  }
  _cache = list;
  return _cache;
}

export function getProblemById(id) {
  return getProblemBank().find((p) => p.id.toUpperCase() === String(id || '').toUpperCase()) || null;
}

export const PROBLEM_DOMAINS = DOMAINS.map((d) => d.domain);
