/** tests/openpulse.js - the defcal subset: parsed, checked against a profile, and lowered. */
import assert from 'node:assert/strict';
import { parseDefcal, checkCalibration, samplesOf, rotationOf, lowerToPulses, validateAgainstGate, printDefcal, PULSE_PROFILES, WAVEFORMS, REFUSED, PulseError } from '../src/core/openpulse.js';

let passed = 0, failed = 0;
const check = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`); }
};

const GOOD = `
defcal x $0 {
  play(drive($0), gaussian(amp=0.2, sigma=40, duration=160));
}
defcal rz(angle) $0 {
  shift_phase(drive($0), -angle);
}
defcal cx $0 $1 {
  play(control($0), gaussian_square(amp=0.3, sigma=16, width=240, duration=320));
}
`;

check('a defcal block parses into instructions, not a blob of text', () => {
  const out = parseDefcal(GOOD);
  assert.equal(out.problems.length, 0, out.problems.join('; '));
  assert.equal(out.calibrations.length, 3);
  const [x, rz, cx] = out.calibrations;
  assert.equal(x.gate, 'x');
  assert.deepEqual(x.qubits, [0]);
  assert.equal(x.instructions[0].kind, 'play');
  assert.equal(x.instructions[0].shape, 'gaussian');
  assert.equal(x.instructions[0].args.amp, 0.2);
  assert.equal(x.instructions[0].args.duration, 160);
  assert.deepEqual(rz.parameters, ['angle']);
  assert.equal(rz.instructions[0].kind, 'shift_phase');
  assert.deepEqual(cx.qubits, [0, 1]);
  assert.equal(cx.instructions[0].shape, 'gaussian_square');
});

check('a calibration that parses can still fail the profile, for a named reason', () => {
  const profile = 'transmon-generic';
  const ok = parseDefcal(GOOD).calibrations[0];
  assert.equal(checkCalibration(ok, { profile }).valid, true);

  const cases = [
    ['defcal x $0 { play(drive($0), gaussian(amp=0.2, sigma=40, duration=170)); }', /off the 16-sample grid/],
    ['defcal x $0 { play(drive($0), gaussian(amp=0.2, sigma=40, duration=32)); }', /below the minimum/],
    ['defcal x $0 { play(drive($0), gaussian(amp=2.5, sigma=40, duration=160)); }', /above the profile's limit/],
    ['defcal x $0 { play(flux($0), gaussian(amp=0.2, sigma=40, duration=160)); }', /not a channel of this profile/],
    ['defcal x $0 { play(drive($0), sech(amp=0.2, sigma=40, duration=160)); }', /not supported by this profile/],
    ['defcal x $0 { play(drive($0), gaussian(amp=0.2, duration=160)); }', /needs sigma/],
    ['defcal x $0 { play(drive($1), gaussian(amp=0.2, sigma=40, duration=160)); }', /but drives \$1/],
  ];
  for (const [text, pattern] of cases) {
    const parsed = parseDefcal(text).calibrations[0];
    const verdict = checkCalibration(parsed, { profile });
    assert.equal(verdict.valid, false, `expected a failure for: ${text}`);
    assert.ok(verdict.problems.some((p) => pattern.test(p)), `${text}\n       problems: ${verdict.problems.join('; ')}`);
  }
});

check('calibrations this subset will not take are refused by name', () => {
  for (const key of Object.keys(REFUSED)) {
    const text = `defcal x $0 { ${key === 'frame' ? 'shift_frequency(frame($0), 1e6)' : key === 'extern' ? 'extern my_kernel(complex[float[64]])' : key === 'capture' ? 'capture(acquire($0), kernel)' : 'barrier $0'}; }`;
    const parsed = parseDefcal(text).calibrations[0];
    assert.ok(parsed, `${key} parsed into a calibration`);
    assert.ok(parsed.refused, `${key} is refused`);
    assert.equal(parsed.refused.why, REFUSED[key]);
    assert.equal(checkCalibration(parsed).valid, false);
  }
  // a defcal in a shape this subset does not read is reported, not swallowed
  assert.ok(parseDefcal('defcal nonsense').problems.some((p) => /could not be parsed/.test(p)));
  assert.ok(parseDefcal('defcal x $0 { set_shift(1); }').problems.some((p) => /not a statement this subset reads/.test(p)));
});

check('waveforms build within the amplitude limit, and their shape is right', () => {
  const parsed = parseDefcal(GOOD).calibrations[0];
  const built = samplesOf(parsed);
  const play = built[0];
  assert.equal(play.samples.length, 160);
  assert.ok(play.peak <= 1, `peak ${play.peak}`);
  // with an even sample count no sample sits exactly at the centre (the peak is at
  // index 79.5), so the largest sample is just under the amplitude: exp(-0.25/(2·40²))·0.2
  const expectedPeak = 0.2 * Math.exp(-(0.5 ** 2) / (2 * 40 * 40));
  assert.ok(play.peak <= 0.2, `no sample is above the amplitude (${play.peak})`);
  assert.ok(Math.abs(play.peak - expectedPeak) < 1e-12, `the peak is where the gaussian puts it (${play.peak} against ${expectedPeak})`);
  // and it peaks in the middle: sigma 40 over 160 samples puts the edge at ±2 sigma,
  // so the first sample is exp(-2)≈0.14 of the peak
  const middle = play.samples[Math.floor(play.samples.length / 2)];
  assert.equal(middle, play.peak, 'the largest sample is the middle one');
  assert.ok(middle > play.samples[0] * 5, `the gaussian really is peaked, not flat (${(middle / play.samples[0]).toFixed(2)}×)`);
  assert.ok(Math.abs(play.samples[0] / middle - Math.exp(-(79.5 ** 2) / (2 * 1600)) / Math.exp(-(0.5 ** 2) / (2 * 1600))) < 1e-9, 'and the edge is exactly where a gaussian of this sigma puts it');
  assert.ok(Math.abs(play.ns - 160 / PULSE_PROFILES['transmon-generic'].sampleRateGHz) < 1e-9, 'the duration in nanoseconds follows the sample rate');

  // a square pulse is flat in the middle
  const square = samplesOf(parseDefcal(GOOD).calibrations[2])[0];
  const mid = Math.floor(square.samples.length / 2);
  assert.ok(Math.abs(square.samples[mid] - square.samples[mid + 10]) < 1e-12, 'the flat top is flat');

  // every declared waveform builds
  for (const [name, shape] of Object.entries(WAVEFORMS)) {
    const args = { amp: 0.5, sigma: 20, beta: 0.1, width: 40 };
    const samples = shape.build(args, 80);
    assert.equal(samples.length, 80, `${name} builds 80 samples`);
    assert.ok(samples.every(Number.isFinite), `${name} is finite everywhere`);
  }
});

check('a calibration is checked against the gate it claims to be', () => {
  const parsed = parseDefcal(GOOD).calibrations[0];
  const implied = validateAgainstGate(parsed, { gate: 'x', angle: Math.PI });
  assert.equal(implied.valid, true, implied.reading);
  assert.ok(implied.impliedDriveStrength > 0, 'it says what drive strength the claim needs');
  assert.match(implied.reading, /confirms the arithmetic rather than the device/);

  // with a drive strength that is wrong, the error shows up rather than being hidden
  const wrong = validateAgainstGate(parsed, { gate: 'x', angle: Math.PI, driveStrength: implied.impliedDriveStrength / 2 });
  assert.equal(wrong.valid, false, wrong.reading);
  assert.ok(Math.abs(wrong.produced - Math.PI / 2) < 1e-6, `half the drive gives half the rotation (${wrong.produced})`);

  // the rotation really is the integral: doubling the amplitude doubles it
  const doubled = parseDefcal('defcal x $0 { play(drive($0), gaussian(amp=0.4, sigma=40, duration=160)); }').calibrations[0];
  const a = rotationOf(samplesOf(parsed)[0].samples, { driveStrength: 1 });
  const b = rotationOf(samplesOf(doubled)[0].samples, { driveStrength: 1 });
  assert.ok(Math.abs(b - 2 * a) < 1e-9, `${b} against twice ${a}`);
  console.log(`     ${implied.reading}`);
});

check('a circuit lowers to a schedule, and a missing calibration stops it', () => {
  const calibrations = parseDefcal(GOOD).calibrations;
  const out = lowerToPulses({ qubits: 2, clbits: 0, ops: [{ gate: 'x', qubits: [0] }, { gate: 'cx', qubits: [0, 1] }, { gate: 'barrier', qubits: [0, 1] }] }, { calibrations });
  assert.equal(out.schedule.filter((s) => s.gate !== 'barrier').length, 2);
  assert.ok(out.ns > 0);
  assert.equal(out.schedule[0].at, 0, 'the first gate starts at zero');
  assert.ok(out.schedule[1].at >= out.schedule[0].ns - 1e-9, 'and the second starts after the first');
  assert.match(out.profile.note, /not calibration data of any machine|not a vendor model/);

  // a gate with no calibration fails the export, by name
  assert.throws(
    () => lowerToPulses({ qubits: 2, clbits: 0, ops: [{ gate: 'h', qubits: [0] }] }, { calibrations }),
    (e) => e instanceof PulseError && /No calibration for "h"/.test(e.message) && Array.isArray(e.missing),
  );
  // and a calibration that fails the profile stops it too
  const bad = parseDefcal('defcal x $0 { play(drive($0), gaussian(amp=9, sigma=40, duration=160)); }').calibrations;
  assert.throws(() => lowerToPulses({ qubits: 1, clbits: 0, ops: [{ gate: 'x', qubits: [0] }] }, { calibrations: bad }), /does not pass the transmon-generic profile/);
  console.log(`     ${out.reading}`);
});

check('the ion profile has its own grid, and a transmon pulse fails it', () => {
  const ion = 'ion-generic';
  const forTransmon = parseDefcal(GOOD).calibrations[0];
  const verdict = checkCalibration(forTransmon, { profile: ion });
  assert.equal(verdict.valid, false, 'a gaussian is not in the ion profile\'s waveform list');
  assert.ok(verdict.problems.some((p) => /not supported by this profile/.test(p)), verdict.problems.join('; '));

  const forIon = parseDefcal('defcal x $0 { play(drive($0), constant(amp=0.5, duration=4000)); }').calibrations[0];
  assert.equal(checkCalibration(forIon, { profile: ion }).valid, true);
  // the same pulse is too long for the transmon profile
  assert.ok(checkCalibration(parseDefcal('defcal x $0 { play(drive($0), constant(amp=0.5, duration=32000)); }').calibrations[0], { profile: 'transmon-generic' })
    .problems.some((p) => /above the maximum/.test(p)));
  assert.throws(() => checkCalibration(forIon, { profile: 'nope' }), PulseError);
});

check('a calibration printed back out parses to the same thing', () => {
  for (const calibration of parseDefcal(GOOD).calibrations) {
    const text = printDefcal(calibration);
    const back = parseDefcal(text).calibrations[0];
    assert.equal(back.gate, calibration.gate);
    assert.deepEqual(back.qubits, calibration.qubits);
    assert.deepEqual(back.parameters, calibration.parameters);
    assert.equal(back.instructions.length, calibration.instructions.length);
    for (let i = 0; i < back.instructions.length; i++) {
      assert.equal(back.instructions[i].kind, calibration.instructions[i].kind);
      if (back.instructions[i].kind === 'play') assert.deepEqual(back.instructions[i].args, calibration.instructions[i].args);
    }
  }
});

console.log(failed ? `${failed} OpenPulse checks failed` : `all ${passed} OpenPulse checks passed`);
process.exit(failed ? 1 : 0);
