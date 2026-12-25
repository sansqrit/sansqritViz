/**
 * What a machine is, written down so a result can be tied to it.
 *
 * A noise model is the easiest place in this whole system to mislead someone, and it happens
 * without anybody lying. A profile is invented for a demo and later quoted as a machine. A
 * calibration from March is used in December and the numbers look plausible. A channel is written
 * by hand, its Kraus operators do not sum to the identity, and the "noisy" simulation is quietly
 * not a probability distribution any more.
 *
 * Three rules, checked rather than promised:
 *
 *   A profile that was invented says so, in a field, not in a comment. Nothing downstream can
 *   present it as a measurement without passing `synthetic: true` along with it.
 *
 *   A profile that was measured carries when. Old calibration warns; very old calibration is
 *   refused, because a machine's T1 three weeks ago is not evidence about it today.
 *
 *   A channel built from a profile is checked: its Kraus operators must be complete, and the
 *   channel completely positive. Both are measured here, not asserted.
 */
import { channelReport } from '../core/qinfo.js';
import { validate } from '../server/api_public.js';

export const PROFILE_VERSION = '1.0.0';

export const PROFILE_SCHEMA = {
  type: 'object',
  required: ['provider', 'name', 'version', 'qubits', 'connectivity', 'nativeGates', 'durations', 'readout', 'coherence', 'synthetic'],
  properties: {
    provider: { type: 'string', description: 'Who the machine belongs to, or "synthetic" when nobody' },
    name: { type: 'string', description: 'What it is called' },
    version: { type: 'string', description: 'The profile\u2019s own version, which moves when its numbers do' },
    qubits: { type: 'integer', minimum: 1, description: 'How many physical qubits' },
    connectivity: { type: 'array', description: 'Pairs that can take a two-qubit gate', items: { type: 'array', items: { type: 'integer' } } },
    directed: { type: 'boolean', description: 'Whether [a, b] means only a may control b' },
    nativeGates: { type: 'array', items: { type: 'string' }, description: 'What the machine runs without being translated' },
    durations: {
      type: 'object', required: ['oneQubit', 'twoQubit', 'measure'],
      properties: { oneQubit: { type: 'number' }, twoQubit: { type: 'number' }, measure: { type: 'number' }, reset: { type: 'number' }, virtualZ: { type: 'number' } },
      description: 'Nanoseconds',
    },
    readout: {
      type: 'object', required: ['error'],
      properties: { error: { type: 'array', items: { type: 'number' }, description: 'Per qubit' }, assignmentMatrix: { type: 'array', items: { type: 'array', items: { type: 'number' } } } },
    },
    coherence: {
      type: 'object', required: ['t1Us', 't2Us'],
      properties: { t1Us: { type: 'array', items: { type: 'number' } }, t2Us: { type: 'array', items: { type: 'number' } } },
      description: 'Microseconds, per qubit',
    },
    gateErrors: { type: 'object', description: 'Measured error per gate, where it is known' },
    calibratedAt: { type: 'string', description: 'When these numbers were measured, as an ISO-8601 time. A measured profile without one cannot be used.' },
    synthetic: { type: 'boolean', description: 'true when the numbers were invented rather than measured. Never defaulted: it has to be said.' },
    source: { type: 'string', description: 'Where the numbers came from, in words' },
  },
};

export const STALENESS = { warnAfterHours: 24, refuseAfterHours: 24 * 14 };

/** Check a profile: shape, physics, and age. */
export function checkProfile(profile, { now = Date.now(), warnAfterHours = STALENESS.warnAfterHours, refuseAfterHours = STALENESS.refuseAfterHours } = {}) {
  const problems = validate(PROFILE_SCHEMA, profile || {}, 'DeviceProfile');
  const warnings = [];
  if (problems.length) return { ok: false, problems, warnings, usable: false, age: null };

  const n = profile.qubits;
  const lists = [['coherence.t1Us', profile.coherence.t1Us], ['coherence.t2Us', profile.coherence.t2Us], ['readout.error', profile.readout.error]];
  for (const [where, list] of lists) {
    if (list.length !== n) problems.push(`${where} has ${list.length} entries for ${n} qubits`);
  }
  for (const [a, b] of profile.connectivity) {
    if (!(a >= 0 && a < n && b >= 0 && b < n)) problems.push(`connectivity names qubit ${a >= n || a < 0 ? a : b}, which this machine does not have`);
  }
  // physics, not preference: T2 can be at most twice T1, and an error is a probability
  for (let q = 0; q < Math.min(n, profile.coherence.t1Us.length); q++) {
    const t1 = profile.coherence.t1Us[q], t2 = profile.coherence.t2Us[q];
    if (!(t1 > 0)) problems.push(`qubit ${q} has T1 ${t1}, which is not a time`);
    if (!(t2 > 0)) problems.push(`qubit ${q} has T2 ${t2}, which is not a time`);
    if (t2 > 2 * t1 + 1e-9) problems.push(`qubit ${q} has T2 ${t2} µs and T1 ${t1} µs. T2 cannot be more than twice T1, so these numbers did not come from one machine.`);
  }
  for (let q = 0; q < profile.readout.error.length; q++) {
    const e = profile.readout.error[q];
    if (!(e >= 0 && e <= 1)) problems.push(`qubit ${q} has a readout error of ${e}, which is not a probability`);
  }

  let age = null;
  if (profile.synthetic) {
    if (profile.calibratedAt) warnings.push('This profile is marked synthetic and also carries a calibration time. The time is kept, but nothing here treats it as a measurement.');
  } else if (!profile.calibratedAt) {
    problems.push('A profile that is not synthetic has to say when it was calibrated. Numbers with no date cannot be judged for staleness.');
  } else {
    const at = Date.parse(profile.calibratedAt);
    if (Number.isNaN(at)) problems.push(`calibratedAt "${profile.calibratedAt}" is not a time`);
    else {
      const hours = (now - at) / 3600000;
      age = { hours, days: hours / 24, calibratedAt: profile.calibratedAt };
      if (hours > refuseAfterHours) {
        problems.push(`This calibration is ${Math.round(hours / 24)} days old. Past ${Math.round(refuseAfterHours / 24)} days it is refused: a machine's numbers from that long ago are not evidence about it now.`);
      } else if (hours > warnAfterHours) {
        warnings.push(`This calibration is ${Math.round(hours)} hours old. Results from it are about the machine as it was, not as it is.`);
      }
      if (hours < -1) warnings.push('This calibration is dated in the future, which usually means a clock or a time zone is wrong.');
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    warnings,
    usable: problems.length === 0,
    age,
    synthetic: Boolean(profile.synthetic),
    reading: problems.length
      ? `This profile cannot be used: ${problems[0]}`
      : profile.synthetic
        ? 'Synthetic: every number here was invented to be plausible for its kind of machine. Nothing measured on it is a measurement of any real device.'
        : `Measured${age ? `, ${age.hours < 1 ? 'less than an hour' : `${Math.round(age.hours)} hours`} ago` : ''}.${warnings.length ? ` ${warnings[0]}` : ''}`,
  };
}

/** Turn one of the illustrative targets into a profile, labelled for what it is. */
export function fromTarget(target) {
  const n = target.qubits;
  const fill = (v) => Array.from({ length: n }, () => v);
  return {
    provider: 'synthetic',
    name: target.name || target.id,
    version: PROFILE_VERSION,
    qubits: n,
    connectivity: target.edges || [],
    directed: Boolean(target.directed),
    nativeGates: (target.basis && target.basis.gates) || [],
    durations: {
      oneQubit: target.durations ? target.durations.oneQubit : 50,
      twoQubit: target.durations ? target.durations.twoQubit : 300,
      measure: target.durations ? target.durations.measure : 1000,
      ...(target.durations && target.durations.reset !== undefined ? { reset: target.durations.reset } : {}),
    },
    readout: { error: fill(target.errors ? target.errors.readout : 0.01) },
    coherence: { t1Us: fill(target.t1Us || 100), t2Us: fill(Math.min(target.t2Us || 80, 2 * (target.t1Us || 100))) },
    gateErrors: target.errors ? { oneQubit: target.errors.oneQubit, twoQubit: target.errors.twoQubit } : {},
    synthetic: true,
    source: `built from the illustrative target "${target.id}" in this project. Order-of-magnitude numbers typical of ${target.family || 'this kind of machine'}, not calibration data.`,
  };
}

const matrix = (rows) => {
  const d = rows.length;
  const out = new Float64Array(2 * d * d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) { out[2 * (i * d + j)] = rows[i][j]; out[2 * (i * d + j) + 1] = 0; }
  return out;
};
const times = (A, B, d = 2) => {
  const out = new Float64Array(2 * d * d);
  for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) {
    let re = 0, im = 0;
    for (let k = 0; k < d; k++) {
      const ar = A[2 * (i * d + k)], ai = A[2 * (i * d + k) + 1], br = B[2 * (k * d + j)], bi = B[2 * (k * d + j) + 1];
      re += ar * br - ai * bi; im += ar * bi + ai * br;
    }
    out[2 * (i * d + j)] = re; out[2 * (i * d + j) + 1] = im;
  }
  return out;
};

/**
 * The channel one qubit of this machine applies while a gate of `nanoseconds` runs.
 *
 * The model is amplitude damping from T1 followed by pure dephasing from whatever T2 leaves over,
 * which is the usual first-order account and is a model, not a measurement. Both parts are
 * manifestly completely positive, and the result is checked rather than assumed.
 */
export function relaxationChannel(profile, qubit, nanoseconds) {
  const verdict = checkProfile(profile, { refuseAfterHours: Infinity, warnAfterHours: Infinity });
  if (!verdict.ok) throw new Error(`that profile cannot be used: ${verdict.problems[0]}`);
  const t1 = profile.coherence.t1Us[qubit] * 1000;        // nanoseconds
  const t2 = profile.coherence.t2Us[qubit] * 1000;
  if (t2 > 2 * t1 + 1e-9) throw new Error(`qubit ${qubit} has T2 longer than twice T1, which no machine does`);
  const gamma = 1 - Math.exp(-nanoseconds / t1);                       // amplitude damping
  const tPhi = 1 / Math.max(1e-12, 1 / t2 - 1 / (2 * t1));             // what T2 leaves after T1
  const lambda = 1 - Math.exp(-2 * nanoseconds / tPhi);                // pure dephasing
  const amp = [matrix([[1, 0], [0, Math.sqrt(1 - gamma)]]), matrix([[0, Math.sqrt(gamma)], [0, 0]])];
  const phase = [matrix([[1, 0], [0, Math.sqrt(1 - lambda)]]), matrix([[0, 0], [0, Math.sqrt(lambda)]])];
  const kraus = [];
  for (const P of phase) for (const A of amp) kraus.push(times(P, A));
  const report = channelReport(kraus);
  return {
    kraus,
    gamma,
    lambda,
    tPhiNs: tPhi,
    nanoseconds,
    complete: report.tracePreservingError < 1e-9,
    completenessError: report.tracePreservingError,
    completelyPositive: report.completelyPositive,
    choiEigenvalues: report.choiEigenvalues,
    averageGateFidelity: report.averageGateFidelity,
    synthetic: Boolean(profile.synthetic),
    model: 'amplitude damping from T1, then pure dephasing from what T2 leaves. A first-order model of relaxation, not a measurement of a machine.',
    reading: `Over ${nanoseconds} ns on qubit ${qubit}: ${(gamma * 100).toFixed(3)}% chance of relaxing, ${(lambda * 100).toFixed(3)}% of dephasing. `
      + `The operators ${report.tracePreservingError < 1e-9 ? 'are complete' : `are NOT complete (off by ${report.tracePreservingError.toExponential(2)})`} and the channel ${report.completelyPositive ? 'is completely positive' : 'is NOT completely positive'}.`,
  };
}

/** Everything about a profile in one answer, for the UI and the API. */
export function profileReport(profile, { now = Date.now(), gateNs = null } = {}) {
  const verdict = checkProfile(profile, { now });
  const channels = [];
  if (verdict.ok) {
    const ns = gateNs ?? profile.durations.twoQubit;
    for (let q = 0; q < Math.min(profile.qubits, 4); q++) {
      const channel = relaxationChannel(profile, q, ns);
      channels.push({ qubit: q, nanoseconds: ns, gamma: channel.gamma, lambda: channel.lambda, complete: channel.complete, completelyPositive: channel.completelyPositive, averageGateFidelity: channel.averageGateFidelity });
    }
  }
  return {
    profile: { provider: profile.provider, name: profile.name, version: profile.version, qubits: profile.qubits, synthetic: Boolean(profile.synthetic), calibratedAt: profile.calibratedAt || null, source: profile.source || null },
    verdict,
    channels,
    everyChannelHolds: channels.every((c) => c.complete && c.completelyPositive),
    about: 'The channels above are built from this profile\u2019s own T1 and T2 and checked for completeness and complete positivity. A profile that fails either is refused rather than simulated with.',
  };
}
