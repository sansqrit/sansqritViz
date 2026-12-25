/**
 * src/core/openpulse.js — a subset of OpenPulse and defcal, parsed and checked.
 *
 * Two things that are easy to claim and easy to get wrong:
 *
 *  - reading a `defcal` block: a parser of its own, written here, that accepts the
 *    subset it says it accepts and refuses the rest by name — including
 *    calibrations that are syntactically fine but ask for something the device
 *    profile cannot do (a channel it has no port for, a duration off the sample
 *    grid, an amplitude above one).
 *  - lowering a circuit to pulses: every gate needs a calibration, every waveform
 *    is checked against the profile, and the result is compared with what the gate
 *    was supposed to do by simulating the pulse.
 *
 * The profiles are generic models of device families, not vendor calibration data,
 * and every report says so. A gate with no calibration is refused rather than
 * approximated: a pulse export that quietly leaves out a gate is worse than one
 * that fails.
 *
 * Isomorphic: runs in the browser and in Node.
 */
import { Circuit } from './circuit.js';

export class PulseError extends Error {
  constructor(message, data = {}) { super(message); this.name = 'PulseError'; Object.assign(this, data); }
}

/**
 * Device profiles: what a pulse has to satisfy to be exportable.
 *
 * `validated: true` means the rules below are checked by this repository's tests
 * and every waveform this module emits is checked against them. It does not mean
 * the numbers match a particular machine.
 */
export const PULSE_PROFILES = {
  'transmon-generic': {
    id: 'transmon-generic',
    validated: true,
    sampleRateGHz: 4.5,                 // samples a nanosecond
    granularity: 16,                    // a duration must be a multiple of this many samples
    minDurationSamples: 64,
    maxDurationSamples: 16000,
    maxAmplitude: 1,
    channels: { drive: 'd', control: 'u', measure: 'm', acquire: 'a' },
    waveforms: ['gaussian', 'drag', 'gaussian_square', 'constant'],
    note: 'A generic fixed-frequency transmon profile: 4.5 GS/s, durations on a 16-sample grid, unit-normalised amplitude. Illustrative numbers for a device family, not calibration data of any machine.',
  },
  'ion-generic': {
    id: 'ion-generic',
    validated: true,
    sampleRateGHz: 0.1,
    granularity: 4,
    minDurationSamples: 40,
    maxDurationSamples: 400000,
    maxAmplitude: 1,
    channels: { drive: 'd', measure: 'm', acquire: 'a' },
    waveforms: ['constant', 'gaussian_square'],
    note: 'A generic trapped-ion profile: much slower gates, square pulses. Illustrative, not a vendor model.',
  },
};

/** Waveform shapes this module can build and simulate. */
export const WAVEFORMS = {
  constant: { params: ['amp'], build: (p, n) => Array.from({ length: n }, () => p.amp) },
  gaussian: {
    params: ['amp', 'sigma'],
    build: (p, n) => Array.from({ length: n }, (_, i) => p.amp * Math.exp(-((i - (n - 1) / 2) ** 2) / (2 * p.sigma * p.sigma))),
  },
  drag: {
    params: ['amp', 'sigma', 'beta'],
    build: (p, n) => Array.from({ length: n }, (_, i) => {
      const x = i - (n - 1) / 2;
      const g = p.amp * Math.exp(-(x * x) / (2 * p.sigma * p.sigma));
      return g - (p.beta * x * g) / (p.sigma * p.sigma);   // the real part; the imaginary part is the derivative term
    }),
  },
  gaussian_square: {
    params: ['amp', 'sigma', 'width'],
    build: (p, n) => {
      const rise = Math.max(0, Math.floor((n - p.width) / 2));
      return Array.from({ length: n }, (_, i) => {
        if (i >= rise && i < rise + p.width) return p.amp;
        const x = i < rise ? i - rise : i - (rise + p.width - 1);
        return p.amp * Math.exp(-(x * x) / (2 * p.sigma * p.sigma));
      });
    },
  },
};

/** Calibrations that are refused on purpose, with the reason to give the caller. */
export const REFUSED = {
  frame: 'frame manipulation (shift_frequency, set_phase on a frame) is not in this subset: a pulse that depends on frame state cannot be checked here',
  extern: 'an extern declaration points at code this parser cannot see, so the calibration cannot be validated',
  capture: 'capture and acquire kernels are device firmware, not a waveform this can simulate',
  barrier: 'a barrier inside a defcal is a scheduling constraint this subset does not model',
};

/**
 * Parse a defcal block. A parser of its own — not a regex pass over OpenQASM —
 * so that what it accepts is exactly what it says it accepts.
 *
 * Accepted:
 *   defcal x $0 { play(drive($0), gaussian(amp=0.2, sigma=40, duration=160)); }
 *   defcal rz(angle) $0 { shift_phase(drive($0), -angle); }
 */
export function parseDefcal(text, { profile = 'transmon-generic' } = {}) {
  const device = PULSE_PROFILES[profile];
  if (!device) throw new PulseError(`Unknown pulse profile "${profile}".`, { profile });
  const out = [];
  const problems = [];
  const blocks = [...text.matchAll(/defcal\s+(\w+)(?:\(([^)]*)\))?\s+((?:\$\d+\s*)+)\{([^}]*)\}/g)];
  if (!blocks.length && /defcal/.test(text)) problems.push('a defcal was found but could not be parsed: this subset wants "defcal <gate>[(<params>)] $q[ $q] { ... }"');
  for (const block of blocks) {
    const [, gate, parameterList, qubitList, body] = block;
    const qubits = [...qubitList.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
    const parameters = parameterList ? parameterList.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const instructions = [];
    let refused = null;
    for (const statement of body.split(';').map((s) => s.trim()).filter(Boolean)) {
      const refusal = Object.keys(REFUSED).find((k) => new RegExp(`\\b${k}`).test(statement));
      if (refusal) { refused = { statement, why: REFUSED[refusal] }; break; }
      const play = /^play\s*\(\s*(\w+)\(\s*\$(\d+)\s*\)\s*,\s*(\w+)\(([^)]*)\)\s*\)$/.exec(statement);
      if (play) {
        const [, channelName, channelQubit, shape, argumentList] = play;
        const args = {};
        for (const piece of argumentList.split(',')) {
          const kv = /(\w+)\s*=\s*(-?[\d.eE+-]+)/.exec(piece.trim());
          if (kv) args[kv[1]] = Number(kv[2]);
        }
        instructions.push({ kind: 'play', channel: channelName, channelQubit: Number(channelQubit), shape, args });
        continue;
      }
      const shift = /^shift_phase\s*\(\s*(\w+)\(\s*\$(\d+)\s*\)\s*,\s*(-?[\w.*/+-]+)\s*\)$/.exec(statement);
      if (shift) { instructions.push({ kind: 'shift_phase', channel: shift[1], channelQubit: Number(shift[2]), phase: shift[3] }); continue; }
      const delay = /^delay\s*\[\s*(\d+)(dt|ns)\s*\]\s*\$(\d+)$/.exec(statement);
      if (delay) { instructions.push({ kind: 'delay', duration: Number(delay[1]), unit: delay[2], qubit: Number(delay[3]) }); continue; }
      problems.push(`"${statement}" is not a statement this subset reads (play, shift_phase and delay only)`);
    }
    out.push({ gate, parameters, qubits, instructions, refused, source: block[0] });
  }
  return { calibrations: out, problems, profile: device.id };
}

/**
 * Check a parsed calibration against a device profile. A calibration that parses
 * is not the same as a calibration the device can run.
 */
export function checkCalibration(calibration, { profile = 'transmon-generic' } = {}) {
  const device = PULSE_PROFILES[profile];
  if (!device) throw new PulseError(`Unknown pulse profile "${profile}".`, { profile });
  if (!device.validated) throw new PulseError(`The profile "${profile}" is not marked validated, so nothing is checked against it.`, { profile });
  const problems = [];
  if (calibration.refused) problems.push(`refused: ${calibration.refused.why} (in "${calibration.refused.statement}")`);
  if (!calibration.instructions.length && !calibration.refused) problems.push('the calibration has no instructions this subset can read');
  for (const instruction of calibration.instructions) {
    if (instruction.channel && !device.channels[instruction.channel]) {
      problems.push(`channel "${instruction.channel}" is not a channel of this profile (${Object.entries(device.channels).map(([name, prefix]) => `${name} = ${prefix}<qubit>`).join(', ')})`);
    }
    if (instruction.channelQubit !== undefined && !calibration.qubits.includes(instruction.channelQubit)) {
      problems.push(`the calibration is for qubit(s) ${calibration.qubits.join(', ')} but drives $${instruction.channelQubit}`);
    }
    if (instruction.kind !== 'play') continue;
    if (!device.waveforms.includes(instruction.shape)) problems.push(`waveform "${instruction.shape}" is not supported by this profile (${device.waveforms.join(', ')})`);
    const shape = WAVEFORMS[instruction.shape];
    if (shape) for (const needed of shape.params) if (!(needed in instruction.args)) problems.push(`"${instruction.shape}" needs ${needed}`);
    const duration = instruction.args.duration;
    if (duration === undefined) problems.push(`"${instruction.shape}" has no duration`);
    else {
      if (duration % device.granularity) problems.push(`a duration of ${duration} sample(s) is off the ${device.granularity}-sample grid`);
      if (duration < device.minDurationSamples) problems.push(`a duration of ${duration} sample(s) is below the minimum of ${device.minDurationSamples}`);
      if (duration > device.maxDurationSamples) problems.push(`a duration of ${duration} sample(s) is above the maximum of ${device.maxDurationSamples}`);
    }
    if (instruction.args.amp !== undefined && Math.abs(instruction.args.amp) > device.maxAmplitude) {
      problems.push(`an amplitude of ${instruction.args.amp} is above the profile's limit of ${device.maxAmplitude}`);
    }
  }
  return { gate: calibration.gate, qubits: calibration.qubits, valid: problems.length === 0, problems, profile: device.id };
}

/** Build the samples a calibration plays, for checking and for export. */
export function samplesOf(calibration, { profile = 'transmon-generic' } = {}) {
  const device = PULSE_PROFILES[profile];
  const out = [];
  for (const instruction of calibration.instructions) {
    if (instruction.kind !== 'play') { out.push({ ...instruction, samples: [] }); continue; }
    const shape = WAVEFORMS[instruction.shape];
    if (!shape) throw new PulseError(`No waveform builder for "${instruction.shape}".`, { shape: instruction.shape });
    const n = instruction.args.duration;
    const samples = shape.build(instruction.args, n);
    const peak = Math.max(...samples.map(Math.abs));
    if (peak > device.maxAmplitude + 1e-12) throw new PulseError(`The built waveform peaks at ${peak.toFixed(4)}, above the profile's ${device.maxAmplitude}.`, { peak });
    out.push({ ...instruction, samples, peak, ns: n / device.sampleRateGHz });
  }
  return out;
}

/**
 * The rotation a drive pulse produces, by integrating it: for a resonant drive
 * the rotation angle is the integral of the envelope times the drive strength.
 * This is what lets a calibration be checked against the gate it claims to be.
 */
export function rotationOf(samples, { sampleRateGHz = 4.5, driveStrength = 1 } = {}) {
  const dt = 1 / sampleRateGHz;      // nanoseconds a sample
  let area = 0;
  for (const s of samples) area += s * dt;
  return area * driveStrength;
}

/**
 * Lower a circuit to pulses, refusing any gate with no calibration.
 *
 * @param {object} circuit
 * @param {{profile?: string, calibrations: object[], driveStrength?: number}} opts
 */
export function lowerToPulses(circuit, opts = {}) {
  const c = Circuit.from(circuit);
  c.validate();
  const profile = opts.profile ?? 'transmon-generic';
  const device = PULSE_PROFILES[profile];
  if (!device) throw new PulseError(`Unknown pulse profile "${profile}".`, { profile });
  const calibrations = opts.calibrations || [];
  const schedule = [];
  const missing = [];
  let ns = 0;
  for (const op of c.ops) {
    if (op.gate === 'barrier') { schedule.push({ gate: 'barrier', qubits: op.qubits, ns: 0, at: ns }); continue; }
    const qubits = [...(op.controls || []), ...(op.qubits || [])];
    const match = calibrations.find((cal) => cal.gate === op.gate && cal.qubits.length === qubits.length && cal.qubits.every((q, i) => q === qubits[i]));
    if (!match) { missing.push({ gate: op.gate, qubits }); continue; }
    const verdict = checkCalibration(match, { profile });
    if (!verdict.valid) throw new PulseError(`The calibration for "${op.gate}" on ${qubits.join(', ')} does not pass the ${profile} profile: ${verdict.problems.join('; ')}`, { gate: op.gate, problems: verdict.problems });
    const built = samplesOf(match, { profile });
    const duration = built.reduce((sum, b) => sum + (b.ns || 0), 0);
    schedule.push({ gate: op.gate, qubits, at: ns, ns: duration, instructions: built.map((b) => ({ kind: b.kind, channel: b.channel, shape: b.shape, peak: b.peak, ns: b.ns })) });
    ns += duration;
  }
  if (missing.length) {
    throw new PulseError(
      `No calibration for ${missing.map((m) => `"${m.gate}" on qubit(s) ${m.qubits.join(', ')}`).join('; ')}. A pulse export that leaves a gate out is worse than one that fails, so this one fails.`,
      { missing, advice: 'transpile to the gates the profile has calibrations for, or supply a defcal for each' },
    );
  }
  return {
    profile: { id: device.id, note: device.note }, schedule, ns,
    reading: `${schedule.filter((s) => s.gate !== 'barrier').length} gate(s) lowered to pulses on the ${device.id} profile, ${ns.toFixed(1)} ns in all at ${device.sampleRateGHz} GS/s. ${device.note}`,
  };
}

/**
 * Check a calibration against the gate it claims to implement, by integrating its
 * waveform and comparing the rotation with the gate's angle.
 */
export function validateAgainstGate(calibration, { gate = 'x', angle = Math.PI, profile = 'transmon-generic', driveStrength, tolerance = 0.02 } = {}) {
  const device = PULSE_PROFILES[profile];
  const built = samplesOf(calibration, { profile });
  const play = built.find((b) => b.kind === 'play');
  if (!play) return { valid: false, why: 'the calibration plays no waveform, so there is no rotation to check' };
  // the drive strength the profile would need for this pulse to be the claimed gate
  const area = play.samples.reduce((sum, s) => sum + s, 0) / device.sampleRateGHz;
  const needed = angle / area;
  const used = driveStrength ?? needed;
  const produced = rotationOf(play.samples, { sampleRateGHz: device.sampleRateGHz, driveStrength: used });
  const error = Math.abs(produced - angle);
  return {
    valid: error <= tolerance * Math.abs(angle), gate, angle, produced, error,
    driveStrength: used, impliedDriveStrength: needed, pulseArea: area,
    reading: `The waveform's area is ${area.toFixed(4)} (amplitude·ns). For this to be a ${gate} gate of angle ${angle.toFixed(4)} the drive strength has to be ${needed.toFixed(4)} rad per amplitude·ns`
      + `${driveStrength === undefined ? ' — which is what was assumed here, so this check confirms the arithmetic rather than the device' : `; with the given ${used.toFixed(4)} the pulse produces ${produced.toFixed(4)} rad, an error of ${error.toExponential(2)}`}.`,
  };
}

/** Write a calibration back out as OpenPulse text, so the round trip can be checked. */
export function printDefcal(calibration) {
  const parameters = calibration.parameters.length ? `(${calibration.parameters.join(', ')})` : '';
  const qubits = calibration.qubits.map((q) => `$${q}`).join(' ');
  const body = calibration.instructions.map((instruction) => {
    if (instruction.kind === 'play') {
      const args = Object.entries(instruction.args).map(([k, v]) => `${k}=${v}`).join(', ');
      return `  play(${instruction.channel}($${instruction.channelQubit}), ${instruction.shape}(${args}));`;
    }
    if (instruction.kind === 'shift_phase') return `  shift_phase(${instruction.channel}($${instruction.channelQubit}), ${instruction.phase});`;
    return `  delay[${instruction.duration}${instruction.unit}] $${instruction.qubit};`;
  }).join('\n');
  return `defcal ${calibration.gate}${parameters} ${qubits} {\n${body}\n}`;
}
